// 审计（阶段 4）：只追加的 audit.jsonl，一行一个 { at, actor, action, ids, note }（新写的行另带 prev / hash，见下面「哈希链」）。
//
// 目的只有一个：出了事能回答"谁在什么时候读过/召回/撤回过哪几条"。
// 因此它有两条硬规矩：
//   1. **不记正文**。正文、查询原文、经历的一句话摘要都不进来。召回只留查询的 sha256（note = "qsha256:<hex>"）。
//   2. **库内 API 删不掉它**。这里只导出追加与只读查询，没有删除/清空/改写；要动只能人拿编辑器来。
//
// 不自动挂在读路径上：loadAll / recall 是纯读（备份、体检、评测都靠它们），在库里偷偷写文件
// 会让"读"不再只读，也会让只读盘上的库直接报错。宿主在"要留痕"的那个边界调 noteRead / noteRecall；
// eraseExperience 自己写 erase 那一条。
//
// 哈希链（做法取自 incident-ledger，MIT，见 THIRD_PARTY_NOTICES.md）：每条新行带 prev（上一个上链行的封印）
// 和 hash（本行的封印），hash = SHA-256({ at, actor, action, ids, note, prev } 的 JSON)。拿编辑器改任何一行的内容、
// 删掉中间一行、调换顺序，链都会从那一行断开，verifyChain 报出断在第几行。
// 旧行没有封印，不改也不补（它们本来就没有这层保护）：照常读、照常算数，只是不上链。
// 末尾被删光，光看链本身看不出来——把 chainHead 抄在别的地方，下次拿它来验（verifyChain 的 expectHead）。
/* Hash chain adapted from incident-ledger.
MIT License

Copyright (c) 2026 Abhijeet Verma

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { withFileLock } from './file-lock.js'
import { readLines, READ_CHUNK } from './jsonl-stream.js'
import { currentView, recall as recallInner } from './self-experience.js'

const FILE = 'audit.jsonl'
// note 只给"这条是什么动作"用：限长，防止有人顺手把正文/查询原文塞进来
export const LIMIT_NOTE = 500

// 动作：至少这三类。别的名字也收（新增动作算兼容），但必须是非空字符串
export const ACTIONS = Object.freeze(['read', 'recall', 'erase'])

// 链的起点：全零的 64 位。固定的哨兵，第一条的 prev 就是它，所以「真的从头开始」和「链头被剪掉」分得开
export const GENESIS = '0'.repeat(64)
const HASH_RE = /^[0-9a-f]{64}$/

export const eventsFile = (memDir) => path.join(memDir, FILE)

export function isValid(r) {
  if (!(
    r &&
    typeof r.at === 'string' && Number.isFinite(Date.parse(r.at)) &&
    typeof r.actor === 'string' && r.actor.trim() &&
    typeof r.action === 'string' && r.action.trim() &&
    Array.isArray(r.ids) && r.ids.every((id) => typeof id === 'string') &&
    typeof r.note === 'string'
  )) return false
  // 封印是后加的：旧行没有，照常合格。带了封印的，prev 和 hash 必须都是 64 位小写十六进制；只带一半不合格。
  const sealed = r.hash !== undefined || r.prev !== undefined
  return !sealed || (typeof r.hash === 'string' && typeof r.prev === 'string' && HASH_RE.test(r.hash) && HASH_RE.test(r.prev))
}

// 查询哈希：只留指纹，不留原文（查询里经常带着她写的原话）
export const queryHash = (query) => crypto.createHash('sha256').update(String(query ?? ''), 'utf8').digest('hex')

// 封印：只认这六个字段，键按固定顺序、不带空白。磁盘上键怎么排、空白怎么加，都不影响重算。
export const seal = (row) => crypto.createHash('sha256').update(JSON.stringify({
  at: row.at, actor: row.actor, action: row.action, ids: row.ids, note: row.note, prev: row.prev
}), 'utf8').digest('hex')

// 追加一条：先校验再写；锁内只 append，不重读整个文件（审计会越来越长）
export function record(memDir, { at = new Date().toISOString(), actor, action, ids = [], note = '' } = {}) {
  const row = {
    at: String(at),
    actor: String(actor ?? '').trim(),
    action: String(action ?? '').trim(),
    ids: (Array.isArray(ids) ? ids : []).map(String),
    note: String(note ?? '')
  }
  // note 限长：这里不是写正文的地方。ids / actor 的"不含正文"由宿主保证——库只认形状，
  // 挡不住一个故意把原话当 id 传进来的宿主（文档里写明了）。
  if ([...row.note].length > LIMIT_NOTE) throw new Error('审计的 note 太长（' + [...row.note].length + '/' + LIMIT_NOTE + ' 字）：这里只写"是什么动作"，不写正文或查询原文。（audit note is too long）')
  if (!isValid(row)) throw new Error('审计行不合格（需要 at / actor / action / ids / note），拒绝写入。（audit row is not valid）')
  fs.mkdirSync(memDir, { recursive: true })
  return withFileLock(eventsFile(memDir) + '.lock', () => {
    const file = eventsFile(memDir)
    let prefix = ''
    let prev = GENESIS
    try {
      const fd = fs.openSync(file, 'r')
      try {
        const st = fs.fstatSync(fd)
        if (st.size) {
          const buf = Buffer.alloc(1)
          fs.readSync(fd, buf, 0, 1, st.size - 1)
          if (buf[0] !== 10) prefix = '\n'
        }
        prev = lastSeal(fd, st.size)
      } finally { fs.closeSync(fd) }
    } catch (error) {
      if (error.code !== 'ENOENT') throw unreadable(error)
    }
    row.prev = prev
    row.hash = seal(row)
    fs.appendFileSync(file, prefix + JSON.stringify(row) + '\n', 'utf8')
    return row
  })
}

// 读一次（宿主在"她要看这一条"的边界调它）：返回记录（找不到返回 null），并留一条 read 审计
export function readRecord(dir, id, { actor, note = '', backend = 'file', asOf = null } = {}) {
  const row = currentView(dir, String(id), { asOf, backend })
  record(dir, { actor, action: 'read', ids: [String(id)], note })
  return row
}

// 召回一次并留一条 recall 审计：只留查询哈希 + 命中 id，不留查询原文
export function recall(dir, query, { actor, note = '', ...opts } = {}) {
  const hits = recallInner(dir, query, opts)
  record(dir, { actor, action: 'recall', ids: hits.map((r) => r.id), note: note || 'qsha256:' + queryHash(query) })
  return hits
}

// 坏行数（给 doctor / 诊断用）：只数，不返回任何一行——审计可能很长，体检不该把整份读进内存
export function badLines(dir) {
  let fd
  try {
    fd = fs.openSync(eventsFile(dir), 'r')
  } catch (error) {
    if (error && error.code === 'ENOENT') return 0
    const wrapped = new Error('审计文件读不出来（' + FILE + '）：' + String(error && error.message ? error.message : error))
    wrapped.code = 'AUDIT_UNREADABLE'
    wrapped.cause = error
    throw wrapped
  }
  let bad = 0
  try {
    for (const line of readLines(fd)) {
      if (!line.text.trim()) continue
      let row
      try { row = JSON.parse(line.text) } catch { bad += 1; continue }
      if (!isValid(row)) bad += 1
    }
  } finally {
    fs.closeSync(fd)
  }
  return bad
}

// 走一遍哈希链：返回 { ok, lines, chained, unchained, unchainedAfterChain, brokenLine, reason, head }。
//   ok          链是完整的（没有审计文件也算：空链）
//   lines       不算空行的总行数；chained 是其中上了链的，unchained 是没有封印的旧行
//   unchainedAfterChain  unchained 里出现在第一条上链行之后的行数。可能是旧版本混写的，也可能是后插进来的伪造行，
//               链分不出来，所以不判失败，只把数报出来（doctor 写在「坏行」那一项里）
//   restarts    链开始以后，又有一行的 prev 是起点 GENESIS：另一条链从头接在了后面。importArchive 把另一个库的
//               备份导进已有审计的目录时就会这样（备份的审计在前，现有的在后）。每一段各自都核过，所以不判失败，
//               只把段数报出来；删掉一条链的中间行照样会断，因为接不上的 prev 不会恰好是起点。
//   brokenLine  断在第几行（按 lines 的数法，从 1 数）；没断是 null
//   head        最后一个上链行的封印（一条都没有是 GENESIS）。把它抄到别处，下次拿来验，就能看出末尾被删过。
// 给了 expectHead 而和现在的 head 对不上，算不完整：末尾被删了，或者抄下来的那份比现在的旧。
export function verifyChain(dir, { expectHead = '' } = {}) {
  const res = { ok: false, lines: 0, chained: 0, unchained: 0, unchainedAfterChain: 0, restarts: 0, brokenLine: null, reason: '', head: GENESIS }
  const broken = (reason) => { res.brokenLine = res.lines; res.reason = reason; return res }
  const finish = () => {
    if (expectHead && String(expectHead) !== res.head) return broken('链尾和留存的对不上：末尾被删过，或者留存的那份比现在的旧')
    res.ok = true
    return res
  }
  let fd
  try {
    fd = fs.openSync(eventsFile(dir), 'r')
  } catch (error) {
    if (error && error.code === 'ENOENT') return finish()
    throw unreadable(error)
  }
  try {
    let expected = GENESIS
    for (const line of readLines(fd)) {
      if (!line.text.trim()) continue
      res.lines += 1
      let row
      try { row = JSON.parse(line.text) } catch { return broken('这一行无法解析') }
      if (!isValid(row)) return broken('这一行不合格')
      if (row.hash === undefined) {
        res.unchained += 1
        if (res.chained) res.unchainedAfterChain += 1
        continue
      }
      if (row.prev !== expected) {
        if (row.prev !== GENESIS || !res.chained) return broken('和上一条的封印接不上：被插入、删除或调换过顺序')
        res.restarts += 1
      }
      if (seal(row) !== row.hash) return broken('内容和封印对不上：这一行被改过')
      expected = row.hash
      res.chained += 1
    }
    res.head = expected
  } finally {
    fs.closeSync(fd)
  }
  return finish()
}

// 现在的链尾：最后一个上链行的封印（没有审计文件、或一条都没上链，是 GENESIS）。只读文件尾，不走整条链。
export function chainHead(dir) {
  let fd
  try {
    fd = fs.openSync(eventsFile(dir), 'r')
  } catch (error) {
    if (error && error.code === 'ENOENT') return GENESIS
    throw unreadable(error)
  }
  try {
    return lastSeal(fd, fs.fstatSync(fd).size)
  } finally {
    fs.closeSync(fd)
  }
}

function unreadable(error) {
  const wrapped = new Error('审计文件读不出来（' + FILE + '）：' + String(error && error.message ? error.message : error))
  wrapped.code = 'AUDIT_UNREADABLE'
  wrapped.cause = error
  return wrapped
}

// 最后一个上链行的封印；一个都没有（新文件，或全是旧行）就是 GENESIS。
// 从文件尾往前按块找，不把整个文件读进来。中间的旧行跳过：新旧两个版本轮流写的时候，
// 链要跨过旧行接上，不能因为旧版本写过一行就断。
function lastSeal(fd, size) {
  let pending = Buffer.alloc(0)
  let pos = Number(size) || 0
  while (pos > 0) {
    const len = Math.min(READ_CHUNK, pos)
    const buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, pos - len)
    pos -= len
    const data = pending.length ? Buffer.concat([buf, pending]) : buf
    const nl = data.indexOf(10)
    if (nl < 0) { pending = data; continue }   // 这一块里没有换行（一行很长），接着往前读
    pending = data.subarray(0, nl)             // 还不完整的行头，和更前面的内容拼；按字节留着，切在汉字中间也不会坏
    const found = sealIn(data.toString('utf8', nl + 1, data.length))
    if (found) return found
  }
  return sealIn(pending.toString('utf8')) || GENESIS
}

// 一段以换行分隔的文本里，最后一个上链行的封印；没有就返回空串
function sealIn(text) {
  const lines = text.split('\n')
  for (let i = lines.length - 1; i >= 0; i--) {
    const line = lines[i].trim()
    if (!line) continue
    try {
      const row = JSON.parse(line)
      if (isValid(row) && row.hash !== undefined) return row.hash
    } catch { }
  }
  return ''
}

// 只读查询：按动作 / 按人 / 按时间（ISO 或 Date，左闭右开），按追加顺序返回
export function read(dir, { since = null, until = null, action = '', actor = '' } = {}) {
  const from = since === null || since === undefined || since === '' ? null : ms(since, 'since')
  const to = until === null || until === undefined || until === '' ? null : ms(until, 'until')
  const wantAction = String(action || '')
  const wantActor = String(actor || '')
  const rows = []
  let bad = 0
  let fd
  try {
    fd = fs.openSync(eventsFile(dir), 'r')
  } catch (error) {
    if (error && error.code === 'ENOENT') return []
    const wrapped = new Error('审计文件读不出来（' + FILE + '）：' + String(error && error.message ? error.message : error))
    wrapped.code = 'AUDIT_UNREADABLE'
    wrapped.cause = error
    throw wrapped
  }
  try {
    for (const line of readLines(fd)) {
      if (!line.text.trim()) continue
      let row
      try { row = JSON.parse(line.text) } catch { bad += 1; continue }
      if (!isValid(row)) { bad += 1; continue }
      const t = Date.parse(row.at)
      if (from !== null && t < from) continue
      if (to !== null && t >= to) continue
      if (wantAction && row.action !== wantAction) continue
      if (wantActor && row.actor !== wantActor) continue
      rows.push(row)
    }
  } finally {
    fs.closeSync(fd)
  }
  // 坏行不静默：审计读不完整时宁可报错，也不给一份"看起来没问题"的审计
  if (bad > 0) {
    const error = new Error('审计文件有 ' + bad + ' 行无法解析或不合格：这份审计不完整，不能当真。（' + bad + ' unreadable audit line(s)）')
    error.code = 'AUDIT_CORRUPT'
    error.bad = bad
    throw error
  }
  return rows
}

function ms(v, name) {
  const t = v instanceof Date ? v.getTime() : Date.parse(String(v))
  if (!Number.isFinite(t)) throw new Error(name + ' 不是合法时间（用 ISO 时间或 Date）。（invalid audit time filter）')
  return t
}

// 宿主边界用的顺手别名（名字直白一点，别让调用方去记 action 字符串）
export const noteRead = (dir, { actor, ids, note = '' } = {}) => record(dir, { actor, action: 'read', ids, note })
export const noteRecall = (dir, { actor, ids, query = '', note = '' } = {}) => record(dir, { actor, action: 'recall', ids, note: note || 'qsha256:' + queryHash(query) })

export const internals = { FILE, HASH_RE }
