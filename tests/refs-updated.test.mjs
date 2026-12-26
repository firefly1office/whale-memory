// 依据后来有更新：一条回想写下之后，它引用的那件又添了后记，读的时候要看得出来。
// 只报事实，不改正文；看不见的、那天之后的，一点痕迹都不留。数据全是虚构的。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import { renderBook } from '../packages/core/lib/book.js'
import { searchMemory } from '../packages/core/lib/memory-search.js'
import { renderHitsForContext } from '../packages/core/lib/context-budget.js'
import { notesSince } from '../packages/core/lib/refs-updated.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const at = (day, hour = 10) => `2026-11-${String(day).padStart(2, '0')}T${String(hour).padStart(2, '0')}:00:00.000Z`
const rec = (id, text, when, { refs, later = [], ...then } = {}) => ({
  id, at: when, day: when.slice(0, 10), author: 'self', source: 'own-time', kind: '其它', weight: 'normal',
  then: { text, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: null, ...(refs ? { refs } : {}), ...then },
  later, status: 'kept'
})
const note = (id, when, thought, more = {}) => ({ id, at: when, day: when.slice(0, 10), thought, reason: '', ...more })
const put = (dir, name, rows) => { fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, name), rows.map((r) => JSON.stringify(r)).join('\n') + '\n') }
const FULL = { includeSealed: true, reason: 'test:refs-updated' }
const collect = async (it) => { const out = []; for await (const row of it) out.push(row); return out }

// 第 1 天约好去灯塔；第 2 天据此空出周五；第 3、4 天回头看第 1 天那件
function store(t, { records, notes, seals } = {}) {
  const dir = tmpDir('whale-refs-updated-')
  t.after(() => safeRemove(dir))
  put(dir, 'self-experience.jsonl', records || [
    rec('exp_src', '他说周五一起去看灯塔', at(1), { thought: '他答应了' }),
    rec('exp_cite', '我把周五空出来，准备去灯塔', at(2), { thought: '因为他答应了', refs: ['exp_src'] }),
    rec('exp_plain', '灯塔的门票要提前买', at(2, 12))
  ])
  put(dir, 'later-events.jsonl', notes || [
    note('exp_src', at(1, 12), '有点期待'),
    note('exp_src', at(3), '是我听错了，他说的是下周五'),
    note('exp_src', at(4), '下周五也行')
  ])
  if (seals) put(dir, 'seal-events.jsonl', seals)
  return dir
}
const search = (dir, opts = {}) => searchMemory(dir, '周五灯塔', { allows: () => true, ...opts })
const recordOf = (res, id) => res.items.flatMap((item) => item.records).find((r) => r.id === id)
const MARK = /依据后来有更新|What it was based on has newer notes/

test('写下之后才添的后记算进去，写下之前就有的不算；正文和引用一个字不变', (t) => {
  const dir = store(t)
  const row = exp.currentView(dir, 'exp_cite')
  assert.deepEqual(row.refsInfo, [{ id: 'exp_src', day: '2026-11-01', text: '他说周五一起去看灯塔', laterSince: { count: 2, at: at(4), day: '2026-11-04' } }])
  assert.deepEqual(row.then.refs, ['exp_src'])
  assert.equal(row.then.thought, '因为他答应了')
  const text = exp.renderTwoPart(row)
  assert.match(text, /\n- 依据后来有更新：2026-11-01「他说周五一起去看灯塔」，在这条写下之后又添了 2 条后记（最近一条 2026-11-04）\n/)
  assert.ok(text.indexOf('【现在】') < text.indexOf('依据后来有更新'), '写在「现在」那段，不混进「当时」')
  assert.match(exp.renderTwoPart(row, { lang: 'en' }), /\n- What it was based on has newer notes: .* got 2 later notes after this was written \(latest 2026-11-04\)\n/)
  assert.match(renderBook(dir), /\n- 依据后来有更新：2026-11-01「他说周五一起去看灯塔」，在这条写下之后又添了 2 条后记（最近一条 2026-11-04）\n/)
})

