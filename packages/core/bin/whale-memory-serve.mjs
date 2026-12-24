#!/usr/bin/env node
// whale-memory 的本机服务：HTTP/JSON，只听回环地址，必须带令牌。不启动它，就一个端口都不开。
//
//   whale-memory-serve --data <数据根目录> --token-file <文件> [--port 7411] [--host 127.0.0.1]
//                      [--owner true] [--readonly true] [--quiet true] [--exit-on-stdin-close true] [--similar-check true]
//
// 数据根目录下面有 plugin-data/（和 CLI、MCP 的 --data 一样）；不给就用 WHALE_DATA_DIR，再不给用 ./data。
// 令牌：--token-file 指到一个文件（不存在就生成一个随机的写进去；不能放在数据根里面），或者环境变量
// WHALE_SERVE_TOKEN。两个都没有就不启动。
//
// 为什么有它：CLI 每个动作起一次进程，MCP 只走 stdio。常驻的宿主（尤其不是 Node 写的）需要一个
// 不用反复冷启动、能探活、超时了敢重试的入口。它**不是新的一套接口**——工具表就是 MCP 那一张
// （buildTools），守的边界一条不少：
//   - then 不可改：写下的只能追加后记（memory_revise），不能改原文
//   - 没有记录就说没有：召回不到就返回空，不编
//   - 封存不外露；没说出口的抽屉默认不开（--owner true 才有）
//   - memory_write 写前比相近（0.42）在这里默认关：HTTP 的调用方常是程序，只看 ok 的程序会把
//     「ok: true, written: false」当成写进去了。模型直接调本服务时加 --similar-check true 打开
//   - 不提供导入、导出、删除、改提示词、改设置：这些高风险操作仍然只在 CLI 里由人来做
//
// 多出来的只有传输层该管的事：
//   - 除 GET /healthz 外一律要 `Authorization: Bearer <令牌>`
//   - 只绑回环地址；带 Origin 的请求（浏览器发的）和 Host 不是本机的请求（DNS 重绑定）一律拒绝
//   - 参数先按工具的 inputSchema 验一遍：多出来的字段直接 400——asOf 拼错不会被悄悄当成「现在」；
//     asOf 只认 YYYY-MM-DD 或带时区的完整 ISO 时间；字符串有长度上限（默认 2000 字，query 500 字）
//   - 写工具可带 Idempotency-Key：超时重试不会多写一条（只在进程内记 10 分钟，重启就忘；
//     ok:false 的回执不占键）
//   - 等目录写锁最多 3 秒（命令行启动时），等不到回 503 + Retry-After
//   - 日志只写方法、路由、状态、耗时；不写请求体、不写返回体、不写原始 URL。
//     500 类错误的原始消息只写 stderr，不回给调用方（可能带本机路径）
//
// 它仍然不是「有 SLA 的服务」（契约 §6-4 没变）：单进程、同步执行、一次一个请求；
// 库有多大、一次召回要多久，见 docs/reports/scale-zh.md。
import fs from 'node:fs'
import net from 'node:net'
import path from 'node:path'
import http from 'node:http'
import crypto from 'node:crypto'
import { generateTokenFile } from './private-token.mjs'
import { performance } from 'node:perf_hooks'
import { fileURLToPath } from 'node:url'
import { parseArgs as parseDataArgs, buildTools, imaginedOffTool } from './whale-memory-mcp.mjs'
import { snapshot as coreMetrics } from '../lib/metrics.js'
import { isLockTimeout, setWriteLockTimeout } from '../lib/file-lock.js'
import { inside } from '../lib/archive.js'
import { assertSealReadable } from '../lib/visibility.js'
import { writeFailure } from '../lib/write-receipt.js'
import { decodeUtf8, NOT_UTF8 } from '../lib/entry-input.js'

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
// 命令行启动时，withWriteLock 的默认等待时长。同步忙等期间整个进程不应答（/healthz 也不回），
// 所以宁可早点回 503 让对方按 Retry-After 重试。嵌进别的宿主（createApp / listen）时不改这个
// 进程级的值，由宿主自己决定（file-lock 的 setWriteLockTimeout）。
export const WRITE_LOCK_WAIT_MS = 3000
export const MAX_CONNECTIONS = 64
// 工具参数里的字符串一律有上限：schema 没写 maxLength 的按 STRING_MAX_CHARS 兜底，下表再收紧几处。
// 只在 HTTP 这一层生效（MCP stdio 的行为不变）；/v1/tools 列出的仍是 MCP 那张原表。
export const STRING_MAX_CHARS = 2000
export const HTTP_LIMITS = Object.freeze({
  memory_recall: Object.freeze({ query: 500 }),   // 召回耗时大致和 query 长度 × 条数成正比
  memory_detail: Object.freeze({ query: 500 })
})
// 认幂等键的工具：返回的都是「回执」（id / ok / noop / at）。读工具与醒来不认——它们的返回里有正文，
// 不值得为了重放在内存里多留一份。抽屉只有写动作认（见 idempotentCall）。
export const IDEMPOTENT_TOOLS = Object.freeze(['memory_write', 'memory_revise', 'memory_unfinished', 'memory_seal', 'memory_link', 'memory_chapter', 'memory_unsaid'])
// 回执里的 id / from / to / refs 是经历键的工具（重放时按当前身份过滤）
const EXPERIENCE_ID_TOOLS = new Set(['memory_write', 'memory_revise', 'memory_unfinished', 'memory_link'])

const LOOPBACK_HOSTS = new Set(['127.0.0.1', '::1', 'localhost'])
// Host 头整串匹配：回环名字，可带 :端口。'127.0.0.1:x@evil.com'、'[::1]evil.com'、'localhost:' 都不算
const LOOPBACK_HOST_HEADER = /^(?:\[::1\]|127\.0\.0\.1|localhost)(?::\d{1,5})?$/i
const KNOWN_FLAGS = new Set(['data', 'owner', 'readonly', 'lang', 'host', 'port', 'token-file', 'quiet', 'exit-on-stdin-close', 'similar-check'])
// 各种横线：半角减号、连字符、长短破折号、减号、全角减号……只有两个半角减号开头才是开关
const DASH_LIKE = /^[-\u2010-\u2015\u2212\u2043\uFE58\uFE63\uFF0D]/
const IDEMPOTENCY_KEY = /^[A-Za-z0-9_.:-]{1,128}$/
// 已经有结论（没令牌、Host 不对……）而对方还在发请求体时：回完这句再等一小会儿就断开，剩下的不收
const EARLY_CLOSE_GRACE_MS = 20
const RETRY_AFTER_SECONDS = 1

