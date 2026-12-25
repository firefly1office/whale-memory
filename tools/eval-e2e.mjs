#!/usr/bin/env node
// 端到端问答评测：作答材料 → 模型作答 → 模型判卷 → 计分。复现 README「实测与边界」那张表（LongMemEval-S 留出集）
// 和 CHANGELOG 0.44.0 的 LoCoMo 第 5 类数字。说明和完整命令见 docs/reports/e2e-qa-zh.md。
//
// 子命令：
//   materials  生成作答材料（主动查询档渲染文本，或 BM25 前 k 段会话）。不调模型。
//   run        作答 + 判卷，一个目录放一个配置的一遍；断了重跑同一条命令会接着跑。--dry-run 只算请求和估计。
//   verify     拿已有作答、判卷目录，重算请求哈希，核对跟这套脚本生成的请求是否相同。不调模型。
//   score      从作答、判卷目录重算答对率、分题型、平均作答输入 token。不调模型。
//
// 模型接口（OpenAI 兼容 chat completions）只从环境变量读：
//   THEN_LATER_E2E_BASE_URL（如 https://api.deepseek.com，会拼上 /chat/completions）、THEN_LATER_E2E_API_KEY、
//   THEN_LATER_E2E_ANSWER_MODEL、THEN_LATER_E2E_JUDGE_MODEL（也可用 --answer-model、--judge-model 给）、
//   THEN_LATER_E2E_THINKING（disabled：请求带 thinking: {type: disabled}，默认；omit：不带）。
// 单价（美元 / 百万 token）：--price-input、--price-cached-input、--price-output，
//   或 THEN_LATER_E2E_PRICE_INPUT、THEN_LATER_E2E_PRICE_CACHED_INPUT、THEN_LATER_E2E_PRICE_OUTPUT。真跑必须给单价；
//   花费上限 --max-usd 默认 3 美元（跟原脚本一样），按目录累计。
// 开关只认下面列出的；拼错、不认识、该带值没带值、布尔开关带了 true/false 以外的值，一律报错退出（退出码 2）。
// 退出码：0 完成；2 参数不对或拒绝真跑（比如没有密钥）；3 还有题没跑完（或计分时缺题）；4 拒绝续跑（配置或请求变了、目录被别的进程占着）；
//   1 其他错误（包括 verify 发现不同或缺题）。
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { SEARCH_DEFAULTS, loadQuestions, writeMaterials } from './lib/e2e-materials.mjs'
import { DEFAULT_MAX_USD, jsonText, readMaterials, runQa, scoreArms, verifyRun } from './lib/e2e-qa.mjs'
import { isMainModule } from './lib/is-main.mjs'
import { readEnv } from '../packages/core/lib/env.js'

const USAGE = `用法：
  node tools/eval-e2e.mjs materials --dataset=longmemeval|locomo --data=<文件> --split=<集> --arm=search|bm25 --out=<材料.jsonl>
      [--stores=<建库目录>] [--k=10] [--limit=10] [--max-chars=32000] [--note=A|N1] [--packing=top1whole|v2]
  node tools/eval-e2e.mjs run --dataset=… --data=<文件> --materials=<材料.jsonl> --out=<目录> --name=<配置名> --repeat=<第几遍>
      --price-input=<美元/百万> --price-output=<美元/百万> [--price-cached-input=…] [--max-usd=${DEFAULT_MAX_USD}]
      [--dry-run] [--answer-only] [--concurrency=6] [--chars-per-token=…] [--blind] [--thinking=disabled|omit]
  node tools/eval-e2e.mjs verify --dataset=… --data=<文件> --materials=<材料.jsonl> --answers=<目录>[::<判卷目录>],… [--answer-only]
  node tools/eval-e2e.mjs score --dataset=… --materials=<任一臂的材料.jsonl> [--data=<文件>] --arm=<名字>=<目录>[::<判卷目录>],… [--arm=…]
      [--out=<结果.json>] [--allow-missing]`

