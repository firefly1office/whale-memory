#!/usr/bin/env node
// whale-memory 的本机服务：HTTP/JSON，只听回环地址，必须带令牌。不启动它，就一个端口都不开。
//
//   whale-memory-serve --data <数据根目录> --token-file <文件> [--port 7411] [--host 127.0.0.1]
//                      [--owner true] [--readonly true] [--quiet true]
//
// 数据根目录下面有 plugin-data/（和 CLI、MCP 的 --data 一样）；不给就用 WHALE_DATA_DIR，再不给用 ./data。
// 令牌：--token-file 指到一个文件（不存在就生成一个随机的写进去），或者环境变量 WHALE_SERVE_TOKEN。
// 两个都没有就不启动。
//
// 为什么有它：CLI 每个动作起一次进程，MCP 只走 stdio。常驻的宿主（尤其不是 Node 写的）需要一个
// 不用反复冷启动、能探活、超时了敢重试的入口。它**不是新的一套接口**——工具表就是 MCP 那一张
// （buildTools），守的边界一条不少：
//   - then 不可改：写下的只能追加后记（memory_revise），不能改原文
//   - 没有记录就说没有：召回不到就返回空，不编
//   - 封存不外露；没说出口的抽屉默认不开（--owner true 才有）
//   - 不提供导入、导出、删除、改提示词、改设置：这些高风险操作仍然只在 CLI 里由人来做
//
// 多出来的只有传输层该管的事：
//   - 除 GET /healthz 外一律要 `Authorization: Bearer <令牌>`
//   - 只绑回环地址；带 Origin 的请求（浏览器发的）和 Host 不是本机的请求（DNS 重绑定）一律拒绝
//   - 参数先按工具的 inputSchema 验一遍：多出来的字段直接 400——asOf 拼错不会被悄悄当成「现在」
//   - 写工具可带 Idempotency-Key：超时重试不会多写一条（只在进程内记 10 分钟，重启就忘）
//   - 日志只写方法、路由、状态、耗时；不写请求体、不写返回体、不写原始 URL
//
// 它仍然不是「有 SLA 的服务」（契约 §6-4 没变）：单进程、同步执行、一次一个请求；
// 库有多大、一次召回要多久，见 docs/scale-zh.md。
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { parseArgs as parseDataArgs, buildTools } from './whale-memory-mcp.mjs'
import { snapshot as coreMetrics } from '../lib/metrics.js'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8')).version } catch { return '0.0.0' } })()

export const API_VERSION = 'v1'
export const CONTRACT_VERSION = '1.0'
export const DEFAULT_PORT = 7411
export const DEFAULT_HOST = '127.0.0.1'
export const MAX_BODY_BYTES = 256 * 1024
export const MIN_TOKEN_LENGTH = 24
export const IDEMPOTENCY_TTL_MS = 10 * 60 * 1000
export const IDEMPOTENCY_MAX = 1000
// 认幂等键的工具：返回的都是「回执」（id / ok / noop / at）。读工具与醒来不认——它们的返回里有正文，
// 不值得为了重放在内存里多留一份。抽屉只有写动作认（见 idempotentCall）。
export const IDEMPOTENT_TOOLS = Object.freeze(['memory_write', 'memory_revise', 'memory_unfinished', 'memory_seal', 'memory_link', 'memory_chapter', 'memory_unsaid'])

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost'])
const KNOWN_FLAGS = new Set(['data', 'owner', 'readonly', 'lang', 'host', 'port', 'token-file', 'quiet'])
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{1,128}$/

