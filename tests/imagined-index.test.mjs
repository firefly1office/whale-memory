// 想象的抽屉的索引（0.41）：抽屉大了以后，在旁边存一份 imagined-index.json（位置和状态，没有正文），
// 之后只往后读新加的行。索引认不得就从头读、重建；坏行照样整次不读不写、也不存索引；体检不看索引；
// 不是库写的同名文件不读不覆盖。只用虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as imagined from '../packages/core/lib/imagined.js'
import { classifyEntry, skipInBackup } from '../packages/core/lib/storage-files.js'

const OWNER = 'local:owner'
const CANARY = '索引金丝雀三号'

function layout(t) {
  const data = tmpDir('whale-imagined-index-')
  t.after(() => safeRemove(data))
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  return { data, mem }
}
const file = (mem) => imagined.eventsFile(mem)
const indexOf = (mem) => imagined.indexFile(mem)
const list = (mem, opts = {}) => imagined.listImagined(mem, { chatKey: OWNER, ...opts })
const leave = (mem, text) => imagined.leaveImagined(mem, { chatKey: OWNER, text })
const letGo = (mem, id) => imagined.letGoImagined(mem, { chatKey: OWNER, id })

const rowId = (i) => 'imag_x' + String(i).padStart(6, '0')
const leaveRow = (i, text) => JSON.stringify({ id: rowId(i), at: '2026-12-01T10:00:00.000Z', day: '2026-12-01', imagined: true, act: 'leave', imagining: { text } })
const letgoRow = (i, day = '2026-12-02') => JSON.stringify({ id: rowId(i), at: day + 'T10:00:00.000Z', day, imagined: true, act: 'letgo' })
// 每条正文 900 来个字母，1300 条就超过 1 MB（indexBytes）；带上 CANARY，好查索引里有没有正文
const textOf = (i) => CANARY + ' ' + i + ' ' + 'a'.repeat(900)
function big(mem, n = 1300, extra = []) {
  const rows = Array.from({ length: n }, (_, i) => leaveRow(i, textOf(i)))
  fs.writeFileSync(file(mem), rows.concat(extra).join('\n') + '\n')
  assert.ok(fs.statSync(file(mem)).size > imagined.LIMITS.indexBytes, '造出来的抽屉要超过 indexBytes')
}
// 原地改抽屉里的字节（同一个文件，不换文件号）
function patch(mem, at, text) {
  const fd = fs.openSync(file(mem), 'r+')
  try { fs.writeSync(fd, Buffer.from(text, 'utf8'), 0, Buffer.byteLength(text), at) } finally { fs.closeSync(fd) }
}
// 索引的两行：头和正文。rewrite 改正文，sum 跟着重算（模拟「自己写的、但内容对不上」）
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')
function readIdx(mem) {
  const raw = fs.readFileSync(indexOf(mem), 'utf8')
  const cut = raw.indexOf('\n')
  return { head: JSON.parse(raw.slice(0, cut)), body: JSON.parse(raw.slice(cut + 1)), raw }
}
function rewrite(mem, change, { fixSum = true } = {}) {
  const { head, body } = readIdx(mem)
  const rest = JSON.stringify(change(body))
  fs.writeFileSync(indexOf(mem), JSON.stringify({ ...head, sum: fixSum ? sha(rest) : head.sum }) + '\n' + rest)
}

// 数这一段代码一共从抽屉读了多少字节（imagined.js 用 fs.readSync 读抽屉）
function bytesRead(fn) {
  const original = fs.readSync
  let total = 0
  fs.readSync = function (...args) {
    const n = original.apply(this, args)
    total += n
    return n
  }
  try {
    return { result: fn(), total }
  } finally {
    fs.readSync = original
  }
}
const view = (r) => ({ ok: r.ok, code: r.code, total: r.total, more: r.more, next: r.next, items: r.items })
// 从头读的结果：每次先删掉索引（读完会重建，所以每次都删）
function fresh(mem, opts) {
  fs.rmSync(indexOf(mem), { force: true })
  return list(mem, opts)
}
// 这次是不是从头读的：读的字节数至少是整份文件
function readsAll(mem, fn) {
  const r = bytesRead(fn)
  return { result: r.result, all: r.total >= fs.statSync(file(mem)).size, total: r.total }
}

