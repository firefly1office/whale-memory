// 想象的抽屉（0.40 起）：自己写下的「以后」——盼的、怕的、随便想想的。
//
// imagined-events.jsonl 只追加：
//   写下：{ id, at, day, imagined: true, act: 'leave', imagining: { text } }
//   放下：{ id, at, day, imagined: true, act: 'letgo' }
// 原文从不删除；放下只是默认不再显示，查看全部时还在。第一版没有单条撤回（整库 purge 照常有效）。
//
// 这个抽屉永不自动打开：召回、证据、醒来块、注入、回顾、书、数据导出都不读这个文件
// （tests/imagined.test.mjs 用「监视实际打开」和金丝雀钉着）。只有 listImagined 给她看，
// 而且只在认得出的一对一会话里——只判断是不是一对一，不判断是谁的一对一，那是宿主的事。
//
// 每一行都带 imagined: true，正文嵌在 imagining 里：一行被原样拷走、混进经历文件，单看这一行
// 也认得出来（经历那一侧把它当坏行，见 imagined-mark.js 与 self-experience.js）。
// 「想象」不能拿来证明事情发生过；list 的结果顶层和每一条都带 imagined: true。
//
// 写入拿整库写锁 .write.lock（和写经历同一把），不新增锁名：旧库里哪怕有同名的目录，
// 也照旧是「认不出」、照常进备份。锁里同一次读取拿到「行 + 坏行数」再决定追加。
// 这把锁不可重入：已经拿着整库写锁的代码里别再调这里的函数，会一直等到锁超时。
//
// 为了不让原文从「原始接口」漏出去，这里不导出任何返回原始行的函数。
//
// 大文件（0.41 起）：抽屉按块逐行读，不再把整份文件读成一个字符串（几百 MB 时会超出字符串上限、整个读不出来）。
// 重放时每一条只记状态和它那一行在文件里的位置，不留正文；list 只回头读这一页要给的那几行。
// list 有条数上限，默认给最近 LIMITS.listDefault 条，翻页用 before。坏行口径不变：有坏行就整次不读不写。
//
// 索引（0.41 起）：一次读了超过 LIMITS.indexBytes 的新内容，就把重放的结果存进旁边的 imagined-index.json：
// 每条的 id、写下那天、开着还是放下了、放下那天、那一行的位置和字节数、正文有几个字。没有正文。
// 下次在整库写锁里先读索引，只往后读它之后新加的行，不再从头读整份抽屉（写下时判断重复，还要回头读字数相同、还开着的那几条）。
// 小抽屉从头读也快，不会有这个文件。
// 索引只是省事用的：认不得（坏了、版本不对、文件换过、变短了、记着的最后一行对不上）就当没有、从头读一遍再重建；
// 写不进去也不影响这次读写；有坏行时不存。它归「运行中的临时文件」，删了下次自动重建；备份照样带上（恢复出来的抽屉是新文件，
// 带回去的索引对不上、自动作废）。同名的文件不是库自己写的（用户自己放的、不是普通文件）：只读开头认一下头，不往下读、不覆盖，
// 这个库就不用索引；第一次建索引用硬链接挂上去，那一刻正式名已经有东西就不建。
// 体检和恢复演练数坏行时不看索引，照旧从头读整份文件。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { withWriteLock, writeFileAtomic } from './file-lock.js'
import { stamp } from './event-log.js'
import { isPrivateKey } from './waking.js'

const FILE = 'imagined-events.jsonl'
const INDEX = 'imagined-index.json'
const INDEX_VERSION = 1
const INDEX_ABOUT = 'Index of ' + FILE + ': positions and states only, no text. Safe to delete; it is rebuilt.'
const ACTS = new Set(['leave', 'letgo'])
const ID = /^imag_[a-z0-9]+$/

// text：一条最多几个字。listDefault / listMax：list 默认给几条、最多给几条（all 也一样）。
// lineBytes：一行最多读多少字节，超过的整行算坏行、不攒进内存（合格的一行远小于它：正文最多 1000 字，转义后也就十几 KB）。
// warnBytes：体检提醒的线，抽屉文件超过它就提一句（只给大小，不给内容）。
// indexBytes：一次读了超过这么多字节的新内容，就把结果存进索引。
export const LIMITS = Object.freeze({ text: 1000, listDefault: 50, listMax: 200, lineBytes: 1024 * 1024, warnBytes: 64 * 1024 * 1024, indexBytes: 1024 * 1024 })

