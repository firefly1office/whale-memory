// 她选择的遗忘：封存 / 解封。一行一个 { id, at, day, action, note? }，只追加
// 封存不是删除：原文、后记、选择都还在；只是不再被主动想起（召回、醒来、别的回想里的摘要都避开它）
// 要真的抹掉一条，用 eraseExperience（阶段 4：整条撤回 + 墓碑）；封存事件本身不删
import { clipText } from './text-boundary.js'
import fs from 'node:fs'
import path from 'node:path'
import { withFileLock, withWriteLock } from './file-lock.js'
import { before } from './as-of.js'
import { buildIdentityTable, sealState } from './identity.js'
import { inputError } from './write-receipt.js'

const FILE = 'seal-events.jsonl'
export const ACTIONS = new Set(['seal', 'unseal'])

export function eventsFile(memDir) {
  return path.join(memDir, FILE)
}

// 造一行封存事件，但**不落盘**（写路径切 sqlite 时两边存同一行，见 later-events.buildRow）
export function buildRow({ id, action, note = '' } = {}) {
  if (!validId(id)) throw inputError('id must be a non-empty string without surrounding spaces（id 要是前后没有空白的非空字符串）')
  if (!ACTIONS.has(action)) throw inputError('action must be seal / unseal（action 只能是 seal / unseal）')
  return makeRow({ id, action, note })
}

// 追加一行**已经造好**的事件（双写用）
export function appendRow(memDir, row, opts = {}) {
  if (!isValid(row)) throw inputError('seal 事件不合格（缺 id / action），拒绝写入', 'SEAL_EVENT_INVALID')
  fs.mkdirSync(memDir, { recursive: true })
  return withFileLock(eventsFile(memDir) + '.lock', () => appendUnlocked(memDir, row), opts)
}
  function makeRow({ id, action, note }) {
  const now = new Date()
  return { id: String(id), at: now.toISOString(), day: now.toLocaleDateString('sv-SE'), action, note: clipText(String(note || ''), 200) }
}

// 调用前必须已经持有锁
function appendUnlocked(memDir, row) {
  const file = eventsFile(memDir)
  let prefix = ''
  try {
    const st = fs.statSync(file)
    if (st.size) {
      const fd = fs.openSync(file, 'r')
      const buf = Buffer.alloc(1)
      fs.readSync(fd, buf, 0, 1, st.size - 1)
      fs.closeSync(fd)
      if (buf[0] !== 10) prefix = '\n'
    }
  } catch { }
  fs.appendFileSync(file, prefix + JSON.stringify(row) + '\n', 'utf8')
  return row
}

// 同一把锁里「重读当前状态 → 判断 → 追加」：已经封存的再封存、没封存的解封，都是空操作，不写第二条
// keys：这条经历的完整身份（当前 id 与能安全认领的旧 id）；initial：记录行里自带的旧式封存标记（没有任何事件时的状态）。
// 现在封不封存按这些键上**最后一次**动作重放，和读取端（visibility 的隐藏身份集合）同一口径；
// 解封只需要在当前 id 上追加一条 unseal，它是最后一次动作，旧 id 上的封存和行内标记都被它盖过。
// 内部入口：调用方在目录写锁里给出完整身份表；这里在自己的文件锁里重读日志后判定。
function decideWithTable(memDir, { id, action, note = '', dryRun = false, table, identity = null } = {}, opts = {}) {
  if (typeof dryRun !== 'boolean') throw inputError('dryRun must be boolean')
  if (!validId(id)) throw inputError('id must be a non-empty string without surrounding spaces（id 要是前后没有空白的非空字符串）')
  if (!ACTIONS.has(action)) throw inputError('action must be seal / unseal（action 只能是 seal / unseal）')
  const decideNow = () => {
    const all = readAll(memDir)
    const state = sealState(table, lastActions(all))
    const target = identity || table.byCur.get(id)
    const decision = action === 'seal' ? state.sealDecision(target) : state.unsealDecision(target)
    if (!all.bad && decision.noop) return { row: decision.row, noop: true }
    if (dryRun) return { row: null, noop: false }
    return { row: appendUnlocked(memDir, makeRow({ id, action, note })), noop: false }
  }
  if (dryRun) return decideNow()
  // 审23-阻断4：先拿目录写锁（外锁 → 建目录 → 内锁；在业务写里调用时是重入），再拿封存日志自己的锁
  return withWriteLock(memDir, () => withFileLock(eventsFile(memDir) + '.lock', decideNow, opts), { ...opts, create: true })
}