test('小抽屉不建索引', (t) => {
  const { mem } = layout(t)
  for (let i = 0; i < 5; i += 1) assert.equal(leave(mem, '以后第 ' + i + ' 件').ok, true)
  assert.equal(list(mem).total, 5)
  assert.equal(fs.existsSync(indexOf(mem)), false)
})

test('大抽屉：读一遍就存索引，里面没有正文；之后只读新加的行，结果和从头读一样', (t) => {
  const { mem } = layout(t)
  big(mem)
  const size = fs.statSync(file(mem)).size
  const first = list(mem, { all: true })
  assert.equal(first.ok, true)
  assert.equal(first.total, 1300)
  assert.ok(fs.existsSync(indexOf(mem)), '读过一遍以后有索引')
  const { raw, head } = readIdx(mem)
  assert.ok(!raw.includes(CANARY) && !raw.includes('aaaa'), '索引里没有正文')
  assert.equal(head.v, 1)

  // 有了索引：写下、放下、再看，都只读新加的那点（外加核对最后一行、回读这一页），远少于整份文件
  const added = bytesRead(() => leave(mem, '索引之后写下的一件'))
  assert.equal(added.result.ok, true)
  assert.ok(added.total < size / 10, '写下一条读了 ' + added.total + ' 字节')
  const gone = bytesRead(() => letGo(mem, rowId(3)))
  assert.deepEqual([gone.result.ok, gone.result.noop], [true, false])
  assert.ok(gone.total < size / 10, '放下一条读了 ' + gone.total + ' 字节')
  const seen = bytesRead(() => list(mem, { all: true, limit: 5 }))
  assert.ok(seen.total < size / 10, '看一页读了 ' + seen.total + ' 字节')
  assert.equal(seen.result.total, 1301)
  assert.equal(seen.result.items.at(-1).text, '索引之后写下的一件')

  // 和不用索引、从头读的结果逐条对（每次从头读之前都删索引，再用索引读一遍）
  for (const opts of [{}, { all: true, limit: 200 }, { all: true, limit: 7, before: rowId(10) }, { all: true, limit: 2, before: rowId(5) }]) {
    const a = fresh(mem, opts)
    assert.ok(fs.existsSync(indexOf(mem)), '从头读完又存了索引')
    const b = readsAll(mem, () => list(mem, opts))
    assert.equal(b.all, false, '第二次用了索引')
    assert.deepEqual(view(b.result), view(a))
  }
  assert.deepEqual(list(mem, { all: true, limit: 2, before: rowId(5) }).items.map((x) => [x.id, x.status]), [[rowId(3), 'letgo'], [rowId(4), 'open']])
})

test('有索引时判断重复照旧：同一句还开着是 noop、给原来的 id；放下以后再写是新的一条；字数一样的不算', (t) => {
  const { mem } = layout(t)
  big(mem)
  assert.equal(list(mem).ok, true)
  assert.ok(fs.existsSync(indexOf(mem)))
  const again = leave(mem, textOf(42))
  assert.deepEqual([again.ok, again.id, again.noop], [true, rowId(42), true])
  assert.equal(letGo(mem, rowId(42)).ok, true)
  const anew = leave(mem, textOf(42))
  assert.equal(anew.noop, false)
  assert.notEqual(anew.id, rowId(42))
  const twin = textOf(42).slice(0, -1) + 'b'
  assert.equal(leave(mem, twin).noop, false)
})

test('索引的最后一行逐字节核对：原地改了放下那天（长度不变），从头读，给新的日子', (t) => {
  const { mem } = layout(t)
  big(mem, 1300, [letgoRow(8)])
  list(mem)
  assert.ok(fs.existsSync(indexOf(mem)))
  const bytes = fs.readFileSync(file(mem))
  const at = bytes.lastIndexOf(Buffer.from('"day":"2026-12-02"'))
  patch(mem, at, '"day":"2026-12-09"')
  const r = readsAll(mem, () => list(mem, { all: true, limit: 1, before: rowId(9) }))
  assert.equal(r.all, true, '对不上，从头读')
  assert.equal(r.result.items[0].letGoDay, '2026-12-09')
})