/** list 结果里的固定说明：说清这是想象、不能当证据、不会自己出现。 */
export const NOTE = 'These are imaginings written down. They cannot show that anything happened, and the drawer never opens by itself.（这是写下的想象，不能用来证明事情发生过；抽屉不会自动展示。）'

export const eventsFile = (dir) => path.join(dir, FILE)
export const indexFile = (dir) => path.join(dir, INDEX)
export const internals = { FILE, INDEX }

const coded = (message, code, extra = {}) => Object.assign(new Error(message), { code }, extra)
const fail = (error, extra = {}) => ({ ok: false, error, ...extra })

function gate(chatKey) {
  if (isPrivateKey(chatKey)) return null
  return fail('This drawer only opens in a one-to-one private chat; group chats and unrecognized sessions are refused.（这个抽屉只在一对一的私聊里打开；群聊和认不出的会话一律不给。）')
}

// 一行合不合格：严格的 imagined: true、认得的 act、imag_ 开头的 id、能解析的时间；写下的那一行要有正文且不超长
function validRow(r) {
  if (!r || typeof r !== 'object' || Array.isArray(r)) return false
  if (r.imagined !== true || !ACTS.has(r.act) || typeof r.id !== 'string' || !ID.test(r.id)) return false
  if (typeof r.at !== 'string' || !Number.isFinite(Date.parse(r.at)) || typeof r.day !== 'string' || !r.day) return false
  if (r.act === 'leave') {
    const t = r.imagining && typeof r.imagining === 'object' && !Array.isArray(r.imagining) ? r.imagining.text : undefined
    return typeof t === 'string' && Boolean(t.trim()) && [...t].length <= LIMITS.text
  }
  return true
}

const unreadable = (error) => coded('The imagined drawer cannot be read: ' + FILE + '（想象抽屉读不出来：' + FILE + '）', 'EVENTS_UNREADABLE', { cause: error })
const changed = () => coded('The imagined drawer changed while it was being read: ' + FILE + '（想象抽屉在读的时候变了：' + FILE + '）', 'EVENTS_UNREADABLE')

// 看一眼抽屉文件：只有「没有这个文件」能当空（返回 null）。是链接、是目录、读不出来都抛——绝不当成「抽屉里没东西」。
// 返回大小和「是哪个文件」（dev、ino 存成字符串，不丢精度）：索引靠后两个认出文件有没有被整个换掉。
function lstatDrawer(file) {
  let st
  try {
    st = fs.lstatSync(file, { bigint: true })
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw unreadable(error)
  }
  if (st.isSymbolicLink()) {
    throw coded(FILE + ' is a link, not a regular file; a whole-library backup would not carry what it points to. Refused.（' + FILE + ' 是个链接，不是普通文件：整库备份带不走它指向的内容，拒绝读写。）', 'DRAWER_NOT_REGULAR_FILE')
  }
  if (!st.isFile()) {
    throw coded(FILE + ' is not a regular file.（' + FILE + ' 不是普通文件。）', 'EVENTS_UNREADABLE')
  }
  return { size: Number(st.size), dev: String(st.dev), ino: String(st.ino) }
}

const CHUNK = 1024 * 1024

