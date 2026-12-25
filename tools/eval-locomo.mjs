#!/usr/bin/env node
// LoCoMo 会话级召回评测。顶层 JSON 数组按段流式读取，一次只保留一段对话和一个临时库。
// 不联网、不调模型。fusion 是语料内 PPMI 分布向量，不是语义模型。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import * as exp from '../packages/core/lib/self-experience.js'
import { experienceTexts } from './lib/longmemeval-corpus.mjs'
import { evaluateRetrieval } from './lib/longmemeval-metrics.mjs'
import { bm25Ranking, fusionRanking } from './eval-longmemeval.mjs'
import { episodeNumber, locomoIsoDate } from './lib/eval-store-options.mjs'
import { SEARCH_STORE_OPTIONS, episodeDocOf, searchDocRanking } from './lib/eval-search.mjs'
import { isMainModule } from './lib/is-main.mjs'

const RANKERS = new Set(['bm25', 'fusion', 'literal', 'hybrid', 'search'])
const SEARCH_RULE = 'search 每段对话另建一份开了 isoDates、episode 的库；取行、筛行、投影照 searchMemory，用 rankAll 装填之前的组名次（只含正分组），组按 episode 序号（session_N 的 N）对回会话'
export const LOCOMO_K = Object.freeze([1, 3, 5, 10])
export const CATEGORY_NAMES = Object.freeze({ 1: '多跳', 2: '时间', 3: '开放域', 4: '单跳', 5: '对抗' })
const FIXED_WRITE_AT = '2026-01-01T00:00:00.000Z'
const JSON_SPACE = new Set([' ', '\t', '\n', '\r'])
const BACKSLASH = String.fromCharCode(0x5c)

function usage() {
  return `用法：
  node tools/eval-locomo.mjs --data <json> [选项]

选项：
  --rankers bm25,fusion,literal,hybrid   逗号分隔，默认四种；另可选 search（主动查询档装填之前的组名次，
                                         另建一份开了 isoDates、episode 的库）
  --out <json>                         同时写入 JSON 文件
  --json                               stdout 只输出 JSON（进度走 stderr）
  --help                               显示本说明`
}

export function parseArgs(argv) {
  const out = { rankers: ['bm25', 'fusion', 'literal', 'hybrid'], json: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--json') { out.json = true; continue }
    if (arg === '--help') { out.help = true; continue }
    const match = /^--([^=]+)(?:=(.*))?$/.exec(arg)
    if (!match || !['data', 'rankers', 'out'].includes(match[1])) throw new Error(`未知参数：${arg}\n${usage()}`)
    const key = match[1]
    if (key === 'data' && out.data !== undefined) throw new Error('--data 只能指定一次；LoCoMo 只支持一个输入文件')
    const value = match[2] !== undefined ? match[2] : argv[++i]
    if (value === undefined || value.startsWith('--')) throw new Error(`--${key} 缺参数`)
    out[key] = value
  }
  if (out.help) return out
  if (!out.data) throw new Error(`必须给 --data\n${usage()}`)
  if (typeof out.rankers === 'string') out.rankers = [...new Set(out.rankers.split(',').map(x => x.trim()).filter(Boolean))]
  if (!out.rankers.length || out.rankers.some(r => !RANKERS.has(r))) throw new Error('--rankers 只能含 bm25,fusion,literal,hybrid,search')
  return out
}

function fail(file, conversationIndex, field, rule) {
  const where = conversationIndex === null ? file : `${file}：第 ${conversationIndex + 1} 段对话`
  throw new Error(`${where}：${field} ${rule}`)
}

