// 她自己的经历 v2：写下时拍下"当时"，回想分「当时 / 现在」两段；重要的写细，次要的简写
import { clipText, wholeRange } from './text-boundary.js'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import path from 'node:path'
import crypto from 'node:crypto'
import * as recallEvents from './recall-events.js'
import * as laterEvents from './later-events.js'
import * as unfinishedEvents from './unfinished-events.js'
import * as sealEvents from './seal-events.js'
import * as linkEvents from './link-events.js'
import * as factKey from './fact-key.js'
import * as chapterEvents from './chapter-events.js'
import { evidenceWindows } from './evidence-windows.js'
import { relabelWindows } from './event-evidence.js'
import { queryTerms, requiredOverlap, matchedTerms, normalizeText, contentUnits, coverage, MIN_COVER } from './query-match.js'
import { hybridRank } from './hybrid-recall.js'
import { embedRank } from './embed-recall.js'
import { expandHits } from './graph-expand.js'
import { parseAsOf, before, dayOf, localDay } from './as-of.js'
import { readSnapshot, appendToStore } from './sqlite-store.js'
import { similarOptions, pickSimilar } from './similar-write.js'
import { readLines, readLinesAsync } from './jsonl-stream.js'
import { fsyncDir, withWriteLock } from './file-lock.js'
import * as metrics from './metrics.js'
import { isImaginedRow, carriesImagined, NOT_AN_EXPERIENCE } from './imagined-mark.js'
import { openView, wantsFullView, dropMarked, sealedSwitch, publicViewOptions, notFoundMessage, assertSealReadable } from './visibility.js'
import { legacyId, classifyRow, buildIdentityTable, sealState, isExperienceKey, idIsOccupied } from './identity.js'
import { writeFailure, inputError } from './write-receipt.js'
import * as tombstones from './tombstones.js'
import { fileVersion } from './file-version.js'
import { assertSealStorage } from './seal-storage.js'
import { memoryVersions, versionsCompatible, memoryChanged, withConsistentRead, withConsistentReadAsync, assertVersionsUnchanged, internals as consistentInternals } from './consistent-read.js'
import { joinLines } from './stored-lines.js'
import { notesSince } from './refs-updated.js'

const FILE = 'self-experience.jsonl'
const WEIGHTS = new Set(['important', 'normal', 'minor'])

// 坏行不再静默跳过：返回解析失败的行数，展示路径（strict）遇到坏行直接拒绝。
// 写入路径用非 strict：追加一条新记录不会碰坏行，坏行原样留在文件里等人工修复。
//
// 逐行读，不整读文件（见 jsonl-stream.js）。只跳过 trim 后为空的行，
// 解析的是**原样那一行**（不先 trim，行首带 BOM 的行照旧算坏行）。
// 0.40 起多一种坏行：想象抽屉的行（imagined: true）混进了经历文件。它不是一件发生过的事，
// 不能读成经历；原始字节不动，按坏行报出来（默认读取照旧 fail closed，见 readAll）。
function parseRecordLine(text) {
  let row
  try { row = JSON.parse(text) } catch { return { bad: true } }
  if (isImaginedRow(row)) return { bad: true, imagined: true }
  const classified = classifyRow(row)
  return classified.ok ? { row, classified } : { bad: true }
}

function* recordLines(dir, { withOffset = false } = {}) {
  const file = path.join(dir, FILE)
  let fd
  try {
    fd = fs.openSync(file, 'r')
  } catch (error) {
    if (error.code === 'ENOENT') return
    // 只有"还没有这个文件"能当空；权限、是目录、坏盘必须报出来，不能当成 0 条
    throw experienceUnreadable(error)
  }
  try {
    for (const line of readLines(fd)) {
      if (!line.text.trim()) continue
      const rec = parseRecordLine(line.text)
      if (rec.bad && !rec.imagined && line.offset + line.bytes === fs.fstatSync(fd).size) rec.tail = true
      yield withOffset ? { ...rec, offset: line.offset, bytes: line.bytes } : rec
    }
  } finally {
    fs.closeSync(fd)
  }
}

// 同上，异步那份（iterate / page 用）。读不出来的错误同样要报出来。
// withOffset：分页要把每行在文件里的字节位置一起记下来（之后只回读这一页，不扫全文件）
async function* recordLinesAsync(dir, { withOffset = false } = {}) {
  const file = path.join(dir, FILE)
  let fh
  try {
    fh = await fsp.open(file, 'r')
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw experienceUnreadable(error)
  }
  try {
    for await (const line of readLinesAsync(fh)) {
      if (!line.text.trim()) continue
      const rec = parseRecordLine(line.text)
      yield withOffset ? { ...rec, offset: line.offset, bytes: line.bytes } : rec
    }
  } finally {
    await fh.close()
  }
}

function readAll(dir, { strict = false } = {}) {
  const rows = []
  const classified = []
  let bad = 0
  let imagined = 0
  let tail = false
  for (const rec of recordLines(dir)) {
    if (rec.bad) {
      bad += 1
      tail = rec.tail
      if (rec.imagined) imagined += 1
    } else { rows.push(rec.row); classified.push(rec.classified) }
  }
  if (strict && bad > 0) {
    const error = experienceCorrupt(bad, imagined)
    if (bad === 1 && tail) {
      error.message += 'self-experience.jsonl 末行没有换行。停写并另存原文件，核对备份和库，有整行就还原。只有确认是未存成的追加，才移除最后一个换行后的残片再重读。（Stop writes and save the original. Check backups and SQLite for the full last line and restore it. Only for a confirmed incomplete append, remove the fragment after the last newline and retry.）'
      error.publicMessage = true
    }
    throw error
  }
  return { rows, classified, bad }
}

function experienceCorrupt(bad, imagined = 0) {
  const note = imagined > 0 ? '（其中 ' + imagined + ' 行是想象抽屉的行，不该在经历文件里）' : ''
  const error = new Error('经历文件有 ' + bad + ' 行无法解析' + note + '：这里少了她写下的记录，不能当成空的照常展示（先备份再修复）。')
  error.code = 'EXPERIENCE_CORRUPT'
  error.bad = bad
  return error
}

function experienceUnreadable(cause) {
  const error = new Error('经历文件读不出来（' + FILE + '）：' + String(cause && cause.message ? cause.message : cause))
  error.code = 'EXPERIENCE_UNREADABLE'
  error.cause = cause
  return error
}

// 坏行计数（体检 / 工具用）：解析失败的行数。读文件本身失败仍然抛，不当成"0 行坏行"
export function badLines(dir) {
  return readAll(dir).bad
}

// 事件文件：只有"还没有这个文件"能当空。读不出来（权限、是目录、坏盘）必须报出来，
// 否则正文可读、事件读不了时，这里会当成"她没想起过、也没后记、没结过案"，替她编一段空白。
function eventsUnreadable(file, cause) {
  const error = new Error('事件日志读不出来（' + path.basename(file) + '）：' + String(cause && cause.message ? cause.message : cause))
  error.code = 'EVENTS_UNREADABLE'
  error.cause = cause
  return error
}

function readEvents(dir, eventsFile, read, onError = null) {
  const file = eventsFile(dir)
  try {
    const st = fs.statSync(file)
    if (!st.isFile()) throw Object.assign(new Error('not a regular file'), { code: 'EISDIR' })
    const fd = fs.openSync(file, 'r')
    fs.closeSync(fd)
  } catch (error) {
    // 还没有这组事件：当空是如实的
    if (error.code === 'ENOENT') return read()
    if (onError) return onError(file, error)
    throw eventsUnreadable(file, error)
  }
  try { return read() } catch (error) {
    if (onError) return onError(file, error)
    throw eventsUnreadable(file, error)
  }
}

// 字段上限：写的时候超了就报错，不静默截断
export const LIMITS = { text: 2000, scene: 500, thought: 1000, unfinished: 300, feelings: 8, feelingWord: 20, kind: 20, laterThought: 1000, laterReason: 200, refs: 8 }

// 感觉词：逗号分隔的字符串或数组都收；去空白、去重；超了就报错，不静默丢
function feelingList(feeling, { name = 'feeling', perWord = false } = {}) {
  const raw = Array.isArray(feeling) ? feeling : String(feeling || '').split(/[,，、]/)
  const out = []
  for (const f of raw.map((x) => String(x || '').trim()).filter(Boolean)) {
    if (perWord && f.length > LIMITS.feelingWord) throw inputError(`${name} item "${f.slice(0, 10)}…" is too long (${f.length}/${LIMITS.feelingWord} chars); write a feeling as a word, not a sentence.（${name} 里的「${f.slice(0, 10)}…」太长（${f.length}/${LIMITS.feelingWord} 字），感觉写成词就好。）`)
    if (!out.includes(f)) out.push(f)
  }
  if (out.length > LIMITS.feelings) throw inputError(`${name} allows at most ${LIMITS.feelings} items; got ${out.length}.（${name} 最多 ${LIMITS.feelings} 个，现在是 ${out.length} 个。）`)
  return out
}

function tooLong(name, value, max) {
  const n = String(value || '').length
  if (n > max) throw inputError(`${name} is too long (${n}/${max} chars); shorten it or split it into two entries.（${name} 太长（${n}/${max} 字），删一些或拆成两条再写。）`)
  return String(value || '')
}

// 旧格式 id（legacyId）与 0.10.0 之前的旧 id（preV010Id）的推法挪到 record-identity.js（可见性判断也要用，那里不会绕成循环依赖）

const DERIVED = ['refsInfo', 'citedBy', 'links', 'via', 'duplicateOf', 'unfinishedState', 'viewAsOf', 'chapters', 'legacy']
function cleanRow(r) {
  const out = { ...r }
  for (const key of DERIVED) delete out[key]
  return out
}

function normalize(r, known = null) {
  const classified = known || classifyRow(r)
  if (!classified.ok) return null
  if (classified.v1) {
    return { ...cleanRow(r), id: classified.cur, weight: WEIGHTS.has(r.weight) ? r.weight : 'normal', later: Array.isArray(r.later) ? r.later : [] }
  }
  return {
    id: classified.cur,
    ...(classified.raw ? { formerId: classified.raw } : {}),
    at: r.at || '',
    day: r.day || localDay(r.at),
    author: 'self',
    source: r.source || 'own-time',
    ...(r.chatKey ? { chatKey: r.chatKey } : {}),
    kind: r.kind || '其它',
    weight: WEIGHTS.has(r.weight) ? r.weight : 'normal',
    then: {
      text: String(r.text || ''), scene: '', feeling: [], thought: String(r.thought || ''), unfinished: '', quote: null, state: null
    },
    later: Array.isArray(r.later) ? r.later : [],
    status: r.status || 'kept',
    ...(r.sealed ? { sealed: r.sealed } : {}),
    // 代码审1-应改9：旧格式行内的想起次数也是代表行的行内值（① 1.6），和 v1 行一样保留，由 mergeRow 决定用不用
    ...(r.recalls !== undefined ? { recalls: r.recalls } : {}),
    ...(r.lastRecalledAt !== undefined ? { lastRecalledAt: r.lastRecalledAt } : {}),
    legacy: true
  }
}

function tombstoneRows(dir, strict = true) {
  if (!dir) return []
  const marks = tombstones.readAll(dir)
  if (strict && marks.bad) {
    const error = new Error('墓碑文件有 ' + marks.bad + ' 行无法解析或不合格')
    error.code = 'TOMBSTONES_CORRUPT'
    error.bad = marks.bad
    throw error
  }
  return marks.rows
}

function identify(dir, { strict = false, strictTombstones = strict } = {}) {
  return identifyRaw(readAll(dir, { strict }), { tombRows: tombstoneRows(dir, strictTombstones) })
}

const ROW_META = new WeakMap()
const rowMeta = (row) => ROW_META.get(row)

function identifyRaw(raw, { tombRows = [] } = {}) {
  const table = buildIdentityTable(raw.rows, tombRows)
  const rows = raw.rows.map((row, index) => normalize(row, table.rows[index])).filter(Boolean)
  const owners = new Map()
  for (let i = 0; i < rows.length; i += 1) {
    const row = rows[i]
    const classified = table.rows[i]
    const identity = table.byCur.get(classified.cur)
    ROW_META.set(row, { identity, classified, line: i })
    if (classified.raw && identity.S.has(classified.raw)) row.formerId = classified.raw
    else delete row.formerId
    if (identity.rows[0] !== classified) row.duplicateOf = identity.cur
    else delete row.duplicateOf
    if (classified.raw) {
      const list = owners.get(classified.raw) || []
      list.push(identity.cur)
      owners.set(classified.raw, list)
    }
  }
  table.normalizedRows = rows
  return { rows, owners, explicit: table.CUR, bad: raw.bad, table }
}

// 出处的一句话摘要：只用来指路，全文用 read / currentView 看
// 索引里也存这一份（buildIndex 的 t24），两处必须同一个口径
const briefText = (s) => {
  const t = String(s || '')
  const chars = [...t]
  return chars.length > 24 ? chars.slice(0, 24).join('') + '…' : t
}
const brief = (r) => ({ id: r.id, day: r.day, text: briefText((r.then && r.then.text) || '') })

