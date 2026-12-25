// 中文 searchMemory 附块「比这组晚、跟这组相连」（设计 v1.0 第十节）。语料全是虚构的。
// 写法：查询只命中「锚点那一组」，目标记录不含查询词，所以目标不在前 limit 组里，是候选目标。
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'

import { LATER_K, searchRows } from '../packages/core/lib/search-core.js'
import { FUNCTION_CHARS } from '../packages/core/lib/search-tokens.js'
import { budgetCases } from './fixtures/search-budget-corpus.mjs'
import { LATER_TITLE, laterCases, stripLater, wording } from './fixtures/search-later-corpus.mjs'

const BASE = Date.UTC(2026, 2, 1)
const at = (min) => new Date(BASE + min * 60000).toISOString()
// min 为 null：没有时间
function row(id, text, min, { episode, speaker, turn, refs, extra } = {}) {
  const state = {}
  if (episode) state.episode = episode
  if (speaker) state.speaker = speaker
  if (turn) state.turn = turn
  const out = { id, source: 'test', then: { text, state }, ...extra }
  if (min !== null && min !== undefined) out.at = at(min)
  if (refs) out.then.refs = refs
  return out
}
const on = (rows, query, options = {}) => searchRows(rows, query, { limit: 10, later: true, ...options })
const off = (rows, query, options = {}) => searchRows(rows, query, { limit: 10, ...options })
const afterIds = (result) => result.items.flatMap((item) => (item.after || []).map((entry) => entry.id))
const afterOf = (result, id) => result.items.find((item) => item.records.some((r) => r.id === id))?.after || []
const pad = (n) => '的'.repeat(n)

// 锚点：A1 在 0 分钟，「周老师」只在它里面
const anchor = (extra = '') => row('A1', '周老师' + extra, 0)

// ---------------------------------------------------------------- 单元：片段
test('片段：三个互相重叠的数字窗只算 1 个弱片段，不够连', () => {
  const rows = [anchor('住房间117'), row('B1', '117号信箱', 100)]
  assert.deepEqual(afterIds(on(rows, '周老师')), [])
})

test('片段：二字片段加数字片段是 2 个弱片段，能连；单独一个二字片段不连', () => {
  const two = on([anchor('的车位117'), row('B1', '车位和117号', 100)], '周老师')
  assert.deepEqual(afterIds(two), ['B1'])
  assert.equal(two.items[0].after[0].via, 'words')
  assert.deepEqual(afterIds(on([anchor('和小王'), row('B1', '小王又来了', 100)], '周老师')), [])
})

test('片段：强的三字窗（不含数字、不含虚字）一个就够，三个窗并成一个片段', () => {
  const rows = [anchor('教钢琴课'), row('B1', '钢琴课换教室', 100)]
  const result = on(rows, '周老师')
  assert.deepEqual(afterIds(result), ['B1'])
  // 钢琴、琴课、钢琴课三个窗互相重叠 → 一个强片段
  assert.equal(result.items[0].after[0].linkedFrom, 'A1')
})

test('片段：含虚字的三字窗只算弱；「吉他课」含「他」（FUNCTION_CHARS 里有），按规则是弱——设计示例与规则冲突，见 HANDOFF', () => {
  assert.ok(FUNCTION_CHARS.has('他'))
  assert.deepEqual(afterIds(on([anchor('教吉他课'), row('B1', '吉他课换教室', 100)], '周老师')), [])
  // 车停在 含「在」：重叠窗并成 1 个弱片段，不连
  assert.deepEqual(afterIds(on([anchor('把车停在门口'), row('B1', '公交车停在站台', 100)], '周老师')), [])
})