export function validateConversation(value, file = '<input>', conversationIndex = 0) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail(file, conversationIndex, '对话', '必须是对象')
  const conversation = value.conversation
  if (!conversation || typeof conversation !== 'object' || Array.isArray(conversation)) {
    fail(file, conversationIndex, 'conversation', '必须是对象')
  }
  for (const field of ['speaker_a', 'speaker_b']) {
    if (typeof conversation[field] !== 'string' || !conversation[field].trim()) {
      fail(file, conversationIndex, `conversation.${field}`, '必须是非空字符串')
    }
  }
  if (!Array.isArray(value.qa)) fail(file, conversationIndex, 'qa', '必须是数组')
  const sessions = Object.keys(conversation).filter(key => /^session_\d+$/.test(key))
  if (!sessions.length) fail(file, conversationIndex, 'conversation', '至少要有一个 session_N')
  const sessionNumbers = new Map()
  for (const key of sessions) {
    const number = Number(key.slice(8))
    if (!Number.isSafeInteger(number) || number < 1) {
      fail(file, conversationIndex, `conversation.${key}`, '会话编号必须是正的安全整数')
    }
    if (sessionNumbers.has(number)) {
      fail(file, conversationIndex, `conversation.${key}`, `会话编号 ${number} 数值重复（另一个键是 ${sessionNumbers.get(number)}）`)
    }
    if (key !== `session_${number}`) {
      fail(file, conversationIndex, `conversation.${key}`, `文档键必须使用规范形式 session_${number}`)
    }
    sessionNumbers.set(number, key)
    const turns = conversation[key]
    if (!Array.isArray(turns)) fail(file, conversationIndex, `conversation.${key}`, '必须是轮次数组')
    const date = conversation[`${key}_date_time`]
    if (typeof date !== 'string' || !date.trim()) {
      fail(file, conversationIndex, `conversation.${key}_date_time`, '必须是非空字符串')
    }
    turns.forEach((turn, turnIndex) => {
      const at = `conversation.${key}[${turnIndex}]`
      if (!turn || typeof turn !== 'object' || Array.isArray(turn)) fail(file, conversationIndex, at, '必须是对象')
      if (typeof turn.speaker !== 'string' || !turn.speaker.trim()) fail(file, conversationIndex, `${at}.speaker`, '必须是非空字符串')
      if (typeof turn.text !== 'string') fail(file, conversationIndex, `${at}.text`, '必须是字符串')
      if (!((typeof turn.dia_id === 'string' && turn.dia_id.trim()) ||
        (typeof turn.dia_id === 'number' && Number.isFinite(turn.dia_id)))) {
        fail(file, conversationIndex, `${at}.dia_id`, '必须是非空字符串或有限数字')
      }
    })
  }
  value.qa.forEach((question, questionIndex) => {
    const at = `qa[${questionIndex}]`
    if (!question || typeof question !== 'object' || Array.isArray(question)) fail(file, conversationIndex, at, '必须是对象')
    if (typeof question.question !== 'string' || !question.question.trim()) {
      fail(file, conversationIndex, `${at}.question`, '必须是非空字符串')
    }
    if (!Number.isInteger(question.category) || question.category < 1 || question.category > 5) {
      fail(file, conversationIndex, `${at}.category`, '必须是 1 到 5 的整数')
    }
    if (!Array.isArray(question.evidence) || question.evidence.some(item => typeof item !== 'string')) {
      fail(file, conversationIndex, `${at}.evidence`, '必须是字符串数组')
    }
  })
}

