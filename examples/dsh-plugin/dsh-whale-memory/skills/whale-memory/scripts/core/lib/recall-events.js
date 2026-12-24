// 想起是事件：只追加，不改经历正文
// 一行一个 { id, at, query, chatKey?, backfilled? }
// 参数是记忆目录本身（<data>/plugin-data/biomimetic-memory），与 self-experience 一致
import { clipText } from './text-boundary.js'
import fs from 'node:fs'
import path from 'node:path'
import { withFileLock } from './file-lock.js'
import { before } from './as-of.js'
import { readView } from './visibility.js'
import { isExperienceKey } from './identity.js'
import { fileVersion } from './file-version.js'

const FILE = 'recall-events.jsonl'

export function eventsFile(memDir) {
  return path.join(memDir, FILE)
}

function ensureDir(memDir) {
  fs.mkdirSync(memDir, { recursive: true })
}



// 造一行想起事件，但**不落盘**（写路径切 sqlite 时两边存同一行，见 later-events.buildRow）
export function buildRow({ id, query = '', chatKey = '', backfilled = false } = {}) {
  if (!isExperienceKey(id)) throw Object.assign(new Error('id cannot be empty or invalid（id 不能为空，且必须是合法经历键）'), { code: 'INVALID_EXPERIENCE_KEY' })
  const row = {
    id: String(id),
    at: new Date().toISOString(),
    query: clipText(String(query || ''), 200),
    chatKey: clipText(String(chatKey || ''), 120)
  }
  if (backfilled) row.backfilled = true
  return row
}

// 追加一行**已经造好**的事件（双写用）
export function appendRow(memDir, row, opts = {}) {
  if (!isValid(row)) throw new Error('recall 事件不合格（缺 id），拒绝写入')
  ensureDir(memDir)
  return withFileLock(eventsFile(memDir) + '.lock', () => {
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
  }, opts)
}

export function append(memDir, payload = {}, opts = {}) {
  return appendRow(memDir, buildRow(payload), opts)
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
    const wrapped = new Error('事件日志读不出来：recall-events.jsonl：' + String(error && error.message ? error.message : error))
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

// 一行算不算合格的想起事件。文件和 SQLite 两个容器用同一条判据，坏行的口径才一致
export function isValid(r) {
  return Boolean(r && isExperienceKey(r.id))
}

// 进程内缓存：同一进程里连续 recall 不再重复解析整个事件文件
const memo = new Map()

// until：只数这一刻之前（含）的想起；截断查询不走缓存
export function countByExp(memDir, { until = null, includeSealed, reason } = {}) {
  return readView(memDir, () => rawCounts(memDir, until), { includeSealed, reason, kind: 'eventMap' })
}

function cloneCounts(map) {
  return new Map([...map].map(([id, value]) => [id, { ...value }]))
}

// 原样计数（缓存只存内部值；调用方拿到 Map 和值的复制件）
function rawCounts(memDir, until) {
  const file = eventsFile(memDir)
  const stamp = fileVersion(file)
  const hit = until === null ? memo.get(memDir) : null
  if (hit && hit.stamp === stamp) return cloneCounts(hit.map)

  const map = countRows(readRaw(memDir).rows, { until })
  if (until === null) memo.set(memDir, { stamp, map })
  return cloneCounts(map)
}

// 同上，但输入是已经读出来的行（不碰文件、不走缓存）：SQLite 后端走这里
export function countRows(rows, { until = null } = {}) {
  const map = new Map()
  for (const r of rows) {
    if (!before(r, until)) continue
    const cur = map.get(r.id) || { count: 0, lastAt: '' }
    cur.count += 1
    if (String(r.at || '') > cur.lastAt) cur.lastAt = String(r.at || '')
    map.set(r.id, cur)
  }
  return map
}

// 0.43 起默认视图：属于看不见的经历的想起记录不出现；原始读取要 includeSealed: true + reason
export function list(memDir, { id = '', limit = 20, includeSealed, reason } = {}) {
  const { rows } = readView(memDir, () => readRaw(memDir), { includeSealed, reason, kind: 'eventLog' })
  return rows
    .filter((r) => !id || r.id === id)
    .slice(-limit)
    .reverse()
}

export const internals = { FILE }