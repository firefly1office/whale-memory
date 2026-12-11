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
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { withWriteLock } from './file-lock.js'
import { stamp } from './event-log.js'
import { isPrivateKey } from './waking.js'

const FILE = 'imagined-events.jsonl'
const ACTS = new Set(['leave', 'letgo'])
const ID = /^imag_[a-z0-9]+$/

export const LIMITS = Object.freeze({ text: 1000 })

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

// 读整份抽屉：只有「没有这个文件」能当空。是链接、是目录、读不出来都抛——绝不当成「抽屉里没东西」。
function readDrawer(dir) {
  const file = eventsFile(dir)
  let st
  try {
    st = fs.lstatSync(file)
  } catch (error) {
    if (error && error.code === 'ENOENT') return { exists: false, size: 0, rows: [], bad: 0 }
    throw coded('The imagined drawer cannot be read: ' + FILE + '（想象抽屉读不出来：' + FILE + '）', 'EVENTS_UNREADABLE', { cause: error })
  }
  if (st.isSymbolicLink()) {
    throw coded(FILE + ' is a link, not a regular file; a whole-library backup would not carry what it points to. Refused.（' + FILE + ' 是个链接，不是普通文件：整库备份带不走它指向的内容，拒绝读写。）', 'DRAWER_NOT_REGULAR_FILE')
  }
  if (!st.isFile()) {
    throw coded(FILE + ' is not a regular file.（' + FILE + ' 不是普通文件。）', 'EVENTS_UNREADABLE')
  }
  let raw
  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch (error) {
    throw coded('The imagined drawer cannot be read: ' + FILE + '（想象抽屉读不出来：' + FILE + '）', 'EVENTS_UNREADABLE', { cause: error })
  }
  const rows = []
  let bad = 0
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let r
    try { r = JSON.parse(line) } catch { bad += 1; continue }
    if (validRow(r)) rows.push(r)
    else bad += 1
  }
  return { exists: true, size: st.size, rows, bad }
}

// 重放：每一条现在是什么样子。同一个 id 第二次写下、没有对应写下的放下，都算「顺序坏」；
// 同一条放下两次不算坏（重放时忽略）。
function replay(rows) {
  const items = new Map()
  let bad = 0
  for (const r of rows) {
    if (r.act === 'leave') {
      if (items.has(r.id)) { bad += 1; continue }
      items.set(r.id, { id: r.id, text: r.imagining.text, writtenDay: r.day, status: 'open', letGoDay: '' })
      continue
    }
    const item = items.get(r.id)
    if (!item) { bad += 1; continue }
    if (item.status === 'letgo') continue
    item.status = 'letgo'
    item.letGoDay = r.day
  }
  return { items, bad }
}

function state(dir) {
  const drawer = readDrawer(dir)
  const { items, bad } = replay(drawer.rows)
  return { exists: drawer.exists, size: drawer.size, valid: drawer.rows.length, items, bad: drawer.bad + bad }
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
    const s = state(dir)
    const stop = blocked(s)
    if (stop) return stop
    for (const item of s.items.values()) {
      if (item.status === 'open' && item.text === t) return { ok: true, id: item.id, noop: true }
    }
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
    const s = state(dir)
    const stop = blocked(s)
    if (stop) return stop
    const item = s.items.get(key)
    if (!item) return fail('No such item in the drawer: ' + key + '（抽屉里没有这一条：' + key + '）')
    if (item.status === 'letgo') return { ok: true, id: key, noop: true }
    append(dir, { id: key, ...stamp(), imagined: true, act: 'letgo' })
    return { ok: true, id: key, noop: false }
  })
}

/**
 * 打开抽屉：默认只给还想着的；all: true 时连放下的一起给（带放下那天）。按写下的先后排。
 * 结果顶层和每一条都带 imagined: true，顶层带一句固定说明 NOTE。
 */
export function listImagined(dir, { chatKey, all = false } = {}) {
  const denied = gate(chatKey)
  if (denied) return denied
  // 和写入同一把锁：不会读到写了一半的一行
  return withWriteLock(dir, () => {
    const s = state(dir)
    const stop = blocked(s)
    if (stop) return stop
    const items = [...s.items.values()]
      .filter((x) => x.status === 'open' || all === true)
      .map((x) => ({ id: x.id, imagined: true, text: x.text, writtenDay: x.writtenDay, status: x.status, ...(x.status === 'letgo' ? { letGoDay: x.letGoDay } : {}) }))
    return { ok: true, imagined: true, note: NOTE, items }
  })
}

/** 体检用：认不出的行数（行坏 + 顺序坏），只给数字。抽屉读不出来时抛。 */
export function badLines(dir) {
  return state(dir).bad
}
