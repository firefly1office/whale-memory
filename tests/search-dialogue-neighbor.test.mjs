// 逐句存、没标 episode 的对话：前后句和「问到谁」参与排序。数据全是虚构的。
import assert from 'node:assert/strict'
import test from 'node:test'
import { rankAll, searchRows } from '../packages/core/lib/search-core.js'
import { sandbox, rec, search } from './_dialogue-neighbor-helpers.mjs'

const T0 = Date.parse('2026-03-01T10:00:00.000Z')
const line = (id, text, sec, { state = {}, ...extra } = {}) => ({
  id, source: 'chat', at: new Date(T0 + sec * 1000).toISOString(), ...extra, then: { text, state }
})
const order = (rows, query) => { const r = rankAll(rows, query); return r.ranking.map(i => rows[r.groups[i].rowIndexes[0]].id) }
const score = (rows, query, id) => rankAll(rows, query).groups.find(g => rows[g.rowIndexes[0]].id === id)?.score
const alone = (rows) => rows.map((r, i) => ({ ...r, at: new Date(T0 + i * 86400000).toISOString() }))

const talk = [
  line('far', '小林: 灯塔', 0),
  line('q', '阿远: 灯塔的钥匙放在哪里', 7200),
  line('a', '小林: 灯塔钥匙在蓝色抽屉最里面的铁盒下面压着', 7210),
  line('z', '阿远: 好，我明天去拿', 7220)
]

test('前后句也命中就加分；加的是对方自己的分，不会传两遍', () => {
  const base = alone(talk)
  const [q, a] = ['q', 'a'].map(id => score(base, '灯塔钥匙', id))
  assert.ok(q > 0 && a > 0)
  assert.equal(score(talk, '灯塔钥匙', 'q'), q + 0.5 * a)
  assert.equal(score(talk, '灯塔钥匙', 'a'), a + 0.5 * q)
  assert.equal(score(talk, '灯塔钥匙', 'far'), score(base, '灯塔钥匙', 'far'))
})

test('隔一句按 0.25 算，隔两句不算', () => {
  const rows = [line('a', '甲乙: 灯塔', 0), line('b', '丙丁: 嗯', 1), line('c', '甲乙: 灯塔', 2), line('d', '丙丁: 嗯', 3), line('e', '丙丁: 灯塔', 4)]
  const s = score(alone(rows), '灯塔', 'a')
  assert.equal(score(rows, '灯塔', 'a'), s + 0.25 * s)
  assert.equal(score(rows, '灯塔', 'c'), s + 0.25 * s + 0.25 * s)
})

test('没命中的句子不会因为挨着命中的句子上榜', () => {
  assert.ok(!order(talk, '灯塔钥匙').includes('z'))
  const out = searchRows(talk, '灯塔钥匙', { noteVariant: 'A', later: true })
  assert.ok(!out.items.flatMap(i => i.records.map(r => r.id)).includes('z'))
})

test('正好五分钟算挨着，多一毫秒不算', () => {
  const make = ms => [line('a', '甲乙: 灯塔', 0), { ...line('b', '丙丁: 灯塔', 0), at: new Date(T0 + ms).toISOString() },
    line('c', '甲乙: 嗯', 90000), line('d', '丙丁: 嗯', 180000)]
  const s = score(alone(make(1)), '灯塔', 'a')
  assert.equal(score(make(300000), '灯塔', 'a'), 1.5 * s)
  assert.equal(score(make(300001), '灯塔', 'a'), s)
})

test('按时间认前后，不按写入顺序；同一时刻按写入顺序', () => {
  const rows = [talk[2], talk[0], talk[3], talk[1]]
  assert.deepEqual(order(rows, '灯塔钥匙'), order(talk, '灯塔钥匙'))
})

test('问句只点到一个人，偏向这个人说的；点到两个或没点到就不偏', () => {
  const rows = [line('a', 'Ann: harbour trip', 0), line('b', 'Bob: harbour trip', 7200), line('c', 'Ann: ok', 14400), line('d', 'Bob: ok', 21600)]
  assert.equal(order(rows, 'harbour trip')[0], 'a')
  assert.equal(order(rows, 'What did Bob say about the harbour trip?')[0], 'b')
  const both = 'harbour trip Ann Bob'
  assert.equal(score(rows, both, 'a'), score(rows, both, 'b'))
  // 名字只是别的词的一部分不算点到
  assert.equal(score(rows, 'harbour trip bobsled', 'b'), score(rows, 'harbour trip bobsled', 'a'))
  const zh = [line('a', '小林: 灯塔', 0), line('b', '阿远: 灯塔', 7200), line('c', '小林: 嗯', 14400), line('d', '阿远: 嗯', 21600)]
  assert.equal(order(zh, '阿远说的灯塔')[0], 'b')
})

