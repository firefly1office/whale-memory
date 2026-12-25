// 按意思找，排先后的那一层（search-core.js）：每段字都有向量时，字面、意思各占一半；缺一段就照字面。
// 向量是手写的小数组，数据全是虚构的。存、取、删在 vectors.test.mjs，从公开入口查在 memory-search-vector.test.mjs。
import assert from 'node:assert/strict'
import test from 'node:test'
import { passagesOf, projectRecord, rankAll, searchRows } from '../packages/core/lib/search-core.js'
import { laterCases } from './fixtures/search-later-corpus.mjs'

const T0 = Date.parse('2026-03-01T10:00:00.000Z')
const row = (id, text, min = 0, { then = {}, state = {}, ...extra } = {}) =>
  ({ id, source: 'chat', at: new Date(T0 + min * 60000).toISOString(), then: { text, state, ...then }, ...extra })
const unit = (v) => { const length = Math.hypot(...v); return v.map((x) => x / length) }
// 跟问句的余弦正好是 s 的向量。问句一律是 [1, 0]
const at = (s) => [s, Math.sqrt(1 - s * s)]
const meaningOf = (table) => ({ query: [1, 0], of: (id, text) => table[text] })
const order = (rows, query, meaning) => { const rank = rankAll(rows, query, meaning); return rank.ranking.map((i) => rank.groups[i].records[0].projected.meta.id) }
const byRank = (result) => result.items.toSorted((a, b) => a.rank - b.rank)
const cp = (text) => [...text].length
const plainOf = ({ vectors, ...rest }) => rest

// 问「灯塔」。甲乙的字面分一样高，丙一个字都没沾
const ROWS = [row('甲', '灯塔修好了', 0), row('乙', '灯塔上班了', 10), row('丙', '守夜的人回来过', 20), row('丁', '晚饭吃的面', 30)]
const NEAR = { 灯塔修好了: at(0.4), 灯塔上班了: at(0.5), 守夜的人回来过: at(0.9), 晚饭吃的面: at(0.2) }

test('字面、意思各占一半：意思近的靠前，字面一处不沾的也排得进来', () => {
  assert.deepEqual(order(ROWS, '灯塔'), ['甲', '乙'], '只看字面')
  // 平均 0.5，最高 0.9。甲 -0.25+1，乙 0+1，丙 1+0，丁 -0.75+0；乙、丙一样高，字面分高的在前
  assert.deepEqual(order(ROWS, '灯塔', meaningOf(NEAR)), ['乙', '丙', '甲', '丁'])
  assert.deepEqual(order(ROWS, '灯塔', meaningOf({ ...NEAR, 灯塔上班了: at(0.49) })), ['丙', '乙', '甲', '丁'])
  const result = searchRows(ROWS, '灯塔', { meaning: meaningOf(NEAR) })
  assert.deepEqual(result.vectors, { used: true })
  const [first, second] = byRank(result)
  assert.deepEqual([first.similarity, second.similarity], [0.5, 0.9])
  assert.deepEqual([second.score, second.cover, second.records[0].id], [0, 0, '丙'], '字面分、cover 照旧只看字面')
  assert.ok(first.score > 0)
})

test('各组一样像时照字面排；字面也一样，照文件里的先后', () => {
  const same = Object.fromEntries(Object.keys(NEAR).map((text) => [text, at(0.3)]))
  assert.deepEqual(order([ROWS[2], ROWS[1], ROWS[0]], '灯塔', meaningOf(same)), ['乙', '甲', '丙'])
  assert.deepEqual(order([ROWS[3], ROWS[2], ROWS[0]], '灯塔', meaningOf(same)), ['甲', '丁', '丙'])
})

// 照说明另写一份，不用被测的代码：字面分从不给向量的那次拿
function expected(rows, query, vectors) {
  const rank = rankAll(rows, query)
  const top = Math.max(...rank.groups.map((group) => group.score))
  const near = rank.groups.map((group) => Math.max(...group.rowIndexes.flatMap((i) => vectors[i].map((v) => v[0]))))
  const mean = near.reduce((sum, x) => sum + x, 0) / near.length
  const most = Math.max(...near)
  const total = rank.groups.map((group, i) => group.score / top + (most === mean ? 1 : (near[i] - mean) / (most - mean)))
  return rank.groups.map((_, i) => i).sort((a, b) => total[b] - total[a] || rank.groups[b].score - rank.groups[a].score || a - b)
    .map((i) => rank.groups[i].rowIndexes[0])
}