// ── 参数与令牌 ──────────────────────────────────────────────────────────
export function parseServeArgs(argv, env = process.env) {
  // 认不出的开关直接报错：把 --readonly 拼成 --read-only 而被悄悄忽略，等于把写工具放开了
  for (const a of argv) {
    if (!a.startsWith('--')) continue
    const name = a.slice(2).split('=')[0]
    if (!KNOWN_FLAGS.has(name)) throw new Error('Unknown option --' + name + '（不认识的参数 --' + name + '；可用：' + [...KNOWN_FLAGS].map((k) => '--' + k).join(' ') + '）')
  }
  const get = (k) => { const i = argv.indexOf('--' + k); if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1]; const eq = argv.find((a) => a.startsWith('--' + k + '=')); return eq ? eq.slice(k.length + 3) : '' }
  const given = (k) => argv.includes('--' + k) || argv.some((a) => a.startsWith('--' + k + '='))
  const base = parseDataArgs(argv)   // data / mem / owner / readonly / lang，口径与 MCP 相同（布尔开关必须写清 true / false）

  const host = get('host') || DEFAULT_HOST
  if (!LOOPBACK_HOSTS.has(host)) {
    throw new Error('--host only accepts a loopback address (127.0.0.1 / ::1 / localhost), got: ' + host + '（--host 只接受回环地址。要给别的机器用，请在你自己的反向代理或 SSH 隧道里解决鉴权与加密，本服务不直接对外）')
  }
  let port = DEFAULT_PORT
  if (given('port')) {
    const raw = get('port')
    port = Number(raw)
    if (raw === '' || !Number.isInteger(port) || port < 0 || port > 65535) throw new Error('--port must be an integer between 0 and 65535（--port 要是 0–65535 的整数；0 = 让系统挑一个空闲端口）')
  }
  let quiet = false
  if (given('quiet')) {
    const raw = get('quiet')
    if (raw !== 'true' && raw !== 'false') throw new Error('--quiet needs an explicit value: --quiet true or --quiet false（--quiet 要写清楚 true 或 false）')
    quiet = raw === 'true'
  }
  const tokenFile = get('token-file') ? path.resolve(get('token-file')) : ''
  if (given('token-file') && !tokenFile) throw new Error('--token-file needs a path（--token-file 后面要跟文件路径）')
  if (!tokenFile && !String(env.WHALE_SERVE_TOKEN || '').trim()) {
    throw new Error('A token is required: pass --token-file <path> (created if missing) or set WHALE_SERVE_TOKEN（必须有令牌：用 --token-file <文件>（不存在会生成），或者设环境变量 WHALE_SERVE_TOKEN。没有令牌就不启动）')
  }
  return { ...base, host, port, quiet, tokenFile }
}

function checkToken(token, where) {
  if (typeof token !== 'string' || token.length < MIN_TOKEN_LENGTH || /\s/.test(token)) {
    throw new Error('The token in ' + where + ' is too weak: at least ' + MIN_TOKEN_LENGTH + ' characters, no whitespace（' + where + ' 里的令牌太弱：至少 ' + MIN_TOKEN_LENGTH + ' 个字符、不能有空白）')
  }
  return token
}

/** 取令牌。给了 tokenFile 就以文件为准：文件不存在时生成 32 字节随机数写进去（只建不覆盖）。 */
export function loadToken({ tokenFile = '', env = process.env } = {}) {
  if (tokenFile) {
    if (fs.existsSync(tokenFile)) return { token: checkToken(fs.readFileSync(tokenFile, 'utf8').trim(), tokenFile), source: 'file', created: false }
    const token = crypto.randomBytes(32).toString('hex')
    fs.mkdirSync(path.dirname(tokenFile), { recursive: true })
    // wx：别人抢先建了就报错，不覆盖；0600 在 POSIX 上只让本人读（Windows 忽略这个位，靠目录权限）
    fs.writeFileSync(tokenFile, token + '\n', { encoding: 'utf8', mode: 0o600, flag: 'wx' })
    return { token, source: 'file', created: true }
  }
  return { token: checkToken(String(env.WHALE_SERVE_TOKEN || '').trim(), 'WHALE_SERVE_TOKEN'), source: 'env', created: false }
}

// ── 小工具 ──────────────────────────────────────────────────────────────
const digest = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest()
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)

// 键排序后的 JSON：同一组参数换个键顺序，幂等键仍算同一次请求
function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
  return JSON.stringify(value)
}

