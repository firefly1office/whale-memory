// 本机服务（packages/core/bin/whale-memory-serve.mjs）：
// 令牌、回环、Origin/Host、参数校验、幂等键、错误分类、指标不带正文、真起一个进程走一遍。
// 所有数据都在系统临时目录里造。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import net from 'node:net'
import path from 'node:path'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import {
  createApp, listen, parseServeArgs, loadToken, validateArgs, asOfProblem, isLoopbackAddress,
  MAX_BODY_BYTES, MIN_TOKEN_LENGTH, IDEMPOTENT_TOOLS, DEFAULT_PORT, IDEMPOTENCY_MAX, HTTP_LIMITS, STRING_MAX_CHARS, MAX_CONNECTIONS
} from '../packages/core/bin/whale-memory-serve.mjs'
import { buildTools } from '../packages/core/bin/whale-memory-mcp.mjs'
import { LOCKED_MESSAGE, WRITE_LOCK, isLockTimeout, setWriteLockTimeout } from '../packages/core/lib/file-lock.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const ENTRY = path.join(root, 'packages', 'core', 'bin', 'whale-memory-serve.mjs')
const TOKEN = 'test-token-' + 'x'.repeat(32)

function tmp(t) {
  const dir = tmpDir('whale-serve-test-')
  t.after(() => safeRemove(dir))
  return dir
}

function cfgFor(data, extra = {}) {
  return { data, mem: path.join(data, 'plugin-data', 'biomimetic-memory'), owner: false, readonly: false, lang: 'zh', token: TOKEN, ...extra }
}

// 纯函数那一层的小客户端：不碰 socket
function client(app, { token = TOKEN, host = '127.0.0.1:7411' } = {}) {
  const headers = (extra = {}) => ({ host, ...(token ? { authorization: 'Bearer ' + token } : {}), ...extra })
  return {
    get: (url, extra) => app.handle({ method: 'GET', url, headers: headers(extra) }),
    post: (url, body, extra) => app.handle({ method: 'POST', url, headers: headers({ 'content-type': 'application/json', ...extra }), body: body === undefined ? '' : typeof body === 'string' ? body : JSON.stringify(body) }),
    call: (name, args, extra) => app.handle({ method: 'POST', url: '/v1/tools/' + name, headers: headers({ 'content-type': 'application/json', ...extra }), body: JSON.stringify(args || {}) })
  }
}

// ── 参数与令牌 ──────────────────────────────────────────────────────────
test('参数：默认只绑 127.0.0.1；非回环地址、不认识的开关、裸布尔、没有令牌都拒绝启动', (t) => {
  const dir = tmp(t)
  const env = { WHALE_SERVE_TOKEN: TOKEN }
  const cfg = parseServeArgs(['--data', dir], env)
  assert.equal(cfg.host, '127.0.0.1')
  assert.equal(cfg.port, DEFAULT_PORT)
  assert.equal(cfg.readonly, false)
  assert.equal(cfg.owner, false)
  assert.equal(cfg.mem, path.join(dir, 'plugin-data', 'biomimetic-memory'))

  assert.throws(() => parseServeArgs(['--data', dir, '--host', '0.0.0.0'], env), /loopback/)
  assert.throws(() => parseServeArgs(['--data', dir, '--host', '192.168.1.5'], env), /loopback/)
  // 把 --readonly 拼错不能被悄悄忽略：那等于把写工具放开
  assert.throws(() => parseServeArgs(['--data', dir, '--read-only', 'true'], env), /Unknown option --read-only/)
  assert.throws(() => parseServeArgs(['--data', dir, '--readonly'], env), /explicit value/)
  assert.throws(() => parseServeArgs(['--data', dir, '--port', '70000'], env), /--port/)
  assert.throws(() => parseServeArgs(['--data', dir, '--port', 'abc'], env), /--port/)
  assert.throws(() => parseServeArgs(['--data', dir], {}), /token is required/)
  assert.equal(parseServeArgs(['--data', dir, '--port', '0', '--readonly', 'true', '--quiet', 'true'], env).port, 0)
  assert.equal(parseServeArgs(['--data', dir, '--host=::1'], env).host, '::1')
})

test('令牌：文件不存在就生成（64 位十六进制，只建不覆盖）；已有的照用；太短的拒绝', (t) => {
  const dir = tmp(t)
  const file = path.join(dir, 'secrets', 'serve.token')
  const made = loadToken({ tokenFile: file })
  assert.equal(made.created, true)
  assert.match(made.token, /^[0-9a-f]{64}$/)
  assert.equal(fs.readFileSync(file, 'utf8').trim(), made.token)
  const again = loadToken({ tokenFile: file })
  assert.deepEqual({ token: again.token, created: again.created }, { token: made.token, created: false })

  const weak = path.join(dir, 'weak.token')
  fs.writeFileSync(weak, 'short\n', { mode: 0o600 })   // 0600：POSIX 上权限太宽会先被拒，这里只测「太弱」
  assert.throws(() => loadToken({ tokenFile: weak }), /too weak/)
  assert.throws(() => loadToken({ env: { WHALE_SERVE_TOKEN: 'has space ' + 'x'.repeat(MIN_TOKEN_LENGTH) } }), /too weak/)
  assert.equal(loadToken({ env: { WHALE_SERVE_TOKEN: TOKEN } }).source, 'env')
  assert.throws(() => createApp({ ...cfgFor(dir), token: 'short' }), /cfg\.token/)
})

// ── 门：令牌 / Host / Origin ────────────────────────────────────────────
test('门：/healthz 不要令牌且只回 ok；其余没令牌、错令牌一律 401，回的内容一样', (t) => {
  const dir = tmp(t)
  const app = createApp(cfgFor(dir))
  const health = client(app, { token: '' }).get('/healthz')
  assert.equal(health.status, 200)
  assert.deepEqual(health.body, { ok: true })

  for (const url of ['/v1/info', '/v1/tools', '/v1/metrics', '/v1/doctor', '/v1/tools/memory_recall', '/nope']) {
    const none = client(app, { token: '' }).get(url)
    const wrong = client(app, { token: TOKEN.slice(0, -1) + 'y' }).get(url)
    assert.equal(none.status, 401, url)
    assert.equal(wrong.status, 401, url)
    assert.deepEqual(none.body, wrong.body)
    assert.equal(none.headers['WWW-Authenticate'], 'Bearer')
  }
  // 没令牌的人连「有没有这个工具」都问不出来
  assert.equal(client(app, { token: '' }).call('memory_write', { text: '不该写进去' }).status, 401)
  assert.equal(fs.existsSync(path.join(dir, 'plugin-data')), false)
  assert.equal(app.metrics().authFailures, 13)
})

test('门：Host 不是本机（DNS 重绑定）与带 Origin（浏览器）一律 403，哪怕令牌是对的', (t) => {
  const dir = tmp(t)
  const app = createApp(cfgFor(dir))
  assert.equal(client(app, { host: 'evil.example:7411' }).get('/v1/info').status, 403)
  assert.equal(client(app, { host: 'evil.example:7411' }).get('/healthz').status, 403)
  assert.equal(client(app, { host: '' }).get('/v1/info').status, 403)
  assert.equal(client(app).get('/v1/info', { origin: 'http://127.0.0.1:7411' }).body.error.code, 'forbidden_origin')
  assert.equal(client(app).call('memory_write', { text: '浏览器来的' }, { origin: 'https://evil.example' }).status, 403)
  for (const host of ['127.0.0.1:1', 'localhost:7411', 'LOCALHOST', '[::1]:7411']) assert.equal(client(app, { host }).get('/v1/info').status, 200, host)
  assert.equal(fs.existsSync(path.join(dir, 'plugin-data')), false)
})

test('路由：不存在的地址 404、方法不对 405（带 Allow）、请求体不是 JSON 400、类型不是 JSON 415', (t) => {
  const dir = tmp(t)
  const app = createApp(cfgFor(dir))
  const c = client(app)
  assert.equal(c.get('/v2/info').status, 404)
  assert.equal(c.get('/v1/tools/memory_recall').status, 405)
  assert.equal(c.get('/v1/tools/memory_recall').headers.Allow, 'POST')
  assert.equal(c.post('/v1/info', {}).status, 405)
  assert.equal(c.post('/healthz', {}).headers.Allow, 'GET')
  assert.equal(c.call('memory_nope', {}).body.error.code, 'unknown_tool')
  assert.equal(c.post('/v1/tools/memory_recall', '{not json').body.error.code, 'invalid_json')
  assert.equal(app.handle({ method: 'POST', url: '/v1/tools/memory_recall', headers: { host: 'localhost', authorization: 'Bearer ' + TOKEN, 'content-type': 'text/plain' }, body: '{"query":"x"}' }).status, 415)
  // 没有请求体 = 空参数：不需要参数的工具可以直接 POST
  assert.equal(app.handle({ method: 'POST', url: '/v1/tools/memory_recap', headers: { host: 'localhost', authorization: 'Bearer ' + TOKEN } }).status, 200)
})