// asOf：翻回那天的自己。只保留那一刻之前（含）写下的经历、后记、想起和选择；
// 那之后发生的一律看不见。不传 asOf 就是现在的样子
//
// 坏行（self-experience.jsonl 里有解析不了的行）默认 fail closed：返回的部分经历会
// 把"少了一条"装成"就这些"，召回/书/体检都会当真。要按字节备份、恢复演练、计数这种
// 不展示内容的工具，传 allowCorrupt（导出/恢复那条路走 allowSealCorrupt，含义相同）。
// 数据从哪来：file（默认，原样走各模块的读文件函数，调用顺序与参数和以前一模一样）
// 或 sqlite（一次读事务拿到记录 + 六类事件的快照，再走同一套合并逻辑）。
// 合并逻辑只有一份，所以两个后端在同一份数据上读出来的结果逐条相同。
const BACKENDS = new Set(['file', 'sqlite'])

function backendName(backend) {
  const name = backend === undefined || backend === null || backend === '' ? 'file' : String(backend)
  if (!BACKENDS.has(name)) throw new Error('未知的存储后端：' + name + '（支持 file / sqlite）')
  return name
}

// JSONL 是唯一的权威写入；只写库的旧开关已经移除。
function writeTarget(opts) {
  if (opts && opts.dualWrite === false) {
    throw Object.assign(new Error('dualWrite: false 已移除：JSONL 为准，不能只写库。（DUAL_WRITE_REMOVED）'), { code: 'DUAL_WRITE_REMOVED' })
  }
  return { backend: backendName(opts && opts.backend) }
}

function tableForBackend(dir, backend = 'file', { strict = false } = {}) {
  const raw = backendName(backend) === 'sqlite' ? readSnapshot(dir).records : readAll(dir, { strict })
  return identifyRaw(raw, { tombRows: tombstoneRows(dir, strict) })
}

function namedRow(dir, id, rows, { backend = 'file', includeSealed = false, reason } = {}) {
  const full = wantsFullView({ includeSealed, reason })
  const { table } = tableForBackend(dir, backend, { strict: true })
  const actions = backendName(backend) === 'sqlite'
    ? sealEvents.lastActions(readSnapshot(dir).events.seal, { strict: true })
    : sealEvents.lastActionsByExp(dir, { strict: true })
  const state = sealState(table, actions)
  const hit = state.resolve(id)
  if (hit.kind !== 'found' || (!full && state.byCur.get(hit.cur)?.isHidden)) return null
  return rows.find((row) => row.id === hit.cur) || null
}

function fileSource(dir) {
  return {
    records: (strict) => readAll(dir, { strict }),
    recalls: (until, onError) => readEvents(dir, recallEvents.eventsFile, () => recallEvents.countByExp(dir, { until, includeSealed: true, reason: 'internal:merge' }), onError),
    laterRows: (onError) => readEvents(dir, laterEvents.eventsFile, () => laterEvents.readAll(dir, { includeSealed: true, reason: 'internal:merge' }).rows, onError),
    unfinishedRows: (onError) => readEvents(dir, unfinishedEvents.eventsFile, () => unfinishedEvents.readAll(dir, { includeSealed: true, reason: 'internal:merge' }).rows, onError),
    // 封存：每个键上最后一次动作（含解封、带序号），由 sealedOf 按完整身份重放
    sealed: (until, strict) => sealEvents.lastActionsByExp(dir, { until, strict }),
    linkRows: (onError) => readEvents(dir, linkEvents.eventsFile, () => linkEvents.readAll(dir, { includeSealed: true, reason: 'internal:merge' }).rows, onError),
    chapters: (until, onError) => readEvents(dir, chapterEvents.eventsFile, () => chapterEvents.chapters(dir, { until, internalRaw: true }), onError)
  }
}

// 快照在这里一次读完：拿不到 node:sqlite、没迁移、库不全、JSONL 在迁移后又变过，都在这一步抛（见 sqlite-store.readSnapshot）
function sqliteSource(dir) {
  const snap = readSnapshot(dir)
  const ev = (kind) => snap.events[kind]
  return {
    records: (strict) => {
      if (strict && snap.records.bad > 0) throw experienceCorrupt(snap.records.bad)
      return snap.records
    },
    recalls: (until) => recallEvents.countRows(ev('recall').rows, { until }),
    laterRows: () => ev('later').rows,
    unfinishedRows: () => ev('unfinished').rows,
    sealed: (until, strict) => sealEvents.lastActions(ev('seal'), { until, strict }),
    linkRows: () => ev('link').rows,
    chapters: (until) => chapterEvents.chapterRows(ev('chapter').rows, { until })
  }
}

// 擦除后留下的"共用旧 id"：同一个旧 id 被两条以上经历用过，擦掉其中一条之后，
// 剩下那条会独占这个旧 id，旧后记就会被算到它头上。墓碑里记下了这些 id（ambiguousIds）；
// 读的时候把它们的事件摘掉——"对不上就不归任何人"，擦除不该改变别的记录读出来的样子。
// ambiguousLegacyIds 挪到 record-identity.js（同上）

// 事件侧：两个后端在这里分开，往上走的是同一套合并逻辑（同一份数据读出来逐字段相同）
// currentSeal：默认视图用。封存按「现在」算（见 visibility.js）：翻回那天也按现在的封存表标记，
// 这样那时封存、现在已解封的照常看得见，指路也按现在的口径给摘要
function readSide(src, { until, rawMode, allowSealCorrupt, dir = null, currentSeal = false, table }) {
  // 想起次数：有事件文件就以事件为准；没有事件时才退回旧字段。
  // 读不出来必须报出来（readEvents）：否则会当成"她从没想起过"。
  // rawMode（按字节备份/恢复/计数）不看事件内容，读不出来也不该拦住备份。
  const onEventError = rawMode ? () => new Map() : null
  const counts = src.recalls(until, onEventError)

  // 改主意：旧 later 数组 + later-events 事件，按时间合并
  const laterRows = src.laterRows(onEventError)

  // 没弄完的事后来怎么样了：想通 / 暂放 / 再接着想
  const unfinishedRows = src.unfinishedRows(onEventError)

  // 她选择封存的：不再被主动想起，但还在。
  // 读不出来就抛出去，不能当成"什么都没封存"——否则正文可读、日志读不了时，
  // 召回/醒来/书会把本该藏起来的经历重新拿出来。
  // strict：坏行也算"状态未知"，展示路径必须 fail closed。
  // allowSealCorrupt：只给"按字节备份/恢复/计数"这种不展示内容的工具用；
  // 它们要能保住损坏现场，但不能把结果当"可见"用。
  const sealedMap = src.sealed(currentSeal ? null : until, !allowSealCorrupt)
  // 翻回那天时，她**现在**封存着的也不翻出来：封存说的是她现在不想被提起，而翻回那天正是在提起旧事。
  // 那时还没封存的，标成 afterAsOf（后来才封存），各处过滤照常生效；点名读仍然给，并写明是后来封存的
  const sealedNowMap = (until === null || currentSeal) ? sealedMap : src.sealed(null, !allowSealCorrupt)

  // 事后联想（两头都看得见）与人生章节（按 day 落进她起过名字的那段日子）
  const linkRows = src.linkRows(onEventError)
  const chapterList = src.chapters(until, rawMode ? () => [] : null)
  const identityThenState = sealState(table, sealedMap)
  const identityNowState = sealState(table, sealedNowMap)
  const events = indexEvents({ laterRows, unfinishedRows, linkRows }, table, until)
  return { until, rawMode, counts, ...events, sealedMap, sealedNowMap, chapterList, table, identityThenState, identityNowState }
}

// 按日志顺序归到当前身份：先按原键分组再拼，会打乱同一时刻新旧键交错的后记和联想。
function indexEvents(side, table, until) {
  const laterMap = new Map()
  const unfinishedMap = new Map()
  const linkMap = new Map()
  // 弱旧键不能认领事件，也无需为它遍历全表列出歧义候选。
  const owner = (key) => table.W_all.has(key) ? '' : table.resolve(key).cur
  const add = (map, id, event) => {
    if (!id) return
    const list = map.get(id)
    if (list) list.push(event)
    else map.set(id, [event])
  }
  const visible = (event) => before(event, until)
  for (const event of side.laterRows.filter(visible)) add(laterMap, owner(event.id), event)
  for (const event of side.unfinishedRows.filter(visible)) add(unfinishedMap, owner(event.id), event)
  for (const event of side.linkRows) {
    if (!visible(event)) continue
    const from = owner(event.from)
    const to = owner(event.to)
    if (!from || !to || from === to) continue
    add(linkMap, from, { other: to, event })
    add(linkMap, to, { other: from, event })
  }
  return { laterMap, unfinishedMap, linkMap }
}

// 封存状态的口径只写这一份：loadAll / iterate / page 共用，不许各自推一遍
// （entry 和行对象形状一致：都有 id / formerId / sealed，所以两处都能喂进来）
// 0.43：一条经历的当前 id 与旧 id 上，**最晚**的那次动作说了算（解封盖得过旧 id 上的封存）；
// 一次动作都没有时，看记录行里自带的旧式标记。和 visibility.sealStateOf 同一口径
function sealedOf(r, side) {
  const oneThen = side.identityThenState.byCur.get(r.id)
  let sealed = oneThen?.sealed
  if (sealed && side.until !== null) {
    const now = side.identityNowState.byCur.get(r.id)
    if (!now?.isHidden) return sealed
  }
  if (!oneThen?.isHidden && side.until !== null) {
    const now = side.identityNowState.byCur.get(r.id)
    if (now?.isHidden && now.sealed) sealed = { ...now.sealed, afterAsOf: true }
  }
  return sealed
}

// 行内的后记 + 事件里的后记，截到 until，按时间排。mergeRow 和逐条读的指路表共用
function laterNotes(inlineNotes, id, representative, side) {
  const inline = (inlineNotes || []).filter((l) => before(l, side.until)).map((l) => ({ l, inline: true }))
  const extra = representative ? (side.laterMap.get(id) || []).map((l) => ({ l, inline: false })) : []
  return [...inline, ...extra]
    .sort((a, b) => String(a.l.at || '').localeCompare(String(b.l.at || '')) || Number(b.inline) - Number(a.inline))
    .map((x) => x.l)
}

// 一条记录 + 事件 → 读出来的那条经历。三条读路径共用这一份，保证逐字段相同。
function mergeRow(r, side) {
  const until = side.until
  const meta = rowMeta(r)
  const identity = meta?.identity || side.table.byCur.get(r.id)
  const keys = identity ? [...identity.S] : [r.id]
  const representative = side.representatives ? (side.representatives.has(r) || side.representatives.has(meta?.classified)) : !r.duplicateOf
  const merged = laterNotes(r.later, r.id, representative, side)
  const next = { ...r, later: merged }
  if (meta) ROW_META.set(next, meta)
  if (until !== null) {
    next.viewAsOf = new Date(until).toISOString()
    delete next.recalls
    delete next.lastRecalledAt
  }
  let state = null
  if (representative) {
    const events = side.unfinishedMap.get(r.id) || []
    const lastEvent = events[events.length - 1]
    if (lastEvent) state = { id: identity.cur, at: lastEvent.at, day: lastEvent.day, choice: lastEvent.choice, note: lastEvent.note || '', history: events.map((event) => event.choice) }
  }
  if (state && next.then && next.then.unfinished) next.unfinishedState = state
  const sealed = sealedOf(r, side)
  if (sealed) next.sealed = sealed
  else delete next.sealed
  if (identity?.retired) next.retired = true
  let count = 0
  let lastAt = ''
  if (representative) {
    for (const k of keys) {
      const c = side.counts.get(k)
      if (!c) continue
      count += c.count
      if (c.lastAt > lastAt) lastAt = c.lastAt
    }
  }
  if (count) {
    next.recalls = count
    next.lastRecalledAt = lastAt || (until === null ? r.lastRecalledAt : '') || ''
  }
  return next
}

// 指路用的摘要：封存了的经历不露摘要，别的回想里只说"一件你封存了的事"，
// 不借着引用把它又提起来
function pointerOf(row, side, key = row.id) {
  // ② 2.5：全量视图的隐藏指路只留 { id, sealed }，范围是 H_all \ E，包含弱旧 id 与无主封存键。
  if (side?.identityThenState?.hidesRef(key)) return { id: key, sealed: true }
  return brief(row)
}

// 同一个 key 被多行指到时，以文件里靠后那一行为准（和以前 byId.set 覆盖的顺序一致）
// notes：取那一条的后记（用到才取），判断「依据后来有没有更新」
function putPointer(map, key, seq, p, notes) {
  const cur = map.get(key)
  if (!cur || cur.seq <= seq) map.set(key, { seq, p, notes })
}

// 「谁引用了谁」：出处（refsInfo）与反向引用（citedBy）都查这一份
// seq 是记录在文件里的顺序号：用来判断"引用的其实是它自己"
function buildCrossRef(pairs, representatives = null, side = null) {
  const pointers = new Map()
  for (const { seq, row } of pairs) {
    if (representatives && !representatives.has(row)) continue
    if (!representatives && row.duplicateOf) continue
    const identity = rowMeta(row)?.identity
    for (const key of identity ? identity.S : [row.id, row.formerId].filter(Boolean)) putPointer(pointers, key, seq, pointerOf(row, side, key), () => row.later)
  }
  const cited = new Map()
  for (const { seq, row } of pairs) {
    const refs = (row.then && Array.isArray(row.then.refs)) ? row.then.refs : []
    if (!refs.length) continue
    for (const id of refs) {
      const target = pointers.get(id)
      if (!target || target.seq === seq) continue
      const list = cited.get(target.seq)
      if (list) list.push(pointerOf(row, side))
      else cited.set(target.seq, [pointerOf(row, side)])
    }
  }
  return { pointers, cited }
}