/**
 * 按工具表里用到的那一小块 JSON Schema 校验：object（properties / required / additionalProperties:false）、
 * string / number / boolean / array（items）/ enum。返回第一处不符的说明，全对返回 ''。
 * 只为挡住「字段名拼错被悄悄忽略」和「类型给错」，不是通用校验器。
 */
export function validateArgs(schema, value, where = 'arguments') {
  if (!schema || typeof schema !== 'object') return ''
  if (schema.enum && !schema.enum.includes(value)) return where + ' must be one of ' + schema.enum.join(' / ') + '（只能是 ' + schema.enum.join(' / ') + '）'
  const want = schema.type
  if (want === 'object') {
    if (typeOf(value) !== 'object') return where + ' must be an object（要是对象）'
    const props = schema.properties || {}
    for (const key of Object.keys(value)) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) {
        if (schema.additionalProperties === false) return 'Unknown field ' + where + '.' + key + '（不认识的字段 ' + key + '；可用：' + Object.keys(props).join(' / ') + '）'
        continue
      }
      const problem = validateArgs(props[key], value[key], where + '.' + key)
      if (problem) return problem
    }
    for (const key of schema.required || []) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) return 'Missing ' + where + '.' + key + '（缺少 ' + key + '）'
    }
    return ''
  }
  if (want === 'array') {
    if (!Array.isArray(value)) return where + ' must be an array（要是数组）'
    for (let i = 0; i < value.length; i += 1) {
      const problem = validateArgs(schema.items, value[i], where + '[' + i + ']')
      if (problem) return problem
    }
    return ''
  }
  if (want === 'number') return typeof value === 'number' && Number.isFinite(value) ? '' : where + ' must be a number（要是数字）'
  if (want === 'string' || want === 'boolean') return typeof value === want ? '' : where + ' must be a ' + want + '（类型要是 ' + want + '）'
  return ''
}

// 库抛出来的错分三种：带 code 的是存储层的事（坏行、读不了、被占着）；不带 code 的普通 Error 是
// 库拒绝了这组参数（空正文、超长、找不到引用）；TypeError 之类是我们自己的 bug。
function classify(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  const message = String(error && error.message ? error.message : error)
  if (code === 'LOCK_TIMEOUT' || code === 'STORE_BUSY') return { status: 503, code: 'busy', message, detail: code, retryAfter: 1 }
  if (code) return { status: 500, code: 'storage_error', message, detail: code }
  if (error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || error instanceof SyntaxError) return { status: 500, code: 'internal_error', message }
  return { status: 400, code: 'rejected', message }
}

function hostnameOf(hostHeader) {
  const raw = String(hostHeader || '').trim().toLowerCase()
  if (!raw) return ''
  if (raw.startsWith('[')) { const end = raw.indexOf(']'); return end > 0 ? raw.slice(1, end) : '' }
  const colon = raw.lastIndexOf(':')
  return colon >= 0 ? raw.slice(0, colon) : raw
}

const fail = (status, code, message, extra = {}) => ({ status, body: { ok: false, error: { code, message, ...(extra.detail ? { detail: extra.detail } : {}) } }, ...(extra.headers ? { headers: extra.headers } : {}) })

// ── 应用（纯函数：不碰 socket，方便测试，也方便嵌进别的 Node 宿主）──────────
/**
 * createApp(cfg, deps) → { handle, route, metrics, tools }
 *   cfg：{ data, mem, owner, readonly, lang, token }
 *   deps.doctor(dir) → 体检报告（不给就没有 /v1/doctor）；deps.tools 只给测试换工具表用。
 * handle({ method, url, headers, body }) → { status, headers?, body, route }，同步返回。
 */
