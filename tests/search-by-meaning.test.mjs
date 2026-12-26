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
import { PROBE } from '../packages/core/lib/vector-file.js'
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
const isBatch = (texts) => texts.length > 2 && !texts.some(isQuiz) // 成批补库里的（带着认模型的那句），不是在问、在考模型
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
  assert.equal(embed.sent.length, 2 + 1 + 5 + 3 + 1, '问句带着认模型的那句、补之前再问一次那句、五回考题各带一句、三段带一句')
  embed.sent = []
  const second = await search('灯塔的窗', all)
  assert.deepEqual(embed.sent, ['灯塔的窗', PROBE])
  const [vector] = await embed(['灯塔的窗'])
  assert.deepEqual(second, searchMemory(dir, '灯塔的窗', { ...all, vector, embedKind: KIND }), '跟自己算好了交给 searchMemory 一样')
  exp.addExperience(dir, { text: '灯塔又亮了' })
  embed.sent = []
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  assert.deepEqual([embed.sent[0], embed.sent.length, embed.sent[3]], ['灯塔', 5, '灯塔又亮了'])
})

test('库大的：头一问补 27 段，照字面答，说出还差几段；剩下的后台接着补，这时候再问也不等它', { timeout: 30000 }, async (t) => {
  const dir = days(tmp(t), 100), base = fakeEmbed()
  let batches = 0, letGo
  const gate = new Promise((resolve) => { letGo = resolve })
  const embed = async (texts) => { if (isBatch(texts) && ++batches > 3) await gate; return base(texts) }
  const search = open(dir, embed, { wait: 25000 }) // 要是去等后台那截，这条就超时
  const first = await search('第7天', all)
  assert.deepEqual(first.vectors, missing(73))
  assert.equal(plain(first), JSON.stringify(searchMemory(dir, '第7天', all)))
  assert.deepEqual((await search('第8天', all)).vectors, missing(73))
  letGo()
  await until(() => vectorLines(dir).length === 101, '后台补完')
  assert.deepEqual((await search('第7天', all)).vectors, USED)
  assert.equal(base.sent.filter((text) => /^第\d+天，下雨$/.test(text)).length, 100, '一段只算了一回')
})

test('头一截只补这一问看得见的：别的会话那几批挂着不答，也不耽误这一问；放行以后后台补完，考过的不重考', { timeout: 30000 }, async (t) => {
  for (const mine of [1, 0]) {
    const others = Array.from({ length: 40 }, (_, i) => rec('q' + i, '别处第' + i + '句', { min: i, chatKey: 'qq:20002', then: { state: { at: iso(i) } } }))
    const dir = writeStore(tmp(t), { exp: [...others, ...SMALL.slice(0, mine)] }), base = fakeEmbed()
    let letGo
    const gate = new Promise((resolve) => { letGo = resolve })
    const search = open(dir, async (texts) => { if (texts.some((text) => text.startsWith('别处'))) await gate; return base(texts) }, { wait: 25000 })
    assert.deepEqual((await search('灯塔', { allows: (row) => row.chatKey !== 'qq:20002' })).vectors, mine ? USED : { used: false, reason: 'no-hit' })
    assert.equal(vectorLines(dir).length, 1 + mine, '一条都看不见的，也先把考试的结论存下')
    letGo()
    await until(() => vectorLines(dir).length === 41 + mine, '后台补完')
    assert.equal(base.quizzed, 40)
  }
})

test('一次最多收十段的服务：每一批都收得下，头一问就用上，不用一段一段试', async (t) => {
  const dir = days(tmp(t), 20), base = fakeEmbed(), sizes = []
  const search = open(dir, async (texts) => { sizes.push(texts.length); if (texts.length > 10) throw Object.assign(Error('batch size is invalid'), { status: 400 }); return base(texts) })
  assert.deepEqual((await search('第7天', all)).vectors, USED)
  assert.deepEqual(sizes, [2, 1, 10, 10, 10, 10, 5, 10, 10, 3], '问句、认模型的那句、五回考题、三批')
})