test('最后一行前面的换行被改成空格（长度不变）：从头读，两行粘成一行算坏行，整次不读不写', (t) => {
  const { mem } = layout(t)
  big(mem, 1300, [letgoRow(8)])
  list(mem)
  const bytes = fs.readFileSync(file(mem))
  const nl = bytes.lastIndexOf(10, bytes.length - 2)
  patch(mem, nl, ' ')
  const r = list(mem)
  assert.deepEqual([r.ok, r.code, r.bad], [false, 'DRAWER_HAS_BAD_LINES', 1])
  assert.equal(leave(mem, '写不进去').code, 'DRAWER_HAS_BAD_LINES')
})

test('换了个文件（文件号变了），别的都一样：照新文件从头读', (t) => {
  const { mem } = layout(t)
  big(mem, 1300, [letgoRow(8)])
  list(mem)
  assert.ok(fs.existsSync(indexOf(mem)))
  // 拷一份，只在中间原样长度改坏一行；大小、最后一行都不变，只有文件号不同
  const bytes = fs.readFileSync(file(mem))
  const at = bytes.indexOf(Buffer.from('"imagined":true'), Math.floor(bytes.length / 2))
  bytes.write('"imagined":fals', at)
  const other = file(mem) + '.new'
  fs.writeFileSync(other, bytes)
  const ino = fs.statSync(file(mem)).ino
  fs.renameSync(other, file(mem))
  assert.notEqual(fs.statSync(file(mem)).ino, ino)
  const r = list(mem)
  assert.deepEqual([r.ok, r.code, r.bad], [false, 'DRAWER_HAS_BAD_LINES', 1])
})

test('索引认不得就从头读：校验和对不上、版本不对、条目不对、记着的行长超过上限、文件变短了', (t) => {
  const { mem } = layout(t)
  big(mem)
  list(mem)
  const good = fs.readFileSync(indexOf(mem), 'utf8')
  const check = (label, prepare, total = 1300) => {
    fs.writeFileSync(indexOf(mem), good)
    prepare()
    const r = readsAll(mem, () => list(mem, { all: true, limit: 3 }))
    assert.equal(r.all, true, label + '：应当从头读，只读了 ' + r.total + ' 字节')
    assert.equal(r.result.total, total, label)
  }
  // 自己写的索引，内容被改了、校验和没跟着改：从头读
  check('翻了一条的放下标记', () => rewrite(mem, (b) => ({ ...b, items: b.items.map((e, k) => k === 7 ? [e[0], e[1], 1, '2026-12-05', e[4], e[5], e[6]] : e) }), { fixSum: false }))
  check('改了字数', () => rewrite(mem, (b) => ({ ...b, items: b.items.map((e, k) => k === 7 ? [...e.slice(0, 6), 5] : e) }), { fixSum: false }))
  check('不是 JSON', () => fs.writeFileSync(indexOf(mem), good.replace(/\n[\s\S]*$/, '\n{')))
  check('版本不对', () => { const { head, body } = readIdx(mem); const rest = JSON.stringify(body); fs.writeFileSync(indexOf(mem), JSON.stringify({ ...head, v: 99, sum: sha(rest) }) + '\n' + rest) })
  // 校验和对、形状不对：也从头读
  check('条目形状不对', () => rewrite(mem, (b) => ({ ...b, items: b.items.map((e, k) => k === 7 ? [e[0], e[1], 2, e[3], e[4], e[5], e[6]] : e) })))
  check('多记了一条', () => rewrite(mem, (b) => ({ ...b, items: [...b.items, ['imag_zzz', '2026-12-01', 0, '', b.size + 10, 5, 3]] })))
  check('行长超过上限', () => rewrite(mem, (b) => ({ ...b, items: b.items.map((e, k) => k === 7 ? [...e.slice(0, 5), imagined.LIMITS.lineBytes * 50, e[6]] : e) })))
  check('最后一行的行长超过上限', () => rewrite(mem, (b) => ({ ...b, tail: { ...b.tail, bytes: imagined.LIMITS.lineBytes * 50 } })))
  check('文件号不对', () => rewrite(mem, (b) => ({ ...b, ino: '12345' })))
  // 原地截短：变短了
  const lines = fs.readFileSync(file(mem), 'utf8').split('\n')
  check('截短', () => {
    const fd = fs.openSync(file(mem), 'r+')
    fs.ftruncateSync(fd, Buffer.byteLength(lines.slice(0, 1200).join('\n') + '\n'))
    fs.closeSync(fd)
  }, 1200)
})