test('没有新后记的、没引用谁的、被引用的那条自己，都不带', (t) => {
  const dir = store(t, { notes: [note('exp_src', at(1, 12), '有点期待'), note('exp_src', at(2), '跟写下同一刻'), note('exp_cite', at(5), '自己后来想的')] })
  for (const row of exp.loadAll(dir)) {
    assert.doesNotMatch(JSON.stringify(row), /laterSince/)
    assert.doesNotMatch(exp.renderTwoPart(row), MARK)
  }
  assert.doesNotMatch(renderBook(dir), MARK)
  assert.doesNotMatch(JSON.stringify(search(dir)), /refsUpdated|依据后来有更新/)
  const other = store(t)
  assert.doesNotMatch(JSON.stringify(exp.currentView(other, 'exp_src')), /laterSince/, 'citedBy 那一头不带')
})

test('翻回那天：那之后才添的后记不算', (t) => {
  const dir = store(t)
  assert.equal(exp.currentView(dir, 'exp_cite', { asOf: at(2, 20) }).refsInfo[0].laterSince, undefined)
  assert.deepEqual(exp.currentView(dir, 'exp_cite', { asOf: at(3, 20) }).refsInfo[0].laterSince, { count: 1, at: at(3), day: '2026-11-03' })
  assert.doesNotMatch(renderBook(dir, { asOf: at(2, 20) }), MARK)
  assert.doesNotMatch(search(dir, { asOf: at(2, 20) }).text, MARK)
  assert.match(search(dir, { asOf: at(3, 20) }).text, /添了 1 条后记/)
})

test('被引用的那件封存了：不露它后来有没有更新', (t) => {
  const dir = store(t, { seals: [{ id: 'exp_src', at: at(5), day: '2026-11-05', action: 'seal', note: '' }] })
  for (const row of [exp.currentView(dir, 'exp_cite'), exp.currentView(dir, 'exp_cite', FULL)]) {
    assert.doesNotMatch(JSON.stringify(row), /laterSince/)
    assert.doesNotMatch(exp.renderTwoPart(row, { includeSealed: true }), MARK)
  }
  assert.doesNotMatch(renderBook(dir), MARK)
  assert.doesNotMatch(renderBook(dir, FULL), MARK)
  const res = search(dir)
  assert.equal(recordOf(res, 'exp_cite'), undefined)
  assert.doesNotMatch(JSON.stringify(res), /exp_src|refsUpdated/)
})

test('memory_search：文字和结构里都有，中英文都有；宿主不放行来源时，引用它的那条也不出现', (t) => {
  const dir = store(t)
  const zh = search(dir)
  assert.deepEqual(recordOf(zh, 'exp_cite').refsUpdated, [{ id: 'exp_src', count: 2, latest: at(4) }])
  assert.equal(recordOf(zh, 'exp_src').refsUpdated, undefined)
  assert.equal('refsUpdated' in recordOf(zh, 'exp_plain'), false)
  assert.match(zh.text, /\n  依据后来有更新：exp_src 在这条写下之后又添了 2 条后记（最近一条 2026-11-04 10:00 UTC）/)
  assert.match(search(dir, { lang: 'en' }).text, /\n  What it was based on has newer notes: exp_src got 2 later notes after this was written \(latest 2026-11-04 10:00 UTC\)/)
  const blocked = search(dir, { allows: (row) => row.id !== 'exp_src' })
  assert.doesNotMatch(JSON.stringify(blocked), /exp_src|refsUpdated/)
})

test('memory_search：交不出去的后记（只有想象）不数进去，不让人去找一条看不到的后记', (t) => {
  const only = store(t, { notes: [note('exp_src', at(3), '（想象）他其实在灯塔等我')] })
  assert.doesNotMatch(JSON.stringify(search(only)), /refsUpdated|依据后来有更新/)
  const mixed = store(t, { notes: [note('exp_src', at(3), '是我听错了'), note('exp_src', at(4), '（想象）他其实在灯塔等我')] })
  assert.deepEqual(recordOf(search(mixed), 'exp_cite').refsUpdated, [{ id: 'exp_src', count: 1, latest: at(3) }])
})

