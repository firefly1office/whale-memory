// 从公开入口按意思找：searchMemory 收到 vector、embedKind 以后怎么答。向量由 refreshVectors 存好，向量服务是假的，数据全是虚构的。
// 怎么排先后在 search-meaning.test.mjs，存、取、删在 vectors.test.mjs。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import * as root from '../packages/core/index.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { searchMemory } from '../packages/core/lib/memory-search.js'
import { refreshVectors } from '../packages/core/lib/refresh-vectors.js'
import { COMMON, HZ, dayOf, hiddenRec, iso, rec, tmp, writeStore } from './_memory-search-helpers.mjs'
import { answerQuiz, fakeEmbed, linesOf, vectorsFile } from './_vectors-helpers.mjs'

const KIND = 'm1'
const all = { allows: () => true }
const refresh = (dir, embed, more = {}) => refreshVectors(dir, { embed, embedKind: KIND, ...more })
async function find(dir, query, embed, options = {}) {
  const [vector] = await embed([query])
  return searchMemory(dir, query, { ...all, vector, embedKind: KIND, ...options })
}
const plainOf = ({ vectors, ...rest }) => rest
const alone = (id, text, min, then = {}) => rec(id, text, { min, then: { state: { at: iso(min) }, ...then } })
const note = (id, thought, min) => ({ id, at: iso(min), day: dayOf(min), thought })
const seal = (id) => ({ id, action: 'seal', at: iso(0), day: dayOf(0), note: '' })
const tomb = (id) => ({ v: 1, id, at: iso(0), reason: '测试', actor: 'test', hash: '0'.repeat(64) })
// 从向量文件里拿掉某一条的那几行，当作没算过
const forget = (dir, id) => fs.writeFileSync(vectorsFile(dir), fs.readFileSync(vectorsFile(dir), 'utf8').split('\n').filter((line) => !line.includes(JSON.stringify(id))).join('\n'))

// 头两条是同一场对话，后面各是各的；v2 有一条后记
const VISIBLE = [rec('v0', '灯塔的窗坏了', { min: 0 }), rec('v1', '守夜的人换了灯', { min: 1 }), alone('v2', '小船靠在灯塔边', 20), alone('v3', '晚饭吃的面', 30), alone('v4', '灯塔那边来信了', 40)]
const LATER = [note('v2', '船漏水，拖上岸了', 50)]
const QUERIES = [COMMON, COMMON + ' ' + HZ, '灯塔边的船漏水']

test('根入口有 refreshVectors；算好以后把问句的向量一起给，字面一处不沾的也找得到', async (t) => {
  assert.equal(root.refreshVectors, refreshVectors)
  const dir = writeStore(tmp(t), { exp: VISIBLE, later: LATER })
  // 意思是手写的：问「谁修的灯」，像的是 v1；别的都一样远
  const table = { '灯塔谁管': [1, 0], 守夜的人换了灯: [0.96, 0.28], 晚饭吃的面: [0, 1] }
  const embed = async (texts) => texts.map((text) => answerQuiz(text, { dim: 2 }) ?? table[text] ?? [0.28, 0.96])
  assert.equal((await root.refreshVectors(dir, { embed, embedKind: KIND })).missing, 0)
  const result = await find(dir, '灯塔谁管', embed)
  assert.deepEqual(Object.keys(result), ['status', 'text', 'moreGroups', 'items', 'vectors'])
  assert.deepEqual(result.vectors, { used: true })
  assert.match(result.text, /这些是按字面和意思找到的原文，按时间排。/)
  const first = result.items.find((item) => item.rank === 1)
  assert.deepEqual(first.records.map((r) => r.id), ['v0', 'v1'])
  assert.ok(Math.abs(first.similarity - 0.96) < 0.01)
  assert.ok(result.items.some((item) => item.records[0].id === 'v3' && item.score === 0), '一个字都没沾的也排在后头')
  assert.ok(!searchMemory(dir, '灯塔谁管', all).items.some((item) => item.records[0].id === 'v3'))
  const english = await find(dir, '灯塔谁管', embed, { lang: 'en' })
  assert.match(english.text, /found by wording and meaning/)
  assert.deepEqual(english.vectors, { used: true })
  // 向量给多长都行，只看方向；哪种数组都收
  for (const vector of [[2, 0], new Float32Array([0.5, 0]), new Int8Array([127, 0])]) assert.deepEqual(searchMemory(dir, '灯塔谁管', { ...all, vector, embedKind: KIND }), result)
})