// 只解析顶层数组里的对象元素。字符串、嵌套数组和括号按 JSON 词法跟踪；
// 不先把整个文件读成字符串，也不在内存里累计全部对话。
async function* arrayObjects(input, file) {
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let state = 'before'
  let pieces = null
  let depth = 0
  let inString = false
  let escaped = false
  let count = 0

  function* consume(chunk) {
    let start = pieces ? 0 : -1
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i]
      if (pieces) {
        if (inString) {
          if (escaped) escaped = false
          else if (c === BACKSLASH) escaped = true
          else if (c === '"') inString = false
          continue
        }
        if (c === '"') inString = true
        else if (c === '{' || c === '[') depth++
        else if (c === '}' || c === ']') {
          depth--
          if (depth === 0) {
            pieces.push(chunk.slice(start, i + 1))
            const text = pieces.join('')
            pieces = null
            start = -1
            state = 'item'
            let value
            try { value = JSON.parse(text) } catch (error) {
              throw new Error(`${file}：第 ${count + 1} 段对话 JSON 解析失败：${error.message}`)
            }
            count++
            yield value
          }
        }
        continue
      }
      if (JSON_SPACE.has(c)) continue
      if (state === 'before') {
        if (c === '[') { state = 'first'; continue }
        throw new Error(`${file}：顶层必须是 JSON 数组`)
      }
      if (state === 'first' || state === 'comma') {
        if (c === '{') { pieces = []; start = i; depth = 1; inString = false; escaped = false; continue }
        if (c === ']' && state === 'first') { state = 'done'; continue }
        throw new Error(`${file}：${state === 'first' ? '第一个元素' : '逗号后的元素'}必须是对话对象`)
      }
      if (state === 'item') {
        if (c === ',') { state = 'comma'; continue }
        if (c === ']') { state = 'done'; continue }
        throw new Error(`${file}：第 ${count} 段对话之后只能出现逗号或数组结尾`)
      }
      throw new Error(`${file}：顶层数组结束后还有多余内容`)
    }
    if (pieces && start >= 0) pieces.push(chunk.slice(start))
  }

  for await (const buffer of input) {
    let text
    try { text = decoder.decode(buffer, { stream: true }) } catch {
      throw new Error(`${file}：输入不是合法的 UTF-8`)
    }
    yield* consume(text)
  }
  let tail
  try { tail = decoder.decode() } catch { throw new Error(`${file}：输入不是合法的 UTF-8`) }
  yield* consume(tail)
  if (state !== 'done') throw new Error(`${file}：JSON 文件不完整，停在第 ${count + 1} 段对话附近`)
}

async function closeInput(input) {
  if (!input || input.closed) return
  const closed = once(input, 'close').catch(() => {})
  input.destroy()
  await closed
}

export async function* readLocomo(file) {
  const input = fs.createReadStream(file, { highWaterMark: 1 << 20 })
  let index = 0
  try {
    for await (const conversation of arrayObjects(input, file)) {
      validateConversation(conversation, file, index)
      yield { conversation, conversationIndex: index }
      index++
    }
  } finally {
    // 提前 break 或解析失败都等到句柄真正关闭；Windows + Node 20 随后才能可靠删目录。
    await closeInput(input)
  }
}

export function buildCorpus(conversation) {
  const source = conversation.conversation
  const docs = Object.keys(source).filter(key => /^session_\d+$/.test(key))
    .sort((a, b) => Number(a.slice(8)) - Number(b.slice(8)))
    .map(id => {
      const turns = source[id]
      const lines = turns.map(turn => `${turn.speaker}: ${turn.text}`)
      const text = lines.join('\n')
      return {
        id,
        number: Number(id.slice(8)),
        date: source[`${id}_date_time`],
        text,
        turnCount: turns.length,
        // 复用 A1 的 2000 code unit 分段；把完整会话作为一项，避免把轮间换行改成空格。
        userTurns: [{ content: text }]
      }
    })
  return { docs }
}

export function parseEvidence(evidence, docs) {
  const byNumber = new Map(docs.map(doc => [doc.number, doc]))
  const correctDocs = []
  const issues = []
  for (const item of evidence) {
    const match = /^D(\d+):(\d+)$/.exec(item)
    if (!match) {
      issues.push({ type: 'malformed' })
      continue
    }
    const sessionNumber = Number(match[1])
    const turnNumber = Number(match[2])
    if (!Number.isSafeInteger(sessionNumber) || sessionNumber < 1 ||
      !Number.isSafeInteger(turnNumber) || turnNumber < 1) {
      issues.push({ type: 'malformed' })
      continue
    }
    const doc = byNumber.get(sessionNumber)
    if (!doc) {
      issues.push({ type: 'unknownSession' })
      continue
    }
    correctDocs.push(doc.id)
    // 官方会话召回只使用会话号。轮次越界要报告，但不丢弃可确定的正确会话。
    if (turnNumber > doc.turnCount) issues.push({ type: 'turnOutOfRange' })
  }
  return { correctDocs: [...new Set(correctDocs)], issues }
}

