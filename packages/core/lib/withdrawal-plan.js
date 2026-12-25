// 导入备份时，哪些经历和事件属于撤回过的经历。
//
// 统一身份 ① 收尾（brief-fix2-conservative）：这一块改成保守规则，只认能证明的，拿不准就拒绝导入。
//   · 被撤回过、要剔掉的身份，必须同时满足：它的当前 id 等于某条墓碑的 basis.cur（旧墓碑：id 或 ids 里的某项），
//     并且它在备份里第一行的哈希（任何一个容器里的第一行）等于**同一条**墓碑记的 hash。
//   · 备份里别的身份，只要当前 id 或任何原始旧 id 出现在墓碑的键里，就分不清，整次拒绝（IMPORT_TOMBSTONE_UNCERTAIN）。
//     不再按 basis、ids、键的样子去判断归属。
//   · 剔掉的事件：被证明的身份在备份里的 S（当前 id 和它在备份里独占的强旧 id）上的事件。别的事件一行都不动。
//   · 两个容器（JSONL 和 memory.sqlite）里的同一行只算一次（按当前 id 和原始旧 id 取各容器出现次数的最大值）。
//   · 剔完之后由调用方在剔完的数据上再核一遍可见性（visibilityOf / newlyVisible），剔前看不见、剔后看得见就拒绝。
// 事件种类和撤回时一样：后记、想起、没弄完按 id，联想按两头，事实键按 expId。封存事件保留，章节不指向经历。
import crypto from 'node:crypto'
import { openDatabase, beginImmediate, rewriteStore, writeSources, sourceVersions, invalidateSources, STORE_EVENT_OWNERS, judgeStoreEvent } from './sqlite-store.js'
import { buildIdentityTable, classifyRow, sealState } from './identity.js'
import { lastActions } from './seal-events.js'

/** 一行的哈希：和墓碑里记的口径一样（不含行尾换行；CRLF 的 \r 也不算） */
export const lineHash = (text) => crypto.createHash('sha256').update(String(text).replace(/\r$/, ''), 'utf8').digest('hex')

/** 墓碑里出现过的所有 id（id 和 ids） */
export function withdrawnIds(tombRows) {
  const out = new Set()
  for (const t of tombRows || []) {
    if (t && t.id) out.add(String(t.id))
    if (t && Array.isArray(t.ids)) for (const id of t.ids) if (id) out.add(String(id))
  }
  return out
}

/** 墓碑的全部键（规格 1.2 的 TK）：id、ids、ambiguousIds、basis.cur / own / shared */
export function tombKeys(tombRows) {
  const out = new Set()
  for (const t of tombRows || []) {
    if (!t) continue
    for (const k of [t.id, ...(t.ids || []), ...(t.ambiguousIds || [])]) if (k) out.add(String(k))
    if (t.basis) for (const k of [t.basis.cur, ...(t.basis.own || []), ...(t.basis.shared || [])]) if (k) out.add(String(k))
  }
  return out
}

// 这些墓碑说撤回了哪几条：只算撤回那条自己的当前 id，不算共用的、说不准归谁的旧 id
export function withdrawnCurs(tombRows) {
  return new Set((tombRows || []).flatMap((t) => (t.basis ? [t.basis.cur] : [t.id, ...(t.ids || [])])).filter(Boolean).map(String))
}

// 这条墓碑说的是不是「当前 id 为 cur 的那条被撤回了」：新墓碑只看 basis.cur，旧墓碑看 id 和 ids
const namesCur = (t, cur) => (t.basis ? t.basis.cur === cur : (t.id === cur || (Array.isArray(t.ids) && t.ids.includes(cur))))

// 同一行同时在 JSONL 和库里，是同一份数据的两个副本：按（当前 id，原始旧 id）取各容器出现次数的最大值，不相加；
// 同一容器里的重复行仍各算一行（1.3 的 rowCount 按物理行）。
function mergedRows(perContainer) {
  const best = new Map()
  for (const list of perContainer) {
    const groups = new Map()
    for (const info of list) {
      const key = JSON.stringify([info.cls.cur, info.cls.raw])
      if (!groups.has(key)) groups.set(key, [])
      groups.get(key).push(info.raw)
    }
    for (const [key, rows] of groups) if (!best.has(key) || best.get(key).length < rows.length) best.set(key, rows)
  }
  return [...best.values()].flat()
}