// ── 参数与令牌 ──────────────────────────────────────────────────────────
// serve 没有位置参数：每个参数要么是认得的 --开关，要么是紧跟在开关后面的值。
// 拼错（--read-only）、单横线（-readonly）、长破折号（—readonly）、全角（－－readonly）、
// 少了横线（readonly=true）、同一个开关写两次——都直接报错。悄悄忽略任何一个，都可能等于把写工具放开。
function checkArgShape(argv) {
  const dashed = (a) => new Error('Options start with two ASCII hyphens (--), got: ' + a + '（开关要用两个半角减号 -- 开头，这里是「' + a + '」：单横线、长破折号、全角减号都不认）')
  const seen = new Set()
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i])
    if (a.startsWith('--')) {
      const name = a.slice(2).split('=')[0]
      if (!KNOWN_FLAGS.has(name)) throw new Error('Unknown option --' + name + '（不认识的参数 --' + name + '；可用：' + [...KNOWN_FLAGS].map((k) => '--' + k).join(' ') + '）')
      if (seen.has(name)) throw new Error('--' + name + ' is given more than once（--' + name + ' 写了不止一次；只写一次）')
      seen.add(name)
      if (!a.includes('=')) {
        const next = argv[i + 1]
        if (next !== undefined && !String(next).startsWith('--')) {
          if (DASH_LIKE.test(String(next))) throw dashed(String(next))
          i += 1   // 这是 --name 的值
        }
      }
      continue
    }
    if (DASH_LIKE.test(a)) throw dashed(a)
    throw new Error('Unexpected argument: ' + a + ' (whale-memory-serve takes no positional arguments; options look like --name value)（多出来的参数：' + a + '。serve 不收位置参数，开关要写成 --名字 值）')
  }
}

export function parseServeArgs(argv, env = process.env) {
  checkArgShape(argv)
  const get = (k) => { const i = argv.indexOf('--' + k); if (i >= 0 && argv[i + 1] && !argv[i + 1].startsWith('--')) return argv[i + 1]; const eq = argv.find((a) => a.startsWith('--' + k + '=')); return eq ? eq.slice(k.length + 3) : '' }
  const given = (k) => argv.includes('--' + k) || argv.some((a) => a.startsWith('--' + k + '='))
  const flag = (k) => {
    if (!given(k)) return false
    const raw = get(k)
    if (raw !== 'true' && raw !== 'false') throw new Error('--' + k + ' needs an explicit value: --' + k + ' true or --' + k + ' false（--' + k + ' 要写清楚 true 或 false）')
    return raw === 'true'
  }
  const base = parseDataArgs(argv, path.resolve('data'))   // data / mem / owner / readonly / lang，口径与 MCP 相同（布尔开关必须写清 true / false）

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
  const quiet = flag('quiet')
  const exitOnStdinClose = flag('exit-on-stdin-close')
  const tokenFile = get('token-file') ? path.resolve(get('token-file')) : ''
  if (given('token-file') && !tokenFile) throw new Error('--token-file needs a path（--token-file 后面要跟文件路径）')
  // 令牌文件放进数据根，备份 / 导出就会把它一起带走（导入别人的包还会把它换掉）
  if (tokenFile && inside(tokenFile, base.data)) {
    throw new Error('--token-file must be outside the data root ' + base.data + ': backups and exports would carry the token away. Put it somewhere only you can read, e.g. %APPDATA%\\whale-memory\\serve.token or ~/.config/whale-memory/serve.token（令牌文件不能放在数据根 ' + base.data + ' 里面：备份和导出会把令牌一起带走。请放到数据根之外、只有你自己能读的地方）')
  }
  if (!tokenFile && !String(env.WHALE_SERVE_TOKEN || '').trim()) {
    throw new Error('A token is required: pass --token-file <path> (created if missing) or set WHALE_SERVE_TOKEN（必须有令牌：用 --token-file <文件>（不存在会生成），或者设环境变量 WHALE_SERVE_TOKEN。没有令牌就不启动）')
  }
  return { ...base, similarCheck: given('similar-check') ? base.similarCheck : false, host, port, quiet, tokenFile, exitOnStdinClose }
}

function checkToken(token, where) {
  if (typeof token !== 'string' || token.length < MIN_TOKEN_LENGTH || /\s/.test(token)) {
    throw new Error('The token in ' + where + ' is too weak: at least ' + MIN_TOKEN_LENGTH + ' characters, no whitespace（' + where + ' 里的令牌太弱：至少 ' + MIN_TOKEN_LENGTH + ' 个字符、不能有空白）')
  }
  return token
}

/**
 * 取令牌。给了 tokenFile 就以文件为准：文件不存在时生成 32 字节随机数写进去（只建不覆盖）。
 * 新建时：POSIX 上是 0600；Windows 上用 icacls 去掉继承的权限、只给当前账户完全控制（提权运行时 SYSTEM / Administrators 也会留下；失败不阻止启动，
 * 返回 aclRestricted:false 和 warning）。读已有文件时：POSIX 上组或其他人有任何权限就拒绝；
 * Windows 上不检查已有文件的 ACL（做不到可靠判断，见文档）。
 */
export function loadToken({ tokenFile = '', env = process.env, platform = process.platform } = {}) {
  if (tokenFile) {
    if (fs.existsSync(tokenFile)) {
      if (platform !== 'win32') {
        const mode = fs.statSync(tokenFile).mode & 0o777
        if (mode & 0o077) {
          const shown = '0' + mode.toString(8).padStart(3, '0')
          throw new Error('The token file ' + tokenFile + ' is accessible to other users (mode ' + shown + '); run chmod 600 on it first（令牌文件 ' + tokenFile + ' 的权限是 ' + shown + '，别的账户能读或能改；先 chmod 600 再启动）')
        }
      }
      return { token: checkToken(fs.readFileSync(tokenFile, 'utf8').trim(), tokenFile), source: 'file', created: false }
    }
    return generateTokenFile(tokenFile, platform)
  }
  return { token: checkToken(String(env.WHALE_SERVE_TOKEN || '').trim(), 'WHALE_SERVE_TOKEN'), source: 'env', created: false }
}