test('memory_search：这一行只用剩下的字数，不挤掉原文，不影响名次和分数；附在组后面的记录也带', (t) => {
  const long = '灯塔周五' + '很长的一段话。'.repeat(60)
  const dir = store(t, { records: [
    rec('exp_src', '他说周五一起去看灯塔', at(1)),
    ...Array.from({ length: 12 }, (_, i) => rec('exp_c' + i, long + i, at(2, i + 1), { refs: ['exp_src'] }))
  ] })
  const bare = store(t, { records: fs.readFileSync(path.join(dir, 'self-experience.jsonl'), 'utf8').trim().split('\n').map((l) => JSON.parse(l)), notes: [note('exp_src', at(1, 12), '有点期待'), note('exp_src', at(1, 13), '是我听错了，他说的是下周五'), note('exp_src', at(1, 14), '下周五也行')] })
  let marked = 0
  let left = 0
  const originals = (res) => res.items.map(({ records, omitted }) => [records.map((r) => [r.id, r.fields.filter((f) => !f.kind.startsWith('later')), r.truncated]), omitted])
  for (let maxChars = 2000; maxChars < 7000; maxChars += 37) for (const lang of ['zh', 'en']) {
    const res = search(dir, { maxChars, lang })
    assert.ok([...res.text].length <= maxChars, `${lang} ${maxChars}`)
    if (MARK.test(res.text)) marked++
    if (res.items.some((item) => item.records.some((r) => r.refsUpdated)) && !MARK.test(res.text)) left++
    assert.deepEqual(originals(res), originals(search(bare, { maxChars, lang })), `${lang} ${maxChars} 原文一条不少`)
  }
  assert.ok(marked > 200)
  assert.ok(left > 0, '放不下的时候，结构里还有')
  const shape = (res) => res.items.map(({ rank, score }) => [rank, score])
  assert.deepEqual(shape(search(dir, { maxChars: null })), shape(search(bare, { maxChars: null })))
  const linked = searchMemory(store(t, { records: [
    rec('exp_src', '他说周五一起去看灯塔', at(1)),
    rec('exp_cite', '于是把安排空了出来', at(2), { refs: ['exp_src'] })
  ] }), '周五灯塔', { allows: () => true })
  assert.deepEqual(linked.items[0].after[0].refsUpdated, [{ id: 'exp_src', count: 2, latest: at(4) }])
})

test('renderHitsForContext：提示只用剩下的字数，节选不缩短、后面的记录不少', (t) => {
  const dir = store(t, { records: [
    rec('exp_src', '他说周五一起去看灯塔', at(1)),
    ...[2, 3].map((d) => rec('exp_c' + d, '灯塔周五' + '很长的一段话。'.repeat(40), at(2, d), { refs: ['exp_src'] }))
  ] })
  const hits = exp.loadAll(dir).filter((r) => r.id !== 'exp_src')
  const bare = hits.map((r) => ({ ...r, refsInfo: r.refsInfo.map(({ laterSince, ...p }) => p) }))
  const counts = new Set()
  for (let budgetChars = 200; budgetChars < 1300; budgetChars += 13) {
    const opts = { query: '周五灯塔', budgetChars, excerptChars: 300 }
    const got = renderHitsForContext(hits, opts)
    const want = renderHitsForContext(bare, opts)
    assert.ok(got.text.length <= budgetChars)
    assert.equal(got.text.replace(/\n- 依据后来有更新：[^\n]*/g, ''), want.text)
    assert.deepEqual([got.included, got.omitted], [want.included, want.omitted])
    counts.add((got.text.match(/依据后来有更新/g) || []).length)
  }
  assert.deepEqual([...counts].sort(), [0, 1, 2])
})

