// 导入备份时，哪些经历和事件属于撤回过的经历。
//
// 两个容器（JSONL 和 memory.sqlite）里的经历放在一起算一次归属——分开算再合并，两边对「这个旧 id 归谁」
// 的看法可能不一样（比如库过期了，没见过后来追加的同一分钟的另一条），合并时就会错删或漏删（第五轮复核实测）。
//
// 规则和撤回时（erase.js 的 analyse）一样，不另起一套：
//   · 当前 id 在墓碑里 → 这条是撤回过的；同一个当前 id 在两个容器里一起处理。
//   · 旧 id（0.10 之前按时间算的那个，最多到分钟）只在它**独占**时才算数：几条经历共用、被另一条经历当成显式 id 用了、
//     或者墓碑里登记过它是共用的（ambiguousIds），就不算。
//   · 只靠旧 id 对上的，要用墓碑里记的「删除前那一行的哈希」核对是不是同一行（任何一个容器里那一行对上都算）。
//     对不上：新格式墓碑（记了 ids，里面有撤回那条的当前 id）说明不是同一条，留着；
//     旧格式墓碑（没记 ids）只有在它已经被别的行的哈希认领了时才算解决，否则分不清，报出来由调用方拒绝导入。
//   · 显式 id 恰好长得像旧 id（exp_legacy_ + 最多 12 位数字）、又在墓碑里：墓碑里的这个 id 可能是别的经历的旧 id，
//     没有哈希佐证就分不清，同样报出来。
// 要删的事件键 = (墓碑 id ∪ 被删经历的当前 id ∪ 它独占的旧 id) − 留下来的经历的 id 和它独占的旧 id − 共用的旧 id。
// 墓碑里的某个 id 在这份数据里是共用的旧 id、而且有事件挂在上面：分不清归谁，由调用方拒绝导入。
// 事件种类和撤回时一样：后记、想起、没弄完按 id，联想按两头，事实键按 expId。封存事件保留（撤回时也保留），章节不指向经历。
import crypto from 'node:crypto'
import { internals as expInternals } from './self-experience.js'
import { openDatabase, beginImmediate, writeSources, sourceSizes, SOURCE_FILES } from './sqlite-store.js'

/** 一行的哈希：和墓碑里记的口径一样（不含行尾换行；CRLF 的 \r 也不算） */
export const lineHash = (text) => crypto.createHash('sha256').update(String(text).replace(/\r$/, ''), 'utf8').digest('hex')

// 旧 id 的样子：'exp_legacy_' + 时间里的数字截到 12 位（self-experience.js 的 preV010Id；只记了日期的就更短）
const LEGACY_ALIAS_SHAPE = /^exp_legacy_[0-9]{1,12}$/

// 一行算不算「一条经历」：和撤回时同一口径（self-experience 的 normalize，正文非空）
function recordOf(row) {
  if (!row || typeof row !== 'object') return null
  let n = null
  try { n = expInternals.normalize(row) } catch { return null }
  return n && n.then && n.then.text ? n : null
}

/** 墓碑里出现过的所有 id（id 和 ids） */
export function withdrawnIds(tombRows) {
  const out = new Set()
  for (const t of tombRows || []) {
    if (t && t.id) out.add(String(t.id))
    if (t && Array.isArray(t.ids)) for (const id of t.ids) if (id) out.add(String(id))
  }
  return out
}

/**
 * containers：[{ name, entries: [{ text, row, pk? }] }]，text 是这一行的原文（和墓碑哈希核对），row 是解析结果，
 * pk 是库里这一行的主键（只有库有）。tombRows：校验过的墓碑行。
 * 返回 {
 *   doomed: Map<容器名, Set<下标>>, removedIds: Set<被删经历的当前 id>, eventKeys: Set<id>,
 *   withdrawn: Set<墓碑里的 id>, unresolved: [当前 id], riskyKeys: Set<墓碑里的、在这份数据里是共用旧 id 的键>,
 *   pkConflicts: 库里主键和内容身份对不上、又牵涉到撤回的行数
 * }
 */