/**
 * containers：[{ name, entries: [{ text, row, pk? }] }]，text 是这一行的原文（和墓碑哈希核对），row 是解析结果，
 * pk 是库里这一行的主键（只有库有）。tombRows：校验过的墓碑行。
 * 返回 {
 *   doomed: Map<容器名, Set<下标>>, removedIds: Set<被删经历的当前 id>, eventKeys: Set<id>,
 *   withdrawn: Set<墓碑 id/ids>, uncertain: 分不清的身份数, pkConflicts: 库里主键和内容身份对不上、又牵涉到撤回的行数
 * }
 */
export function planJoint(containers, tombRows) {
  const marks = (tombRows || []).filter(Boolean)
  const withdrawn = withdrawnIds(marks)
  const TK = tombKeys(marks)

  const infos = []
  for (const c of containers) {
    c.entries.forEach((e, i) => {
      const cls = classifyRow(e && e.row)
      if (!cls.ok) return // 坏行不归任何身份；读取端会整库拒读，这里不替它判断
      infos.push({ c: c.name, i, text: e.text, hash: lineHash(e.text), id: cls.cur, cls, raw: e.row, pk: e.pk === undefined ? null : String(e.pk) })
    })
  }
  // 备份自己的原始认领（不看任何墓碑）：S 是当前 id 加上在这份备份里只有它一行在用的旧 id
  const backupTable = buildIdentityTable(mergedRows(containers.map((c) => infos.filter((info) => info.c === c.name))), [])

  const byCur = new Map()
  for (const info of infos) {
    if (!byCur.has(info.id)) byCur.set(info.id, [])
    byCur.get(info.id).push(info)
  }

  const confirmed = new Set()
  let uncertain = 0
  for (const [cur, list] of byCur) {
    const keys = new Set([cur])
    for (const info of list) if (info.cls.raw) keys.add(info.cls.raw)
    if (![...keys].some((k) => TK.has(k))) continue
    // 每个容器里这条身份的第一行；任何一个容器的第一行哈希等于「说它的那条墓碑」的哈希，就算证明了
    const firstHashes = new Set(containers.map((c) => list.find((info) => info.c === c.name)).filter(Boolean).map((info) => info.hash))
    // 代码审3-应改1：碰到这个身份（当前 id 或任何原始旧 id 在它的键里）的墓碑，每一条都必须能证明：
    // 说的就是这个当前 id，并且哈希等于它的第一行。有一条证明不了就不算证明。
    const touching = marks.filter((t) => [...tombKeys([t])].some((k) => keys.has(k)))
    const proven = touching.length > 0 && touching.every((t) => namesCur(t, cur) && firstHashes.has(String(t.hash || '')))
    if (proven) confirmed.add(cur)
    else uncertain += 1
  }

  const doomed = new Map(containers.map((c) => [c.name, new Set()]))
  const eventKeys = new Set()
  for (const info of infos) if (confirmed.has(info.id)) doomed.get(info.c).add(info.i)
  for (const cur of confirmed) for (const k of backupTable.byCur.get(cur)?.S || [cur]) eventKeys.add(k)

  // 库里主键和内容身份对不上、又牵涉到撤回：按主键删和按内容删会删到不同的经历上，分不清
  let pkConflicts = 0
  for (const info of infos) {
    if (info.pk === null || info.pk === info.id) continue
    if (TK.has(info.pk) || TK.has(info.id) || confirmed.has(info.pk) || confirmed.has(info.id) || eventKeys.has(info.pk)) pkConflicts += 1
  }
  return { doomed, removedIds: confirmed, eventKeys, withdrawn, uncertain, pkConflicts }
}

/**
 * 剔前剔后各算一次：每个身份看不看得见、每一行事件看不看得见（规格 1.4、1.5 的 H_all）。
 * records：经历原始行；eventLines：[{ group, text, row, keys }]；sealRows：封存日志的合法行（按顺序）；tombRows：墓碑。
 */
