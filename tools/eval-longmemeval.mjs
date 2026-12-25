#!/usr/bin/env node
// LongMemEval 会话级召回评测。逐行读 JSONL；一次只保留一题的完整语料。
// 不联网、不调模型。fusion 是语料内 PPMI 分布向量，不是语义模型。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { once } from 'node:events'
import { createHash } from 'node:crypto'
import * as exp from '../packages/core/lib/self-experience.js'
import { buildIndex, bm25Scores, tokensOf, variantsOf } from '../packages/core/lib/hybrid-recall.js'
import { corpusEmbedder } from '../packages/core/lib/context-vectors.js'
import { buildCorpus, experienceTexts, isAbstention } from './lib/longmemeval-corpus.mjs'
import { beforeImaginedLabel } from '../packages/core/lib/event-evidence.js'
import { LONGMEMEVAL_K, addMetrics, createMetricAccumulator, evaluateRetrieval, finalizeMetrics } from './lib/longmemeval-metrics.mjs'
import { episodeNumber, longmemevalIsoDate } from './lib/eval-store-options.mjs'
import { SEARCH_STORE_OPTIONS, episodeDocOf, searchDocRanking } from './lib/eval-search.mjs'
import { isMainModule } from './lib/is-main.mjs'

const RANKERS = new Set(['bm25', 'fusion', 'literal', 'hybrid', 'search'])
// 只返回正分结果、会空手而归的排序：另报空返回和首位错
const EMPTY_RANKERS = new Set(['literal', 'hybrid', 'search'])
const SPLITS = new Set(['dev', 'holdout', 'all'])
const MAIN_KEYS = ['recall_all@5', 'ndcg_any@5', 'recall_all@10', 'ndcg_any@10']
const FIXED_WRITE_AT = '2026-01-01T00:00:00.000Z'
const SEARCH_RULE = 'search 每题另建一份开了 isoDates、episode 的库；取行、筛行、投影照 searchMemory，用 rankAll 装填之前的组名次（只含正分组），组按 episode 序号对回会话下标'

function usage() {
  return `用法：
  node tools/eval-longmemeval.mjs --data <jsonl> [选项]

选项：
  --rankers bm25,fusion,literal,hybrid   逗号分隔，默认四种；另可选 search（主动查询档装填之前的组名次，
                                         另建一份开了 isoDates、episode 的库）
  --limit N                            只评测目标分组里的前 N 题；输入 SHA-256 仍按完整文件计算
  --sample N --seed S                  先按 split 过滤，再按 question_type 轮流抽 N 题，seed 默认 1217
  --split dev|holdout|all               sha256(question_id) 首位 0–7 / 8–f / 全部，默认 all
  --out <json>                         同时写入 JSON 文件
  --json                               stdout 只输出 JSON（进度走 stderr）
  --help                               显示本说明`
}

function parseArgs(argv) {
  const out = { rankers: ['bm25', 'fusion', 'literal', 'hybrid'], seed: '1217', split: 'all', json: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--json') { out.json = true; continue }
    if (arg === '--help') { out.help = true; continue }
    const match = /^--([^=]+)(?:=(.*))?$/.exec(arg)
    if (!match || !['data', 'rankers', 'limit', 'sample', 'seed', 'out', 'split'].includes(match[1])) {
      throw new Error(`未知参数：${arg}\n${usage()}`)
    }
    const key = match[1]
    if (key === 'data' && out.data !== undefined) throw new Error('--data 只能指定一次；LongMemEval 只支持一个输入文件')
    const value = match[2] !== undefined ? match[2] : argv[++i]
    if (value === undefined || value.startsWith('--')) throw new Error(`--${key} 缺参数`)
    out[key] = value
  }
  if (out.help) return out
  if (!out.data) throw new Error(`必须给 --data\n${usage()}`)
  if (!SPLITS.has(out.split)) throw new Error('--split 只能是 dev、holdout 或 all')
  if (typeof out.rankers === 'string') out.rankers = [...new Set(out.rankers.split(',').map(x => x.trim()).filter(Boolean))]
  if (!out.rankers.length || out.rankers.some(r => !RANKERS.has(r))) throw new Error('--rankers 只能含 bm25,fusion,literal,hybrid,search')
  for (const key of ['limit', 'sample']) {
    if (out[key] === undefined) continue
    const n = Number(out[key])
    if (!Number.isSafeInteger(n) || n < 1) throw new Error(`--${key} 必须是正整数`)
    out[key] = n
  }
  if (out.limit !== undefined && out.sample !== undefined) throw new Error('--limit 与 --sample 不能同时用')
  return out
}

