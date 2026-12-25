#!/usr/bin/env node
// pa-mem-bench 事实级中文召回评测。每份数据一个临时库，用例逐条流式读取。
// 不联网、不调模型。literal/hybrid 走 core 公开召回，bm25 只看 core 的词项排序。
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import * as exp from '../packages/core/lib/self-experience.js'
import { buildIndex, bm25Scores, tokensOf, variantsOf } from '../packages/core/lib/hybrid-recall.js'
import { evaluateRetrieval } from './lib/longmemeval-metrics.mjs'
import { isStagingCase, nonRetrievalReason, readCases, readDatasetMetadata, readSeedFacts } from './lib/pa-mem-bench-data.mjs'
import { searchDocRanking, singleRowDocOf } from './lib/eval-search.mjs'
import { isMainModule } from './lib/is-main.mjs'

export const PA_MEM_BENCH_K = Object.freeze([1, 3, 5, 10])
export const FIXED_WRITE_AT = '2026-01-01T00:00:00.000Z'
const RANKERS = new Set(['bm25', 'literal', 'hybrid', 'search'])
// 要写事实库的排序。search 跟 literal/hybrid 读同一份库（事实没有日期和 episode，不用另建）
const STORE_RANKERS = new Set(['literal', 'hybrid', 'search'])
const SEARCH_RULE = '取行、筛行、投影照 searchMemory，用 rankAll 装填之前的组名次（只含正分组）；事实没有 episode，每条经历自成一组，按写库清单对回事实；当日便签题跟 bm25 用同一份换过的语料'
const BM25_POSITIVE_ONLY_RULE = 'diagnostics.bm25PositiveOnly 只在选了 search 时报：bm25 同一份索引和分数，只取分数 > 0 的事实再截前 k；只作报告，bm25 自己的结果不变'

function usage() {
  return `用法：
  node tools/eval-pa-mem-bench.mjs --data <json或目录> [--data <json> ...] [选项]

选项：
  --rankers bm25,literal,hybrid   逗号分隔，默认三种；另可选 search（主动查询档装填之前的组名次），
                                  选了 search 时另报 bm25「只取正分」的诊断数
  --out <json>                   同时写入结果 JSON
  --json                         stdout 只输出 JSON（进度走 stderr）
  --help                         显示本说明

目录输入只取该目录第一层的 .json 文件，按文件名排序。每份数据依次评测，一次只建一个库。`
}

function parseArgs(argv) {
  const out = { data: [], rankers: ['bm25', 'literal', 'hybrid'], json: false }
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]
    if (arg === '--json') { out.json = true; continue }
    if (arg === '--help') { out.help = true; continue }
    const match = /^--([^=]+)(?:=(.*))?$/.exec(arg)
    if (!match || !['data', 'rankers', 'out'].includes(match[1])) throw new Error(`未知参数：${arg}\n${usage()}`)
    const key = match[1]
    const value = match[2] !== undefined ? match[2] : argv[++i]
    if (value === undefined || value.startsWith('--')) throw new Error(`--${key} 缺参数`)
    if (key === 'data') out.data.push(value)
    else out[key] = value
  }
  if (out.help) return out
  if (!out.data.length) throw new Error(`必须至少给一个 --data\n${usage()}`)
  if (typeof out.rankers === 'string') out.rankers = [...new Set(out.rankers.split(',').map(x => x.trim()).filter(Boolean))]
  if (!out.rankers.length || out.rankers.some(ranker => !RANKERS.has(ranker))) throw new Error('--rankers 只能含 bm25,literal,hybrid,search')
  return out
}

function expandInputs(entries) {
  const files = []
  for (const entry of entries) {
    const resolved = path.resolve(entry)
    const stat = fs.statSync(resolved)
    if (stat.isDirectory()) {
      const children = fs.readdirSync(resolved, { withFileTypes: true })
        .filter(item => item.isFile() && item.name.toLowerCase().endsWith('.json'))
        .map(item => path.join(resolved, item.name)).sort((a, b) => a.localeCompare(b))
      if (!children.length) throw new Error(`目录里没有 .json 文件：${resolved}`)
      files.push(...children)
    } else if (stat.isFile()) files.push(resolved)
    else throw new Error(`--data 必须是 JSON 文件或目录：${resolved}`)
  }
  const unique = new Map()
  for (const file of files) {
    const key = process.platform === 'win32' ? file.toLowerCase() : file
    if (unique.has(key)) throw new Error(`--data 重复：${file}`)
    unique.set(key, file)
  }
  return [...unique.values()]
}