const PRICE_OPTIONS = ['price-input', 'price-cached-input', 'price-output']
const MODEL_OPTIONS = ['answer-model', 'judge-model', 'thinking']
// 每个子命令认识的开关：value 要带值（--名字=值），flag 是布尔开关（--名字，或 --名字=true / --名字=false）
const OPTIONS = {
  materials: { value: ['dataset', 'data', 'split', 'arm', 'out', 'stores', 'k', 'limit', 'max-chars', 'note', 'packing'], flag: [] },
  run: { value: ['dataset', 'data', 'materials', 'out', 'name', 'repeat', 'concurrency', 'max-usd', 'chars-per-token', ...MODEL_OPTIONS, ...PRICE_OPTIONS], flag: ['dry-run', 'answer-only', 'blind'] },
  verify: { value: ['dataset', 'data', 'materials', 'answers', ...MODEL_OPTIONS], flag: ['answer-only'] },
  score: { value: ['dataset', 'data', 'materials', 'arm', 'out', ...PRICE_OPTIONS], flag: ['allow-missing'] }
}

function usageError(message) { return Object.assign(new Error(message), { exitCode: 2 }) }

export function parseArgs(cmd, argv) {
  const spec = OPTIONS[cmd]
  if (!spec) throw usageError(USAGE)
  const args = { arm: [] }
  for (const a of argv) {
    const m = /^--([a-z][a-z0-9-]*)(?:=(.*))?$/s.exec(a)
    if (!m) throw usageError(`看不懂的参数：${a}`)
    const [, name, value] = m
    if (spec.flag.includes(name)) {
      if (value === undefined || value === 'true') args[name] = true
      else if (value === 'false') args[name] = false
      else throw usageError(`--${name} 是开关，只能写 --${name}、--${name}=true 或 --${name}=false，不能是「${value}」`)
    } else if (spec.value.includes(name)) {
      if (value === undefined || value === '') throw usageError(`--${name} 要带值：--${name}=…`)
      if (name === 'arm') args.arm.push(value)
      else if (args[name] !== undefined) throw usageError(`--${name} 只能给一次`)
      else args[name] = value
    } else throw usageError(`${cmd} 不认识 --${name}（拼错了？）\n${USAGE}`)
  }
  return args
}
function need(args, names) { for (const n of names) if (args[n] === undefined) throw usageError(`缺 --${n}\n${USAGE}`) }
function num(value, name) {
  if (value === undefined || value === null || value === '') return null
  const n = Number(value)
  if (!Number.isFinite(n) || n < 0) throw usageError(`--${name} 要是非负数`)
  return n
}
function positiveInt(value, name) {
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < 1) throw usageError(`--${name} 要是正整数`)
  return n
}
function prices(args, env) {
  const input = num(args['price-input'] ?? readEnv('E2E_PRICE_INPUT', env), 'price-input')
  const output = num(args['price-output'] ?? readEnv('E2E_PRICE_OUTPUT', env), 'price-output')
  const cachedInput = num(args['price-cached-input'] ?? readEnv('E2E_PRICE_CACHED_INPUT', env), 'price-cached-input')
  if (input === null && output === null && cachedInput === null) return null
  if (input === null || output === null) throw usageError('单价要同时给输入和输出（--price-input、--price-output）')
  return { input, output, cachedInput: cachedInput ?? input }
}
function sha256File(file) {
  const h = createHash('sha256')
  const fd = fs.openSync(file, 'r')
  const buf = Buffer.alloc(1 << 20)
  try { for (let n; (n = fs.readSync(fd, buf, 0, buf.length, null)) > 0;) h.update(buf.subarray(0, n)) } finally { fs.closeSync(fd) }
  return h.digest('hex')
}
const splitDirs = (spec) => {
  const [answersDir, judgedDir] = spec.split('::')
  return { answersDir, judgedDir: judgedDir || answersDir, label: path.basename(answersDir) + (judgedDir ? '::' + path.basename(judgedDir) : '') }
}
async function questionsFor(dataset, data, materialsFile) {
  const ids = new Set([...readMaterials(materialsFile).map.values()].map((m) => String(m.question_id)))
  const list = await loadQuestions(dataset, data, { wanted: (id) => ids.has(String(id)) })
  return new Map(list.map((q) => [String(q.question_id), q]))
}
const fmtUsd = (x) => (x < 0.01 ? x.toPrecision(3) : x.toFixed(4))