test('片段：含数字的三字窗是弱；全角数字也按 \\p{Nd} 算，汉字数字不算数字', () => {
  // 汉字数字：一二三 的窗是强（三字窗，不含数字、不含虚字）
  assert.deepEqual(afterIds(on([anchor('住一二三号'), row('B1', '一二三栋', 100)], '周老师')), ['B1'])
  // 全角 １１７ 是 Nd：只是弱片段
  assert.deepEqual(afterIds(on([anchor('住１１７室'), row('B1', '１１７号', 100)], '周老师')), [])
})

test('片段：同一个词在锚点里出现几次，只算一个片段', () => {
  // 车位 在锚点里出现两次 → 两个位置，所含词元相同，只算 1 个弱片段，不够
  assert.deepEqual(afterIds(on([anchor('的车位，还有车位'), row('B1', '车位在哪', 100)], '周老师')), [])
})

test('片段：拉丁原词两边相同算强，只有词干相同算弱', () => {
  const strong = on([anchor('买了iPhone'), row('B1', 'iPhone 降价了', 100)], '周老师')
  assert.deepEqual(afterIds(strong), ['B1'])
  // 大小写不同，原词键一样
  assert.deepEqual(afterIds(on([anchor('买了iPhone'), row('B1', 'iphone 降价了', 100)], '周老师')), ['B1'])
  // running 对 run：词干键相同、原词键不同 → 弱，一个不够
  assert.deepEqual(afterIds(on([anchor('每天 running'), row('B1', 'run 一下', 100)], '周老师')), [])
  assert.deepEqual(afterIds(on([anchor('每天 run'), row('B1', 'running 一下', 100)], '周老师')), [])
})

test('df：只数 df ≤ K 的词元；刚好 K 组含它时连，多一组全不连', () => {
  const build = (total) => {
    const rows = [anchor('教钢琴课')]
    for (let i = 1; i < total; i++) rows.push(row('B' + i, '钢琴课第' + i + '次', 100 + i))
    return rows
  }
  assert.equal(afterIds(on(build(LATER_K), '周老师')).length, 2, '最多 2 条')
  assert.deepEqual(afterIds(on(build(LATER_K + 1), '周老师')), [])
})

// ---------------------------------------------------------------- 单元：方向
test('方向：必须严格晚于这组交出的全部有时间的记录；同刻不连；没有时间不连', () => {
  assert.deepEqual(afterIds(on([anchor('教钢琴课'), row('E1', '钢琴课同刻', 0)], '周老师')), [], '同刻')
  assert.deepEqual(afterIds(on([anchor('教钢琴课'), row('E2', '钢琴课更早', -10)], '周老师')), [], '更早')
  assert.deepEqual(afterIds(on([anchor('教钢琴课'), row('E3', '钢琴课没时间', null)], '周老师')), [], '没有时间')
  assert.deepEqual(afterIds(on([anchor('教钢琴课'), row('L1', '钢琴课后来', 1)], '周老师')), ['L1'], '严格晚')
  // 两个锚点：同刻只对着第二组（它的下界是 50）也不连，即使对第一组（下界 0）来说它更晚
  const two = [row('A1', '周老师', 0), row('B1', '陈师傅教钢琴课', 50), row('E1', '钢琴课同刻', 50)]
  assert.deepEqual(afterIds(on(two, '周老师 陈师傅')), [], '同刻（第二组）')
})

test('方向：下界是这组交出的全部有时间的记录里最晚的（含没命中的、assistant 的）', () => {
  const rows = [
    row('A1', '周老师教钢琴课', 10, { episode: 'e1', speaker: 'user', turn: 't000' }),
    row('A2', '好的我记下了', 30, { episode: 'e1', speaker: 'assistant', turn: 't001' }),
    row('M1', '钢琴课记在这', 20), row('M2', '钢琴课记在那', 40)
  ]
  const result = on(rows, '周老师')
  // 下界 30：20 的 M1 不连，40 的 M2 连
  assert.deepEqual(afterIds(result), ['M2'])
  assert.equal(result.items[0].records.length, 2)
})