function sameFile(a, b) {
  const left = path.resolve(a)
  const right = path.resolve(b)
  let same = process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right
  if (!same && fs.existsSync(left) && fs.existsSync(right)) {
    same = fs.realpathSync(left) === fs.realpathSync(right)
    if (!same) {
      const x = fs.statSync(left)
      const y = fs.statSync(right)
      same = x.dev === y.dev && x.ino === y.ino
    }
  }
  return same
}

function assertDistinctInputOutput(inputs, out) {
  if (!out) return
  for (const input of inputs) if (sameFile(input, out)) throw new Error(`--out 不能覆盖 --data 输入文件：${path.basename(input)}`)
}

async function sha256(file) {
  const hash = createHash('sha256')
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk)
  return hash.digest('hex')
}

async function fileInfo(file) {
  return { path: path.basename(file), bytes: fs.statSync(file).size, sha256: await sha256(file) }
}

function roleOf(file) {
  const name = path.basename(file)
  if (/^memory-dataset-holdout-h[1-4]\.json$/.test(name)) return 'holdout'
  if (name === 'memory-dataset-v3-600.json') return 'tuned-appendix'
  if (name === 'hard-multi-direction-30.json') return 'hard-appendix'
  return 'other'
}

function assertSeedFactsInside(file, base, candidate) {
  const relative = path.relative(base, candidate)
  if (relative === '..' || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error(`${file}：seedFactsRef 不能跳出数据目录`)
  }
}

// 真实路径再按目录身份（卷号 + 文件号）往上逐级核一次：Windows 上 path.relative 不分大小写，
// 父目录开了大小写敏感时 db 和 DB 是两个目录，只比字符串会把 DB 里的文件当成在 db 里。
// 文件系统不给文件号（ino 为 0）时无法判断，退回上面的字符串检查。
export function insideByIdentity(realBase, realCandidate) {
  const base = fs.statSync(realBase, { bigint: true })
  if (!base.ino) return true
  let dir = path.dirname(realCandidate)
  while (true) {
    const here = fs.statSync(dir, { bigint: true })
    if (!here.ino) return true
    if (here.dev === base.dev && here.ino === base.ino) return true
    const parent = path.dirname(dir)
    if (parent === dir) return false
    dir = parent
  }
}

export function resolveSeedFactsFile(file, metadata) {
  if (metadata.hasSeedFacts) return { file, resolution: 'inline' }
  if (!metadata.seedFactsRef) throw new Error(`${file}：缺少 seedFacts，也没有 seedFactsRef`)
  if (path.isAbsolute(metadata.seedFactsRef) || path.win32.isAbsolute(metadata.seedFactsRef)) {
    throw new Error(`${file}：seedFactsRef 不能是绝对路径`)
  }
  if (/^[A-Za-z]:/.test(metadata.seedFactsRef)) throw new Error(`${file}：seedFactsRef 不能是带盘符的相对路径`)
  const base = path.dirname(file)
  const direct = path.resolve(base, metadata.seedFactsRef)
  assertSeedFactsInside(file, base, direct)
  const realBase = fs.realpathSync(base)
  const existing = (candidate, resolution) => {
    if (!fs.existsSync(candidate)) return null
    const realCandidate = fs.realpathSync(candidate)
    assertSeedFactsInside(file, realBase, realCandidate)
    if (!insideByIdentity(realBase, realCandidate)) throw new Error(`${file}：seedFactsRef 不能跳出数据目录`)
    return { file: realCandidate, resolution }
  }
  const referenced = existing(direct, 'reference')
  if (referenced) return referenced
  // 公开快照的 hard 文件仍写 eval/memory-dataset-v2-100.json，但 eval/ 不存在。
  // 只允许回退到同目录同名文件，不做全盘搜索，也不读取目录外路径。
  const fallback = path.join(base, path.basename(metadata.seedFactsRef))
  const sameDirectory = fallback !== direct ? existing(fallback, 'same-directory-fallback') : null
  if (sameDirectory) return sameDirectory
  throw new Error(`${file}：seedFactsRef 找不到：${metadata.seedFactsRef}`)
}