export function createApp(cfg, { doctor = null, tools: toolsOverride = null, now = () => Date.now() } = {}) {
  if (!cfg || typeof cfg.token !== 'string' || cfg.token.length < MIN_TOKEN_LENGTH) throw new Error('createApp needs cfg.token (at least ' + MIN_TOKEN_LENGTH + ' characters)（createApp 需要 cfg.token）')
  const tools = toolsOverride || buildTools(cfg)
  const byName = new Map(tools.map((t) => [t.name, t]))
  const publicTools = tools.map(({ run, ...t }) => t)
  const expected = digest(cfg.token)
  const idem = new Map()   // tool + '\n' + key → { hash, at, body }
  const stats = { since: now(), requests: 0, status: { '2xx': 0, '4xx': 0, '5xx': 0 }, authFailures: 0, idempotentReplays: 0, tools: {} }

  const authorized = (headers) => {
    const m = /^Bearer[ ]+(.+)$/i.exec(String(headers.authorization || '').trim())
    return Boolean(m) && crypto.timingSafeEqual(digest(m[1]), expected)
  }
  const idempotentCall = (tool, args) => IDEMPOTENT_TOOLS.includes(tool.name) && !(tool.name === 'memory_unsaid' && args.action === 'list')
  const pruneIdem = (t) => {
    for (const [k, v] of idem) { if (t - v.at > IDEMPOTENCY_TTL_MS) idem.delete(k); else break }
    while (idem.size >= IDEMPOTENCY_MAX) idem.delete(idem.keys().next().value)
  }
  const toolStat = (name) => (stats.tools[name] ||= { count: 0, errors: 0, msTotal: 0, msMax: 0 })

  /** 第一步：只看请求行和头。返回 { response } 表示已经有结论；返回 { finish } 表示要读完请求体再说。 */
  function route({ method, url, headers = {} }) {
    const pathname = String(url || '/').split('?')[0]
    // 先挡两类不该来的：Host 不是本机（DNS 重绑定）、带 Origin（浏览器）
    if (!LOOPBACK_HOSTS.has(hostnameOf(headers.host))) return { route: '(forbidden)', response: fail(403, 'forbidden_host', 'Host must be a loopback name（Host 必须是本机地址）') }
    if (headers.origin !== undefined) return { route: '(forbidden)', response: fail(403, 'forbidden_origin', 'Browser requests are not accepted（不接受浏览器发来的请求）') }

    const allow = (want, label, respond) => (method === want ? respond() : { route: label, response: fail(405, 'method_not_allowed', 'Use ' + want + '（这个地址只接受 ' + want + '）', { headers: { Allow: want } }) })

    if (pathname === '/healthz') return allow('GET', '/healthz', () => ({ route: '/healthz', response: { status: 200, body: { ok: true } } }))

    if (!authorized(headers)) {
      stats.authFailures += 1
      return { route: '(unauthorized)', response: fail(401, 'unauthorized', 'Missing or invalid bearer token（没带令牌，或令牌不对）', { headers: { 'WWW-Authenticate': 'Bearer' } }) }
    }

    if (pathname === '/' + API_VERSION + '/info') {
      return allow('GET', '/v1/info', () => ({
        route: '/v1/info',
        response: { status: 200, body: {
          ok: true, name: 'whale-memory', version: VERSION, api: API_VERSION, contract: CONTRACT_VERSION,
          readonly: Boolean(cfg.readonly), owner: Boolean(cfg.owner), lang: cfg.lang || 'zh',
          tools: publicTools.map((t) => t.name),
          limits: { bodyBytes: MAX_BODY_BYTES, idempotencyTtlMs: IDEMPOTENCY_TTL_MS, idempotentTools: IDEMPOTENT_TOOLS.filter((n) => byName.has(n)) }
        } }
      }))
    }
    if (pathname === '/' + API_VERSION + '/tools') return allow('GET', '/v1/tools', () => ({ route: '/v1/tools', response: { status: 200, body: { ok: true, tools: publicTools } } }))
    if (pathname === '/' + API_VERSION + '/metrics') return allow('GET', '/v1/metrics', () => ({ route: '/v1/metrics', response: { status: 200, body: { ok: true, http: metrics(), core: coreMetrics() } } }))
    if (pathname === '/' + API_VERSION + '/doctor') {
      return allow('GET', '/v1/doctor', () => {
        if (typeof doctor !== 'function') return { route: '/v1/doctor', response: fail(501, 'not_available', 'doctor is not wired in this process（这个进程没有接体检）') }
        try {
          const report = doctor(cfg.mem)
          return { route: '/v1/doctor', response: { status: 200, body: { ok: Boolean(report && report.ok), report } } }
        } catch (e) {
          const c = classify(e)
          return { route: '/v1/doctor', response: fail(500, 'doctor_failed', c.message, { detail: c.detail }) }
        }
      })
    }

    const prefix = '/' + API_VERSION + '/tools/'
    if (pathname.startsWith(prefix)) {
      const tool = byName.get(pathname.slice(prefix.length))
      // 没有这个工具时路由名不带原始路径：别人拼在 URL 里的东西不进日志
      if (!tool) return { route: '/v1/tools/(unknown)', response: fail(404, 'unknown_tool', 'No such tool (or it is switched off by --readonly / --owner)（没有这个工具，或者它被 --readonly / --owner 关着）') }
      const label = prefix + tool.name
      if (method !== 'POST') return { route: label, response: fail(405, 'method_not_allowed', 'Use POST（这个地址只接受 POST）', { headers: { Allow: 'POST' } }) }
      const contentType = String(headers['content-type'] || '').toLowerCase()
      const idemKey = headers['idempotency-key']
      return { route: label, finish: (body) => callTool(tool, body, contentType, idemKey) }
    }
    return { route: '(not found)', response: fail(404, 'not_found', 'No such path（没有这个地址）') }
  }

  function callTool(tool, body, contentType, idemKey) {
    const raw = Buffer.isBuffer(body) ? body.toString('utf8') : String(body || '')
    let args = {}
    if (raw.trim()) {
      if (!contentType.startsWith('application/json')) return fail(415, 'unsupported_media_type', 'Send Content-Type: application/json（请求体要用 application/json）')
      try { args = JSON.parse(raw) } catch { return fail(400, 'invalid_json', 'The request body is not valid JSON（请求体不是合法的 JSON）') }
    }
    const problem = validateArgs(tool.inputSchema, args)
    if (problem) return fail(400, 'invalid_arguments', problem)

    let cacheKey = ''
    let hash = ''
    if (idemKey !== undefined && idempotentCall(tool, args)) {
      if (typeof idemKey !== 'string' || !IDEMPOTENCY_KEY.test(idemKey)) return fail(400, 'invalid_idempotency_key', 'Idempotency-Key must be 1–128 characters of A-Z a-z 0-9 _ . : -（Idempotency-Key 只能是 1–128 个字母、数字或 _ . : -）')
      cacheKey = tool.name + '\n' + idemKey
      hash = digest(stableStringify(args)).toString('hex')
      const t = now()
      pruneIdem(t)
      const seen = idem.get(cacheKey)
      if (seen) {
        if (seen.hash !== hash) return fail(409, 'idempotency_conflict', 'This Idempotency-Key was already used with different arguments（这个 Idempotency-Key 已经配过另一组参数）')
        stats.idempotentReplays += 1
        return { status: 200, headers: { 'Idempotent-Replay': 'true' }, body: seen.body }
      }
    }

    const stat = toolStat(tool.name)
    const started = now()
    let out
    try {
      const result = tool.run(args)
      // 「跑了，但库说不行」（目标不存在等，契约 §4-2）：仍是 200，ok 为 false——调用方一律先看 ok
      out = { status: 200, body: { ok: !(result && result.ok === false), result } }
      if (cacheKey) idem.set(cacheKey, { hash, at: now(), body: out.body })
    } catch (e) {
      const c = classify(e)
      stat.errors += 1
      out = fail(c.status, c.code, c.message, { detail: c.detail, headers: c.retryAfter ? { 'Retry-After': String(c.retryAfter) } : undefined })
    }
    const ms = Math.max(0, now() - started)
    stat.count += 1
    stat.msTotal += ms
    if (ms > stat.msMax) stat.msMax = ms
    return out
  }

  /** 给日志和 /v1/metrics 记一笔。只有数字和固定的工具名，没有正文、查询、id。 */
  function record(status) {
    stats.requests += 1
    const bucket = status >= 500 ? '5xx' : status >= 400 ? '4xx' : '2xx'
    stats.status[bucket] += 1
  }

  function metrics() {
    return {
      since: new Date(stats.since).toISOString(), at: new Date(now()).toISOString(),
      requests: stats.requests, status: { ...stats.status }, authFailures: stats.authFailures,
      idempotentReplays: stats.idempotentReplays, idempotencyKeys: idem.size,
      tools: Object.fromEntries(Object.entries(stats.tools).map(([k, v]) => [k, { ...v }]))
    }
  }

  /** 一步到位版本（测试、嵌入用）：头和体一起给。 */
  function handle(req) {
    const step = route(req)
    const response = step.response || step.finish(req.body)
    record(response.status)
    return { ...response, route: step.route }
  }

  return { handle, route, record, metrics, tools: publicTools }
}