// 这条写下之后，它引用的那件又添了后记：指路上带 laterSince。封存着的那头什么都不带；引用的是自己也不算
function withLaterSince(hit, row, seq) {
  if (hit.p.sealed || hit.seq === seq) return hit.p
  const since = notesSince(hit.notes(), row.at)
  return since ? { ...hit.p, laterSince: { count: since.count, at: since.last.at, day: laterDay(since.last) } } : hit.p
}

// 出处（这条是从哪几件事想到的）和反向引用（后来有哪些回想提到它）：都从 then.refs 派生
function attachRefs(row, seq, cross, side = null) {
  const refs = (row.then && Array.isArray(row.then.refs)) ? row.then.refs : []
  if (refs.length) {
    row.refsInfo = refs.map((id) => {
      const hit = cross.pointers.get(id)
      if (hit) return withLaterSince(hit, row, seq)
      return side?.identityThenState?.hidesRef(id) ? { id, sealed: true } : { id, missing: true }
    })
  }
  const cited = cross.cited.get(seq)
  if (cited && cited.length) row.citedBy = cited
  return row
}

// 事后联想（两头都看得见）与人生章节（按 day 落进她起过名字的那段日子）
function attachLinks(row, seq, cross, side) {
  if (side.representatives && !(side.representatives.has(row) || side.representatives.has(rowMeta(row)?.classified))) return row
  if (!side.representatives && row.duplicateOf) return row
  const seen = new Set()
  const links = []
  for (const { other, event } of side.linkMap.get(row.id) || []) {
    if (seen.has(other)) continue
    seen.add(other)
    const pointer = cross.pointers.get(other)
    if (!pointer) continue
    const o = pointer.p
    // ② 2.5：隐藏的一头精确只给 { id, sealed: true }：不给 day，也不给联想那天（审23-应改5）
    if (o.sealed) links.push({ id: o.id, sealed: true })
    else links.push({ ...o, reason: event.reason, linkDay: event.day })
  }
  if (links.length) row.links = links
  const ch = chapterEvents.chaptersOn(side.chapterList, row.day || '')
  if (ch.length) row.chapters = ch.map((c) => ({ id: c.id, name: c.name }))
  return row
}

// backend：'file'（默认，零行为变化）或 'sqlite'（读 memory.sqlite，要求 node:sqlite；拿不到就报错，不静默退回 file）
// 默认视图（0.43 起）：现在封存着的经历不返回，别的记录上指向它的引用、联想一并去掉（判断只在 visibility.js）。
// includeSealed: true + reason：全量视图（以前的行为：封存行照样返回、带 sealed 标记，按时间回看用当时的封存口径）。
export function loadAll(dir, opts = {}) {
  return loadView(dir, opts)
}

// 默认视图读出的行（不计「挡掉了几条」：默认视图不透露封存件数）。closeDependents 只给分层视图（memory-layers）用
function loadView(dir, opts = {}) {
  if (wantsFullView(publicViewOptions(opts))) return loadViewOnce(dir, opts)
  return withConsistentRead(dir, () => {
    if (backendName(opts.backend) === 'file') assertSealStorage(dir)
    return loadViewOnce(dir, opts)
  })
}

function loadViewOnce(dir, opts = {}) {
  // 只取认得的选项：调用方的选项对象里别的东西（比如内部用的封存表）一律不往下传
  const read = { asOf: opts.asOf ?? null, allowSealCorrupt: Boolean(opts.allowSealCorrupt), allowCorrupt: Boolean(opts.allowCorrupt), backend: opts.backend ?? 'file' }
  if (wantsFullView(publicViewOptions(opts))) return loadFull(dir, read)
  let actions = null
  let table = null
  const rows = loadFull(dir, { ...read, currentSeal: true, onSide: (side) => { actions = side.sealedNowMap; table = side.table } })
  return openView(dir, { actions, table, allowSealCorrupt: read.allowSealCorrupt }).experiences(rows, { closeDependents: opts.closeDependents === true })
}

// 现存经历的身份（隐藏身份集合用）：当前 id、能安全认领的旧 id、行内旧式 sealed 标记。
// rows 是 identifyRaw 之后的全部记录（不按 asOf 裁），旧 id 已按 owners / explicit 规则认领过；墓碑里的歧义旧 id 再剔掉
function identitiesOf(rows, dir) {
  const table = buildIdentityTable(rows.map((row) => rowMeta(row)?.classified?.row || row), tombstoneRows(dir))
  return table
}


function loadFull(dir, { asOf = null, allowSealCorrupt = false, allowCorrupt = false, backend = 'file', currentSeal = false, onSide = null } = {}) {
  const until = parseAsOf(asOf)
  const rawMode = Boolean(allowSealCorrupt || allowCorrupt)
  const src = backendName(backend) === 'sqlite' ? sqliteSource(dir) : fileSource(dir)
  const raw = src.records(!rawMode)
  // 坏行数只给指标（不记内容）；一次读库观测一次，0 也记，修好之后指标才会回落
  metrics.recordBadLines(raw.bad)
  const identified = identifyRaw(raw, { tombRows: tombstoneRows(dir, !rawMode) })
  const { rows: all, table } = identified
  const rows = until === null ? all : all.filter((r) => before(r, until))
  if (!rows.length) {
    if (onSide) onSide({ sealedNowMap: src.sealed(null, !allowSealCorrupt), table })
    return rows
  }

  const side = readSide(src, { until, rawMode, allowSealCorrupt, dir, currentSeal, table })
  side.representatives = new Set()
  const firstByCur = new Set()
  for (const row of rows) if (!firstByCur.has(row.id)) { firstByCur.add(row.id); side.representatives.add(row) }
  if (onSide) onSide({ ...side, table })
  const viewed = rows.map((r) => mergeRow(r, side))
  side.representatives = new Set()
  firstByCur.clear()
  for (const row of viewed) if (!firstByCur.has(row.id)) { firstByCur.add(row.id); side.representatives.add(row) }
  const cross = buildCrossRef(viewed.map((row, seq) => ({ seq, row })), side.representatives, side)
  for (let seq = 0; seq < viewed.length; seq++) attachLinks(attachRefs(viewed[seq], seq, cross, side), seq, cross, side)
  return viewed
}

/** Select a read view in file order. A range never refines the hidden count. */
// 默认视图里没有封存的（点名读也一样），也不给「封存了几条」——数字本身就透露了存在，所以默认不带 sealedHidden。
// includeSealed: true + reason：全量视图，封存的照样列出、带 sealed 标记，并给 sealedHidden（默认视图会挡掉的条数，
// 按全量视图的标记数：翻回那天时只数那时封存着的；不受 from / to / limit 影响；点名读时不给）
export function readTimeline(dir, opts = {}) {
  if (wantsFullView(publicViewOptions(opts))) return readTimelineOnce(dir, opts)
  return withConsistentRead(dir, () => readTimelineOnce(dir, opts))
}

function readTimelineOnce(dir, { from, to, asOf, backend, limit = 8, id, includeSealed = false, reason } = {}) {
  for (const day of [from, to]) {
    if (day === undefined) continue
    if (typeof day !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(day)) throw new Error('Expected YYYY-MM-DD')
    const date = new Date(day + 'T00:00:00Z')
    if (!Number.isFinite(date.getTime()) || date.toISOString().slice(0, 10) !== day) throw new Error('Invalid calendar day')
  }
  if (from && to && from > to) throw new Error('from must not be after to')
  if (!Number.isSafeInteger(limit) || limit < 0) throw new Error('limit must be a non-negative integer')
  const viewRows = loadView(dir, { asOf, backend, includeSealed, reason })
  const full = wantsFullView({ includeSealed, reason })
  const selected = (id ? [namedRow(dir, id, viewRows, { backend, includeSealed, reason })].filter(Boolean) : viewRows).filter(r => {
    return (!from || r.day >= from) && (!to || r.day <= to)
  })
  const out = { rows: limit ? selected.slice(-limit) : [] }
  if (full && !id) out.sealedHidden = viewRows.filter((r) => r.sealed && !(asOf && r.sealed.afterAsOf)).length
  return out
}

// ---------------------------------------------------------------- 规模：逐条读与分页
// loadAll 要把整个库读成数组，而它返回的正是这个数组：十万条时绕不开几百 MB。
// 需要"一条一条处理"的地方（导出、备份、体检、搬家）用 iterate：
// 内存只跟一份小索引走——每个 id 只留日子、前 24 字和封存状态，正文不进索引。
//
// 代价说清楚：为了填 refsInfo / citedBy / links 这些要看"别处有哪些 id"的字段，
// iterate 要把经历文件读两遍（loadAll 一遍就够，因为它本来就持有全部记录）。
// 另一条路是产出"没有跨行字段"的行：一趟就够，但读出来和 loadAll 不一致，
// 调用方得自己记住哪些字段没有——那更容易出错，所以没这么做。
//
// 分页按索引回读的记录已无法解析时，抛 EXPERIENCE_CHANGED。

function experienceChanged() {
  const error = new Error('经历文件在遍历期间变了：两遍读到的记录数对不上。重跑一次，或改用 loadAll（同一时刻的一次性快照）。')
  error.code = 'EXPERIENCE_CHANGED'
  return error
}

// 第一遍：扫一遍记录，只留下"指路"需要的东西，正文解析完就丢掉。
// entries：asOf 范围内的记录，按文件顺序；bySeq：按记录序号索引（范围外/被过滤掉的是 null）
// 坏行这里**不抛**：只把条数记在 index.bad 上，由调用方按"这次是不是按字节抢救"决定抛不抛。
// 这样同一份索引（分页会缓存）在两种口径下都能用，不会把 raw 模式的结果漏给展示路径。
async function buildIndex(dir, { until }) {
  const entries = []
  const bySeq = []
  const seenIds = new Set()     // 所有主 id（重复 id 靠它标）
  const explicitIds = new Set() // 文件里**显式写着**这个 id 的那些主 id（identifyRaw 里的 explicit）
  const legacy = []             // 需要认领旧 id 的在范围记录：{ entry, formerId }
  const owners = new Map()      // 旧 id → [主 id]
  let bad = 0
  let seq = 0
  const idents = []
  const rawRows = []
  for await (const rec of recordLinesAsync(dir, { withOffset: true })) {
    if (rec.bad) { bad += 1; continue }
    const mySeq = seq++
    const row = normalize(rec.row)
    if (!row) { bySeq[mySeq] = null; continue }
    rawRows.push(rec.row)
    // 全部记录的轻量身份（含时间切片外的）：默认视图的隐藏身份集合用它，不用再整读一遍经历文件
    idents.push({ id: row.id, formerId: row.formerId || '', sealed: Boolean(row.sealed) })
    // 同一个 id 出现两次：只认先写下的那条（identifyRaw 就是这么标的）
    const dup = seenIds.has(row.id)
    if (!dup) seenIds.add(row.id)
    if (!row.formerId) explicitIds.add(row.id)
    else {
      const list = owners.get(row.formerId)
      if (list) list.push(row.id)
      else owners.set(row.formerId, [row.id])
    }
    // asOf 只决定"在不在这一页里"：重复 id 与旧 id 的判据用的是全部记录，和 identifyRaw 一致
    if (until !== null && !before(row, until)) { bySeq[mySeq] = null; continue }
    const entry = {
      seq: mySeq,
      offset: rec.offset,
      bytes: rec.bytes,
      id: row.id,
      day: row.day,
      t24: briefText(row.then.text),
      formerId: row.formerId || '',
      dup: dup ? row.id : '',
      sealed: row.sealed,
      refs: (row.then && Array.isArray(row.then.refs) && row.then.refs.length) ? row.then.refs : null,
      // 行内的后记只留时间（正文不进索引）：判断「依据后来有没有更新」只用得到这个
      later: row.later.length ? row.later.map((l) => ({ at: l?.at, day: l?.day })) : null
    }
    entries.push(entry)
    bySeq[mySeq] = entry
    if (row.formerId) legacy.push({ entry, formerId: row.formerId })
  }
  metrics.recordBadLines(bad)
  return { entries, bySeq, total: seq, bad, seenIds, explicitIds, legacy, owners, idents, rawRows }
}

// 旧格式记录的 id 认领：只有一个旧记录用着它、也没有别的记录显式用着这个 id，才认领
// （判据和 identifyRaw 里 owners / explicit 那两条逐字相同）
function resolveLegacy(index, dir, strictTombstones = true) {
  // 缓存只保存经历索引和原始行。墓碑每次现读现算，不能复用上次分页的身份表。
  const identified = identifyRaw({ rows: index.rawRows, bad: index.bad }, { tombRows: tombstoneRows(dir, strictTombstones) })
  index.table = identified.table
  for (const entry of index.entries) {
    const row = identified.rows[entry.seq]
    entry.formerId = row.formerId || ''
    entry.dup = row.duplicateOf || ''
    entry.identity = index.table.byCur.get(entry.id)
  }
  return index
}

