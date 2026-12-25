// 端到端问答评测的作答、判卷、核对和计分。模型接口是 OpenAI 兼容的 chat completions，fetch 可注入（测试用本机假服务）。
// 提示原文在 tools/e2e-prompts/，读的时候核 sha256，对不上就报错（防止换行被改、文本被动过）。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'

export const PROMPT_DIR = fileURLToPath(new URL('../e2e-prompts/', import.meta.url))
// 文件名 → sha256。LongMemEval 六份逐字取自官方 run_generation.py（作答，cot 版）和 evaluate_qa.py（判卷五种）；
// LoCoMo 两份：该拦题判卷提示（本项目写的，校准后冻结）、该放题判卷（LongMemEval 默认判卷模板，占位换成具名）
export const PROMPTS = Object.freeze({
  'longmemeval-reader.txt': '9e2b3110622929ab896696dd8937231c7436740ec3b9586f653f97346e19ab2c',
  'longmemeval-judge-default.txt': 'fba020ba3d57982efdc9a937c1c01f897b789a608c7f88e60244121f6505e5bc',
  'longmemeval-judge-temporal.txt': '8d33a5fdd83afeeb4592454a965eab43d1fcb2dedc042d1d3892f4254be6c273',
  'longmemeval-judge-knowledge-update.txt': '183a9b3a6197ec620940f610cdc1207201ec98c1113dd633ea685cfc322fafac',
  'longmemeval-judge-preference.txt': '741ee3bcbea7ff5e8ed359acef61d2f8ded3de021bbcff6ee13de455f2e2aa9b',
  'longmemeval-judge-abstention.txt': '5c0b365a1e1d06db36377c735432b56e122ca3c428f89faf61d43a0d5a7e050b',
  'locomo-judge-adversarial.txt': 'd3a16a37b051c6dc293ac0b3778db95b9cc44ecaab221bc7c820b9fcbe82c9cf',
  'locomo-judge-default.txt': '59fe0f3dc226578c5fad6789344849024ecad8384dcf487c35a98476e3e5caa2'
})
const DATASET_PROMPTS = {
  longmemeval: ['longmemeval-reader.txt', 'longmemeval-judge-default.txt', 'longmemeval-judge-temporal.txt', 'longmemeval-judge-knowledge-update.txt', 'longmemeval-judge-preference.txt', 'longmemeval-judge-abstention.txt'],
  locomo: ['longmemeval-reader.txt', 'locomo-judge-adversarial.txt', 'locomo-judge-default.txt']
}
export const ANSWER_MAX_TOKENS = 800
export const JUDGE_MAX_TOKENS = 10
const NL = '\n'
const BS = String.fromCharCode(92)

export const sha256 = (value) => createHash('sha256').update(value).digest('hex')
const LS = new RegExp(String.fromCharCode(0x2028), 'g')
const PS = new RegExp(String.fromCharCode(0x2029), 'g')
// JSON 文本里不留原始 U+2028/U+2029（按行读的工具会把它当换行）；JSON 语义不变
export const jsonText = (value, space = 0) => JSON.stringify(value, null, space).replace(LS, '\\u2028').replace(PS, '\\u2029')

export function loadPrompts(dataset, dir = PROMPT_DIR) {
  const names = DATASET_PROMPTS[dataset]
  if (!names) throw new Error(`没有 ${dataset} 的提示`)
  const out = {}
  for (const name of names) {
    const text = fs.readFileSync(path.join(dir, name), 'utf8')
    if (sha256(text) !== PROMPTS[name]) throw new Error(`提示 ${name} 的 sha256 对不上（换行被改成 CRLF，或者文本被动过）`)
    out[name] = text
  }
  return out
}

// Python str.format 的位置占位 {}；LongMemEval 官方模板就是这样填的
export function pyFormat(template, values) {
  const parts = template.split('{}')
  if (parts.length !== values.length + 1) throw new Error('模板占位数不对')
  let out = parts[0]
  values.forEach((v, i) => { out += String(v) + parts[i + 1] })
  return out
}

// 具名占位一次扫描替换，插进去的文本里再出现占位也不展开
export function namedFormat(template, values) {
  for (const name of Object.keys(values)) if (!template.includes(`{${name}}`)) throw new Error(`判卷提示缺 {${name}} 占位`)
  return template.replace(/\{(memories|question|response)\}/g, (_, name) => values[name])
}

// Python json.dumps 的默认输出（ensure_ascii、", " 和 ": " 分隔），官方作答脚本这样序列化会话
const u4 = (c) => BS + 'u' + c.toString(16).padStart(4, '0')
function pyStr(s) {
  let out = '"'
  for (const ch of s) {
    const c = ch.codePointAt(0)
    if (ch === '"') out += BS + '"'
    else if (ch === BS) out += BS + BS
    else if (c === 10) out += BS + 'n'
    else if (c === 13) out += BS + 'r'
    else if (c === 9) out += BS + 't'
    else if (c === 8) out += BS + 'b'
    else if (c === 12) out += BS + 'f'
    else if (c >= 0x20 && c <= 0x7e) out += ch
    else if (c > 0xffff) { const v = c - 0x10000; out += u4(0xd800 + (v >> 10)) + u4(0xdc00 + (v & 0x3ff)) }
    else out += u4(c)
  }
  return out + '"'
}
export function pyDumps(v) {
  if (v === null) return 'null'
  if (typeof v === 'boolean') return v ? 'true' : 'false'
  if (typeof v === 'number') { if (!Number.isInteger(v)) throw new Error('会话里出现了小数，pyDumps 没处理'); return String(v) }
  if (typeof v === 'string') return pyStr(v)
  if (Array.isArray(v)) return '[' + v.map(pyDumps).join(', ') + ']'
  return '{' + Object.entries(v).map(([k, x]) => pyStr(k) + ': ' + pyDumps(x)).join(', ') + '}'
}