test('几条读路径逐字段相同：loadAll / iterate / page，行内后记、旧格式、重复 id、引用自己都在内', async (t) => {
  const dir = store(t, { records: [
    { at: '2026-11-01T08:00:00.000Z', text: '旧格式的一行（没有 id）', thought: '' },
    rec('exp_src', '他说周五一起去看灯塔', at(1), { later: [{ at: at(5), thought: '行内的后记，没写 day' }] }),
    rec('exp_cite', '我把周五空出来', at(2), { refs: ['exp_src', 'exp_gone', 'exp_legacy_202611010800'] }),
    rec('exp_cite', '同一个 id 又写了一遍', at(3, 12), { refs: ['exp_src'] }),
    rec('exp_self', '引用了自己', at(2), { refs: ['exp_self'], later: [{ at: at(6), thought: '后来' }] }),
    { ...rec('exp_noat', '没有时间', at(2), { refs: ['exp_src'] }), at: '' }
  ] })
  const legacy = exp.loadAll(dir).find((r) => r.legacy)
  fs.appendFileSync(path.join(dir, 'later-events.jsonl'), JSON.stringify(note(legacy.id, at(7), '旧的那条也有后记')) + '\n' + JSON.stringify(note('exp_legacy_202611010800', at(8), '按旧编号记的后记')) + '\n')
  for (const view of [{}, FULL, { asOf: at(3, 20) }, { asOf: at(3, 20), ...FULL }]) {
    const all = exp.loadAll(dir, view)
    assert.deepEqual(await collect(exp.iterate(dir, view)), all)
    const paged = []
    for (let after = null; ;) { const p = await exp.page(dir, { limit: 2, after, ...view }); paged.push(...p.rows); if (!p.hasMore) break; after = p.next }
    assert.deepEqual(paged, all)
  }
  const [first, second] = exp.loadAll(dir).filter((r) => r.id === 'exp_cite')
  assert.deepEqual(first.refsInfo.map((p) => p.laterSince?.count), [3, undefined, 2])
  assert.deepEqual(first.refsInfo[0].laterSince, { count: 3, at: at(5), day: '2026-11-05' })
  assert.equal(second.refsInfo[0].laterSince.count, 2, '按各自写下的时间数')
  assert.equal(exp.currentView(dir, 'exp_self').refsInfo[0].laterSince, undefined)
  assert.equal(exp.currentView(dir, 'exp_noat').refsInfo[0].laterSince, undefined)
})

test('时间按真实先后比，不按字面；时间相同取靠后的；读不出时间的不算', () => {
  const notes = [{ at: '2026-11-02T09:30:00+08:00' }, { at: '2026-11-02T03:00:00Z', n: 1 }, { at: '2026-11-02T03:00:00Z', n: 2 }, { at: '昨天' }, null, {}]
  assert.deepEqual(notesSince(notes, '2026-11-02T02:00:00Z'), { count: 2, last: notes[2] })
  assert.equal(notesSince(notes, '2026-11-02T03:00:00Z'), null)
  assert.equal(notesSince(notes, '不知道'), null)
  assert.equal(notesSince(undefined, at(1)), null)
})

test('命令行和 MCP 的 read：不点名也看得到 refsUpdated，没有更新的不带这个键', (t) => {
  const data = tmpDir('whale-refs-cli-')
  t.after(() => safeRemove(data))
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(path.dirname(mem), { recursive: true })
  copyTree(store(t), mem)
  const want = [{ id: 'exp_src', count: 2, latest: at(4) }]
  const check = (items, name) => {
    assert.deepEqual(items.find((r) => r.id === 'exp_cite').refsUpdated, want, name)
    assert.equal('refsUpdated' in items.find((r) => r.id === 'exp_plain'), false, name)
  }
  for (const script of ['packages/core/bin/memory-cli.mjs', 'examples/dsh-plugin/dsh-whale-memory/skills/whale-memory/scripts/memory-cli.mjs']) {
    const res = spawnSync(process.execPath, [path.join(root, script), 'read', '--data', data], { encoding: 'utf8' })
    check(JSON.parse(res.stdout).items, script)
  }
  const call = { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_read', arguments: {} } }
  const res = spawnSync(process.execPath, [path.join(root, 'packages/core/bin/mcp.mjs'), '--data', data], { encoding: 'utf8', input: JSON.stringify(call) + '\n' })
  const line = res.stdout.trim().split('\n').map((l) => JSON.parse(l)).find((m) => m.id === 1)
  check(JSON.parse(line.result.content[0].text).items, 'mcp')
})