export function planJoint(containers, tombRows) {
  const withdrawn = withdrawnIds(tombRows)
  const marksOf = new Map()
  const ambiguousInTombs = new Set()
  for (const t of tombRows || []) {
    for (const k of withdrawnIds([t])) {
      if (!marksOf.has(k)) marksOf.set(k, [])
      marksOf.get(k).push(t)
    }
    if (t && Array.isArray(t.ambiguousIds)) for (const id of t.ambiguousIds) ambiguousInTombs.add(String(id))
  }

  const infos = []
  for (const c of containers) {
    c.entries.forEach((e, i) => {
      const rec = recordOf(e && e.row)
      if (!rec) return
      infos.push({ c: c.name, i, text: e.text, hash: lineHash(e.text), id: String(rec.id), alias: rec.formerId ? String(rec.formerId) : '', pk: e.pk === undefined ? null : String(e.pk) })
    })
  }

  // 归属按不同的当前 id 数（同一条经历在两个容器里各有一行，只算一个）
  const owners = new Map()
  const explicit = new Set()
  for (const info of infos) {
    if (!info.alias) { explicit.add(info.id); continue }
    if (!owners.has(info.alias)) owners.set(info.alias, new Set())
    owners.get(info.alias).add(info.id)
  }
  const shared = new Set()
  for (const [alias, ids] of owners) if (ids.size > 1 || explicit.has(alias) || ambiguousInTombs.has(alias)) shared.add(alias)
  for (const a of ambiguousInTombs) shared.add(a)
  const ownsAlias = (info) => Boolean(info.alias) && !shared.has(info.alias)
  const hashMatches = (key, info) => (marksOf.get(key) || []).some((t) => String(t.hash || '') === info.hash)
  const looksLikeAlias = (info) => !info.alias && LEGACY_ALIAS_SHAPE.test(info.id)

  // 第一步：哪些当前 id 确认是撤回过的（任何一个容器里有证据就算）
  const confirmed = new Set()
  for (const info of infos) {
    if (withdrawn.has(info.id)) {
      if (!looksLikeAlias(info) || hashMatches(info.id, info)) confirmed.add(info.id)
    } else if (info.alias && withdrawn.has(info.alias) && hashMatches(info.alias, info)) {
      confirmed.add(info.id)
    }
  }
  // 一条墓碑有没有被哪一行认领：墓碑里的哈希就是删掉的那一行，哪一行的哈希等于它，墓碑说的就是那一行
  const claimed = (t) => infos.some((x) => x.hash === String(t.hash || ''))

  // 第二步：没确认的里面，分不清的报出来
  const unresolved = []
  for (const info of infos) {
    if (confirmed.has(info.id)) continue
    // 显式 id 长得像旧 id、又在墓碑里、自己的哈希对不上：那条墓碑被别的行认领了，说的就不是它；没被认领，分不清
    if (withdrawn.has(info.id) && looksLikeAlias(info)) {
      if (!(marksOf.get(info.id) || []).every((t) => claimed(t))) unresolved.push(info.id)
      continue
    }
    // 只靠旧 id 对上、哈希不符：旧格式墓碑（没记 ids）没被别的行认领，就分不清
    if (info.alias && withdrawn.has(info.alias)) {
      const oldMarks = (marksOf.get(info.alias) || []).filter((t) => !Array.isArray(t.ids))
      if (oldMarks.some((t) => !claimed(t))) unresolved.push(info.id)
    }
  }

  const doomed = new Map(containers.map((c) => [c.name, new Set()]))
  const removalKeys = new Set()
  const keptKeys = new Set()
  for (const info of infos) {
    const gone = confirmed.has(info.id)
    if (gone) doomed.get(info.c).add(info.i)
    const keys = gone ? removalKeys : keptKeys
    keys.add(info.id)
    if (ownsAlias(info)) keys.add(info.alias)
  }
  const eventKeys = new Set([...withdrawn, ...removalKeys].filter((k) => !keptKeys.has(k) && !shared.has(k)))
  const riskyKeys = new Set([...withdrawn].filter((k) => shared.has(k)))

  // 库里主键和内容身份对不上、又牵涉到撤回：按主键删和按内容删会删到不同的经历上，分不清
  let pkConflicts = 0
  for (const info of infos) {
    if (info.pk === null || info.pk === info.id) continue
    if (withdrawn.has(info.pk) || withdrawn.has(info.id) || confirmed.has(info.pk) || confirmed.has(info.id) || eventKeys.has(info.pk)) pkConflicts += 1
  }
  return { doomed, removedIds: confirmed, eventKeys, withdrawn, unresolved, riskyKeys, pkConflicts }
}

// 事件 JSONL：文件名 → 指向经历的字段（和 erase.js 的 EVENT_FILES 一致；封存、章节不在里面）
export const EVENT_OWNERS = Object.freeze([
  { name: 'later-events.jsonl', keys: ['id'] },
  { name: 'recall-events.jsonl', keys: ['id'] },
  { name: 'unfinished-events.jsonl', keys: ['id'] },
  { name: 'link-events.jsonl', keys: ['from', 'to'] },
  { name: 'fact-events.jsonl', keys: ['expId'] }
])

/** 一行事件指向的经历 id（按这个文件自己的字段） */
export function ownersOf(row, keys) {
  if (!row || typeof row !== 'object') return []
  const out = []
  for (const k of keys) if (row[k] !== undefined && row[k] !== null && row[k] !== '') out.push(String(row[k]))
  return out
}