// 从 start 起按块逐行读：onLine(text, offset, bytes, ended)，offset / bytes 是这一行在文件里的起点和字节数（不含换行），
// ended 是这一行后面有没有换行（文件最后一行可能没有）。超过 LIMITS.lineBytes 的行不攒进内存，text 给 null（算坏行）。
// 按字节 0x0A 切行：UTF-8 的多字节字符里不会出现这个字节，所以块的边界切不坏字。返回读到的文件末尾位置。
function eachLine(fd, onLine, start = 0) {
  const buf = Buffer.allocUnsafe(CHUNK)
  let parts = []
  let held = 0
  let over = false
  let lineStart = start
  let pos = start
  const emit = (end, ended) => {
    const text = over ? null : parts.length === 1 ? parts[0].toString('utf8') : Buffer.concat(parts, held).toString('utf8')
    const from = lineStart
    parts = []
    held = 0
    over = false
    lineStart = end + 1
    onLine(text, from, end - from, ended)
  }
  for (;;) {
    let n
    try { n = fs.readSync(fd, buf, 0, CHUNK, pos) } catch (error) { throw unreadable(error) }
    if (n === 0) break
    const view = buf.subarray(0, n)
    let from = 0
    for (;;) {
      const nl = view.indexOf(10, from)
      const to = nl === -1 ? n : nl
      if (!over && to > from) {
        // 多让一个字节给 CRLF 的回车：上限按不含行尾的字节数算，同一行换成 CRLF 也不会因此变成坏行
        if (held + (to - from) > LIMITS.lineBytes + 1) {
          over = true
          parts = []
          held = 0
        } else {
          // buf 下一块会被覆盖，这里要拷一份
          parts.push(Buffer.from(view.subarray(from, to)))
          held += to - from
        }
      }
      if (nl === -1) break
      emit(pos + nl, true)
      from = nl + 1
    }
    pos += n
  }
  if (held > 0 || over) emit(pos, false)
  return pos
}

const blank = () => ({ items: new Map(), valid: 0, bad: 0 })

// 重放一行：每一条现在是什么样子。同一个 id 第二次写下、没有对应写下的放下，都算「顺序坏」；
// 同一条放下两次不算坏（重放时忽略）。每条只记状态、写下那一行的位置（offset、bytes）和正文几个字（len，判断重复时先按它筛），
// 不留正文。返回这一行解析出来的合格行（索引记「最后一行」用），不合格返回 null。
function apply(s, line, offset, bytes) {
  if (line === null) { s.bad += 1; return null }
  if (!line.trim()) return null
  let r
  try { r = JSON.parse(line) } catch { s.bad += 1; return null }
  if (!validRow(r)) { s.bad += 1; return null }
  s.valid += 1
  if (r.act === 'leave') {
    if (s.items.has(r.id)) { s.bad += 1; return null }
    s.items.set(r.id, { id: r.id, writtenDay: r.day, status: 'open', letGoDay: '', offset, bytes, len: [...r.imagining.text].length })
    return r
  }
  const item = s.items.get(r.id)
  if (!item) { s.bad += 1; return null }
  if (item.status !== 'letgo') {
    item.status = 'letgo'
    item.letGoDay = r.day
  }
  return r
}

// 从 fd 的 at 处读 bytes 个字节。readSync 可能一次读不满：接着读，直到读满或到了文件尾。读不满返回 null
function readAt(fd, at, bytes) {
  const buf = Buffer.alloc(bytes)
  let got = 0
  while (got < bytes) {
    let n
    try { n = fs.readSync(fd, buf, got, bytes - got, at + got) } catch (error) { throw unreadable(error) }
    if (n === 0) break
    got += n
  }
  return got === bytes ? buf : null
}

const isCount = (n) => Number.isSafeInteger(n) && n >= 0
const isText = (v) => typeof v === 'string'
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
// 一行最多多少字节（含 CRLF 的回车）：和 eachLine 的上限一致，索引里记的行长超过它就是索引坏了
const MAX_LINE = LIMITS.lineBytes + 1
// 索引文件太大就不读（正常的索引远小于它）
const MAX_INDEX_BYTES = 512 * 1024 * 1024
// 认头时最多读开头这么多字节：头那一行远短于它
const HEAD_BYTES = 4096
// 打开索引时不跟链接、不等管道（有这两个标志的系统上）；打开以后再用 fstat 核一遍是不是普通文件
const OPEN_INDEX = fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW || 0) | (fs.constants.O_NONBLOCK || 0)