// ── 小工具 ──────────────────────────────────────────────────────────────
const digest = (s) => crypto.createHash('sha256').update(String(s), 'utf8').digest()
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)
const charCount = (s) => { let n = 0; for (const _ of s) n += 1; return n }   // 按字（码点）数，不按 UTF-16 单元

// 键排序后的 JSON：同一组参数换个键顺序，幂等键仍算同一次请求
function stableStringify(value) {
  if (Array.isArray(value)) return '[' + value.map(stableStringify).join(',') + ']'
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map((k) => JSON.stringify(k) + ':' + stableStringify(value[k])).join(',') + '}'
  return JSON.stringify(value)
}

/**
 * 按工具表里用到的那一小块 JSON Schema 校验：object（properties / required / additionalProperties:false）、
 * string（maxLength，按字数）/ number / boolean / array（items）/ enum。返回第一处不符的说明，全对返回 ''。
 * 只为挡住「字段名拼错被悄悄忽略」「类型给错」「长得离谱」，不是通用校验器。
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
  if (want === 'string') {
    if (typeof value !== 'string') return where + ' must be a string（类型要是 string）'
    const max = schema.maxLength
    // 先比 UTF-16 长度（码点数不会比它多），超了才真去数字
    if (typeof max === 'number' && value.length > max && charCount(value) > max) return where + ' is too long: at most ' + max + ' characters（太长了：最多 ' + max + ' 个字）'
    return ''
  }
  if (want === 'boolean') return typeof value === 'boolean' ? '' : where + ' must be a boolean（类型要是 boolean）'
  return ''
}

// HTTP 这一层用的 schema：在 MCP 原表上给每个字符串补上长度上限（schema 自己写了就用它的，
// HTTP_LIMITS 里点名的顶层字段再收紧）。原表不动，/v1/tools 照旧列原表。
function httpSchema(toolName, schema) {
  const overrides = HTTP_LIMITS[toolName] || {}
  const walk = (s, cap) => {
    if (!s || typeof s !== 'object') return s
    if (s.type === 'string') return { ...s, maxLength: Math.min(typeof s.maxLength === 'number' ? s.maxLength : STRING_MAX_CHARS, cap ?? Infinity) }
    if (s.type === 'array') return { ...s, items: walk(s.items) }
    if (s.type === 'object' && s.properties) return { ...s, properties: Object.fromEntries(Object.entries(s.properties).map(([k, v]) => [k, walk(v)])) }
    return s
  }
  if (!schema || schema.type !== 'object' || !schema.properties) return walk(schema)
  return { ...schema, properties: Object.fromEntries(Object.entries(schema.properties).map(([k, v]) => [k, walk(v, overrides[k])])) }
}

// asOf 在 HTTP 这一层只认两种写法。库里的 parseAsOf 更宽松（'1' 会变成 2001 年、'2026/11/27' 会变成
// 当天零点、'2026-02-30T…' 会滚到三月），结果是悄悄返回「没有找到」——模型会以为她没有这段记忆。
const AS_OF_DAY = /^(\d{4})-(\d{2})-(\d{2})$/
const AS_OF_TIME = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})(?::(\d{2})(?:\.\d{1,9})?)?(?:Z|[+-](\d{2}):(\d{2}))$/
/** asOf 合不合 HTTP 的口径：YYYY-MM-DD，或带时区（Z / ±hh:mm）的完整 ISO 8601。合格返回 ''，否则返回说明。 */
export function asOfProblem(value) {
  const bad = 'arguments.asOf must be a date like 2026-11-15, or a full ISO 8601 time with a timezone, like 2026-11-15T21:30:00+08:00 or 2026-11-15T13:30:00Z（asOf 要写成 2026-11-15 这样的日期，或带时区的完整 ISO 时间，比如 2026-11-15T21:30:00+08:00；别的写法会被解析成别的日子，所以直接拒绝）'
  if (typeof value !== 'string') return bad
  const m = AS_OF_DAY.exec(value) || AS_OF_TIME.exec(value)
  if (!m) return bad
  const [y, mo, d] = [Number(m[1]), Number(m[2]), Number(m[3])]
  const leap = (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0
  const days = [31, leap ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][mo - 1]
  if (!days || d < 1 || d > days) return 'arguments.asOf: no such date: ' + value + '（没有这一天：' + value + '）'
  if (m[4] !== undefined) {
    const [h, mi, s, oh, om] = [m[4], m[5], m[6], m[7], m[8]].map((x) => Number(x || 0))
    if (h > 23 || mi > 59 || s > 59 || oh > 23 || om > 59 || !Number.isFinite(Date.parse(value))) return bad
  }
  return ''
}

/** 监听到的地址是不是回环：127.0.0.0/8、::1、IPv4 映射的 127.x。 */
export function isLoopbackAddress(address) {
  const a = String(address || '').toLowerCase()
  return a === '::1' || /^(?:::ffff:)?127\.\d{1,3}\.\d{1,3}\.\d{1,3}$/.test(a)
}

const BUSY_MESSAGE = 'The memory directory is busy (another writer holds the lock); retry after Retry-After seconds（记忆目录正被别的写者占着，按 Retry-After 等一下再试）'
const STORAGE_MESSAGE = 'The storage layer failed; details are only in the service log (stderr)（存储层出错了；详情只写在服务日志（stderr）里）'
const INTERNAL_MESSAGE = 'Internal error in the service; details are only in the service log (stderr)（服务内部出错；详情只写在服务日志（stderr）里）'
const DOCTOR_MESSAGE = 'The check itself failed; details are only in the service log (stderr)（体检本身出错了；详情只写在服务日志（stderr）里）'

// 库抛出来的错分三种：带 code 的是存储层的事（坏行、读不了、被占着）；不带 code 的普通 Error 是
// 库拒绝了这组参数（空正文、超长、找不到引用）；TypeError 之类是我们自己的 bug。
// 只有 400 rejected 把库的原话回给调用方（那是给调用方看的校验信息）；500 类只回固定说明 + 错误码，
// 原始消息（可能带本机绝对路径）交给 logError 写到 stderr。
function classify(error) {
  const code = typeof error?.code === 'string' ? error.code : ''
  const message = String(error && error.message ? error.message : error)
  // 主动查询档（memory_search）：参数错是调用方的事，按 400 回；读的过程中库变了按「稍后重试」回。其它 SEARCH_* 照下面的规则落 500
  if (code === 'SEARCH_ARG_INVALID') return { status: 400, code: 'rejected', message }
  if (code === 'SEARCH_STORE_BUSY') return { status: 503, code: 'busy', message: BUSY_MESSAGE, detail: code, retryAfter: RETRY_AFTER_SECONDS }
  if (code.startsWith('SEARCH_')) return { status: 500, code: 'storage_error', message: STORAGE_MESSAGE, detail: code, raw: message }
  if (code === 'LOCK_TIMEOUT' || code === 'STORE_BUSY') return { status: 503, code: 'busy', message: BUSY_MESSAGE, detail: code, retryAfter: RETRY_AFTER_SECONDS }
  // 审23-应改2：库层标明可以原样给调用方看的输入错误（只含调用方给的值），外壳只做协议转换：400 rejected，带上 code
  if (error?.publicMessage === true) return { status: 400, code: 'rejected', message, detail: code || undefined }
  if (code) return { status: 500, code: 'storage_error', message: STORAGE_MESSAGE, detail: code, raw: message }
  if (error instanceof TypeError || error instanceof RangeError || error instanceof ReferenceError || error instanceof SyntaxError) return { status: 500, code: 'internal_error', message: INTERNAL_MESSAGE, detail: error.name, raw: error.stack || message }
  return { status: 400, code: 'rejected', message }
}

const oneLine = (s) => String(s).replace(/\s*[\r\n]+\s*/g, ' | ')
const defaultLogError = (line) => { try { process.stderr.write(line + '\n') } catch { } }

const fail = (status, code, message, extra = {}) => ({ status, body: { ok: false, error: { code, message, ...(extra.detail ? { detail: extra.detail } : {}) } }, ...(extra.headers ? { headers: extra.headers } : {}) })
const busy = (detail) => fail(503, 'busy', BUSY_MESSAGE, { detail, headers: { 'Retry-After': String(RETRY_AFTER_SECONDS) } })
const tooLarge = () => fail(413, 'too_large', 'The request body is over ' + MAX_BODY_BYTES + ' bytes（请求体超过 ' + MAX_BODY_BYTES + ' 字节）')

// 坏行计数只认「小写文件名.jsonl → 非负整数」，别的键（路径、id、自由文本）一律丢掉
function badLineCounts(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const out = {}
  for (const [name, count] of Object.entries(value)) {
    if (/^[a-z][a-z-]*\.jsonl$/.test(name) && Number.isSafeInteger(count) && count >= 0) out[name] = count
  }
  return Object.keys(out).length ? out : null
}

// HTTP doctor 只给固定检查名、布尔状态和条数。路径、经历 id、正文、自由文本 detail 一律不出门。
function scrubReport(report) {
  const checks = Array.isArray(report?.checks) ? report.checks : []
  return {
    ok: Boolean(report?.ok),
    // 审23-建议：只放行结构化坏行计数（固定文件名 → 非负整数），自由文本 detail 照旧一律不出门
    checks: checks.map((c) => {
      const out = { name: String(c?.name || ''), ok: Boolean(c?.ok) }
      const counts = badLineCounts(c?.badLines)
      return counts ? { ...out, badLines: counts } : out
    }),
    counts: {
      checks: checks.length,
      passed: checks.filter((c) => c?.ok).length,
      failed: checks.filter((c) => !c?.ok).length
    }
  }
}

// ── 应用（纯函数：不碰 socket，方便测试，也方便嵌进别的 Node 宿主）──────────
/**
 * createApp(cfg, deps) → { handle, route, record, metrics, tools }
 *   cfg：{ data, mem, owner, readonly, lang, token }
 *   deps.doctor(dir) → 体检报告（不给就没有 /v1/doctor）；deps.tools 只给测试换工具表用；
 *   deps.now() → 单调时钟（毫秒，默认 performance.now()），幂等键有效期与耗时用它，测试可注入；
 *   deps.logError(line) → 500 类错误的原始消息写到哪（默认 stderr）。
 * handle({ method, url, headers, body }) → { status, headers?, body, route }，同步返回；
 * 只有要等本机模型的几个工具（memory_recall_local / memory_recall_dual / memory_attention）返回 Promise，等到的是同样的东西。
 */
export function createApp(cfg, { doctor = null, tools: toolsOverride = null, now = () => performance.now(), logError = defaultLogError } = {}) {
  if (!cfg || typeof cfg.token !== 'string' || cfg.token.length < MIN_TOKEN_LENGTH) throw new Error('createApp needs cfg.token (at least ' + MIN_TOKEN_LENGTH + ' characters)（createApp 需要 cfg.token）')
  // 嵌入时常常只给数据根：记忆目录照 CLI / MCP 的口径补上。两个都没给，早点说清楚，别等工具跑到一半才报一个看不懂的错。
  if (typeof cfg.mem !== 'string' || !cfg.mem) {
    if (typeof cfg.data !== 'string' || !cfg.data) throw new Error('createApp needs cfg.data (the data root) or cfg.mem (the memory directory)（createApp 需要 cfg.data（数据根）或 cfg.mem（记忆目录））')
    cfg = { ...cfg, mem: path.join(cfg.data, 'plugin-data', 'biomimetic-memory') }
  }
  // 想象抽屉（0.40）第一版不走本机 HTTP：这里按工具名统计调用、记请求日志，等于在数用量；
  // 远程入口也把「谁的一对一」推得更远。不管 cfg 和 toolsOverride 怎么给，都滤掉
  // 第一版不经 HTTP 提供想象抽屉：真抽屉（带参数的那一版）换成关着的那一版（0.40.2：测试提示、不收参数、只回打开方法），工具表里照常有它
  // 写前比相近：HTTP 这边要明确给 true 才开（见文件头）
  const tools = (toolsOverride || buildTools({ ...cfg, similarCheck: cfg.similarCheck === true })).map((t) => t.name === 'memory_imagined' && Object.keys(t.inputSchema?.properties || {}).length > 0 ? imaginedOffTool() : t)
  const byName = new Map(tools.map((t) => [t.name, t]))
  const schemas = new Map(tools.map((t) => [t.name, httpSchema(t.name, t.inputSchema)]))
  const publicTools = tools.map(({ run, ...t }) => t)
  const expected = digest(cfg.token)
  const idem = new Map()   // tool + '\n' + key → { hash, at, body }，按插入顺序 = 按时间顺序（单调时钟）
  const stats = { since: Date.now(), requests: 0, status: { '2xx': 0, '4xx': 0, '5xx': 0 }, authFailures: 0, idempotentReplays: 0, lastMemoryWriteAt: null, tools: {} }
  const logFailure = (route, c) => logError(new Date().toISOString() + ' error ' + route + ' ' + c.code + (c.detail ? ' ' + c.detail : '') + ': ' + oneLine(c.raw ?? c.message))

  const authorized = (headers) => {
    const m = /^Bearer[ ]+(.+)$/i.exec(String(headers.authorization || '').trim())
    return Boolean(m) && crypto.timingSafeEqual(digest(m[1]), expected)
  }
  const idempotentCall = (tool, args) => IDEMPOTENT_TOOLS.includes(tool.name) && !(tool.name === 'memory_unsaid' && args.action === 'list')
  // 过期的从最老的一头清掉（查询前做）；容量淘汰只在插入前做——查询前淘汰会把正要重试的键挤掉
  const expireIdem = (t) => { for (const [k, v] of idem) { if (t - v.at > IDEMPOTENCY_TTL_MS) idem.delete(k); else break } }
  const rememberIdem = (key, entry) => {
    while (idem.size >= IDEMPOTENCY_MAX) idem.delete(idem.keys().next().value)
    idem.set(key, entry)
  }
  const toolStat = (name) => (stats.tools[name] ||= { count: 0, errors: 0, msTotal: 0, msMax: 0 })

  function replayResult(tool, result, args, state) {
    // 管理操作是明确例外；当前 id、墓碑字段等仍按历史回执保留。
    if (tool.name === 'memory_seal') return { ...result, replayed: true }
    const supplied = new Set()
    for (const key of ['id', 'from', 'to', 'expId']) if (typeof args[key] === 'string') supplied.add(args[key])
    for (const id of Array.isArray(args.refs) ? args.refs : []) if (typeof id === 'string') supplied.add(id)
    const base = { ok: true }
    for (const key of ['code', 'noop', 'id', 'at', 'from', 'to', 'choice', 'state', 'status', 'action', 'name', 'note', 'feeling', 'refs']) {
      if (result?.[key] !== undefined) base[key] = result[key]
    }
    // 审23-应改1：按统一身份集合判断，「现在看得见的身份」才留。以前只删「找得到且隐藏」的，
    // 撤回以后已经没有实体、只剩墓碑的键（resolve 是 notfound），还有歧义的弱旧 id，都会原样重放出去。
    // 只有经历类工具的这几个字段是经历键；章节、抽屉回执里的 id 是它们自己的键，不按经历解析。
    const experienceIds = EXPERIENCE_ID_TOOLS.has(tool.name)
    const hidden = (id) => {
      if (typeof id !== 'string' || supplied.has(id) || !experienceIds) return false
      const hit = state?.resolve(id)
      if (hit?.kind !== 'found') return true
      return Boolean(state.byCur.get(hit.cur)?.isHidden)
    }
    for (const key of ['id', 'from', 'to']) if (hidden(base[key])) delete base[key]
    if (Array.isArray(base.refs)) {
      const kept = base.refs.filter((id) => !hidden(id))
      if (kept.length) base.refs = kept
      else delete base.refs
    }
    return { ...base, replayed: true }
  }

  /** 第一步：只看请求行和头。返回 { response } 表示已经有结论；返回 { finish } 表示要读完请求体再说。 */
  function route({ method, url, headers = {} }) {
    const pathname = String(url || '/').split('?')[0]
    // 先挡两类不该来的：Host 不是本机（DNS 重绑定）、带 Origin（浏览器）
    if (typeof headers.host !== 'string' || !LOOPBACK_HOST_HEADER.test(headers.host)) return { route: '(forbidden)', response: fail(403, 'forbidden_host', 'Host must be a loopback name（Host 必须是本机地址）') }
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
          limits: {
            bodyBytes: MAX_BODY_BYTES, stringChars: STRING_MAX_CHARS, fieldChars: HTTP_LIMITS,
            idempotencyTtlMs: IDEMPOTENCY_TTL_MS, idempotentTools: IDEMPOTENT_TOOLS.filter((n) => byName.has(n))
          }
        } }
      }))
    }
    if (pathname === '/' + API_VERSION + '/tools') return allow('GET', '/v1/tools', () => ({ route: '/v1/tools', response: { status: 200, body: { ok: true, tools: publicTools } } }))
    if (pathname === '/' + API_VERSION + '/metrics') return allow('GET', '/v1/metrics', () => ({ route: '/v1/metrics', response: { status: 200, body: { ok: true, http: metrics(), core: coreMetrics() } } }))
    if (pathname === '/' + API_VERSION + '/doctor') {
      return allow('GET', '/v1/doctor', () => {
        if (typeof doctor !== 'function') return { route: '/v1/doctor', response: fail(501, 'not_available', 'doctor is not wired in this process（这个进程没有接体检）') }
        try {
          const result = doctor(cfg.mem)
          return { route: '/v1/doctor', response: { status: 200, body: { ok: Boolean(result && result.ok), report: scrubReport(result, cfg) } } }
        } catch (e) {
          const c = classify(e)
          logFailure('/v1/doctor', { ...c, code: 'doctor_failed', raw: c.raw ?? c.message })
          return { route: '/v1/doctor', response: fail(500, 'doctor_failed', DOCTOR_MESSAGE, { detail: c.detail || (e && e.name) || 'Error' }) }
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
      return { route: label, finish: (body) => callTool(tool, label, body, contentType, idemKey) }
    }
    return { route: '(not found)', response: fail(404, 'not_found', 'No such path（没有这个地址）') }
  }

  function callTool(tool, label, body, contentType, idemKey) {
    let raw = Buffer.isBuffer(body) ? decodeUtf8(body) : String(body || '')
    if (raw?.charCodeAt(0) === 0xFEFF) raw = raw.slice(1)   // 有的客户端（PowerShell、记事本）会在前面带 BOM
    let args = {}
    if (raw === null || raw.trim()) {
      if (!contentType.startsWith('application/json')) return fail(415, 'unsupported_media_type', 'Send Content-Type: application/json（请求体要用 application/json）')
      if (raw === null) return fail(400, 'invalid_json', NOT_UTF8)
      try { args = JSON.parse(raw) } catch { return fail(400, 'invalid_json', 'The request body is not valid JSON（请求体不是合法的 JSON）') }
    }
    const problem = validateArgs(schemas.get(tool.name), args)
    if (problem) return fail(400, 'invalid_arguments', problem)
    if (Object.prototype.hasOwnProperty.call(args, 'asOf')) {
      const bad = asOfProblem(args.asOf)
      if (bad) return fail(400, 'invalid_arguments', bad)
    }

    let cacheKey = ''
    let hash = ''
    if (idemKey !== undefined && idempotentCall(tool, args)) {
      if (typeof idemKey !== 'string' || !IDEMPOTENCY_KEY.test(idemKey)) return fail(400, 'invalid_idempotency_key', 'Idempotency-Key must be 1–128 characters of A-Z a-z 0-9 _ . : -（Idempotency-Key 只能是 1–128 个字母、数字或 _ . : -）')
      cacheKey = tool.name + '\n' + idemKey
      hash = digest(stableStringify(args)).toString('hex')
      const t = now()
      expireIdem(t)
      let seen = idem.get(cacheKey)
      if (seen && t - seen.at > IDEMPOTENCY_TTL_MS) { idem.delete(cacheKey); seen = undefined }   // 命中了也再核对一次有效期
      if (seen) {
        if (seen.hash !== hash) return fail(409, 'idempotency_conflict', 'This Idempotency-Key was already used with different arguments（这个 Idempotency-Key 已经配过另一组参数）')
        try {
          // ② 2.4：先开当前读取门。读不出来就报错，既不交旧成功，也绝不重新执行写操作。
          const view = assertSealReadable(cfg.mem)
          const result = replayResult(tool, seen.body.result, args, view.identityState)
          stats.idempotentReplays += 1
          return { status: 200, headers: { 'Idempotent-Replay': 'true' }, body: { ...seen.body, result } }
        } catch (e) {
          const c = classify(e)
          if (c.status >= 500 && c.status !== 503) logFailure(label, c)
          return fail(c.status, c.code, c.message, { detail: c.detail, headers: c.retryAfter ? { 'Retry-After': String(c.retryAfter) } : undefined })
        }
      }
    }

    const stat = toolStat(tool.name)
    const started = now()
    const success = (result) => {
      const ok = !(result && result.ok === false)
      if (!ok && (isLockTimeout(result) || isLockTimeout(result.error))) {
        // 有几个库函数把等锁超时吞成了 { ok:false, error }（契约如此，不改库）：在这里认出来，按「稍后重试」回
        stat.errors += 1
        return busy('LOCK_TIMEOUT')
      }
      if (!ok && result && typeof result === 'object') result = writeFailure({ code: result.code, message: result.error })
      // 「跑了，但库说不行」（目标不存在等，契约 §4-2）：仍是 200，ok 为 false——调用方一律先看 ok。
      // 只有 ok 不为 false 的回执才占幂等键：失败的那次不该在之后的重试里被重放
      const out = { status: 200, body: { ok, result } }
      if (tool.name === 'memory_write' && result?.ok === true && result?.written !== false) stats.lastMemoryWriteAt = new Date().toISOString()
      // 「相近、这次没写」不占键：宿主按轮次给键时，同一轮里带 confirm 的那次不能撞 409
      if (cacheKey && ok && result?.written !== false) rememberIdem(cacheKey, { hash, at: now(), body: out.body })
      return out
    }
    const failure = (e) => {
      const c = classify(e)
      stat.errors += 1
      if (c.status >= 500 && c.status !== 503) logFailure(label, c)
      return fail(c.status, c.code, c.message, { detail: c.detail, headers: c.retryAfter ? { 'Retry-After': String(c.retryAfter) } : undefined })
    }
    const settle = (out) => {
      const ms = Math.max(0, now() - started)
      stat.count += 1
      stat.msTotal += ms
      if (ms > stat.msMax) stat.msMax = ms
      return out
    }
    // 要等本机模型的工具返回 Promise：必须在这里等到、也在这里接住错，否则对方先收到成功的空结果，
    // 没人接的错误还会让整个进程退出。写工具都是同步的，一次写和它的幂等键之间不会插进别的请求。
    try {
      const result = tool.run(args)
      if (result instanceof Promise) return result.then(success).catch(failure).then(settle)
      return settle(success(result))
    } catch (e) { return settle(failure(e)) }
  }

  /** 给日志和 /v1/metrics 记一笔。只有数字和固定的工具名，没有正文、查询、id。 */
  function record(status) {
    stats.requests += 1
    const bucket = status >= 500 ? '5xx' : status >= 400 ? '4xx' : '2xx'
    stats.status[bucket] += 1
  }

  function metrics() {
    return {
      since: new Date(stats.since).toISOString(), at: new Date().toISOString(),
      requests: stats.requests, status: { ...stats.status }, authFailures: stats.authFailures,
      lastMemoryWriteAt: stats.lastMemoryWriteAt,
      idempotentReplays: stats.idempotentReplays, idempotencyKeys: idem.size,
      tools: Object.fromEntries(Object.entries(stats.tools).map(([k, v]) => [k, { ...v }]))
    }
  }

  /** 一步到位版本（测试、嵌入用）：头和体一起给。请求体同样受 MAX_BODY_BYTES 限制。 */
  function handle(req) {
    const step = route(req)
    const done = (response) => { record(response.status); return { ...response, route: step.route } }
    if (step.response) return done(step.response)
    const body = req.body
    const size = Buffer.isBuffer(body) ? body.length : Buffer.byteLength(String(body || ''), 'utf8')
    const response = size > MAX_BODY_BYTES ? tooLarge() : step.finish(body)
    return response instanceof Promise ? response.then(done) : done(response)
  }

  return { handle, route, record, metrics, tools: publicTools }
}

// ── HTTP ────────────────────────────────────────────────────────────────
const BASE_HEADERS = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' }

// 有结论了、对方还在发请求体：回完就关，但先半关（发 FIN）、等一小会儿才真断开。
// 直接断开时对方多半还在发，内核会回 RST，Windows 上对方连这句 401 都读不到。等的这一小会儿里收到的字节丢掉。
// （Node 在回了 Connection: close 之后会调 socket.destroySoon()；这里只换掉这一条连接上的它。
//  万一 Node 以后不再调它，下面 'finish' 上的计时器照样会断开。）
function closeAfterReply(req, res) {
  const sock = req.socket
  if (sock && typeof sock.destroySoon === 'function') {
    sock.destroySoon = function lingerThenDestroy() { if (this.writable) this.end(); const t = setTimeout(() => this.destroy(), EARLY_CLOSE_GRACE_MS); t.unref() }
  }
  res.once('finish', () => { const t = setTimeout(() => { if (!req.complete) req.destroy() }, EARLY_CLOSE_GRACE_MS); t.unref() })
}

const notLoopback = (what) => Object.assign(new Error('Refusing to listen on a non-loopback address: ' + what + '（拒绝监听非回环地址：' + what + '）'), { code: 'NOT_LOOPBACK' })

/**
 * listen(cfg, deps) → Promise<{ server, app, url, port, close }>
 * deps.log(line)：每个请求一行（时间 方法 路由 状态 耗时）；不给就不记。
 * deps.logError(line)：500 类错误的原始消息（默认 stderr）。
 * cfg.host 只接受回环名字；localhost 一律按 127.0.0.1 监听；监听之后再核对实际地址，不是回环就关掉并报 NOT_LOOPBACK。
 */
export function listen(cfg, deps = {}) {
  const wanted = cfg.host || DEFAULT_HOST
  if (!LOOPBACK_HOSTS.has(wanted)) return Promise.reject(notLoopback(wanted))
  const logError = typeof deps.logError === 'function' ? deps.logError : defaultLogError
  const app = createApp(cfg, { ...deps, logError })
  const log = typeof deps.log === 'function' ? deps.log : null
  const internal = (e, label) => {
    logError(new Date().toISOString() + ' error ' + label + ' internal_error: ' + oneLine(e && e.stack ? e.stack : e))
    return fail(500, 'internal_error', INTERNAL_MESSAGE, { detail: (e && e.name) || 'Error' })
  }
  let closing = false   // close() 之后：在途请求照常回，但回完就关连接，不再 keep-alive
  // connectionsCheckingInterval：Node 默认 30 秒才查一次超时，headersTimeout / requestTimeout 实际会拖到 30 / 60 秒
  const server = http.createServer({ connectionsCheckingInterval: 1000 }, (req, res) => {
    const started = Date.now()
    let done = false
    const send = (out, label, { close = false } = {}) => {
      if (done) return
      done = true
      app.record(out.status)
      const text = JSON.stringify(out.body)
      res.writeHead(out.status, { ...BASE_HEADERS, ...(out.headers || {}), 'Content-Length': Buffer.byteLength(text), ...(close || closing ? { Connection: 'close' } : {}) })
      res.end(text)
      if (log) log(new Date().toISOString() + ' ' + String(req.method || '').slice(0, 8) + ' ' + label + ' ' + out.status + ' ' + (Date.now() - started) + 'ms')
    }
    let step
    try { step = app.route({ method: req.method, url: req.url, headers: req.headers }) } catch (e) { return send(internal(e, '(error)'), '(error)', { close: true }) }
    // 鉴权、路由不过的，不读请求体就回：没带令牌的人不能让我们白收 256 KiB（更不能白收 1 GiB）。
    // 带着请求体的：回完这句就关连接（Connection: close），再给一小会儿让对方读到，之后直接断开（见 closeAfterReply）。
    if (step.response) {
      const hasBody = Number(req.headers['content-length']) > 0 || req.headers['transfer-encoding'] !== undefined
      if (!hasBody) { req.resume(); return send(step.response, step.route) }
      closeAfterReply(req, res)
      return send(step.response, step.route, { close: true })
    }
    const chunks = []
    let size = 0
    req.on('data', (chunk) => {
      size += chunk.length
      // 超限：马上回 413，这条连接用完就关。和提前回复同一种关法（先让对方读到这句，再断开）；
      // 也不无限奉陪：超出 8 倍还在发，就直接断。
      if (done) { if (size > MAX_BODY_BYTES * 8) req.destroy(); return }
      if (size > MAX_BODY_BYTES) { chunks.length = 0; closeAfterReply(req, res); return send(tooLarge(), step.route, { close: true }) }
      chunks.push(chunk)
    })
    req.on('end', async () => {
      if (done) return
      let out
      try { out = await step.finish(Buffer.concat(chunks)) } catch (e) { out = internal(e, step.route) }
      send(out, step.route)
    })
    req.on('error', () => { if (!done) { done = true; res.destroy() } })
  })
  server.headersTimeout = 10_000
  server.requestTimeout = 30_000
  server.keepAliveTimeout = 5_000
  server.maxHeadersCount = 64
  server.maxConnections = MAX_CONNECTIONS

  // localhost 交给系统解析，可能被 hosts 指到别的网卡：直接按 127.0.0.1 监听
  const bindHost = wanted === 'localhost' ? '127.0.0.1' : wanted
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(cfg.port ?? DEFAULT_PORT, bindHost, () => {
      server.off('error', reject)
      const address = server.address()
      if (!address || typeof address !== 'object' || !isLoopbackAddress(address.address)) {
        server.close()
        return reject(notLoopback(address && typeof address === 'object' ? address.address : String(address)))
      }
      const host = address.family === 'IPv6' ? '[' + address.address + ']' : address.address
      const close = () => new Promise((done) => { closing = true; server.close(() => done()); server.closeIdleConnections?.() })
      resolve({ server, app, port: address.port, url: 'http://' + host + ':' + address.port, close })
    })
  })
}