// ── HTTP ────────────────────────────────────────────────────────────────
const BASE_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

/**
 * listen(cfg, deps) → Promise<{ server, app, url, port, close }>
 * deps.log(line)：每个请求一行（时间 方法 路由 状态 耗时）；不给就不记。
 */
export function listen(cfg, deps = {}) {
  const app = createApp(cfg, deps)
  const log = typeof deps.log === 'function' ? deps.log : null
  const server = http.createServer((req, res) => {
    const started = Date.now()
    let done = false
    const send = (out, label, { close = false } = {}) => {
      if (done) return
      done = true
      app.record(out.status)
      const text = JSON.stringify(out.body)
      res.writeHead(out.status, { ...BASE_HEADERS, ...(out.headers || {}), 'Content-Length': Buffer.byteLength(text), ...(close ? { Connection: 'close' } : {}) })
      res.end(text)
      if (log) log(new Date().toISOString() + ' ' + String(req.method || '').slice(0, 8) + ' ' + label + ' ' + out.status + ' ' + (Date.now() - started) + 'ms')
    }
    let step
    try { step = app.route({ method: req.method, url: req.url, headers: req.headers }) } catch (e) { return send(fail(500, 'internal_error', String(e && e.message ? e.message : e)), '(error)') }
    // 鉴权、路由不过的，不读请求体就回：没带令牌的人不能让我们白收 256 KiB
    if (step.response) { req.resume(); return send(step.response, step.route) }
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      // 超限：马上回 413 并让这条连接用完就关；剩下的字节读掉不留（直接掐断，对方多半收不到这句 413）。
      // 但也不无限奉陪：超出 8 倍还在发，就断。
      if (done) { if (size > MAX_BODY_BYTES * 8) req.destroy(); return }
      if (size > MAX_BODY_BYTES) { chunks.length = 0; return send(fail(413, 'too_large', 'The request body is over ' + MAX_BODY_BYTES + ' bytes（请求体超过 ' + MAX_BODY_BYTES + ' 字节）'), step.route, { close: true }) }
      chunks.push(chunk)
    })
    req.on('end', () => {
      if (done) return
      let out
      try { out = step.finish(Buffer.concat(chunks)) } catch (e) { out = fail(500, 'internal_error', String(e && e.message ? e.message : e)) }
      send(out, step.route)
    })
    req.on('error', () => { if (!done) { done = true; res.destroy() } })
  })
  server.headersTimeout = 10_000
  server.requestTimeout = 30_000
  server.keepAliveTimeout = 5_000
  server.maxHeadersCount = 64

  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(cfg.port ?? DEFAULT_PORT, cfg.host || DEFAULT_HOST, () => {
      server.off('error', reject)
      const address = server.address()
      const host = address.family === 'IPv6' ? '[' + address.address + ']' : address.address
      const close = () => new Promise((done) => { server.close(() => done()); server.closeIdleConnections?.() })
      resolve({ server, app, port: address.port, url: 'http://' + host + ':' + address.port, close })
    })
  })
}

