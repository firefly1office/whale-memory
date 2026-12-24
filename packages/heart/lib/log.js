// 心的底层：只追加的 JSONL。和记忆内核同一个脾气——写下的行不改，改主意是再写一行。
//
// 四条规矩：
//   1. 追加在一把目录锁里做，写完 fsync。
//   2. 读不懂的行不当成「没有」：中间有坏行就抛 HEART_CORRUPT（宁可停下，不替她编一段空白）。
//      只有一种情况例外——文件末尾没写完的半行（断电、磁盘满留下的）：它从来不是一行，读的时候略过，
//      下一次追加之前把它挪到 <文件>.torn 里留证，不让整颗心为半行停摆。
//   3. 每一行都有 id。一拍里写下的每一行，都会被记进这一拍的账（见 inBeat）——
//      于是「这一行是不是在她的拍里写的」以后查得出来，不靠行里自己怎么说。
//   4. 这里不认识任何业务含义。谁写的算数，由 provenance.js 判。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { AsyncLocalStorage } from 'node:async_hooks'
import { withFileLock } from '../../core/lib/file-lock.js'

export const LOCK = '.heart.lock'

export const sha = (text) => crypto.createHash('sha256').update(String(text), 'utf8').digest('hex')

/** 键排序后的 JSON：同一份内容永远得到同一个字符串（哈希靠它）。 */
export function canon(value) {
  if (Array.isArray(value)) return '[' + value.map(canon).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().filter((k) => value[k] !== undefined).map((k) => JSON.stringify(k) + ':' + canon(value[k])).join(',') + '}'
  return JSON.stringify(value === undefined ? null : value)
}
/** 一行的指纹（内容变了，指纹就变）。从文件里读出来的行是冻结的，指纹只算一次。 */
const shaMemo = new WeakMap()
export function rowSha(row) {
  const known = row && typeof row === 'object' ? shaMemo.get(row) : undefined
  if (known !== undefined) return known
  const fingerprint = sha(canon(row)).slice(0, 16)
  if (row && typeof row === 'object' && Object.isFrozen(row)) shaMemo.set(row, fingerprint)
  return fingerprint
}

// 行缓存：同一行字永远解析成同一个（冻结的）对象。它只取决于这一行的内容，所以对读的人是透明的——
// 文件被改了一个字，那一行就是另一行字。有了它，一拍里把一本账读十遍，只有新写的那几行要解析、要算指纹；
// 而且「前面那些行还是不是原来那些行」可以直接比对象（provenance.js 的清单靠这个增量更新）。
// 行是冻结的：谁想就地改一行读出来的记录，会当场抛错，而不是悄悄弄脏别人读到的东西。
const LINE_CACHE_MAX = 200_000
let lineCache = new Map()
function freeze(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) { Object.freeze(value); for (const k of Object.keys(value)) freeze(value[k]) }
  return value
}
function parseLine(text) {
  const hit = lineCache.get(text)
  if (hit !== undefined) return hit
  let row = null
  try { row = JSON.parse(text) } catch { row = null }
  row = row && typeof row === 'object' && !Array.isArray(row) ? freeze(row) : null
  if (lineCache.size >= LINE_CACHE_MAX) lineCache = new Map()
  // 作键的这一行字要另抄一份：split 出来的行是整份文件内容的一个切片，拿它作键会把那一整份文件都留在内存里
  lineCache.set(Buffer.from(text, 'utf8').toString('utf8'), row)
  return row
}

export const newId = (prefix) => prefix + '_' + Date.now().toString(36) + crypto.randomBytes(4).toString('hex')
export const iso = (now) => new Date(typeof now === 'function' ? now() : now ?? Date.now()).toISOString()

// ── 一拍的账 ──────────────────────────────────────────────────────────
// beat() 把自己的整段执行放进 inBeat(scope, fn)。这段执行里（并且只在这段执行里）调到的 append，
// 都会把「文件、行 id、指纹」记到 scope.wrote，并通过 scope.onWrite 落一笔流水（拍没收尾就崩了，靠它认回）。
// 等模型回答的那一段用 outsideBeat 包住：想者（宿主的代码）在那段时间里写的东西不算这一拍的。
const beatScope = new AsyncLocalStorage()
export const inBeat = (scope, fn) => beatScope.run(scope, fn)
export const outsideBeat = (fn) => beatScope.exit(fn)
export const currentBeat = () => beatScope.getStore() || null
const sameDir = (a, b) => path.resolve(String(a)) === path.resolve(String(b))

function corrupt(file, bad) {
  const error = new Error(path.basename(file) + ' 中间有 ' + bad + ' 行读不懂：这里少了她的一部分，不能当成空的继续（先备份再看）。')
  error.code = 'HEART_CORRUPT'
  error.bad = bad
  return error
}