// ── 工具：和 MCP 同一张表 ───────────────────────────────────────────────
test('工具表与 MCP 逐项相同；写 → 想起 → 改主意 → 封存 一条线走通，then 不变', (t) => {
  const dir = tmp(t)
  const cfg = cfgFor(dir)
  const app = createApp(cfg)
  const c = client(app)
  const listed = c.get('/v1/tools').body.tools
  assert.deepEqual(listed, buildTools(cfg).map(({ run, ...rest }) => rest))
  assert.equal(listed.some((x) => x.name === 'memory_unsaid'), false)

  const info = c.get('/v1/info').body
  assert.equal(info.api, 'v1')
  assert.equal(info.contract, '1.0')
  assert.deepEqual(info.tools, listed.map((x) => x.name))
  assert.equal(JSON.stringify(info).includes(dir), false, 'info 不该带数据目录')

  const text = '读到开头，合上书的时候在想：守灯人一个人守着灯，是不是也怕黑。'
  const wrote = c.call('memory_write', { text, thought: '我以为守灯人怕黑。', feeling: ['安静'] })
  assert.equal(wrote.status, 200)
  assert.equal(wrote.body.ok, true)
  const id = wrote.body.result.id
  assert.match(id, /^exp_[a-z0-9]+$/)

  const hits = c.call('memory_recall', { query: '守灯人怕黑', limit: 3 }).body.result
  assert.equal(hits.items[0].id, id)

  const revised = c.call('memory_revise', { id, thought: '她在给晚归的船留灯。' })
  assert.equal(revised.body.ok, true)
  const one = c.call('memory_read', { id }).body.result.items[0]
  assert.equal(one.text, text)
  assert.equal(one.thought, '我以为守灯人怕黑。')
  assert.deepEqual(one.later, ['她在给晚归的船留灯。'])

  assert.equal(c.call('memory_seal', { id, sealed: true }).body.ok, true)
  assert.deepEqual(c.call('memory_recall', { query: '守灯人怕黑' }).body.result.items, [])
  assert.equal('sealedHidden' in c.call('memory_read', {}).body.result, false, '默认不报封存了几条')
})

test('库说不行（目标不存在）：200 + ok:false，不是传输错误；库拒绝参数（空正文、超长）：400 rejected', (t) => {
  const dir = tmp(t)
  const c = client(createApp(cfgFor(dir)))
  const missing = c.call('memory_seal', { id: 'exp_doesnotexist', sealed: true })
  assert.equal(missing.status, 200)
  assert.equal(missing.body.ok, false)
  assert.equal(missing.body.result.ok, false)

  const blank = c.call('memory_write', { text: '   ' })
  assert.equal(blank.status, 400)
  assert.equal(blank.body.error.code, 'rejected')
  // 库自己的上限（thought 1000 字）比服务的字符串兜底（2000 字）紧：这一句由库拒绝，回库的原话
  const long = c.call('memory_write', { text: 'x', thought: '长'.repeat(1001) })
  assert.equal(long.status, 400)
  assert.equal(long.body.error.code, 'rejected')
  assert.match(long.body.error.message, /too long/)
  assert.equal(c.call('memory_read', {}).body.result.items.length, 0)
})

test('参数校验：拼错的字段不会被悄悄忽略（asOf 写成 as_of 是 400，不是「按现在读」）', (t) => {
  const dir = tmp(t)
  const c = client(createApp(cfgFor(dir)))
  const typo = c.call('memory_read', { as_of: '2026-11-14' })
  assert.equal(typo.status, 400)
  assert.equal(typo.body.error.code, 'invalid_arguments')
  assert.match(typo.body.error.message, /as_of/)
  assert.equal(c.call('memory_write', {}).body.error.code, 'invalid_arguments')                    // 缺 text
  assert.equal(c.call('memory_write', { text: 123 }).body.error.code, 'invalid_arguments')          // 类型
  assert.equal(c.call('memory_write', { text: 'x', weight: 'huge' }).body.error.code, 'invalid_arguments')  // 枚举
  assert.equal(c.call('memory_write', { text: 'x', feeling: '开心' }).body.error.code, 'invalid_arguments') // 要数组
  assert.equal(c.call('memory_write', { text: 'x', quote: { text: '原文', page: 3 } }).body.error.code, 'invalid_arguments') // 嵌套多字段
  assert.equal(c.post('/v1/tools/memory_recall', '[1,2]').body.error.code, 'invalid_arguments')
  assert.equal(c.post('/v1/tools/memory_recall', '{"__proto__":{"x":1}}').body.error.code, 'invalid_arguments')
  assert.equal(c.call('memory_read', {}).body.result.items.length, 0, '上面没有一条该写进去')

  assert.equal(validateArgs({ type: 'object', properties: { n: { type: 'number' } }, additionalProperties: false }, { n: Number.NaN }), 'arguments.n must be a number（要是数字）')
  assert.equal(validateArgs({ type: 'object', properties: {}, required: [] }, { extra: 1 }), '', '没写 additionalProperties:false 的 schema 不拦多余字段')
})

test('只读与抽屉：--readonly 下写工具不存在（404）；抽屉只有 owner 才有，只读时只能 list', (t) => {
  const dir = tmp(t)
  const ro = client(createApp(cfgFor(dir, { readonly: true })))
  assert.equal(ro.call('memory_write', { text: '只读时写不进去' }).status, 404)
  assert.equal(ro.call('memory_unsaid', { action: 'list' }).status, 404)
  assert.equal(ro.call('memory_recall', { query: '' }).status, 200)
  assert.equal(fs.existsSync(path.join(dir, 'plugin-data')), false)

  const owner = client(createApp(cfgFor(dir, { owner: true })))
  const left = owner.call('memory_unsaid', { action: 'leave', kind: 'held', text: '想说又没说的那句' })
  assert.equal(left.body.ok, true)
  const ownerRo = client(createApp(cfgFor(dir, { owner: true, readonly: true })))
  assert.equal(ownerRo.call('memory_unsaid', { action: 'list' }).status, 200)
  assert.equal(ownerRo.call('memory_unsaid', { action: 'leave', text: '只读时放不进去' }).status, 400)
})

// ── 幂等键 ──────────────────────────────────────────────────────────────
test('幂等键：同一个键重试只写一条并标 Idempotent-Replay；同键换参数 409；格式不对 400', (t) => {
  const dir = tmp(t)
  const app = createApp(cfgFor(dir))
  const c = client(app)
  const key = { 'idempotency-key': 'turn-42:write' }
  const first = c.call('memory_write', { text: '今天把柜子修好了', weight: 'important' }, key)
  const retry = c.call('memory_write', { weight: 'important', text: '今天把柜子修好了' }, key)   // 键顺序不同也算同一次
  assert.equal(first.status, 200)
  assert.equal(retry.status, 200)
  assert.equal(retry.headers['Idempotent-Replay'], 'true')
  assert.deepEqual(retry.body, { ...first.body, result: { ...first.body.result, replayed: true } })
  assert.equal(c.call('memory_read', {}).body.result.items.length, 1)

  const other = c.call('memory_write', { text: '另一件事' }, key)
  assert.equal(other.status, 409)
  assert.equal(other.body.error.code, 'idempotency_conflict')
  assert.equal(c.call('memory_write', { text: 'x' }, { 'idempotency-key': 'has space' }).body.error.code, 'invalid_idempotency_key')
  assert.equal(c.call('memory_read', {}).body.result.items.length, 1)

  // 不带键 = 契约 §3.1-3 原样：每次调用都是一条新记录
  c.call('memory_write', { text: '今天把柜子修好了', weight: 'important' })
  assert.equal(c.call('memory_read', {}).body.result.items.length, 2)
  // 同一个键用在另一个工具上互不相干
  const id = first.body.result.id
  assert.equal(c.call('memory_revise', { id, thought: '把手后来也装上了' }, key).status, 200)
  assert.equal(c.call('memory_revise', { id, thought: '把手后来也装上了' }, key).headers['Idempotent-Replay'], 'true')
  assert.equal(c.call('memory_read', { id }).body.result.items[0].later.length, 1)
  assert.equal(app.metrics().idempotentReplays, 2)
})

test('幂等键：读工具不认（返回里有正文，不为重放多留一份）；失败的调用不占键，可以原样重试', (t) => {
  const dir = tmp(t)
  const app = createApp(cfgFor(dir))
  const c = client(app)
  c.call('memory_write', { text: '窗台上的薄荷又长高了' })
  const key = { 'idempotency-key': 'k1' }
  assert.equal(c.call('memory_recall', { query: '薄荷' }, key).headers, undefined)
  assert.equal(c.call('memory_recall', { query: '薄荷' }, key).headers, undefined)
  assert.equal(app.metrics().idempotencyKeys, 0)
  assert.equal(IDEMPOTENT_TOOLS.includes('memory_recall'), false)

  const bad = c.call('memory_write', { text: '  ' }, { 'idempotency-key': 'k2' })
  assert.equal(bad.status, 400)
  const good = c.call('memory_write', { text: '这次写对了' }, { 'idempotency-key': 'k2' })
  assert.equal(good.status, 200)
  assert.equal(good.headers, undefined)
})

test('幂等键：过了有效期就忘（进程内、10 分钟），之后同一个键算新的一次', (t) => {
  const dir = tmp(t)
  let clock = Date.parse('2026-11-27T10:00:00Z')
  const app = createApp(cfgFor(dir), { now: () => clock })
  const c = client(app)
  const key = { 'idempotency-key': 'once' }
  c.call('memory_write', { text: '第一次' }, key)
  clock += 9 * 60 * 1000
  assert.equal(c.call('memory_write', { text: '第一次' }, key).headers['Idempotent-Replay'], 'true')
  clock += 2 * 60 * 1000
  assert.equal(c.call('memory_write', { text: '第一次' }, key).headers, undefined)
  assert.equal(c.call('memory_read', {}).body.result.items.length, 2)
})

// ── 错误分类 ────────────────────────────────────────────────────────────
test('错误分类：锁超时 / 库被占 → 503 + Retry-After；存储层带 code 的 → 500；我们自己的 bug → 500 internal', (t) => {
  const dir = tmp(t)
  const boom = (name, make) => ({ name, title: name, annotations: {}, inputSchema: { type: 'object', properties: {}, additionalProperties: false }, run: () => { throw make() } })
  const app = createApp(cfgFor(dir), { logError: () => {}, tools: [
    boom('t_locked', () => Object.assign(new Error('locked'), { code: 'LOCK_TIMEOUT' })),
    boom('t_busy', () => Object.assign(new Error('busy'), { code: 'STORE_BUSY' })),
    boom('t_corrupt', () => Object.assign(new Error('坏行'), { code: 'EXPERIENCE_CORRUPT' })),
    boom('t_bug', () => new TypeError('x is not a function')),
    boom('t_plain', () => new Error('text cannot be empty.'))
  ] })
  const c = client(app)
  for (const name of ['t_locked', 't_busy']) {
    const res = c.call(name, {})
    assert.equal(res.status, 503, name)
    assert.equal(res.body.error.code, 'busy')
    assert.equal(res.headers['Retry-After'], '1')
  }
  const corrupt = c.call('t_corrupt', {})
  assert.deepEqual([corrupt.status, corrupt.body.error.code, corrupt.body.error.detail], [500, 'storage_error', 'EXPERIENCE_CORRUPT'])
  assert.deepEqual([c.call('t_bug', {}).status, c.call('t_bug', {}).body.error.code], [500, 'internal_error'])
  assert.deepEqual([c.call('t_plain', {}).status, c.call('t_plain', {}).body.error.code], [400, 'rejected'])
  const m = app.metrics()
  assert.equal(m.tools.t_locked.errors, 1)
  assert.equal(m.status['5xx'], 5)
})