export const USAGE = [
  'whale-memory-serve ' + VERSION + ' —— 本机服务（HTTP/JSON，只听回环地址，必须带令牌）',
  '',
  '  whale-memory-serve --data <数据根目录> --token-file <文件> [--port ' + DEFAULT_PORT + '] [--host 127.0.0.1]',
  '                     [--owner true] [--readonly true] [--quiet true]',
  '',
  '  --data        数据根目录（下面有 plugin-data/）；不给用 WHALE_DATA_DIR，再不给用 ./data',
  '  --token-file  令牌文件；不存在就生成一个。也可以改用环境变量 WHALE_SERVE_TOKEN。两个都没有不启动',
  '  --port        端口，默认 ' + DEFAULT_PORT + '；0 = 让系统挑（启动后 stdout 第一行 JSON 里有实际地址）',
  '  --host        只接受 127.0.0.1 / ::1 / localhost',
  '  --readonly    true = 只给读的工具',
  '  --owner       true = 打开「没说出口的抽屉」（只有她自己在本机用时才开）',
  '  --quiet       true = 不打请求日志（日志本来也只有方法、路由、状态、耗时）',
  '',
  '  GET  /healthz              探活，不要令牌，只回 {"ok":true}',
  '  GET  /v1/info              版本、契约版本、开着哪些工具',
  '  GET  /v1/tools             工具表（名字、说明、参数 schema）',
  '  POST /v1/tools/<工具名>    调一个工具；请求体是参数的 JSON',
  '  GET  /v1/doctor            对记忆目录做一次体检（只读）',
  '  GET  /v1/metrics           计数与耗时（不含正文）'
].join('\n')