export function writeFactStore(facts, dir) {
  const memoryDir = path.join(dir, 'memory')
  const idToFact = new Map()
  let writeAt = 0
  const NativeDate = globalThis.Date
  const fixed = NativeDate.parse(FIXED_WRITE_AT)
  class FixedDate extends NativeDate {
    constructor(...args) { super(...(args.length ? args : [writeAt])) }
    static now() { return writeAt }
  }
  globalThis.Date = FixedDate
  try {
    for (const [index, fact] of facts.entries()) {
      writeAt = fixed + index
      const row = exp.addExperience(memoryDir, {
        text: fact.text,
        source: 'pa-mem-bench',
        kind: fact.kind || '事实',
        // 公开接口不收历史时间；双时态原样留在 state，不参与有效期过滤。
        state: { validAt: fact.validAt, invalidAt: fact.invalidAt }
      })
      if (idToFact.has(row.id)) throw new Error(`事实 ${fact.id} 的经历 ID 重复：${row.id}`)
      idToFact.set(row.id, index)
    }
  } finally {
    globalThis.Date = NativeDate
  }
  return { memoryDir, idToFact, experiences: facts.length }
}

function stableOrder(scores) {
  return scores.map((score, index) => ({ score, index }))
    .sort((a, b) => b.score - a.score || a.index - b.index).map(x => x.index)
}

export function bm25Ranking(index, query) {
  return stableOrder(bm25Scores(index, tokensOf(variantsOf(query).join(' '))))
}

// 诊断：跟 bm25Ranking 同一份分数和顺序，只留分数 > 0 的事实，再交给指标截前 k
export function bm25PositiveRanking(index, query) {
  const scores = bm25Scores(index, tokensOf(variantsOf(query).join(' ')))
  return stableOrder(scores).filter(i => scores[i] > 0)
}

// search：跟 literal/hybrid 读同一份库；事实没有 episode，每条经历自成一组，按写库清单对回事实下标
export function searchRanking(query, store) {
  if (!store.experiences) return []
  return searchDocRanking(store.memoryDir, query, singleRowDocOf(store.idToFact))
}

export function recallRanking(query, store, ranker) {
  if (!store.experiences) return []
  const options = { limit: store.experiences }
  if (ranker === 'hybrid') options.ranker = 'hybrid'
  // literal 故意不传 ranker，走用户实际拿到的默认召回。
  const hits = exp.recall(store.memoryDir, query, options)
  const seen = new Set()
  const ranking = []
  for (const hit of hits) {
    const index = store.idToFact.get(hit.id)
    if (index === undefined) throw new Error(`召回了未知经历 id：${hit.id}`)
    if (!seen.has(index)) {
      seen.add(index)
      ranking.push(index)
    }
  }
  return ranking
}

function metricSums() {
  return Object.fromEntries(PA_MEM_BENCH_K.flatMap(k => [
    [`recall_any@${k}`, 0], [`recall_all@${k}`, 0], [`ndcg_any@${k}`, 0]
  ]))
}

function countBucket() { return { n: 0, count: 0, byCategory: new Map() } }

export function createCaseAccumulator() {
  return {
    metrics: { n: 0, sums: metricSums(), byCategory: new Map() },
    emptyReturn: countBucket(),
    firstWrong: countBucket(),
    correctRejection: countBucket(),
    falseRecall: countBucket()
  }
}

function addCount(bucket, category, counted) {
  bucket.n++
  if (counted) bucket.count++
  let child = bucket.byCategory.get(category)
  if (!child) {
    child = { n: 0, count: 0 }
    bucket.byCategory.set(category, child)
  }
  child.n++
  if (counted) child.count++
}

export function metricAtK(ranking, expectedFactIds, corpusIds) {
  const out = {}
  for (const k of PA_MEM_BENCH_K) Object.assign(out, evaluateRetrieval(ranking, expectedFactIds, corpusIds, k))
  return out
}

// ranking 是事实下标；空期望与正期望走互斥的两套分母。
export function addCaseResult(accumulator, testCase, ranking, corpusIds) {
  const category = testCase.category
  const expected = testCase.expectedFactIds
  if (expected.length) {
    const metrics = metricAtK(ranking, expected, corpusIds)
    const target = accumulator.metrics
    target.n++
    for (const key of Object.keys(target.sums)) target.sums[key] += metrics[key]
    let child = target.byCategory.get(category)
    if (!child) {
      child = { n: 0, sums: metricSums() }
      target.byCategory.set(category, child)
    }
    child.n++
    for (const key of Object.keys(child.sums)) child.sums[key] += metrics[key]
    addCount(accumulator.emptyReturn, category, ranking.length === 0)
    if (ranking.length) addCount(accumulator.firstWrong, category, !expected.includes(corpusIds[ranking[0]]))
  } else {
    addCount(accumulator.correctRejection, category, ranking.length === 0)
    addCount(accumulator.falseRecall, category, ranking.length !== 0)
  }
}