// 从索引里还原"指路表"：pointers（id / 前 24 字 / 封存）+ cited（谁引用了它）
function indexCrossRef(index, side) {
  const pointer = (e, key = e.id) => side.identityThenState?.hidesRef(key)
    ? { id: key, sealed: true }
    : { id: e.id, day: e.day, text: e.t24 }
  const pointers = new Map()
  for (const e of index.entries) {
    if (side.representatives ? !side.representatives.has(e) : e.dup) continue
    let notes = null
    const notesOf = () => (notes ??= laterNotes(e.later, e.id, true, side))
    for (const key of e.identity ? e.identity.S : [e.id, e.formerId].filter(Boolean)) putPointer(pointers, key, e.seq, pointer(e, key), notesOf)
  }
  const cited = new Map()
  for (const e of index.entries) {
    if (!e.refs) continue
    const p = pointer(e)
    for (const id of e.refs) {
      const target = pointers.get(id)
      if (!target || target.seq === e.seq) continue
      const list = cited.get(target.seq)
      if (list) list.push(p)
      else cited.set(target.seq, [p])
    }
  }
  return { pointers, cited }
}

// 索引里存的是"精简版的一行"，读出来的正文行要靠这两条对齐：重复 id、认领后的旧 id
function applyEntry(row, entry) {
  ROW_META.set(row, { identity: entry.identity, classified: entry, line: entry.seq })
  if (entry.dup) row.duplicateOf = entry.dup
  else delete row.duplicateOf
  if (entry.formerId) row.formerId = entry.formerId
  else delete row.formerId
  return row
}

// 逐条读 / 分页的默认视图：先按索引认出看不见的条目（id 和旧 id 都记上），读正文时跳过它们、剥掉指向它们的引用
function indexView(dir, index, side, allowSealCorrupt) {
  const view = openView(dir, { actions: side.sealedNowMap, table: index.table, allowSealCorrupt })
  const hidden = new Set()
  for (const e of index.entries) {
    const probe = { id: e.id, formerId: e.formerId, sealed: sealedOf(e, side) }
    if (view.hidesRow(probe)) { hidden.add(e); view.hide(probe) }
  }
  return { hidden, apply: view.apply }
}

// 逐条读：不建全量数组，内存只跟索引走。
// 异步生成器：块读走 fs/promises，不把事件循环卡住（事件文件仍是同步读，与 loadAll 同一份代码）
// backend='sqlite' 时退回整库快照（结果与 loadAll 逐条相同，但没有内存收益）：sqlite 的快照本来就整库进内存。
// 默认视图与 loadAll 相同（封存的不吐、指向它的引用去掉）；includeSealed: true + reason 是全量视图
export async function* iterate(dir, { asOf = null, backend = 'file', allowCorrupt = false, allowSealCorrupt = false, includeSealed = false, reason } = {}) {
  const name = backendName(backend)
  const rawMode = Boolean(allowSealCorrupt || allowCorrupt)
  const full = wantsFullView({ includeSealed, reason })
  if (name !== 'file') {
    const read = (_attempt, before) => ({ rows: loadAll(dir, { asOf, backend, allowCorrupt, allowSealCorrupt, includeSealed, reason }), before })
    const setup = full ? read(0, memoryVersions(dir)) : await withConsistentReadAsync(dir, read)
    for (const row of setup.rows) {
      if (!full) assertVersionsUnchanged(setup.before, dir)
      yield row
    }
    if (!full) assertVersionsUnchanged(setup.before, dir)
    return
  }
  const until = parseAsOf(asOf)
  const build = async (_attempt, before) => {
    if (!full) assertSealStorage(dir)
    const index = await buildIndex(dir, { until })
    if (index.bad && !rawMode) throw experienceCorrupt(index.bad)
    if (!rawMode) resolveLegacy(index, dir)
    if (!index.entries.length) {
      if (!full) sealEvents.sealedByExp(dir, { strict: !allowSealCorrupt })
      return { index, before, empty: true }
    }
    resolveLegacy(index, dir, !rawMode)
    const side = readSide(fileSource(dir), { until, rawMode, allowSealCorrupt, dir, currentSeal: !full, table: index.table })
    side.representatives = new Set()
    const repIds = new Set()
    for (const entry of index.entries) if (!repIds.has(entry.id)) { repIds.add(entry.id); side.representatives.add(entry) }
    const cross = indexCrossRef(index, side)
    const view = full ? null : indexView(dir, index, side, allowSealCorrupt)
    return { index, side, cross, view, before, empty: false }
  }
  const setup = full ? await build(0, memoryVersions(dir)) : await withConsistentReadAsync(dir, build)
  if (setup.empty) return
  const { index, side, cross, view } = setup
  let seq = 0
  for await (const rec of recordLinesAsync(dir)) {
    if (seq >= index.total) break // 同 ino 的追加不属于这次快照，也不当作损坏
    if (rec.bad) {
      if (rawMode) continue
      throw experienceCorrupt(1)
    }
    const mySeq = seq++
    const entry = index.bySeq[mySeq]
    if (!entry) continue
    if (view && view.hidden.has(entry)) continue
    const row = normalize(rec.row)
    if (!row || !row.then || !row.then.text) continue
    applyEntry(row, entry)
    const merged = attachLinks(attachRefs(mergeRow(row, side), mySeq, cross, side), mySeq, cross, side)
    if (!full) assertVersionsUnchanged(setup.before, dir)
    yield view ? view.apply('experience', merged) : merged
  }
  if (!full) assertVersionsUnchanged(setup.before, dir)
  if (seq !== index.total) throw memoryChanged()
}

// 分页：after 是上一页最后一个 id，也收 page 给的 { id, n }（跨距见 cursorOf）。
//
// 代价：一页 = 一次索引扫描 + 只读这一页的字节。索引按「完整文件版本键 + 墓碑 + asOf + 视图」认库：
// 同一份没变过的文件连着翻页只建一次，否则十万条下每页都要重扫一遍（成了 O(n²)）。
// 只留最近一份索引（换目录/文件一变就重来），避免长期占着一份几十 MB 的东西。
// 事件文件每次仍然现读（封存可能刚变），所以翻页看到的状态不会停在建索引那一刻。
let pageCache = { dir: null, key: '', tombstones: '', until: null, view: '', index: null }

function recordsKey(dir) {
  try { return fileVersion(path.join(dir, FILE)) } catch (error) { throw experienceUnreadable(error) }
}

function tombstonesKey(dir) {
  try { return fileVersion(path.join(dir, 'tombstones.jsonl')) } catch (cause) {
    const error = new Error('事件日志读不出来：tombstones.jsonl：' + String(cause?.message || cause))
    error.code = 'EVENTS_UNREADABLE'
    error.cause = cause
    throw error
  }
}

// 默认视图与 loadAll 相同：封存的不在页里、也不算进 total；includeSealed: true + reason 是全量视图
export async function page(dir, opts = {}) {
  if (wantsFullView(publicViewOptions(opts))) return pageOnce(dir, opts)
  return withConsistentReadAsync(dir, () => {
    if (backendName(opts.backend) === 'file') assertSealStorage(dir)
    return pageOnce(dir, opts)
  })
}

async function pageOnce(dir, { limit = 50, after = null, asOf = null, backend = 'file', allowCorrupt = false, allowSealCorrupt = false, includeSealed = false, reason } = {}) {
  const size = Number(limit)
  // 退化调用会在建索引之前返回，所以先开门；正常翻页由下面的索引、墓碑和封存读取把关。
  // 不在这里无条件 openView：命中分页缓存时那会额外同步整读一遍经历文件。
  if (!allowCorrupt && !allowSealCorrupt && !wantsFullView({ includeSealed, reason }) && (!Number.isInteger(size) || size <= 0)) assertSealReadable(dir)
  if (!Number.isInteger(size) || size <= 0) throw new Error('limit must be a positive integer.（limit 必须是正整数。）')
  const until = parseAsOf(asOf)
  const rawMode = Boolean(allowSealCorrupt || allowCorrupt)
  const name = backendName(backend)
  const full = wantsFullView({ includeSealed, reason })
  if (name !== 'file') {
    // sqlite：快照本来就整库在内存里，分页只能从全量里切（结果相同，但没有内存收益）
    const all = loadAll(dir, { asOf, backend, allowCorrupt, allowSealCorrupt, includeSealed, reason })
    const ids = all.map((r) => r.id)
    const start = cursorStart(ids, after)
    const rows = all.slice(start, start + size)
    const hasMore = start + size < all.length
    return { rows, next: hasMore ? cursorOf(ids, start, size) : null, hasMore, total: all.length }
  }
  const key0 = recordsKey(dir)
  const tomb0 = tombstonesKey(dir)
  const viewKey = full ? 'full' : rawMode ? 'raw' : 'default'
  let index = pageCache.dir === dir && pageCache.key === key0 && pageCache.tombstones === tomb0 && pageCache.until === until && pageCache.view === viewKey ? pageCache.index : null
  if (!index) {
    index = await buildIndex(dir, { until })
    // 建索引前后必须严格相同；这里连追加也不允许混进半份索引。
    if (recordsKey(dir) === key0 && tombstonesKey(dir) === tomb0) pageCache = { dir, key: key0, tombstones: tomb0, until, view: viewKey, index }
  }
  if (index.bad && !rawMode) throw experienceCorrupt(index.bad)
  if (!full) resolveLegacy(index, dir, !rawMode)
  // 默认视图：封存状态每页现读，先把看不见的从候选里拿掉，total 也不算它们
  let side = null
  let view = null
  let entries = index.entries
  if (!full && !entries.length) sealEvents.sealedByExp(dir, { strict: !allowSealCorrupt })
  if (!full && entries.length) {
    side = readSide(fileSource(dir), { until, rawMode, allowSealCorrupt, dir, currentSeal: true, table: index.table })
    resolveLegacy(index, dir, !rawMode)
    view = indexView(dir, index, side, allowSealCorrupt)
    entries = index.entries.filter((e) => !view.hidden.has(e))
  }
  const ids = entries.map((e) => e.id)
  const start = cursorStart(ids, after)
  const selected = entries.slice(start, start + size)
  const total = entries.length
  if (!selected.length) return { rows: [], next: null, hasMore: false, total }
  if (!side) {
    resolveLegacy(index, dir, !rawMode)
    side = readSide(fileSource(dir), { until, rawMode, allowSealCorrupt, dir, table: index.table })
  }
  side.representatives = new Set()
  const representativeIds = new Set()
  for (const entry of index.entries) if (!representativeIds.has(entry.id)) { representativeIds.add(entry.id); side.representatives.add(entry) }
  const cross = indexCrossRef(index, side)
  const read = await readEntries(dir, selected, side, cross)
  const rows = view ? read.map((row) => view.apply('experience', row)) : read
  const hasMore = start + selected.length < total
  return { rows, next: hasMore ? cursorOf(ids, start, selected.length) : null, hasMore, total }
}

// 按索引里记下的字节位置把这一页的行读回来（只读这一页，不扫全文件）
async function readEntries(dir, selected, side, cross) {
  let fh
  try {
    fh = await fsp.open(path.join(dir, FILE), 'r')
  } catch (error) {
    throw experienceUnreadable(error)
  }
  try {
    let max = 0
    for (const e of selected) if (e.bytes > max) max = e.bytes
    const buf = Buffer.allocUnsafe(max + 1)
    const rows = []
    for (const e of selected) {
      const { bytesRead } = await fh.read(buf, 0, e.bytes, e.offset)
      let row
      try { row = normalize(JSON.parse(buf.toString('utf8', 0, bytesRead))) } catch { row = null }
      if (!row || !row.then || !row.then.text) throw experienceChanged()
      applyEntry(row, e)
      const view = mergeRow(row, side)
      rows.push(attachLinks(attachRefs(view, e.seq, cross, side), e.seq, cross, side))
    }
    return rows
  } finally {
    await fh.close()
  }
}

// 游标落在第几行之后：找不到这个 id 就说清楚，不静默从头开始（那会把一页重复一遍）
function cursorStart(ids, after) {
  if (after === null || after === undefined || after === '') return 0
  const cur = typeof after === 'string' ? { id: after, n: 1 } : after
  const id = String(cur.id)
  const at = ids.indexOf(id)
  const n = Number.isInteger(cur.n) && cur.n > 0 ? cur.n : 1
  // 两次翻页之间可能封存或解封了中间行。旧跨距不能指向别的 id 或越过末行。
  if (at < 0 || ids[at + n - 1] !== id) {
    const error = new Error('分页游标失效：当前位置找不到 id ' + id + '。用 after: null 从头开始，或换一个还在这一页里的 id。')
    error.code = 'PAGE_CURSOR_UNKNOWN'
    throw error
  }
  return at + n
}

// 这一页的游标：n = 从这个 id **第一次出现**到这一页最后一行，一共走了几条。
// 重复 id 的时候只有这样才不漏、不重（只数"本页末尾连着几条"会让下一页原地打转）。
function cursorOf(ids, start, size) {
  const lastAt = start + size - 1
  const last = ids[lastAt]
  const first = ids.indexOf(last)
  return { id: last, n: lastAt - first + 1 }
}