test('目标：assistant 记录不当目标；前 limit 组里的记录不当目标', () => {
  const rows = [anchor('教钢琴课'),
    row('U1', '问', 50, { episode: 'e9', speaker: 'user', turn: 't000' }),
    row('S1', '钢琴课的答复', 51, { episode: 'e9', speaker: 'assistant', turn: 't001' })]
  assert.deepEqual(afterIds(on(rows, '周老师')), [])
  // 另一组也命中查询：它在前 limit 组里，归它自己
  const both = [anchor('教钢琴课'), row('P1', '周老师的钢琴课换了', 100)]
  assert.deepEqual(afterIds(on(both, '周老师')), [])
  // limit 1：P1 那一组掉出前 limit 组，变成候选目标
  assert.deepEqual(afterIds(on(both, '周老师', { limit: 1 })), ['P1'])
})

// ---------------------------------------------------------------- 单元：引用相连
test('引用相连：没有共同字词也能连，via 是 refs，linkedFrom 是被引的那条', () => {
  const rows = [anchor(), row('X1', '完全无关的新说法', 100, { refs: ['A1'] })]
  const result = on(rows, '周老师')
  assert.deepEqual(result.items[0].after, [{ id: 'X1', when: at(100), via: 'refs', linkedFrom: 'A1', fields: [{ kind: 'text', text: '完全无关的新说法' }] }])
  assert.ok(result.text.includes('（X1｜引用了这组的记录）'))
})

test('有效被引：批外 id、formerId、没有时间的、晚于 h 的、不在已交出的组里的，都不算', () => {
  const rows = [
    row('A1', '周老师', 10, { extra: { formerId: 'oldA' } }),
    row('N1', '没时间的被引', null, { episode: 'e1' }),
    row('Z1', '别的组', 5),
    row('X1', '引批外', 100, { refs: ['ghost'] }),
    row('X2', '引旧 id', 100, { refs: ['oldA'] }),
    row('X3', '引没有时间的', 100, { refs: ['N1'] }),
    row('X4', '引不在已交出的组里的', 100, { refs: ['Z1'] }),
    row('X5', '晚于自己的被引', 8, { refs: ['A1'] }),
    row('X6', '引了字符串之外的', 100, { refs: [7, null, { id: 'A1' }] })
  ]
  assert.deepEqual(afterIds(on(rows, '周老师')), [])
  // 阳性对照：同一批里换成正常的 id 就连
  assert.deepEqual(afterIds(on([...rows, row('X7', '正常引用', 100, { refs: ['A1'] })], '周老师')), ['X7'])
})

test('有效被引：被引行在 omitted 里但有时间，算；时间不晚于被引行不算', () => {
  const rows = [
    row('G1', '周老师', 10, { episode: 'e1', speaker: 'user', turn: 't000' }),
    row('G2', '一段很长的补充' + pad(3000), 20, { episode: 'e1' }),
    row('X1', '后来想起', 30, { refs: ['G2'] }),
    row('X2', '早于被引行', 15, { refs: ['G2'] })
  ]
  const result = on(rows, '周老师', { maxChars: 2000 })
  assert.deepEqual(result.items[0].omitted, ['G2'])
  assert.deepEqual(afterIds(result), ['X1'])
  assert.equal(result.items[0].after[0].linkedFrom, 'G2')
})

test('引用相连全局优先：一条记录引用了 A 组，也跟 B 组字面相连，只归 A 组', () => {
  const rows = [row('A1', '周老师', 0), row('B1', '陈师傅教钢琴课', 5),
    row('X1', '钢琴课的后话', 100, { refs: ['A1'] })]
  const result = on(rows, '周老师 陈师傅')
  assert.deepEqual(afterOf(result, 'A1').map((a) => a.id), ['X1'])
  assert.deepEqual(afterOf(result, 'B1').map((a) => a.id), [])
})

