// 想象的抽屉（0.41）：文件大了以后——list 有上限、能翻页；按块逐行读（跨块的行、超长的行）；
// 体检报大小、超过提醒线只提醒不判失败。只用虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as imagined from '../packages/core/lib/imagined.js'
import { runDoctor, renderReport } from '../packages/core/lib/ops/doctor.js'
import { buildTools, parseArgs } from '../packages/core/bin/mcp.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const CLI = path.join(root, 'packages/core/bin/memory-cli.mjs')
const OWNER = 'local:owner'

function layout(t) {
  const data = tmpDir('whale-imagined-size-')
  t.after(() => safeRemove(data))
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  return { data, mem }
}
const file = (mem) => imagined.eventsFile(mem)
const list = (mem, opts = {}) => imagined.listImagined(mem, { chatKey: OWNER, ...opts })

// 直接造合格的行（比一条条 leaveImagined 快）：id 按序号排，正文由 textOf(i) 给
const rowId = (i) => 'imag_t' + String(i).padStart(6, '0')
const leaveRow = (i, text) => JSON.stringify({ id: rowId(i), at: '2026-12-01T10:00:00.000Z', day: '2026-12-01', imagined: true, act: 'leave', imagining: { text } })
const letgoRow = (i) => JSON.stringify({ id: rowId(i), at: '2026-12-02T10:00:00.000Z', day: '2026-12-02', imagined: true, act: 'letgo' })

test('list 默认只给最近 listDefault 条，页内按写下的先后；next 当 before 往前翻，翻完 more=false、next=null', (t) => {
  const { mem } = layout(t)
  const n = imagined.LIMITS.listDefault + 7
  fs.writeFileSync(file(mem), Array.from({ length: n }, (_, i) => leaveRow(i, '想象第 ' + i + ' 条')).join('\n') + '\n')
  const first = list(mem)
  assert.equal(first.ok, true)
  assert.equal(first.imagined, true)
  assert.equal(first.total, n)
  assert.equal(first.items.length, imagined.LIMITS.listDefault)
  assert.deepEqual(first.items.map((x) => x.id), Array.from({ length: imagined.LIMITS.listDefault }, (_, k) => rowId(7 + k)), '最近的那些，先后顺序')
  assert.equal(first.more, true)
  assert.equal(first.next, rowId(7))
  for (const item of first.items) assert.equal(item.imagined, true)
  const second = list(mem, { before: first.next })
  assert.deepEqual(second.items.map((x) => x.id), Array.from({ length: 7 }, (_, k) => rowId(k)))
  assert.equal(second.more, false)
  assert.equal(second.next, null)
  assert.equal(second.total, n, 'total 不随翻页变')
  assert.equal(second.items[3].text, '想象第 3 条')
})

test('limit 与 before：小页翻到底、正文不错位；放下的只在 all 里，游标可以是放下了的那条', (t) => {
  const { mem } = layout(t)
  const rows = []
  for (let i = 0; i < 10; i += 1) rows.push(leaveRow(i, '第 ' + i + ' 个以后'))
  rows.push(letgoRow(4), letgoRow(5))
  fs.writeFileSync(file(mem), rows.join('\n') + '\n')
  const seen = []
  let page = list(mem, { limit: 3 })
  assert.equal(page.total, 8)
  for (;;) {
    seen.unshift(...page.items.map((x) => x.text))
    if (!page.more) break
    page = list(mem, { limit: 3, before: page.next })
  }
  assert.deepEqual(seen, [0, 1, 2, 3, 6, 7, 8, 9].map((i) => '第 ' + i + ' 个以后'))
  const all = list(mem, { all: true, limit: 200 })
  assert.equal(all.total, 10)
  assert.deepEqual(all.items.filter((x) => x.status === 'letgo').map((x) => [x.id, x.letGoDay]), [[rowId(4), '2026-12-02'], [rowId(5), '2026-12-02']])
  // 游标是一条放下了的：不看放下的时候照样从它之前接着给
  assert.deepEqual(list(mem, { before: rowId(5) }).items.map((x) => x.id), [0, 1, 2, 3].map(rowId))
})

test('limit 不对、before 不认得：返回 ok:false，不读不写', (t) => {
  const { mem } = layout(t)
  assert.equal(imagined.leaveImagined(mem, { chatKey: OWNER, text: '等春天' }).ok, true)
  const before = fs.readFileSync(file(mem))
  for (const limit of [0, -1, 1.5, imagined.LIMITS.listMax + 1, '3', NaN, Infinity]) {
    const r = list(mem, { limit })
    assert.equal(r.ok, false, String(limit))
    assert.match(r.error, /limit/)
  }
  assert.equal(list(mem, { limit: imagined.LIMITS.listMax }).ok, true, '刚好到上限可以')
  assert.match(list(mem, { before: 'imag_nope' }).error, /没有这一条/)
  // 显式给了 before 却不是非空字符串：报错，不悄悄退回第一页，也不把数组转成字符串
  const id = list(mem).items[0].id
  for (const bad of [' ', '', [id], 0, {}]) assert.match(list(mem, { before: bad }).error || '', /before/, JSON.stringify(bad))
  // null 等于没给
  assert.equal(list(mem, { limit: null, before: null }).items[0].id, id)
  assert.equal(list(mem, { chatKey: 'group:1', limit: 0 }).ok, false)
  assert.deepEqual(fs.readFileSync(file(mem)), before)
})