test('有坏行时不存索引；已有索引、后面新加了坏行：照样整次不读不写；体检不看索引照样数得到', (t) => {
  const { mem } = layout(t)
  big(mem, 1300, ['{"not":"a drawer row"}', letgoRow(8)])
  const before = list(mem)
  assert.deepEqual([before.ok, before.code], [false, 'DRAWER_HAS_BAD_LINES'])
  assert.equal(fs.existsSync(indexOf(mem)), false, '有坏行，这次一个字节都不写，索引也不存')

  const { mem: mem2 } = layout(t)
  big(mem2)
  list(mem2)
  assert.ok(fs.existsSync(indexOf(mem2)))
  const stamp = fs.readFileSync(indexOf(mem2), 'utf8')
  fs.appendFileSync(file(mem2), '{"not":"a drawer row"}\n' + 'x'.repeat(imagined.LIMITS.indexBytes) + '\n' + letgoRow(8) + '\n')
  const r = list(mem2)
  assert.deepEqual([r.ok, r.code, r.bad], [false, 'DRAWER_HAS_BAD_LINES', 2])
  assert.equal(leave(mem2, '写不进去').code, 'DRAWER_HAS_BAD_LINES')
  assert.equal(fs.readFileSync(indexOf(mem2), 'utf8'), stamp, '新读的超过 indexBytes 也不存')
  assert.equal(imagined.badLines(mem2), 2)
})

test('体检数坏行从头读：不看索引、不写索引', (t) => {
  const { mem } = layout(t)
  big(mem)
  const r = bytesRead(() => imagined.badLines(mem))
  assert.equal(r.result, 0)
  assert.equal(fs.existsSync(indexOf(mem)), false, '体检不写索引')
  list(mem)
  const stamp = fs.readFileSync(indexOf(mem), 'utf8')
  const again = readsAll(mem, () => imagined.badLines(mem))
  assert.equal(again.all, true, '有索引也从头读')
  assert.equal(fs.readFileSync(indexOf(mem), 'utf8'), stamp)
})

test('不是库写的同名文件：不读内容、不覆盖，照常从头读写', (t) => {
  const { mem } = layout(t)
  big(mem)
  for (const mine of ['我自己的笔记，不是索引', JSON.stringify({ about: 'my own index', v: 1 }) + '\n{}']) {
    fs.writeFileSync(indexOf(mem), mine)
    const r = list(mem)
    assert.deepEqual([r.ok, r.total], [true, 1300])
    assert.equal(leave(mem, '照样写得下 ' + mine.length).ok, true)
    assert.equal(fs.readFileSync(indexOf(mem), 'utf8'), mine, '不覆盖')
    fs.rmSync(indexOf(mem))
    assert.equal(list(mem).ok, true)
    assert.ok(fs.existsSync(indexOf(mem)), '删掉以后照常建')
    fs.rmSync(indexOf(mem))
    big(mem)
  }
  // 同名的是目录：不动它，读写照常，不留临时文件
  fs.mkdirSync(indexOf(mem))
  fs.writeFileSync(path.join(indexOf(mem), 'keep.txt'), 'x')
  assert.equal(list(mem).total, 1300)
  assert.equal(leave(mem, '目录占着也写得下').ok, true)
  assert.ok(fs.statSync(indexOf(mem)).isDirectory())
  assert.deepEqual(fs.readdirSync(mem).filter((n) => n.includes('.tmp-')), [], '不留临时文件')
})