test('引用了几组：归被引记录最晚的那一组；再同归名次靠前的组', () => {
  const rows = [row('A1', '周老师', 0), row('B1', '陈师傅', 40), row('C1', '陈师傅', 40),
    row('X1', '后话', 100, { refs: ['A1', 'B1'] }),
    row('X2', '再后话', 110, { refs: ['B1', 'C1'] })]
  const result = on(rows, '周老师 陈师傅')
  assert.deepEqual(afterOf(result, 'A1').map((a) => a.id), [])
  assert.deepEqual(afterOf(result, 'B1').map((a) => a.id), ['X1', 'X2'])
  assert.deepEqual(afterOf(result, 'C1').map((a) => a.id), [])
})

// ---------------------------------------------------------------- 单元：第一条、第二条
test('第一条：引用相连里最晚的；第二条：其余相连里时间最晚的', () => {
  const rows = [anchor('教钢琴课'),
    row('W1', '钢琴课一', 50), row('W2', '钢琴课二', 200),
    row('R1', '想起来了', 80, { refs: ['A1'] })]
  const result = on(rows, '周老师')
  const after = result.items[0].after
  // 第一条 R1（引用）；第二条是其余里最晚的 W2；按时间排：R1 在前，W2 在后
  assert.deepEqual(after.map((a) => [a.id, a.via]), [['R1', 'refs'], ['W2', 'words']])
})

test('第一条：没有引用时按强片段多、弱片段多、时间晚、文件序靠后；每组最多 2 条', () => {
  // S1 一个强片段；S2 两个强片段（钢琴课、星巴克）；W 只有两个弱片段
  const rows = [anchor('教钢琴课，在星巴克，车位117'),
    row('S1', '钢琴课', 300), row('S2', '钢琴课和星巴克', 100), row('W', '车位和117号', 200)]
  const result = on(rows, '周老师')
  assert.equal(result.items[0].after.length, 2)
  // 第一条 S2（强 2）；第二条是其余里最晚的 S1(300)
  assert.deepEqual(result.items[0].after.map((a) => a.id), ['S2', 'S1'])
})

test('平手：同强弱同时间取文件序靠后的；同刻的附块在输出里按文件序', () => {
  const rows = [anchor('教钢琴课'), row('S1', '钢琴课甲', 100), row('S2', '钢琴课乙', 100), row('S3', '钢琴课丙', 100)]
  const result = on(rows, '周老师')
  // 第一条 S3，第二条在其余里取时间最晚、同时间文件序靠后的 S2；输出按时间同刻文件序：S2 在 S3 前
  assert.deepEqual(result.items[0].after.map((a) => a.id), ['S2', 'S3'])
})

test('一条记录最多挂一次：先挂给名次靠前的组', () => {
  const rows = [row('A1', '周老师教钢琴课', 0), row('B1', '陈师傅教钢琴课', 5), row('T1', '钢琴课的后话', 100)]
  const result = on(rows, '周老师 陈师傅')
  const owners = result.items.filter((item) => item.after).map((item) => item.rank)
  assert.equal(owners.length, 1)
  assert.equal(owners[0], 1)
})

// ---------------------------------------------------------------- 输出
test('输出：没有附块的组没有 after 键，没有附块时渲染逐字不变；after 跟 text 同序', () => {
  const none = on([anchor('教钢琴课'), row('Z', '无关的话', 100)], '周老师')
  assert.ok(none.items.every((item) => !Object.hasOwn(item, 'after')))
  assert.ok(!none.text.includes(LATER_TITLE))
  const rows = [row('A1', '周老师教钢琴课', 0), row('B1', '陈师傅教星巴克', 5),
    row('T1', '钢琴课后话', 100), row('T2', '星巴克后话', 90), row('T3', '钢琴课再后话', 200)]
  const result = on(rows, '周老师 陈师傅')
  const order = result.items.flatMap((item) => (item.after || []).map((a) => a.id))
  const positions = order.map((id) => result.text.indexOf('（' + id + '｜'))
  assert.ok(positions.every((p) => p > 0))
  assert.deepEqual([...positions].sort((a, b) => a - b), positions, 'after 跟 text 同序')
  for (const item of result.items) for (const entry of item.after || []) {
    assert.deepEqual(Object.keys(entry), ['id', 'when', 'via', 'linkedFrom', 'fields'])
    assert.ok(['words', 'refs'].includes(entry.via))
  }
})