// 作答提示。材料是渲染好的 text：整段放进历史位置；材料是会话 id：去掉 has_answer，按日期字符串稳定排序，逐段放 Python json 形式
export function readerPrompt(template, question, material) {
  let history = ''
  if (typeof material.text === 'string') history = NL + material.text + NL
  else {
    const byId = new Map(question.haystack_session_ids.map((id, i) => [String(id), i]))
    const chunks = material.sessions.map((id) => {
      const i = byId.get(String(id))
      if (i === undefined) throw new Error(`${question.question_id} 找不到会话 ${id}`)
      const turns = question.haystack_sessions[i].map((turn) => { const c = {}; for (const [k, v] of Object.entries(turn)) if (k !== 'has_answer') c[k] = v; return c })
      return { date: String(question.haystack_dates[i]), turns }
    })
    chunks.sort((a, b) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0))
    chunks.forEach((c, i) => {
      history += NL + '### Session ' + (i + 1) + ':' + NL + 'Session Date: ' + c.date + NL + 'Session Content:' + NL + (NL + pyDumps(c.turns)) + NL
    })
  }
  return pyFormat(template, [history, question.question_date, question.question])
}

// 判卷：返回 { which, prompt, parse }。LongMemEval 按官方题型选模板，回复小写含 yes 算对；
// LoCoMo 第 5 类用该拦题提示（参考是官方对抗答案），其余用默认模板（参考是官方答案），回复整句是 yes / no 才算数
export function judgeSpec(dataset, prompts, question, hypothesis) {
  if (dataset === 'longmemeval') {
    const f = (name) => pyFormat(prompts[name], [question.question, question.answer, hypothesis])
    const parse = 'contains-yes'
    if (String(question.question_id).includes('_abs')) return { which: 'abs', prompt: f('longmemeval-judge-abstention.txt'), parse }
    const t = question.question_type
    if (['single-session-user', 'single-session-assistant', 'multi-session'].includes(t)) return { which: 'default', prompt: f('longmemeval-judge-default.txt'), parse }
    if (t === 'temporal-reasoning') return { which: 'temporal', prompt: f('longmemeval-judge-temporal.txt'), parse }
    if (t === 'knowledge-update') return { which: 'ku', prompt: f('longmemeval-judge-knowledge-update.txt'), parse }
    if (t === 'single-session-preference') return { which: 'pref', prompt: f('longmemeval-judge-preference.txt'), parse }
    throw new Error(`未知题型：${t}`)
  }
  const adversarial = question.category === 5
  const reference = adversarial ? question.adversarial_answer : question.answer
  const prompt = namedFormat(prompts[adversarial ? 'locomo-judge-adversarial.txt' : 'locomo-judge-default.txt'],
    { memories: [reference].map((m) => String(m)).join(NL), question: String(question.question), response: String(hypothesis) })
  return { which: adversarial ? 'adversarial' : 'default', prompt, parse: 'exact' }
}

export function parseLabel(mode, content) {
  if (mode === 'contains-yes') return String(content).toLowerCase().includes('yes')
  const normalized = String(content ?? '').trim().replace(/[.!?。！？\s]+$/u, '').toLowerCase()
  return normalized === 'yes' ? true : normalized === 'no' ? false : null
}

// 请求体。thinking: 'disabled' 时带 DeepSeek 的 { thinking: { type: 'disabled' } }（README 那轮就这样发）；'omit' 时不带
export function chatBody({ model, content, maxTokens, thinking }) {
  const body = { model, messages: [{ role: 'user', content }], temperature: 0, max_tokens: maxTokens, stream: false }
  if (thinking === 'disabled') body.thinking = { type: 'disabled' }
  else if (thinking !== 'omit') throw new Error('thinking 只能是 disabled 或 omit')
  return body
}
// 原脚本（qa4、qa5）记的作答请求哈希；同样的模型名和提示得到同样的哈希
export const legacyAnswerHash = ({ model, thinking, prompt }) => sha256(JSON.stringify({ model, max: ANSWER_MAX_TOKENS, temperature: 0, thinking, prompt }))
export const bodySha256 = (body) => sha256(jsonText(body))