test('同名的是管道（Linux）：不打开它，不会卡住', { skip: process.platform === 'win32' ? 'Windows 上没有 mkfifo' : false }, (t) => {
  const { mem } = layout(t)
  big(mem)
  const made = spawnSync('mkfifo', [indexOf(mem)])
  if (made.status !== 0) return t.skip('造不出管道')
  const r = list(mem)
  assert.deepEqual([r.ok, r.total], [true, 1300])
  assert.equal(leave(mem, '管道占着也写得下').ok, true)
  assert.ok(fs.lstatSync(indexOf(mem)).isFIFO())
})

test('末行没有换行时不存索引；下一次写下补上换行以后照常', (t) => {
  const { mem } = layout(t)
  const rows = Array.from({ length: 1300 }, (_, i) => leaveRow(i, textOf(i)))
  fs.writeFileSync(file(mem), rows.join('\n'))
  assert.equal(list(mem).total, 1300)
  assert.equal(fs.existsSync(indexOf(mem)), false)
  assert.equal(leave(mem, '补上换行之后').ok, true)
  assert.equal(list(mem).total, 1301)
  assert.ok(fs.existsSync(indexOf(mem)))
  assert.equal(list(mem).items.at(-1).text, '补上换行之后')
})

test('盘点和备份：索引算运行中的临时文件，照样进备份；它的临时文件也认得', () => {
  assert.equal(classifyEntry('imagined-index.json', 'file').category, 'runtime')
  assert.equal(skipInBackup('imagined-index.json', 'file'), false, '旧库里同名的可能是用户自己的，照样备份')
  assert.equal(classifyEntry('imagined-index.json.tmp-42-123e4567-e89b-42d3-a456-426614174000', 'file').category, 'runtime')
  assert.equal(skipInBackup('imagined-index.json.tmp-42-123e4567-e89b-42d3-a456-426614174000', 'file'), true)
  assert.equal(classifyEntry('imagined-index.json', 'dir'), null, '同名目录认不出')
  assert.equal(skipInBackup('imagined-index.json', 'dir'), false)
})

test('放下两次、放下的条目都存进索引里：从索引读回来状态和放下那天都对', (t) => {
  const { mem } = layout(t)
  big(mem, 1300, [letgoRow(8), letgoRow(8, '2026-12-03'), letgoRow(9)])
  list(mem)
  const { body } = readIdx(mem)
  assert.equal(body.items.length, 1300)
  assert.equal(body.valid, 1303)
  const r = readsAll(mem, () => list(mem, { all: true, limit: 3, before: rowId(11) }))
  assert.equal(r.all, false)
  assert.deepEqual(r.result.items.map((x) => [x.id, x.status, x.letGoDay]), [[rowId(8), 'letgo', '2026-12-02'], [rowId(9), 'letgo', '2026-12-02'], [rowId(10), 'open', undefined]])
  assert.equal(list(mem).total, 1298)
})

// 数这段代码从某个文件读了多少字节：openSync 记下这个文件的 fd，readSync 按 fd 算（closeSync 时去掉：fd 号会被下一个文件重用）；
// readFileSync 读它就按整份算
function readsOf(target, fn) {
  const { openSync, readSync, readFileSync, closeSync } = fs
  const fds = new Set()
  let total = 0
  const same = (p) => typeof p === 'string' && path.resolve(p) === path.resolve(target)
  fs.openSync = function (p, ...rest) {
    const fd = openSync.call(this, p, ...rest)
    if (same(p)) fds.add(fd)
    return fd
  }
  fs.readSync = function (fd, ...rest) {
    const n = readSync.call(this, fd, ...rest)
    if (fds.has(fd)) total += n
    return n
  }
  fs.readFileSync = function (p, ...rest) {
    const out = readFileSync.call(this, p, ...rest)
    if (same(p)) total += Buffer.byteLength(out)
    return out
  }
  fs.closeSync = function (fd) {
    fds.delete(fd)
    return closeSync.call(this, fd)
  }
  try {
    const result = fn()
    return { result, total }
  } finally {
    Object.assign(fs, { openSync, readSync, readFileSync, closeSync })
  }
}