test('措辞：附块的标题和标签里没有设计列出的那几个词', () => {
  const result = on([row('A1', '周老师教钢琴课', 0), row('X1', '后话', 100, { refs: ['A1'] }), row('T1', '钢琴课后话', 200)], '周老师')
  const start = result.text.indexOf(LATER_TITLE)
  assert.ok(start > 0)
  const block = result.text.slice(start, result.text.indexOf('这些是按字面找到的原文'))
  const stripped = block.replace(/当时写的：[^\n]*/g, '')
  for (const word of wording) assert.ok(!stripped.includes(word), word)
})

// ---------------------------------------------------------------- 默认关、参数、英文
test('默认关：不传 later 和 later:false 输出相同，也不出现 after；later 不是布尔值报 SEARCH_ARG_INVALID', () => {
  const rows = [row('A1', '周老师教钢琴课', 0), row('T1', '钢琴课后话', 100)]
  const base = searchRows(rows, '周老师')
  assert.deepEqual(searchRows(rows, '周老师', { later: false }), base)
  assert.ok(!JSON.stringify(base).includes('"after"'))
  for (const bad of ['true', 1, 0, null, {}, []]) {
    assert.throws(() => searchRows(rows, '周老师', { later: bad }), { code: 'SEARCH_ARG_INVALID' })
  }
  assert.ok(JSON.stringify(searchRows(rows, '周老师', { later: true })).includes('"after"'))
})

test('英文：即使传 later:true 也跳过附块，输出逐字节不变', () => {
  const rows = [row('A1', 'Zhou teaches piano lessons', 0), row('T1', 'The piano lessons moved rooms', 100),
    row('X1', 'later thoughts', 200, { refs: ['A1'] })]
  for (const packing of ['v2', 'top1whole']) {
    const a = searchRows(rows, 'Zhou piano', { lang: 'en', noteVariant: 'N1', packing })
    const b = searchRows(rows, 'Zhou piano', { lang: 'en', noteVariant: 'N1', packing, later: true })
    assert.equal(JSON.stringify(a), JSON.stringify(b))
  }
})

// ---------------------------------------------------------------- 预算
const WORDS = ['钢琴课', '星巴克', '停车位', '咖啡店', '游泳馆', '图书证']
const longAnchorRows = (n = 6) => {
  const rows = []
  for (let g = 0; g < n; g++) rows.push(row('A' + g, '周老师' + g + '教' + WORDS[g] + pad(300), g))
  for (let k = 0; k < 3; k++) rows.push(row('T' + k, WORDS[k % n] + '后话' + k + pad(700 + k * 300), 1000 + k))
  return rows
}
const len = (text) => [...text].length

test('预算：maxChars 为 null 时选中的附块全放', () => {
  const rows = [anchor('教钢琴课'), row('S1', '钢琴课甲', 100), row('S2', '钢琴课乙', 200)]
  assert.deepEqual(afterIds(on(rows, '周老师', { maxChars: null })), ['S1', 'S2'])
})

test('预算：精确字数——刚好用尽时全放；少 1 个字时放不下的那条整条跳过，不节选', () => {
  const rows = longAnchorRows(1)
  const full = on(rows, '周老师', { maxChars: null })
  assert.ok(full.items[0].after.length >= 1)
  const total = len(full.text)
  assert.ok(total > 2000, '夹具要大于最小预算 2000，实际 ' + total)
  const exact = on(rows, '周老师', { maxChars: total })
  assert.equal(exact.text, full.text)
  assert.equal(len(exact.text), total)
  const tight = on(rows, '周老师', { maxChars: total - 1 })
  assert.ok(len(tight.text) <= total - 1)
  assert.ok((tight.items[0].after || []).length < full.items[0].after.length, '放不下的那条要被跳过')
  assert.ok(!tight.text.includes('（节选）') || !(tight.items[0].after || []).some((a) => a.truncated))
  // 没放下的附块不影响 status、omitted
  assert.equal(tight.status, off(rows, '周老师', { maxChars: total - 1 }).status)
})