// ---------- 读写小工具 ----------
export function readJsonlFile(file, { optional = false } = {}) {
  if (!fs.existsSync(file)) { if (optional) return []; throw new Error(`文件不存在：${file}`) }
  return fs.readFileSync(file, 'utf8').split(/\r?\n/).filter((l) => l.trim()).map((l, i) => {
    try { return JSON.parse(l) } catch (e) { throw new Error(`${file}:${i + 1} JSON 解析失败：${e.message}`) }
  })
}
const keyOf = (row) => String(row.key ?? row.question_id)
// 作答、判卷文件里一题只能有一行；有重复就报错，不悄悄取哪一条
function uniqueByKey(rows, label) {
  const m = new Map()
  for (const r of rows) {
    const key = keyOf(r)
    if (m.has(key)) throw Object.assign(new Error(`${label} 里题号重复：${key}`), { exitCode: 4 })
    m.set(key, r)
  }
  return m
}

export function readMaterials(file) {
  const text = fs.readFileSync(file, 'utf8')
  const map = new Map()
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue
    const m = JSON.parse(line)
    const key = String(m.key || m.question_id)
    if (map.has(key)) throw new Error(`材料里 key 重复：${key}`)
    if (typeof m.text !== 'string' && !Array.isArray(m.sessions)) throw new Error(`材料 ${key} 既没有 text 也没有 sessions`)
    map.set(key, m)
  }
  return { map, sha256: sha256(text) }
}

// ---------- 价格和 token 估计 ----------
// 真跑的花费上限默认 3 美元（原脚本 qa4 的默认值），按目录累计
export const DEFAULT_MAX_USD = 3
// 按字数估 token 时，每个 token 算几个字符。取得比这两轮实测偏小（LongMemEval 实测 4.07–4.47，LoCoMo 3.28），估出来偏多
export const DEFAULT_CHARS_PER_TOKEN = Object.freeze({ longmemeval: 3.5, locomo: 3 })
// 价格单位：美元 / 百万 token。没给就不算钱
export function costOf(usage, prices) {
  if (!prices || !usage) return null
  const hit = usage.prompt_cache_hit_tokens ?? usage.prompt_tokens_details?.cached_tokens ?? 0
  const miss = Math.max(0, (usage.prompt_tokens ?? 0) - hit)
  const cachedPrice = prices.cachedInput ?? prices.input
  return (hit * cachedPrice + miss * prices.input + (usage.completion_tokens ?? 0) * prices.output) / 1e6
}
export const estimateTokens = (chars, charsPerToken) => Math.ceil(chars / charsPerToken)
// 按字数估的花费：输入不算缓存命中
const estimateUsd = (inputTokens, outputTokens, prices) => (inputTokens * prices.input + outputTokens * prices.output) / 1e6
export const fmtUsd = (x) => (x !== 0 && Math.abs(x) < 0.01 ? x.toPrecision(3) : x.toFixed(4))

// ---------- 作答和判卷 ----------
class StopRun extends Error {}
// 单题的请求本身有问题（太长、参数不被接受）：记在这一题，别的题照跑。其余 4xx（鉴权、余额、地址、模型名）整批停
const PER_QUESTION_STATUS = new Set([400, 413, 422])