// 索引文件是两行：第一行是头 { about, v, sum }，第二行是正文 JSON，sum 是第二行（原始字节）的 sha256。
// 先只读开头一小段认头：about 对不上的（用户自己放的同名文件）不往下读、也不覆盖；不是普通文件的不读。
// 认得是自己写的、但 sum 或版本对不上：坏了，不用，可以重写。
// 返回 { kind: 'absent' | 'ours' | 'foreign', body }；head 为 true 时只认头，不读正文（覆盖之前再核一遍用）
function readIndex(dir, { head: headOnly = false } = {}) {
  const p = indexFile(dir)
  try {
    const st = fs.lstatSync(p)
    // 先看是不是普通文件再打开：同名的管道、设备会让读一直等着（那时还拿着整库写锁），链接不跟
    if (!st.isFile()) return { kind: 'foreign' }
  } catch (error) {
    return { kind: error && error.code === 'ENOENT' ? 'absent' : 'foreign' }
  }
  let fd
  try { fd = fs.openSync(p, OPEN_INDEX) } catch { return { kind: 'foreign' } }
  let ours = false
  try {
    const st = fs.fstatSync(fd)
    if (!st.isFile() || st.size > MAX_INDEX_BYTES) return { kind: 'foreign' }
    const first = readAt(fd, 0, Math.min(HEAD_BYTES, st.size)) || Buffer.alloc(0)
    const cut = first.indexOf(10)
    let head = null
    try { head = cut === -1 ? null : JSON.parse(first.subarray(0, cut).toString('utf8')) } catch { head = null }
    if (!head || typeof head !== 'object' || head.about !== INDEX_ABOUT) return { kind: 'foreign' }
    ours = true
    if (headOnly) return { kind: 'ours', body: null }
    if (head.v !== INDEX_VERSION) return { kind: 'ours', body: null }
    const rest = readAt(fd, cut + 1, st.size - cut - 1)
    if (!rest || head.sum !== sha(rest)) return { kind: 'ours', body: null }
    let body = null
    try { body = JSON.parse(rest.toString('utf8')) } catch { body = null }
    return { kind: 'ours', body: body && typeof body === 'object' && !Array.isArray(body) ? body : null }
  } catch {
    // 认出是自己的以后读不下去（读错）：当坏了，可以重写；还没认出来就读不下去：当不是自己的
    return ours ? { kind: 'ours', body: null } : { kind: 'foreign' }
  } finally {
    fs.closeSync(fd)
  }
}

// 核对索引还对得上这份抽屉：对得上返回 { s: 重放到 size 为止的结果, size }，对不上返回 null（从头读）。
// 核对：同一个文件（dev、ino；文件号是 0 的盘不用索引）、文件没变短、记着的最后一行逐字节原样还在原处
// （前面紧挨着换行或者就在文件开头、后面紧跟换行、原始字节的 sha256 相同）。
// 挡得住换成另一个文件（文件号变了）、截短、改了最后一行、挪了最后一行位置的编辑；
// 挡不住的只有「在原处改写了前面的内容（包括截短后又写回去），最后一行的位置和字节又都没变」：手改过抽屉就删掉索引。
function fromIndex(body, fd, st) {
  if (!body || body.dev !== st.dev || body.ino !== st.ino) return null
  const { size, valid, tail, items } = body
  if (!isCount(size) || size === 0 || size > st.size || !isCount(valid) || valid === 0 || !Array.isArray(items)) return null
  if (!tail || typeof tail !== 'object' || !isCount(tail.offset) || !isCount(tail.bytes) || tail.bytes > MAX_LINE || tail.offset + tail.bytes + 1 !== size || typeof tail.sum !== 'string') return null
  const from = tail.offset === 0 ? 0 : tail.offset - 1
  const buf = readAt(fd, from, size - from)
  if (!buf || buf[buf.length - 1] !== 10 || (tail.offset > 0 && buf[0] !== 10)) return null
  if (sha(buf.subarray(tail.offset - from, buf.length - 1)) !== tail.sum) return null
  const s = blank()
  s.valid = valid
  let last = -1
  for (const e of items) {
    if (!Array.isArray(e) || e.length !== 7) return null
    const [id, writtenDay, gone, letGoDay, offset, bytes, len] = e
    if (!isText(id) || !ID.test(id) || s.items.has(id) || !isText(writtenDay) || !writtenDay || (gone !== 0 && gone !== 1) || !isText(letGoDay)) return null
    if (!isCount(offset) || offset <= last || !isCount(bytes) || bytes > MAX_LINE || offset + bytes >= size || !isCount(len) || len < 1 || len > LIMITS.text) return null
    last = offset
    s.items.set(id, { id, writtenDay, status: gone ? 'letgo' : 'open', letGoDay: gone ? letGoDay : '', offset, bytes, len })
  }
  return { s, size }
}

