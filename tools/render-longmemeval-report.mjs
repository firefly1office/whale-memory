#!/usr/bin/env node
// 报告中的结果表只从完整精度 JSON 渲染，避免手抄和中间舍入。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { codeList, shellArg } from './lib/report-format.mjs'
import { isMainModule } from './lib/is-main.mjs'

const MAIN = ['recall_all@5', 'ndcg_any@5', 'recall_all@10', 'ndcg_any@10']
const fixed = (value, digits = 4) => value === null || value === undefined ? 'N/A' : value.toFixed(digits)
const seconds = value => fixed(value / 1000, 3)
const bytes = value => value.toLocaleString('en-US')
const mib = value => fixed(value / 1048576, 1)

// 排序名单和先后照结果 JSON 的 config.rankers；声明了却没有结果就报错
function rankersOf(result) {
  const rankers = result?.config?.rankers
  if (!Array.isArray(rankers) || !rankers.length) throw new Error('结果 JSON 的 config.rankers 必须是非空数组')
  const seen = new Set()
  for (const ranker of rankers) {
    if (typeof ranker !== 'string' || !ranker || seen.has(ranker)) throw new Error('结果 JSON 的 config.rankers 含有空值或重复项')
    seen.add(ranker)
    if (!result.rankers || !result.rankers[ranker] || typeof result.rankers[ranker] !== 'object') {
      throw new Error(`结果 JSON 缺少 config.rankers 声明的排序结果：${ranker}`)
    }
  }
  return rankers
}

function replaceBlock(markdown, name, table) {
  const begin = `<!-- generated:${name} -->`
  const end = `<!-- /generated:${name} -->`
  const start = markdown.indexOf(begin)
  const stop = markdown.indexOf(end)
  if (start < 0 || stop < start) throw new Error(`报告缺少生成标记：${name}`)
  const newline = markdown.includes('\r\n') ? '\r\n' : '\n'
  const block = table.replace(/\n/g, newline)
  return markdown.slice(0, start + begin.length) + newline + block + newline + markdown.slice(stop)
}

function mainTable(result) {
  const lines = [
    '| 排序 | recall_all@5 | ndcg_any@5 | recall_all@10 | ndcg_any@10 |',
    '| --- | ---: | ---: | ---: | ---: |'
  ]
  for (const ranker of rankersOf(result)) {
    const m = result.rankers[ranker]
    lines.push(`| \`${ranker}\` | ${MAIN.map(key => `${fixed(m[key])} (n=${m.n})`).join(' | ')} |`)
  }
  return lines.join('\n')
}

function byTypeTable(result) {
  const lines = [
    '| 排序 | question_type | n | recall_all@5 | ndcg_any@5 | recall_all@10 | ndcg_any@10 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |'
  ]
  for (const ranker of rankersOf(result)) {
    const m = result.rankers[ranker]
    for (const [type, bucket] of Object.entries(m.byType)) {
      lines.push(`| \`${ranker}\` | ${type} | ${bucket.n} | ${MAIN.map(key => `${fixed(bucket[key])} (n=${bucket.n})`).join(' | ')} |`)
    }
    lines.push(`| \`${ranker}\` | **总平均** | **${m.n}** | ${MAIN.map(key => `**${fixed(m[key])} (n=${m.n})**`).join(' | ')} |`)
  }
  return lines.join('\n')
}

function emptyTable(result) {
  const lines = [
    '| 排序 | 非拒答空返回率（越低越好） | 拒答空返回率（越高越好） |',
    '| --- | ---: | ---: |'
  ]
  for (const ranker of rankersOf(result)) {
    const empty = result.rankers[ranker].emptyReturn
    if (!empty) continue
    const cells = [empty.nonAbstention, empty.abstention].map(x => `${x.empty}/${x.n} = ${fixed(x.emptyRate)}`)
    lines.push(`| \`${ranker}\` | ${cells.join(' | ')} |`)
  }
  return lines.join('\n')
}

function firstWrongTable(result) {
  const lines = [
    '| 排序 | question_type | 非空返回 n | 首位错 | 首位错率 |',
    '| --- | --- | ---: | ---: | ---: |'
  ]
  for (const ranker of rankersOf(result)) {
    const first = result.rankers[ranker].firstWrong
    if (!first) continue
    for (const [type, bucket] of Object.entries(first.byType || {})) {
      lines.push(`| \`${ranker}\` | ${type} | ${bucket.n} | ${bucket.wrong} | ${fixed(bucket.wrongRate)} |`)
    }
    lines.push(`| \`${ranker}\` | **全部** | **${first.n}** | **${first.wrong}** | **${fixed(first.wrongRate)}** |`)
  }
  return lines.join('\n')
}

