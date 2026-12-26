// 头一回用某个向量模型，先拿同义小题考它认不认得中文、英文；不认得的那种，问句照字面排，并说出来。向量服务是假的，数据全是虚构的。
// 存、取、删在 vectors.test.mjs；MCP 那边补多少、等多久在 search-by-meaning.test.mjs。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import { QUIZ, languageOf, quiz } from '../packages/core/lib/embed-quiz.js'
import { searchMemory } from '../packages/core/lib/memory-search.js'
import { refreshVectors } from '../packages/core/lib/refresh-vectors.js'
import { createMeaningSearch } from '../packages/core/lib/search-by-meaning.js'
import { iso, rec, tmp, writeStore } from './_memory-search-helpers.mjs'
import { fakeEmbed, isQuiz, vectorLines, vectorsFile } from './_vectors-helpers.mjs'
import { PROBE } from '../packages/core/lib/vector-file.js'

const KIND = 'm1'
const all = { allows: () => true }
const LANGUAGE = { used: false, reason: 'language' }
const alone = (id, text, min) => rec(id, text, { min, then: { state: { at: iso(min) } } })
const ROWS = ['灯塔的窗坏了', '守夜的人换了灯', 'The lighthouse window broke', 'We fixed the lamp'].map((text, i) => alone('v' + i, text, i))
const refresh = (dir, embed, more = {}) => refreshVectors(dir, { embed, embedKind: KIND, ...more })
async function find(dir, query, embed) {
  const [vector] = await embed([query])
  return searchMemory(dir, query, { ...all, vector, embedKind: KIND })
}
const plain = ({ vectors, ...rest }) => JSON.stringify(rest)

test('题：中英各十对，四十句没有重样的；中文题都有汉字，英文题一个都没有', () => {
  assert.deepEqual(Object.entries(QUIZ).map(([language, pairs]) => [language, pairs.length]), [['zh', 10], ['en', 10]])
  assert.equal(new Set(Object.values(QUIZ).flat(2)).size, 40)
  for (const [language, pairs] of Object.entries(QUIZ)) for (const text of pairs.flat()) assert.equal(languageOf(text), language, text)
})

test('两头各找十次，中十次算认得，九次不算；中文、英文各算各的', async () => {
  // both 对两头都中，one 对只中一头，剩下的都不中。一个数一维，互不相干
  const axis = (...parts) => { const out = new Array(64).fill(0); for (const [i, x] of parts) out[i] = x; return out }
  const pairsOf = (both, one) => Array.from({ length: 10 }, (_, i) => {
    if (i < both) return [axis([i, 1]), axis([i, 1])]
    if (i < both + one) return [axis([20 + i, 1]), axis([20 + i, 0.6], [40, 0.8])] // 后一句更像第 40 维上的那一句
    const n = 40 + i - both - one
    return [axis([n, 1]), axis([n + 1, 1])]
  })
  const exam = (answers) => {
    const table = new Map(Object.entries(QUIZ).flatMap(([language, pairs]) => pairs.flatMap((pair, i) => pair.map((text, side) => [text, answers[language][i][side]]))))
    return quiz(async (texts) => texts.map((text) => table.get(text)))
  }
  assert.deepEqual(await exam({ zh: pairsOf(5, 0), en: pairsOf(4, 1) }), { zh: true, en: false })
  assert.deepEqual(await exam({ zh: pairsOf(0, 9), en: pairsOf(4, 2) }), { zh: false, en: true })
  // 算不出的那句，跟它有关的两次都不算中
  const without = (n) => pairsOf(10, 0).map(([a, b], i) => [i < n ? null : a, b])
  assert.deepEqual(await exam({ zh: without(5), en: without(6) }), { zh: true, en: false })
  // 说什么都给同一个向量的：全是并列，一次都不算中
  assert.deepEqual(await quiz(async (texts) => texts.map(() => axis([0, 1]))), { zh: false, en: false })
})

