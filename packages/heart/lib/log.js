// 心的底层：只追加的 JSONL。和记忆内核同一个脾气——写下的行不改，改主意是再写一行。
//
// 三条规矩：
//   1. 追加在一把目录锁里做，写完 fsync：断电最多丢正在写的那一行，不会把旧行写坏。
//   2. 读不懂的行不当成「没有」：默认抛 HEART_CORRUPT（宁可停下，不替她编一段空白）。
//   3. 这里不认识任何业务含义。谁写的、能不能写，由上面各模块自己守。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { withFileLock } from '../../core/lib/file-lock.js'

export const LOCK = '.heart.lock'

export const sha = (text) => crypto.createHash('sha256').update(String(text), 'utf8').digest('hex')

/** 键排序后的 JSON：同一份内容永远得到同一个字符串（哈希链靠它）。 */
export function canon(value) {
  if (Array.isArray(value)) return '[' + value.map(canon).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => JSON.stringify(k) + ':' + canon(value[k])).join(',') + '}'
  return JSON.stringify(value === undefined ? null : value)
}

export const newId = (prefix) => prefix + '_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex')

export const iso = (now) => new Date(typeof now === 'function' ? now() : now ?? Date.now()).toISOString()

function corrupt(file, bad) {
  const error = new Error(path.basename(file) + ' 有 ' + bad + ' 行读不懂：这里少了她的一部分，不能当成空的继续（先备份再看）。')
  error.code = 'HEART_CORRUPT'
  error.bad = bad
  return error
}

/** 读一个日志文件 → { rows, bad }。文件不存在 = 还什么都没有（如实的空）；别的读错误照抛。 */
export function read(dir, file) {
  let raw
  try { raw = fs.readFileSync(path.join(dir, file), 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return { rows: [], bad: 0 }
    throw Object.assign(new Error(file + ' 读不出来：' + error.message), { code: 'HEART_UNREADABLE', cause: error })
  }
  const rows = []
  let bad = 0
  for (const line of raw.split('\n')) {
    const text = line.replace(/\r$/, '')
    if (!text.trim()) continue
    try {
      const row = JSON.parse(text)
      if (row && typeof row === 'object' && !Array.isArray(row)) rows.push(row); else bad += 1
    } catch { bad += 1 }
  }
  return { rows, bad }
}

/** 严格读：有坏行就抛。 */
export function rows(dir, file) {
  const out = read(dir, file)
  if (out.bad) throw corrupt(file, out.bad)
  return out.rows
}

function appendLine(dir, file, row) {
  const target = path.join(dir, file)
  let prefix = ''
  try {
    const st = fs.statSync(target)
    if (st.size) {
      const fd = fs.openSync(target, 'r')
      const buf = Buffer.alloc(1)
      fs.readSync(fd, buf, 0, 1, st.size - 1)
      fs.closeSync(fd)
      if (buf[0] !== 10) prefix = '\n'
    }
  } catch { }
  const fd = fs.openSync(target, 'a')
  try {
    fs.writeSync(fd, prefix + JSON.stringify(row) + '\n', null, 'utf8')
    fs.fsyncSync(fd)
  } finally { fs.closeSync(fd) }
  return row
}

/** 追加一行。 */
export function append(dir, file, row) {
  fs.mkdirSync(dir, { recursive: true })
  return withFileLock(path.join(dir, LOCK), () => appendLine(dir, file, row))
}

/**
 * 「看一眼现在，再接上一行」要在同一把锁里做完（哈希链、序号都靠它）：
 * build(已有的行) → 要追加的行；返回 null 表示这次不写。
 */
export function appendWith(dir, file, build) {
  fs.mkdirSync(dir, { recursive: true })
  return withFileLock(path.join(dir, LOCK), () => {
    const row = build(rows(dir, file))
    return row ? appendLine(dir, file, row) : null
  })
}

/** 截至某一刻（asOf 是 ISO 字符串 / Date / 毫秒；不给 = 现在）之前写下的行。 */
export function until(list, asOf) {
  if (asOf === null || asOf === undefined || asOf === '') return list
  const t = new Date(asOf).getTime()
  if (!Number.isFinite(t)) throw new Error('asOf is not a valid time（asOf 不是合法的时间）')
  return list.filter((r) => new Date(r.at).getTime() <= t)
}

export const text = (v, name, max) => {
  const s = typeof v === 'string' ? v.trim() : ''
  if (!s) throw new Error(name + ' cannot be empty（' + name + ' 不能是空的）')
  if (s.length > max) throw new Error(name + ' is too long (' + s.length + '/' + max + ')（' + name + ' 太长）')
  return s
}
export const optional = (v, name, max) => {
  if (v === undefined || v === null || v === '') return undefined
  return text(v, name, max)
}