function parse(raw) {
  const out = []
  let bad = 0
  let torn = false
  const lines = raw.split('\n')
  const endsClean = raw.endsWith('\n') || raw === ''
  lines.forEach((line, i) => {
    const text = line.replace(/\r$/, '')
    if (!text.trim()) return
    const row = parseLine(text)
    if (row) { out.push(row); return }
    // 末尾没换行的半行：不算坏行
    if (i === lines.length - 1 && !endsClean) { torn = true; return }
    bad += 1
  })
  return { rows: out, bad, torn }
}

/** 读一个日志文件 → { rows, bad, torn }。文件不存在 = 还什么都没有（如实的空）；别的读错误照抛。 */
export function read(dir, file) {
  let raw
  try { raw = fs.readFileSync(path.join(dir, file), 'utf8') } catch (error) {
    if (error.code === 'ENOENT') return { rows: [], bad: 0, torn: false }
    throw Object.assign(new Error(file + ' 读不出来：' + error.message), { code: 'HEART_UNREADABLE', cause: error })
  }
  return parse(raw)
}

/** 严格读：中间有坏行就抛。 */
export function rows(dir, file) {
  const out = read(dir, file)
  if (out.bad) throw corrupt(file, out.bad)
  return out.rows
}

/** 文件现在多长（字节）。不存在是 0。 */
export function size(dir, file) {
  try { return fs.statSync(path.join(dir, file)).size } catch (error) { if (error.code === 'ENOENT') return 0; throw error }
}

/** 从某个字节位置往后的行（用位置而不是时钟来问「上一拍之后多了什么」）。 */
export function rowsFrom(dir, file, offset) {
  let buf
  try { buf = fs.readFileSync(path.join(dir, file)) } catch (error) { if (error.code === 'ENOENT') return []; throw error }
  if (offset >= buf.length) return []
  const out = parse(buf.subarray(Math.max(0, offset)).toString('utf8'))
  if (out.bad) throw corrupt(file, out.bad)
  return out.rows
}

// 末尾有半行：挪到 .torn 里留证，再把文件截回最后一个换行
function healTail(target) {
  let buf
  try { buf = fs.readFileSync(target) } catch { return }
  if (!buf.length || buf[buf.length - 1] === 10) return
  const cut = buf.lastIndexOf(10) + 1
  const tail = buf.subarray(cut).toString('utf8')
  let whole = false
  try { const row = JSON.parse(tail); whole = Boolean(row && typeof row === 'object') } catch { whole = false }
  if (whole) { fs.appendFileSync(target, '\n'); return }   // 是完整的一行，只是少个换行
  fs.appendFileSync(target + '.torn', JSON.stringify({ at: new Date().toISOString(), bytes: buf.length - cut, text: tail }) + '\n')
  fs.truncateSync(target, cut)
}

function appendLine(dir, file, row) {
  const target = path.join(dir, file)
  healTail(target)
  const fd = fs.openSync(target, 'a')
  try {
    const buf = Buffer.from(JSON.stringify(row) + '\n', 'utf8')
    let done = 0
    while (done < buf.length) done += fs.writeSync(fd, buf, done, buf.length - done)
    fs.fsyncSync(fd)
  } finally { fs.closeSync(fd) }
  const scope = currentBeat()
  if (scope && sameDir(scope.dir, dir) && !scope.untracked.includes(file)) {
    if (typeof row.id !== 'string' || !row.id) throw new Error('a row written inside a beat needs an id（拍里写下的每一行都要有 id）: ' + file)
    noteWrote(dir, file, row.id, rowSha(row))
  }
  return row
}

/**
 * 把「这一拍写下了这一行」记进这一拍的清单（并落一笔流水）。不在拍里，或不是这颗心的拍，就什么都不记。
 * 心自己的账由 append 自动记；写在别处的东西（自传那一侧）由调用方报上来：file 用 'memory:<文件名>'，没有指纹。
 */
export function noteWrote(dir, file, id, fingerprint = '') {
  const scope = currentBeat()
  if (!scope || !sameDir(scope.dir, dir) || typeof id !== 'string' || !id) return false
  const entry = [id, fingerprint]
  ;(scope.wrote[file] ||= []).push(entry)
  if (scope.onWrite) scope.onWrite(file, entry)
  return true
}

/** 追加一行。 */
export function append(dir, file, row) {
  fs.mkdirSync(dir, { recursive: true })
  return withFileLock(path.join(dir, LOCK), () => appendLine(dir, file, row))
}

/**
 * 「看一眼现在，再接上一行」要在同一把锁里做完（哈希链、序号、撤回与回报的先后都靠它）：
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
/** 拍里写的行用这个打戳：是她的动作（'beat'）还是这一拍的记账（'system'）；拍外写的是 fallback。 */
export const stampOf = (fallback = 'direct') => { const s = currentBeat(); return s ? { moment: s.seq, via: s.acting ? 'beat' : 'system' } : { moment: null, via: fallback } }