// 库里的事件种类 → 指向经历的字段。exp_id 是写入时按同一字段算出来的索引（later/recall/unfinished 是 id，link 是 from）。
export const STORE_EVENT_OWNERS = Object.freeze({ later: ['id'], recall: ['id'], unfinished: ['id'], link: ['from', 'to'] })

function coded(message, code) {
  return Object.assign(new Error(message), { code })
}

function parseJson(text) {
  try { return JSON.parse(text) } catch { return null }
}

/** 库里的全部经历行：[{ rid, pk, text, row }]（给 planJoint 用）；没有库返回 null */
export function readStoreEntries(dir) {
  const db = openDatabase(dir)
  if (!db) return null
  try {
    return db.prepare('SELECT rowid AS rid, id, json FROM records').all()
      .map((r) => ({ rid: r.rid, pk: String(r.id), text: String(r.json), row: parseJson(r.json) }))
  } finally {
    try { db.close() } catch { }
  }
}

/** 库里的事件有没有挂在这些键上的（不看种类之外的东西；给「共用旧 id 上有没有事件」用） */
export function storeEventsOn(dir, keys) {
  if (!keys.size) return 0
  const db = openDatabase(dir)
  if (!db) return 0
  try {
    let n = 0
    for (const e of db.prepare('SELECT kind, exp_id, json FROM events').all()) {
      const fields = STORE_EVENT_OWNERS[e.kind]
      if (!fields) continue
      if (keys.has(String(e.exp_id)) || ownersOf(parseJson(e.json), fields).some((id) => keys.has(id))) n += 1
    }
    return n
  } finally {
    try { db.close() } catch { }
  }
}

/**
 * 从库里删掉 planJoint 认定的记录（按 rowid），以及事件里指向 keys 的那些。
 * 事件的索引（exp_id）和内容（json 里的 id / from）对不上、又牵涉到 keys 时，不猜归属，整次拒绝（一行都不改）。
 * refreshSources：剔之前库和 JSONL 对得上时为 true，删完把 sources 刷成现在 JSONL 的字节数；否则写 -1，让库继续保持过期。
 */
export function purgeStore(dir, entries, doomedIdx, keys, { refreshSources = false } = {}) {
  const db = openDatabase(dir)
  if (!db) return { records: 0, events: 0 }
  try {
    const doomedRowids = [...doomedIdx].map((i) => entries[i].rid)
    const evRows = db.prepare('SELECT seq, kind, exp_id, json FROM events').all()
    const doomedSeqs = []
    let conflicts = 0
    for (const e of evRows) {
      const fields = STORE_EVENT_OWNERS[e.kind]
      if (!fields) continue
      const owners = ownersOf(parseJson(e.json), fields)
      const index = String(e.exp_id)
      const touched = keys.has(index) || owners.some((id) => keys.has(id))
      if (!touched) continue
      if (!owners.length || owners[0] !== index) { conflicts += 1; continue }
      if (owners.some((id) => keys.has(id))) doomedSeqs.push(e.seq)
    }
    if (conflicts) {
      throw coded('memory.sqlite 里有 ' + conflicts + ' 行事件的索引和内容指向的经历对不上，又牵涉到撤回过的经历，分不清归属。', 'IMPORT_STORE_INDEX_CONFLICT')
    }
    if (!doomedRowids.length && !doomedSeqs.length) return { records: 0, events: 0 }

    db.exec('PRAGMA secure_delete = ON')
    beginImmediate(db)
    try {
      const delRec = db.prepare('DELETE FROM records WHERE rowid = ?')
      for (const rid of doomedRowids) delRec.run(rid)
      const delEv = db.prepare('DELETE FROM events WHERE seq = ?')
      for (const seq of doomedSeqs) delEv.run(seq)
      if (refreshSources) writeSources(db, sourceSizes(dir))
      else writeSources(db, Object.fromEntries(SOURCE_FILES.map((n) => [n, -1])))
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { }
      throw error
    }
    return { records: doomedRowids.length, events: doomedSeqs.length }
  } finally {
    try { db.close() } catch { }
  }
}

/** 剔完之后复读：库里还有几行属于撤回过的经历（记录按主键和内容身份两头看，事件按索引和内容两头看） */
export function storeLeftovers(dir, removedIds, keys) {
  const db = openDatabase(dir)
  if (!db) return 0
  try {
    let left = 0
    for (const r of db.prepare('SELECT id, json FROM records').all()) {
      const rec = recordOf(parseJson(r.json))
      if (removedIds.has(String(r.id)) || (rec && removedIds.has(String(rec.id)))) left += 1
    }
    for (const e of db.prepare('SELECT kind, exp_id, json FROM events').all()) {
      const fields = STORE_EVENT_OWNERS[e.kind]
      if (!fields) continue
      if (keys.has(String(e.exp_id)) || ownersOf(parseJson(e.json), fields).some((id) => keys.has(id))) left += 1
    }
    return left
  } finally {
    try { db.close() } catch { }
  }
}
