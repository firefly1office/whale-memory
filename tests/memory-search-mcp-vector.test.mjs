// MCP 和本机 HTTP 服务的 memory_search，设了 THEN_LATER_EMBED_PORT、THEN_LATER_EMBED_MODEL 以后。
// 向量服务是本机起的替身，数据全是虚构的。怎么补、怎么等在 search-by-meaning.test.mjs；没设这两个变量的在 memory-search-mcp.test.mjs。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildTools } from '../packages/core/bin/mcp.mjs'
import { localEmbedder } from '../packages/core/lib/dual-recall.js'
import { createApp } from '../packages/core/bin/serve.mjs'
import { iso, rec, tmp, writeStore } from './_memory-search-helpers.mjs'
import { PROBE } from '../packages/core/lib/vector-file.js'
import { fakeEmbed, linesOf, vectorLines, vectorsFile } from './_vectors-helpers.mjs'

const BIN = fileURLToPath(new URL('../packages/core/bin/', import.meta.url))
const TOKEN = 'test-token-' + 'x'.repeat(32)
const memOf = (data) => path.join(data, 'plugin-data', 'biomimetic-memory')
const cfgFor = (data, extra = {}) => ({ data, mem: memOf(data), owner: false, readonly: false, lang: 'zh', profile: 'full', ...extra })
const searchOf = (cfg) => buildTools(cfg).find((tool) => tool.name === 'memory_search')
const alone = (id, text, min, extra = {}) => rec(id, text, { min, then: { state: { at: iso(min) } }, ...extra })
const ROWS = ['灯塔的窗坏了', '守夜的人换了灯', '晚饭吃的面'].map((text, i) => alone('v' + i, text, i))
const store = (t, exp) => { const data = tmp(t); writeStore(memOf(data), { exp }); return data }
const days = (t, count) => store(t, Array.from({ length: count }, (_, i) => alone('d' + i, '第' + i + '天，下雨', i)))

// 本机向量服务的替身。mode：ok 照答，hang 收下不答，cut 断开；slow：头八次（问句、认模型的那句、考题四次、32 段）以后，每次答之前等几毫秒
async function service(t, embed = fakeEmbed()) {
  const state = { embed, mode: 'ok', slow: 0, asked: [] }
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { model, input } = JSON.parse(raw)
    state.asked.push({ url: req.url, model, count: input.length })
    if (state.mode === 'hang') return
    if (state.mode === 'cut') return req.socket.destroy()
    if (state.slow && state.asked.length > 8) await new Promise((resolve) => setTimeout(resolve, state.slow))
    const vectors = await embed(input).catch(() => null)
    if (!vectors) return res.writeHead(500).end('{}')
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ data: vectors.map((embedding, index) => ({ index, embedding })) }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  return Object.assign(state, { port: server.address().port })
}
const NAMES = ['THEN_LATER_EMBED_PORT', 'THEN_LATER_EMBED_MODEL']
const setEnv = (values) => NAMES.forEach((name, i) => { if (values[i] === undefined) delete process.env[name]; else process.env[name] = String(values[i]) })
setEnv([]) // 跑测试的机器上可能真设着
function env(t, port, model) {
  setEnv([port, model])
  t.after(() => setEnv([]))
}

test('设了两个变量：结果多一个 vectors 说用上了，说明跟着改口；请求发到本机那个端口，带着模型名', async (t) => {
  const data = store(t, ROWS), model = await service(t)
  env(t, model.port, 'bge-m3')
  const result = await searchOf(cfgFor(data)).run({ query: '灯塔' })
  assert.deepEqual(Object.keys(result), ['ok', 'status', 'text', 'vectors'])
  assert.deepEqual([result.ok, result.status, result.vectors], [true, 'ok', { used: true }])
  assert.match(result.text, /按字面和意思找到/)
  assert.deepEqual(model.asked.map((one) => one.count), [2, 1, 10, 10, 10, 10, 3, 1], '问句带着认模型的那句、补之前再问一次那句、考题、三段、存之前又问一次那句')
  assert.ok(model.asked.every((one) => one.url === '/v1/embeddings' && one.model === 'bge-m3'))
  assert.equal(vectorLines(memOf(data)).length, 4)
  assert.match((await searchOf(cfgFor(data, { lang: 'en' })).run({ query: '灯塔' })).text, /found by wording and meaning/)
  await assert.rejects(searchOf(cfgFor(data)).run({ query: '' }), { code: 'SEARCH_ARG_INVALID' })
  assert.throws(() => searchOf(cfgFor(data)).run({ query: '灯塔', nope: 1 }), { code: 'SEARCH_ARG_INVALID' })
})

