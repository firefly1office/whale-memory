// memory_search 接上算向量的服务以后：先补缺的再查，服务不通、半路断、答得慢都不让人干等。服务和时钟都是假的，数据全是虚构的。
// 排先后在 search-meaning.test.mjs，存取在 vectors.test.mjs，真起 MCP、HTTP 服务的在 memory-search-mcp-vector.test.mjs。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { outerWriteLockPath } from '../packages/core/lib/file-lock.js'
import { searchMemory } from '../packages/core/lib/memory-search.js'
import { refreshVectors } from '../packages/core/lib/refresh-vectors.js'
import { createMeaningSearch } from '../packages/core/lib/search-by-meaning.js'
import * as exp from '../packages/core/lib/self-experience.js'
import { DB_FILE } from '../packages/core/lib/sqlite-store.js'
import { iso, rec, tmp, writeStore } from './_memory-search-helpers.mjs'
import { fakeEmbed, isQuiz, linesOf, vectorLines, vectorsFile } from './_vectors-helpers.mjs'

const KIND = 'm1'
const all = { allows: () => true }
const MINUTE = 60000
const USED = { used: true }
const DOWN = { used: false, reason: 'service' }
const missing = (n) => ({ used: false, reason: 'missing', missing: n })
const plain = ({ vectors, ...rest }) => JSON.stringify(rest)
const alone = (id, text, min) => rec(id, text, { min, then: { state: { at: iso(min) } } })
const SMALL = ['灯塔的窗坏了', '守夜的人换了灯', '晚饭吃的面'].map((text, i) => alone('v' + i, text, i))
const days = (dir, count) => writeStore(dir, { exp: Array.from({ length: count }, (_, i) => alone('d' + i, '第' + i + '天，下雨', i)) })
const open = (dir, embed, more = {}) => createMeaningSearch(dir, { embed, embedKind: KIND, ...more })
const isBatch = (texts) => texts.length > 1 && !texts.some(isQuiz) // 成批补库里的，不是在考模型
async function until(ok, what) {
  for (const end = Date.now() + 10000; !await ok();) {
    assert.ok(Date.now() < end, '一直没等到：' + what)
    await new Promise((resolve) => setTimeout(resolve, 5))
  }
}

test('头一问先补上缺的，当场就用上；库没变，下一问只算问句；新写一条，只补那一条', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), embed = fakeEmbed()
  const search = open(dir, embed)
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  assert.equal(embed.sent.length, 1 + 1 + 3, '问句、认模型的那句、三段')
  embed.sent = []
  const second = await search('灯塔的窗', all)
  assert.deepEqual(embed.sent, ['灯塔的窗'])
  const [vector] = await embed(['灯塔的窗'])
  assert.deepEqual(second, searchMemory(dir, '灯塔的窗', { ...all, vector, embedKind: KIND }), '跟自己算好了交给 searchMemory 一样')
  exp.addExperience(dir, { text: '灯塔又亮了' })
  embed.sent = []
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  assert.deepEqual([embed.sent[0], embed.sent.length, embed.sent[2]], ['灯塔', 3, '灯塔又亮了'])
})

test('库大的：头一问补 32 段，照字面答，说出还差几段；剩下的后台接着补，这时候再问也不等它', { timeout: 30000 }, async (t) => {
  const dir = days(tmp(t), 100), base = fakeEmbed()
  let batches = 0, letGo
  const gate = new Promise((resolve) => { letGo = resolve })
  const embed = async (texts) => { if (isBatch(texts) && ++batches > 2) await gate; return base(texts) }
  const search = open(dir, embed, { wait: 25000 }) // 要是去等后台那截，这条就超时
  const first = await search('第7天', all)
  assert.deepEqual(first.vectors, missing(68))
  assert.equal(plain(first), JSON.stringify(searchMemory(dir, '第7天', all)))
  assert.deepEqual((await search('第8天', all)).vectors, missing(68))
  letGo()
  await until(() => vectorLines(dir).length === 101, '后台补完')
  assert.deepEqual((await search('第7天', all)).vectors, USED)
  assert.equal(base.sent.filter((text) => /^第\d+天，下雨$/.test(text)).length, 100, '一段只算了一回')
})

test('服务不通：照字面答，说是服务的缘故；一分钟内不再去问，过了再试', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), base = fakeEmbed()
  let clock = 5, asked = 0
  const search = open(dir, async (texts) => { asked++; return base(texts) }, { now: () => clock })
  base.down = true
  const first = await search('灯塔', all)
  assert.deepEqual(first.vectors, DOWN)
  assert.equal(plain(first), JSON.stringify(searchMemory(dir, '灯塔', all)))
  assert.equal(fs.existsSync(vectorsFile(dir)), false)
  base.down = false
  clock += MINUTE - 1
  assert.deepEqual((await search('灯塔', all)).vectors, DOWN)
  assert.equal(asked, 1, '这一分钟里没再去问')
  clock += 1
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
})