test('这一问看不见的，有什么要试的也不耽误它：别的会话里截短过的、那天以后才添的后记，都留给后台', { timeout: 20000 }, async (t) => {
  for (const kind of ['截短过', '后记']) {
    const long = '别处很长的一段。'.repeat(50), base = fakeEmbed()
    const dir = writeStore(tmp(t), { exp: [...SMALL, rec('q', long, { min: 1, chatKey: 'qq:20002', then: { state: { at: iso(1) } } })] })
    const small = (texts) => { if (texts.some((text) => text.length > 250)) throw Error('too long'); return base(texts) }
    await open(dir, small)('灯塔', all)
    await until(() => linesOf(dir, 'q')[0]?.cut === 200, '先截短了存着')
    if (kind === '截短过') exp.addExperience(dir, { text: '灯塔又亮了', chatKey: 'qq:10001' })
    else exp.reviseExperience(dir, { id: SMALL[0].id, thought: '后来才想到的' })
    let letGo
    const gate = new Promise((resolve) => { letGo = resolve }), held = (text) => text.length > 250 || text === '后来才想到的'
    const search = open(dir, async (texts) => { if (texts.some(held)) await gate; return small(texts) }, { wait: 25000 })
    const options = { allows: (row) => row.chatKey !== 'qq:20002', ...(kind === '后记' ? { asOf: iso(60) } : {}) }
    assert.deepEqual((await search('灯塔', options)).vectors, USED, kind)
    letGo()
    await until(async () => { await search('灯塔', all); return vectorLines(dir).length === 1 + 5 }, '后台补上：' + kind)
  }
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

test('回音到了，主线程正忙着没来得及收，闹钟先响了：收一轮再说，不当成服务没答', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), base = fakeEmbed()
  await refreshVectors(dir, { embed: base, embedKind: KIND })
  const busy = (ms) => { for (const end = Date.now() + ms; Date.now() < end;); }
  const search = open(dir, async (texts) => {
    const answered = new Promise((resolve) => fs.stat(dir, resolve)) // 别的线程早早答好，要等事件循环转到收回音那一步才收得到
    queueMicrotask(() => busy(150))
    await answered
    return base(texts)
  }, { wait: 40, readonly: true })
  await new Promise((resolve) => setImmediate(resolve)) // 从这一步出发，事件循环下一站先看闹钟，再收回音
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
})

test('补到半路断了：算好的存下，照字面答；一分钟以后接着补剩下的', async (t) => {
  const dir = days(tmp(t), 60), base = fakeEmbed()
  let clock = 0, left = 8 // 问句、认模型的那句、考题五次、头一批 9 段，再往后就断
  const search = open(dir, async (texts) => { if (left-- <= 0) throw Error('connection reset'); return base(texts) }, { now: () => clock })
  assert.deepEqual((await search('第7天', all)).vectors, missing(51))
  assert.equal(vectorLines(dir).length, 10)
  assert.deepEqual((await search('第7天', all)).vectors, DOWN)
  left = Infinity
  clock = MINUTE
  assert.deepEqual((await search('第7天', all)).vectors, missing(24))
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
  await until(async () => { embed.sent = []; await search('灯塔', all); return embed.sent.length === 2 }, '不再去补')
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
  assert.deepEqual(base.sent, ['灯塔', PROBE])
  exp.addExperience(dir, { text: '灯塔又亮了' })
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  await until(() => refused() === 1, '在后台试一次，不让人等')
  max = 1000
  exp.addExperience(dir, { text: '灯塔又灭了' })
  await until(async () => { await search('灯塔', all); return !('cut' in linesOf(dir, 'long')[0]) }, '收得更长了，重算')
  assert.equal(refused(), 1)
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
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
  await until(async () => { base.sent.length = 0; await search('灯塔', all); return tries === 4 && base.sent.length === 2 }, '又试一趟，歇下来')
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
  assert.deepEqual([embed.sent, fs.existsSync(vectorsFile(dir))], [['灯塔', PROBE], false])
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
  assert.deepEqual(embed.sent, ['灯塔', PROBE])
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
  const good = [1, 2]
  for (const bad of [null, []]) assert.deepEqual((await open(dir, async () => bad)('灯塔', all)).vectors, DOWN, JSON.stringify(bad))
  // 问句的、认模型那句的，哪一个不能用都算。null 是 NaN 写成 JSON 的样子
  for (const bad of [null, '不是向量', [], [0, 0], [1, NaN], [1, null], [1, Infinity]]) for (const pair of [[bad, good], [good, bad]]) {
    assert.deepEqual((await open(dir, async () => pair)('灯塔', all)).vectors, DOWN, JSON.stringify(pair))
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
  assert.equal(other.sent.length, 2 + 2 + 1 + 5 + 3 + 1)
})

test('服务底下换了模型，名字、长短都没变：库没变也认得出来，这一问照字面，下一问全部重算；只读的一直照字面', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), other = fakeEmbed({ salt: '另一个' })
  let embed = fakeEmbed()
  const ask = (texts) => embed(texts)
  const search = open(dir, ask), readonly = open(dir, ask, { readonly: true })
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  assert.deepEqual((await readonly('灯塔', all)).vectors, USED)
  embed = other
  for (let i = 0; i < 2; i++) assert.deepEqual((await readonly('灯塔', all)).vectors, { used: false, reason: 'model' })
  const found = await search('灯塔', all)
  assert.deepEqual(found.vectors, { used: false, reason: 'model' })
  assert.equal(plain(found), JSON.stringify(searchMemory(dir, '灯塔', all)))
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  assert.deepEqual((await readonly('灯塔', all)).vectors, USED)
})