test('refreshVectors 的返回里写着；记在认模型那一行，模型没换不再考，换了重考', async (t) => {
  const dir = writeStore(tmp(t), { exp: ROWS }), english = fakeEmbed({ knows: ['en'] })
  assert.deepEqual(await refresh(dir, english), { added: 4, removed: 0, failed: 0, missing: 0, truncated: 0, languages: { zh: false, en: true } })
  assert.equal(english.quizzed, 40)
  assert.deepEqual(vectorLines(dir)[0].languages, { zh: false, en: true })
  assert.deepEqual((await refresh(dir, english)).languages, { zh: false, en: true })
  assert.equal(english.quizzed, 40)
  // 名字没换，底下换了一个
  const both = fakeEmbed({ salt: '另一个' })
  assert.deepEqual((await refresh(dir, both)).languages, { zh: true, en: true })
  assert.deepEqual([both.quizzed, vectorLines(dir)[0].languages], [40, { zh: true, en: true }])
  assert.deepEqual((await refresh(dir, english, { embedKind: 'm2' })).languages, { zh: false, en: true })
  // 空的库也先考，头一回跑就看得见；没有要存的，不写文件
  const empty = tmp(t)
  assert.deepEqual((await refresh(empty, fakeEmbed({ knows: ['zh'] }))).languages, { zh: true, en: false })
  assert.deepEqual(fs.readdirSync(empty), [])
})

test('问句是它不认得的那种话：照字面排，一字不差，说是 language；它认得的那种照用', async (t) => {
  const dir = writeStore(tmp(t), { exp: ROWS })
  for (const [knows, zh, en] of [[['en'], LANGUAGE, { used: true }], [['zh'], { used: true }, LANGUAGE], [[], LANGUAGE, LANGUAGE]]) {
    const embed = fakeEmbed({ knows, salt: knows.join() })
    await refresh(dir, embed)
    // 有汉字就算中文，夹着英文也算
    for (const [query, expected] of [['灯塔', zh], ['the 灯塔 lamp', zh], ['the lighthouse lamp', en]]) {
      const found = await find(dir, query, embed)
      assert.deepEqual(found.vectors, expected, query + '｜' + knows)
      if (!expected.used) assert.equal(plain(found), JSON.stringify(searchMemory(dir, query, all)))
    }
  }
})

test('先说哪个原因：没对上词的说 no-hit，换过模型的说 model；不认得的，还没补完也先说 language', async (t) => {
  const dir = writeStore(tmp(t), { exp: ROWS }), embed = fakeEmbed({ knows: ['en'] })
  assert.equal((await refresh(dir, embed, { max: 1 })).missing, 3)
  assert.deepEqual((await find(dir, '灯塔', embed)).vectors, LANGUAGE)
  assert.deepEqual((await find(dir, 'the lighthouse', embed)).vectors, { used: false, reason: 'missing', missing: 3 })
  assert.deepEqual((await find(dir, '钢琴', embed)).vectors, { used: false, reason: 'no-hit' })
  assert.deepEqual((await find(dir, '灯塔', fakeEmbed({ dim: 32 }))).vectors, { used: false, reason: 'model' })
})

test('考到一半断了：当服务不通，什么都不写，下回从头考；考题里有一句算不出，只算没中', async (t) => {
  const dir = writeStore(tmp(t), { exp: ROWS }), base = fakeEmbed()
  let left = 3 // 认模型的那句，考题的头两次
  await assert.rejects(refresh(dir, async (texts) => { if (left-- <= 0) throw Error('connection reset'); return base(texts) }), { code: 'SEARCH_EMBED_FAILED' })
  assert.equal(fs.existsSync(vectorsFile(dir)), false)
  const picky = fakeEmbed({ refuse: (text) => text === QUIZ.zh[3][1] })
  assert.deepEqual(await refresh(dir, picky), { added: 4, removed: 0, failed: 0, missing: 0, truncated: 0, languages: { zh: true, en: true } })
})

test('考着考着服务出了错：哪怕只差一句，也不存结论，好了从头考', async (t) => {
  const errors = [['service unavailable', 503], ['unauthorized', 401], ...[429, 503, 400].map((status) => ['too many tokens per minute', status])]
  for (const [message, status] of errors) for (const bad of [QUIZ.zh.flat(), [QUIZ.zh[3][1]]]) {
    const dir = writeStore(tmp(t), { exp: ROWS }), base = fakeEmbed(), sick = new Set(bad)
    const embed = async (texts) => { if (texts.some((text) => sick.has(text))) throw Object.assign(Error(message), { status }); return base(texts) }
    await assert.rejects(refresh(dir, embed), { code: 'SEARCH_EMBED_FAILED' }, message)
    assert.equal(fs.existsSync(vectorsFile(dir)), false)
    assert.deepEqual((await refresh(dir, base)).languages, { zh: true, en: true })
  }
})