export function visibilityOf(records, eventLines, sealRows, tombRows) {
  const table = buildIdentityTable(records, tombRows)
  const state = sealState(table, lastActions({ rows: sealRows || [], bad: 0 }))
  const identities = new Map([...state.byCur].map(([cur, one]) => [cur, one.isHidden]))
  // 键现在归谁（S 含这个键的身份）：剔行可能让共用的旧 id 变成某一条的强旧 id，事件就换了主人
  const ownerOf = new Map()
  for (const identity of table.identities) {
    for (const k of identity.S) ownerOf.set(k, [...(ownerOf.get(k) || []), identity.cur])
  }
  // 代码审3-阻断1：不看事件行上的行内 sealed 标记——读取端并不都遵守它，不能当成永久隐藏。
  // 只按归属键在不在 H_all、归属有没有变来比。
  const lines = (eventLines || []).map((e) => ({
    group: e.group,
    text: e.text,
    hidden: e.keys.some((k) => state.H_all.has(k)),
    owners: JSON.stringify(e.keys.map((k) => (ownerOf.get(k) || []).slice().sort()))
  }))
  return { identities, lines }
}

/** 剔前看不见、剔后看得见的身份，加上剔前看不见、剔后看得见或换了主人的事件行，一共几个（只数，不报 id） */
export function newlyVisible(before, after) {
  let n = 0
  for (const [cur, hidden] of after.identities) if (!hidden && before.identities.get(cur) === true) n += 1
  const prev = new Map()
  for (const line of before.lines) {
    const k = line.group + '\u0000' + line.text
    const seen = prev.get(k)
    prev.set(k, { hidden: (seen ? seen.hidden : true) && line.hidden, owners: seen && seen.owners !== line.owners ? null : line.owners })
  }
  for (const line of after.lines) {
    const was = prev.get(line.group + '\u0000' + line.text)
    if (!was) continue
    if ((was.hidden && !line.hidden) || was.owners !== line.owners) n += 1
  }
  return n
}

/** 库里的事件行（含封存），给剔前剔后的可见性核对用 */
export function readStoreEventLines(dir) {
  const db = openDatabase(dir, { readOnly: true })
  if (!db) return { events: [], seals: [] }
  try {
    const events = []
    const seals = []
    for (const e of db.prepare('SELECT seq, kind, json FROM events ORDER BY seq').all()) {
      const row = parseJson(e.json)
      if (e.kind === 'seal') { if (row && typeof row.id === 'string' && (row.action === 'seal' || row.action === 'unseal')) seals.push(row); continue }
      const fields = STORE_EVENT_OWNERS[e.kind]
      if (!fields) continue
      events.push({ group: 'sqlite:' + e.kind, text: String(e.json), row, keys: ownersOf(row, fields) })
    }
    return { events, seals }
  } finally {
    try { db.close() } catch { }
  }
}

// 一行算不算「一条经历」：统一分类器（规格 1.1）；剔完复读时用
function recordOf(row) {
  const cls = classifyRow(row)
  return cls.ok ? { id: cls.cur } : null
}

// 事件 JSONL：文件名 → 指向经历的字段（和 erase.js 的 EVENT_FILES 一致；封存、章节不在里面）
export const EVENT_OWNERS = Object.freeze([
  { name: 'later-events.jsonl', keys: ['id'] },
  { name: 'recall-events.jsonl', keys: ['id'] },
  { name: 'unfinished-events.jsonl', keys: ['id'] },
  { name: 'link-events.jsonl', keys: ['from', 'to'] },
  { name: 'fact-events.jsonl', keys: ['expId'] }
])