test('头一趟补到一半，服务底下换了模型：一次都不拿两个模型混着排', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), old = fakeEmbed(), other = fakeEmbed({ salt: '另一个' })
  let clock = 0, swapped = false
  const search = open(dir, async (texts) => { swapped ||= isBatch(texts); return (swapped ? other : old)(texts) }, { now: () => clock })
  const first = await search('灯塔', all)
  assert.equal(first.vectors.used, false)
  assert.equal(plain(first), JSON.stringify(searchMemory(dir, '灯塔', all)))
  assert.deepEqual(vectorLines(dir).filter((line) => line.type === 'text'), [])
  clock = MINUTE
  const [vector] = await other(['灯塔'])
  assert.deepEqual(await search('灯塔', all), searchMemory(dir, '灯塔', { ...all, vector, embedKind: KIND }))
  assert.equal(vectorLines(dir).length, 4)
})

// 坏的只有库里那一段（或者考题），认模型的那句、问句都好好的
test('补的时候服务给了不能用的：不是数、少一维、少给一个，歇一分钟再试，好了就用上；不当成太长，不截短', async (t) => {
  const bad = { 不是数: (vector) => [NaN, ...vector.slice(1)], 少一维: (vector) => vector.slice(1), 全是零: (vector) => vector.map(() => 0), 大得溢出: (vector) => [1e308, ...vector.slice(1)], 少给一个: () => undefined }
  for (const [name, spoil] of Object.entries(bad)) {
    const dir = writeStore(tmp(t), { exp: [...SMALL, alone('odd', '灯塔的锁锈住了。'.repeat(60), 9)] }), base = fakeEmbed(), sizes = new Set()
    let clock = 0, broken = true
    const search = open(dir, async (texts) => {
      const vectors = await base(texts)
      for (const text of texts) if (text.startsWith('灯塔的锁')) sizes.add(text.length)
      return broken ? vectors.map((vector, i) => texts[i].startsWith('灯塔的锁') ? spoil(vector) : vector).filter(Boolean) : vectors
    }, { now: () => clock })
    assert.deepEqual((await search('灯塔', all)).vectors, missing(1), name)
    await until(async () => { base.sent.length = 0; await search('灯塔', all); return base.sent.length === 2 }, '歇下来')
    assert.deepEqual([...sizes], [480], name + '：没有截短了再问')
    broken = false
    clock = MINUTE
    assert.deepEqual((await search('灯塔', all)).vectors, USED, name)
  }
})

test('服务给回来的问句向量大得归不了一：也算不通，照字面答，不报成参数错', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), base = fakeEmbed()
  const search = open(dir, async (texts) => (await base(texts)).map((vector, i) => texts[i] === '灯塔' ? [1e50, ...vector.slice(1)] : vector))
  const found = await search('灯塔', all)
  assert.deepEqual(found.vectors, DOWN)
  assert.equal(plain(found), JSON.stringify(searchMemory(dir, '灯塔', all)))
})