/** 命令行入口：whale-memory-serve ... / whale-memory serve ...。返回 listen() 的结果。 */
export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) { process.stdout.write(USAGE + '\n'); return null }
  let cfg
  let token
  try {
    cfg = parseServeArgs(argv)
    token = loadToken({ tokenFile: cfg.tokenFile })
  } catch (e) {
    // 参数或令牌不对就别启动：宁可什么都不给，也不能拿错档位悄悄跑起来
    process.stderr.write('whale-memory-serve: ' + String(e && e.message ? e.message : e) + '\n')
    process.exitCode = 2
    return null
  }
  // 体检在包里（lib/ops）；万一被裁掉了，服务照常起，只是 /v1/doctor 回 501
  let doctor = null
  try { doctor = (await import('../lib/ops/doctor.js')).runDoctor } catch { doctor = null }
  const log = cfg.quiet ? null : (line) => process.stderr.write(line + '\n')
  let running
  try {
    running = await listen({ ...cfg, token: token.token }, { doctor, log })
  } catch (e) {
    process.stderr.write('whale-memory-serve: cannot listen on ' + cfg.host + ':' + cfg.port + ' — ' + String(e && e.message ? e.message : e) + '（端口起不来）\n')
    process.exitCode = 1
    return null
  }
  if (token.created) process.stderr.write('whale-memory-serve: 已生成令牌文件 ' + cfg.tokenFile + '（能读到这个文件的进程才调得动服务；别把它提交进仓库）\n')
  process.stderr.write('whale-memory-serve ' + VERSION + '：数据 ' + cfg.data + (cfg.owner ? '，抽屉已打开' : '') + (cfg.readonly ? '，只读' : '') + '，' + running.url + '\n')
  // stdout 第一行是给上级进程解析的：实际地址与 pid。令牌永远不打印。
  process.stdout.write(JSON.stringify({ ready: true, url: running.url, port: running.port, pid: process.pid, version: VERSION, api: API_VERSION, readonly: Boolean(cfg.readonly), owner: Boolean(cfg.owner) }) + '\n')
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    const force = setTimeout(() => process.exit(0), 5000)
    force.unref()
    running.close().then(() => { clearTimeout(force) })
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  return running
}

const isMain = process.argv[1] && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url))
if (isMain) await main()
