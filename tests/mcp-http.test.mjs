import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { Readable } from 'node:stream'
import { parseArgs, startHttp } from '../packages/core/bin/whale-memory-mcp.mjs'
import { resolveToken } from '../packages/core/bin/mcp-http.mjs'
import { safeRemove, tmpDir } from './_safety.mjs'

test('MCP HTTP token sources, persistence and local binding', async t => {
  const dir = tmpDir('whale-mcp-token-')
  t.after(() => safeRemove(dir))
  const data = path.join(dir, 'data')
  const generated = resolveToken(data, '', {})
  assert.equal(generated.file, path.join(dir, 'mcp-token'))
  assert.match(generated.token, /^[a-f0-9]{64}$/)
  assert.deepEqual(resolveToken(data, '', {}), generated)
  if (process.platform !== 'win32') assert.equal(fs.statSync(generated.file).mode & 0o077, 0)
  const env = { WHALE_MCP_TOKEN: 'from-env' }
  assert.equal(resolveToken(data, '', env).token, 'from-env')
  assert.deepEqual(resolveToken(data, generated.file, env), generated)
  assert.throws(() => parseArgs(['--http']), /port/)
  await assert.rejects(startHttp({ ...parseArgs(['--data', data]), http: '0.0.0.0:0' }, 'token'), /loopback/)
})

test('stateless Streamable HTTP on a random loopback port', async t => {
  const data = tmpDir('whale-mcp-http-')
  t.after(() => safeRemove(data))
  const token = 'client-token'
  const cfg = parseArgs(['--http', 'localhost:0', '--data', data])
  const server = await startHttp(cfg, token)
  t.after(() => new Promise(resolve => server.close(resolve)))
  const url = 'http://127.0.0.1:' + server.address().port + '/mcp'
  const headers = { authorization: 'Bearer ' + token, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }
  const post = (message, extra = {}) => fetch(url, { method: 'POST', headers: { ...headers, ...extra }, body: JSON.stringify(message) })
  const rpc = (method, params) => ({ jsonrpc: '2.0', id: 1, method, params })
  for (const version of ['2025-06-18', '2025-03-26']) {
    const response = await post(rpc('initialize', { protocolVersion: version }), { 'mcp-protocol-version': version })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('content-type'), 'application/json')
    assert.equal(response.headers.has('mcp-session-id'), false)
    assert.equal((await response.json()).result.protocolVersion, version)
  }
  const listed = await post(rpc('tools/list'), { origin: 'http://localhost:3000' })
  assert.ok((await listed.json()).result.tools.some(tool => tool.name === 'memory_read'))
  const called = await post(rpc('tools/call', { name: 'memory_read', arguments: {} }))
  assert.deepEqual((await called.json()).result.structuredContent.items, [])
  for (const msg of [{ method: 'notifications/initialized' }, { id: 1, result: {} }, { id: 1, error: { code: -32603, message: 'error' } }]) {
    const accepted = await post({ jsonrpc: '2.0', ...msg })
    assert.equal(accepted.status, 202)
    assert.equal(await accepted.text(), '')
  }
  for (const method of ['GET', 'DELETE']) assert.equal((await fetch(url, { method, headers })).status, 405)
  for (const origin of ['null', 'https://example.org', 'https://localhost.example.org', '']) {
    assert.equal((await post(rpc('ping'), { origin })).status, 403)
  }
  for (const auth of [{}, { authorization: 'Bearer wrong' }]) {
    assert.equal((await fetch(url, { method: 'POST', headers: auth })).status, 401)
  }
  const queryAuth = await fetch(url + '?token=' + token, { method: 'POST', body: JSON.stringify(rpc('ping')) })
  assert.deepEqual((await queryAuth.json()).result, {})
  assert.equal((await post(rpc('ping'), { 'mcp-protocol-version': 'unsupported' })).status, 400)
  assert.equal((await post([rpc('ping')])).status, 400)
  const legacy = { 'mcp-protocol-version': '2025-03-26' }
  const note = { jsonrpc: '2.0', method: 'notifications/initialized' }
  const batch = await post([note, rpc('ping'), { ...rpc('ping'), id: 2 }], legacy)
  assert.equal(batch.status, 200)
  assert.deepEqual((await batch.json()).map(x => x.id), [1, 2])
  assert.equal((await post([note], legacy)).status, 202)
  assert.equal((await post([rpc('ping')], { 'mcp-protocol-version': '2025-06-18' })).status, 400)
  const over = Buffer.alloc(1024 * 1024 + 1)
  for (const body of [over, Readable.from([over.subarray(0, 100), over.subarray(100)])]) {
    // 服务器回 413 后就关连接，不等客户端传完。客户端还在上传时，Windows 关掉有未读数据的连接会发 RST，
    // 机器一忙客户端可能先收到重置、读不到 413（CI windows/Node 22 偶发过）。拒收的两种样子都算对，
    // 但不能是别的状态码；之后服务器必须还能正常应答
    let rejected
    try {
      rejected = (await fetch(url, { method: 'POST', headers, body, duplex: 'half' })).status
    } catch (e) {
      assert.equal(e.message, 'fetch failed', '只容忍连接被服务器断开，别的错照样算失败')
      t.diagnostic('超大请求体：连接被重置，没读到 413（' + (e.cause?.code || e.cause?.message || '?') + '）')
      rejected = 'reset'
    }
    assert.ok(rejected === 413 || rejected === 'reset', String(rejected))
    assert.deepEqual((await (await post(rpc('ping'))).json()).result, {}, '拒收超大请求体之后服务器还要能应答')
  }
})

test('MCP HTTP：请求体不是 UTF-8 时 400，什么都不写', async t => {
  const data = tmpDir('whale-mcp-http-utf8-')
  t.after(() => safeRemove(data))
  const server = await startHttp(parseArgs(['--http', '0', '--data', data]), 'client-token')
  t.after(() => new Promise(resolve => server.close(resolve)))
  const post = body => fetch('http://127.0.0.1:' + server.address().port + '/mcp', { method: 'POST', headers: { authorization: 'Bearer client-token', 'content-type': 'application/json' }, body })
  const call = (name, args) => JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
  // 「今天去看海」的 GBK 字节
  const gbk = Buffer.from([0xBD, 0xF1, 0xCC, 0xEC, 0xC8, 0xA5, 0xBF, 0xB4, 0xBA, 0xA3])
  const [head, tail] = call('memory_write', { text: '|' }).split('|')
  const bad = await post(Buffer.concat([Buffer.from(head), gbk, Buffer.from(tail)]))
  assert.equal(bad.status, 400)
  const { id, error } = await bad.json()
  assert.deepEqual([id, error.code], [null, -32700])
  assert.match(error.message, /UTF-8/)
  assert.deepEqual((await (await post(call('memory_read', {}))).json()).result.structuredContent.items, [])
  // 回来的 JSON 和 stdio 一样，把会被当成换行的三个字符写成转义
  await post(call('memory_write', { text: '第一行\u2028第二行' }))
  const raw = await (await post(call('memory_read', {}))).text()
  assert.doesNotMatch(raw, /\u2028/)
  assert.equal(JSON.parse(raw).result.structuredContent.items[0].text, '第一行\u2028第二行')
})