function validateQuestion(question, file, lineNumber) {
  const availableId = question && (typeof question.question_id === 'string' || typeof question.question_id === 'number')
    ? String(question.question_id) : '未知'
  const fail = (field, rule) => {
    throw new Error(`${file}:${lineNumber} 题目 ID ${availableId}：${field} ${rule}`)
  }
  const id = question?.question_id
  if (!((typeof id === 'string' && id.trim()) || (typeof id === 'number' && Number.isFinite(id)))) {
    fail('question_id', '必须存在，且是非空字符串或有限数字')
  }
  if (typeof question?.question_type !== 'string' || !question.question_type.trim()) {
    fail('question_type', '必须是非空字符串')
  }
  if (typeof question?.question !== 'string' || !question.question.trim()) {
    fail('question', '必须是非空字符串')
  }
  // has_answer 决定哪篇会话算正确文档。官方数据里有的轮次不带这个字段，可以缺；
  // 但带了就必须是布尔值，否则 "true" 这样的字符串会悄悄把正确文档变成 noans。
  const sessions = Array.isArray(question.haystack_sessions) ? question.haystack_sessions : []
  sessions.forEach((turns, i) => {
    if (!Array.isArray(turns)) return
    turns.forEach((turn, j) => {
      if (turn && typeof turn === 'object' && 'has_answer' in turn && typeof turn.has_answer !== 'boolean') {
        fail(`haystack_sessions[${i}][${j}].has_answer`, '如果提供，必须是 true 或 false')
      }
    })
  })
}

export async function* readJsonl(file, shouldRead = () => true) {
  const input = fs.createReadStream(file, { encoding: 'utf8' })
  const rl = readline.createInterface({ input, crlfDelay: Infinity })
  const lines = rl[Symbol.asyncIterator]()
  let lineNumber = 0
  try {
    while (shouldRead()) {
      // 先问调用方是否还要，再取下一行；--limit 1 不会解析第 2 行。
      const { value: line, done } = await lines.next()
      if (done) break
      lineNumber++
      if (!line.trim()) continue
      let question
      try { question = JSON.parse(line) }
      catch (error) { throw new Error(`${file}:${lineNumber} JSON 解析失败：${error.message}`) }
      // 所有分组、抽样和评测都经过这里，先统一拒绝缺字段的输入。
      validateQuestion(question, file, lineNumber)
      yield { lineNumber, question }
    }
  } finally {
    rl.close()
    // 等文件句柄真正关掉再返回：Windows 上句柄没放开时，调用方紧接着删目录会失败（ENOTEMPTY）
    if (!input.closed) {
      const closed = once(input, 'close').catch(() => {})
      input.destroy()
      await closed
    }
  }
}

export function splitOf(questionId) {
  const first = createHash('sha256').update(String(questionId)).digest('hex')[0]
  return Number.parseInt(first, 16) < 8 ? 'dev' : 'holdout'
}