test('不是库写的同名文件只读开头认头，不往下读', (t) => {
  const { mem } = layout(t)
  big(mem)
  const mine = '我自己的大文件\n' + 'q'.repeat(300 * 1024)
  fs.writeFileSync(indexOf(mem), mine)
  const r = readsOf(indexOf(mem), () => list(mem))
  assert.deepEqual([r.result.ok, r.result.total], [true, 1300])
  assert.ok(r.total <= 4096, '读了 ' + r.total + ' 字节')
  assert.equal(fs.readFileSync(indexOf(mem), 'utf8'), mine)
  // 第一行很长、开头 4 KB 里都没有换行：也不往下读
  const long = 'w'.repeat(200 * 1024) + '\n{}'
  fs.writeFileSync(indexOf(mem), long)
  const r2 = readsOf(indexOf(mem), () => list(mem))
  assert.equal(r2.result.ok, true)
  assert.ok(r2.total <= 4096, '读了 ' + r2.total + ' 字节')
  assert.equal(fs.readFileSync(indexOf(mem), 'utf8'), long)
})

// 在读抽屉的时候（第一次 readSync）做一件事：模拟「扫描期间别的程序动了索引那个名字」
function duringScan(fn, action) {
  const original = fs.readSync
  let done = false
  fs.readSync = function (...args) {
    if (!done) { done = true; action() }
    return original.apply(this, args)
  }
  try { return fn() } finally { fs.readSync = original }
}

test('扫描期间有人在索引的位置放了自己的文件：第一次建索引不覆盖它', (t) => {
  const { mem } = layout(t)
  big(mem)
  const mine = '扫描期间放进来的，我自己的'
  const r = duringScan(() => list(mem), () => fs.writeFileSync(indexOf(mem), mine))
  assert.deepEqual([r.ok, r.total], [true, 1300])
  assert.equal(fs.readFileSync(indexOf(mem), 'utf8'), mine)
  assert.deepEqual(fs.readdirSync(mem).filter((n) => n.includes('.tmp-')), [], '不留临时文件')
})

test('扫描期间有人把库的索引换成了自己的文件：重写之前再认一遍头，不覆盖', (t) => {
  const { mem } = layout(t)
  big(mem)
  list(mem)
  assert.ok(fs.existsSync(indexOf(mem)))
  // 让索引作废（换个文件号对不上），这次要从头读、读完要重写
  rewrite(mem, (b) => ({ ...b, ino: '12345' }))
  const mine = '换进来的，我自己的'
  const r = duringScan(() => list(mem), () => fs.writeFileSync(indexOf(mem), mine))
  assert.deepEqual([r.ok, r.total], [true, 1300])
  assert.equal(fs.readFileSync(indexOf(mem), 'utf8'), mine)
})

test('最后一行按原始字节核对：两种坏的 UTF-8 解出来是同一个字，也认得出改过', (t) => {
  const { mem } = layout(t)
  big(mem, 1300, [leaveRow(5000, '前\uFFFD后')])
  list(mem)
  assert.ok(fs.existsSync(indexOf(mem)))
  const bytes = fs.readFileSync(file(mem))
  const at = bytes.lastIndexOf(Buffer.from([0xef, 0xbf, 0xbd]))
  assert.ok(at > 0)
  // EF BF BD（替换字符本身）换成等长的 F0 90 80（截断的四字节字符）：解出来都是 U+FFFD，原始字节不同
  const fd = fs.openSync(file(mem), 'r+')
  fs.writeSync(fd, Buffer.from([0xf0, 0x90, 0x80]), 0, 3, at)
  fs.closeSync(fd)
  assert.equal(fs.readFileSync(file(mem)).toString('utf8'), bytes.toString('utf8'), '解出来的字一样')
  const r = readsAll(mem, () => list(mem, { limit: 1 }))
  assert.equal(r.all, true, '原始字节变了，从头读')
  assert.equal(r.result.items[0].text, '前\uFFFD后')
})