// 会话的 episode 序号用 session_N 的 N：写库和 search 对回会话用同一个取法
const sessionNumberOf = doc => doc.number ?? Number(String(doc.id).slice(8))

export function writeConversationStore(docs, dir, opts = {}) {
  const memoryDir = path.join(dir, 'memory')
  // 包括空会话在内，先验完所有日期和编号再写第一条；label 由调用方提供对话定位。
  const isoDates = opts.isoDates ? docs.map((doc, index) => {
    const value = locomoIsoDate(doc.date)
    if (value === null) throw new Error(`${opts.label || '对话'} 会话下标 ${index} 日期无效`)
    return value
  }) : null
  const episodes = opts.episode ? docs.map((doc, index) => {
    const value = episodeNumber(sessionNumberOf(doc))
    if (value === null) throw new Error(`${opts.label || '对话'} 会话下标 ${index} 会话编号无效`)
    return value
  }) : null
  const idToDoc = new Map()
  let experiences = 0
  let writeAt = 0
  const NativeDate = globalThis.Date
  const fixed = NativeDate.parse(FIXED_WRITE_AT)
  class FixedDate extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [writeAt])) }
    static now() { return writeAt }
  }
  globalThis.Date = FixedDate
  try {
    for (const [docIndex, doc] of docs.entries()) {
      for (const text of experienceTexts(doc)) {
        writeAt = fixed + experiences
        const row = exp.addExperience(memoryDir, {
          text,
          source: 'locomo',
          state: { at: isoDates ? isoDates[docIndex] : doc.date,
            ...(episodes ? { episode: episodes[docIndex] } : {}) }
        })
        if (idToDoc.has(row.id)) throw new Error(`经历 ID 重复：${row.id}`)
        idToDoc.set(row.id, docIndex)
        experiences++
      }
    }
  } finally {
    globalThis.Date = NativeDate
  }
  return { memoryDir, idToDoc, experiences }
}

export function recallRanking(question, store, ranker) {
  if (!store.experiences) return []
  const options = { limit: store.experiences }
  if (ranker === 'hybrid') options.ranker = 'hybrid'
  const hits = exp.recall(store.memoryDir, question, options)
  const seen = new Set()
  const ranking = []
  for (const hit of hits) {
    const index = store.idToDoc.get(hit.id)
    if (index === undefined) throw new Error(`召回了未知经历 id：${hit.id}`)
    if (!seen.has(index)) {
      seen.add(index)
      ranking.push(index)
    }
  }
  return ranking
}

// search：store 必须用 SEARCH_STORE_OPTIONS 写（开 episode）。组按 episode 序号（session_N 的 N）对回会话下标
export function searchRanking(question, docs, store) {
  if (!store.experiences) return []
  const episodeToDoc = new Map(docs.map((doc, index) => [episodeNumber(sessionNumberOf(doc)), index]))
  return searchDocRanking(store.memoryDir, question, episodeDocOf(episodeToDoc, store.idToDoc))
}

function emptyMetrics() {
  return Object.fromEntries(LOCOMO_K.flatMap(k => [
    [`recall_any@${k}`, 0], [`recall_all@${k}`, 0], [`ndcg_any@${k}`, 0]
  ]))
}

function newMetricBucket() { return { n: 0, sums: emptyMetrics() } }
function newRankerAccumulator() {
  return {
    metrics: { ...newMetricBucket(), byType: new Map() },
    answerableEmpty: { n: 0, empty: 0, byType: new Map() },
    firstWrong: { n: 0, wrong: 0, byType: new Map() },
    adversarialEmpty: { n: 0, empty: 0 },
    adversarialFirstEvidence: { n: 0, hit: 0 }
  }
}

function addToMap(map, key) {
  if (!map.has(key)) map.set(key, { n: 0, empty: 0, wrong: 0 })
  return map.get(key)
}