function assertDistinctInputOutput(data, out) {
  if (!out) return
  const resolvedOut = path.resolve(out)
  const samePath = process.platform === 'win32'
    ? data.toLowerCase() === resolvedOut.toLowerCase()
    : data === resolvedOut
  let sameFile = samePath
  if (!sameFile && fs.existsSync(resolvedOut)) {
    // realpath 处理符号链接；dev/ino 再兜住硬链接。两边此时都必须可读。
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

function sampleQuestions(metadata, n, seed) {
  const groups = new Map()
  for (const item of metadata) {
    if (!groups.has(item.questionType)) groups.set(item.questionType, [])
    groups.get(item.questionType).push(item)
  }
  // 哈希只用于确定性排序。各题型轮流取一题；某型耗尽后由剩余题型继续补足，
  // 所以小题型先耗尽时，最终各型数量可能相差超过 1。
  const pools = [...groups.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([type, items]) => ({
    type,
    items: items.map(item => ({ item, key: createHash('sha256').update(`${seed}\0${item.questionId}\0${item.lineNumber}`).digest('hex') }))
      .sort((a, b) => a.key.localeCompare(b.key) || a.item.lineNumber - b.item.lineNumber).map(x => x.item)
  }))
  const selected = []
  while (selected.length < Math.min(n, metadata.length)) {
    let advanced = false
    for (const pool of pools) {
      if (!pool.items.length) continue
      selected.push(pool.items.shift())
      advanced = true
      if (selected.length === n) break
    }
    if (!advanced) break
  }
  selected.sort((a, b) => a.lineNumber - b.lineNumber)
  return selected
}

function stableOrder(scores, positiveOnly = false) {
  return scores.map((score, index) => ({ score, index }))
    .filter(x => !positiveOnly || x.score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(x => x.index)
}

export function bm25Ranking(docs, query) {
  const index = buildIndex(docs.map(doc => doc.text))
  const scores = bm25Scores(index, tokensOf(variantsOf(query).join(' ')))
  return stableOrder(scores)
}

function normalize(vector) {
  const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0))
  return norm ? vector.map(value => value / norm) : vector
}

export async function fusionRanking(docs, query) {
  const texts = docs.map(doc => doc.text)
  const lexical = stableOrder(bm25Scores(buildIndex(texts), tokensOf(variantsOf(query).join(' '))), true)
  // 与 dual-recall.js 相同：corpusEmbedder 由当前可见语料构造，向量点积算相似度。
  const embed = corpusEmbedder(texts)
  const q = normalize((await embed([query]))[0])
  const vectors = await embed(texts)
  const similarities = vectors.map(vector => {
    const unit = normalize(vector)
    if (unit.length !== q.length) throw new Error('语料向量维度发生变化')
    return unit.reduce((sum, value, i) => sum + value * q[i], 0)
  })
  const dense = stableOrder(similarities, true)
  const rrf = new Map()
  for (const order of [lexical, dense]) {
    order.forEach((index, rank) => rrf.set(index, (rrf.get(index) || 0) + 1 / (61 + rank)))
  }
  // 两个通道都为 0 的文档也保留在完整排序里；所有同分都按语料原顺序。
  return docs.map((_, index) => ({ index, score: rrf.get(index) || 0 }))
    .sort((a, b) => b.score - a.score || a.index - b.index).map(x => x.index)
}

function bothTurnPlan(question, docs) {
  const sessions = question.haystack_sessions
  if (!Array.isArray(sessions) || sessions.length !== docs.length || sessions.some(turns => !Array.isArray(turns))) {
    throw new Error(`题目 ${question.question_id} 的 haystack_sessions 缺失、长度不一致或含有非数组会话`)
  }
  // 先把整题切完并验完轮号，再开始写。空轮和未知角色也占原始轮号。
  return sessions.map((turns, docIndex) => {
    const entries = []
    for (const [turnIndex, turn] of turns.entries()) {
      if (turnIndex > 999) {
        throw new Error(`题目 ${question.question_id} 会话下标 ${docIndex} 轮次下标 ${turnIndex} 轮号无效`)
      }
      const speaker = turn?.role
      if (speaker !== 'user' && speaker !== 'assistant') continue
      // 想象标签先在整轮上截断，再沿用原来的单轮 2000 code unit 切法。
      const text = beforeImaginedLabel(turn.content)
      for (const chunk of experienceTexts({ text, userTurns: [{ content: text }] })) {
        entries.push({ text: chunk, speaker, turn: `t${String(turnIndex).padStart(3, '0')}` })
      }
    }
    return entries
  })
}

export function writeQuestionStore(question, docs, dir, opts = {}) {
  const memoryDir = path.join(dir, 'memory')
  const turns = opts.turns === undefined ? 'user' : opts.turns
  if (turns !== 'user' && turns !== 'both') throw new Error(`题目 ${question.question_id} 的 turns 只能是 user 或 both`)
  if (turns === 'both' && opts.episode !== true) throw new Error(`题目 ${question.question_id} 的 turns=both 必须同时开启 episode`)
  // 包括空会话在内，先验完所有日期和编号再写第一条；错误只带题号和会话下标。
  // buildCorpus 会把日期 String(...)，开启开关时必须回到原始数组检查元素类型。
  const rawDates = Array.isArray(question.haystack_dates) ? question.haystack_dates : docs.map(doc => doc.date)
  const isoDates = opts.isoDates ? rawDates.map((rawDate, index) => {
    const value = longmemevalIsoDate(rawDate)
    if (value === null) throw new Error(`题目 ${question.question_id} 会话下标 ${index} 日期无效`)
    return value
  }) : null
  const episodes = opts.episode ? docs.map((doc, index) => {
    const value = episodeNumber(index)
    if (value === null) throw new Error(`题目 ${question.question_id} 会话下标 ${index} 会话编号无效`)
    return value
  }) : null
  const bothPlan = turns === 'both' ? bothTurnPlan(question, docs) : null
  const idToDoc = new Map()
  let experiences = 0
  let writeAt = 0
  // core 的公开写入接口使用 new Date()。每题从固定基准开始，每条经历递增 1 ms。
  // 时间前缀因此各不相同，同分排序稳定；Math.random 后缀相同也不会撞 ID。
  const NativeDate = globalThis.Date
  const fixed = NativeDate.parse(FIXED_WRITE_AT)
  class FixedDate extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [writeAt])) }
    static now() { return writeAt }
  }
  globalThis.Date = FixedDate
  try {
    for (const [docIndex, doc] of docs.entries()) {
      if (bothPlan) {
        let previousId = null
        for (const entry of bothPlan[docIndex]) {
          writeAt = fixed + experiences
          const row = exp.addExperience(memoryDir, {
            text: entry.text,
            source: 'longmemeval',
            refs: previousId ? [previousId] : [],
            state: { at: isoDates ? isoDates[docIndex] : doc.date,
              episode: episodes[docIndex], speaker: entry.speaker, turn: entry.turn }
          })
          if (idToDoc.has(row.id)) throw new Error(`经历 ID 重复：${row.id}`)
          idToDoc.set(row.id, docIndex)
          previousId = row.id
          experiences++
        }
        continue
      }
      // 默认和 turns=user 保持旧路径，连输入形状和写入顺序都不变。
      for (const text of experienceTexts(doc)) {
        writeAt = fixed + experiences
        const row = exp.addExperience(memoryDir, {
          text,
          source: 'longmemeval',
          // 公开写入接口不接受顶层 at/day；不开开关时原始 haystack 日期照旧。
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

export function recallRanking(question, docs, store, ranker) {
  if (!store.experiences) return []
  const options = { limit: store.experiences }
  if (ranker === 'hybrid') options.ranker = 'hybrid'
  // literal 故意不设置 ranker 字段，走用户实际拿到的默认召回。
  const hits = exp.recall(store.memoryDir, question.question, options)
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

// search：store 必须用 SEARCH_STORE_OPTIONS 写（开 episode）。组按 episode 序号对回会话下标，
// 序号就是 haystack 下标（空会话也占号），不靠会被改成 noans 的会话 id
export function searchRanking(question, docs, store) {
  if (!store.experiences) return []
  const episodeToDoc = new Map(docs.map((_, index) => [episodeNumber(index), index]))
  return searchDocRanking(store.memoryDir, question.question, episodeDocOf(episodeToDoc, store.idToDoc))
}

function emptyReturnStats() {
  return { nonAbstention: { n: 0, empty: 0 }, abstention: { n: 0, empty: 0 } }
}

function finalizeEmptyReturn(stats) {
  const finish = x => ({ ...x, emptyRate: x.n ? x.empty / x.n : null })
  return { nonAbstention: finish(stats.nonAbstention), abstention: finish(stats.abstention) }
}

function finalizeFirstWrong(stats) {
  const finish = x => ({ n: x.n, wrong: x.wrong, wrongRate: x.n ? x.wrong / x.n : null })
  return {
    ...finish(stats),
    byType: Object.fromEntries(Object.entries(stats.byType)
      .sort(([a], [b]) => a.localeCompare(b)).map(([type, bucket]) => [type, finish(bucket)]))
  }
}

function metricAtK(ranking, correctDocs, corpusIds) {
  const result = {}
  for (const k of LONGMEMEVAL_K) Object.assign(result, evaluateRetrieval(ranking, correctDocs, corpusIds, k))
  return result
}

function countByType(metadata) {
  const out = Object.create(null)
  for (const item of metadata) out[item.questionType] = (out[item.questionType] || 0) + 1
  return Object.fromEntries(Object.entries(out).sort(([a], [b]) => a.localeCompare(b)))
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) { console.log(usage()); return }
  const data = path.resolve(args.data)
  assertDistinctInputOutput(data, args.out)
  const started = performance.now()
  // 不让 hybrid-recall 的跨索引 token cache 累积 500 题的文档；仅影响本评测进程。
  process.env.THEN_LATER_TOKEN_CACHE_MAX = '0'
  const dataInfo = { path: path.basename(data), bytes: fs.statSync(data).size, sha256: await sha256(data) }

  let selectedMetadata = null
  if (args.sample !== undefined) {
    const metadata = []
    for await (const { lineNumber, question } of readJsonl(data)) {
      if (args.split !== 'all' && splitOf(question.question_id) !== args.split) continue
      metadata.push({ lineNumber, questionId: String(question.question_id), questionType: String(question.question_type) })
    }
    selectedMetadata = new Set(sampleQuestions(metadata, args.sample, String(args.seed)).map(x => x.lineNumber))
  }

  const accumulators = Object.fromEntries(args.rankers.map(ranker => [ranker, createMetricAccumulator()]))
  const emptyReturns = Object.fromEntries(args.rankers.map(ranker => [ranker, emptyReturnStats()]))
  const firstWrong = Object.fromEntries(args.rankers.map(ranker => [ranker, { n: 0, wrong: 0, byType: Object.create(null) }]))
  const rankerMs = Object.fromEntries(args.rankers.map(ranker => [ranker, 0]))
  const selectedTypes = Object.create(null)
  let processed = 0
  let excludedAbstention = 0
  let excludedNoCorrect = 0
  let noCorrectIncludingAbstention = 0
  let peakRss = process.memoryUsage().rss

  for await (const { lineNumber, question } of readJsonl(data, () => args.limit === undefined || processed < args.limit)) {
    if (selectedMetadata && !selectedMetadata.has(lineNumber)) continue
    if (args.split !== 'all' && splitOf(question.question_id) !== args.split) continue
    processed++
    const type = String(question.question_type)
    selectedTypes[type] = (selectedTypes[type] || 0) + 1
    const corpus = buildCorpus(question)
    const abstention = isAbstention(question.question_id)
    if (!corpus.correctDocs.length) noCorrectIncludingAbstention++
    if (abstention) excludedAbstention++
    else if (!corpus.correctDocs.length) excludedNoCorrect++
    const needsStore = args.rankers.some(r => r === 'literal' || r === 'hybrid')
    const needsSearchStore = args.rankers.includes('search')
    const dir = needsStore || needsSearchStore ? fs.mkdtempSync(path.join(os.tmpdir(), 'whale-longmemeval-')) : null
    try {
      const store = needsStore ? writeQuestionStore(question, corpus.docs, dir) : null
      // search 另写一份开了 isoDates、episode 的库；literal/hybrid 仍用上面那份，结果不受影响
      const searchStore = needsSearchStore ? writeQuestionStore(question, corpus.docs, path.join(dir, 'search'), SEARCH_STORE_OPTIONS) : null
      for (const ranker of args.rankers) {
        const rankerStarted = performance.now()
        const ranking = ranker === 'bm25' ? bm25Ranking(corpus.docs, question.question)
          : ranker === 'fusion' ? await fusionRanking(corpus.docs, question.question)
            : ranker === 'search' ? searchRanking(question, corpus.docs, searchStore)
              : recallRanking(question, corpus.docs, store, ranker)
        rankerMs[ranker] += performance.now() - rankerStarted
        if (EMPTY_RANKERS.has(ranker)) {
          const bucket = abstention ? emptyReturns[ranker].abstention : emptyReturns[ranker].nonAbstention
          bucket.n++
          if (!ranking.length) bucket.empty++
          // 首位错只看返回了东西的非拒答题；没有正确会话的能答题也算错。
          if (!abstention && ranking.length) {
            const bucket = firstWrong[ranker]
            const typeBucket = bucket.byType[type] ||= { n: 0, wrong: 0 }
            const firstId = corpus.docs[ranking[0]].id
            const wrong = !corpus.correctDocs.includes(firstId)
            for (const target of [bucket, typeBucket]) {
              target.n++
              if (wrong) target.wrong++
            }
          }
        }
        if (!abstention && corpus.correctDocs.length) {
          addMetrics(accumulators[ranker], type, metricAtK(ranking, corpus.correctDocs, corpus.docs.map(doc => doc.id)))
        }
      }
    } finally {
      if (dir) fs.rmSync(dir, { recursive: true, force: true })
    }
    peakRss = Math.max(peakRss, process.memoryUsage().rss)
    if (processed % 50 === 0) {
      console.error(`进度 ${processed} 题 · ${((performance.now() - started) / 1000).toFixed(1)} 秒 · rss ${(process.memoryUsage().rss / 1048576).toFixed(1)} MiB`)
    }
  }

  peakRss = Math.max(peakRss, process.memoryUsage().rss)
  const result = {
    tool: 'eval-longmemeval',
    granularity: 'session',
    data: dataInfo,
    config: {
      rankers: args.rankers,
      limit: args.limit ?? null,
      sample: args.sample ?? null,
      seed: args.sample !== undefined ? String(args.seed) : null,
      split: args.split,
      splitRule: 'sha256(question_id) 第一个十六进制字符：0–7=dev，8–f=holdout',
      writeClock: FIXED_WRITE_AT,
      writeClockRule: '每题从 writeClock 开始，每写入一条经历递增 1 ms；写入后立即恢复原 Date',
      sampling: args.sample !== undefined ? '先按 split 过滤，再按 question_type 分组；各组以 sha256(seed, question_id, lineNumber) 排序并轮流取题，某型耗尽后由剩余题型继续补足' : null,
      ...(args.rankers.includes('search') ? { searchRule: SEARCH_RULE } : {})
    },
    questions: {
      selected: processed,
      selectedByType: Object.fromEntries(Object.entries(selectedTypes).sort(([a], [b]) => a.localeCompare(b))),
      excludedAbstention,
      excludedNoCorrect,
      noCorrectIncludingAbstention,
      metricDenominator: processed - excludedAbstention - excludedNoCorrect
    },
    rankers: Object.fromEntries(args.rankers.map(ranker => [ranker, {
      ...finalizeMetrics(accumulators[ranker]),
      ...(EMPTY_RANKERS.has(ranker) ? {
        emptyReturn: finalizeEmptyReturn(emptyReturns[ranker]),
        firstWrong: finalizeFirstWrong(firstWrong[ranker])
      } : {}),
      recallMs: Math.round(rankerMs[ranker])
    }])),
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
    console.log(`LongMemEval：选中 ${processed} 题，指标 n=${result.questions.metricDenominator}；排除拒答 ${excludedAbstention}、无正确文档 ${excludedNoCorrect}`)
    for (const ranker of args.rankers) {
      const metrics = result.rankers[ranker]
      const number = value => value === null ? 'N/A' : value.toFixed(6)
      console.log(`${ranker.padEnd(7)} ${MAIN_KEYS.map(key => `${key}=${number(metrics[key])}`).join('  ')}`)
      if (metrics.emptyReturn) {
        const non = metrics.emptyReturn.nonAbstention
        const abs = metrics.emptyReturn.abstention
        console.log(`        非拒答空返回 ${non.empty}/${non.n}，拒答空返回 ${abs.empty}/${abs.n}`)
        console.log(`        能答题首位错 ${metrics.firstWrong.wrong}/${metrics.firstWrong.n}，比例 ${number(metrics.firstWrong.wrongRate)}`)
      }
    }
    console.log(`总用时 ${(result.runtime.totalMs / 1000).toFixed(1)} 秒，内存峰值 ${(peakRss / 1048576).toFixed(1)} MiB`)
  }
}

const invoked = isMainModule(import.meta.url)
if (invoked) main().catch(error => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
