// 一段字太长，向量服务收不下：减半再试，最短到 200 字，记下只算了开头多少。连不上、超时、回 5xx 的不算太长，不截短。
// 服务是本机起的替身，数据全是虚构的。存、取、删在 vectors.test.mjs；MCP 那边隔多久再试在 search-by-meaning.test.mjs。
import assert from 'node:assert/strict'
import { once } from 'node:events'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { localEmbedder } from '../packages/core/lib/dual-recall.js'
import { searchMemory } from '../packages/core/lib/memory-search.js'
import { fillVectors, refreshVectors } from '../packages/core/lib/refresh-vectors.js'
import * as exp from '../packages/core/lib/self-experience.js'
import { rec, tmp, writeStore } from './_memory-search-helpers.mjs'
import { fakeEmbed, linesOf, vectorLines, vectorsFile } from './_vectors-helpers.mjs'

const KIND = 'm1'
const DAMP = '雨下了一整天，灯塔里又潮又冷。'
const words = (count) => DAMP.repeat(Math.ceil(count / DAMP.length)).slice(0, count)
const size = (text) => [...text].length
const over = (texts, max) => texts.some((text) => size(text) > max)
const refresh = async (dir, embed, more = {}) => { const { languages, ...rest } = await refreshVectors(dir, { embed, embedKind: KIND, ...more }); return rest }
const cuts = (dir, id) => linesOf(dir, id).map(({ cut }) => cut)

// 四段：一条长的带一条长后记，两条短的。长的 1,800 字，后记 700 字
const LONG = words(1800), NOTE = words(700)
function store(t) {
  const dir = tmp(t)
  const { id } = exp.addExperience(dir, { text: LONG })
  assert.equal(exp.reviseExperience(dir, { id, thought: NOTE }).ok, true)
  exp.addExperience(dir, { text: '书桌搬到窗边' })
  exp.addExperience(dir, { text: '今天下雨' })
  return { dir, id }
}

// 替身：一批里有一段超过 max 字，就照 refuse 的写法回绝。asked 是它收到的每一批；singles(字) 是单独问那一段时，每次送了多少字
async function service(t, refuse, max = 500) {
  const base = fakeEmbed()
  const state = { max, asked: [], singles: (text) => state.asked.filter((batch) => batch.length === 1 && size(batch[0]) > 20 && text.startsWith(batch[0])).map(([one]) => size(one)) }
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { input } = JSON.parse(raw)
    state.asked.push(input)
    if (over(input, state.max)) return refuse(res)
    const data = (await base(input)).map((embedding, index) => ({ index, embedding }))
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ data }))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => { server.closeAllConnections(); server.close() })
  return Object.assign(state, { embed: localEmbedder(server.address().port, KIND) })
}
const answer = (status, body = '') => (res) => res.writeHead(status).end(body)
const TOO_LARGE = '{"error":{"code":500,"message":"input is too large to process. increase the physical batch size"}}'

for (const [name, refuse] of [
  ['回 400', answer(400, '{"error":"bad request"}')],
  ['回 413', answer(413)],
  ['回 500，正文写 too large', answer(500, TOO_LARGE)]
]) {
  test(name + '：单独问，减半再试，算得出就用；记下截到多少字，原文不动', async (t) => {
    const { dir, id } = store(t), model = await service(t, refuse)
    const files = ['self-experience.jsonl', 'later-events.jsonl'].map((file) => path.join(dir, file))
    const before = files.map((file) => fs.readFileSync(file, 'utf8'))
    assert.deepEqual(await refresh(dir, model.embed), { added: 4, removed: 0, failed: 0, missing: 0, truncated: 2 })
    assert.deepEqual([model.singles(LONG), cuts(dir, id)], [[1800, 900, 450, 700, 350], [450, 350]])
    assert.equal(vectorLines(dir).filter((line) => 'cut' in line).length, 2, '整段算的不写 cut')
    assert.deepEqual(files.map((file) => fs.readFileSync(file, 'utf8')), before)
    // 照样按意思找，交出来的是整段原文
    const [vector] = await model.embed(['灯塔里潮不潮'])
    const found = searchMemory(dir, '灯塔里潮不潮', { allows: () => true, vector, embedKind: KIND })
    assert.deepEqual(found.vectors, { used: true })
    assert.ok(found.text.includes(LONG))
  })
}