function makeChat({ baseUrl, apiKey, fetchImpl, callsFile, prices, state, sleep, retries, maxUsd, charsPerToken }) {
  const url = baseUrl.replace(/\/+$/, '') + '/chat/completions'
  const scrub = (s) => String(s).split(apiKey).join('***').replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***')
  return async function chat(kind, key, body) {
    const text = jsonText(body)
    const inputTokens = estimateTokens(body.messages[0].content.length, charsPerToken)
    // 发之前按最坏情况（输入按字数估、输出写满 max_tokens）预留额度。已记的 + 在途预留的 + 这一个 超过上限时：
    // 还有在途请求就等它们回来再算；没有在途的还超，就整批停（一个请求最坏情况就超上限，也停）
    const reserve = estimateUsd(inputTokens, body.max_tokens, prices)
    while (maxUsd !== null && state.spent + state.reserved + reserve > maxUsd) {
      if (state.stop) throw new StopRun(state.stop)
      if (state.inflight === 0) {
        state.stop = `花费到上限 $${maxUsd}（已记 $${fmtUsd(state.spent)}，下一个请求最坏要 $${fmtUsd(reserve)}）`
        throw new StopRun(state.stop)
      }
      await new Promise((resolve) => state.waiters.push(resolve))
    }
    state.reserved += reserve
    state.inflight++
    try {
      for (let attempt = 0; ; attempt++) {
        if (state.stop) throw new StopRun(state.stop)
        let res
        try {
          res = await fetchImpl(url, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${apiKey}` }, body: text, signal: AbortSignal.timeout(240000) })
        } catch (e) {
          if (attempt < retries) { await sleep(2000 * 2 ** attempt); continue }
          throw new Error(`网络错误：${scrub(e.message)}`)
        }
        if (res.status === 429 || res.status >= 500) {
          if (attempt < retries) { await sleep(2000 * 2 ** attempt); continue }
          throw new Error(`HTTP ${res.status}`)
        }
        if (PER_QUESTION_STATUS.has(res.status)) throw new Error(`HTTP ${res.status}：${scrub(await res.text()).slice(0, 300)}`)
        if (!res.ok) {
          // 401、402、403、404 之类：配置或余额问题，重试没用，整批停下。先打码再截断
          state.stop ||= `HTTP ${res.status}：${scrub(await res.text()).slice(0, 300)}`
          throw new StopRun(state.stop)
        }
        const j = await res.json()
        const content = j.choices?.[0]?.message?.content ?? ''
        let usd = costOf(j.usage, prices)
        const estimated = usd === null
        // 接口没返回 usage：按字数估（输入按提示字数，输出按回复字数），照样记账、照样受上限约束
        if (estimated) { usd = estimateUsd(inputTokens, estimateTokens(content.length, charsPerToken), prices); state.estimatedCalls++ }
        state.spent += usd
        fs.appendFileSync(callsFile, jsonText({ at: new Date().toISOString(), kind, key, model: j.model ?? null, fingerprint: j.system_fingerprint ?? null, usage: j.usage ?? null, usd, ...(estimated ? { usdEstimated: true } : {}) }) + NL)
        return { content, finish: j.choices?.[0]?.finish_reason ?? null, model: j.model ?? null, fingerprint: j.system_fingerprint ?? null, usage: j.usage ?? null }
      }
    } finally {
      state.reserved -= reserve
      state.inflight--
      for (const wake of state.waiters.splice(0)) wake()
    }
  }
}

// 每题的作答请求和判卷配置，作答前就能算好
export function planRequests({ dataset, prompts, questions, materials, answerModel, thinking }) {
  const plan = []
  for (const [key, material] of materials) {
    const question = questions.get(String(material.question_id))
    if (!question) throw new Error(`数据里没有题 ${material.question_id}`)
    const prompt = readerPrompt(prompts['longmemeval-reader.txt'], question, material)
    const body = chatBody({ model: answerModel, content: prompt, maxTokens: ANSWER_MAX_TOKENS, thinking })
    plan.push({ key, question, prompt, body, answerRequest: legacyAnswerHash({ model: answerModel, thinking, prompt }), bodySha256: bodySha256(body) })
  }
  return plan
}

// 按材料顺序，每题一行「题号 作答请求哈希」，整体再取 sha256
export const answerRequestsDigest = (rows) => sha256(rows.map((r) => `${r.key} ${r.answerRequest}`).join(NL))

export function judgeRequest({ dataset, prompts, question, hypothesis, judgeModel, thinking }) {
  const spec = judgeSpec(dataset, prompts, question, hypothesis)
  const body = chatBody({ model: judgeModel, content: spec.prompt, maxTokens: JUDGE_MAX_TOKENS, thinking })
  return { ...spec, body, judgeRequest: sha256(spec.prompt), bodySha256: bodySha256(body) }
}

// ---------- 目录锁 ----------
// 锁里记进程号、机器名、时间。同一台机器上那个进程已经不在（Ctrl+C、被杀、内存不够被回收），就当旧锁接管
function pidAlive(pid) {
  try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' }
}
function acquireLock(lockFile, log) {
  const mine = JSON.stringify({ pid: process.pid, host: os.hostname(), at: new Date().toISOString() })
  try { fs.writeFileSync(lockFile, mine, { flag: 'wx' }); return mine } catch (e) { if (e.code !== 'EEXIST') throw e }
  let old = null
  try { old = JSON.parse(fs.readFileSync(lockFile, 'utf8')) } catch { old = null }
  if (old && old.host === os.hostname() && Number.isSafeInteger(old.pid) && old.pid !== process.pid && !pidAlive(old.pid)) {
    log(`run.lock 是旧锁（进程 ${old.pid} 已经不在，${old.at} 留下的），接管后接着跑`)
    fs.writeFileSync(lockFile, mine)
    return mine
  }
  const why = old && old.host === os.hostname() && Number.isSafeInteger(old.pid)
    ? `进程 ${old.pid} 还在跑这个目录`
    : '锁文件看不懂，或者是别的机器留下的；确认没有进程在跑这个目录以后，删掉 run.lock 再续跑'
  throw Object.assign(new Error(`${path.dirname(lockFile)} 有 run.lock：${why}`), { exitCode: 4 })
}

// 跑一个目录（一个配置的一遍）。目录里：config.json、answers.jsonl、judged.jsonl、calls.jsonl、errors.jsonl。
// 续跑：已有作答的请求哈希必须跟这次算出来的一样，已有判卷必须对得上已有作答；对不上就拒绝（换目录）。
// 已经有作答的题不再请求作答，已经有判卷的题不再请求判卷。
export async function runQa(opts) {
  const {
    dataset, out, name, repeat, materialsFile, questions, answerModel, judgeModel, thinking = 'disabled',
    answerOnly = false, dryRun = false, concurrency = 6, maxUsd = DEFAULT_MAX_USD, prices = null, charsPerToken: givenCpt = null,
    estAnswerTokens = 260, baseUrl = null, apiKey = null, fetchImpl = fetch, sleep = (ms) => new Promise((r) => setTimeout(r, ms)),
    retries = 6, blind = false, log = console.log, dataSha256 = null
  } = opts
  const charsPerToken = givenCpt ?? DEFAULT_CHARS_PER_TOKEN[dataset]
  // 不能真跑的情况先挡住，挡住时不在目录里留任何东西
  if (!dryRun) {
    if (!apiKey) throw Object.assign(new Error('没有密钥（THEN_LATER_E2E_API_KEY），拒绝真跑；只看请求和估算请加 --dry-run'), { exitCode: 2 })
    if (!baseUrl) throw Object.assign(new Error('没有接口地址（THEN_LATER_E2E_BASE_URL），拒绝真跑'), { exitCode: 2 })
    // 只作答也要给判卷模型：它在配置里，之后去掉 --answer-only 续跑判卷时配置才对得上
    if (!answerModel || !judgeModel) throw Object.assign(new Error('没有作答模型或判卷模型（THEN_LATER_E2E_ANSWER_MODEL、THEN_LATER_E2E_JUDGE_MODEL），拒绝真跑'), { exitCode: 2 })
    if (!prices) throw Object.assign(new Error('真跑要给单价（--price-input、--price-output），花费上限靠它算'), { exitCode: 2 })
  }
  const prompts = loadPrompts(dataset)
  const { map: materials, sha256: materialsSha256 } = readMaterials(materialsFile)
  const plan = planRequests({ dataset, prompts, questions, materials, answerModel, thinking })
  const config = {
    tool: 'whale-memory eval-e2e v1', dataset, name: String(name), repeat: Number(repeat), answerModel, judgeModel,
    answerMaxTokens: ANSWER_MAX_TOKENS, judgeMaxTokens: JUDGE_MAX_TOKENS, temperature: 0, thinking,
    prompts: Object.fromEntries(Object.keys(prompts).map((n) => [n, PROMPTS[n]])), materials: materialsSha256, data: dataSha256
  }
  const configHash = sha256(JSON.stringify(config))
  fs.mkdirSync(out, { recursive: true })
  const configFile = path.join(out, 'config.json')
  if (fs.existsSync(configFile)) {
    const old = JSON.parse(fs.readFileSync(configFile, 'utf8'))
    if (old.hash !== configHash) throw Object.assign(new Error(`拒绝续跑：${out} 的配置变了（旧 ${String(old.hash).slice(0, 12)}，新 ${configHash.slice(0, 12)}）。换一个目录。`), { exitCode: 4 })
  } else if (!dryRun) fs.writeFileSync(configFile, jsonText({ ...config, hash: configHash }, 2) + NL)

  const answersFile = path.join(out, 'answers.jsonl')
  const judgedFile = path.join(out, 'judged.jsonl')
  const answers = uniqueByKey(readJsonlFile(answersFile, { optional: true }), answersFile)
  const judged = uniqueByKey(readJsonlFile(judgedFile, { optional: true }), judgedFile)
  const planOf = new Map(plan.map((p) => [p.key, p]))
  for (const key of [...answers.keys(), ...judged.keys()]) if (!planOf.has(key)) throw Object.assign(new Error(`拒绝续跑：${out} 里有材料之外的题 ${key}`), { exitCode: 4 })
  for (const p of plan) {
    const a = answers.get(p.key)
    if (a && a.answerRequest !== p.answerRequest) throw Object.assign(new Error(`拒绝续跑：${p.key} 的作答请求变了`), { exitCode: 4 })
    const j = judged.get(p.key)
    if (j) {
      if (!a) throw Object.assign(new Error(`拒绝续跑：${p.key} 有判卷没有作答`), { exitCode: 4 })
      const jr = judgeRequest({ dataset, prompts, question: p.question, hypothesis: a.hypothesis, judgeModel, thinking })
      if (j.bodySha256 !== jr.bodySha256) throw Object.assign(new Error(`拒绝续跑：${p.key} 的判卷请求跟现有作答对不上`), { exitCode: 4 })
    }
  }
  const pendingAnswers = plan.filter((p) => !answers.has(p.key))
  const pendingJudges = answerOnly ? [] : plan.filter((p) => !judged.has(p.key))

  if (dryRun) {
    const rows = plan.map((p) => ({ key: p.key, answerRequest: p.answerRequest, bodySha256: p.bodySha256, promptChars: p.prompt.length, estPromptTokens: estimateTokens(p.prompt.length, charsPerToken), needAnswer: !answers.has(p.key), needJudge: !answerOnly && !judged.has(p.key) }))
    const estAnswerIn = rows.filter((r) => r.needAnswer).reduce((s, r) => s + r.estPromptTokens, 0)
    const estAnswerOut = pendingAnswers.length * estAnswerTokens
    // 判卷提示：模板填进题目和参考答案，作答部分按 estAnswerTokens 估
    const estJudgeIn = pendingJudges.reduce((s, p) => s + estimateTokens(judgeSpec(dataset, prompts, p.question, '').prompt.length, charsPerToken) + estAnswerTokens, 0)
    const estJudgeOut = pendingJudges.length * 2
    const summary = {
      dryRun: true, questions: plan.length, pendingAnswers: pendingAnswers.length, pendingJudges: pendingJudges.length, charsPerToken,
      estimate: { answerInputTokens: estAnswerIn, answerOutputTokens: estAnswerOut, judgeInputTokens: estJudgeIn, judgeOutputTokens: estJudgeOut },
      meanPromptChars: plan.reduce((s, p) => s + p.prompt.length, 0) / plan.length,
      // 全部作答请求哈希按材料顺序合成一个摘要，方便跟别人（或报告里）的值整批比对
      answerRequestsDigest: answerRequestsDigest(plan),
      estUsd: prices ? estimateUsd(estAnswerIn + estJudgeIn, estAnswerOut + estJudgeOut, prices) : null,
      note: '按字数估 token、不算缓存命中，是推算；没给单价时不算花费'
    }
    fs.writeFileSync(path.join(out, 'dry-run-requests.jsonl'), rows.map((r) => jsonText(r)).join(NL) + NL)
    fs.writeFileSync(path.join(out, 'dry-run.json'), jsonText(summary, 2) + NL)
    log(`作答请求摘要 ${summary.answerRequestsDigest}`)
    log(`dry-run：${plan.length} 题，待作答 ${pendingAnswers.length}、待判卷 ${pendingJudges.length}；估计输入 ${estAnswerIn + estJudgeIn} token、输出 ${estAnswerOut + estJudgeOut} token（每 token 按 ${charsPerToken} 个字符）${summary.estUsd === null ? '；没给单价，不算花费' : `，约 $${fmtUsd(summary.estUsd)}`}（推算）`)
    return { dryRun: true, summary, exitCode: 0 }
  }

  const lockFile = path.join(out, 'run.lock')
  const lockBody = acquireLock(lockFile, log)
  const callsFile = path.join(out, 'calls.jsonl')
  const errorsFile = path.join(out, 'errors.jsonl')
  const state = { stop: null, spent: 0, reserved: 0, estimatedCalls: 0, waiters: [], inflight: 0 }
  for (const c of readJsonlFile(callsFile, { optional: true })) if (typeof c.usd === 'number') state.spent += c.usd
  const spentAtStart = state.spent
  const chat = makeChat({ baseUrl, apiKey, fetchImpl, callsFile, prices, state, sleep, retries, maxUsd, charsPerToken })
  const t0 = Date.now()
  async function pool(items, fn) {
    let next = 0
    const worker = async () => {
      while (next < items.length && !state.stop) {
        const item = items[next++]
        try { await fn(item) } catch (e) {
          if (e instanceof StopRun) return
          fs.appendFileSync(errorsFile, jsonText({ at: new Date().toISOString(), key: item.key, error: String(e.message) }) + NL)
        }
      }
    }
    await Promise.all(Array.from({ length: Math.max(1, concurrency) }, worker))
  }
  try {
    // 先全部作答，再判卷
    await pool(pendingAnswers, async (p) => {
      const r = await chat('reader', p.key, p.body)
      if (!r.content.trim()) throw new Error(`作答为空（finish=${r.finish}）`)
      const a = { key: p.key, question_id: p.question.question_id, hypothesis: r.content, finish: r.finish, model: r.model, fingerprint: r.fingerprint, answerRequest: p.answerRequest, bodySha256: p.bodySha256, usage: r.usage }
      answers.set(p.key, a)
      fs.appendFileSync(answersFile, jsonText(a) + NL)
    })
    if (!answerOnly) {
      await pool(plan.filter((p) => answers.has(p.key) && !judged.has(p.key)), async (p) => {
        const a = answers.get(p.key)
        const jr = judgeRequest({ dataset, prompts, question: p.question, hypothesis: a.hypothesis, judgeModel, thinking })
        const r = await chat('judge', p.key, jr.body)
        if (!r.content.trim()) throw new Error(`判卷回复为空（finish=${r.finish}）`)
        const j = { key: p.key, question_id: p.question.question_id, label: parseLabel(jr.parse, r.content), raw: r.content, finish: r.finish, model: r.model, fingerprint: r.fingerprint, which: jr.which, parse: jr.parse, judgeRequest: jr.judgeRequest, bodySha256: jr.bodySha256, usage: r.usage }
        judged.set(p.key, j)
        fs.appendFileSync(judgedFile, jsonText(j) + NL)
      })
    }
  } finally {
    try { if (fs.readFileSync(lockFile, 'utf8') === lockBody) fs.rmSync(lockFile, { force: true }) } catch {}
  }
  const missingAnswers = plan.filter((p) => !answers.has(p.key)).length
  const missingJudges = answerOnly ? 0 : plan.filter((p) => !judged.has(p.key)).length
  const correct = [...judged.values()].filter((j) => j.label === true).length
  const progress = { config: { ...config, hash: configHash }, questions: plan.length, answered: plan.length - missingAnswers, judged: answerOnly ? null : plan.length - missingJudges, spentUsdThisRun: state.spent - spentAtStart, spentUsdTotal: state.spent, maxUsd, estimatedCalls: state.estimatedCalls, stopReason: state.stop, seconds: (Date.now() - t0) / 1000 }
  fs.writeFileSync(path.join(out, 'progress.json'), jsonText(progress, 2) + NL)
  const est = state.estimatedCalls ? `，其中 ${state.estimatedCalls} 次接口没返回 usage、按字数估` : ''
  log(`${name} 第 ${repeat} 遍：作答 ${progress.answered}/${plan.length}${answerOnly ? '' : `，判卷 ${progress.judged}/${plan.length}${blind ? '' : `，判对 ${correct}`}`}；本次约 $${fmtUsd(progress.spentUsdThisRun)}${est}（这个目录累计 $${fmtUsd(state.spent)}，上限 ${maxUsd === null ? '不设' : '$' + maxUsd}）${state.stop ? '；停下：' + state.stop : ''}`)
  const complete = missingAnswers === 0 && missingJudges === 0
  if (!complete) log(`还缺 作答 ${missingAnswers}、判卷 ${missingJudges}（见 errors.jsonl），再跑一次同样的命令会接着补${state.stop && /上限/.test(state.stop) ? '；到了花费上限，要接着跑就把 --max-usd 调高（按目录累计）' : ''}`)
  return { exitCode: complete ? 0 : 3, progress }
}

// ---------- 核对：拿已有的作答、判卷目录，重算请求哈希 ----------
// 作答行的 answerRequest（原脚本的作答请求哈希）；判卷行有 judgeRequest 就比判卷提示的哈希（qa4），
// 有 requestSha256 或 bodySha256 就比请求体哈希（judge-adv、本工具）。材料里每一题都要有作答（和判卷），缺了不算通过
export function verifyRun({ dataset, questions, materialsFile, answersDir, judgedDir = answersDir, answerModel, judgeModel, thinking = 'disabled', answerOnly = false }) {
  const prompts = loadPrompts(dataset)
  const { map: materials } = readMaterials(materialsFile)
  const plan = new Map(planRequests({ dataset, prompts, questions, materials, answerModel, thinking }).map((p) => [p.key, p]))
  const answersFile = path.join(answersDir, 'answers.jsonl')
  const judgedFile = path.join(judgedDir, 'judged.jsonl')
  const answers = uniqueByKey(readJsonlFile(answersFile), answersFile)
  const res = { expected: plan.size, answerOnly, answers: { n: answers.size, same: 0, differ: [] }, judged: { n: 0, same: 0, differ: [], by: {} }, problems: [] }
  for (const [key, a] of answers) {
    const p = plan.get(key)
    if (p && a.answerRequest === p.answerRequest) res.answers.same++
    else res.answers.differ.push(key)
  }
  const extra = [...answers.keys()].filter((k) => !plan.has(k))
  if (extra.length) res.problems.push(`作答里有材料之外的题 ${extra.length} 道`)
  const missingAnswers = [...plan.keys()].filter((k) => !answers.has(k))
  if (missingAnswers.length) res.problems.push(`缺作答 ${missingAnswers.length} 题：${missingAnswers.slice(0, 5).join(', ')}`)
  if (!answerOnly) {
    if (!fs.existsSync(judgedFile)) res.problems.push('没有 judged.jsonl（只核作答请加 --answer-only）')
    else {
      const judged = uniqueByKey(readJsonlFile(judgedFile), judgedFile)
      res.judged.n = judged.size
      for (const [key, j] of judged) {
        const p = plan.get(key)
        const a = answers.get(key)
        if (!p || !a) { res.judged.differ.push(key); continue }
        const jr = judgeRequest({ dataset, prompts, question: p.question, hypothesis: a.hypothesis, judgeModel, thinking })
        const field = j.bodySha256 ? 'bodySha256' : j.requestSha256 ? 'requestSha256' : 'judgeRequest'
        const want = field === 'judgeRequest' ? jr.judgeRequest : jr.bodySha256
        res.judged.by[field] = (res.judged.by[field] || 0) + 1
        if (j[field] === want) res.judged.same++
        else res.judged.differ.push(key)
      }
      const missingJudged = [...plan.keys()].filter((k) => !judged.has(k))
      if (missingJudged.length) res.problems.push(`缺判卷 ${missingJudged.length} 题：${missingJudged.slice(0, 5).join(', ')}`)
    }
  }
  res.ok = !res.problems.length && !res.answers.differ.length && !res.judged.differ.length
  return res
}

// ---------- 计分 ----------
// runs：[{ answersDir, judgedDir }]。单遍判对记 1，判错或无法解析记 0；每题取各遍平均，再按题相加。
// 题集是 expectedKeys（材料里的题号）：哪个目录缺题就报错（退出码 3），除非 allowMissing，那时只算各目录都有的题。
// 题型：LongMemEval 题号含 _abs 记 abstention，其余用 question_type；LoCoMo 用 locomo-cat<类>。
// 平均作答输入：作答行自带 usage 就用它，否则取 calls.jsonl 里这题最后一次 kind=reader 的 usage（只算作答，不含判卷）。
// 按单价折算的花费（estUsd）算的是目录里 calls.jsonl 的全部调用，重答、重试的也算进去。
export function typeOf(question) {
  if (String(question.question_id).includes('_abs')) return 'abstention'
  return question.question_type
}

function runLabels(run) {
  const judgedFile = path.join(run.judgedDir, 'judged.jsonl')
  const answersFile = path.join(run.answersDir, 'answers.jsonl')
  const judged = uniqueByKey(readJsonlFile(judgedFile), judgedFile)
  const answers = uniqueByKey(readJsonlFile(answersFile), answersFile)
  const readerCalls = new Map()
  const allCalls = []
  const judgeUsage = []
  const dirs = [...new Set([path.resolve(run.answersDir), path.resolve(run.judgedDir)])]
  for (const dir of dirs) {
    for (const c of readJsonlFile(path.join(dir, 'calls.jsonl'), { optional: true })) {
      if (c.usage) allCalls.push(c.usage)
      if (dir === path.resolve(run.answersDir) && c.kind === 'reader' && c.usage) readerCalls.set(keyOf(c), c.usage)
      if (dir === path.resolve(run.judgedDir) && c.usage && (c.kind === undefined || c.kind === 'judge')) judgeUsage.push(c.usage)
    }
  }
  const usageOf = (key) => answers.get(key)?.usage ?? readerCalls.get(key) ?? null
  return { judged, answers, usageOf, judgeUsage, allCalls }
}

export function scoreArms({ arms, questionsById = null, prices = null, expectedKeys, allowMissing = false }) {
  if (!Array.isArray(expectedKeys) || !expectedKeys.length) throw new Error('计分要给题集（材料里的题号）')
  const expected = new Set(expectedKeys.map(String))
  const sumUsage = (list) => list.reduce((s, u) => {
    const hit = u.prompt_cache_hit_tokens ?? u.prompt_tokens_details?.cached_tokens ?? 0
    s.prompt += u.prompt_tokens ?? 0; s.cached += hit; s.completion += u.completion_tokens ?? 0; s.calls++
    return s
  }, { calls: 0, prompt: 0, cached: 0, completion: 0 })
  const loaded = arms.map((arm) => {
    if (!arm.runs.length) throw new Error(`${arm.name} 没有目录`)
    return arm.runs.map(runLabels)
  })
  // 先查集外题和缺题
  const missing = new Set()
  const missingLines = []
  loaded.forEach((runs, ai) => runs.forEach((r, ri) => {
    const where = `${arms[ai].name} 第 ${ri + 1} 个目录`
    for (const k of [...r.judged.keys(), ...r.answers.keys()]) if (!expected.has(k)) throw new Error(`${where} 有材料之外的题 ${k}`)
    const gone = [...expected].filter((k) => !r.judged.has(k) || !r.answers.has(k))
    for (const k of gone) missing.add(k)
    if (gone.length) missingLines.push(`${where} 缺 ${gone.length} 题（${gone.slice(0, 5).join(', ')}）`)
  }))
  if (missing.size && !allowMissing) throw Object.assign(new Error(`缺题，不计分：${missingLines.join('；')}。确实只想算已有的题，加 --allow-missing`), { exitCode: 3 })
  const keys = [...expected].filter((k) => !missing.has(k)).sort()
  if (!keys.length) throw new Error('没有各目录都有的题')
  const result = { n: keys.length, missing: [...missing].sort(), arms: [] }
  const perQuestion = []
  loaded.forEach((runs, ai) => {
    const arm = arms[ai]
    const avg = new Map(keys.map((k) => [k, runs.reduce((s, r) => s + (r.judged.get(k).label === true ? 1 : 0), 0) / runs.length]))
    perQuestion.push(avg)
    const readerUsage = []
    runs.forEach((r) => { for (const k of keys) { const u = r.usageOf(k); if (!u) throw new Error(`${arm.name} 缺 ${k} 的作答 usage`); readerUsage.push(u) } })
    const score = keys.reduce((s, k) => s + avg.get(k), 0)
    const entry = {
      name: arm.name, n: keys.length, runs: runs.length, score, accuracyPct: score / keys.length * 100,
      unparsed: runs.reduce((s, r) => s + keys.filter((k) => r.judged.get(k).label === null).length, 0),
      truncated: runs.reduce((s, r) => s + keys.filter((k) => r.answers.get(k).finish === 'length').length, 0),
      perRun: runs.map((r, i) => ({ dir: arm.runs[i].label, correct: keys.reduce((s, k) => s + (r.judged.get(k).label === true ? 1 : 0), 0) })),
      meanAnswerPromptTokens: readerUsage.reduce((s, u) => s + (u.prompt_tokens ?? 0), 0) / readerUsage.length,
      usage: { answer: sumUsage(readerUsage), judge: sumUsage(runs.flatMap((r) => r.judgeUsage)) }
    }
    if (prices) entry.estUsd = runs.flatMap((r) => r.allCalls).reduce((s, u) => s + costOf(u, prices), 0)
    if (questionsById) {
      const byType = {}
      for (const k of keys) {
        const q = questionsById.get(k)
        if (!q) throw new Error(`数据里没有题 ${k}`)
        const t = typeOf(q)
        const b = (byType[t] ||= { n: 0, score: 0 })
        b.n++; b.score += avg.get(k)
      }
      for (const b of Object.values(byType)) b.accuracyPct = b.score / b.n * 100
      entry.byType = byType
    }
    result.arms.push(entry)
  })
  if (arms.length === 2) {
    const [a, b] = perQuestion
    const d = keys.map((k) => b.get(k) - a.get(k))
    result.compare = {
      of: `${arms[1].name} − ${arms[0].name}`, diff: result.arms[1].score - result.arms[0].score,
      diffPct: (result.arms[1].score - result.arms[0].score) / keys.length * 100,
      wins: d.filter((x) => x > 0).length, losses: d.filter((x) => x < 0).length, ties: d.filter((x) => x === 0).length
    }
  }
  return result
}