export const USAGE = [
  'whale-memory-serve ' + VERSION + ' —— 本机服务（HTTP/JSON，只听回环地址，必须带令牌）',
  '',
  '  whale-memory-serve --data <数据根目录> --token-file <文件> [--port ' + DEFAULT_PORT + '] [--host 127.0.0.1]',
  '                     [--owner true] [--readonly true] [--quiet true] [--exit-on-stdin-close true]',
  '',
  '  --data        数据根目录（下面有 plugin-data/）；不给用 WHALE_DATA_DIR，再不给用 ./data',
  '  --token-file  令牌文件；不存在就生成一个。必须在数据根之外（备份会带走数据根里的文件）。',
  '                也可以改用环境变量 WHALE_SERVE_TOKEN。两个都没有不启动',
  '  --port        端口，默认 ' + DEFAULT_PORT + '；0 = 让系统挑（启动后 stdout 第一行 JSON 里有实际地址）',
  '  --host        只接受 127.0.0.1 / ::1 / localhost（localhost 按 127.0.0.1 监听）',
  '  --readonly    true = 只给读的工具',
  '  --owner       true = 打开「没说出口的抽屉」（只有她自己在本机用时才开）',
  '  --quiet       true = 不打请求日志（日志本来也只有方法、路由、状态、耗时；500 类错误照样写 stderr）',
  '  --exit-on-stdin-close',
  '                true = stdin 读到结尾就优雅停止（不再接新连接，等在途请求回完）。给 Windows 上的宿主用：',
  '                那里 SIGINT / SIGTERM 都是硬杀。要求父进程用管道接 stdin；stdin 不是管道就不启动',
  '',
  '  开关只认两个半角减号开头（--name value 或 --name=value）；拼错、单横线、长破折号、全角减号、',
  '  多出来的参数、同一个开关写两次，都直接报错退出（退出码 2），不会悄悄忽略。',
  '',
  '  GET  /healthz              探活，不要令牌，只回 {"ok":true}',
  '  GET  /v1/info              版本、契约版本、开着哪些工具',
  '  GET  /v1/tools             工具表（名字、说明、参数 schema）',
  '  POST /v1/tools/<工具名>    调一个工具；请求体是参数的 JSON',
  '  GET  /v1/doctor            对记忆目录做一次体检（只读）',
  '  GET  /v1/metrics           计数与耗时（不含正文）'
].join('\n')