test('预算：放不下一条就跳过、再试下一条（第二条更短时能放下）', () => {
  // 第一条（强片段多）很长放不下；第二条（最晚）短，放得下
  const rows = [row('A1', '周老师教钢琴课，在星巴克' + pad(40), 0),
    row('S2', '钢琴课和星巴克' + pad(2500), 100), row('S1', '钢琴课', 300)]
  const full = on(rows, '周老师', { maxChars: null })
  assert.deepEqual(full.items[0].after.map((a) => a.id), ['S2', 'S1'])
  // 取一个只够放 S1、放不下 S2 的预算
  const base = len(off(rows, '周老师').text)
  const small = on(rows, '周老师', { maxChars: Math.max(2000, base + 200) })
  assert.deepEqual((small.items[0].after || []).map((a) => a.id), ['S1'])
  assert.ok(len(small.text) <= Math.max(2000, base + 200))
})

test('预算：最后一组带 omitted、有 moreGroups 时，附块跟在省略提示后面，字数照样对得上', () => {
  const rows = longAnchorRows(6)
  for (const maxChars of [2000, 2300, 2600, 3000, 3500, 4500, 6000]) {
    for (const limit of [2, 3, 6]) {
      const result = on(rows, '周老师', { maxChars, limit })
      assert.ok(len(result.text) <= maxChars, `maxChars ${maxChars} limit ${limit}: ${len(result.text)}`)
      assert.equal(result.status, off(rows, '周老师', { maxChars, limit }).status)
    }
  }
  const sessions = [
    row('G1', '周老师' + pad(1850), 10, { episode: 'e1', speaker: 'user', turn: 't000' }),
    row('G2', '一段很长的补充' + pad(3000), 20, { episode: 'e1' }),
    row('X1', '后来想起', 30, { refs: ['G1'] })
  ]
  const result = on(sessions, '周老师', { maxChars: 2400 })
  assert.ok(len(result.text) >= 2001, '实际 ' + len(result.text))
  const idx = result.text.indexOf('（这组还有 1 条没放下）')
  assert.ok(idx > 0 && result.text.indexOf(LATER_TITLE) > idx, '附块在「这组还有」那一行后面')
  const exact = on(sessions, '周老师', { maxChars: len(result.text) })
  assert.equal(exact.text, result.text)
  const less = on(sessions, '周老师', { maxChars: len(result.text) - 1 })
  assert.ok(len(less.text) <= len(result.text) - 1)
  assert.equal(less.items[0].after, undefined, '放不下就整条跳过')
  // 有 moreGroups 时，附块（若有）在各组里，「另有 N 组」仍是最后一行说明前的那一句
  const tight = on(longAnchorRows(6), '周老师', { maxChars: 2000, limit: 6 })
  assert.ok(tight.moreGroups > 0)
  assert.ok(len(tight.text) <= 2000)
  assert.deepEqual(stripLater(tight).items, off(longAnchorRows(6), '周老师', { maxChars: 2000, limit: 6 }).items)
  const roomy = on(longAnchorRows(6), '周老师', { maxChars: 4000, limit: 6 })
  assert.ok(roomy.items.some((item) => item.after), '预算宽一点时有附块')
  assert.ok(len(roomy.text) <= 4000)
})