test('随便造的库上，先后跟照说明另写的一份一样；一组好几条、一条好几段时取最像的那段', () => {
  let seed = 7
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648 }
  const words = ['灯塔', '守夜', '修灯', '海雾', '小船', '旧信', '面馆', '下雨']
  let changed = 0
  for (let round = 0; round < 60; round++) {
    const table = {}
    const vectors = []
    const rows = Array.from({ length: 12 }, (_, i) => {
      const say = (tag) => Array.from({ length: 3 }, () => words[Math.floor(random() * words.length)]).join('，') + tag + i
      const own = []
      const put = (text) => { table[text] = at(Math.round(random() * 1000) / 1000); own.push(table[text]); return text }
      vectors.push(own)
      return row('r' + i, put(say('号')), i, {
        state: random() < 0.5 ? { episode: 'e' + Math.floor(random() * 3) } : {},
        later: random() < 0.4 ? [{ at: '2026-03-02T10:00:00Z', thought: put(say('记')) }] : []
      })
    })
    const query = words[round % words.length]
    const rank = rankAll(rows, query, meaningOf(table))
    if (!rank.vectors.used) { assert.equal(rank.vectors.reason, 'no-hit'); continue }
    const got = rank.ranking.map((i) => rank.groups[i].rowIndexes[0])
    assert.deepEqual(got, expected(rows, query, vectors), '第 ' + round + ' 个库')
    const plain = rankAll(rows, query)
    if (plain.ranking.some((i, n) => plain.groups[i].rowIndexes[0] !== got[n])) changed++
  }
  assert.ok(changed > 30, '阳性条件：先后真的变了，变了 ' + changed)
})

test('一场很长的对话，靠意思进来时先放最像的那一句，别的话不抢字数', () => {
  const talk = Array.from({ length: 60 }, (_, i) => row('话' + i, '第' + i + '句，' + '随便聊聊天气和晚饭。'.repeat(8), i, { state: { episode: '那晚', speaker: 'user', turn: 't' + String(i * 2 + 1).padStart(3, '0') } }))
  talk[40].then.text = '守夜的人回来过，' + '他在门口站了一会儿。'.repeat(8)
  const lamp = row('灯', '灯塔修好了', 100)
  const table = Object.fromEntries([...talk, lamp].map((r) => [r.then.text, at(0.1)]))
  table[talk[40].then.text] = at(0.9)
  const result = searchRows([...talk, lamp], '灯塔', { meaning: meaningOf(table), maxChars: 2000 })
  assert.deepEqual(byRank(result).map((item) => item.similarity), [0.9, 0.1])
  assert.ok(result.text.includes('守夜的人回来过'), '最像的那句放进去了')
  assert.ok(result.text.includes('灯塔修好了'), '别组的没被挤掉')
})

test('后记单独算一段：像的是后来添的那句，这条也找得到', () => {
  const rows = [row('甲', '灯塔修好了'), row('乙', '晚饭吃的面', 5, { later: [{ at: '2026-03-02T10:00:00Z', thought: '守夜的人回来过', feeling: ['踏实'] }] })]
  const table = { 灯塔修好了: at(0.3), 晚饭吃的面: at(0.1), '守夜的人回来过 踏实': at(0.95) }
  const items = byRank(searchRows(rows, '灯塔', { meaning: meaningOf(table) }))
  assert.deepEqual(items.map((item) => [item.records[0].id, item.similarity]), [['乙', 0.95], ['甲', 0.3]])
  assert.deepEqual(items[0].records[0].fields.map((field) => field.kind), ['text', 'laterThought', 'laterFeeling'])
})

test('拿去算向量的几段：场景放最前、中间空一格，后记各一段；assistant 说的没有，（想象）后面的不算', () => {
  const texts = (value) => passagesOf(projectRecord(value)).map(({ text }) => text)
  const full = row('甲', '灯塔修好了', 0, {
    then: { scene: '海边', thought: '总算亮了', feeling: ['高兴', '累'], quote: { text: '灯亮着', source: '旧信' } },
    later: [{ at: '2026-03-02T10:00:00Z', thought: '又坏了', feeling: ['烦'] }, { at: '2026-03-03T10:00:00Z', feeling: ['算了'] }]
  })
  assert.deepEqual(texts(full), ['海边 灯塔修好了 总算亮了 高兴 累 灯亮着 旧信', '又坏了 烦', '算了'])
  assert.deepEqual(passagesOf(projectRecord(full)).map(({ field }) => field.kind), ['text', 'laterThought', 'laterFeeling'])
  assert.deepEqual(texts(row('乙', '灯塔（想象）明年会亮')), ['灯塔'])
  assert.deepEqual(texts(row('丙', '好的，记下了', 0, { state: { speaker: 'assistant' }, later: [{ at: '2026-03-02T10:00:00Z', thought: '后来的' }] })), [])
})