// 第一次建索引：先写好临时文件，再用硬链接挂到正式名上。正式名那里已经有东西（别的程序刚放了个同名文件）就 EEXIST，
// 不覆盖；建不了硬链接的盘（有的 U 盘格式不支持）也就不建索引。临时文件最后总是删掉。
function publishNew(target, data) {
  const tmp = target + '.tmp-' + process.pid + '-' + crypto.randomUUID()
  let fd
  try {
    fd = fs.openSync(tmp, 'wx')
    const buf = Buffer.from(data, 'utf8')
    let offset = 0
    while (offset < buf.length) offset += fs.writeSync(fd, buf, offset, buf.length - offset)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    fs.linkSync(tmp, target)
  } finally {
    if (fd !== undefined) { try { fs.closeSync(fd) } catch { } }
    try { fs.rmSync(tmp, { force: true }) } catch { }
  }
}

// 存索引：调用前必须已经持有整库写锁。只在抽屉干净（没有坏行）时存；tail 是读到的最后一行（合格行、后面有换行）。
// kind 是这次扫描开始时看到的：absent 就只建新的（见 publishNew）；ours 就先再认一遍头，还是自己的才整个换掉。
// 写不进去不要紧（磁盘满、没权限……）：索引只是省事用的，这次的读写照常。
function saveIndex(dir, kind, st, s, size, tail) {
  try {
    const items = []
    for (const x of s.items.values()) items.push([x.id, x.writtenDay, x.status === 'letgo' ? 1 : 0, x.letGoDay, x.offset, x.bytes, x.len])
    const rest = JSON.stringify({ dev: st.dev, ino: st.ino, size, valid: s.valid, tail, items })
    const data = JSON.stringify({ about: INDEX_ABOUT, v: INDEX_VERSION, sum: sha(rest) }) + '\n' + rest
    if (kind === 'absent') return publishNew(indexFile(dir), data)
    if (readIndex(dir, { head: true }).kind === 'ours') writeFileAtomic(indexFile(dir), data)
  } catch { }
}

// 读抽屉、重放到最新：先试索引，再往后读新加的行。useIndex 为 false 时从头读，也不碰索引（体检、恢复演练用）。
function scan(dir, { useIndex = true } = {}) {
  const file = eventsFile(dir)
  const st = lstatDrawer(file)
  if (!st) return { exists: false, size: 0, ...blank() }
  // 文件号是 0 的盘（有的文件系统不给）认不出文件换没换过，不用索引
  const indexing = useIndex && st.ino !== '0'
  const index = indexing ? readIndex(dir) : { kind: 'foreign' }
  let fd
  try { fd = fs.openSync(file, 'r') } catch (error) { throw unreadable(error) }
  try {
    const known = index.kind === 'ours' ? fromIndex(index.body, fd, st) : null
    const from = known ? known.size : 0
    const s = known ? known.s : blank()
    // tail：读到的最后一行，是合格行而且后面有换行才记；最后是空行、坏行或者没换行时不存索引（下次接着读会对不齐）
    let tail = null
    const end = eachLine(fd, (line, offset, bytes, ended) => {
      const r = apply(s, line, offset, bytes)
      tail = r && ended ? { offset, bytes } : null
    }, from)
    // 有坏行时一个字节都不写（这次整次不读不写），索引也不存
    if (index.kind !== 'foreign' && tail && s.bad === 0 && end - from > LIMITS.indexBytes) {
      // 最后一行按原始字节算摘要（不按解出来的字：两种坏的 UTF-8 解出来可能是同一个替换字符）
      const raw = readAt(fd, tail.offset, tail.bytes)
      if (raw) saveIndex(dir, index.kind, st, s, end, { offset: tail.offset, bytes: tail.bytes, sum: sha(raw) })
    }
    return { exists: true, size: end, ...s }
  } finally {
    fs.closeSync(fd)
  }
}

// 按记下的位置读回一条的正文，核对还是同一条。同一把锁里文件不该变；变了就报读不出来，不猜。
function readText(fd, item) {
  const buf = readAt(fd, item.offset, item.bytes)
  let r = null
  try { r = buf ? JSON.parse(buf.toString('utf8')) : null } catch { r = null }
  if (!validRow(r) || r.act !== 'leave' || r.id !== item.id) throw changed()
  return r.imagining.text
}