test('减到 200 字还不收，才算这段算不出；本来就不到 200 字的不截', async (t) => {
  const { dir, id } = store(t), model = await service(t, answer(400), 150)
  const short = '灯'.repeat(180)
  exp.addExperience(dir, { text: short })
  assert.deepEqual(await refresh(dir, model.embed), { added: 2, removed: 0, failed: 3, missing: 3, truncated: 0 })
  assert.deepEqual([model.singles(LONG), model.singles(short)], [[1800, 900, 450, 225, 200, 700, 350, 200], [180]])
  assert.deepEqual(cuts(dir, id), [])
  const [vector] = await model.embed(['灯塔'])
  assert.deepEqual(searchMemory(dir, '灯塔', { allows: () => true, vector, embedKind: KIND }).vectors, { used: false, reason: 'missing', missing: 3 })
})

for (const [name, refuse] of [['回 500', answer(500, '{"error":"NaN"}')], ['回 503', answer(503)], ['回 429', answer(429)], ['断开', (res) => res.destroy()]]) {
  test('单单那一段' + name + '：不当太长，不截短，照样说算不出，别的照存', async (t) => {
    const { dir } = store(t), model = await service(t, refuse), skip = new Set()
    const { left, failed, truncated, added, missing } = await fillVectors(dir, { embed: model.embed, embedKind: KIND, skip })
    assert.deepEqual({ added, failed, missing, truncated, left }, { added: 2, failed: 2, missing: 2, truncated: 0, left: 2 })
    assert.deepEqual([model.singles(LONG), skip.size], [[1800, 700], 0], '下回还该试')
    model.max = Infinity
    assert.deepEqual(await refresh(dir, model.embed), { added: 2, removed: 0, failed: 0, missing: 0, truncated: 0 })
  })
}

test('嫌问得太勤，不当成字太长：回 400、500、503，正文写 too many tokens per minute，都不截短，好了整段算', async (t) => {
  for (const status of [400, 500, 503]) {
    const { dir, id } = store(t), model = await service(t, answer(status, '{"error":"Rate limit reached: too many tokens per minute"}'))
    assert.deepEqual(await refresh(dir, model.embed), { added: 2, removed: 0, failed: 2, missing: 2, truncated: 0 })
    assert.deepEqual(model.singles(LONG), [1800, 700])
    model.max = Infinity
    assert.deepEqual(await refresh(dir, model.embed), { added: 2, removed: 0, failed: 0, missing: 0, truncated: 0 })
    assert.deepEqual(cuts(dir, id), [undefined, undefined])
  }
})

test('服务没开：原样报错，只问了一次，什么都不写', async (t) => {
  const { dir } = store(t), server = http.createServer().listen(0, '127.0.0.1')
  await once(server, 'listening')
  const { port } = server.address()
  await new Promise((resolve) => server.close(resolve))
  const embed = localEmbedder(port, KIND)
  let asked = 0
  await assert.rejects(refreshVectors(dir, { embed: (texts) => { asked++; return embed(texts) }, embedKind: KIND }), { code: 'SEARCH_EMBED_FAILED' })
  assert.deepEqual([asked, fs.existsSync(vectorsFile(dir))], [1, false])
})

test('自己写的 embed：说得出是连不上、超时、5xx 的不截短；别的当它太长', async (t) => {
  // 这个时钟自己不留住进程，等它的时候得另放一个
  const timeout = async () => { const signal = AbortSignal.timeout(1); while (!signal.aborted) await new Promise((resolve) => setTimeout(resolve, 5)); throw signal.reason }
  const fail = (message, more) => () => { throw Object.assign(Error(message), more) }
  for (const [name, stop, cut] of [
    ['没说为什么', fail('nope'), true], ['消息里说太长', fail('This model\'s maximum context length is 8192 tokens', { status: 500 }), true],
    ['400', fail('bad request', { status: 400 }), true], ['422', fail('invalid', { status: 422 }), true], ['抛的不是 Error', () => { throw null }, true],
    ['503', fail('overloaded', { status: 503 }), false], ['429', fail('slow down', { status: 429 }), false], ['408', fail('late', { status: 408 }), false],
    ['400，说太勤', fail('too many tokens per minute', { status: 400 }), false],
    ['嫌太长，又把原文抄在报错里', fail('input too long: 转速 5000 RPM，rate limit，quota', { status: 422 }), true],
    ['超时', timeout, false], ['连不上', fail('connect ECONNREFUSED 127.0.0.1:1', { code: 'ECONNREFUSED' }), false], ['只有代码', fail('', { code: 'ETIMEDOUT' }), false]
  ]) {
    const dir = writeStore(tmp(t), { exp: [rec('long', LONG)] }), base = fakeEmbed(), sent = []
    const embed = async (texts) => { if (!over(texts, 500)) return base(texts); sent.push(size(texts[0])); return stop() }
    assert.deepEqual(await refresh(dir, embed), { added: +cut, removed: 0, failed: +!cut, missing: +!cut, truncated: +cut }, name)
    assert.deepEqual(sent, cut ? [1800, 1800, 900] : [1800, 1800], name)
  }
})