test('真的被别的进程占着目录写锁时：写入回 503 busy，记录一条没多', async (t) => {
  const dir = tmp(t)
  const cfg = cfgFor(dir)
  const { withFileLock, WRITE_LOCK } = await import('../packages/core/lib/file-lock.js')
  const exp = await import('../packages/core/lib/self-experience.js')
  exp.addExperience(cfg.mem, { text: '先有一条，目录才在' })
  // 工具表里把等锁时间调短（默认等 30 秒）：只换 memory_write 的实现，错误仍然是库真抛出来的那个
  const tools = buildTools(cfg).map((tool) => (tool.name === 'memory_write'
    ? { ...tool, run: (a) => withFileLock(path.join(cfg.mem, WRITE_LOCK), () => exp.addExperience(cfg.mem, { text: a.text }), { timeoutMs: 60, pollMs: 5 }) }
    : tool))
  const c = client(createApp(cfg, { tools }))
  const held = withFileLock(path.join(cfg.mem, WRITE_LOCK), () => c.call('memory_write', { text: '锁着的时候写不进去' }))
  assert.equal(held.status, 503)
  assert.equal(held.body.error.detail, 'LOCK_TIMEOUT')
  assert.equal(exp.loadAll(cfg.mem).length, 1)
})

test('HTTP 写入时间只随本实例成功新增经历更新', t => {
  const start = Date.UTC(2025, 0, 1)
  t.mock.timers.enable({ apis: ['Date'], now: start })
  const cfg = cfgFor(tmp(t))
  const c = client(createApp(cfg))
  const lastWrite = () => c.get('/v1/metrics').body.http.lastMemoryWriteAt
  assert.equal(lastWrite(), null)

  const args = { text: '读完一本书' }
  const key = { 'idempotency-key': 'first-write' }
  const write = c.call('memory_write', args, key)
  assert.equal(write.body.ok, true)
  const first = new Date(start).toISOString()
  assert.equal(lastWrite(), first)

  t.mock.timers.tick(1000)
  assert.equal(c.call('memory_write', args, key).headers['Idempotent-Replay'], 'true')
  assert.equal(c.call('memory_write', { text: ' ' }).body.ok, false)
  assert.equal(c.call('memory_revise', { id: write.body.result.id, thought: '又想起一件事' }).body.ok, true)
  assert.equal(lastWrite(), first)
  assert.equal(c.call('memory_write', { text: '看了下一章' }).body.ok, true)
  assert.equal(lastWrite(), new Date(start + 1000).toISOString())
  assert.equal(client(createApp(cfg)).get('/v1/metrics').body.http.lastMemoryWriteAt, null)
})

// ── 指标与体检 ──────────────────────────────────────────────────────────
test('指标：只有数字和固定工具名——整份序列化后搜不到正文、查询、id', (t) => {
  const dir = tmp(t)
  const app = createApp(cfgFor(dir))
  const c = client(app)
  const secret = '只有她自己知道的那句话-7f3a'
  const id = c.call('memory_write', { text: secret, thought: secret + '-想法' }).body.result.id
  c.call('memory_recall', { query: secret })
  c.call('memory_nope_' + secret, {})
  c.get('/v1/' + encodeURIComponent(secret))
  const metrics = c.get('/v1/metrics')
  assert.equal(metrics.status, 200)
  const dump = JSON.stringify(metrics.body)
  assert.equal(dump.includes(secret), false)
  assert.equal(dump.includes(encodeURIComponent(secret)), false)
  assert.equal(dump.includes(id), false)
  assert.equal(metrics.body.http.tools.memory_write.count, 1)
  assert.equal(metrics.body.http.tools.memory_recall.count, 1)
  assert.equal(typeof metrics.body.core.writes.count, 'number')
  assert.deepEqual(Object.keys(metrics.body.http.tools).sort(), ['memory_recall', 'memory_write'])
})

test('体检：没接 doctor 回 501；接了就原样给报告，ok 跟着报告走；doctor 自己抛错回 500', (t) => {
  const dir = tmp(t)
  assert.equal(client(createApp(cfgFor(dir))).get('/v1/doctor').status, 501)
  const seen = []
  const fine = client(createApp(cfgFor(dir), { doctor: (d) => { seen.push(d); return { ok: true, checks: [{ name: '目录', ok: true }] } } })).get('/v1/doctor')
  assert.deepEqual([fine.status, fine.body.ok, fine.body.report.checks.length], [200, true, 1])
  assert.deepEqual(seen, [path.join(dir, 'plugin-data', 'biomimetic-memory')])
  const red = client(createApp(cfgFor(dir), { doctor: () => ({ ok: false, checks: [{ name: '坏行', ok: false }] }) })).get('/v1/doctor')
  assert.deepEqual([red.status, red.body.ok], [200, false])
  assert.equal(client(createApp(cfgFor(dir), { logError: () => {}, doctor: () => { throw new Error('读不了') } })).get('/v1/doctor').body.error.code, 'doctor_failed')
})

// ── 真 HTTP ─────────────────────────────────────────────────────────────
function request(url, { method = 'GET', headers = {}, body = null } = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(url, { method, headers }, (res) => {
      const chunks = []
      res.on('data', (c) => chunks.push(c))
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch { }
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    if (body !== null) req.write(body)
    req.end()
  })
}
const auth = (extra = {}) => ({ Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json', ...extra })

test('真起一个监听：探活、带令牌调工具、中文来回不乱码、响应头不让缓存', async (t) => {
  const dir = tmp(t)
  const lines = []
  const running = await listen({ ...cfgFor(dir), host: '127.0.0.1', port: 0 }, { log: (line) => lines.push(line) })
  t.after(() => running.close())
  assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+$/)

  const health = await request(running.url + '/healthz')
  assert.deepEqual([health.status, health.json], [200, { ok: true }])
  assert.equal(health.headers['cache-control'], 'no-store')
  assert.equal(health.headers['x-content-type-options'], 'nosniff')
  assert.equal(health.headers['access-control-allow-origin'], undefined)

  assert.equal((await request(running.url + '/v1/info')).status, 401)
  const text = '鲸鱼在很深的地方唱歌，声音要走很久才到。'
  const wrote = await request(running.url + '/v1/tools/memory_write', { method: 'POST', headers: auth(), body: JSON.stringify({ text }) })
  assert.equal(wrote.status, 200)
  assert.match(wrote.headers['content-type'], /application\/json; charset=utf-8/)
  const read = await request(running.url + '/v1/tools/memory_read', { method: 'POST', headers: auth(), body: JSON.stringify({ id: wrote.json.result.id }) })
  assert.equal(read.json.result.items[0].text, text)

  // 日志：一行一个请求，只有时间、方法、路由、状态、耗时——没有正文，也没有原始 URL
  const probe = '写在URL里的话'
  await request(running.url + '/v1/tools/' + encodeURIComponent(probe) + '?q=' + encodeURIComponent(text), { method: 'POST', headers: auth(), body: '{}' })
  assert.equal(lines.length, 5)
  for (const line of lines) assert.match(line, /^\d{4}-\d\d-\d\dT[\d:.]+Z (GET|POST) [()/a-z0-9_ ]+ \d{3} \d+ms$/)
  const joined = lines.join('\n')
  assert.equal(joined.includes(text), false)
  assert.equal(joined.includes(encodeURIComponent(probe)), false)
  assert.equal(joined.includes(TOKEN), false)
  assert.match(lines[2], /POST \/v1\/tools\/memory_write 200/)
  assert.match(lines[4], /POST \/v1\/tools\/\(unknown\) 404/)
})

test('真起一个监听：请求体超限 413；没令牌的大请求不读体就回 401；指标数得上', async (t) => {
  const dir = tmp(t)
  const running = await listen({ ...cfgFor(dir), host: '127.0.0.1', port: 0 })
  t.after(() => running.close())
  const big = JSON.stringify({ text: 'a'.repeat(MAX_BODY_BYTES + 10) })
  const tooLarge = await request(running.url + '/v1/tools/memory_write', { method: 'POST', headers: auth(), body: big })
  assert.equal(tooLarge.status, 413)
  assert.equal(tooLarge.json.error.code, 'too_large')
  assert.equal(tooLarge.headers.connection, 'close')
  const unauth = await request(running.url + '/v1/tools/memory_write', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text: '没令牌' }) })
  assert.equal(unauth.status, 401)
  assert.equal(fs.existsSync(path.join(dir, 'plugin-data')), false)
  // 刚好不超限的照常处理（这里正文超了服务的字符串上限 2000 字，所以是参数校验的 400，不是 413）
  const fits = await request(running.url + '/v1/tools/memory_write', { method: 'POST', headers: auth(), body: JSON.stringify({ text: 'a'.repeat(MAX_BODY_BYTES - 100) }) })
  assert.deepEqual([fits.status, fits.json.error.code], [400, 'invalid_arguments'])
  const metrics = await request(running.url + '/v1/metrics', { headers: auth() })
  assert.equal(metrics.json.http.status['4xx'], 3)
  assert.equal(metrics.json.http.authFailures, 1)
})

