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
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { withWriteLock } from './file-lock.js'
import { stamp } from './event-log.js'
import { isPrivateKey } from './waking.js'

const FILE = 'imagined-events.jsonl'
const ACTS = new Set(['leave', 'letgo'])
const ID = /^imag_[a-z0-9]+$/

// text：一条最多几个字。listDefault / listMax：list 默认给几条、最多给几条（all 也一样）。
// lineBytes：一行最多读多少字节，超过的整行算坏行、不攒进内存（合格的一行远小于它：正文最多 1000 字，转义后也就十几 KB）。
// warnBytes：体检提醒的线，抽屉文件超过它就提一句（只给大小，不给内容）。
export const LIMITS = Object.freeze({ text: 1000, listDefault: 50, listMax: 200, lineBytes: 1024 * 1024, warnBytes: 64 * 1024 * 1024 })

/** list 结果里的固定说明：说清这是想象、不能当证据、不会自己出现。 */
export const NOTE = 'These are imaginings written down. They cannot show that anything happened, and the drawer never opens by itself.（这是写下的想象，不能用来证明事情发生过；抽屉不会自动展示。）'

export const eventsFile = (dir) => path.join(dir, FILE)
export const internals = { FILE }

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

// 看一眼抽屉文件：只有「没有这个文件」能当空（返回 null）。是链接、是目录、读不出来都抛——绝不当成「抽屉里没东西」。
function lstatDrawer(file) {
  let st
  try {
    st = fs.lstatSync(file)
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
  return st
}

const CHUNK = 1024 * 1024

// 按块逐行读：onLine(text, offset, bytes)，offset / bytes 是这一行在文件里的起点和字节数（不含换行）。
// 超过 LIMITS.lineBytes 的行不攒进内存，text 给 null（算坏行）。
// 按字节 0x0A 切行：UTF-8 的多字节字符里不会出现这个字节，所以块的边界切不坏字。
function eachLine(fd, onLine) {
  const buf = Buffer.allocUnsafe(CHUNK)
  let parts = []
  let held = 0
  let over = false
  let lineStart = 0
  let pos = 0
  const emit = (end) => {
    const text = over ? null : parts.length === 1 ? parts[0].toString('utf8') : Buffer.concat(parts, held).toString('utf8')
    const start = lineStart
    parts = []
    held = 0
    over = false
    lineStart = end + 1
    onLine(text, start, end - start)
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
      emit(pos + nl)
      from = nl + 1
    }
    pos += n
  }
  if (held > 0 || over) emit(pos)
}

// 读一遍、边读边重放：每一条现在是什么样子。同一个 id 第二次写下、没有对应写下的放下，都算「顺序坏」；
// 同一条放下两次不算坏（重放时忽略）。每条只记状态和写下那一行的位置（offset、bytes），不留正文。
// openText：顺手找一条还开着、正文正好是它的（写下时判断重复用）。
function scan(dir, { openText } = {}) {
  const file = eventsFile(dir)
  const st = lstatDrawer(file)
  const items = new Map()
  if (!st) return { exists: false, size: 0, valid: 0, items, bad: 0, openMatch: null }
  let fd
  try { fd = fs.openSync(file, 'r') } catch (error) { throw unreadable(error) }
  let valid = 0
  let bad = 0
  // 同一句可能放下了又写下，所以按 id 记「还开着的同文条目」，放下时拿掉
  const matches = new Set()
  try {
    eachLine(fd, (line, offset, bytes) => {
      if (line === null) { bad += 1; return }
      if (!line.trim()) return
      let r
      try { r = JSON.parse(line) } catch { bad += 1; return }
      if (!validRow(r)) { bad += 1; return }
      valid += 1
      if (r.act === 'leave') {
        if (items.has(r.id)) { bad += 1; return }
        items.set(r.id, { id: r.id, writtenDay: r.day, status: 'open', letGoDay: '', offset, bytes })
        if (openText !== undefined && r.imagining.text === openText) matches.add(r.id)
        return
      }
      const item = items.get(r.id)
      if (!item) { bad += 1; return }
      if (item.status === 'letgo') return
      item.status = 'letgo'
      item.letGoDay = r.day
      matches.delete(r.id)
    })
  } finally {
    fs.closeSync(fd)
  }
  return { exists: true, size: st.size, valid, items, bad, openMatch: matches.size ? matches.values().next().value : null }
}

// 回头取这一页的正文：按记下的位置读那一行，核对还是同一条。同一把锁里文件不该变；变了就报读不出来，不猜。
function texts(dir, page) {
  const out = new Map()
  if (!page.length) return out
  let fd
  try { fd = fs.openSync(eventsFile(dir), 'r') } catch (error) { throw unreadable(error) }
  try {
    for (const item of page) {
      const buf = Buffer.alloc(item.bytes)
      // readSync 可能一次读不满：接着读，直到读满或到了文件尾
      let got = 0
      while (got < item.bytes) {
        let n
        try { n = fs.readSync(fd, buf, got, item.bytes - got, item.offset + got) } catch (error) { throw unreadable(error) }
        if (n === 0) break
        got += n
      }
      let r = null
      try { r = got === item.bytes ? JSON.parse(buf.toString('utf8')) : null } catch { r = null }
      if (!validRow(r) || r.act !== 'leave' || r.id !== item.id) {
        throw coded('The imagined drawer changed while it was being read: ' + FILE + '（想象抽屉在读的时候变了：' + FILE + '）', 'EVENTS_UNREADABLE')
      }
      out.set(item.id, r.imagining.text)
    }
  } finally {
    fs.closeSync(fd)
  }
  return out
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
    const s = scan(dir, { openText: t })
    const stop = blocked(s)
    if (stop) return stop
    if (s.openMatch) return { ok: true, id: s.openMatch, noop: true }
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

/** 体检用：认不出的行数（行坏 + 顺序坏），只给数字。抽屉读不出来时抛。 */
export function badLines(dir) {
  return scan(dir).bad
}

/** 体检用：抽屉文件有多大（字节），没有这个文件是 0。只看大小，不打开文件；是链接、是目录时抛。 */
export function drawerBytes(dir) {
  const st = lstatDrawer(eventsFile(dir))
  return st ? st.size : 0
}