function withDrawer(dir, fn) {
  let fd
  try { fd = fs.openSync(eventsFile(dir), 'r') } catch (error) { throw unreadable(error) }
  try { return fn(fd) } finally { fs.closeSync(fd) }
}

// 回头取这一页的正文
function texts(dir, page) {
  const out = new Map()
  if (!page.length) return out
  return withDrawer(dir, (fd) => {
    for (const item of page) out.set(item.id, readText(fd, item))
    return out
  })
}

// 还开着、正文正好是 t 的最早那一条（写下时判断重复用；同一句放下了又写下，只认还开着的）。
// 先按字数筛，再按写下的先后一条条回头读原文比，碰到就停，不把候选的正文都攒在内存里
function openMatch(dir, s, t) {
  const n = [...t].length
  let first = null
  for (const x of s.items.values()) if (x.status === 'open' && x.len === n) { first = x; break }
  if (!first) return null
  return withDrawer(dir, (fd) => {
    for (const x of s.items.values()) {
      if (x.status !== 'open' || x.len !== n) continue
      if (readText(fd, x) === t) return x.id
    }
    return null
  })
}

// 认不清的抽屉不读不写：有坏行，或者文件里有字节却一条合格的抽屉行都没有（归属不明，可能是别人放的同名文件）。
// 只给个数，不给内容。
function blocked(s) {
  if (s.bad > 0) {
    return fail('The imagined drawer has ' + s.bad + ' line(s) that cannot be read as drawer entries. Nothing was read or written; fix the file first.（想象抽屉里有 ' + s.bad + ' 行认不出来，这次不读也不写；先把文件修好。）', { code: 'DRAWER_HAS_BAD_LINES', bad: s.bad })
  }
  if (s.exists && s.size > 0 && s.valid === 0) {
    return fail(FILE + ' already exists but holds no drawer entries, so it may belong to someone else. Nothing was written.（' + FILE + ' 已经存在，里面却没有一条抽屉写的内容，可能是别人放的同名文件；这次一个字节都没写。）', { code: 'DRAWER_OWNERSHIP_UNCLEAR' })
  }
  return null
}

function newId(items) {
  for (;;) {
    const id = 'imag_' + Date.now().toString(36) + crypto.randomBytes(5).toString('hex')
    if (!items.has(id)) return id
  }
}

// 调用前必须已经持有整库写锁。最后一行没有换行时先补一个，免得两行粘在一起。
function append(dir, row) {
  const file = eventsFile(dir)
  let prefix = ''
  try {
    const st = fs.statSync(file)
    if (st.size) {
      const fd = fs.openSync(file, 'r')
      try {
        const buf = Buffer.alloc(1)
        fs.readSync(fd, buf, 0, 1, st.size - 1)
        if (buf[0] !== 10) prefix = '\n'
      } finally {
        fs.closeSync(fd)
      }
    }
  } catch (error) {
    if (!error || error.code !== 'ENOENT') throw error
  }
  fs.appendFileSync(file, prefix + JSON.stringify(row) + '\n', 'utf8')
}

/**
 * 写下一条想象。同一句还开着时重复写是 noop，返回原来那条的 id（在同一把锁里取）。
 * 输入不对返回 { ok: false }；抽屉读不出来抛；抽屉认不清（坏行、归属不明）返回 { ok: false, code }。
 */
export function leaveImagined(dir, { chatKey, text } = {}) {
  const denied = gate(chatKey)
  if (denied) return denied
  const t = String(text ?? '').trim()
  if (!t) return fail('text cannot be empty.（text 不能是空的。）')
  const n = [...t].length
  if (n > LIMITS.text) return fail('text is too long (' + n + '/' + LIMITS.text + ' chars).（text 太长（' + n + '/' + LIMITS.text + ' 字）。）')
  // 先建目录再拿锁：目录不存在时 withWriteLock 不加锁
  fs.mkdirSync(dir, { recursive: true })
  return withWriteLock(dir, () => {
    const s = scan(dir)
    const stop = blocked(s)
    if (stop) return stop
    const same = openMatch(dir, s, t)
    if (same) return { ok: true, id: same, noop: true }
    const row = { id: newId(s.items), ...stamp(), imagined: true, act: 'leave', imagining: { text: t } }
    append(dir, row)
    return { ok: true, id: row.id, writtenDay: row.day, noop: false }
  })
}