// 事后联想：她发现两件事有关，亲手连起来，并说清为什么。两条都必须存在；同一对只连一次
export function linkExperiences(dir, { from, to, reason = '' } = {}) {
  if (!isExperienceKey(from) || !isExperienceKey(to)) return { ok: false, code: 'INVALID_EXPERIENCE_KEY', error: 'Need the ids of two experiences: from and to（需要 from 与 to 两条经历的 id）' }
  if (!String(reason || '').trim()) return { ok: false, code: 'INVALID_INPUT', error: 'Say why you are linking them (reason). If you cannot say why, do not link them yet.（说一句为什么把它们连起来（reason）。说不出来就先别连。）' }
  try {
    const why = tooLong('reason', String(reason).trim(), LIMITS.laterReason)
    // N3：认 id → 追加事件在同一把目录写锁里（锁外不做 IO），和别的写者 / 擦除串行
    return withWriteLock(dir, () => {
      const a = resolveId(dir, String(from))
      const b = resolveId(dir, String(to))
      for (const [x, t] of [[from, a], [to, b]]) {
        if (t.ambiguous) return { ok: false, code: t.code || 'EXPERIENCE_AMBIGUOUS', error: 'This legacy id is shared by several old experiences: ' + x + '. Use the current id listed by `read`.（这个旧 id 有好几条旧经历共用：' + x + '。用 read 里列出的当前 id。）' }
        if (!t.id) return { ok: false, code: 'EXPERIENCE_NOT_FOUND', error: notFoundMessage(x) }
      }
      const res = linkEvents.internals.link(dir, { from: a.id, to: b.id, reason: why, fromKeys: [...a.identity.S], toKeys: [...b.identity.S] })
      if (res.noop) return { ok: true, noop: true }
      return { ok: true, from: a.id, to: b.id, noop: false, at: res.row.at }
    }, { missing: () => ({ ok: false, code: 'EXPERIENCE_NOT_FOUND', error: notFoundMessage(from) }) })
  } catch (e) {
    return writeFailure(e)
  }
}

// 封存 / 解封：她不想再被这件事主动提醒了，或者又愿意了
// 不删除任何东西；重复同一个动作不写第二条
// backend='sqlite' 时同一行先写 JSONL 再写库；重复动作照样是 noop
export function setSealed(dir, { id, sealed = true, note = '', dryRun = false } = {}, opts = {}) {
  const target = writeTarget(opts)
  if (!isExperienceKey(id)) return { ok: false, code: 'INVALID_EXPERIENCE_KEY', error: 'Missing or invalid id（需要合法经历 id）' }
  try {
    if (typeof dryRun !== 'boolean') return { ok: false, code: 'INVALID_INPUT', error: 'dryRun must be boolean' }
    const action = sealed ? 'seal' : 'unseal'
    const safeNote = tooLong('note', note, 200)
    const decide = () => {
      const hit = target.backend === 'sqlite' ? resolveIdInStore(dir, String(id), 'seal') : resolveId(dir, String(id), 'seal')
      if (hit.ambiguous) return { ok: false, code: hit.code || 'EXPERIENCE_AMBIGUOUS', error: 'This legacy id is shared by several old experiences: ' + id + '. Use the current id listed by `read`.（这个旧 id 有好几条旧经历共用：' + id + '。用 read 里列出的当前 id。）' }
      if (!hit.id) return { ok: false, code: 'EXPERIENCE_NOT_FOUND', error: notFoundMessage(id) }
      if (target.backend === 'file') {
        const decided = sealEvents.internals.decide(dir, { id: hit.id, action, note: safeNote, dryRun, table: hit.context.table, identity: hit.identity })
        if (dryRun) return { ok: true, dryRun, id: hit.id, sealed: Boolean(sealed), noop: decided.noop }
        if (decided.noop) return { ok: true, id: hit.id, sealed: Boolean(sealed), noop: true }
        return { ok: true, id: hit.id, sealed: Boolean(sealed), at: decided.row.at, noop: false }
      }
      const decision = action === 'seal' ? hit.context.state.sealDecision(hit.identity) : hit.context.state.unsealDecision(hit.identity)
      const noop = !hit.context.seals.bad && decision.noop
      if (dryRun) return { ok: true, dryRun, id: hit.id, sealed: Boolean(sealed), noop }
      if (noop) return { ok: true, id: hit.id, sealed: Boolean(sealed), noop: true }
      const row = sealEvents.buildRow({ id: hit.id, action, note: safeNote })
      const result = appendToStore(dir, { events: [{ kind: 'seal', row }], fileWrite: () => sealEvents.appendRow(dir, row) })
      if (result.storeStale) return { ok: true, storeStale: true }
      return { ok: true, id: hit.id, sealed: Boolean(sealed), at: row.at, noop: false }
    }
    return dryRun ? decide() : withWriteLock(dir, decide, { missing: () => ({ ok: false, code: 'EXPERIENCE_NOT_FOUND', error: notFoundMessage(id) }) })
  } catch (e) {
    return writeFailure(e)
  }
}

// 挂在 0.10.0 之前的旧 id 上、但这个 id 有几条旧记录共用：事件原样保留，只报告，不替她挑
// 默认视图：涉及看不见的经历（候选或旧 id 本身被挡）的歧义组整组不报，候选 id 也不露；
// 完整清单要 includeSealed: true + reason（人工核对、体检用）
export function pendingLegacyEvents(dir, opts = {}) {
  if (wantsFullView(publicViewOptions(opts))) return pendingLegacyEventsOnce(dir, opts)
  return withConsistentRead(dir, () => {
    assertSealStorage(dir)
    return pendingLegacyEventsOnce(dir, opts)
  })
}

function pendingLegacyEventsOnce(dir, opts = {}) {
  const full = wantsFullView(publicViewOptions(opts))
  const { table } = identify(dir, { strict: true })
  const state = sealState(table, sealEvents.lastActionsByExp(dir, { strict: true }))
  let counts = new Map()
  let laterMap = new Map()
  try { counts = recallEvents.countByExp(dir, { includeSealed: true, reason: 'internal:pending' }) } catch { }
  try { laterMap = laterEvents.groupByExp(dir, { includeSealed: true, reason: 'internal:pending' }) } catch { }
  // 先按五类事件收集弱键，再决定报不报；只有事实、未完或联想的组也不能漏。
  // 代码审2-应改7：只从各模块判为合法的事件行收键，不自己解析 JSON；事实文件有坏行时照事实的规则抛 FACT_EVENTS_CORRUPT。
  const internal = { includeSealed: true, reason: 'internal:pending' }
  const facts = factKey.readAll(dir, internal)
  if (facts.bad > 0) throw Object.assign(new Error('事实文件有 ' + facts.bad + ' 行无法解析：读不出"现在哪条才算数"。（fact events are corrupt）'), { code: 'FACT_EVENTS_CORRUPT', bad: facts.bad })
  const sources = [
    [laterEvents.readAll(dir, internal).rows, ['id']],
    [recallEvents.readAll(dir, internal).rows, ['id']],
    [unfinishedEvents.readAll(dir, internal).rows, ['id']],
    [linkEvents.readAll(dir, internal).rows, ['from', 'to']],
    [facts.rows, ['expId']]
  ]
  const eventKeys = new Set()
  for (const [rows, fields] of sources) {
    for (const event of rows) for (const field of fields) if (table.W_all.has(event?.[field])) eventKeys.add(event[field])
  }
  const out = []
  for (const id of table.W_all) {
    const candidates = table.identities.filter((identity) => identity.W.has(id)).map((identity) => identity.cur).sort()
    const later = (laterMap.get(id) || []).length
    const recalls = counts.get(id) ? counts.get(id).count : 0
    if (!full && (table.TK.has(id) || candidates.some((cur) => state.byCur.get(cur)?.isHidden))) continue
    if (eventKeys.has(id)) out.push({ id, candidates, later, recalls })
  }
  return out.sort((a, b) => a.id.localeCompare(b.id))
}

// 把调用方给的 id 落到一条现存经历上：认当前 id，也认唯一对应的旧 id
// 旧 id 被几条旧经历共用时不落到任何一条上，返回 ambiguous 让调用方说清楚
function writeContext(dir, backend = 'file') {
  const raw = backend === 'sqlite' ? readSnapshot(dir).records : readAll(dir)
  const identified = identifyRaw(raw, { tombRows: tombstoneRows(dir, false) })
  const seals = backend === 'sqlite' ? readSnapshot(dir).events.seal : sealEvents.readAll(dir)
  const state = sealState(identified.table, sealEvents.lastActions(seals))
  return { ...identified, state, corrupt: Boolean(raw.bad || identified.table.badTombstones || tombstones.readAll(dir).bad), sealCorrupt: Boolean(seals && seals.bad), seals }
}

function resolved(hit) {
  return hit.kind === 'found'
    ? { id: hit.cur, identity: hit.identity, formerId: [...hit.identity.S].find((key) => key !== hit.cur) || '', inline: hit.identity.inline, retired: hit.retired, code: hit.code }
    : { id: '', ambiguous: hit.kind === 'ambiguous', candidates: hit.candidates, code: hit.code }
}

function resolveId(dir, id, operation = 'write') {
  const context = writeContext(dir, 'file')
  const hit = context.state.resolveForWrite(id, operation, { corrupt: context.corrupt, sealCorrupt: context.sealCorrupt })
  return { ...resolved(hit), context }
}

// 出处的清单：逗号分隔的字符串或数组都收，去重前先校验条数上限
function refList(refs) {
  const list = Array.isArray(refs) ? refs.slice() : String(refs || '').split(/[,，\s]+/).filter(Boolean)
  if (list.length > LIMITS.refs) throw inputError(`refs allows at most ${LIMITS.refs} entries; got ${list.length}. Pick the most important ones.（出处最多 ${LIMITS.refs} 条，现在是 ${list.length} 条。挑最主要的几件写。）`)
  for (const key of list) if (!isExperienceKey(key)) throw inputError('refs contains an invalid experience key: ' + String(key) + '（出处里有不合法的经历键）', 'INVALID_EXPERIENCE_KEY')
  return list
}

// 出处：回想只能引用已经写下的经历。找不到、或旧 id 有歧义，就整条不写，并说清是哪一个
function resolveRefsWithContext(context, refs) {
  const list = refList(refs)
  const out = []
  for (const x of list) {
    const hit = context.state.resolveForWrite(x, 'write', { corrupt: context.corrupt, sealCorrupt: context.sealCorrupt })
    if (hit.kind === 'ambiguous') throw inputError('A legacy id in refs is shared by several experiences: ' + x + '. Use the current id listed by `read`.（出处里的旧 id 有几条经历共用：' + x + '。用 read 里列出的当前 id。）', 'EXPERIENCE_AMBIGUOUS')
    if (hit.kind !== 'found' || hit.retired) throw inputError('refs points to an experience that does not exist: ' + x + '. A look-back can only cite experiences already written.（出处里有找不到的经历：' + x + '。回想只能引用已经写下的经历。）', 'EXPERIENCE_NOT_FOUND')
    if (!out.includes(hit.cur)) out.push(hit.cur)
  }
  return out
}

function resolveRefs(dir, refs) {
  if (!refList(refs).length) return []
  return resolveRefsWithContext(writeContext(dir, 'file'), refs)
}

function resolveRefsFromStore(dir, refs) {
  if (!refList(refs).length) return []
  return resolveRefsWithContext(writeContext(dir, 'sqlite'), refs)
}


// 把调用方给的 id 落到库里一条现存经历上（与 resolveId 同一套口径：认当前 id，也认唯一对应的旧 id）
function resolveIdInStore(dir, id, operation = 'write') {
  const context = writeContext(dir, 'sqlite')
  const hit = context.state.resolveForWrite(id, operation, { corrupt: context.corrupt, sealCorrupt: context.sealCorrupt })
  return { ...resolved(hit), context }
}

// 写下时的"当时"：她写的 + 系统能自动带的状态（情绪/时间/场合）
// refs：这条是从哪几件事想到的（回想、归纳时用）。写入时就校验，引用不存在的经历直接拒绝
export function addExperience(dir, input = {}, opts = {}) {
  const target = writeTarget(opts)
  // 0.40：想象抽屉里的东西不能写成经历（带 imagined: true 或 imagining 的输入一律拒收，见 imagined-mark.js）
  if (carriesImagined(input)) throw Object.assign(new Error(NOT_AN_EXPERIENCE), { code: 'IMAGINED_NOT_EXPERIENCE' })
  // 指标：写入延迟（含 refs 的存在性校验，那是这条路径真实的一部分）
  const t0 = process.hrtime.bigint()
  // 写入口统一自动建目录（和以前一样）；先建目录再拿锁，从零开始写也不会绕过写锁。
  // sqlite 后端不在这里建：库没迁移就该直接报 STORAGE_NOT_MIGRATED，不留下一个空目录。
  // 审23-阻断4：目录在外锁里建（create），不在锁外抢先建出来。
  // N3：造行（含 refs 存在性校验：要读文件/库）+ 追加，全在同一把目录写锁里；
  // 锁外只记指标。并发时不会出现"校验时在、写下去时已经被撤回"的半截。
  const row = withWriteLock(dir, () => (target.backend === 'sqlite' ? addExperienceToStore(dir, input, target) : addExperienceInner(dir, input)), { create: target.backend === 'file' })
  metrics.recordWrite({ ms: Number(process.hrtime.bigint() - t0) / 1e6 })
  return row
}