export function metricAtK(ranking, correctDocs, corpusIds) {
  const result = {}
  for (const k of LOCOMO_K) Object.assign(result, evaluateRetrieval(ranking, correctDocs, corpusIds, k))
  return result
}

function addMetrics(accumulator, category, values) {
  accumulator.n++
  let bucket = accumulator.byType.get(category)
  if (!bucket) { bucket = newMetricBucket(); accumulator.byType.set(category, bucket) }
  bucket.n++
  for (const key of Object.keys(accumulator.sums)) {
    accumulator.sums[key] += values[key]
    bucket.sums[key] += values[key]
  }
}

function finalizeMetricBucket(bucket) {
  const out = { n: bucket.n }
  for (const [key, sum] of Object.entries(bucket.sums)) out[key] = bucket.n ? sum / bucket.n : null
  return out
}

function finalizeMetrics(accumulator) {
  return {
    ...finalizeMetricBucket(accumulator),
    byType: Object.fromEntries([...accumulator.byType.entries()].sort(([a], [b]) => a - b)
      .map(([category, bucket]) => [category, finalizeMetricBucket(bucket)]))
  }
}

function finalizeRate(bucket, countKey = 'empty') {
  return { n: bucket.n, [countKey]: bucket[countKey], rate: bucket.n ? bucket[countKey] / bucket.n : null }
}

function finalizeGrouped(bucket, countKey) {
  return {
    ...finalizeRate(bucket, countKey),
    byType: Object.fromEntries([...bucket.byType.entries()].sort(([a], [b]) => a - b)
      .map(([category, value]) => [category, finalizeRate(value, countKey)]))
  }
}

function newEvidenceStats() {
  return {
    entries: 0,
    validSessionEntries: 0,
    malformed: 0,
    unknownSession: 0,
    turnOutOfRange: 0,
    affectedQuestions: 0,
    noEvidenceQuestions: 0,
    noValidSessionQuestions: 0,
    byCategory: Object.create(null)
  }
}

function evidenceCategory(stats, category) {
  return stats.byCategory[category] ||= {
    questions: 0, entries: 0, validSessionEntries: 0, malformed: 0,
    unknownSession: 0, turnOutOfRange: 0, affectedQuestions: 0,
    noEvidenceQuestions: 0, noValidSessionQuestions: 0
  }
}

function countEvidence(stats, category, evidence, parsed) {
  const bucket = evidenceCategory(stats, category)
  bucket.questions++
  stats.entries += evidence.length
  bucket.entries += evidence.length
  if (!evidence.length) { stats.noEvidenceQuestions++; bucket.noEvidenceQuestions++ }
  if (!parsed.correctDocs.length) { stats.noValidSessionQuestions++; bucket.noValidSessionQuestions++ }
  const valid = evidence.length - parsed.issues.filter(x => x.type === 'malformed' || x.type === 'unknownSession').length
  stats.validSessionEntries += valid
  bucket.validSessionEntries += valid
  if (parsed.issues.length) { stats.affectedQuestions++; bucket.affectedQuestions++ }
  for (const issue of parsed.issues) {
    stats[issue.type]++
    bucket[issue.type]++
  }
}

function finalizeEvidence(stats) {
  return { ...stats, byCategory: Object.fromEntries(Object.entries(stats.byCategory).sort(([a], [b]) => a - b)) }
}

function assertDistinctInputOutput(data, out) {
  if (!out) return
  const resolvedOut = path.resolve(out)
  const samePath = process.platform === 'win32'
    ? data.toLowerCase() === resolvedOut.toLowerCase()
    : data === resolvedOut
  let sameFile = samePath
  if (!sameFile && fs.existsSync(resolvedOut)) {
    sameFile = fs.realpathSync(data) === fs.realpathSync(resolvedOut)
    if (!sameFile) {
      const a = fs.statSync(data)
      const b = fs.statSync(resolvedOut)
      sameFile = a.dev === b.dev && a.ino === b.ino
    }
  }
  if (sameFile) throw new Error('--out 不能覆盖 --data 输入文件')
}