const stdinIsPipe = () => { try { const s = process.stdin; return s instanceof net.Socket && !s.isTTY } catch { return false } }

/** 命令行入口：whale-memory-serve ... / whale-memory serve ...。返回 listen() 的结果。 */
export async function main(argv = process.argv.slice(2)) {
  if (argv.includes('--help') || argv.includes('-h')) { process.stdout.write(USAGE + '\n'); return null }
  let cfg
  let token
  try {
    cfg = parseServeArgs(argv)
    if (cfg.exitOnStdinClose && !stdinIsPipe()) throw new Error('--exit-on-stdin-close true needs stdin to be a pipe from the parent process（--exit-on-stdin-close true 要求父进程用管道接 stdin；现在的 stdin 不是管道，一启动就会读到结尾）')
    token = loadToken({ tokenFile: cfg.tokenFile })
  } catch (e) {
    // 参数或令牌不对就别启动：宁可什么都不给，也不能拿错档位悄悄跑起来
    process.stderr.write('whale-memory-serve: ' + String(e && e.message ? e.message : e) + '\n')
    process.exitCode = 2
    return null
  }
  // 这是我们自己的进程：等写锁最多 3 秒，超时回 503（见 WRITE_LOCK_WAIT_MS）
  setWriteLockTimeout(WRITE_LOCK_WAIT_MS)
  // 体检在包里（lib/ops）；万一被裁掉了，服务照常起，只是 /v1/doctor 回 501
  let doctor = null
  try { doctor = (await import('../lib/ops/doctor.js')).runDoctor } catch { doctor = null }
  const log = cfg.quiet ? null : (line) => process.stderr.write(line + '\n')
  let running
  try {
    running = await listen({ ...cfg, token: token.token }, { doctor, log })
  } catch (e) {
    process.stderr.write('whale-memory-serve: cannot listen on ' + cfg.host + ':' + cfg.port + ' — ' + String(e && e.message ? e.message : e) + '（端口起不来）\n')
    process.exitCode = e && e.code === 'NOT_LOOPBACK' ? 2 : 1
    return null
  }
  if (token.created) process.stderr.write('whale-memory-serve: 已生成令牌文件 ' + cfg.tokenFile + '（能读到这个文件的进程才调得动服务；别把它提交进仓库）\n')
  if (token.warning) process.stderr.write('whale-memory-serve: ' + token.warning + '\n')
  process.stderr.write('whale-memory-serve ' + VERSION + '：数据 ' + cfg.data + (cfg.owner ? '，抽屉已打开' : '') + (cfg.readonly ? '，只读' : '') + '，' + running.url + '\n')
  // stdout 第一行是给上级进程解析的：实际地址与 pid。令牌永远不打印。
  process.stdout.write(JSON.stringify({ ready: true, url: running.url, port: running.port, pid: process.pid, version: VERSION, api: API_VERSION, readonly: Boolean(cfg.readonly), owner: Boolean(cfg.owner) }) + '\n')
  let stopping = false
  const stop = () => {
    if (stopping) return
    stopping = true
    if (cfg.exitOnStdinClose) { try { process.stdin.destroy() } catch { } }   // 别让 stdin 把事件循环吊着
    // 5 秒内在途请求还没回完就强制退出；那是非正常结束，退出码 1
    const force = setTimeout(() => process.exit(1), 5000)
    force.unref()
    running.close().then(() => { clearTimeout(force) })
  }
  process.once('SIGINT', stop)
  process.once('SIGTERM', stop)
  if (cfg.exitOnStdinClose) {
    process.stdin.on('end', stop)
    process.stdin.on('close', stop)
    process.stdin.on('error', stop)
    process.stdin.resume()   // 读到的内容不用，只等结尾
  }
  return running
}

// argv[1] 可能是一个开关或不存在的路径（嵌进 Electron 之类的宿主时常见）：判断不了就当不是直接运行
const isMain = (() => {
  try { return Boolean(process.argv[1]) && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
})()
if (isMain) await main()