test('不给向量：文件在不在都一个字节不变，也不去读它', async (t) => {
  const dir = writeStore(tmp(t), { exp: VISIBLE, later: LATER })
  const answers = () => JSON.stringify(QUERIES.flatMap((query) => ['zh', 'en'].map((lang) => searchMemory(dir, query, { ...all, lang, vector: undefined, embedKind: undefined }))))
  const before = answers()
  await refresh(dir, fakeEmbed())
  const real = { readFileSync: fs.readFileSync, openSync: fs.openSync, statSync: fs.statSync }, touched = new Set()
  for (const [name, call] of Object.entries(real)) fs[name] = (file, ...rest) => { touched.add(path.basename(String(file))); return call(file, ...rest) }
  try { assert.equal(answers(), before) } finally { Object.assign(fs, real) }
  assert.ok(touched.has('self-experience.jsonl') && !touched.has('meaning-vectors.v1.jsonl'))
  assert.ok(!before.includes('vectors'))
})

test('缺一段、缺一成、缺两成：整次照字面，除了说出缺几段，跟不给向量一字不差；补齐了就用上', async (t) => {
  const dir = writeStore(tmp(t), { exp: Array.from({ length: 20 }, (_, i) => alone('e' + i, (i % 3 ? '灯塔' : '小船') + '第' + i + '天', i)) })
  const embed = fakeEmbed()
  for (const missing of [20, 4, 2, 1]) {
    if (missing < 20) await refresh(dir, embed, { max: missing === 4 ? 16 : missing === 2 ? 2 : 1 })
    const result = await find(dir, '灯塔 第7天', embed)
    assert.deepEqual(result.vectors, { used: false, reason: 'missing', missing })
    assert.equal(JSON.stringify(plainOf(result)), JSON.stringify(searchMemory(dir, '灯塔 第7天', all)))
  }
  await refresh(dir, embed)
  assert.deepEqual((await find(dir, '灯塔 第7天', embed)).vectors, { used: true })
  // 新写一条，又缺一段
  root.selfExperience.addExperience(dir, { text: '灯塔第二十一天' })
  assert.deepEqual((await find(dir, '灯塔 第7天', embed)).vectors, { used: false, reason: 'missing', missing: 1 })
})

test('名字对不上算没算过，长短对不上是换了模型，字面一处没沾就不看意思：都照字面答', async (t) => {
  const dir = writeStore(tmp(t), { exp: VISIBLE, later: LATER }), embed = fakeEmbed()
  await refresh(dir, embed)
  for (const [query, other, options, vectors] of [
    [COMMON, embed, { embedKind: 'm2' }, { used: false, reason: 'missing', missing: 6 }],
    [COMMON, fakeEmbed({ dim: 32 }), {}, { used: false, reason: 'model' }],
    ['鲸歌', embed, {}, { used: false, reason: 'no-hit' }]
  ]) {
    const result = await find(dir, query, other, options)
    assert.deepEqual(result.vectors, vectors)
    assert.equal(JSON.stringify(plainOf(result)), JSON.stringify(searchMemory(dir, query, all)))
  }
})

test('文件里坏一行算缺一段；文件读不出来算都没算过，不挡查询', async (t) => {
  const dir = writeStore(tmp(t), { exp: VISIBLE, later: LATER }), embed = fakeEmbed()
  await refresh(dir, embed)
  const lines = fs.readFileSync(vectorsFile(dir), 'utf8').split('\n')
  lines[2] = lines[2].slice(0, 90)
  fs.writeFileSync(vectorsFile(dir), lines.join('\n'))
  assert.deepEqual((await find(dir, COMMON, embed)).vectors, { used: false, reason: 'missing', missing: 1 })
  fs.rmSync(vectorsFile(dir))
  fs.mkdirSync(vectorsFile(dir))
  const result = await find(dir, COMMON, embed)
  assert.deepEqual(result.vectors, { used: false, reason: 'missing', missing: 6 })
  assert.equal(JSON.stringify(plainOf(result)), JSON.stringify(searchMemory(dir, COMMON, all)))
})