function finalizeMetricBucket(bucket) {
  const out = { n: bucket.n }
  for (const [key, sum] of Object.entries(bucket.sums)) out[key] = bucket.n ? sum / bucket.n : null
  return out
}

function finalizeMetrics(bucket) {
  return {
    ...finalizeMetricBucket(bucket),
    byCategory: Object.fromEntries([...bucket.byCategory.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([category, child]) => [category, finalizeMetricBucket(child)]))
  }
}

function finalizeCount(bucket, countName, rateName) {
  const finish = child => ({ n: child.n, [countName]: child.count, [rateName]: child.n ? child.count / child.n : null })
  return {
    ...finish(bucket),
    byCategory: Object.fromEntries([...bucket.byCategory.entries()].sort(([a], [b]) => a.localeCompare(b))
      .map(([category, child]) => [category, finish(child)]))
  }
}

export function finalizeCaseAccumulator(accumulator) {
  return {
    ...finalizeMetrics(accumulator.metrics),
    emptyReturn: finalizeCount(accumulator.emptyReturn, 'empty', 'emptyRate'),
    firstWrong: finalizeCount(accumulator.firstWrong, 'wrong', 'wrongRate'),
    correctRejection: finalizeCount(accumulator.correctRejection, 'correct', 'correctRejectionRate'),
    falseRecall: finalizeCount(accumulator.falseRecall, 'falseRecalled', 'falseRecallRate')
  }
}

function increment(target, key) { target[key] = (target[key] || 0) + 1 }
function sortedCounts(counts) { return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))) }
function sortedNestedCounts(counts) {
  return Object.fromEntries(Object.entries(counts).sort(([a], [b]) => a.localeCompare(b))
    .map(([category, modes]) => [category, sortedCounts(modes)]))
}

export function adaptStagingCase(testCase, facts) {
  const notes = testCase.stagingNotes.map((note, index) => ({
    id: `__pa_mem_bench_staging__:${index}`, text: note.text,
    validAt: null, invalidAt: null, kind: 'staging'
  }))
  const occupied = new Set(facts.map(fact => fact.id))
  for (const note of notes) {
    if (occupied.has(note.id)) throw new Error(`用例 ${testCase.id}：便签合成 id 与事实 id 冲突：${note.id}`)
    occupied.add(note.id)
  }
  let expectedFactIds = []
  if (testCase.mustNotHitStaging !== true) {
    const expected = new Set()
    // 原评测把 expectedStagingTexts 逐项放到召回便签的拼接文本里做 includes。
    // 这里先逐项定位唯一来源便签；多个文本可以来自不同便签，不能把所有干扰便签都列为金标。
    for (const text of testCase.expectedStagingTexts) {
      const matches = notes.filter(note => note.text.includes(text))
      if (!matches.length) throw new Error(`用例 ${testCase.id}：expectedStagingTexts 找不到匹配便签：${JSON.stringify(text)}`)
      if (matches.length > 1) throw new Error(`用例 ${testCase.id}：expectedStagingTexts 匹配多张便签，无法确定金标：${JSON.stringify(text)}`)
      expected.add(matches[0].id)
    }
    expectedFactIds = [...expected]
  }
  return {
    testCase: { ...testCase, expectedFactIds },
    facts: [...facts, ...notes],
    // 合成 id 使用独立命名空间，只用于本题映射，不写入结果 JSON，也不伪称 seedFact。
    corpusIds: [...facts.map(fact => fact.id), ...notes.map(note => note.id)]
  }
}