function allKTable(result) {
  const lines = [
    '| 排序 | 指标 | @1 | @3 | @5 | @10 | @30 | @50 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |'
  ]
  for (const ranker of rankersOf(result)) {
    for (const metric of ['recall_any', 'recall_all', 'ndcg_any']) {
      const values = [1, 3, 5, 10, 30, 50].map(k => fixed(result.rankers[ranker][`${metric}@${k}`]))
      lines.push(`| \`${ranker}\` | ${metric} | ${values.join(' | ')} |`)
    }
  }
  return lines.join('\n')
}

function dataTable(s, oracle) {
  if (s.data.sha256 === oracle.data.sha256) throw new Error('S 集和 oracle 结果的 SHA-256 相同，可能误传了同一份数据')
  return [
    '| 文件 | 说明 | 字节数 | SHA-256 |',
    '| --- | --- | ---: | --- |',
    `| \`${s.data.path}\` | 主评测集，S 版 2025-09 cleaned | ${s.data.bytes} | \`${s.data.sha256}\` |`,
    `| \`${oracle.data.path}\` | oracle 通路检查 | ${oracle.data.bytes} | \`${oracle.data.sha256}\` |`
  ].join('\n')
}

function scopeTable(s, oracle) {
  const rows = [
    ['选中题数', s.questions.selected, oracle.questions.selected],
    ['排除拒答', s.questions.excludedAbstention, oracle.questions.excludedAbstention],
    ['排除非拒答且无正确文档', s.questions.excludedNoCorrect, oracle.questions.excludedNoCorrect],
    ['含拒答在内无正确文档', s.questions.noCorrectIncludingAbstention, oracle.questions.noCorrectIncludingAbstention],
    ['召回指标分母', s.questions.metricDenominator, oracle.questions.metricDenominator]
  ]
  return ['| 项目 | S 集 | oracle |', '| --- | ---: | ---: |',
    ...rows.map(([name, a, b]) => `| ${name} | ${a} | ${b} |`)].join('\n')
}

function runtimeTable(s, oracle) {
  return [
    '| 项目 | S 集 | oracle |',
    '| --- | ---: | ---: |',
    `| 总耗时（秒） | ${seconds(s.runtime.totalMs)} | ${seconds(oracle.runtime.totalMs)} |`,
    `| 采样 RSS 峰值（字节） | ${bytes(s.runtime.peakRssBytes)} | ${bytes(oracle.runtime.peakRssBytes)} |`,
    `| 采样 RSS 峰值（MiB） | ${mib(s.runtime.peakRssBytes)} | ${mib(oracle.runtime.peakRssBytes)} |`,
    `| Node | ${s.runtime.node} | ${oracle.runtime.node} |`,
    `| 平台 | ${s.runtime.platform} | ${oracle.runtime.platform} |`
  ].join('\n')
}

function rankerMsTable(result) {
  return ['| 排序 | 排序函数累计耗时（秒） |', '| --- | ---: |',
    ...rankersOf(result).map(ranker => `| \`${ranker}\` | ${seconds(result.rankers[ranker].recallMs)} |`)].join('\n')
}

function runSource(s, oracle) {
  const sText = s.aggregation
    ? 'S 集为分组合并结果：由互斥的 dev、holdout 两次运行合并覆盖全部题目。结果 JSON 的 `aggregation` 字段记录来源：计数相加，指标按各桶 n 加权，总耗时相加，RSS 取两次峰值的最大值。'
    : 'S 集为单次运行结果，结果 JSON 没有 `aggregation` 字段。'
  const oracleText = oracle.aggregation
    ? 'oracle 为分组合并结果，来源和合并规则见其结果 JSON 的 `aggregation` 字段。'
    : 'oracle 一次跑完。'
  return `${sText}${oracleText}下方复现命令使用 \`--max-old-space-size=1536\`。总耗时包含数据哈希、JSONL 读取、临时库写入与删除以及召回。RSS 是题间采样峰值，不是逐指令峰值。`
}

function describeRun(name, result) {
  const { split, limit, sample } = result.config
  const group = split && split !== 'all' ? `的 \`${split}\` 分组` : ''
  const selection = sample != null ? `抽样 ${sample} 题` : limit != null ? `取前 ${limit} 题` : '全部题目'
  return `- ${name}${group}（${selection}，实际选中 ${result.questions.selected} 题）使用 ${codeList(rankersOf(result))}。`
}