test('缺一段、缺一成、缺两成：整次照字面，除了说出缺几段，跟不给向量一字不差', () => {
  const rows = Array.from({ length: 40 }, (_, i) => row('r' + i, (i % 4 ? '海雾散了' : '灯塔亮着') + i, i))
  const all = Object.fromEntries(rows.map((r, i) => [r.then.text, at(i / 50)]))
  const plain = searchRows(rows, '灯塔', { later: true })
  assert.notEqual(JSON.stringify(plainOf(searchRows(rows, '灯塔', { later: true, meaning: meaningOf(all) }))), JSON.stringify(plain), '阳性条件：不缺时结果是变的')
  for (const missing of [1, 4, 8]) {
    const table = { ...all }
    for (let i = 0; i < missing; i++) delete table[rows[i * 5].then.text]
    const result = searchRows(rows, '灯塔', { later: true, meaning: meaningOf(table) })
    assert.deepEqual(result.vectors, { used: false, reason: 'missing', missing })
    assert.equal(JSON.stringify(plainOf(result)), JSON.stringify(plain))
  }
})

test('向量长短跟问句的对不上，说换了模型，照字面；一处都没对上时照旧是没找到', () => {
  const plain = searchRows(ROWS, '灯塔')
  const odd = searchRows(ROWS, '灯塔', { meaning: meaningOf({ ...NEAR, 晚饭吃的面: unit([1, 1, 1]) }) })
  assert.deepEqual(odd.vectors, { used: false, reason: 'model' })
  assert.equal(JSON.stringify(plainOf(odd)), JSON.stringify(plain))
  const none = searchRows(ROWS, '钢琴', { meaning: meaningOf(NEAR) })
  assert.deepEqual(none.vectors, { used: false, reason: 'no-hit' })
  assert.equal(JSON.stringify(plainOf(none)), JSON.stringify(searchRows(ROWS, '钢琴')))
  assert.equal(none.status, 'none')
})

test('不给向量：返回里没有 vectors、similarity，说明还是「按字面找到」', () => {
  for (const meaning of [undefined, null]) {
    const result = searchRows(ROWS, '灯塔', { meaning })
    assert.deepEqual(Object.keys(result), ['status', 'text', 'moreGroups', 'items'])
    assert.ok(result.items.every((item) => !('similarity' in item)))
    assert.match(result.text, /这些是按字面找到的原文/)
  }
  assert.deepEqual(Object.keys(rankAll(ROWS, '灯塔')), ['keys', 'legacyQuery', 'groups', 'df', 'legacyDf', 'n', 'avgdl', 'ranking'])
})

test('结尾那句跟着改口；字数账也对得上：不超预算，预算正好用尽时一字不差', () => {
  assert.match(searchRows(ROWS, '灯塔', { meaning: meaningOf(NEAR) }).text, /这些是按字面和意思找到的原文，按时间排。/)
  assert.match(searchRows(ROWS, '灯塔', { lang: 'en', noteVariant: 'N1', meaning: meaningOf(NEAR) }).text, /These records were found by wording and meaning and are listed by time\. They are the only evidence/)
  // 每段字给一个只看内容的向量
  const meaning = { query: [1, 0], of: (id, text) => at([...text].reduce((sum, char) => (sum * 31 + char.codePointAt(0)) % 997, 7) / 997) }
  let exact = 0
  for (const { rows, query, options } of laterCases({ rounds: 14, seed: 99 })) {
    if (options.maxChars === null) continue
    const result = searchRows(rows, query, { ...options, later: true, meaning })
    const length = cp(result.text)
    assert.ok(length <= options.maxChars, `超出预算 ${length} > ${options.maxChars}`)
    if (!result.vectors.used || length < 2000) continue
    assert.equal(JSON.stringify(searchRows(rows, query, { ...options, later: true, meaning, maxChars: length })), JSON.stringify(result), '预算正好用尽')
    exact++
  }
  assert.ok(exact >= 20, '阳性条件：真用上了 ' + exact + ' 次')
})

test('只靠意思找来、整条又放不下的：从最像的那一段开头截，后记像就截后记', () => {
  const long = '守夜的人回来过。' + '他把灯油添满，又把窗擦了一遍。'.repeat(200)
  const note = '\n后来才知道他是谁。' + '那年他每天都来。'.repeat(300)
  const lamp = row('灯', '灯塔修好了', 0)
  const night = row('夜', long, 5, { later: [{ at: '2026-03-02T10:00:00Z', thought: note }] })
  const cut = (table) => {
    const result = searchRows([lamp, night], '灯塔', { meaning: meaningOf({ 灯塔修好了: at(0.1), ...table }), maxChars: 2000, limit: 1 })
    assert.ok(cp(result.text) <= 2000 && cp(result.text) > 1990, '用到差不多满：' + cp(result.text))
    const [{ id, truncated, fields: [field] }] = result.items[0].records
    assert.deepEqual([id, truncated], ['夜', true])
    return field
  }
  const body = cut({ [long]: at(0.9), [note]: at(0.5) })
  assert.ok(body.kind === 'text' && long.startsWith(body.text))
  const later = cut({ [long]: at(0.5), [note]: at(0.9) })
  assert.ok(later.kind === 'laterThought' && note.startsWith(later.text))
})