test('普通经历一个分都不变：连着写的、标签各写一次的、只有一个标签的', () => {
  const sets = [
    ['今天去看了灯塔', '灯塔的灯坏了', '晚上又想起灯塔'],
    ['地点: 灯塔', '天气: 灯塔起雾', '心情: 想念灯塔'],
    ['备注: 灯塔', '备注: 灯塔关门', '备注: 灯塔重开']
  ]
  for (const texts of sets) {
    const rows = texts.map((text, i) => line('r' + i, text, i * 10))
    for (const r of rows) assert.equal(score(rows, '灯塔', r.id), score(alone(rows), '灯塔', r.id), texts[0])
  }
})

test('钟点、网址、路径开头的记录不是「名字: 原话」，一个分都不变', () => {
  const sets = {
    钟点: ['10:30 去了灯塔', '10:45 灯塔人很多', '11:05 离开灯塔', '11:20 灯塔的票丢了'],
    编号: ['1: 灯塔', '1: 灯塔关门', '2: 灯塔', '2: 灯塔重开'],
    全角钟点: ['10：30 去了灯塔', '10：45 灯塔人很多', '11：05 离开灯塔', '11：20 灯塔的票丢了'],
    带字的钟点: ['下午3:30 去了灯塔', '下午3:45 灯塔人很多', '晚上8:05 离开灯塔', '晚上8:20 灯塔的票丢了'],
    完整时间: ['2026-03-01T10:30 灯塔', '2026-03-01T10:45 灯塔', '2026-03-01T11:05 灯塔', '2026-03-01T11:20 灯塔'],
    网址: ['https://a.example/1 灯塔', 'https://a.example/2 灯塔', 'http://b.example/1 灯塔', 'http://b.example/2 灯塔'],
    路径: ['C:\\图\\灯塔', 'C:\\文\\灯塔', 'D:\\图\\灯塔', 'D:\\文\\灯塔']
  }
  for (const [name, texts] of Object.entries(sets)) for (const gap of [60, 7200]) {
    const rows = texts.map((text, i) => line('r' + i, text, i * gap))
    for (const query of ['灯塔', '10点的灯塔', '下午3点的灯塔', 'https 灯塔', '2026-03-01T10 灯塔'])
      for (const r of rows) assert.equal(score(rows, query, r.id), score(alone(rows), query, r.id), name + ' / ' + query)
  }
})

test('名字带数字、原话以数字开头，照样认得出是对话', () => {
  for (const [a, b] of [['User1: ', 'User2: '], ['3号: ', '4号: '], ['小林：', '阿远：'], ['小林:', '阿远:']]) {
    const rows = [line('a', a + '30 灯塔', 0), line('b', b + '灯塔', 10), line('c', a + '嗯', 20), line('d', b + '好', 30)]
    assert.ok(score(rows, '灯塔', 'a') > score(alone(rows), '灯塔', 'a'), a)
  }
})

test('有 episode 的组不变；没有合法时间的不算挨着', () => {
  const ep = talk.map(r => ({ ...r, then: { ...r.then, state: { episode: 'e-' + r.id } } }))
  for (const r of ep) assert.equal(score(ep, '灯塔钥匙', r.id), score(alone(ep), '灯塔钥匙', r.id))
  const bad = talk.map(r => ({ ...r, at: '2026-03-01' }))
  for (const r of bad) assert.equal(score(bad, '灯塔钥匙', r.id), score(alone(talk), '灯塔钥匙', r.id))
})

test('不同会话、不同来源的话不算挨着', () => {
  for (const key of ['chatKey', 'source']) {
    const rows = talk.map(r => r.id === 'q' ? { ...r, [key]: 'other' } : r)
    assert.equal(score(rows, '灯塔钥匙', 'a'), score(alone(rows), '灯塔钥匙', 'a'), key)
  }
})

test('标了 user 的句子不写名字也算对话；assistant 仍不打分', () => {
  const rows = [line('u1', '灯塔几点关门', 0, { state: { speaker: 'user' } }), line('s', '灯塔六点', 5, { state: { speaker: 'assistant' } }),
    line('u2', '那灯塔周末呢', 9, { state: { speaker: 'user' } })]
  assert.ok(score(rows, '灯塔', 'u1') > score(alone(rows), '灯塔', 'u1'))
  assert.ok(!order(rows, '灯塔').includes('s'))
})

test('看不见的句子不加分、不占位置：结果跟库里从来没有它一样', t => {
  const rows = [
    rec('exp_a', '小林: 灯塔钥匙', 0), rec('exp_hidden', '阿远: 灯塔钥匙 灯塔钥匙', 5), rec('exp_b', '阿远: 灯塔在哪', 10),
    rec('exp_c', '小林: 嗯', 20), rec('exp_d', '阿远: 好', 30)
  ]
  const visible = rows.filter(r => r.id !== 'exp_hidden')
  const never = search(sandbox(t, visible), '灯塔钥匙')
  assert.ok(never.items.length >= 2)
  assert.deepEqual(search(sandbox(t, rows, { seal: ['exp_hidden'] }), '灯塔钥匙'), never)
  assert.deepEqual(search(sandbox(t, rows), '灯塔钥匙', { allows: r => r.id !== 'exp_hidden' }), never)
  // 对照：看得见时结果确实会变，说明上面两条不是空过
  assert.notDeepEqual(search(sandbox(t, rows), '灯塔钥匙'), never)
})