export function decide(memDir, { id, action, note = '', dryRun = false, keys = null, initial = false } = {}, opts = {}) {
  const former = (Array.isArray(keys) ? keys : []).find((key) => key && key !== id) || ''
  const table = buildIdentityTable([{ id, then: { text: 'identity decision' }, ...(former ? { formerId: former } : {}), ...(initial ? { sealed: true } : {}) }])
  const res = decideWithTable(memDir, { id, action, note, dryRun, table }, opts)
  if (res.noop) return { ok: true, noop: true, action }
  if (dryRun) return { ok: true, noop: false, action, dryRun: true }
  return { ok: true, noop: false, id: res.row.id, at: res.row.at, action, note }
}

export function readAll(memDir) {
  let raw = ''
  try {
    raw = fs.readFileSync(eventsFile(memDir), 'utf8')
  } catch (error) {
    // 只有"还没有这个文件"能当空；权限、磁盘、路径是目录这类错误必须抛出去。
    // 否则正文可读、封存日志读不出来时，召回/醒来/书会当成"她什么都没封存"。
    if (error?.code === 'ENOENT') return { rows: [], bad: 0 }
    const wrapped = new Error('封存日志读不出来：' + String(error?.message || error))
    wrapped.code = 'SEAL_EVENTS_UNREADABLE'
    wrapped.cause = error
    throw wrapped
  }
  const rows = []
  let bad = 0
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      if (isValid(r)) rows.push(r)
      else bad += 1
    } catch { bad += 1 }
  }
  return { rows, bad }
}

// 规范的经历 id：非空字符串、前后没有空白。读（isValid）写（buildRow / decide / appendRow）共用这一条
export function validId(id) {
  return typeof id === 'string' && id.length > 0 && id === id.trim()
}

// 一行算不算合格的封存事件。文件和 SQLite 两个容器用同一条判据，坏行的口径才一致
// id 必须是非空字符串、前后没有空白：数组、数字这类值能解析成 JSON，却对不上任何经历（读取方按字符串查），
// 放过它就等于让这一行封存悄悄失效，所以算坏行（展示路径因此 fail closed）
export function isValid(r) {
  return Boolean(r && validId(r.id) && ACTIONS.has(r.action))
}

// 每个键上的最后一次动作（含解封），带它在日志里的序号：一条经历有当前 id 和旧 id 两个键时，
// 按序号比谁更晚，才能正确重放（只看「哪些键现在封存着」会让旧 id 上的封存盖不掉）。strict 与 sealedFrom 相同
export function lastActions({ rows, bad }, { until = null, strict = false } = {}) {
  if (strict && bad > 0) {
    const error = new Error('封存日志有 ' + bad + ' 行无法解析，封存状态不确定')
    error.code = 'SEAL_EVENTS_CORRUPT'
    error.bad = bad
    throw error
  }
  const map = new Map()
  rows.forEach((r, seq) => {
    if (!before(r, until)) return
    map.set(r.id, { action: r.action, seq, at: r.at, day: r.day, note: r.note || '' })
  })
  return map
}

export function lastActionsByExp(memDir, opts = {}) {
  return lastActions(readAll(memDir), opts)
}

// 每个经历 id 现在是否封存着：只收最后一次是 seal 的；until 用于翻回那天（那时还没封存就不算）
// strict：展示路径用。日志里有坏行时"某条经历唯一一次封存"可能正好坏掉，
// 这时不能默认可见——把"状态未知"抛给调用方（fail closed）。
export function sealedByExp(memDir, { until = null, strict = false } = {}) {
  return sealedFrom(readAll(memDir), { until, strict })
}

// 同上，但输入是已经读出来的 { rows, bad }（不碰文件）：SQLite 后端走这里，坏行同样 fail closed
export function sealedFrom({ rows, bad }, { until = null, strict = false } = {}) {
  if (strict && bad > 0) {
    const error = new Error('封存日志有 ' + bad + ' 行无法解析，封存状态不确定')
    error.code = 'SEAL_EVENTS_CORRUPT'
    error.bad = bad
    throw error
  }
  const last = new Map()
  for (const r of rows) {
    if (!before(r, until)) continue
    last.set(r.id, r)
  }
  const map = new Map()
  for (const [id, r] of last) if (r.action === 'seal') map.set(id, { at: r.at, day: r.day, note: r.note || '' })
  return map
}

export const internals = { FILE, decide: decideWithTable }