// ── 进程入口 ────────────────────────────────────────────────────────────
function start(t, args, env = {}) {
  const child = spawn(process.execPath, [ENTRY, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, WHALE_SERVE_TOKEN: '', ...env } })
  t.after(() => child.kill())
  let out = ''
  let err = ''
  child.stdout.setEncoding('utf8')
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (d) => { err += d })
  const ready = new Promise((resolve, reject) => {
    child.stdout.on('data', (d) => { out += d; const i = out.indexOf('\n'); if (i >= 0) { try { resolve(JSON.parse(out.slice(0, i))) } catch (e) { reject(e) } } })
    child.on('exit', (code) => reject(new Error('exited ' + code + ': ' + err)))
  })
  return { child, ready, stderr: () => err, stdout: () => out }
}

test('进程：--port 0 起服务，stdout 第一行是地址（不含令牌），令牌文件自动生成；写进去的东西 CLI 口径的库读得到', async (t) => {
  const root = tmp(t)
  const dir = path.join(root, 'data')
  const tokenFile = path.join(root, 'secrets', 'serve.token')   // 令牌文件必须在数据根之外
  const proc = start(t, ['--data', dir, '--token-file', tokenFile, '--port', '0'])
  const ready = await proc.ready
  assert.equal(ready.ready, true)
  assert.equal(ready.api, 'v1')
  assert.match(ready.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  const token = fs.readFileSync(tokenFile, 'utf8').trim()
  assert.match(token, /^[0-9a-f]{64}$/)
  assert.equal(proc.stdout().includes(token), false)
  assert.equal(proc.stderr().includes(token), false)

  const headers = { Authorization: 'Bearer ' + token, 'Content-Type': 'application/json' }
  const wrote = await request(ready.url + '/v1/tools/memory_write', { method: 'POST', headers, body: JSON.stringify({ text: '服务进程写下的一条' }) })
  assert.equal(wrote.json.ok, true)
  const { loadAll } = await import('../packages/core/lib/self-experience.js')
  const rows = loadAll(path.join(dir, 'plugin-data', 'biomimetic-memory'))
  assert.deepEqual(rows.map((r) => r.then.text), ['服务进程写下的一条'])
  // 另一个进程直接用库写（走目录写锁），服务马上读得到——两边是同一份文件
  const { addExperience } = await import('../packages/core/lib/self-experience.js')
  addExperience(path.join(dir, 'plugin-data', 'biomimetic-memory'), { text: '库直接写下的一条' })
  const read = await request(ready.url + '/v1/tools/memory_read', { method: 'POST', headers, body: '{}' })
  assert.equal(read.json.result.items.length, 2)
})

test('进程：没有令牌、非回环地址、拼错开关都不启动（退出码 2，stdout 没有 ready）', (t) => {
  const dir = tmp(t)
  const run = (args, env = {}) => spawnSync(process.execPath, [ENTRY, ...args], { encoding: 'utf8', timeout: 20000, env: { ...process.env, WHALE_SERVE_TOKEN: '', ...env } })
  const noToken = run(['--data', dir, '--port', '0'])
  assert.equal(noToken.status, 2)
  assert.match(noToken.stderr, /token is required/)
  assert.equal(noToken.stdout, '')
  const remote = run(['--data', dir, '--port', '0', '--host', '0.0.0.0'], { WHALE_SERVE_TOKEN: TOKEN })
  assert.equal(remote.status, 2)
  assert.match(remote.stderr, /loopback/)
  const typo = run(['--data', dir, '--port', '0', '--read-only', 'true'], { WHALE_SERVE_TOKEN: TOKEN })
  assert.equal(typo.status, 2)
  const weak = run(['--data', dir, '--port', '0'], { WHALE_SERVE_TOKEN: 'short' })
  assert.equal(weak.status, 2)
  assert.match(weak.stderr, /too weak/)
  const help = run(['--help'])
  assert.equal(help.status, 0)
  assert.match(help.stdout, /\/v1\/tools/)
  assert.match(help.stdout, /--exit-on-stdin-close/)
})

// ── 安全复审（heart-review/reviews.md 第 4 节，4.1–4.16）────────────────────
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const fakeTool = (name, run, properties = { id: { type: 'string' }, text: { type: 'string' } }) => ({ name, title: name, annotations: {}, inputSchema: { type: 'object', properties, additionalProperties: false }, run })

// 在本测试进程名下占住一个记忆目录的写锁（pid 是活的，别的进程不会回收它）
function holdWriteLock(t, mem) {
  const lock = path.join(mem, WRITE_LOCK)
  fs.mkdirSync(lock)
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, hostname: os.hostname(), token: 'held-by-test', acquiredAt: Date.now(), heartbeatAt: Date.now() }))
  const release = () => fs.rmSync(lock, { recursive: true, force: true })
  t.after(release)
  return release
}

// 原始 socket：发 payload，收到对方关连接（或 waitMs 到了）为止
function rawExchange(port, payload, waitMs) {
  return new Promise((resolve) => {
    const sock = net.connect(port, '127.0.0.1')
    const t0 = Date.now()
    let text = ''
    const timer = setTimeout(() => { sock.destroy(); resolve({ text, closed: false, ms: Date.now() - t0 }) }, waitMs)
    sock.setEncoding('utf8')
    sock.on('data', (d) => { text += d })
    sock.on('error', () => {})
    sock.on('close', () => { clearTimeout(timer); resolve({ text, closed: true, ms: Date.now() - t0 }) })
    if (payload) sock.write(payload)
  })
}

test('复审 4.1：库把等锁超时吞成 ok:false 时回 503 + Retry-After，不占幂等键；普通 ok:false 也不占键', (t) => {
  const dir = tmp(t)
  const results = [{ ok: false, error: LOCKED_MESSAGE }, { ok: true, id: 'exp_a', at: 'x' }, { ok: false, error: 'Experience not found: exp_b' }, { ok: true, id: 'exp_b', at: 'y' }]
  let calls = 0
  const app = createApp(cfgFor(dir), { tools: [fakeTool('memory_revise', () => results[calls++])] })
  const c = client(app)
  const locked = c.call('memory_revise', { id: 'exp_a' }, { 'idempotency-key': 'r1' })
  assert.deepEqual([locked.status, locked.body.error.code, locked.body.error.detail, locked.headers['Retry-After']], [503, 'busy', 'LOCK_TIMEOUT', '1'])
  assert.equal(app.metrics().idempotencyKeys, 0, '失败的那次不能进幂等缓存')
  const retried = c.call('memory_revise', { id: 'exp_a' }, { 'idempotency-key': 'r1' })
  assert.deepEqual([retried.status, retried.body.ok, retried.headers], [200, true, undefined], '同键重试要真的再跑一次，不是重放失败')
  const missing = c.call('memory_revise', { id: 'exp_b' }, { 'idempotency-key': 'r2' })
  assert.deepEqual([missing.status, missing.body.ok], [200, false])
  const again = c.call('memory_revise', { id: 'exp_b' }, { 'idempotency-key': 'r2' })
  assert.deepEqual([again.status, again.body.ok, again.headers], [200, true, undefined])
  assert.equal(calls, 4)
  assert.equal(c.call('memory_revise', { id: 'exp_b' }, { 'idempotency-key': 'r2' }).headers['Idempotent-Replay'], 'true', '成功的那次照常占键')

  assert.equal(isLockTimeout(LOCKED_MESSAGE), true)
  assert.equal(isLockTimeout(Object.assign(new Error('x'), { code: 'LOCK_TIMEOUT' })), true)
  assert.equal(isLockTimeout(new Error(LOCKED_MESSAGE)), true)
  assert.equal(isLockTimeout('Experience not found'), false)
  assert.equal(isLockTimeout(null), false)
})

test('复审 4.1：真库 + 真锁——revise / seal / link / unfinished / write 等锁超时都回 503；放开锁后同键重试真的写进去', async (t) => {
  const dir = tmp(t)
  const cfg = cfgFor(dir)
  const exp = await import('../packages/core/lib/self-experience.js')
  const a = exp.addExperience(cfg.mem, { text: '先有一条，还没弄完', unfinished: '那本书还没读完' })
  const b = exp.addExperience(cfg.mem, { text: '第二条' })
  const previous = setWriteLockTimeout(60)
  t.after(() => setWriteLockTimeout(previous))
  const app = createApp(cfg)
  const c = client(app)
  const calls = [
    ['memory_revise', { id: a.id, thought: '后来想通了' }],
    ['memory_link', { from: a.id, to: b.id, reason: '同一天的事' }],
    ['memory_seal', { id: b.id, sealed: true }],
    ['memory_unfinished', { id: a.id, state: 'done' }],
    ['memory_write', { text: '锁着的时候写不进去' }]
  ]
  const release = holdWriteLock(t, cfg.mem)
  for (const [name, args] of calls) {
    const res = c.call(name, args, { 'idempotency-key': 'k-' + name })
    assert.deepEqual([res.status, res.body.error && res.body.error.code, res.headers && res.headers['Retry-After']], [503, 'busy', '1'], name)
  }
  assert.equal(app.metrics().idempotencyKeys, 0)
  release()
  for (const [name, args] of calls) {
    const res = c.call(name, args, { 'idempotency-key': 'k-' + name })
    assert.deepEqual([res.status, res.body.ok, res.headers], [200, true, undefined], name)
  }
  const rows = exp.loadAll(cfg.mem, { includeSealed: true, reason: 'test:serve-integrity' })
  assert.equal(rows.length, 3)
  assert.equal(rows.find((r) => r.id === a.id).later.length, 1, '后记只多一条')
})