async function evaluateDataset(file, args, allInputs, started) {
  const datasetStarted = performance.now()
  const metadata = await readDatasetMetadata(file)
  if (!metadata.hasCases) throw new Error(`${file}：缺少顶层 cases 数组`)
  const source = resolveSeedFactsFile(file, metadata)
  if (!allInputs.includes(source.file)) allInputs.push(source.file)
  assertDistinctInputOutput(allInputs, args.out)
  const facts = await readSeedFacts(source.file)
  if (!facts.length) throw new Error(`${source.file}：seedFacts 不能为空`)
  const factIds = facts.map(fact => fact.id)
  const data = await fileInfo(file)
  if (source.file !== file) {
    data.seedFactsSource = {
      ...await fileInfo(source.file), reference: metadata.seedFactsRef, resolution: source.resolution
    }
  }
  const accumulators = Object.fromEntries(args.rankers.map(ranker => [ranker, createCaseAccumulator()]))
  const rankerMs = Object.fromEntries(args.rankers.map(ranker => [ranker, 0]))
  const categories = Object.create(null)
  const unsupportedCategories = Object.create(null)
  const unsupportedModes = Object.create(null)
  const unsupportedCategoryModes = Object.create(null)
  const updateModes = Object.create(null)
  let positive = 0
  let negative = 0
  let unsupported = 0
  let stagingAdapted = 0
  let cases = 0
  let peakRss = process.memoryUsage().rss
  const needsStore = args.rankers.some(ranker => STORE_RANKERS.has(ranker))
  // bm25「只取正分」诊断跟 search 一起报，所以选了 search 也要建 bm25 索引
  const positiveOnly = args.rankers.includes('search') ? createCaseAccumulator() : null
  const needsIndex = args.rankers.includes('bm25') || positiveOnly !== null
  const dir = needsStore ? fs.mkdtempSync(path.join(process.cwd(), '.whale-pa-mem-bench-')) : null
  try {
    const store = needsStore ? writeFactStore(facts, dir) : null
    const index = needsIndex ? buildIndex(facts.map(fact => fact.text)) : null
    for await (const testCase of readCases(file, new Set(factIds))) {
      cases++
      increment(categories, testCase.category)
      if (testCase.category === 'update_and_correction') increment(updateModes, testCase.mode || 'unspecified')
      const nonRetrieval = nonRetrievalReason(testCase)
      if (nonRetrieval) {
        unsupported++
        increment(unsupportedCategories, testCase.category)
        increment(unsupportedModes, testCase.mode)
        const categoryModes = unsupportedCategoryModes[testCase.category] ||= Object.create(null)
        increment(categoryModes, testCase.mode)
        continue
      }
      const staging = isStagingCase(testCase)
      const adapted = staging ? adaptStagingCase(testCase, facts) : { testCase, facts, corpusIds: factIds }
      if (staging) stagingAdapted++
      if (adapted.testCase.expectedFactIds.length) positive++
      else negative++
      const stagingDir = staging && needsStore ? fs.mkdtempSync(path.join(process.cwd(), '.whale-pa-mem-bench-staging-')) : null
      try {
        // 便签只在本题库可见，避免上一题的当日内容污染下一题；基础库仍是一题集一个。
        // search 读的 activeStore 和 bm25 用的 activeIndex 是同一份换过的语料（adapted.facts）。
        const activeStore = stagingDir ? writeFactStore(adapted.facts, stagingDir) : store
        const activeIndex = staging && needsIndex ? buildIndex(adapted.facts.map(fact => fact.text)) : index
        for (const ranker of args.rankers) {
          const rankerStarted = performance.now()
          const ranking = ranker === 'bm25' ? bm25Ranking(activeIndex, adapted.testCase.query)
            : ranker === 'search' ? searchRanking(adapted.testCase.query, activeStore)
              : recallRanking(adapted.testCase.query, activeStore, ranker)
          rankerMs[ranker] += performance.now() - rankerStarted
          addCaseResult(accumulators[ranker], adapted.testCase, ranking, adapted.corpusIds)
        }
        if (positiveOnly) addCaseResult(positiveOnly, adapted.testCase, bm25PositiveRanking(activeIndex, adapted.testCase.query), adapted.corpusIds)
      } finally {
        if (stagingDir) fs.rmSync(stagingDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
      }
      peakRss = Math.max(peakRss, process.memoryUsage().rss)
      if (cases % 100 === 0) console.error(`${path.basename(file)}：${cases} 题 · ${((performance.now() - started) / 1000).toFixed(1)} 秒 · rss ${(process.memoryUsage().rss / 1048576).toFixed(1)} MiB`)
    }
  } finally {
    if (dir) fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
  }
  peakRss = Math.max(peakRss, process.memoryUsage().rss)
  return {
    role: roleOf(file),
    data,
    scope: {
      seedFacts: facts.length,
      invalidatedFacts: facts.filter(fact => fact.invalidAt !== null).length,
      cases,
      evaluated: positive + negative,
      positive,
      negative,
      stagingAdapted,
      nonRetrievalUnsupported: unsupported,
      nonRetrievalByCategory: sortedCounts(unsupportedCategories),
      nonRetrievalByMode: sortedCounts(unsupportedModes),
      nonRetrievalByCategoryMode: sortedNestedCounts(unsupportedCategoryModes),
      updateByMode: sortedCounts(updateModes),
      casesByCategory: sortedCounts(categories)
    },
    rankers: Object.fromEntries(args.rankers.map(ranker => [ranker, {
      ...finalizeCaseAccumulator(accumulators[ranker]), recallMs: Math.round(rankerMs[ranker])
    }])),
    ...(positiveOnly ? { diagnostics: { bm25PositiveOnly: finalizeCaseAccumulator(positiveOnly) } } : {}),
    runtime: { totalMs: Math.round(performance.now() - datasetStarted), peakRssBytes: peakRss }
  }
}

async function main() {
  const args = parseArgs(process.argv.slice(2))
  if (args.help) { console.log(usage()); return }
  const files = expandInputs(args.data)
  const allInputs = [...files]
  assertDistinctInputOutput(allInputs, args.out)
  process.env.THEN_LATER_TOKEN_CACHE_MAX = '0'
  const started = performance.now()
  let peakRss = process.memoryUsage().rss
  const datasets = []
  // 故意串行：一个数据集只保留一个事实库和一个临时库。
  for (const file of files) {
    console.error(`开始 ${path.basename(file)}`)
    const result = await evaluateDataset(file, args, allInputs, started)
    datasets.push(result)
    peakRss = Math.max(peakRss, result.runtime.peakRssBytes)
    console.error(`完成 ${path.basename(file)}：${result.scope.cases} 题`)
  }
  peakRss = Math.max(peakRss, process.memoryUsage().rss)
  const result = {
    tool: 'eval-pa-mem-bench',
    granularity: 'fact',
    config: {
      rankers: args.rankers,
      k: PA_MEM_BENCH_K,
      writeClock: FIXED_WRITE_AT,
      writeClockRule: '每份数据从 writeClock 开始，每写入一条经历递增 1 ms；写入后立即恢复原 Date',
      tempDirectoryRule: '每份数据在进程当前目录创建随机临时目录，finally 删除',
      invalidFacts: 'invalidAt 非空的事实照常写入；validAt 与 invalidAt 只放 state，不做有效期过滤',
      seedFactsReferenceRule: '先解析数据目录内的 seedFactsRef；原路径不存在时只尝试同目录同名文件',
      nonRetrievalCases: '保留在 cases 和分类总数中；没有 query+expectedFactIds 的写入/Dreaming/安全协议不伪造检索题，单列 nonRetrievalUnsupported',
      stagingCases: '每题独立临时库写入该题 stagingNotes；expectedStagingTexts 逐项 includes 匹配唯一便签并映射到独立命名空间的合成 id，找不到或有歧义时报错，mustNotHitStaging=true 的期望为空',
      ...(args.rankers.includes('search') ? { searchRule: SEARCH_RULE, bm25PositiveOnlyRule: BM25_POSITIVE_ONLY_RULE } : {})
    },
    datasets,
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
    for (const dataset of datasets) {
      console.log(`${dataset.data.path}：事实 ${dataset.scope.seedFacts}，正例 ${dataset.scope.positive}，负例 ${dataset.scope.negative}`)
      const number = value => value === null ? 'N/A' : value.toFixed(6)
      for (const ranker of args.rankers) {
        const metrics = dataset.rankers[ranker]
        console.log(`  ${ranker.padEnd(7)} recall_any@5=${number(metrics['recall_any@5'])} 正确拒答率=${number(metrics.correctRejection.correctRejectionRate)}`)
      }
      const diagnostic = dataset.diagnostics?.bm25PositiveOnly
      if (diagnostic) console.log(`  诊断：bm25 只取正分 recall_any@5=${number(diagnostic['recall_any@5'])} 正确拒答率=${number(diagnostic.correctRejection.correctRejectionRate)}`)
    }
    console.log(`总用时 ${(result.runtime.totalMs / 1000).toFixed(1)} 秒，采样 RSS 峰值 ${(peakRss / 1048576).toFixed(1)} MiB`)
  }
}

const invoked = isMainModule(import.meta.url)
if (invoked) main().catch(error => {
  console.error(error.stack || error.message || String(error))
  process.exitCode = 1
})