test('行长上限不算行尾：刚好 lineBytes 的一行，LF、CRLF 都认', (t) => {
  const { mem } = layout(t)
  const base = leaveRow(0, '刚好到上限')
  const exact = base.slice(0, -1) + ' '.repeat(imagined.LIMITS.lineBytes - Buffer.byteLength(base)) + '}'
  assert.equal(Buffer.byteLength(exact), imagined.LIMITS.lineBytes)
  for (const eol of ['\n', '\r\n']) {
    fs.writeFileSync(file(mem), exact + eol + leaveRow(1, '下一条') + eol)
    assert.equal(imagined.badLines(mem), 0, JSON.stringify(eol))
    assert.deepEqual(list(mem).items.map((x) => x.text), ['刚好到上限', '下一条'])
  }
})

test('回读这一页时 readSync 一次读不满：接着读，不误报「抽屉变了」', (t) => {
  const { mem } = layout(t)
  fs.writeFileSync(file(mem), Array.from({ length: 3 }, (_, i) => leaveRow(i, '分几次才读得满的一条 ' + i)).join('\n') + '\n')
  const original = fs.readSync
  // imagined.js 用的是 fs 默认导出，这里换掉它的 readSync：每次最多给 7 个字节
  fs.readSync = (fd, buf, offset, length, position) => original(fd, buf, offset, Math.min(length, 7), position)
  try {
    assert.deepEqual(list(mem).items.map((x) => x.text), [0, 1, 2].map((i) => '分几次才读得满的一条 ' + i))
  } finally {
    fs.readSync = original
  }
})

test('按块读：超过一个读块（1 MB）的抽屉，跨块的多字节行原样读回；CRLF 行、末行没换行也认', (t) => {
  const { mem } = layout(t)
  // 每条 1000 个汉字（约 3 KB），500 条约 1.5 MB：多处行和字会落在块边界上
  const textOf = (i) => (String(i) + '灯海船').repeat(400).slice(0, imagined.LIMITS.text)
  const n = 500
  const body = Array.from({ length: n }, (_, i) => leaveRow(i, textOf(i)))
  fs.writeFileSync(file(mem), body.slice(0, 250).join('\r\n') + '\r\n' + body.slice(250).join('\n'))
  assert.ok(fs.statSync(file(mem)).size > 1024 * 1024)
  assert.equal(imagined.badLines(mem), 0)
  const got = []
  let page = list(mem, { limit: imagined.LIMITS.listMax })
  for (;;) {
    got.unshift(...page.items)
    if (!page.more) break
    page = list(mem, { limit: imagined.LIMITS.listMax, before: page.next })
  }
  assert.equal(got.length, n)
  for (let i = 0; i < n; i += 1) {
    assert.equal(got[i].id, rowId(i))
    assert.equal(got[i].text, textOf(i), 'row ' + i)
  }
  // 末行没换行时写一条：先补换行再追加，两行不粘
  const r = imagined.leaveImagined(mem, { chatKey: OWNER, text: '最后一条' })
  assert.equal(r.ok, true)
  assert.equal(imagined.badLines(mem), 0)
  assert.equal(list(mem, { limit: 1 }).items[0].text, '最后一条')
  // 重复写：同一句还开着是 noop，前面那一大堆里也能找到
  // 统一身份 ② 2.1：空操作只回 { ok, noop: true }，不交回原来那条的 id；改核文件没变
  const sizeBefore = fs.statSync(file(mem)).size
  assert.deepEqual(imagined.leaveImagined(mem, { chatKey: OWNER, text: textOf(17) }), { ok: true, noop: true })
  assert.equal(fs.statSync(file(mem)).size, sizeBefore)
})

test('超过 lineBytes 的一行算坏行、不攒进内存：整次不读不写，体检照样报个数', (t) => {
  const { mem } = layout(t)
  const huge = leaveRow(1, '超长').replace('"day":"2026-12-01"', '"day":"2026-12-01","pad":"' + 'x'.repeat(imagined.LIMITS.lineBytes) + '"')
  fs.writeFileSync(file(mem), leaveRow(0, '正常的一条') + '\n' + huge + '\n' + leaveRow(2, '又一条正常的') + '\n')
  assert.equal(imagined.badLines(mem), 1)
  const before = fs.readFileSync(file(mem))
  assert.equal(list(mem).code, 'DRAWER_HAS_BAD_LINES')
  assert.equal(imagined.leaveImagined(mem, { chatKey: OWNER, text: '写不进去' }).code, 'DRAWER_HAS_BAD_LINES')
  assert.deepEqual(fs.readFileSync(file(mem)), before)
  const bad = runDoctor(mem).checks.find((c) => c.name === '坏行')
  assert.equal(bad.ok, false)
  assert.match(bad.detail, /imagined-events\.jsonl 1 行认不出来/)
})