test('只读的服务器：不补、不写文件，库里的原文一段都不送出去', async (t) => {
  const data = store(t, ROWS), model = await service(t)
  env(t, model.port, 'm1')
  const { vectors } = await searchOf(cfgFor(data, { readonly: true })).run({ query: '灯塔' })
  assert.deepEqual(vectors, { used: false, reason: 'missing', missing: 3 })
  assert.deepEqual([model.embed.sent, fs.existsSync(vectorsFile(memOf(data)))], [['灯塔', PROBE], false])
})

test('localEmbedder 自己也不把劈成两半的表情送出去：有的服务一见半个就整批不收', async (t) => {
  const model = await service(t)
  await localEmbedder(model.port, 'm1')(['灯塔' + '🌊'.slice(0, 1), '守夜'])
  assert.deepEqual(model.embed.sent, ['灯塔\ufffd', '守夜'])
})

test('没开 owner 时，带会话键的不参加，算没算过也看不出来：跟没有它们的库，返回一字不差', async (t) => {
  const hidden = alone('h', '灯塔 灯塔 灯塔的窗', 5, { chatKey: 'local:owner' })
  for (const refuse of [() => false, (text) => text === hidden.then.text]) {
    const model = await service(t, fakeEmbed({ refuse }))
    env(t, model.port, 'm1')
    const A = store(t, [hidden, ...ROWS]), B = store(t, ROWS)
    for (const query of ['灯塔', '灯塔的窗']) {
      const [a, b] = [await searchOf(cfgFor(A)).run({ query }), await searchOf(cfgFor(B)).run({ query })]
      assert.deepEqual(a.vectors, { used: true })
      assert.equal(JSON.stringify(a), JSON.stringify(b))
    }
    assert.equal(linesOf(memOf(A), 'h').length, refuse(hidden.then.text) ? 0 : 1)
    // 开了 owner 就看得见它，算不出的这才算缺
    const seen = await searchOf(cfgFor(A, { owner: true })).run({ query: '灯塔' })
    assert.deepEqual(seen.vectors, refuse(hidden.then.text) ? { used: false, reason: 'missing', missing: 1 } : { used: true })
    assert.ok(seen.text.includes('（h）'))
  }
})

test('只设了一个、端口不对：跟没设一样，当场就回，不多一个字', (t) => {
  const data = store(t, ROWS)
  const plain = JSON.stringify(searchOf(cfgFor(data)).run({ query: '灯塔' }))
  assert.deepEqual(Object.keys(JSON.parse(plain)), ['ok', 'status', 'text'])
  for (const [port, model] of [[11434, undefined], [undefined, 'bge-m3'], ['', 'bge-m3'], ['ollama', 'bge-m3'], [70000, 'bge-m3'], [11434, ' ']]) {
    env(t, port, model)
    assert.equal(JSON.stringify(searchOf(cfgFor(data)).run({ query: '灯塔' })), plain, String([port, model]))
  }
  assert.equal(fs.existsSync(vectorsFile(memOf(data))), false)
})

test('本机 HTTP 服务也一样：200，带 vectors；服务断了照字面答；参数不对还是 400', async (t) => {
  const data = store(t, ROWS), model = await service(t)
  env(t, model.port, 'm1')
  const open = () => {
    const app = createApp({ ...cfgFor(data), token: TOKEN }, { logError: () => {} })
    return (args) => app.handle({ method: 'POST', url: '/v1/tools/memory_search', headers: { host: '127.0.0.1:7411', authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(args) })
  }
  const ok = await open()({ query: '灯塔' })
  assert.deepEqual([ok.status, ok.body.ok, ok.body.result.vectors], [200, true, { used: true }])
  const bad = await open()({ query: '灯'.repeat(501) })
  assert.deepEqual([bad.status, bad.body.error.code], [400, 'rejected'])
  model.mode = 'cut'
  const cut = await open()({ query: '灯塔' })
  assert.deepEqual([cut.status, cut.body.result.status, cut.body.result.vectors], [200, 'ok', { used: false, reason: 'service' }])
  assert.match(cut.body.result.text, /这些是按字面找到的原文/)
})

// 真起一个进程。exits 是退出码；stderr 要等它退出以后再看，不然可能还没收到
function start(t, file, args, variables) {
  const child = spawn(process.execPath, [path.join(BIN, file), ...args], { env: { ...process.env, THEN_LATER_LANG: 'zh', ...variables }, stdio: ['pipe', 'pipe', 'pipe'] })
  t.after(() => child.kill())
  const state = { child, stderr: '', lines: [] }
  const waiting = new Map()
  let buf = '', id = 0
  child.stderr.setEncoding('utf8').on('data', (text) => { state.stderr += text })
  child.stdout.setEncoding('utf8').on('data', (text) => {
    buf += text
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      const message = JSON.parse(buf.slice(0, i))
      state.lines.push(message)
      waiting.get(message.id)?.(message)
    }
  })
  state.exits = new Promise((resolve) => child.on('close', resolve)) // 等到输出也都收完了
  state.search = (query) => new Promise((resolve) => {
    waiting.set(++id, (message) => resolve(message.result))
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name: 'memory_search', arguments: { query } } }) + '\n')
  })
  // 关掉 stdin 以后，等它自己退出，回来的是等了几毫秒
  state.leave = async () => { const began = Date.now(); child.stdin.end(); await state.exits; return Date.now() - began }
  return state
}