test('复审 4.2：命令行起的服务等写锁最多约 3 秒就回 503；这期间 /healthz 也只多等这么久', async (t) => {
  const root = tmp(t)
  const data = path.join(root, 'data')
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  const { addExperience, loadAll } = await import('../packages/core/lib/self-experience.js')
  const first = addExperience(mem, { text: '锁之前写下的一条' })
  const proc = start(t, ['--data', data, '--port', '0', '--quiet', 'true'], { WHALE_SERVE_TOKEN: TOKEN })
  const ready = await proc.ready
  const release = holdWriteLock(t, mem)

  const t0 = Date.now()
  const writing = request(ready.url + '/v1/tools/memory_write', { method: 'POST', headers: auth({ 'Idempotency-Key': 'w1' }), body: JSON.stringify({ text: '锁着的时候写的' }) })
  await delay(300)
  const probing = request(ready.url + '/healthz').then((r) => ({ ...r, ms: Date.now() - t0 }))
  const wrote = await writing
  const writeMs = Date.now() - t0
  const health = await probing
  assert.deepEqual([wrote.status, wrote.json.error.code, wrote.headers['retry-after']], [503, 'busy', '1'])
  assert.ok(writeMs >= 2500 && writeMs < 8000, '等锁应在 3 秒左右放弃，实际 ' + writeMs + 'ms')
  assert.equal(health.status, 200)
  assert.ok(health.ms < 8000, '/healthz 实际 ' + health.ms + 'ms')

  // revise 是「库把锁超时吞成 ok:false」那一类：同样 503，不占键
  const revising = await request(ready.url + '/v1/tools/memory_revise', { method: 'POST', headers: auth({ 'Idempotency-Key': 'r1' }), body: JSON.stringify({ id: first.id, thought: '后来又想了想' }) })
  assert.deepEqual([revising.status, revising.json.error.code], [503, 'busy'])

  release()
  const revised = await request(ready.url + '/v1/tools/memory_revise', { method: 'POST', headers: auth({ 'Idempotency-Key': 'r1' }), body: JSON.stringify({ id: first.id, thought: '后来又想了想' }) })
  assert.deepEqual([revised.status, revised.json.ok, revised.headers['idempotent-replay']], [200, true, undefined])
  const wrote2 = await request(ready.url + '/v1/tools/memory_write', { method: 'POST', headers: auth({ 'Idempotency-Key': 'w1' }), body: JSON.stringify({ text: '锁着的时候写的' }) })
  assert.deepEqual([wrote2.status, wrote2.json.ok], [200, true])
  assert.equal(loadAll(mem).length, 2)
})

test('复审 4.3：字符串参数有上限（recall / detail 的 query 500 字，其余 2000 字，按字数算）；/v1/tools 仍是 MCP 原表', (t) => {
  const dir = tmp(t)
  const cfg = cfgFor(dir)
  const app = createApp(cfg)
  const c = client(app)
  assert.equal(c.call('memory_recall', { query: '灯'.repeat(500) }).status, 200)
  assert.equal(c.call('memory_recall', { query: '🐋'.repeat(500) }).status, 200, '500 个表情是 1000 个 UTF-16 单元，但只有 500 个字')
  const long = c.call('memory_recall', { query: '灯'.repeat(501), mode: 'loose' })
  assert.deepEqual([long.status, long.body.error.code], [400, 'invalid_arguments'])
  assert.match(long.body.error.message, /arguments\.query is too long: at most 500/)
  assert.equal(c.call('memory_detail', { query: '灯'.repeat(501) }).body.error.code, 'invalid_arguments')
  assert.match(c.call('memory_write', { text: '长'.repeat(STRING_MAX_CHARS + 1) }).body.error.message, /arguments\.text is too long: at most 2000/)
  assert.match(c.call('memory_write', { text: 'x', quote: { text: '长'.repeat(STRING_MAX_CHARS + 1) } }).body.error.message, /arguments\.quote\.text is too long/)
  assert.match(c.call('memory_write', { text: 'x', feeling: ['长'.repeat(STRING_MAX_CHARS + 1)] }).body.error.message, /arguments\.feeling\[0\] is too long/)
  assert.equal(c.call('memory_read', {}).body.result.items.length, 0, '上面没有一条该写进去')

  assert.equal(validateArgs({ type: 'string', maxLength: 3 }, 'abcd'), 'arguments is too long: at most 3 characters（太长了：最多 3 个字）')
  assert.equal(validateArgs({ type: 'string', maxLength: 3 }, 'abc'), '')
  assert.equal(HTTP_LIMITS.memory_recall.query, 500)
  const limits = c.get('/v1/info').body.limits
  assert.deepEqual([limits.stringChars, limits.fieldChars.memory_recall.query, limits.fieldChars.memory_detail.query], [2000, 500, 500])
  // 上限只加在 HTTP 这一层：列出来的工具表、MCP 的 schema 都没被改
  assert.deepEqual(c.get('/v1/tools').body.tools, buildTools(cfg).map(({ run, ...rest }) => rest))
  assert.equal(JSON.stringify(buildTools(cfg).map((x) => x.inputSchema)).includes('maxLength'), false)
})

test('复审 4.4：单横线、长破折号、全角、少了横线、多余参数、同一开关写两次，都拒绝启动；统一入口转发也一样', (t) => {
  const dir = tmp(t)
  const env = { WHALE_SERVE_TOKEN: TOKEN }
  const bad = [
    ['-readonly', 'true'], ['—readonly', 'true'], ['–readonly', 'true'], ['－－readonly', 'true'], ['readonly=true'],
    ['-owner', 'true'], ['--owner', '—true'], ['--readonly', 'false', '--readonly', 'true'], ['--readonly', 'true', 'extra'], ['--quiet=true', '--quiet', 'false']
  ]
  for (const extra of bad) {
    assert.throws(() => parseServeArgs(['--data', dir, ...extra], env), /two ASCII hyphens|Unexpected argument|more than once/, extra.join(' '))
  }
  const fine = parseServeArgs(['--data', dir, '--readonly', 'true', '--owner=false', '--port', '0', '--exit-on-stdin-close', 'false'], env)
  assert.deepEqual([fine.readonly, fine.owner, fine.port, fine.exitOnStdinClose], [true, false, 0, false])

  const entry = path.join(root, 'packages', 'core', 'bin', 'whale-memory.mjs')
  for (const flag of ['-readonly', '—readonly']) {
    const res = spawnSync(process.execPath, [entry, 'serve', '--data', dir, '--port', '0', flag, 'true'], { encoding: 'utf8', timeout: 20000, env: { ...process.env, WHALE_SERVE_TOKEN: TOKEN } })
    assert.equal(res.status, 2, flag + ': ' + res.stderr)
    assert.match(res.stderr, /two ASCII hyphens/)
    assert.equal(res.stdout, '', '没有 ready 行：没起来')
  }
})

test('复审 4.5：令牌文件的权限——Windows 上新建后去掉继承，除当前账户、SYSTEM、Administrators 外谁都没有；POSIX 上已有文件权限太宽拒绝启动', (t) => {
  const dir = tmp(t)
  // POSIX 那条判断在任何系统上都能按 POSIX 口径跑（Windows 上文件的 mode 读出来是 0666，正好是「太宽」）
  const loose = path.join(dir, 'loose.token')
  fs.writeFileSync(loose, TOKEN + '\n', { mode: 0o644 })
  if (process.platform !== 'win32') fs.chmodSync(loose, 0o644)
  assert.throws(() => loadToken({ tokenFile: loose, platform: 'linux' }), /chmod 600/)
  if (process.platform !== 'win32') {
    fs.chmodSync(loose, 0o600)
    assert.equal(loadToken({ tokenFile: loose }).token, TOKEN)
    const made = loadToken({ tokenFile: path.join(dir, 'new', 'serve.token') })
    assert.equal(fs.statSync(path.join(dir, 'new', 'serve.token')).mode & 0o077, 0)
    assert.equal(made.aclRestricted, undefined)
    return
  }
  const file = path.join(dir, 'secrets', 'serve.token')
  const made = loadToken({ tokenFile: file })
  assert.equal(made.aclRestricted, true, made.warning)
  assert.equal(made.warning, undefined)
  assert.match(fs.readFileSync(file, 'utf8'), /^[0-9a-f]{64}\n$/)
  // 按 SID 判断，不看账户名（账户名随系统语言变）：icacls /save 导出的 SDDL 第二行形如 D:PAI(A;;FA;;;S-1-5-21-…)
  const sys32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32')
  const saved = path.join(dir, 'acl.sddl')
  const save = spawnSync(path.join(sys32, 'icacls.exe'), [file, '/save', saved], { encoding: 'utf8', windowsHide: true })
  assert.equal(save.status, 0, String(save.stdout) + String(save.stderr))
  const sddl = fs.readFileSync(saved, 'utf16le').replace(/^\uFEFF/, '')
  const dacl = /D:([A-Z]*)((?:\([^)]*\))+)/.exec(sddl)
  assert.ok(dacl, '读不出 DACL：' + sddl)
  assert.match(dacl[1], /P/, '要关掉继承（受保护的 DACL）：' + sddl)
  const aces = [...dacl[2].matchAll(/\(([^)]*)\)/g)].map((m) => m[1].split(';'))
  const who = spawnSync(path.join(sys32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], { encoding: 'utf8', windowsHide: true })
  const me = /S-1-\d+(?:-\d+)+/.exec(String(who.stdout))[0]
  // 允许的只有当前账户、SYSTEM（SY）、Administrators（BA），与 Windows 版 OpenSSH 对私钥文件的要求相同。
  // 以提权的管理员身份新建文件时（GitHub 的 Windows runner 就是这样），后两条会作为显式权限留下，
  // 「去掉继承」去不掉它们；它们本来也能接管任何文件。要防的是其他普通账户，那些一条都不许有。
  // SDDL 对本机内置的 Administrator（RID 500）写 LA、Guest（RID 501）写 LG，不写完整 SID；
  // GitHub runner 的 runneradmin 就是 RID 500，导出来是 D:PAI(A;;FA;;;SY)(A;;FA;;;BA)(A;;FA;;;LA)
  const isMe = (sid) => sid === me || (sid === 'LA' && /-500$/.test(me)) || (sid === 'LG' && /-501$/.test(me))
  const allowed = (sid) => isMe(sid) || ['SY', 'BA', 'S-1-5-18', 'S-1-5-32-544'].includes(sid)
  for (const [type, flags, , , , sid] of aces) {
    assert.doesNotMatch(flags, /ID/, '不能再有从目录继承来的权限：' + sddl)
    assert.ok(type !== 'A' || allowed(sid), '多出来的账户 ' + sid + '：' + sddl)
  }
  assert.ok(aces.some(([type, , rights, , , sid]) => type === 'A' && isMe(sid) && rights === 'FA'), '当前账户要有完全控制：' + sddl)
  // 已有文件：Windows 上不查 ACL（文档里如实写了），照用
  assert.equal(loadToken({ tokenFile: file }).created, false)
})

