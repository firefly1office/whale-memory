// 本机服务（packages/core/bin/whale-memory-serve.mjs）：
// 令牌、回环、Origin/Host、参数校验、幂等键、错误分类、指标不带正文、真起一个进程走一遍。
// 所有数据都在系统临时目录里造。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import {
  createApp, listen, parseServeArgs, loadToken, validateArgs,
  MAX_BODY_BYTES, MIN_TOKEN_LENGTH, IDEMPOTENT_TOOLS, DEFAULT_PORT
} from '../packages/core/bin/whale-memory-serve.mjs'
import { buildTools } from '../packages/core/bin/whale-memory-mcp.mjs'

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
  fs.writeFileSync(weak, 'short\n')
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
  assert.equal(c.call('memory_read', {}).body.result.sealedHidden, 1)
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
  const long = c.call('memory_write', { text: '长'.repeat(2001) })
  assert.equal(long.status, 400)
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
  assert.deepEqual(retry.body, first.body)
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
  const app = createApp(cfgFor(dir), { tools: [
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
  assert.equal(client(createApp(cfgFor(dir), { doctor: () => { throw new Error('读不了') } })).get('/v1/doctor').body.error.code, 'doctor_failed')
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
  // 刚好不超限的照常处理（这里正文超了库自己的 2000 字上限，所以是库拒绝的 400，不是 413）
  const fits = await request(running.url + '/v1/tools/memory_write', { method: 'POST', headers: auth(), body: JSON.stringify({ text: 'a'.repeat(MAX_BODY_BYTES - 100) }) })
  assert.deepEqual([fits.status, fits.json.error.code], [400, 'rejected'])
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
  const dir = tmp(t)
  const tokenFile = path.join(dir, 'serve.token')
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
})