test('服务没换：下回只拿一段、照当初没收下的长短试一次，文件不动；换了收得更长的，截短过的全部重算', async (t) => {
  const { dir, id } = store(t), model = await service(t, answer(400))
  await refresh(dir, model.embed)
  const [{ mtimeMs }, text] = [fs.statSync(vectorsFile(dir)), fs.readFileSync(vectorsFile(dir), 'utf8')]
  model.asked = []
  assert.deepEqual(await refresh(dir, model.embed), { added: 0, removed: 0, failed: 0, missing: 0, truncated: 2 })
  assert.deepEqual([model.asked.length, size(model.asked[1][0])], [2, 900], '认模型的那句，和这一段')
  assert.equal(fs.statSync(vectorsFile(dir)).mtimeMs, mtimeMs)

  model.max = 1000
  assert.deepEqual(await refresh(dir, model.embed), { added: 2, removed: 2, failed: 0, missing: 0, truncated: 1 })
  assert.deepEqual(cuts(dir, id), [900, undefined])
  model.max = 5000
  // 先补缺的，再重算截短过的；一回只许算一段，就留到下一回
  exp.addExperience(dir, { text: '灯又亮了' })
  assert.deepEqual(await refresh(dir, model.embed, { max: 1 }), { added: 1, removed: 0, failed: 0, missing: 0, truncated: 1 })
  assert.deepEqual(await refresh(dir, model.embed), { added: 1, removed: 1, failed: 0, missing: 0, truncated: 0 })
  assert.deepEqual(cuts(dir, id), [undefined, undefined])
  model.asked = []
  await refresh(dir, model.embed)
  assert.equal(model.asked.length, 1)
  // 别处收得短的，已经算好的留着
  model.max = 300
  assert.deepEqual(await refresh(dir, model.embed), { added: 0, removed: 0, failed: 0, missing: 0, truncated: 0 })
  assert.notEqual(fs.readFileSync(vectorsFile(dir), 'utf8'), text)
})

test('正好差一个字收不下的，下回不会以为换了服务；换了模型，截短过的也重算', async (t) => {
  for (const [length, max, cut] of [[1001, 1000, 501], [300, 299, 200], [401, 400, 201]]) {
    const dir = writeStore(tmp(t), { exp: [rec('long', words(length))] }), base = fakeEmbed()
    const embed = async (texts) => { if (over(texts, max)) throw Error('too long'); return base(texts) }
    await refresh(dir, embed)
    assert.deepEqual(cuts(dir, 'long'), [cut])
    assert.equal((await refresh(dir, embed)).added, 0, '还是原来那个服务：' + length)
    const other = fakeEmbed({ salt: '另一个' })
    assert.deepEqual(await refresh(dir, async (texts) => { if (over(texts, max)) throw Error('too long'); return other(texts) }), { added: 1, removed: 1, failed: 0, missing: 0, truncated: 1 })
  }
})

test('两个一起补：截短的那几段也只存一份', async (t) => {
  const { dir } = store(t), model = await service(t, answer(400))
  const both = await Promise.all([refresh(dir, model.embed), refresh(dir, model.embed)])
  assert.deepEqual([both[0].added + both[1].added, both[0].removed + both[1].removed, vectorLines(dir).length], [4, 0, 5])
})

test('按字截，不把一个字劈成两半', async (t) => {
  const dir = writeStore(tmp(t), { exp: [rec('rain', '🌧'.repeat(500))] }), base = fakeEmbed(), sent = []
  await refresh(dir, async (texts) => { sent.push(...texts); if (over(texts, 300)) throw Error('too long'); return base(texts) })
  assert.ok(sent.includes('🌧'.repeat(250)))
  assert.deepEqual(cuts(dir, 'rain'), [250])
})

test('写着截到多少字、却不像个数的行，当坏行：下回重算', async (t) => {
  const { dir } = store(t), model = await service(t, answer(400))
  await refresh(dir, model.embed)
  const good = fs.readFileSync(vectorsFile(dir), 'utf8')
  for (const bad of ['0', '-1', '4.5', '"450"', 'null']) {
    fs.writeFileSync(vectorsFile(dir), good.replace('"cut":450', '"cut":' + bad))
    assert.deepEqual(await refresh(dir, model.embed), { added: 1, removed: 1, failed: 0, missing: 0, truncated: 2 }, bad)
    assert.deepEqual(fs.readFileSync(vectorsFile(dir), 'utf8').split('\n').sort(), good.split('\n').sort())
  }
})