test('stdio：正文里也写着用没用上；关了 stdin，后台没补完也马上停、存好、退出', { timeout: 60000 }, async (t) => {
  const data = days(t, 400), model = await service(t)
  model.slow = 1000
  const mcp = start(t, 'mcp.mjs', ['--data', data], { THEN_LATER_EMBED_PORT: model.port, THEN_LATER_EMBED_MODEL: 'm1' })
  const { content, structuredContent } = await mcp.search('第7天')
  assert.deepEqual(structuredContent.vectors, { used: false, reason: 'missing', missing: 368 })
  assert.deepEqual(JSON.parse(content[0].text), structuredContent)
  const took = await mcp.leave() // 全补完还要二十多秒
  assert.match(mcp.stderr, new RegExp('memory_search 也按意思找（127\\.0\\.0\\.1:' + model.port + '，m1）'))
  assert.ok(took < 10000, '等了 ' + took + ' 毫秒才退出')
  assert.equal(await mcp.exits, 0)
  const saved = vectorLines(memOf(data)).length
  assert.ok(saved >= 33 && saved < 401, '存下了几行：' + saved)
})

test('stdio：服务挂住不答，头一问最多多等两秒，下一问不再等；关了 stdin 也不陪着它挂', { timeout: 60000 }, async (t) => {
  const data = store(t, ROWS), model = await service(t)
  model.mode = 'hang'
  const mcp = start(t, 'mcp.mjs', ['--data', data], { THEN_LATER_EMBED_PORT: model.port, THEN_LATER_EMBED_MODEL: 'm1' })
  await mcp.search('') // 参数不对，不去问服务；只为等进程起来
  let began = Date.now()
  const first = await mcp.search('灯塔')
  const waited = Date.now() - began
  assert.deepEqual([first.structuredContent.status, first.structuredContent.vectors], ['ok', { used: false, reason: 'service' }])
  assert.ok(waited >= 1900 && waited < 10000, '头一问等了 ' + waited + ' 毫秒')
  began = Date.now()
  assert.deepEqual((await mcp.search('灯塔')).structuredContent.vectors, { used: false, reason: 'service' })
  assert.ok(Date.now() - began < 1900, '没有再等两秒')
  assert.equal(model.asked.length, 1)
  assert.ok(await mcp.leave() < 10000, '手上那个请求默认要等满 30 秒')
})

test('stdio：只设了一个变量照样起得来，启动日志说一声', { timeout: 60000 }, async (t) => {
  const data = store(t, ROWS)
  const mcp = start(t, 'mcp.mjs', ['--data', data], { THEN_LATER_EMBED_PORT: '', THEN_LATER_EMBED_MODEL: 'bge-m3' })
  assert.deepEqual(Object.keys((await mcp.search('灯塔')).structuredContent), ['ok', 'status', 'text'])
  await mcp.leave()
  assert.match(mcp.stderr, /memory_search 只按字面找（THEN_LATER_EMBED_PORT 和 THEN_LATER_EMBED_MODEL 要一起设，端口要对）/)
})

test('本机 HTTP 服务：停的时候后台没补完，也照常退出', { timeout: 60000 }, async (t) => {
  const data = days(t, 400), model = await service(t)
  model.slow = 1000
  const serve = start(t, 'serve.mjs', ['--data', data, '--port', '0', '--exit-on-stdin-close', 'true'], { THEN_LATER_SERVE_TOKEN: TOKEN, THEN_LATER_EMBED_PORT: model.port, THEN_LATER_EMBED_MODEL: 'm1' })
  // 等它起来；自己先退了就马上报错，不然会一直等下去
  for (; !serve.lines.length; await new Promise((resolve) => setTimeout(resolve, 20))) assert.equal(serve.child.exitCode, null, serve.stderr)
  const response = await fetch(serve.lines[0].url + '/v1/tools/memory_search', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: '第7天' }) })
  assert.deepEqual((await response.json()).result.vectors, { used: false, reason: 'missing', missing: 368 })
  const took = await serve.leave() // 全补完还要二十多秒
  assert.equal(await serve.exits, 0, serve.stderr)
  assert.ok(took < 10000, '等了 ' + took + ' 毫秒才退出')
})