// ---------------------------------------------------------------- 只加不让（最关键）
const digest = (cases, transform) => {
  const hash = crypto.createHash('sha256')
  for (const { rows, query, options } of cases) {
    let out
    try { out = transform(searchRows(rows, query, options)) } catch (error) { out = { error: error.code || String(error) } }
    hash.update(JSON.stringify(out) + '\n')
  }
  return hash.digest('hex').slice(0, 16)
}

test('只加不让（随机语料）：「开」去掉附块后跟「关」逐字节相同，且附块确实出现过', () => {
  const cases = laterCases({ rounds: 14 })
  let withAfter = 0
  let viaRefs = 0
  let viaWords = 0
  let total = 0
  for (const { rows, query, options } of cases) {
    const closed = searchRows(rows, query, options)
    const opened = searchRows(rows, query, { ...options, later: true })
    total++
    const count = opened.items.reduce((n, item) => n + (item.after?.length || 0), 0)
    if (count) withAfter++
    for (const item of opened.items) for (const entry of item.after || []) entry.via === 'refs' ? viaRefs++ : viaWords++
    for (const item of opened.items) assert.ok((item.after?.length || 0) <= 2)
    assert.equal(JSON.stringify(stripLater(opened)), JSON.stringify(closed), `${query} ${JSON.stringify(options)}`)
    if (options.maxChars !== null) assert.ok(len(opened.text) <= options.maxChars)
    // 关闭时没有 after
    assert.ok(!JSON.stringify(closed).includes('"after"'))
  }
  console.log(`# 随机语料 ${total} 例，其中 ${withAfter} 例有附块；附块 words ${viaWords} 条、refs ${viaRefs} 条`)
  assert.ok(withAfter >= 10, '夹具要真的产生附块，实际 ' + withAfter)
  assert.ok(viaRefs > 0 && viaWords > 0)
})

test('只加不让（budgetCases 一般、难两种语料）：关的哈希是现有钉住的，开去掉附块后同一个哈希', () => {
  // 这两个哈希跟 tests/search-budget.test.mjs 里钉住的同一个
  for (const [cases, pinned] of [[budgetCases({ rounds: 8 }), '5c18829f4386664b'], [budgetCases({ rounds: 10, hard: true }), '49d17dd4e32faaaf']]) {
    assert.equal(digest(cases, (r) => r), pinned, '关（不传 later）')
    const withLater = cases.map((c) => ({ ...c, options: { ...c.options, later: true } }))
    assert.equal(digest(withLater, stripLater), pinned, '开，去掉附块')
  }
})

test('只加不让（预算夹具）：每个预算档都是「开」去掉附块等于「关」；附块只用剩下的预算', () => {
  const rows = longAnchorRows(5)
  for (const maxChars of [null, 2000, 2200, 2500, 3000, 4000, 6000, 12000, 64000]) {
    for (const limit of [1, 3, 5]) {
      const closed = off(rows, '周老师', { maxChars, limit })
      const opened = on(rows, '周老师', { maxChars, limit })
      assert.equal(JSON.stringify(stripLater(opened)), JSON.stringify(closed))
    }
  }
})

test('确定性：同一输入跑两次，结果逐字节相同', () => {
  const cases = laterCases({ rounds: 4, seed: 7 })
  for (const { rows, query, options } of cases) {
    const a = JSON.stringify(searchRows(rows, query, { ...options, later: true }))
    const b = JSON.stringify(searchRows(rows, query, { ...options, later: true }))
    assert.equal(a, b)
  }
})

// ---------------------------------------------------------------- 性能与坏数据
test('坏数据：一条带几千个 refs 的行，不崩、不慢', () => {
  const refs = Array.from({ length: 5000 }, (_, i) => (i % 2 ? 'ghost' + i : 'A1'))
  refs.push('A1', 'A1')
  const rows = [row('A1', '周老师', 0), row('X1', '一条带很多引用的回想', 100, { refs })]
  const started = performance.now()
  const result = on(rows, '周老师')
  assert.ok(performance.now() - started < 2000)
  assert.deepEqual(afterIds(result), ['X1'])
})