// 看不见的那条就在头一场对话里，跟问句最像，要是参加了，名次、条数、像不像都会变
const other = (row) => row.chatKey !== 'other:1'
const HIDING = [
  ['封存', [hiddenRec('h')], { seal: [seal('h')] }],
  ['旧版撤回，只留了墓碑', [hiddenRec('h')], { tomb: [tomb('h')] }],
  ['别的会话', [hiddenRec('h', { chatKey: 'other:1' })], {}, { allows: other }],
  ['出处看不见', [hiddenRec('s', { chatKey: 'other:1' }), hiddenRec('h', { min: -50, then: { refs: ['s'] } })], {}, { allows: other }]
]
for (const [name, hidden, events, options = {}] of HIDING) {
  test('看不见的（' + name + '）不参加，也不从缺几段里漏出来：跟从来没有它的库，返回一字不差', async (t) => {
    const embed = fakeEmbed()
    const A = writeStore(tmp(t), { exp: [...hidden, ...VISIBLE], later: LATER }), B = writeStore(tmp(t), { exp: VISIBLE, later: LATER })
    await refresh(A, embed)
    await refresh(B, embed)
    assert.ok(linesOf(A, 'h').length >= 2, '它自己的向量是算过的')
    assert.notEqual(JSON.stringify(await find(A, QUERIES[1], embed)), JSON.stringify(await find(B, QUERIES[1], embed)), '看得见的时候，返回本来不一样')
    writeStore(A, events)
    const same = async (vectors) => {
      for (const query of QUERIES) for (const lang of ['zh', 'en']) {
        const [a, b] = [await find(A, query, embed, { lang, ...options }), await find(B, query, embed, { lang, ...options })]
        assert.deepEqual(a.vectors, vectors)
        assert.equal(JSON.stringify(a), JSON.stringify(b))
      }
    }
    await same({ used: true })
    forget(A, 'h')
    await same({ used: true }) // 只有它没算过，不说缺
    for (const dir of [A, B]) forget(dir, 'v2')
    await same({ used: false, reason: 'missing', missing: 2 }) // 数的只有看得见的那两段
  })
}

test('撤回以后，跟从来没写过一样；旧版去撤、向量还留在文件里，也查不出来', async (t) => {
  const embed = fakeEmbed()
  const A = writeStore(tmp(t), { exp: [hiddenRec('h'), ...VISIBLE], later: LATER }), B = writeStore(tmp(t), { exp: VISIBLE, later: LATER })
  await refresh(A, embed)
  await refresh(B, embed)
  const old = fs.readFileSync(vectorsFile(A))
  eraseExperience(A, { id: 'h', actor: 'self', reason: '不想留' })
  assert.equal(linesOf(A, 'h').length, 0)
  for (const left of [false, true]) {
    if (left) fs.writeFileSync(vectorsFile(A), old) // 旧版撤完就是这样：别的都删了，这个文件原样
    for (const query of QUERIES) assert.equal(JSON.stringify(await find(A, query, embed)), JSON.stringify(await find(B, query, embed)))
  }
})

test('往回看（asOf）：那天以后才添的后记不算数，也不算缺', async (t) => {
  const embed = fakeEmbed(), after = note('v3', '灯塔 鲸歌 又响了', 500), asOf = iso(100)
  const A = writeStore(tmp(t), { exp: VISIBLE, later: [...LATER, after] }), B = writeStore(tmp(t), { exp: VISIBLE, later: LATER })
  await refresh(A, embed)
  await refresh(B, embed)
  assert.notEqual(JSON.stringify(await find(A, QUERIES[1], embed)), JSON.stringify(await find(B, QUERIES[1], embed)))
  for (const query of QUERIES) assert.equal(JSON.stringify(await find(A, query, embed, { asOf })), JSON.stringify(await find(B, query, embed, { asOf })))
  forget(A, 'v3')
  await refresh(A, embed, { max: 1 }) // 先补的是正文，后记还缺着
  assert.equal(linesOf(A, 'v3').length, 1)
  assert.deepEqual((await find(A, COMMON, embed)).vectors, { used: false, reason: 'missing', missing: 1 })
  assert.deepEqual((await find(A, COMMON, embed, { asOf })).vectors, { used: true })
})

test('参数：vector 和 embedKind 要一起给，向量得是一串有限的数、不能全是 0', (t) => {
  const dir = writeStore(tmp(t), { exp: VISIBLE })
  const bad = [
    { vector: [1, 0] }, { embedKind: KIND }, { vector: null, embedKind: KIND }, { vector: [1, 0], embedKind: null },
    ...['', ' ', 5, ['m1']].map((embedKind) => ({ vector: [1, 0], embedKind })),
    ...['10', 1, {}, [], [0, 0], [1, NaN], [1, Infinity], [1e39, 1], ['1', '0'], [1, , 0], [[1, 0]], Promise.resolve([1, 0]), new BigInt64Array([1n]), () => [1, 0]].map((vector) => ({ vector, embedKind: KIND }))
  ]
  for (const options of bad) assert.throws(() => searchMemory(dir, COMMON, { ...all, ...options }), (error) => { assert.equal(error.code, 'SEARCH_ARG_INVALID', String(options.vector)); return true })
})