// 夜间整理的建议（tools/nightly-consolidate.mjs 写）：抄着经历的话，撤回和导入剔除时一起删；
// 它不决定谁看得见，所以不放进 EVENT_OWNERS。它是算出来的，丢了能重算，所以可以放手删：
// 牵涉到墓碑里任何一个键的、解析不了说不清抄了谁的，都删，不像别的事件文件那样遇到坏行就整次拒绝。
// 合不合格只有这一份判据，整理工具读的时候也用它：两边松紧不一样的话，工具拒读的行撤回却当成「跟这条无关」留下。
const text = (v) => typeof v === 'string'
export const isConsolidateEvent = (row) => Boolean(row && typeof row === 'object' && row.v === 1
  && text(row.type) && row.type && text(row.id) && row.id
  && Array.isArray(row.ids) && row.ids.length && row.ids.every((id) => text(id) && id)
  && text(row.at) && !Number.isNaN(Date.parse(row.at)) && text(row.day) && row.day && text(row.summary) && text(row.reason))
// 按意思找要用的向量（vector-file.js）：一行是一段字的，id 是它抄自哪一条，有 cut 的只算了开头那么多个字；type 是 probe 的那行只用来认模型、记它认得哪种话，谁的字都不是。
// 从向量能猜出原文说的大概是什么，所以经历撤回了，它也得一起没
export const isVectorLine = (row) => Boolean(row && typeof row === 'object' && row.v === 1
  && text(row.model) && row.model && text(row.vector) && row.vector
  && ((row.type === 'probe' && ['zh', 'en'].every((language) => typeof row.languages?.[language] === 'boolean')) || (row.type === 'text' && text(row.id) && row.id && text(row.hash) && /^[0-9a-f]{64}$/.test(row.hash)
    && (row.cut === undefined || (Number.isSafeInteger(row.cut) && row.cut > 0)))))
export const DERIVED_OWNERS = Object.freeze([
  { name: 'consolidate-events.jsonl', short: 'consolidate', keys: ['ids'], valid: isConsolidateEvent },
  { name: 'meaning-vectors.v1.jsonl', short: 'vectors', keys: ['id'], valid: isVectorLine }
])

/** 一行事件指向的经历 id（按这个文件自己的字段；字段是数组时每一项都算） */
export function ownersOf(row, keys) {
  if (!row || typeof row !== 'object') return []
  const out = []
  for (const k of keys) for (const id of [row[k]].flat()) if (id !== undefined && id !== null && id !== '') out.push(String(id))
  return out
}

// 库里的事件种类 → 指向经历的字段（定义在 sqlite-store.js，和撤回共用）
export { STORE_EVENT_OWNERS }

function coded(message, code) {
  return Object.assign(new Error(message), { code })
}

function parseJson(text) {
  try { return JSON.parse(text) } catch { return null }
}

/** 库里的全部经历行：[{ rid, pk, text, row }]（给 planJoint 用）；没有库返回 null */
export function readStoreEntries(dir) {
  const db = openDatabase(dir, { readOnly: true })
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
  const db = openDatabase(dir, { readOnly: true })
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
  const db = openDatabase(dir, { readOnly: false })
  if (!db) return { records: 0, events: 0 }
  try {
    const doomedRowids = [...doomedIdx].map((i) => entries[i].rid)
    const evRows = db.prepare('SELECT seq, kind, exp_id, json FROM events').all()
    const doomedSeqs = []
    let conflicts = 0
    for (const e of evRows) {
      const verdict = judgeStoreEvent(e.kind, e.exp_id, e.json, keys)
      if (verdict === 'conflict') conflicts += 1
      else if (verdict === 'drop') doomedSeqs.push(e.seq)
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
      if (refreshSources) writeSources(db, sourceVersions(dir))
      else invalidateSources(db)
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { }
      throw error
    }
    if (!rewriteStore(db)) throw coded('memory.sqlite 里的行删掉了，但没能把库重写一遍，撤回过的原话可能还留在文件的空闲处。', 'IMPORT_STORE_RESIDUE')
    return { records: doomedRowids.length, events: doomedSeqs.length }
  } finally {
    try { db.close() } catch { }
  }
}

/** 剔完之后复读：库里还有几行属于撤回过的经历（记录按主键和内容身份两头看，事件按索引和内容两头看） */
export function storeLeftovers(dir, removedIds, keys) {
  const db = openDatabase(dir, { readOnly: true })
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