/** 放下一条：之后默认不显示，查看全部（all）时还在，原文不删。不用理由；放下两次是 noop。 */
export function letGoImagined(dir, { chatKey, id } = {}) {
  const denied = gate(chatKey)
  if (denied) return denied
  const key = String(id ?? '').trim()
  if (!key) return fail('Missing id（需要 id）')
  return withWriteLock(dir, () => {
    const s = scan(dir)
    const stop = blocked(s)
    if (stop) return stop
    const item = s.items.get(key)
    if (!item) return fail('No such item in the drawer: ' + key + '（抽屉里没有这一条：' + key + '）')
    if (item.status === 'letgo') return { ok: true, id: key, noop: true }
    append(dir, { id: key, ...stamp(), imagined: true, act: 'letgo' })
    return { ok: true, id: key, noop: false }
  })
}

// list 的条数：没给（undefined / null）用默认；给了要是 1 到 listMax 的整数，否则返回 null
function pageSize(limit) {
  if (limit === undefined || limit === null) return LIMITS.listDefault
  return Number.isInteger(limit) && limit >= 1 && limit <= LIMITS.listMax ? limit : null
}

/**
 * 打开抽屉：默认只给还想着的；all: true 时连放下的一起给（带放下那天）。
 * 一次最多给 limit 条（默认 LIMITS.listDefault，最多 LIMITS.listMax；all 也一样），给的是最近写下的那几条，
 * 页内按写下的先后排。more 为 true 时还有更早的：把 next 当 before 传回来，拿再早的一页。
 * total 是符合条件（看不看放下的）的总条数。
 * 结果顶层和每一条都带 imagined: true，顶层带一句固定说明 NOTE。
 */
export function listImagined(dir, { chatKey, all = false, limit, before } = {}) {
  const denied = gate(chatKey)
  if (denied) return denied
  const size = pageSize(limit)
  if (size === null) return fail('limit must be a whole number from 1 to ' + LIMITS.listMax + '.（limit 要是 1 到 ' + LIMITS.listMax + ' 的整数。）')
  // before 没给（undefined / null）就从最近的开始；给了就要是非空字符串，不悄悄退回第一页，也不把数组之类转成字符串
  const cursor = before === undefined || before === null ? '' : typeof before === 'string' ? before.trim() : null
  if (cursor === null || (before != null && !cursor)) return fail('before must be the next value from an earlier list.（before 要填上一次结果里的 next。）')
  // 和写入同一把锁：不会读到写了一半的一行
  return withWriteLock(dir, () => {
    const s = scan(dir)
    const stop = blocked(s)
    if (stop) return stop
    if (cursor && !s.items.has(cursor)) return fail('No such item in the drawer: ' + cursor + '（抽屉里没有这一条：' + cursor + '）')
    const wanted = (x) => x.status === 'open' || all === true
    let total = 0
    // earlier：游标那一条之前（没给游标就是全部）符合条件的，按写下的先后
    let reached = false
    const earlier = []
    for (const x of s.items.values()) {
      if (cursor && x.id === cursor) reached = true
      if (!wanted(x)) continue
      total += 1
      if (!reached) earlier.push(x)
    }
    const page = earlier.slice(-size)
    const more = earlier.length > page.length
    const body = texts(dir, page)
    const items = page.map((x) => ({ id: x.id, imagined: true, text: body.get(x.id), writtenDay: x.writtenDay, status: x.status, ...(x.status === 'letgo' ? { letGoDay: x.letGoDay } : {}) }))
    return { ok: true, imagined: true, note: NOTE, items, total, more, next: more ? page[0].id : null }
  })
}

/** 体检用：认不出的行数（行坏 + 顺序坏），只给数字。从头读整份文件，不看也不写索引。抽屉读不出来时抛。 */
export function badLines(dir) {
  return scan(dir, { useIndex: false }).bad
}

/** 体检用：抽屉文件有多大（字节），没有这个文件是 0。只看大小，不打开文件；是链接、是目录时抛。 */
export function drawerBytes(dir) {
  const st = lstatDrawer(eventsFile(dir))
  return st ? st.size : 0
}