test('复审 4.6：令牌文件放在数据根里面（备份会把它带走）拒绝启动', (t) => {
  const base = tmp(t)
  const data = path.join(base, 'data')
  fs.mkdirSync(data)
  const within = [path.join(data, 'serve.token'), path.join(data, 'plugin-data', 'biomimetic-memory', 'serve.token'), data, path.join(base, 'x', '..', 'data', 'serve.token')]
  if (process.platform === 'win32') within.push(path.join(data.toUpperCase(), 'serve.token'))
  for (const file of within) assert.throws(() => parseServeArgs(['--data', data, '--token-file', file], {}), /outside the data root/, file)
  assert.equal(parseServeArgs(['--data', data, '--token-file', path.join(base, 'serve.token')], {}).tokenFile, path.join(base, 'serve.token'))
  assert.equal(parseServeArgs(['--data', data, '--token-file', path.join(base, 'data-token', 'serve.token')], {}).tokenFile, path.join(base, 'data-token', 'serve.token'), '名字只是前缀相同的兄弟目录不算在里面')
})

test('复审 4.7：asOf 只认 YYYY-MM-DD 或带时区的完整 ISO；宽松写法 400，不会悄悄变成 2001 年、返回「没有找到」', (t) => {
  const dir = tmp(t)
  const c = client(createApp(cfgFor(dir)))
  c.call('memory_write', { text: '今天在灯塔下面坐了一会儿' })
  const today = new Date().toLocaleDateString('sv-SE')
  for (const asOf of ['1', '12', '0', 'Nov 27', '2026/11/27', '2026-11-5', '', ' ' + today, '2026-11-27T00:00', '2026-11-27 10:00:00Z', '2026-11-27T10:00:00+0800',
    '2026-02-30', '2027-02-29', '2026-02-30T10:00:00Z', '2026-11-27T24:00:00Z', '2026-11-27T10:60:00Z', '2026-11-27T10:00:00+24:00']) {
    const res = c.call('memory_recall', { query: '灯塔', asOf })
    assert.deepEqual([res.status, res.body.error && res.body.error.code], [400, 'invalid_arguments'], JSON.stringify(asOf))
  }
  for (const tool of ['memory_read', 'memory_recap', 'memory_book', 'memory_chapters']) assert.equal(c.call(tool, { asOf: 'Nov 27' }).status, 400, tool)
  assert.equal(c.call('memory_detail', { query: '灯塔在哪', asOf: '1' }).status, 400)

  assert.equal(c.call('memory_recall', { query: '灯塔', asOf: today }).body.result.items.length, 1)
  for (const asOf of ['2999-01-01T00:00:00Z', '2999-01-01T08:00+08:00', '2999-01-01T00:00:00.123456+00:00']) assert.equal(c.call('memory_recall', { query: '灯塔', asOf }).body.result.items.length, 1, asOf)
  const past = c.call('memory_recall', { query: '灯塔', asOf: '2000-01-01T00:00:00Z' })
  assert.deepEqual([past.status, past.body.result.items.length], [200, 0])
  for (const ok of ['2028-02-29', '2000-02-29', '2026-11-27T23:59:59.999-05:30']) assert.equal(asOfProblem(ok), '', ok)
  for (const no of ['1900-02-29', '2026-13-01', '2026-00-10', '2026-11-00']) assert.notEqual(asOfProblem(no), '', no)
})

test('复审 4.8：没令牌却带着请求体的连接，回完 401 就断开，不再陪着收（声称 1 GiB 也一样）', async (t) => {
  const dir = tmp(t)
  const running = await listen({ ...cfgFor(dir), host: '127.0.0.1', port: 0 })
  t.after(() => running.close())
  const head = (pathname) => 'POST ' + pathname + ' HTTP/1.1\r\nHost: 127.0.0.1\r\nContent-Type: application/json\r\nContent-Length: 1073741824\r\n\r\n{"text":"'
  for (const pathname of ['/v1/tools/memory_write', '/v1/info']) {
    const res = await rawExchange(running.port, head(pathname), 5000)
    assert.match(res.text, /^HTTP\/1\.1 401 /, pathname)
    assert.match(res.text, /\r\nConnection: close\r\n/i)
    assert.equal(res.closed, true, pathname + '：连接要被服务端关掉，不能等着把 1 GiB 收完')
    assert.ok(res.ms < 3000, pathname + ' 用了 ' + res.ms + 'ms')
  }
  // 不带请求体的照常 keep-alive（不必每次重连）
  const plain = await rawExchange(running.port, 'GET /v1/info HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n', 300)
  assert.match(plain.text, /^HTTP\/1\.1 401 /)
  assert.equal(plain.closed, false)
  assert.equal(fs.existsSync(path.join(dir, 'plugin-data')), false)
})

test('复审 4.9：argv[1] 指向不存在的路径时，import serve / mcp 模块不抛（嵌进别的宿主时）', (t) => {
  const dir = tmp(t)
  for (const file of ['whale-memory-serve.mjs', 'whale-memory-mcp.mjs']) {
    const url = pathToFileURL(path.join(root, 'packages', 'core', 'bin', file)).href
    const res = spawnSync(process.execPath, ['--input-type=module', '-e', 'await import(' + JSON.stringify(url) + "); process.stdout.write('imported')", 'no-such-file-' + file], { cwd: dir, encoding: 'utf8', timeout: 20000, env: { ...process.env, WHALE_SERVE_TOKEN: '' } })
    assert.equal(res.status, 0, file + ': ' + res.stderr)
    assert.equal(res.stdout, 'imported')
  }
})

test('复审 4.10：幂等缓存满了也先查再淘汰（最老的键重试仍是重放）；命中后再核对有效期（时钟回拨也不重放过期的）', (t) => {
  const dir = tmp(t)
  let runs = 0
  // 审23-应改1：重放时回执里的经历 id 按当前身份过滤，假工具编出来的 id 在库里不存在会被去掉；
  // 所以「是不是同一份回执」改用不按身份过滤的 at 来认（这条测的是缓存淘汰，不是 id）
  const app = createApp(cfgFor(dir), { tools: [fakeTool('memory_write', () => ({ ok: true, id: 'id-' + (++runs), at: 'at-' + runs }))] })
  const c = client(app)
  for (let i = 0; i < IDEMPOTENCY_MAX; i += 1) c.call('memory_write', { text: 't' + i }, { 'idempotency-key': 'k-' + i })
  assert.equal(app.metrics().idempotencyKeys, IDEMPOTENCY_MAX)
  const oldest = c.call('memory_write', { text: 't0' }, { 'idempotency-key': 'k-0' })
  assert.equal(oldest.headers && oldest.headers['Idempotent-Replay'], 'true', '满容量时最老的键重试也要重放，不能多写一条')
  assert.equal(oldest.body.result.at, 'at-1')
  assert.equal(oldest.body.result.id, undefined, '库里没有这条经历：重放不交出这个 id')
  assert.equal(runs, IDEMPOTENCY_MAX)
  c.call('memory_write', { text: 'new' }, { 'idempotency-key': 'k-new' })
  assert.equal(app.metrics().idempotencyKeys, IDEMPOTENCY_MAX, '插入新键前才淘汰，总数不超')

  let clock = 10 * 3600e3
  let runs2 = 0
  const app2 = createApp(cfgFor(dir), { now: () => clock, tools: [fakeTool('memory_write', () => ({ ok: true, id: 'v-' + (++runs2) }))] })
  const c2 = client(app2)
  c2.call('memory_write', { text: 'before' }, { 'idempotency-key': 'before' })
  clock -= 3600e3
  c2.call('memory_write', { text: 'after' }, { 'idempotency-key': 'after' })
  clock += 11 * 60e3
  const late = c2.call('memory_write', { text: 'after' }, { 'idempotency-key': 'after' })
  assert.equal(late.headers, undefined, '过了 10 分钟就不重放，哪怕前面还排着一条「未来」的键')
  assert.equal(runs2, 3)
})