function reproduceBlock(result, oracleResult) {
  const cont = ' ' + String.fromCharCode(92)
  function command(run, name) {
    const { split, limit, sample, seed } = run.config
    const args = [
      'node --max-old-space-size=1536 tools/eval-longmemeval.mjs',
      '  --data ' + shellArg('../data/' + run.data.path),
      '  --rankers ' + shellArg(rankersOf(run).join(','))
    ]
    if (split && split !== 'all') args.push('  --split ' + shellArg(split))
    if (limit != null) args.push('  --limit ' + shellArg(limit))
    if (sample != null) args.push('  --sample ' + shellArg(sample) + ' --seed ' + shellArg(seed))
    args.push(`  --out docs/reports/longmemeval-${name}-results.json`)
    return args.join(cont + '\n')
  }
  return [
    '```sh',
    command(result, 's'),
    '',
    command(oracleResult, 'oracle'),
    '',
    'node tools/render-longmemeval-report.mjs',
    'node tools/render-longmemeval-report.mjs --check',
    '```'
  ].join('\n')
}

// 开发集、留出集对照：两份分组结果必须和全集同一份数据、两组互斥且合起来正好是全集
function splitTable(result, splits) {
  const { dev, holdout } = splits
  for (const [name, run] of [['dev', dev], ['holdout', holdout]]) {
    if (run?.config?.split !== name) throw new Error(`分组结果的 config.split 应为 ${name}`)
    if (run.data?.sha256 !== result.data.sha256) throw new Error(`${name} 分组结果与 S 集结果的数据 SHA-256 不同`)
  }
  const rankers = rankersOf(dev)
  if (rankersOf(holdout).join(',') !== rankers.join(',')) throw new Error('dev 与 holdout 分组结果的排序名单不同')
  for (const ranker of rankers) {
    if (!result.rankers[ranker]) throw new Error(`S 集结果缺少分组对照用的排序：${ranker}`)
    if (dev.rankers[ranker].n + holdout.rankers[ranker].n !== result.rankers[ranker].n) {
      throw new Error(`排序 ${ranker} 的 dev 与 holdout 题数相加不等于 S 集`)
    }
  }
  const keys = ['recall_all@5', 'recall_all@10', 'ndcg_any@5', 'ndcg_any@10']
  const lines = [
    `| 范围 | 排序 | n | ${keys.join(' | ')} |`,
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |'
  ]
  for (const [label, run] of [['全集', result], ['开发集（dev）', dev], ['留出集（holdout）', holdout]]) {
    for (const ranker of rankers) {
      const m = run.rankers[ranker]
      lines.push(`| ${label} | \`${ranker}\` | ${m.n} | ${keys.map(key => fixed(m[key])).join(' | ')} |`)
    }
  }
  return lines.join('\n')
}

// splits 可选：传了就重写 split 块；不传则不碰报告里的 split 块
export function renderLongmemevalReport(result, markdown, oracleResult, splits) {
  if (!oracleResult) throw new Error('渲染报告必须同时提供 S 集和 oracle 结果 JSON')
  let out = markdown
  if (splits) out = replaceBlock(out, 'split', splitTable(result, splits))
  for (const [name, table] of [
    ['overview', [describeRun('S 集', result), describeRun('oracle', oracleResult)].join('\n')],
    ['main', mainTable(result)], ['scope', scopeTable(result, oracleResult)],
    ['data', dataTable(result, oracleResult)], ['by-type', byTypeTable(result)],
    ['empty', emptyTable(result)], ['first-wrong', firstWrongTable(result)],
    ['all-k', allKTable(result)], ['run-source', runSource(result, oracleResult)],
    ['runtime', runtimeTable(result, oracleResult)],
    ['ranker-ms', rankerMsTable(result)], ['oracle-main', mainTable(oracleResult)],
    ['reproduce', reproduceBlock(result, oracleResult)]
  ]) out = replaceBlock(out, name, table)
  return out
}

const invoked = isMainModule(import.meta.url)
if (invoked) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const resultPath = path.join(root, 'docs/reports/longmemeval-s-results.json')
  const oraclePath = path.join(root, 'docs/reports/longmemeval-oracle-results.json')
  const reportPath = path.join(root, 'docs/reports/longmemeval-zh.md')
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'))
  const oracle = JSON.parse(fs.readFileSync(oraclePath, 'utf8'))
  const original = fs.readFileSync(reportPath, 'utf8')
  const readSplit = name => JSON.parse(fs.readFileSync(path.join(root, `docs/reports/longmemeval-s-${name}-results.json`), 'utf8'))
  const rendered = renderLongmemevalReport(result, original, oracle, { dev: readSplit('dev'), holdout: readSplit('holdout') })
  if (process.argv.includes('--check')) {
    if (rendered !== original) {
      console.error('报告与结果 JSON 不一致；运行 node tools/render-longmemeval-report.mjs')
      process.exitCode = 1
    }
  } else {
    fs.writeFileSync(reportPath, rendered, 'utf8')
  }
}
