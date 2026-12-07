// 导入备份时，哪些经历和事件属于撤回过的经历。
//
// 归属规则和撤回时（erase.js 的 analyse）一样，不另起一套：
//   · 当前 id 在墓碑里 → 这条是撤回过的；
//   · 旧 id（0.10 之前按分钟算的那个）只在它**独占**时才算数：几条经历共用、或者被另一条经历当成显式 id 用了，就不算；
//   · 只靠旧 id 对上的，还要用墓碑里记的「删除前那一行的哈希」核对是不是同一行——旧 id 是按分钟算的，
//     别的快照里同一分钟的另一条经历也可能用它。哈希对不上：新格式墓碑（记了 ids）说明不是同一条，留着；
//     旧格式墓碑（没记 ids）分不清，报出来由调用方拒绝导入。
//   · 显式 id 恰好是分钟格式（exp_legacy_ + 12 位数字）、又在墓碑里：墓碑里的这个 id 可能是别的经历的旧 id，
//     没有哈希佐证就分不清，同样报出来拒绝导入。
// 要删的事件：墓碑里的 id + 被删经历的当前 id + 它独占的旧 id；留下来的经历自己的 id 和它独占的旧 id 上挂的事件不动。
// 事件种类和撤回时一样：后记、想起、没弄完按 id，联想按两头，事实键按 expId。封存事件保留（撤回时也保留），章节不指向经历。
import crypto from 'node:crypto'
import { internals as expInternals } from './self-experience.js'
import { openDatabase, beginImmediate, writeSources, sourceSizes, SOURCE_FILES } from './sqlite-store.js'

/** 一行的哈希：和墓碑里记的口径一样（不含行尾换行；CRLF 的 \r 也不算） */
export const lineHash = (text) => crypto.createHash('sha256').update(String(text).replace(/\r$/, ''), 'utf8').digest('hex')

// 分钟格式的旧 id：exp_legacy_ + 年月日时分（12 位数字）
const MINUTE_ID = /^exp_legacy_[0-9]{12}$/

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
 * entries：[{ text, row }]，text 是这一行的原文（和墓碑里的哈希核对用），row 是解析出来的对象（解析不了就是 null）。
 * tombRows：校验过的墓碑行。
 * 返回 { doomed: Set<下标>, removedIds, removalKeys, keptKeys, withdrawn, eventKeys, unresolved }：
 *   removedIds  被删经历的当前 id；removalKeys 再加上它们独占的旧 id；
 *   keptKeys    留下来的经历自己的 id 和它独占的旧 id；withdrawn 墓碑里的全部 id；
 *   eventKeys   这一个容器自己算出来的事件键 = (withdrawn ∪ removalKeys) − keptKeys（只有一个容器时直接用它）。
 */
export function planWithdrawal(entries, tombRows) {
  const withdrawn = withdrawnIds(tombRows)
  const marksOf = new Map()
  for (const t of tombRows || []) {
    for (const k of withdrawnIds([t])) {
      if (!marksOf.has(k)) marksOf.set(k, [])
      marksOf.get(k).push(t)
    }
  }
  const infos = entries.map((e, i) => {
    const rec = recordOf(e && e.row)
    return rec ? { i, text: e.text, id: String(rec.id), alias: rec.formerId ? String(rec.formerId) : '' } : null
  })
  const owners = new Map()
  const explicit = new Set()
  for (const info of infos) {
    if (!info) continue
    if (!info.alias) explicit.add(info.id)
    else owners.set(info.alias, (owners.get(info.alias) || 0) + 1)
  }
  const ownsAlias = (info) => Boolean(info.alias) && owners.get(info.alias) === 1 && !explicit.has(info.alias)
  const hashMatches = (key, info) => (marksOf.get(key) || []).some((t) => String(t.hash || '') === lineHash(info.text))

  const doomed = new Set()
  const unresolved = []
  for (const info of infos) {
    if (!info) continue
    if (withdrawn.has(info.id)) {
      // 显式 id 是分钟格式：墓碑里的它可能是别的经历的旧 id。哈希对上才删，对不上分不清
      if (!info.alias && MINUTE_ID.test(info.id) && !hashMatches(info.id, info)) { unresolved.push(info.id); continue }
      doomed.add(info.i)
      continue
    }
    if (!info.alias || !withdrawn.has(info.alias)) continue
    if (hashMatches(info.alias, info)) { doomed.add(info.i); continue }
    // 新格式的墓碑记着撤回那条的当前 id：当前 id 没对上，就不是同一条，留着。
    // 旧格式的墓碑只记了一个旧 id：哈希又对不上（那一行后来被改写过、或者同一分钟有别的经历），分不清，交给调用方拒绝。
    if ((marksOf.get(info.alias) || []).some((t) => !Array.isArray(t.ids))) unresolved.push(info.id)
  }

  const removedIds = new Set()
  const removalKeys = new Set()
  const keptKeys = new Set()
  for (const info of infos) {
    if (!info) continue
    const keys = doomed.has(info.i) ? removalKeys : keptKeys
    if (doomed.has(info.i)) removedIds.add(info.id)
    keys.add(info.id)
    if (ownsAlias(info)) keys.add(info.alias)
  }
  const eventKeys = new Set([...withdrawn, ...removalKeys].filter((k) => !keptKeys.has(k)))
  return { doomed, removedIds, removalKeys, keptKeys, withdrawn, eventKeys, unresolved }
}