test('复审 4.11：500 类错误不把原始消息（本机路径）回给调用方，只写进 logError；/v1/doctor 不带绝对路径；400 rejected 仍回库的原话', async (t) => {
  const dir = tmp(t)
  const mark = path.basename(dir)   // 临时目录名独一无二：回给调用方的任何地方都不该出现它
  const logged = []
  const boom = (name, make) => fakeTool(name, () => { throw make() }, {})
  const app = createApp(cfgFor(dir), { logError: (line) => logged.push(line), tools: [
    boom('t_storage', () => Object.assign(new Error("EEXIST: file already exists, mkdir '" + path.join(dir, 'plugin-data') + "'"), { code: 'EEXIST' })),
    boom('t_bug', () => new TypeError('cannot read ' + dir)),
    boom('t_plain', () => new Error('text cannot be empty.'))
  ] })
  const c = client(app)
  const storage = c.call('t_storage', {})
  assert.deepEqual([storage.status, storage.body.error.code, storage.body.error.detail], [500, 'storage_error', 'EEXIST'])
  const bug = c.call('t_bug', {})
  assert.deepEqual([bug.status, bug.body.error.code, bug.body.error.detail], [500, 'internal_error', 'TypeError'])
  for (const res of [storage, bug]) assert.equal(JSON.stringify(res.body).includes(mark), false, JSON.stringify(res.body))
  assert.equal(logged.length, 2)
  assert.ok(logged.every((line) => line.includes(mark)), '原始消息要留在服务日志里')
  assert.match(logged[0], / error \/v1\/tools\/t_storage storage_error EEXIST: EEXIST/)
  const plain = c.call('t_plain', {})
  assert.deepEqual([plain.status, plain.body.error.code, plain.body.error.message], [400, 'rejected', 'text cannot be empty.'])
  assert.equal(logged.length, 2, '400 不写错误日志')

  // 真的存储错误：记忆目录的位置被一个普通文件占了
  const dir2 = tmp(t)
  fs.mkdirSync(path.join(dir2, 'plugin-data'))
  fs.writeFileSync(path.join(dir2, 'plugin-data', 'biomimetic-memory'), 'not a directory')
  const real = client(createApp(cfgFor(dir2), { logError: (line) => logged.push(line) })).call('memory_write', { text: '写不进去' })
  assert.deepEqual([real.status, real.body.error.code], [500, 'storage_error'])
  assert.equal(JSON.stringify(real.body).includes(path.basename(dir2)), false, JSON.stringify(real.body))

  // 体检：report.dir 去掉，各项说明里的目录换成标记
  const { runDoctor } = await import('../packages/core/lib/ops/doctor.js')
  const { addExperience } = await import('../packages/core/lib/self-experience.js')
  addExperience(cfgFor(dir).mem, { text: '体检前写一条' })
  const doc = client(createApp(cfgFor(dir), { doctor: runDoctor })).get('/v1/doctor')
  assert.deepEqual([doc.status, doc.body.ok], [200, true])
  assert.equal('dir' in doc.body.report, false)
  assert.equal(JSON.stringify(doc.body).includes(mark), false, JSON.stringify(doc.body))
  assert.equal(doc.body.report.checks[0].detail, undefined)
  assert.equal(typeof doc.body.report.counts.checks, 'number')
  const failed = client(createApp(cfgFor(dir), { logError: (line) => logged.push(line), doctor: () => { throw Object.assign(new Error('EACCES ' + dir), { code: 'EACCES' }) } })).get('/v1/doctor')
  assert.deepEqual([failed.status, failed.body.error.code, failed.body.error.detail], [500, 'doctor_failed', 'EACCES'])
  assert.equal(JSON.stringify(failed.body).includes(mark), false)
})

test('复审 4.12：--exit-on-stdin-close true——父进程关掉 stdin，服务优雅停止（在途请求回完，退出码 0）；stdin 不是管道就不启动', async (t) => {
  const base = tmp(t)
  const args = [ENTRY, '--data', path.join(base, 'data'), '--port', '0', '--quiet', 'true', '--exit-on-stdin-close', 'true']
  const env = { ...process.env, WHALE_SERVE_TOKEN: TOKEN }
  const child = spawn(process.execPath, args, { stdio: ['pipe', 'pipe', 'pipe'], env })
  t.after(() => child.kill())
  let err = ''
  child.stderr.setEncoding('utf8')
  child.stderr.on('data', (d) => { err += d })
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  const ready = await new Promise((resolve, reject) => {
    let out = ''
    child.stdout.setEncoding('utf8')
    child.stdout.on('data', (d) => { out += d; const i = out.indexOf('\n'); if (i >= 0) resolve(JSON.parse(out.slice(0, i))) })
    exited.then((r) => reject(new Error('exited early ' + JSON.stringify(r) + ' ' + err)))
  })
  assert.equal((await request(ready.url + '/healthz')).status, 200)

  // 一个请求体只发了一半的写入：stdin 关掉之后它照样要拿到回复
  const sock = net.connect(ready.port, '127.0.0.1')
  await new Promise((resolve) => sock.once('connect', resolve))
  const buf = Buffer.from(JSON.stringify({ text: '停服务之前写下的最后一条' }), 'utf8')
  let reply = ''
  sock.setEncoding('utf8')
  sock.on('data', (d) => { reply += d })
  sock.on('error', () => {})
  sock.write('POST /v1/tools/memory_write HTTP/1.1\r\nHost: 127.0.0.1\r\nAuthorization: Bearer ' + TOKEN + '\r\nContent-Type: application/json\r\nContent-Length: ' + buf.length + '\r\n\r\n')
  sock.write(buf.subarray(0, 10))
  await delay(150)
  child.stdin.end()
  await delay(300)
  sock.write(buf.subarray(10))
  const result = await Promise.race([exited, delay(10000).then(() => ({ code: 'timeout' }))])
  assert.deepEqual(result, { code: 0, signal: null }, err)
  assert.match(reply, /^HTTP\/1\.1 200 /)
  assert.match(reply, /\r\nConnection: close\r\n/i)
  const { loadAll } = await import('../packages/core/lib/self-experience.js')
  assert.deepEqual(loadAll(path.join(base, 'data', 'plugin-data', 'biomimetic-memory')).map((r) => r.then.text), ['停服务之前写下的最后一条'])

  const ignored = spawnSync(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'], encoding: 'utf8', timeout: 20000, env })
  assert.equal(ignored.status, 2, ignored.stderr)
  assert.match(ignored.stderr, /needs stdin to be a pipe/)
  assert.equal(ignored.stdout, '')
})

test('复审 4.13：超时按 1 秒一查（请求头只发一半，约 1–2 秒断开，不再拖到 30 秒）', async (t) => {
  const dir = tmp(t)
  const running = await listen({ ...cfgFor(dir), host: '127.0.0.1', port: 0 })
  t.after(() => running.close())
  running.server.headersTimeout = 500
  running.server.requestTimeout = 1000
  const res = await rawExchange(running.port, 'GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\n', 6000)
  assert.equal(res.closed, true, '半截请求头的连接要被关掉')
  assert.ok(res.ms < 4000, '用了 ' + res.ms + 'ms')
  assert.match(res.text, /^HTTP\/1\.1 408 /)
})

test('复审 4.13：同时最多 64 条连接，第 65 条直接断开；放掉之后照常服务', async (t) => {
  const dir = tmp(t)
  const running = await listen({ ...cfgFor(dir), host: '127.0.0.1', port: 0 })
  t.after(() => running.close())
  assert.equal(running.server.maxConnections, MAX_CONNECTIONS)
  const socks = []
  t.after(() => { for (const s of socks) s.destroy() })
  for (let i = 0; i < MAX_CONNECTIONS; i += 1) {
    const s = net.connect(running.port, '127.0.0.1')
    s.on('error', () => {})
    socks.push(s)
    await new Promise((resolve) => s.once('connect', resolve))
  }
  const count = () => new Promise((resolve) => running.server.getConnections((e, n) => resolve(n)))
  for (let i = 0; i < 100 && (await count()) < MAX_CONNECTIONS; i += 1) await delay(20)
  assert.equal(await count(), MAX_CONNECTIONS)
  const extra = await rawExchange(running.port, 'GET /healthz HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n', 3000)
  assert.deepEqual([extra.closed, extra.text], [true, ''], '第 65 条不该被服务')
  for (const s of socks) s.destroy()
  for (let i = 0; i < 100 && (await count()) > 0; i += 1) await delay(20)
  assert.equal((await request(running.url + '/healthz')).status, 200)
})

test('复审 4.14：Host 整串匹配——带别的东西的一律 403，回环名字（可带端口）照常', (t) => {
  const dir = tmp(t)
  const app = createApp(cfgFor(dir))
  for (const host of ['127.0.0.1:x@evil.com', '[::1]evil.com', 'localhost:', '127.0.0.1:', 'localhost.', 'localhost:7411:1', '127.0.0.1.evil.com', 'localhost@evil.com', '[::1]:7411x', ' localhost', '127.0.0.1:123456', '[::1', '::1']) {
    const res = client(app, { host }).get('/v1/info')
    assert.deepEqual([res.status, res.body.error && res.body.error.code], [403, 'forbidden_host'], JSON.stringify(host))
  }
  for (const host of ['127.0.0.1', '127.0.0.1:65535', 'LocalHost:80', '[::1]', '[::1]:7411']) assert.equal(client(app, { host }).get('/v1/info').status, 200, host)
})

test('复审 4.15：请求体前面的 BOM 去掉再解析；纯函数入口 handle() 也挡超过上限的请求体', (t) => {
  const dir = tmp(t)
  const app = createApp(cfgFor(dir))
  const c = client(app)
  assert.equal(c.post('/v1/tools/memory_recall', String.fromCharCode(0xFEFF) + '{"query":"灯塔"}').status, 200)
  const bytes = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('{"query":"灯塔"}', 'utf8')])
  assert.equal(app.handle({ method: 'POST', url: '/v1/tools/memory_recall', headers: { host: '127.0.0.1', authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }, body: bytes }).status, 200)
  const huge = c.post('/v1/tools/memory_write', JSON.stringify({ text: 'a'.repeat(MAX_BODY_BYTES) }))
  assert.deepEqual([huge.status, huge.body.error.code], [413, 'too_large'])
  assert.equal(fs.existsSync(path.join(dir, 'plugin-data')), false)
})

test('复审 4.16：--host localhost 实际按 127.0.0.1 监听；listen 只接受回环名字；地址核对用的判断', async (t) => {
  const dir = tmp(t)
  const running = await listen({ ...cfgFor(dir), host: 'localhost', port: 0 })
  t.after(() => running.close())
  assert.match(running.url, /^http:\/\/127\.0\.0\.1:\d+$/)
  assert.equal(running.server.address().address, '127.0.0.1')
  // 不是回环名字：在绑定之前就拒绝（不会真的去开一个对外的端口）
  await assert.rejects(listen({ ...cfgFor(dir), host: '0.0.0.0', port: 0 }), (e) => e.code === 'NOT_LOOPBACK')
  for (const a of ['127.0.0.1', '127.255.0.9', '::1', '::ffff:127.0.0.1']) assert.equal(isLoopbackAddress(a), true, a)
  for (const a of ['0.0.0.0', '::', '192.168.1.5', '::ffff:10.0.0.1', '', '1270.0.0.1', '127.0.0.1.5', 'localhost']) assert.equal(isLoopbackAddress(a), false, a)
})

