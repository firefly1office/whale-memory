// 改主意是事件：只追加，不改 then，也不重写经历文件
// 一行一个 { id, at, day, thought, reason?, feeling? }
// feeling 是她「后来再想起时」的感觉；当时的感觉在 then.feeling 里，永远不动
import fs from 'node:fs'
import path from 'node:path'
import { appendLog } from './append-line.js'
import { withFileLock } from './file-lock.js'
import { before } from './as-of.js'
import { readView } from './visibility.js'
import { isExperienceKey } from './identity.js'
import { inputError } from './write-receipt.js'

const FILE = 'later-events.jsonl'

export function eventsFile(memDir) {
  return path.join(memDir, FILE)
}

// 造一行后记事件，但**不落盘**。写路径切 sqlite 时，JSONL 与库必须存同一行（逐字段相同），
// 所以"造行"和"写行"拆开：append = buildRow + appendRow。
export function buildRow({ id, thought, reason = '', feeling = [] } = {}) {
  if (!isExperienceKey(id)) throw Object.assign(new Error('id cannot be empty or invalid（id 不能为空，且必须是合法经历键）'), { code: 'INVALID_EXPERIENCE_KEY' })
  if (!String(thought || '').trim()) throw inputError('thought cannot be empty（thought 不能为空）')
  const now = new Date()
  const row = {
    id: String(id),
    at: now.toISOString(),
    day: now.toLocaleDateString('sv-SE'),
    thought: String(thought),
    reason: String(reason || '')
  }
  if (Array.isArray(feeling) && feeling.length) row.feeling = feeling.map(String)
  return row
}

export function append(memDir, payload = {}, opts = {}) {
  return appendRow(memDir, buildRow(payload), opts)
}

// 追加一行**已经造好**的事件（双写用：同一行同时进 JSONL 与库）
export function appendRow(memDir, row, opts = {}) {
  if (!isValid(row)) throw inputError('later 事件不合格（缺 id / thought），拒绝写入', 'LATER_EVENT_INVALID')
  fs.mkdirSync(memDir, { recursive: true })
  return withFileLock(eventsFile(memDir) + '.lock', () => {
    appendLog(eventsFile(memDir), JSON.stringify(row) + '\n')
    return row
  }, opts)
}

// 原始存储接口（第 2 轮审稿 S6）：直接读事件日志会读出封存经历的内容（id、正文、查询）。
// 0.43 起默认走默认视图（属于看不见的经历的行不出现、坏封存日志抛错）；原样读取要 includeSealed: true + reason，
// 只给备份、计坏行、迁移、合并进经历这类内部用途，不得直接用于展示或提示词。
export function readAll(memDir, { includeSealed, reason } = {}) {
  return readView(memDir, () => readRaw(memDir), { includeSealed, reason, kind: 'eventLog' })
}

function readRaw(memDir) {
  let raw = ''
  try {
    raw = fs.readFileSync(eventsFile(memDir), 'utf8')
  } catch (error) {
    // 只有"还没有这个文件"能当空；权限、是目录、坏盘必须报出来，不能当成 0 条。
    if (error && error.code === 'ENOENT') return { rows: [], bad: 0 }
    const wrapped = new Error('事件日志读不出来：later-events.jsonl：' + String(error && error.message ? error.message : error))
    wrapped.code = 'EVENTS_UNREADABLE'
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

// 一行算不算合格的后记事件。文件和 SQLite 两个容器用同一条判据，坏行的口径才一致
export function isValid(r) {
  return Boolean(r && isExperienceKey(r.id) && r.thought)
}

// until：只要这一刻之前（含）写下的后记，「翻回那天的自己」用
export function groupByExp(memDir, { until = null, includeSealed, reason } = {}) {
  return readView(memDir, () => groupRows(readRaw(memDir).rows, { until }), { includeSealed, reason, kind: 'eventMap' })
}

// 同上，但输入是已经读出来的行（不碰文件）：SQLite 后端从库里读出事件后走这里
export function groupRows(rows, { until = null } = {}) {
  const map = new Map()
  for (const r of rows) {
    if (!before(r, until)) continue
    const list = map.get(r.id) || []
    list.push(r)
    map.set(r.id, list)
  }
  return map
}

// 0.43 起默认视图：属于看不见的经历的后记不出现；原始读取要 includeSealed: true + reason
export function list(memDir, { id = '', limit = 20, includeSealed, reason } = {}) {
  const { rows } = readView(memDir, () => readRaw(memDir), { includeSealed, reason, kind: 'eventLog' })
  return rows.filter((r) => !id || r.id === id).slice(-limit).reverse()
}

export const internals = { FILE }