async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) { console.log(usage()); return }
  const data = path.resolve(args.data)
  assertDistinctInputOutput(data, args.out)
  const started = performance.now()
  process.env.THEN_LATER_TOKEN_CACHE_MAX = '0'
  const dataInfo = { path: path.basename(data), bytes: fs.statSync(data).size, sha256: await sha256(data) }
  const accumulators = Object.fromEntries(args.rankers.map(ranker => [ranker, newRankerAccumulator()]))
  const rankerMs = Object.fromEntries(args.rankers.map(ranker => [ranker, 0]))
  const evidence = newEvidenceStats()
  const questionsByCategory = Object.create(null)
  let conversationCount = 0
  let sessionCount = 0
  let turnCount = 0
  let experienceCount = 0
  let splitSessionCount = 0
  let questionCount = 0
  let excludedNoCorrect = 0
  let peakRss = process.memoryUsage().rss

  for await (const { conversation, conversationIndex } of readLocomo(data)) {
    conversationCount++
    const corpus = buildCorpus(conversation)
    sessionCount += corpus.docs.length
    turnCount += corpus.docs.reduce((sum, doc) => sum + doc.turnCount, 0)
    splitSessionCount += corpus.docs.filter(doc => experienceTexts(doc).length > 1).length
    const needsStore = args.rankers.some(r => r === 'literal' || r === 'hybrid')
    const needsSearchStore = args.rankers.includes('search')
    const dir = needsStore || needsSearchStore ? fs.mkdtempSync(path.join(os.tmpdir(), 'whale-locomo-')) : null
    try {
      const label = `conversation ${conversationIndex + 1}`
      const store = needsStore ? writeConversationStore(corpus.docs, dir, { label }) : null
      // search 另写一份开了 isoDates、episode 的库；literal/hybrid 仍用上面那份，结果不受影响
      const searchStore = needsSearchStore ? writeConversationStore(corpus.docs, path.join(dir, 'search'), { ...SEARCH_STORE_OPTIONS, label }) : null
      // 两份库切分相同、经历条数相同，只记一次
      if (store) experienceCount += store.experiences
      else if (searchStore) experienceCount += searchStore.experiences
      for (const [questionIndex, question] of conversation.qa.entries()) {
        questionCount++
        const category = question.category
        questionsByCategory[category] = (questionsByCategory[category] || 0) + 1
        const parsed = parseEvidence(question.evidence, corpus.docs)
        countEvidence(evidence, category, question.evidence, parsed)
        if (category !== 5 && !parsed.correctDocs.length) excludedNoCorrect++
        for (const ranker of args.rankers) {
          const rankerStarted = performance.now()
          const ranking = ranker === 'bm25' ? bm25Ranking(corpus.docs, question.question)
            : ranker === 'fusion' ? await fusionRanking(corpus.docs, question.question)
              : ranker === 'search' ? searchRanking(question.question, corpus.docs, searchStore)
                : recallRanking(question.question, store, ranker)
          rankerMs[ranker] += performance.now() - rankerStarted
          const accumulator = accumulators[ranker]
          if (category === 5) {
            accumulator.adversarialEmpty.n++
            if (!ranking.length) accumulator.adversarialEmpty.empty++
            else {
              accumulator.adversarialFirstEvidence.n++
              if (parsed.correctDocs.includes(corpus.docs[ranking[0]].id)) accumulator.adversarialFirstEvidence.hit++
            }
            continue
          }
          const empty = accumulator.answerableEmpty
          const emptyType = addToMap(empty.byType, category)
          empty.n++
          emptyType.n++
          if (!ranking.length) { empty.empty++; emptyType.empty++ }
          if (ranking.length) {
            const wrong = !parsed.correctDocs.includes(corpus.docs[ranking[0]].id)
            const first = accumulator.firstWrong
            const firstType = addToMap(first.byType, category)
            first.n++
            firstType.n++
            if (wrong) { first.wrong++; firstType.wrong++ }
          }
          if (parsed.correctDocs.length) {
            addMetrics(accumulator.metrics, category,
              metricAtK(ranking, parsed.correctDocs, corpus.docs.map(doc => doc.id)))
          }
        }
      }
    } catch (error) {
      error.message = `${data}：第 ${conversationIndex + 1} 段对话评测失败：${error.message}`
      throw error
    } finally {
      if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    }
    peakRss = Math.max(peakRss, process.memoryUsage().rss)
    console.error(`进度 ${conversationCount} 段对话 · ${questionCount} 题 · ${((performance.now() - started) / 1000).toFixed(1)} 秒 · rss ${(process.memoryUsage().rss / 1048576).toFixed(1)} MiB`)
  }

  peakRss = Math.max(peakRss, process.memoryUsage().rss)
  const result = {
    tool: 'eval-locomo',
    granularity: 'session',
    data: dataInfo,
    config: {
      rankers: args.rankers,
      k: LOCOMO_K,
      categoryNames: CATEGORY_NAMES,
      writeClock: FIXED_WRITE_AT,
      writeClockRule: '每段对话从 writeClock 开始，每写入一条经历递增 1 ms；写入后立即恢复原 Date',
      sampling: null,
      ...(args.rankers.includes('search') ? { searchRule: SEARCH_RULE } : {})
    },
    conversations: {
      selected: conversationCount,
      sessions: sessionCount,
      turns: turnCount,
      splitSessions: splitSessionCount,
      experiences: experienceCount
    },
    questions: {
      selected: questionCount,
      selectedByCategory: Object.fromEntries(Object.entries(questionsByCategory).sort(([a], [b]) => a - b)),
      excludedAnswerableNoCorrectEvidence: excludedNoCorrect,
      metricDenominator: questionCount - (questionsByCategory[5] || 0) - excludedNoCorrect
    },
    evidence: finalizeEvidence(evidence),
    rankers: Object.fromEntries(args.rankers.map(ranker => {
      const accumulator = accumulators[ranker]
      return [ranker, {
        ...finalizeMetrics(accumulator.metrics),
        emptyReturn: {
          answerable: finalizeGrouped(accumulator.answerableEmpty, 'empty'),
          adversarial: finalizeRate(accumulator.adversarialEmpty, 'empty')
        },
        firstWrong: finalizeGrouped(accumulator.firstWrong, 'wrong'),
        adversarialFirstEvidence: finalizeRate(accumulator.adversarialFirstEvidence, 'hit'),
        recallMs: Math.round(rankerMs[ranker])
      }]
    })),
    runtime: {
      totalMs: Math.round(performance.now() - started),
      peakRssBytes: peakRss,
      node: process.version,
      platform: process.platform
    }
  }
  const serialized = JSON.stringify(result, null, 2) + '\n'
  if (args.out) {
    const out = path.resolve(args.out)
    fs.mkdirSync(path.dirname(out), { recursive: true })
    fs.writeFileSync(out, serialized, 'utf8')
  }
  if (args.json) console.log(serialized.trimEnd())
  else {
    console.log(`LoCoMo：${conversationCount} 段对话，${questionCount} 题；1–4 类指标 n=${result.questions.metricDenominator}，无有效证据排除 ${excludedNoCorrect}`)
    const number = value => value === null ? 'N/A' : value.toFixed(6)
    for (const ranker of args.rankers) {
      const metrics = result.rankers[ranker]
      const adversarial = metrics.emptyReturn.adversarial
      console.log(`${ranker.padEnd(7)} recall_any@5=${number(metrics['recall_any@5'])}  recall_all@10=${number(metrics['recall_all@10'])}  第5类空返回=${adversarial.empty}/${adversarial.n} (${number(adversarial.rate)})`)
    }
    console.log(`总用时 ${(result.runtime.totalMs / 1000).toFixed(1)} 秒，内存峰值 ${(peakRss / 1048576).toFixed(1)} MiB`)
  }
}

const invoked = isMainModule(import.meta.url)
if (invoked) main().catch(error => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