// 0.42：写之前看一眼最近有没有记过相近的一条（见 similar-write.js）。
// addExperience 的行为一个字都没改；要这道确认的调用方（MCP 的 memory_write）改调这个。
// 返回 { written: true, row } 或 { written: false, similar }。confirm=true 时不比，直接写。
// 校验（空正文、超长、refs 找不到）先于比较：输入本身有错就照旧抛错，不会被"有相近的"盖住。
// 比较和追加在同一把写锁里：两个并发的写不会都以为"最近没有相近的"。
export function addExperienceChecked(dir, input = {}, { confirm = false, similar = {}, now, ...opts } = {}) {
  const target = writeTarget(opts)
  if (carriesImagined(input)) throw Object.assign(new Error(NOT_AN_EXPERIENCE), { code: 'IMAGINED_NOT_EXPERIENCE' })
  const check = confirm ? null : similarOptions(similar)
  const t0 = process.hrtime.bigint()
  const out = withWriteLock(dir, () => {
    const sqlite = target.backend === 'sqlite'
    const row = buildExperienceRow(dir, input, sqlite ? 'sqlite' : 'file')
    if (check) {
      const at = now instanceof Date ? now : new Date(row.at)
      const hit = findSimilarRecent(dir, row.then.text, { sqlite, now: at, ...check })
      if (hit) return { written: false, similar: hit }
    }
    if (sqlite) {
      const result = appendToStore(dir, { record: row, fileWrite: () => appendRecordLine(dir, row) })
      if (result.storeStale) return { written: true, row: { ...row, storeStale: true }, storeStale: true }
    } else appendRecordLine(dir, row)
    return { written: true, row }
  }, { create: target.backend === 'file' })
  if (out.written) metrics.recordWrite({ ms: Number(process.hrtime.bigint() - t0) / 1e6 })
  return out
}

// 写前查相近也是展示读取：完整门禁失败就报错，不降级、不把相近回执送进 HTTP 重放缓存。
function findSimilarRecent(dir, text, { sqlite, now, ...check }) {
  const rows = loadAll(dir, { backend: sqlite ? 'sqlite' : 'file' })
  const recent = rows.map((row) => ({
    id: String(row.id), at: String(row.at), day: String(row.day || ''), text: String(row.then?.text || '')
  }))
  return pickSimilar(text, recent, { now, ...check })
}

// file 后端（默认）：一个字都没改，还是"造好行 → 追加进 JSONL"
function addExperienceInner(dir, input) {
  const row = buildExperienceRow(dir, input, 'file')
  appendRecordLine(dir, row)
  return row
}

// sqlite 后端：记录进库（事务里），双写时同一行也追进 JSONL。
// 默认双写：JSONL 是"无论如何都留着"的那一份，库随时能从它重建。
function addExperienceToStore(dir, input) {
  const row = buildExperienceRow(dir, input, 'sqlite')
  const result = appendToStore(dir, { record: row, fileWrite: () => appendRecordLine(dir, row) })
  return result.storeStale ? { ...row, storeStale: true } : row
}

function buildExperienceRow(dir, { text, scene = '', feeling = [], thought = '', unfinished = '', quote = null, weight = 'normal', kind = '其它', state = null, source = 'own-time', refs = [] }, backend = 'file') {
  // 只拒绝会写成 [object Object] 的。null 当没给、数字转成字、认不得的权重当普通，都和以前一样：
  // 宿主多传一个 null，不能换来整条经历写不进去。
  if (typeof quote === 'string') quote = { text: quote }
  for (const [name, value] of Object.entries({ text, scene, thought, unfinished, kind, source, 'quote.text': quote?.text, 'quote.source': quote?.source })) {
    if (typeof value === 'object' && String(value).includes('[object ')) throw inputError(`${name} must be text, not an object.（${name} 要是一段文字，不能是对象。）`)
  }
  if (!String(text || '').trim()) throw inputError('text cannot be empty.（text 不能是空的。）')
  const safeText = tooLong('text', text, LIMITS.text)
  const safeScene = tooLong('scene', scene, LIMITS.scene)
  const safeThought = tooLong('thought', thought, LIMITS.thought)
  const safeUnfinished = tooLong('unfinished', unfinished, LIMITS.unfinished)
  const safeKind = tooLong('kind', kind || '其它', LIMITS.kind)
  // 和 revise 同一套：逗号分隔的字符串或数组都收、去重；写入时不限单个词的长度（旧宿主可能写过短句）
  const feelings = feelingList(feeling, { name: 'feeling' })
  const refIds = backend === 'sqlite' ? resolveRefsFromStore(dir, refs) : resolveRefs(dir, refs)

  const now = new Date()
  const occupied = writeContext(dir, backend)
  let id = ''
  for (let attempt = 0; attempt < 10000; attempt += 1) {
    const candidate = internals.newExperienceId({ now, attempt })
    if (!isExperienceKey(candidate)) throw inputError('新经历 id 生成器给出了不合法的键', 'ID_GENERATOR_INVALID', { publicMessage: false })
    if (!idIsOccupied(occupied.table, candidate, occupied.seals.rows.map((row) => row.id))) { id = candidate; break }
  }
  if (!id) throw inputError('新经历 id 一直撞上已有身份，拒绝写入', 'ID_GENERATION_EXHAUSTED', { publicMessage: false })
  const row = {
    id,
    at: now.toISOString(),
    day: now.toLocaleDateString('sv-SE'),
    author: 'self',
    source,
    kind: safeKind,
    weight: WEIGHTS.has(weight) ? weight : 'normal',
    then: {
      text: safeText,
      scene: safeScene,
      feeling: feelings,
      thought: safeThought,
      unfinished: safeUnfinished,
      quote: quote && quote.text ? { text: tooLong('quote', quote.text, 500), source: tooLong('quote.source', quote.source || '', 120) } : null,
      state: state && typeof state === 'object' ? { at: now.toISOString(), ...state } : { at: now.toISOString() }
    },
    later: [],
    status: 'kept'
  }
  if (refIds.length) row.then.refs = refIds
  return row
}

// 追加一条经历（只追加；必要时补换行）。原来的写入逻辑原样搬出来，file 与 sqlite 双写共用这一份
function appendRecordLine(dir, row) {
  fs.mkdirSync(dir, { recursive: true })
  const fd = fs.openSync(path.join(dir, FILE), 'a+')
  try {
    const size = fs.fstatSync(fd).size
    const lastByte = Buffer.alloc(1)
    if (size) fs.readSync(fd, lastByte, 0, 1, size - 1)
    const separator = size && lastByte[0] !== 10 ? '\n' : ''
    fs.writeFileSync(fd, separator + JSON.stringify(row) + '\n', 'utf8')
    // 双写也要等原文落盘，才能向库提交这行对应的文件版本。
    try { fs.fsyncSync(fd) } catch (cause) {
      throw new Error('经历未能同步，停写并核对末行再重试。（Could not sync the experience. Stop writes and check the last line before retrying.）', { cause })
    }
    if (!size) fsyncDir(dir)
  } finally {
    fs.closeSync(fd)
  }
  return row
}

// 改主意 / 回头想：只追加一条 later 事件，不重写经历文件
// 先确认这条经历真的在：id 抄错时明说找不到，不留一条谁也看不见的后记
// feeling：她现在再想起这件事的感觉。当时的感觉留在 then.feeling 里不动；系统从不替她"淡化"
// backend='sqlite' 时同一行先写 JSONL 再写库
export function reviseExperience(dir, { id, thought, reason = '', feeling = [] }, opts = {}) {
  const target = writeTarget(opts)
  if (!isExperienceKey(id)) return { ok: false, code: 'INVALID_EXPERIENCE_KEY', error: 'Missing or invalid id（需要合法经历 id）' }
  if (!String(thought || '').trim()) return { ok: false, code: 'INVALID_INPUT', error: 'thought cannot be empty.（thought 不能是空的。）' }
  try {
    const safeThought = tooLong('thought', thought, LIMITS.laterThought)
    const safeReason = tooLong('reason', reason, LIMITS.laterReason)
    const feelings = feelingList(feeling, { name: 'feeling', perWord: true })
    // N3：认 id → 追加一条后记，全在同一把目录写锁里（读-算-写不跨锁）
    return withWriteLock(dir, () => {
      const hit = target.backend === 'sqlite' ? resolveIdInStore(dir, String(id)) : resolveId(dir, String(id))
      if (hit.ambiguous) return { ok: false, code: hit.code || 'EXPERIENCE_AMBIGUOUS', error: 'This legacy id is shared by several old experiences: ' + id + '. Use the current id listed by `read` to revise it.（这个旧 id 有好几条旧经历共用：' + id + '。用 read 里列出的当前 id 来改。）' }
      if (!hit.id) return { ok: false, code: 'EXPERIENCE_NOT_FOUND', error: notFoundMessage(id) }
      if (target.backend === 'file') {
        const row = laterEvents.append(dir, { id: hit.id, thought: safeThought, reason: safeReason, feeling: feelings })
        return { ok: true, id: row.id, at: row.at, ...(feelings.length ? { feeling: feelings } : {}) }
      }
      const row = laterEvents.buildRow({ id: hit.id, thought: safeThought, reason: safeReason, feeling: feelings })
      const result = appendToStore(dir, { events: [{ kind: 'later', row }], fileWrite: () => laterEvents.appendRow(dir, row) })
      if (result.storeStale) return { ok: true, storeStale: true }
      return { ok: true, id: row.id, at: row.at, ...(feelings.length ? { feeling: feelings } : {}) }
    }, { missing: () => ({ ok: false, code: 'EXPERIENCE_NOT_FOUND', error: notFoundMessage(id) }) })
  } catch (e) {
    return writeFailure(e)
  }
}

// 「这件没弄完的事」后来怎么样了：done / shelved / reopen
// 只追加一条状态事件；不改 then.unfinished，也不写成后记
// 重复同一个选择不写第二条；没关过的事 reopen 是空操作
export function setUnfinishedState(dir, { id, choice, note = '' } = {}) {
  if (!isExperienceKey(id)) return { ok: false, code: 'INVALID_EXPERIENCE_KEY', error: 'Missing or invalid id（需要合法经历 id）' }
  if (!unfinishedEvents.CHOICES.has(choice)) return { ok: false, code: 'INVALID_INPUT', error: 'state must be done / shelved / reopen（state 只能是 done / shelved / reopen）' }
  try {
    // N3：认 id、读那一条、判断、追加，全在同一把目录写锁里——和别的写者 / 擦除串行
    return withWriteLock(dir, () => {
      const target = resolveId(dir, String(id))
      if (target.ambiguous) return { ok: false, code: target.code || 'EXPERIENCE_AMBIGUOUS', error: 'This legacy id is shared by several old experiences: ' + id + '. Use the current id listed by `read`.（这个旧 id 有好几条旧经历共用：' + id + '。用 read 里列出的当前 id。）' }
      if (!target.id) return { ok: false, code: 'EXPERIENCE_NOT_FOUND', error: notFoundMessage(id) }
      const row = rowsById(dir, target.id)
      if (!row || !row.then || !row.then.unfinished) return { ok: false, code: 'INVALID_INPUT', error: 'This experience has no "unfinished" part, so there is nothing to close.（这条经历没有「还没弄完」的内容，不需要结案。）' }

      // 重读、判断、追加都在同一把锁里：两个进程同时提交同一选择，只有一个会写
      const decided = unfinishedEvents.internals.decide(dir, { id: target.id, keys: [...target.identity.S], choice, note: tooLong('note', note, 200) })
      if (decided.noop) return { ok: true, choice, noop: true }
      return { ok: true, id: target.id, at: decided.row.at, choice, noop: false }
    }, { missing: () => ({ ok: false, code: 'EXPERIENCE_NOT_FOUND', error: notFoundMessage(id) }) })
  } catch (e) {
    return writeFailure(e)
  }
}

// 单条：loadAll 会合并事件，这里绕开全量合并，只给存在性/未完判断用
function rowsById(dir, id) {
  const { rows } = identify(dir, { strict: false, strictTombstones: false })
  return rows.find((r) => r.id === id) || null
}

// 想起时记一笔：往 recall-events 追加一条事件，不动经历正文。
// ② 2.1：存在性和可见性必须先在目录写锁里解析；隐藏与不存在都是 EXPERIENCE_NOT_FOUND。
// ③：backend='sqlite' 时同一行先写 JSONL 再写库
export function markRecalled(dir, id, opts = {}) {
  const target = writeTarget(opts)
  if (!isExperienceKey(id)) return false
  return writeRecallMarks(dir, [id], target.backend, opts?.query, { direct: true }).has(id)
}