test('连接断在半路：当场再问一次，接着用；两次都断才算不通。没开的服务不多问', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), base = fakeEmbed()
  let drops = 0, asked = 0, code = 'ECONNRESET'
  const embed = async (texts) => { asked++; if (drops-- > 0) throw Object.assign(TypeError('fetch failed'), { cause: { code } }); return base(texts) }
  for (code of ['ECONNRESET', 'UND_ERR_SOCKET', 'EPIPE']) {
    drops = 1
    exp.addExperience(dir, { text: '灯塔又亮了' })
    assert.deepEqual((await open(dir, embed)('灯塔', all)).vectors, USED, code)
  }
  for (const [error, times] of [['ECONNRESET', 2], ['ECONNREFUSED', 1]]) {
    code = error
    drops = 2
    asked = 0
    assert.deepEqual((await open(dir, embed)('灯塔', all)).vectors, DOWN)
    assert.equal(asked, times, error)
  }
  // 认模型那句单独问的那一回断了，也一样
  exp.addExperience(dir, { text: '灯塔又灭了' })
  let once = true
  assert.deepEqual((await open(dir, async (texts) => {
    if (once && texts.length === 1 && texts[0] === PROBE) { once = false; throw Object.assign(Error('other side closed'), { code: 'ECONNRESET' }) }
    return base(texts)
  })('灯塔', all)).vectors, USED)
  assert.equal(once, false)
})

test('服务一次只收一段：分开问，照样用得上；往后都分开问，不再多碰一次壁', async (t) => {
  const refuse = (status) => () => { throw Object.assign(Error('batch size must be 1'), { status }) }
  for (const [name, more] of [['回 400', refuse(400)], ['回 422', refuse(422)], ['只回头一段的', (vectors) => vectors.slice(0, 1)]]) {
    const dir = writeStore(tmp(t), { exp: SMALL }), base = fakeEmbed(), asked = []
    const { signal } = new AbortController()
    const search = open(dir, async (texts, given) => {
      assert.equal(given, signal)
      if (!texts.some(isQuiz)) asked.push(texts.length)
      const vectors = await base(texts)
      return texts.length > 1 ? more(vectors) : vectors
    }, { signal })
    assert.deepEqual((await search('灯塔', all)).vectors, USED, name)
    asked.length = 0
    assert.deepEqual((await search('灯塔的窗', all)).vectors, USED, name)
    assert.deepEqual(asked, [1, 1], name)
    asked.length = 0
    exp.setSealed(dir, { id: 'v1', sealed: true })
    base.down = true
    assert.deepEqual((await search('灯塔', all)).vectors, DOWN, name)
    assert.deepEqual(asked, [1], '没开的服务只问一次')
  }
  // 两段一起、分开都不收的，才算不通；下一回还是先一起问
  const dir = writeStore(tmp(t), { exp: SMALL }), asked = []
  const search = open(dir, async (texts) => { asked.push(texts.length); throw Object.assign(Error('bad request'), { status }) }, { quiet: 0 })
  let status = 400
  for (let i = 0; i < 2; i++) assert.deepEqual((await search('灯塔', all)).vectors, DOWN)
  assert.deepEqual(asked, [2, 1, 2, 1])
  // 没有这个模型、钥匙不对、忙不过来的，分开问也没用
  for (status of [404, 401, 429]) { asked.length = 0; await search('灯塔', all); assert.deepEqual(asked, [2], String(status)) }
})