// ── 文档里的例子 ────────────────────────────────────────────────────────
// 上一版文档里的 curl 例子有两条会 400（memory_write 带了它没有的 asOf；memory_revise 用了 text 而不是 thought），
// 嵌入例子没给记忆目录会 500。文档只对了参数名和路由，没人真跑过例子——现在跑。
test('文档里的例子真能跑通：中英两份的每一条 curl 都发给服务，全部 200 且 ok；嵌入例子只给数据根也能用', async (t) => {
  for (const file of ['adapters/http/README.md', 'docs/en/service.md']) {
    const dir = tmp(t)
    const c = client(createApp({ data: dir, owner: false, readonly: false, token: TOKEN }))
    const doc = fs.readFileSync(path.join(root, file), 'utf8')
    const calls = [...doc.matchAll(/\/v1\/tools\/(memory_[a-z_]+)[^\n]*\n(?:[^\n]*\n){0,3}?\s*-d '(\{.*\})'/g)].map((m) => [m[1], m[2]])
    assert.ok(calls.length >= 4, file + ' 里应当至少有四条例子')
    let written
    for (const [tool, raw] of calls) {
      const body = JSON.parse(raw.replace(/<result\.(id|at)>/g, (_, field) => written[field]))
      const res = c.call(tool, body)
      assert.deepEqual([tool, res.status, res.body.ok], [tool, 200, true], file + '：' + raw)
      if (tool === 'memory_write') {
        written = res.body.result
        await new Promise(resolve => setTimeout(resolve, 5)) // 后记严格晚于写入
      }
      if (tool === 'memory_recall') assert.equal(res.body.result.items[0].id, written.id)
      if (tool === 'memory_read') {
        assert.equal(body.asOf, written.at)
        assert.equal(res.body.result.items[0].id, written.id)
        assert.deepEqual(res.body.result.items[0].later, [])
      }
    }
  }
  assert.throws(() => createApp({ token: TOKEN }), /cfg\.data .* or cfg\.mem/)
})

// 「今天去看海」的 GBK 字节：Windows 命令行里发中文，请求体常常就是这样
const GBK = Buffer.from([0xBD, 0xF1, 0xCC, 0xEC, 0xC8, 0xA5, 0xBF, 0xB4, 0xBA, 0xA3])

test('请求体不是 UTF-8：400，什么都不写；截断的字也算；合法的 UTF-8（带 BOM、带 U+FFFD 本身）照常', (t) => {
  const app = createApp(cfgFor(tmp(t)))
  const post = (body, type = 'application/json') => app.handle({ method: 'POST', url: '/v1/tools/memory_write', headers: { host: 'localhost', authorization: 'Bearer ' + TOKEN, 'content-type': type }, body })
  const items = () => client(app).call('memory_read', {}).body.result.items.map((x) => x.text)
  for (const bytes of [GBK, Buffer.from('海').subarray(0, 2)]) {
    const r = post(Buffer.concat([Buffer.from('{"text":"'), bytes, Buffer.from('"}')]))
    assert.equal(r.status, 400, JSON.stringify(r))
    assert.equal(r.body.error.code, 'invalid_json')
    assert.match(r.body.error.message, /UTF-8.*（.*UTF-8/)
  }
  assert.equal(post(GBK, 'text/plain').status, 415, '类型不对的照旧先说类型')
  assert.deepEqual(items(), [], '乱码不能写进记忆')
  assert.equal(post(Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), Buffer.from('{"text":"今天去看海\uFFFD"}')])).status, 200)
  assert.deepEqual(items(), ['今天去看海\uFFFD'])
})

// ── 接了本机模型的几个工具：run 返回 Promise ─────────────────────────────
function withModelPort(t, port) {
  const before = process.env.WHALE_LOCAL_RECALL_PORT
  process.env.WHALE_LOCAL_RECALL_PORT = String(port)
  t.after(() => { if (before === undefined) delete process.env.WHALE_LOCAL_RECALL_PORT; else process.env.WHALE_LOCAL_RECALL_PORT = before })
}

test('返回 Promise 的工具要等它做完：结果照实给、出错走正常的错误出口、耗时和计数照记；同步的工具照旧同步返回', async (t) => {
  withModelPort(t, 9)
  const app = createApp(cfgFor(tmp(t), { owner: true }))
  const c = client(app)
  assert.equal(c.call('memory_write', { text: '去码头看了灯塔的灯', unfinished: '灯是谁点的' }).status, 200)
  // 醒来只读未完的事，不问模型
  const woke = await c.call('memory_attention', { turn: 1, trigger: 'wake' })
  assert.equal(woke.status, 200)
  assert.equal(woke.route, '/v1/tools/memory_attention')
  assert.match(woke.body.result.block, /灯是谁点的/, '以前这里是空对象')
  const bad = await c.call('memory_recall_local', { query: '灯塔', limit: 99 })
  assert.equal(bad.body.ok, false)
  assert.ok(bad.status >= 400, JSON.stringify(bad))
  assert.equal(app.metrics().tools.memory_recall_local.errors, 1)
  assert.equal(app.metrics().requests, 3)

  const errors = []
  const fake = createApp(cfgFor(tmp(t)), { logError: (x) => errors.push(x), tools: [
    fakeTool('memory_recall_local', async () => ({ status: 'related', items: [] })),
    fakeTool('memory_recall_dual', async () => { throw Object.assign(new Error('C:/somewhere/private'), { code: 'EIO' }) }),
    fakeTool('memory_attention', async () => ({ ok: false, code: 'LOCK_TIMEOUT', error: LOCKED_MESSAGE }))
  ] })
  const f = client(fake)
  assert.deepEqual((await f.call('memory_recall_local', {})).body, { ok: true, result: { status: 'related', items: [] } })
  const broken = await f.call('memory_recall_dual', {})
  assert.equal(broken.status, 500)
  assert.equal(broken.body.error.code, 'storage_error')
  assert.equal(JSON.stringify(broken).includes('somewhere'), false, '原话只进日志')
  assert.equal(errors.length, 1)
  assert.equal((await f.call('memory_attention', {})).status, 503)
})

test('真起一个监听：本机模型没开时回错误，服务还在', async (t) => {
  // 占一个端口再放开，得到没有模型在听的端口
  const idle = net.createServer()
  await new Promise((r) => idle.listen(0, '127.0.0.1', r))
  const port = idle.address().port
  await new Promise((r) => idle.close(r))
  withModelPort(t, port)
  const running = await listen({ ...cfgFor(tmp(t)), port: 0 }, { logError: () => {} })
  t.after(() => running.close())
  const headers = { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }
  const call = (name, args) => request(running.url + '/v1/tools/' + name, { method: 'POST', headers, body: JSON.stringify(args) })
  await call('memory_write', { text: '去码头看了灯塔的灯' })
  const failed = await call('memory_recall_local', { query: '灯塔' })
  assert.ok(failed.status >= 500, '没查成不能回成功：' + failed.status)
  assert.equal((await call('memory_read', {})).status, 200, '一次失败不能带走整个服务')
})

test('找不到引用或章节时返回 400 和调用方给的 id', t => {
  const c = client(createApp(cfgFor(tmp(t))))
  for (const [name, args, id] of [
    ['memory_write', { text: '不应回显这句话', refs: ['exp_missing'] }, 'exp_missing'],
    ['memory_chapter', { action: 'rename', id: 'ch_missing', name: '新名字' }, 'ch_missing'],
    ['memory_chapter', { action: 'close', id: 'ch_missing', to: '2026-10-01' }, 'ch_missing']
  ]) {
    const r = c.call(name, args)
    assert.equal(r.status, 400)
    assert.equal(r.body.error.code, 'rejected')
    assert.ok(r.body.error.message.includes(id))
    assert.doesNotMatch(r.body.error.message, /不应回显/)
  }
})

test('想象抽屉关闭时本机服务保留测试提示和打开方法', t => {
  const r = client(createApp(cfgFor(tmp(t)))).call('memory_imagined', {})
  assert.equal(r.body.ok, false)
  assert.match(r.body.result.warning, /测试功能/)
  assert.match(r.body.result.enable, /--owner true --imagined true/)
})

test('HTTP：整数给成字符串、抽屉带额外空字段时在调用工具前拒绝', (t) => {
  const c = client(createApp(cfgFor(tmp(t), { owner: true })))
  assert.equal(c.call('memory_recall', { query: '灯', excerptChars: '100' }).body.error.code, 'invalid_arguments')
  assert.equal(c.call('memory_unsaid', { action: 'discard', id: 'x', imagining: null }).body.error.code, 'invalid_arguments')
  assert.equal(c.post('/v1/tools/memory_waking', 'false').body.error.code, 'invalid_arguments')
})

test('HTTP 体检保留命令行的旧副本提醒，不泄露路径或正文', async (t) => {
  const { runDoctor } = await import('../packages/core/lib/ops/doctor.js')
  const cfg = cfgFor(tmp(t))
  fs.mkdirSync(cfg.mem, { recursive: true })
  const copy = '.memory.sqlite.resign-backup-2026-12-20T08-30-00-123Z-4321'
  fs.writeFileSync(path.join(cfg.mem, copy), '旧正文')
  const cli = runDoctor(cfg.mem)
  const { report } = client(createApp(cfg, { doctor: runDoctor })).get('/v1/doctor').body
  assert.equal(report.ok, cli.ok)
  assert.ok(cli.notices.some((s) => s.includes(copy)))
  assert.deepEqual(report.notices, cli.notices)
  assert.ok(!JSON.stringify(report).includes(path.basename(cfg.data)))
  assert.doesNotMatch(JSON.stringify(report), /旧正文/)
})