test('体检：抽屉文件超过 warnBytes 只提醒（notices、人读版「提醒：」），不判失败、不给内容；没超过不提', (t) => {
  const { mem } = layout(t)
  fs.writeFileSync(file(mem), leaveRow(0, '金丝雀：北岬的灯') + '\n')
  const small = runDoctor(mem)
  assert.deepEqual(small.notices, [])
  assert.equal(small.ok, true, JSON.stringify(small.checks))
  // 撑大到提醒线以上：后面补只有空格的行（每行 1 KB；空白行跳过，抽屉照样认得、没有坏行）
  const blank = Buffer.alloc(1024, 0x20)
  blank[1023] = 0x0a
  fs.appendFileSync(file(mem), Buffer.concat(Array.from({ length: imagined.LIMITS.warnBytes / 1024 }, () => blank)))
  fs.appendFileSync(file(mem), '\n' + leaveRow(1, '金丝雀：南湾的船') + '\n')
  assert.equal(imagined.badLines(mem), 0)
  assert.equal(imagined.drawerBytes(mem), fs.statSync(file(mem)).size)
  const big = runDoctor(mem)
  assert.equal(big.ok, true, '提醒不算没通过：' + JSON.stringify(big.checks))
  assert.equal(big.checks.length, 8, '抽屉提醒不新开检查项；身份诊断另有一项')
  assert.equal(big.notices.length, 1)
  assert.match(big.notices[0], new RegExp('imagined-events\\.jsonl 已经 64\\.0 MB（' + imagined.drawerBytes(mem) + ' 字节），超过提醒线 64\\.0 MB'))
  for (const c of big.checks) assert.doesNotMatch(c.detail, /提醒/, '提醒不进各项的说明：' + c.name)
  const text = renderReport(big)
  assert.equal(text.split('提醒：imagined-events.jsonl 已经').length - 1, 1, '人读版只打一遍')
  assert.doesNotMatch(JSON.stringify(big) + text, /金丝雀/, '只给大小，不给内容')
  assert.equal(imagined.drawerBytes(path.join(mem, 'nope')), 0, '没有文件是 0')
})

test('CLI：list --limit / --before 翻页，--limit 不是整数时照样只出 JSON 的 ok:false；能力自检报大小', (t) => {
  const { data, mem } = layout(t)
  fs.writeFileSync(file(mem), Array.from({ length: 5 }, (_, i) => leaveRow(i, '以后 ' + i)).join('\n') + '\n')
  const run = (...args) => spawnSync(process.execPath, [CLI, ...args, '--data', data], { encoding: 'utf8' })
  const a = run('imagined', 'list', '--chat', OWNER, '--limit', '2')
  assert.equal(a.status, 0, a.stderr)
  const pa = JSON.parse(a.stdout)
  assert.deepEqual([pa.items.map((x) => x.id), pa.total, pa.more, pa.next], [[rowId(3), rowId(4)], 5, true, rowId(3)])
  const b = JSON.parse(run('imagined', 'list', '--chat', OWNER, '--limit', '2', '--before', pa.next).stdout)
  assert.deepEqual(b.items.map((x) => x.id), [rowId(1), rowId(2)])
  for (const bad of ['abc', '0', '2.5']) {
    const r = run('imagined', 'list', '--chat', OWNER, '--limit', bad)
    assert.equal(r.status, 1)
    assert.equal(JSON.parse(r.stdout).ok, false, r.stdout)
  }
  const doc = JSON.parse(run('doctor').stdout).checks.find((c) => c.name === '想象抽屉可解析')
  assert.deepEqual([doc.ok, doc.detail], [true, '没有认不出的行；文件 0.0 MB'])
})

test('MCP：打开的抽屉 list 收 limit / before，关着的一版仍然不收参数', async (t) => {
  const { data, mem } = layout(t)
  fs.writeFileSync(file(mem), Array.from({ length: 4 }, (_, i) => leaveRow(i, '以后 ' + i)).join('\n') + '\n')
  const on = buildTools(parseArgs(['--data', data, '--owner', 'true', '--imagined', 'true'])).find((x) => x.name === 'memory_imagined')
  const props = on.inputSchema.properties
  assert.equal(props.limit.type, 'integer')
  assert.equal(props.limit.maximum, imagined.LIMITS.listMax)
  assert.equal(props.before.type, 'string')
  const r = await on.run({ action: 'list', limit: 3 })
  assert.deepEqual([r.items.map((x) => x.id), r.more, r.next], [[1, 2, 3].map(rowId), true, rowId(1)])
  const r2 = await on.run({ action: 'list', limit: 3, before: r.next })
  assert.deepEqual(r2.items.map((x) => x.id), [rowId(0)])
  const off = buildTools(parseArgs(['--data', data])).find((x) => x.name === 'memory_imagined')
  assert.deepEqual(Object.keys(off.inputSchema?.properties || {}), [])
})