test('只有一回没收两段一起的，偏偏答得又慢：下一问照字面，再下一问又一起问，不会从此都用不上', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), base = fakeEmbed(), asked = []
  let refuse = false
  const search = open(dir, async (texts) => {
    asked.push(texts.length)
    if (refuse && texts.length > 1) { refuse = false; throw Object.assign(Error('bad request'), { status: 400 }) }
    await new Promise((resolve) => setTimeout(resolve, 300)) // 问一次 0.3 秒，等 0.5 秒：一起问赶得上，分开问赶不上
    return base(texts)
  }, { wait: 500, quiet: 0 })
  // 回来的是：头一次送了几段，用没用上。等上一问还在路上的都到了再问下一句
  const next = async () => { asked.length = 0; const { vectors } = await search('灯塔', all); await new Promise((resolve) => setTimeout(resolve, 700)); return [asked[0], vectors.used] }
  await refreshVectors(dir, { embed: base, embedKind: KIND })
  assert.deepEqual(await next(), [2, true])
  refuse = true
  assert.deepEqual(await next(), [2, false])
  assert.deepEqual(await next(), [1, false], '记着要分开问，没赶上')
  assert.deepEqual(await next(), [2, true])
})

test('分开问的时候连接断在半路：也当场再问一次', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), base = fakeEmbed(), search = open(dir, async (texts) => {
    if (texts.length > 1) throw Object.assign(Error('batch size must be 1'), { status: 400 })
    if (drop && !isQuiz(texts[0])) { drop = false; throw Object.assign(Error('other side closed'), { code: 'ECONNRESET' }) }
    return base(texts)
  })
  let drop = false
  await refreshVectors(dir, { embed: base, embedKind: KIND })
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  drop = true
  assert.deepEqual((await search('灯塔', all)).vectors, USED)
  assert.equal(drop, false)
})

test('问句末尾的表情劈成了两半：送去之前换成认得的字，照样用得上', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), base = fakeEmbed()
  const strict = async (texts) => { if (texts.some((text) => !text.isWellFormed())) throw Object.assign(Error('invalid unicode'), { status: 400 }); return base(texts) }
  assert.deepEqual((await open(dir, strict)('灯塔' + '🌊'.slice(0, 1), all)).vectors, USED)
  assert.equal(base.sent[0], '灯塔\ufffd')
})

test('只封存、只解封、只添后记，下一问都会去清、去补', async (t) => {
  const dir = writeStore(tmp(t), { exp: SMALL }), search = open(dir, fakeEmbed())
  const next = async () => { assert.deepEqual((await search('灯塔', all)).vectors, USED); return linesOf(dir, 'v1').length }
  assert.equal(await next(), 1)
  exp.setSealed(dir, { id: 'v1', sealed: true })
  assert.equal(await next(), 0)
  exp.setSealed(dir, { id: 'v1', sealed: false })
  assert.equal(await next(), 1)
  exp.reviseExperience(dir, { id: 'v1', thought: '现在觉得那天风很大' })
  assert.equal(await next(), 2)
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

test('叫停的信号每一次请求都带着：问句、头一截、后台那截', async (t) => {
  const dir = days(tmp(t), 100), base = fakeEmbed(), stop = new AbortController(), kinds = new Set()
  await open(dir, (texts, signal) => {
    assert.equal(signal, stop.signal)
    kinds.add(texts.includes('第7天') ? '问句' : isBatch(texts) ? '补' : '别的')
    return base(texts)
  }, { signal: stop.signal })('第7天', all)
  await until(() => vectorLines(dir).length === 101, '后台补完')
  assert.equal(kinds.size, 3)
})

test('叫停了：后台补到手上这一批为止，存好，不再往下问；再开一次，从停下的地方接着补', async (t) => {
  const dir = days(tmp(t), 100), base = fakeEmbed(), stop = new AbortController()
  let batches = 0
  const embed = async (texts) => { if (isBatch(texts) && ++batches === 4) stop.abort(); return base(texts) }
  await open(dir, embed, { signal: stop.signal })('第7天', all)
  await until(() => vectorLines(dir).length === 1 + 36, '停下、存好')
  await new Promise((resolve) => setTimeout(resolve, 30))
  assert.deepEqual([batches, vectorLines(dir).length], [4, 37])

  const again = fakeEmbed(), search = open(dir, again)
  assert.deepEqual((await search('第7天', all)).vectors, missing(37), '还剩 64 段，先补 27 段')
  await until(() => vectorLines(dir).length === 101, '后台补完')
  assert.equal(again.sent.filter((text) => /^第\d+天，下雨$/.test(text)).length, 64, '算过的不再送去')
  assert.deepEqual((await search('第7天', all)).vectors, USED)
})