/**
 * 两个容器（JSONL、库）的结果合起来。要删的事件键 = (墓碑 id ∪ 两边被删经历的 id 和旧 id) − 任何一边留下来的经历的 id 和旧 id。
 * 一个键在一边因为删经历而要删、在另一边却属于留下来的经历：两边对不上，放进 conflicts，由调用方拒绝导入。
 */
export function mergePlans(plans) {
  const withdrawn = new Set()
  const removalKeys = new Set()
  const keptKeys = new Set()
  const removedIds = new Set()
  for (const p of plans) {
    for (const k of p.withdrawn) withdrawn.add(k)
    for (const k of p.removalKeys) removalKeys.add(k)
    for (const k of p.keptKeys) keptKeys.add(k)
    for (const k of p.removedIds) removedIds.add(k)
  }
  const conflicts = [...removalKeys].filter((k) => keptKeys.has(k))
  const eventKeys = new Set([...withdrawn, ...removalKeys].filter((k) => !keptKeys.has(k)))
  return { eventKeys, removedIds, conflicts }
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
const STORE_EVENT_OWNERS = Object.freeze({ later: ['id'], recall: ['id'], unfinished: ['id'], link: ['from', 'to'] })

function coded(message, code) {
  return Object.assign(new Error(message), { code })
}

function parseJson(text) {
  try { return JSON.parse(text) } catch { return null }
}

/**
 * 读库，按同一套规则算出要删的记录（不动库）。记录的主键和内容里的 id 对不上、又牵涉到撤回过的 id 时，分不清归属，抛错。
 * 返回 { plan, recRows }；没有库返回 null。
 */
export function planStore(dir, tombRows) {
  const db = openDatabase(dir)
  if (!db) return null
  try {
    const recRows = db.prepare('SELECT rowid AS rid, id, json FROM records').all()
    const entries = recRows.map((r) => ({ text: String(r.json), row: parseJson(r.json) }))
    const plan = planWithdrawal(entries, tombRows)
    const withdrawn = withdrawnIds(tombRows)
    let conflicts = 0
    entries.forEach((e, i) => {
      const rec = recordOf(e.row)
      const pk = String(recRows[i].id)
      const inner = rec ? String(rec.id) : ''
      if (pk !== inner && (withdrawn.has(pk) || withdrawn.has(inner) || plan.doomed.has(i))) conflicts += 1
    })
    if (conflicts) {
      throw coded('memory.sqlite 里有 ' + conflicts + ' 条记录的主键和内容里的 id 对不上，又牵涉到撤回过的经历，分不清归属。', 'IMPORT_STORE_INDEX_CONFLICT')
    }
    return { plan, recRows }
  } finally {
    try { db.close() } catch { }
  }
}

/**
 * 从库（memory.sqlite）里删掉 planStore 算出来的记录，以及事件里指向 keys 的那些（keys 是两个容器合起来的事件键）。
 * 事件的索引（exp_id）和内容（json 里的 id / from）对不上、又牵涉到 keys 时，不猜归属，整次拒绝（一行都不改）。
 * refreshSources：剔之前库和 JSONL 对得上时为 true，删完把 sources 刷成现在 JSONL 的字节数；否则写 -1，让库继续保持过期。
 */
export function purgeStore(dir, stored, keys, { refreshSources = false } = {}) {
  const db = openDatabase(dir)
  if (!db) return { records: 0, events: 0 }
  try {
    const doomedRowids = [...stored.plan.doomed].map((i) => stored.recRows[i].rid)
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

/** 剔完之后复读：库里还有几行属于撤回过的经历（记录按同一套规则重新算；事件按主键和内容两头都看） */
export function storeLeftovers(dir, tombRows, keys) {
  const db = openDatabase(dir)
  if (!db) return 0
  try {
    const recRows = db.prepare('SELECT id, json FROM records').all()
    const plan = planWithdrawal(recRows.map((r) => ({ text: String(r.json), row: parseJson(r.json) })), tombRows)
    let left = plan.doomed.size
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