test('挂住不答：等到点就照字面答；来晚了的回音也算数，趁这工夫把库补上，下一问就用上', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), base = fakeEmbed()
  let asked = 0, answer
  const slow = new Promise((resolve) => { answer = resolve })
  const search = open(dir, async (texts) => { if (++asked === 1) await slow; return base(texts) }, { wait: 40 })
  assert.deepEqual((await search('灯塔', all)).vectors, DOWN)
  assert.deepEqual((await search('灯塔', all)).vectors, DOWN)
  assert.equal(asked, 1)
  answer()
  await until(() => vectorLines(dir).length === 4, '迟到以后补库')
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
})

test('补到半路断了：算好的存下，照字面答；一分钟以后接着补剩下的', async (t) => {
  const dir = days(tmp(t), 60), base = fakeEmbed()
  let clock = 0, left = 7 // 问句、认模型的那句、考题四次、头一批 16 段，再往后就断
  const search = open(dir, async (texts) => { if (left-- <= 0) throw Error('connection reset'); return base(texts) }, { now: () => clock })
  assert.deepEqual((await search('第7天', all)).vectors, missing(44))
  assert.equal(vectorLines(dir).length, 17)
  assert.deepEqual((await search('第7天', all)).vectors, DOWN)
  left = Infinity
  clock = MINUTE
  assert.deepEqual((await search('第7天', all)).vectors, missing(12))
  await until(() => vectorLines(dir).length === 61, '剩下的在后台补完')
  assert.deepEqual((await search('第7天', all)).vectors, USED)
  assert.equal(new Set(vectorLines(dir).map((line) => line.id)).size, 61)
})

test('有一段算不出：这个进程里只试一回，后来写了新的也不再试它；换个收得下的服务重开，就补上了', async (t) => {
  const long = '很长的一段。'.repeat(50)
  const dir = writeStore(tmp(t), { exp: [...SMALL, alone('long', long, 9)] }), embed = fakeEmbed({ refuse: (text) => text.startsWith('很长的一段') })
  const search = open(dir, embed)
  const tries = () => embed.sent.filter((text) => text.startsWith('很长的一段')).length
  assert.deepEqual((await search('灯塔', all)).vectors, missing(1))
  assert.equal(tries(), 3, '跟着那一批一回，单独一回，截到 200 字一回')
  exp.addExperience(dir, { text: '灯塔又亮了' })
  await until(async () => (await search('灯塔', all)).vectors.missing === 1 && vectorLines(dir).length === 5, '新写的补上')
  // 能试的都试过了，库也没变：往后只算问句
  await until(async () => { embed.sent = []; await search('灯塔', all); return embed.sent.length === 1 }, '不再去补')
  assert.equal(tries(), 0)
  assert.deepEqual((await open(dir, fakeEmbed())('灯塔', all)).vectors, USED)
})

test('太长的截短了算，当场就用上；没写新的就不再问它，写了新的才拿一段试一次收不收得更长', async (t) => {
  const long = '很长的一段。'.repeat(50), base = fakeEmbed()
  const dir = writeStore(tmp(t), { exp: [...SMALL, alone('long', long, 9)] })
  let max = 250
  const search = open(dir, async (texts) => { if (texts.some((text) => text.length > max)) { base.sent.push('没收下'); throw Error('too long') } return base(texts) })
  const refused = () => base.sent.filter((text) => text === '没收下').length
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  assert.deepEqual([linesOf(dir, 'long')[0].cut, refused()], [200, 2])
  base.sent.length = 0
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  assert.deepEqual(base.sent, ['灯塔'])
  exp.addExperience(dir, { text: '灯塔又亮了' })
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  assert.equal(refused(), 1)
  max = 1000
  exp.addExperience(dir, { text: '灯塔又灭了' })
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  assert.equal('cut' in linesOf(dir, 'long')[0], false)
})

test('单单一段赶上服务出错：别的照补；一分钟以后再试它，好了就用上，不用重开', async (t) => {
  const dir = writeStore(tmp(t), { exp: [...SMALL, alone('odd', '灯塔的锁锈住了', 9)] }), base = fakeEmbed()
  let clock = 0, broken = true, tries = 0
  const search = open(dir, async (texts) => {
    if (!texts.includes('灯塔的锁锈住了')) return base(texts)
    tries++
    if (broken) throw Object.assign(Error('internal error'), { status: 500 })
    return base(texts)
  }, { now: () => clock })
  assert.deepEqual((await search('灯塔', all)).vectors, missing(1))
  assert.equal(vectorLines(dir).length, 4)
  // 后台紧接着又试一趟，每趟跟着那一批一回、单独一回；还不行，就歇一分钟
  await until(async () => { base.sent.length = 0; await search('灯塔', all); return tries === 4 && base.sent.length === 1 }, '又试一趟，歇下来')
  broken = false
  clock = MINUTE - 1
  assert.deepEqual((await search('灯塔', all)).vectors, missing(1))
  assert.equal(tries, 4)
  clock = MINUTE
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
})