test('0.48.0 考的没及格：那时限流也算答不上来，重考一次；别的行一个字节不动，考过就记着，不再考', async (t) => {
  for (const knows of [['zh', 'en'], ['en']]) {
    const dir = writeStore(tmp(t), { exp: ROWS }), embed = fakeEmbed({ knows })
    await refresh(dir, embed)
    const [head, ...rest] = fs.readFileSync(vectorsFile(dir), 'utf8').split('\n')
    const { quiz: mark, ...old } = JSON.parse(head)
    const put = (languages) => fs.writeFileSync(vectorsFile(dir), [JSON.stringify({ ...old, languages }), ...rest].join('\n'))
    put({ zh: false, en: true })
    // 正赶上又在限流：先照原来的用，不当服务不通，下回再考
    const before = fs.readFileSync(vectorsFile(dir), 'utf8')
    const busy = async (texts) => { if (texts.some(isQuiz)) throw Object.assign(Error('too many tokens per minute'), { status: 429 }); return embed(texts) }
    assert.deepEqual((await refresh(dir, busy)).languages, { zh: false, en: true })
    assert.equal(fs.readFileSync(vectorsFile(dir), 'utf8'), before)
    embed.quizzed = 0
    assert.deepEqual(await refresh(dir, embed), { added: 0, removed: 0, failed: 0, missing: 0, truncated: 0, languages: { zh: knows.length > 1, en: true } })
    assert.deepEqual([embed.quizzed, fs.readFileSync(vectorsFile(dir), 'utf8').split('\n').slice(1)], [40, rest])
    await refresh(dir, embed)
    assert.equal(embed.quizzed, 40, '只重考一次')
    if (knows.length < 2) continue
    put({ zh: true, en: true })
    await refresh(dir, embed)
    assert.equal(embed.quizzed, 40, '原来就及格的不用重考')
  }
})

test('头一行没写认不认得的：整份当作没算过，下回重考、重算', async (t) => {
  const dir = writeStore(tmp(t), { exp: ROWS }), embed = fakeEmbed()
  await refresh(dir, embed)
  const good = fs.readFileSync(vectorsFile(dir), 'utf8')
  const [head, ...rest] = good.split('\n')
  for (const languages of [undefined, null, {}, { zh: true }, { zh: true, en: 1 }]) {
    fs.writeFileSync(vectorsFile(dir), [JSON.stringify({ ...JSON.parse(head), languages }), ...rest].join('\n'))
    assert.deepEqual((await find(dir, '灯塔', embed)).vectors, { used: false, reason: 'missing', missing: 4 })
    assert.equal((await refresh(dir, embed)).added, 4)
    assert.deepEqual(fs.readFileSync(vectorsFile(dir), 'utf8').split('\n').sort(), good.split('\n').sort())
  }
})

test('MCP 那一头也一样：头一问先考；中文不认得就照字面答，说出来，英文问句照用；往后不再考', async (t) => {
  const dir = writeStore(tmp(t), { exp: ROWS }), embed = fakeEmbed({ knows: ['en'] }), order = []
  const search = createMeaningSearch(dir, { embed: (texts) => { order.push(texts.some(isQuiz) ? '考题' : texts.length <= 2 ? '一句' : '库里的'); return embed(texts) }, embedKind: KIND })
  const first = await search('灯塔', all)
  assert.deepEqual(first.vectors, LANGUAGE)
  assert.equal(plain(first), JSON.stringify(searchMemory(dir, '灯塔', all)))
  assert.deepEqual(order, ['一句', '一句', '考题', '考题', '考题', '考题', '考题', '库里的'], '问句、认模型的那句、考题、库里的')
  assert.deepEqual((await search('the lighthouse', all)).vectors, { used: true })
  assert.deepEqual((await search('守夜', all)).vectors, LANGUAGE)
  assert.equal(embed.quizzed, 40)
})