// 全量读取并不授权给封存经历记「想起」。同一把写锁里先核完所有身份，再追加第一笔。
function writeRecallMarks(dir, ids, backend, query, { direct = false } = {}) {
  const written = new Map()
  const missing = id => { throw Object.assign(new Error(notFoundMessage(id)), { code: 'EXPERIENCE_NOT_FOUND' }) }
  try {
    withWriteLock(dir, () => {
      const context = writeContext(dir, backend)
      const targets = ids.map(id => {
        const hit = context.state.resolveForWrite(id, 'write', context)
        if (hit.kind !== 'found') missing(id)
        return hit.cur
      })
      const rows = targets.map(id => recallEvents.buildRow({ id, query }))
      const fileWrite = () => recallEvents.internals.appendRows(dir, rows)
      if (backend === 'file') fileWrite()
      else {
        // JSONL 已落盘后库提交失败也算记上了，不重复追加。
        appendToStore(dir, { events: rows.map(row => ({ kind: 'recall', row })), fileWrite })
      }
      rows.forEach((row, i) => written.set(ids[i], row.at))
    }, { missing: () => missing(ids[0]) })
  } catch (error) {
    if (error?.code === 'EXPERIENCE_NOT_FOUND') throw error
    if (direct && (error?.code === 'LOCK_TIMEOUT' || error?.code === 'STORE_BUSY')) throw error
  }
  return written
}

// asOf：看那天的这一条（那之后的后记、选择、想起都不算）；那天还没写下就返回 null
// 默认视图：现在封存着的，点名也读不到（返回 null）；includeSealed: true + reason 才给（带 sealed 标记）
export function currentView(dir, id, opts = {}) {
  if (wantsFullView(publicViewOptions(opts))) return currentViewOnce(dir, id, opts)
  return withConsistentRead(dir, () => {
    if (backendName(opts.backend) === 'file') assertSealStorage(dir)
    return currentViewOnce(dir, id, opts)
  })
}

function currentViewOnce(dir, id, { asOf = null, backend = 'file', includeSealed = false, reason } = {}) {
  const rows = loadAll(dir, { asOf, backend, includeSealed, reason })
  return namedRow(dir, id, rows, { backend, includeSealed, reason })
}

// 相关度 × 重要度：重要的先被想起
// 阈值比较的是「原始重叠数」，重要度只影响排序，不影响过线门槛；门槛口径见 query-match.js
// mode='strict'（默认）：至少对上一个词，并且查询的意思至少 70% 被接住，宁可不召回也不硬凑
// mode='loose'：比 strict 松，但最低比例还在（长查询仍要够一定比例的词命中），
//               适合"想起来就该出现在眼前"的日常召回，宿主自行承担误召
// mark=false（默认）：只读；mark=true 追加一条 recall 事件（不重写经历文件）
// asOf：在那天的自己里找（只读）；翻旧日子不算"想起"，所以不能和 mark 一起用
// 她封存了的经历不会被召回；includeSealed=true 只给"她自己要翻"这种明确场景用
// gate：strict 下用哪套门槛。'cover'（默认，0.17 起）= 至少对上一个词 + 意思至少 70% 被接住；
//       'legacy' = 0.16 及以前的口径（长查询要 60% 的两字词对上），排序也照旧。宿主想保持旧行为时用
// backend：读哪个容器（默认 file，见 loadAll）；写路径（mark=true）同样认这个参数，
// JSONL 为准；旧的 dualWrite=false 已移除，传入会抛 DUAL_WRITE_REMOVED
// ranker：'literal'（默认，0.23.0 及以前的行为一个字都没改）或 'hybrid'（BM25 + 字符 n-gram + 小同义词表，
//         见 hybrid-recall.js）。实验性：指标没显著提升就不切默认，默认仍是字面检索。
// context：上一轮查询（字符串或数组）。宿主做多轮追问时把上下文一起递进来；字面检索把它拼到查询前面，
//         混合检索只用它排序（追问句本身几乎没有内容词时才用它补足门禁）。不传就是单轮，行为不变。
// ranker='embed' 时 mode / gate / minOverlap / minRatio 都不参与（它有自己的覆盖率门槛，见 embed-recall.js）；
// embed：向量函数注入（text → Float64Array）。不给就是确定性桩，每条命中带 embedKind='stub:char-ngram-hash'；
// 给了真模型时必须同时给 embedKind（模型名），否则会用桩的标签——宁可标签错，不许把桩说成语义。
// 空查询在 hybrid / embed 下返回空（字面检索的旧行为不变）。ranker 传 null / undefined 都按 literal 处理。
// graphExpand：图扩展（1 跳），默认 false —— 不传时结果与以前逐条相同。
//   打开后只在 limit 还有空位时补邻居（then.refs / link-events / 同一章节），补进来的
//   一律排在基础命中之后，不许插到已有命中前面；每条带 via，说明"因为哪几条才想到它"。
//   封存与 asOf 同样生效；补进来的不算"想起"，mark=true 也只给基础命中记一笔。
export function recall(dir, query, opts = {}) {
  writeTarget(opts) // 也在纯读召回入口拒绝已删除的 dualWrite:false
  const t0 = process.hrtime.bigint()
  const planned = withConsistentRead(dir, () => recallInner(dir, query, { ...opts, deferMark: true }))
  const hits = planned && planned.pendingRecallMarks
    ? commitRecallMarks(dir, planned.pendingRecallMarks)
    : planned
  metrics.recordRecall({ ms: Number(process.hrtime.bigint() - t0) / 1e6, hits: hits.length, backend: backendName(opts && opts.backend) })
  return hits
}

function commitRecallMarks(dir, { found, hits, query, backend }) {
  // 一次想起按身份记一笔。事件归文件首行，命中排序可能把重复行排在它前面。
  const ids = [...new Set(found.map(row => row.id))]
  const written = writeRecallMarks(dir, ids, backend, query)
  return found.map((row) => !row.duplicateOf && written.has(row.id)
    ? { ...row, recalls: Number(row.recalls || 0) + 1, lastRecalledAt: written.get(row.id) }
    : row).concat(hits.slice(found.length))
}

function recallInner(dir, query, { limit = 3, minOverlap = 1, mark = false, minRatio = 0.6, mode = 'strict', asOf = null, includeSealed = false, reason, gate = 'cover', backend = 'file', ranker = 'literal', context = null, embed = null, embedKind = null, graphExpand = false, onMeasure, deferMark = false } = {}) {
  if (mark && asOf !== null && asOf !== undefined && asOf !== '') throw new Error('Looking back at an earlier day does not record a recall: mark and asOf cannot be used together.（翻回旧日子时不记「想起」：mark 和 asOf 不能一起用。）')
  if (!['literal', 'hybrid', 'verified', 'embed'].includes(ranker)) {
    if (ranker === null || ranker === undefined) ranker = 'literal'
    else throw new Error('ranker must be literal, hybrid, verified or embed')
  }
  const verified = ranker === 'verified'
  // includeSealed 只认布尔值 true，而且要带 reason（见 visibility.js）
  const full = wantsFullView({ includeSealed, reason })
  if (verified && (full || graphExpand)) {
    throw new Error('verified recall requires unsealed evidence and does not support includeSealed or graphExpand')
  }
  // 默认视图里本来就没有封存的；includeSealed 要带 reason（见 visibility.js）
  const rows = loadAll(dir, { asOf, backend, includeSealed: full, ...(full ? { reason } : {}) })
  if (!Number.isSafeInteger(limit) || limit < 0) throw new RangeError('limit must be a non-negative integer')
  const q0 = String(query || '')
  const ctxText = Array.isArray(context) ? context.filter(Boolean).join(' ') : String(context || '')

  // 图扩展：只填基础命中剩下的名额。默认关时这一步整个不存在（返回的就是基础命中本身，
  // 连数组都不换），所以不传 graphExpand 的结果与以前逐条相同。
  // rows 已经按封存 / asOf / backend 过滤过，邻居不会绕开这些口径。
  const withExpand = (found) => {
    if (!graphExpand) return found
    const extra = expandHits({ rows, hits: found, limit, includeSealed: full })
    return extra.length ? found.concat(extra) : found
  }

  // 混合检索：放行门槛仍是防编造那套（覆盖率），BM25 只重排；mark 的行为和字面检索一致
  if (ranker === 'hybrid' || verified) {
    // 注入 embed 时，hybrid 在字面与原文核对都查空后做一次语义补查（见 hybrid-recall.js）；不注入时行为不变
    const found = hybridRank({ rows, query: q0, context: ctxText, limit, verified, passageFallback: !verified, ...(full ? { includeSealed: true } : {}), ...(ranker === 'hybrid' && embed ? { embed } : {}) })
    const hits = withExpand(found)
    if (!mark || !found.length) return hits
    const pending = { found, hits, query: q0, backend }
    if (deferMark) return { pendingRecallMarks: pending }
    return commitRecallMarks(dir, pending)
  }

  // 语义检索（实验）：门禁与 hybrid 同口径，排序用向量；默认桩，不代表语义效果
  if (ranker === 'embed') {
// 真向量由调用方注入（见 tools/ollama-embed.mjs）；不注入就用确定性桩，命中里带 embedKind 标明是桩
    const found = embedRank({ rows, query: q0, context: ctxText, limit, ...(embed ? { embed } : {}), ...(embedKind ? { embedKind } : {}) })
    const hits = withExpand(found)
    if (!mark || !found.length) return hits
    const pending = { found, hits, query: q0, backend }
    if (deferMark) return { pendingRecallMarks: pending }
    return commitRecallMarks(dir, pending)
  }

  const q = ctxText ? ctxText + ' ' + q0 : q0
  const parsed = queryTerms(q)
  const { terms } = parsed
  const required = requiredOverlap(parsed, { mode, minOverlap, minRatio })
  const units = contentUnits(q)

  const measure = (r) => {
    const fields = []
    const matched = new Set()
    const take = (hits, label) => {
      if (!hits.size) return
      for (const g of hits) matched.add(g)
      if (!fields.includes(label)) fields.push(label)
    }
    // 最初写下的、原文锚、后来才明白的：都参与匹配；后记逐条看，记下是哪几条让它被想起
    take(matchedTerms(terms, r.then.text + ' ' + r.then.thought + ' ' + (r.then.feeling || []).join(' ')), 'then')
    if (r.then.quote) take(matchedTerms(terms, (r.then.quote.text || '') + ' ' + (r.then.quote.source || '')), 'quote')
    const matchedLater = []
    const laterText = (l) => String(l.thought || '') + ' ' + (Array.isArray(l.feeling) ? l.feeling.join(' ') : '')
    for (const l of r.later || []) {
      const hits = matchedTerms(terms, laterText(l))
      if (hits.size) matchedLater.push(l)
      take(hits, 'later')
    }

    // 记录自身的规模：长记录天然更容易碰巧命中，排序时按 √长度 归一化
    // cover 用原文拼起来的这段算（不要先归一化：拉丁词要按整词比，抹掉空格就成了一整个词）
    const fieldsText = [
      r.then.text, r.then.thought, (r.then.feeling || []).join(' '),
      r.then.quote ? r.then.quote.text : '', r.then.quote ? r.then.quote.source : '',
      (r.later || []).map(laterText).join(' ')
    ].join(' ')
    const size = Math.max(1, normalizeText(fieldsText).length - 1)
    return { matched, n: matched.size, size, matchedIn: fields, matchedLater, cover: coverage(units, fieldsText) }
  }
  const weightOf = (r) => (r.weight === 'important' ? 3 : r.weight === 'minor' ? 0.5 : 1)
  const found = rows.map((r) => {
    const { matched, n, size, matchedIn, matchedLater, cover } = measure(r)
    const legacy = gate === 'legacy'
    const s = (n / Math.sqrt(size)) * weightOf(r) * (legacy ? 1 : 0.5 + cover)
    if (onMeasure) onMeasure({ id: r.id, day: r.day, at: r.at, matched: [...matched], cover, score: s,
      required: legacy || mode === 'loose' ? required : minOverlap,
      passes: !q || (legacy || mode === 'loose' ? n >= required : n >= minOverlap && cover >= MIN_COVER) })
    return { r: { ...r, matchedIn, matchedLater }, n, cover, s }
  })
    // strict（0.17 起）：至少对上一个词，并且查询的意思至少 MIN_COVER 在这段记忆里找得到；
    // loose：要够 minOverlap 个词，并且长查询还要够最低比例（requiredOverlap 里算）
    .filter((x) => (!q ? true : mode === 'loose' || gate === 'legacy' ? x.n >= required : x.n >= minOverlap && x.cover >= MIN_COVER))
    .sort((a, b) => b.s - a.s || String(b.r.at).localeCompare(String(a.r.at)))
    .slice(0, limit).map((x) => x.r)
  const picked = withExpand(found)

  if (!mark || !found.length) return picked

  // 记完就地 +1，不回读全量；下一次读取自然会对上。
  // 只记基础命中：扩展补进来的不算"想起"（她没被问起，是顺着别的线索想到的）。
  const pending = { found, hits: picked, query: q, backend }
  if (deferMark) return { pendingRecallMarks: pending }
  return commitRecallMarks(dir, pending)
}

const laterDay = (l) => l.day || localDay(l.at)
const sameLater = (a, b) => a === b || (a.at === b.at && a.thought === b.thought)