test('只读：不补、不写文件；别处算好的照用', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), embed = fakeEmbed()
  const search = open(dir, embed, { readonly: true })
  assert.deepEqual((await search('灯塔', all)).vectors, missing(3))
  assert.deepEqual([embed.sent, fs.existsSync(vectorsFile(dir))], [['灯塔'], false])
  await refreshVectors(dir, { embed, embedKind: KIND })
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
})

test('写锁被别人占着：不卡在锁上，照字面答；一分钟以后再补', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), embed = fakeEmbed(), lock = outerWriteLockPath(dir)
  let clock = 0
  const search = open(dir, embed, { now: () => clock })
  fs.mkdirSync(lock)
  t.after(() => fs.rmSync(lock, { recursive: true, force: true }))
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, hostname: os.hostname(), token: '别人的', at: Date.now() }))
  const began = Date.now()
  assert.deepEqual((await search('灯塔', all)).vectors, missing(3))
  assert.ok(Date.now() - began < 5000, '库里等锁默认等 30 秒，这里不能等那么久')
  fs.rmSync(lock, { recursive: true })
  embed.sent = []
  await search('灯塔', all)
  assert.deepEqual(embed.sent, ['灯塔'])
  clock = MINUTE
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
})

test('参数不对当场报错，不去问服务；SQLite 库、库读不出来，报的还是原来那几种', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), embed = fakeEmbed(), search = open(dir, embed)
  for (const [query, options] of [['', all], ['灯'.repeat(501), all], ['灯塔', {}], ['灯塔', { ...all, limit: 0 }], ['灯塔', { ...all, asOf: '昨天' }]]) {
    await assert.rejects(search(query, options), { code: 'SEARCH_ARG_INVALID' })
  }
  assert.deepEqual(embed.sent, [])
  const sqlite = writeStore(tmp(t), { exp: SMALL }), broken = writeStore(tmp(t), { exp: [...SMALL, '{坏了'] })
  fs.writeFileSync(path.join(sqlite, DB_FILE), '')
  await assert.rejects(open(sqlite, embed)('灯塔', all), { code: 'SEARCH_BACKEND_UNSUPPORTED' })
  await assert.rejects(open(broken, embed)('灯塔', all), { code: 'SEARCH_STORE_UNREADABLE' })
})

test('服务给回来的问句向量不能用，也算不通，不报成参数错', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL })
  for (const bad of [null, [], [null], ['不是向量'], [[]], [[0, 0]], [[1, NaN]], [[1, Infinity]]]) {
    assert.deepEqual((await open(dir, async () => bad)('灯塔', all)).vectors, DOWN, JSON.stringify(bad))
  }
  assert.deepEqual((await open(dir, () => { throw Error('同步抛的') })('灯塔', all)).vectors, DOWN)
})

test('服务底下换了模型、长短变了：这一问照字面，下一问全部重算', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), other = fakeEmbed({ dim: 32 })
  let embed = fakeEmbed()
  const search = open(dir, (texts) => embed(texts))
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  embed = other
  assert.deepEqual((await search('灯塔', all)).vectors, { used: false, reason: 'model' })
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  assert.equal(other.sent.length, 1 + 1 + 1 + 3)
})

test('正等着向量的时候封存了：不交出来，也不算它缺', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), base = fakeEmbed()
  let sealed = false
  const search = open(dir, async (texts) => {
    if (isBatch(texts) && !sealed) sealed = exp.setSealed(dir, { id: 'v0', sealed: true }).ok
    return base(texts)
  })
  const result = await search('灯塔 守夜', all)
  assert.ok(sealed)
  assert.deepEqual(result.vectors, USED)
  assert.ok(!JSON.stringify(result).includes('窗坏了'))
  assert.equal(linesOf(dir, 'v0').length, 0)
})

test('叫停了：后台补到手上这一批为止，存好，不再往下问；再开一次，从停下的地方接着补', async (t) => {
  const dir = days(tmp(t), 100), base = fakeEmbed(), stop = new AbortController()
  let batches = 0
  const embed = async (texts) => { if (isBatch(texts) && ++batches === 4) stop.abort(); return base(texts) }
  await open(dir, embed, { signal: stop.signal })('第7天', all)
  await until(() => vectorLines(dir).length === 1 + 64, '停下、存好')
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual([batches, vectorLines(dir).length], [4, 65])

  const again = fakeEmbed(), search = open(dir, again)
  assert.deepEqual((await search('第7天', all)).vectors, missing(4), '还剩 36 段，先补 32 段')
  await until(() => vectorLines(dir).length === 101, '后台补完')
  assert.equal(again.sent.filter((text) => /^第\d+天，下雨$/.test(text)).length, 36, '算过的不再送去')
  assert.deepEqual((await search('第7天', all)).vectors, USED)
})