export async function main(argv = process.argv.slice(2), env = process.env, { fetchImpl = fetch, log = console.log } = {}) {
  const [cmd, ...rest] = argv
  const args = parseArgs(cmd, rest)
  if (cmd === 'materials') {
    need(args, ['dataset', 'data', 'out'])
    if (args.arm.length !== 1) throw usageError('materials 要一个 --arm=search 或 --arm=bm25')
    const arm = args.arm[0]
    const r = await writeMaterials({
      dataset: args.dataset, data: args.data, split: args.split || 'all', arm, out: args.out, stores: args.stores || null,
      k: num(args.k, 'k') ?? 10, limit: num(args.limit, 'limit') ?? SEARCH_DEFAULTS.limit,
      maxChars: args['max-chars'] === 'null' ? null : num(args['max-chars'], 'max-chars') ?? SEARCH_DEFAULTS.maxChars,
      note: args.note || SEARCH_DEFAULTS.note, packing: args.packing || SEARCH_DEFAULTS.packing, log
    })
    log(`材料 ${r.questions} 题${arm === 'search' ? `（新建库 ${r.built} 个）` : ''}；sha256 ${r.sha256}${r.normalizedSha256 ? `；去掉经历 id 后缀后 ${r.normalizedSha256}` : ''}`)
    return 0
  }
  if (cmd === 'run') {
    need(args, ['dataset', 'data', 'materials', 'out', 'name', 'repeat'])
    const repeat = positiveInt(args.repeat, 'repeat')
    const thinking = args.thinking || readEnv('E2E_THINKING', env) || 'disabled'
    if (thinking !== 'disabled' && thinking !== 'omit') throw usageError('--thinking 只能是 disabled 或 omit')
    const dryRun = args['dry-run'] === true
    const apiKey = readEnv('E2E_API_KEY', env) || null
    const givenPrices = prices(args, env)
    // 先挡住不能真跑的情况，再读数据
    if (!dryRun && !apiKey) throw usageError('没有密钥（环境变量 THEN_LATER_E2E_API_KEY），拒绝真跑；只看请求和估计请加 --dry-run')
    if (!dryRun && !givenPrices) throw usageError('真跑要给单价（--price-input、--price-output，或 THEN_LATER_E2E_PRICE_INPUT、THEN_LATER_E2E_PRICE_OUTPUT），花费上限靠它算')
    const r = await runQa({
      dataset: args.dataset, out: args.out, name: args.name, repeat, materialsFile: args.materials,
      questions: await questionsFor(args.dataset, args.data, args.materials), dataSha256: sha256File(args.data),
      answerModel: args['answer-model'] || readEnv('E2E_ANSWER_MODEL', env) || null, judgeModel: args['judge-model'] || readEnv('E2E_JUDGE_MODEL', env) || null,
      thinking, answerOnly: args['answer-only'] === true, dryRun, concurrency: args.concurrency === undefined ? 6 : positiveInt(args.concurrency, 'concurrency'),
      maxUsd: num(args['max-usd'], 'max-usd') ?? DEFAULT_MAX_USD, prices: givenPrices, charsPerToken: num(args['chars-per-token'], 'chars-per-token'),
      baseUrl: readEnv('E2E_BASE_URL', env) || null, apiKey, fetchImpl, blind: args.blind === true, log
    })
    return r.exitCode
  }
  if (cmd === 'verify') {
    need(args, ['dataset', 'data', 'materials', 'answers'])
    const thinking = args.thinking || readEnv('E2E_THINKING', env) || 'disabled'
    const questions = await questionsFor(args.dataset, args.data, args.materials)
    let ok = true
    for (const spec of String(args.answers).split(',')) {
      const { answersDir, judgedDir, label } = splitDirs(spec)
      const r = verifyRun({ dataset: args.dataset, questions, materialsFile: args.materials, answersDir, judgedDir, answerOnly: args['answer-only'] === true,
        answerModel: args['answer-model'] || readEnv('E2E_ANSWER_MODEL', env) || null, judgeModel: args['judge-model'] || readEnv('E2E_JUDGE_MODEL', env) || null, thinking })
      log(`${label}：作答请求哈希相同 ${r.answers.same}/${r.expected}${r.answerOnly ? '' : `；判卷请求哈希相同 ${r.judged.same}/${r.expected}（${Object.entries(r.judged.by).map(([k, v]) => `${k} ${v}`).join('，') || '没有判卷'}）`}`)
      if (!r.ok) {
        ok = false
        if (r.problems.length) log(`  ${r.problems.join('；')}`)
        const differ = [...r.answers.differ, ...r.judged.differ]
        if (differ.length) log(`  不同的题：${differ.slice(0, 10).join(', ')}${differ.length > 10 ? ` 等 ${differ.length} 题` : ''}`)
      }
    }
    return ok ? 0 : 1
  }
  if (cmd === 'score') {
    need(args, ['dataset', 'materials'])
    if (!args.arm.length) throw usageError(`缺 --arm\n${USAGE}`)
    const arms = args.arm.map((spec) => {
      const i = spec.indexOf('=')
      if (i <= 0) throw usageError(`--arm 要写成 名字=目录,目录：${spec}`)
      return { name: spec.slice(0, i), runs: spec.slice(i + 1).split(',').filter(Boolean).map(splitDirs) }
    })
    const expectedKeys = [...readMaterials(args.materials).map.keys()]
    let questionsById = null
    if (args.data) questionsById = new Map((await loadQuestions(args.dataset, args.data)).map((q) => [String(q.question_id), q]))
    const result = scoreArms({ arms, questionsById, prices: prices(args, env), expectedKeys, allowMissing: args['allow-missing'] === true })
    const body = jsonText(result, 1) + '\n'
    if (args.out) fs.writeFileSync(args.out, body)
    if (result.missing.length) log(`缺 ${result.missing.length} 题，按 --allow-missing 只算各目录都有的 ${result.arms[0].n} 题：${result.missing.slice(0, 10).join(', ')}`)
    for (const a of result.arms) log(`${a.name}：${a.score}/${a.n}（${a.accuracyPct.toFixed(2)}%，${a.runs} 遍平均）；无法解析 ${a.unparsed}；作答截断 ${a.truncated}；平均作答输入 ${a.meanAnswerPromptTokens.toFixed(1)} token${a.estUsd === undefined ? '' : `；按给的单价约 $${fmtUsd(a.estUsd)}`}`)
    if (result.compare) log(`${result.compare.of}：${result.compare.diff.toFixed(2)} 题（${result.compare.diffPct.toFixed(2)} 个百分点）；按题 好 ${result.compare.wins}、差 ${result.compare.losses}、平 ${result.compare.ties}`)
    if (!args.out) log(body)
    return 0
  }
  throw usageError(USAGE)
}

if (isMainModule(import.meta.url)) {
  main().then((code) => { process.exitCode = code }, (e) => {
    console.error(String(e.message).replace(/sk-[A-Za-z0-9_-]{8,}/g, 'sk-***'))
    process.exitCode = e.exitCode ?? 1
  })
}