// 两段式的文字：zh（默认，原样不变）/ en。宿主按自己的用户选；鲸鲸的插件不传 lang，照旧是中文
const TEXT = {
  zh: {
    missing: (id) => '（' + id + '，找不到了）', sealedRef: '（一件你封存了的事）', ref: (x) => x.day + '「' + x.text + '」',
    then: '【当时】', time: '- 时间：', scene: '- 场景：', quote: '- 我读到的原文：', src: (s) => '（' + s + '）', text: '- 我写下的话：',
    refs: '- 是从这几件事想到的：', sep: '；', feelSep: '、', feeling: '- 当时的感觉：', thought: '- 当时的想法：', unfinished: '- 还没完的：',
    mood: '- 记录里的情绪：', legacy: '- （这条只留下感想，当时的原文没记）',
    asOfHead: (d) => '【那时（截至 ' + d + '）】', asOfNote: (d) => '- 这是截至 ' + d + ' 的样子；那之后写下的后记和选择不在这里',
    nowHead: '【现在】', nowTime: '- 现在时间：', locale: 'zh-CN',
    sealed: (s) => '- 这件事你' + (s.afterAsOf ? '后来' : '') + '封存了（' + s.day + '）：不会再被主动想起；它还在，想解封随时可以',
    recalls: (n, last) => '- 这条被你想起过 ' + n + ' 次' + (last ? '，上次是 ' + last : ''),
    hit: '- 这次想起它，是因为后来写过：', latest: '- 最近一次回头想：', laterOnly: '- 后来你想过：', day: (d) => '（' + d + '）',
    more: (all, rest) => '- （后来一共回头想过 ' + all + ' 次，这里没列出的 ' + rest + ' 次可以用 read 看）',
    felt: '- 后来再想起的感觉：', noLater: '- 还没有文字后记',
    refsUpdated: '- 依据后来有更新：', updatedRef: (r, s) => r + '，在这条写下之后又添了 ' + s.count + ' 条后记（最近一条 ' + s.day + '）',
    citedBy: (n, list, more) => '- 后来有 ' + n + ' 条回想提到它：' + list + (more ? '；……' : ''),
    links: '- 你后来把它和这些事连在一起：', linkReason: (r, d) => '——' + r + '（' + d + '）',
    chapters: (names) => '- 你把那段日子叫做' + names.map((c) => '「' + c + '」').join('、'),
    done: (prev) => (prev === 'shelved' ? '放下过，后来想通了' : '后来想通了'),
    shelved: (prev) => (prev === 'done' ? '想通过一次，后来又决定先放下' : '先放下了，还没想通'),
    reopen: (prev) => (prev === 'done' ? '想通过一次，后来又决定接着想' : '放下过，后来又决定接着想'),
    unfinishedState: (u, p, d) => '- 当时没弄完的「' + u + '」：' + p + '（' + d + '）',
    end: '以上是那天留下的全部；没留下的，我不记得。'
  },
  en: {
    missing: (id) => '(' + id + ', can no longer be found)', sealedRef: '(something you sealed)', ref: (x) => x.day + ' "' + x.text + '"',
    then: '[Then]', time: '- When: ', scene: '- Scene: ', quote: '- What I read: ', src: (s) => ' (' + s + ')', text: '- What I wrote: ',
    refs: '- What made me think of it: ', sep: '; ', feelSep: ', ', feeling: '- How I felt then: ', thought: '- What I thought then: ', unfinished: '- Left unfinished: ',
    mood: '- Mood on record: ', legacy: '- (Only the reflection was kept; the original text was not recorded)',
    asOfHead: (d) => '[As of ' + d + ']', asOfNote: (d) => '- This is how it looked as of ' + d + '; later notes and choices are not shown',
    nowHead: '[Now]', nowTime: '- Current time: ', locale: 'en-CA',
    sealed: (s) => '- You ' + (s.afterAsOf ? 'later ' : '') + 'sealed this (' + s.day + '): it will not be brought up again; it still exists and can be unsealed any time',
    recalls: (n, last) => '- You have recalled this ' + n + ' time' + (n === 1 ? '' : 's') + (last ? ', last on ' + last : ''),
    hit: '- Recalled this time because of a later note: ', latest: '- Most recent look back: ', laterOnly: '- Later you thought: ', day: (d) => ' (' + d + ')',
    more: (all, rest) => '- (You looked back ' + all + ' times in all; the other ' + rest + ' are in `read`)',
    felt: '- How it felt when recalled later: ', noLater: '- No later notes yet',
    refsUpdated: '- What it was based on has newer notes: ', updatedRef: (r, s) => r + ' got ' + s.count + ' later note' + (s.count === 1 ? '' : 's') + ' after this was written (latest ' + s.day + ')',
    citedBy: (n, list, more) => '- Later, ' + n + ' look-back' + (n === 1 ? '' : 's') + ' mentioned it: ' + list + (more ? '; …' : ''),
    links: '- Later you linked it with: ', linkReason: (r, d) => ' — ' + r + ' (' + d + ')',
    chapters: (names) => '- You call that time ' + names.map((c) => '"' + c + '"').join(', '),
    done: (prev) => (prev === 'shelved' ? 'set aside once, then resolved' : 'resolved later'),
    shelved: (prev) => (prev === 'done' ? 'resolved once, then set aside again' : 'set aside, not resolved yet'),
    reopen: (prev) => (prev === 'done' ? 'resolved once, then picked up again' : 'set aside once, then picked up again'),
    unfinishedState: (u, p, d) => '- The unfinished "' + u + '": ' + p + ' (' + d + ')',
    end: 'That is everything left from that day; what was not written down, I do not remember.'
  }
}
const textOf = (lang) => TEXT[lang === 'en' ? 'en' : 'zh']
const refLineIn = (L) => (x) => x.missing ? L.missing(x.id) : x.sealed ? L.sealedRef : L.ref(x)
const refLine = refLineIn(TEXT.zh)

// 「当时 / 现在」两段式：模板拼，不调模型；没有的字段就如实说没有
// 后记：这次是被哪条后记想起的，就把那条原样给她；再给最近的一条。各带各的日子，不截断
// 翻回那天（entry.viewAsOf）时，第二段是【那时】：只有那天之前的后记和选择
// lang：'zh'（默认）或 'en'。只换标签，她写下的内容原样不动
// 传进来的条目带 sealed 标记（全量视图读出来的）时，默认不渲染（返回空串），指向封存的引用、联想也不列；
// 她自己要翻时调用方传 includeSealed: true（读的那一步已经写过 reason）
export function renderTwoPart(entry, { now = new Date(), lang = 'zh', excerpt, includeSealed } = {}) {
  const showSealed = sealedSwitch(includeSealed)
  if (excerpt && (showSealed || entry?.sealed)) throw new Error('Sealed experiences cannot be excerpted')
  if (!entry) return ''
  if (!showSealed) {
    entry = dropMarked([entry])[0]
    if (!entry) return ''
  }
  const L = textOf(lang)
  const ref = refLineIn(L)
  let shortened = false
  const sourceLine = (label, text) => {
    if (!excerpt || text.length <= excerpt.maxChars) return label + text
    shortened = true
    const { query, maxChars } = excerpt
    const matched = matchedTerms(queryTerms(query).terms, text)
    // 0.40：窗口起点落在「（想象）」标签后面的，把标签补回窗口前面，节选里不出现不带标签的想象
    // 原始证据窗口的偏移供宿主定位；渲染时才收齐两端的字符。
    const ranges = evidenceWindows(text, query, matched, maxChars).windows
    const windows = relabelWindows(text, ranges.map(w => wholeRange(text, w.offset, w.end)))
    const sample = windows.length ? windows.map(w => w.text).join(' …… ') : clipText(text, maxChars)
    const suffix = lang === 'en' ? ' (excerpt of ' + text.length + ' chars, read by id for full text): '
      : '（节选，全文 ' + text.length + ' 字，可以按 id 翻全文）：'
    return label.replace(/[:：]\s*$/, '') + suffix + sample
  }
  if (excerpt && (!Number.isSafeInteger(excerpt.maxChars) || excerpt.maxChars < 80)) throw new RangeError('excerpt.maxChars must be an integer >= 80')
  const t = entry.then
  const when = new Date(entry.at || entry.day)
  const hh = Number.isNaN(when.getTime()) ? '' : when.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
  const lines = []
  lines.push(L.then)
  lines.push(L.time + (entry.day || '') + (hh ? ' ' + hh : ''))
  if (t.scene) lines.push(L.scene + t.scene)
  if (t.quote && t.quote.text) lines.push(sourceLine(L.quote, t.quote.text) + (t.quote.source ? L.src(t.quote.source) : ''))
  lines.push(sourceLine(L.text, t.text))
  if (Array.isArray(entry.refsInfo) && entry.refsInfo.length) lines.push(L.refs + entry.refsInfo.map(p => excerpt && p.missing ? (lang === 'en' ? '(unavailable)' : '（找不到了）') : ref(p)).join(L.sep))
  if ((t.feeling || []).length) lines.push(L.feeling + t.feeling.join(L.feelSep))
  if (t.thought) lines.push(L.thought + t.thought)
  if (t.unfinished) lines.push(L.unfinished + t.unfinished)
  if (t.state && t.state.mood) lines.push(L.mood + t.state.mood)
  if (entry.legacy && !t.quote) lines.push(L.legacy)
  // 截在一天的最后一刻就只写日期；截在一天当中就写到分钟，免得让人以为整天都算进去了
  let asOfDay = ''
  if (entry.viewAsOf) {
    const d = new Date(entry.viewAsOf)
    const endOfDay = d.getDate() !== new Date(d.getTime() + 1).getDate()
    asOfDay = dayOf(d.getTime()) + (endOfDay ? '' : ' ' + d.toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false }))
  }
  if (asOfDay) {
    lines.push('', L.asOfHead(asOfDay))
    lines.push(L.asOfNote(asOfDay))
  } else {
    lines.push('', L.nowHead)
    if (now !== null) lines.push(L.nowTime + now.toLocaleString(L.locale, { hour12: false }))
  }
  if (entry.sealed) lines.push(L.sealed(entry.sealed))
  lines.push(L.recalls(Number(entry.recalls || 0), localDay(entry.lastRecalledAt)))
  const later = Array.isArray(entry.later) ? entry.later : []
  if (later.length) {
    const last = later[later.length - 1]
    const hits = (entry.matchedLater || []).filter((l) => !sameLater(l, last))
    for (const l of hits) lines.push(L.hit + String(l.thought || '') + L.day(laterDay(l)))
    lines.push((hits.length ? L.latest : L.laterOnly) + String(last.thought || '') + L.day(laterDay(last)))
    const shown = hits.length + 1
    if (later.length > shown) lines.push(L.more(later.length, later.length - shown))
    // 后来再想起时的感觉：取最近一条写了感觉的后记；她没写，就不替她说
    const felt = [...later].reverse().find((l) => Array.isArray(l.feeling) && l.feeling.length)
    if (felt) lines.push(L.felt + felt.feeling.join(L.feelSep) + L.day(laterDay(felt)))
  } else {
    lines.push(L.noLater)
  }
  const updated = (Array.isArray(entry.refsInfo) ? entry.refsInfo : []).filter((p) => p.laterSince)
  if (updated.length) lines.push(L.refsUpdated + updated.map((p) => L.updatedRef(ref(p), p.laterSince)).join(L.sep))
  if (Array.isArray(entry.citedBy) && entry.citedBy.length) {
    const shownRefs = entry.citedBy.slice(-3)
    lines.push(L.citedBy(entry.citedBy.length, shownRefs.map(ref).join(L.sep), entry.citedBy.length > shownRefs.length))
  }
  // 事后联想：另一头封存了的，连理由也不给（理由本身也会把那件事带回来）
  if (Array.isArray(entry.links) && entry.links.length) {
    lines.push(L.links + entry.links.map((l) => l.sealed ? ref(l) : ref(l) + L.linkReason(l.reason, l.linkDay)).join(L.sep))
  }
  if (Array.isArray(entry.chapters) && entry.chapters.length) {
    lines.push(L.chapters(entry.chapters.map((c) => c.name)))
  }
  const st = entry.unfinishedState
  if (st && t.unfinished) {
    const when2 = st.day || localDay(st.at)
    const history = st.history || []
    // 只看最近一次决定之前的那一次，不用 includes 猜
    const prev = history.length >= 2 ? history[history.length - 2] : ''
    const phrase = L[st.choice] ? L[st.choice](prev) : ''
    if (phrase) lines.push(L.unfinishedState(t.unfinished, phrase, when2))
  }
  const end = lang === 'en' ? 'This is an excerpt. Read the full text by id for the rest.' : '这是节选；没列出的部分可以按 id 翻全文。'
  lines.push('', shortened ? end : L.end)
  return joinLines(lines)
}

// 给擦除（阶段 4）复用的内部口径：一行原样 → 她的一条经历（含旧格式的 id 推导）
const defaultNewExperienceId = ({ now }) => 'exp_' + now.getTime().toString(36) + Math.random().toString(36).slice(2, 6)
export const internals = { WEIGHTS, FILE, normalize, legacyId, loadView, identitiesOf, identifyRaw, newExperienceId: defaultNewExperienceId, defaultNewExperienceId }
// 兼容旧调用：只要一句摘要的地方仍可用
// 宿主拿用户的原话直接来召回、再自动塞进提示词：默认走 strict 的新口径（cover）。
// 旧口径（legacy）在同批用例上编造率 27.8%（见 docs/reports/eval.md），自动递回不能默认用它；
// 确实要保持 0.16 行为的宿主显式传 gate: 'legacy'。
export function recallForContext(dir, query, { max = 1, gate = 'cover' } = {}) {
  return recall(dir, query, { limit: max, gate }).map((r) => ({ id: r.id, day: r.day, text: r.then.text, thought: r.then.thought, weight: r.weight, raw: r }))
}
