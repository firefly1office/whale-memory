#!/usr/bin/env node
// 所有结果表只从完整精度 JSON 渲染；合计按原始计数和 n 加权，不平均各数据集百分比。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { codeList, shellArg } from './lib/report-format.mjs'
import { isMainModule } from './lib/is-main.mjs'

const K = [1, 3, 5, 10]
const ROLE = { holdout: '冻结留出集', 'tuned-appendix': '调参看过附表', 'hard-appendix': '多方向难例附表', other: '其它' }
const fixed = (value, digits = 4) => value === null || value === undefined ? 'N/A' : value.toFixed(digits)
const seconds = value => fixed(value / 1000, 3)
const mib = value => fixed(value / 1048576, 1)
const metric = (bucket, key) => `${fixed(bucket[key])} (n=${bucket.n})`
const count = (bucket, name, rate) => `${bucket[name]}/${bucket.n} = ${fixed(bucket[rate])}`

function replaceBlock(markdown, name, table) {
  const begin = `<!-- generated:${name} -->`
  const end = `<!-- /generated:${name} -->`
  const start = markdown.indexOf(begin)
  const stop = markdown.indexOf(end)
  if (start < 0 || stop < start) throw new Error(`报告缺少生成标记：${name}`)
  const newline = markdown.includes('\r\n') ? '\r\n' : '\n'
  return markdown.slice(0, start + begin.length) + newline + table.replace(/\n/g, newline) + newline + markdown.slice(stop)
}

function combineCount(datasets, ranker, key, countName, rateName) {
  const rows = datasets.map(dataset => dataset.rankers[ranker][key])
  const n = rows.reduce((sum, row) => sum + row.n, 0)
  const value = rows.reduce((sum, row) => sum + row[countName], 0)
  return { n, [countName]: value, [rateName]: n ? value / n : null }
}

function combineRanker(datasets, ranker) {
  const rows = datasets.map(dataset => dataset.rankers[ranker])
  const n = rows.reduce((sum, row) => sum + row.n, 0)
  const out = { n }
  for (const k of K) for (const name of ['recall_any', 'recall_all', 'ndcg_any']) {
    const key = `${name}@${k}`
    out[key] = n ? rows.reduce((sum, row) => sum + row[key] * row.n, 0) / n : null
  }
  out.emptyReturn = combineCount(datasets, ranker, 'emptyReturn', 'empty', 'emptyRate')
  out.firstWrong = combineCount(datasets, ranker, 'firstWrong', 'wrong', 'wrongRate')
  out.correctRejection = combineCount(datasets, ranker, 'correctRejection', 'correct', 'correctRejectionRate')
  out.falseRecall = combineCount(datasets, ranker, 'falseRecall', 'falseRecalled', 'falseRecallRate')
  return out
}

function overview(result) {
  const holdouts = result.datasets.filter(dataset => dataset.role === 'holdout')
  const lines = [`本次评测使用 ${result.datasets.length} 份数据，排序为 ${codeList(result.config.rankers)}。`]
  if (holdouts.length) {
    lines.push(`主表汇总 ${holdouts.length} 份冻结留出集（${codeList(holdouts.map(dataset => dataset.data.path))}）。召回指标按各数据集正例数加权，拒答和错误率直接合并原始计数。`)
  }
  if (holdouts.length < result.datasets.length) lines.push('留出集以外的数据只在分数据集的表中列出。')
  return lines.join('')
}

function mainTable(result) {
  const datasets = result.datasets.filter(dataset => dataset.role === 'holdout')
  if (!datasets.length) return '本次结果没有冻结留出集，留出集合计未做。'
  const lines = [
    '| 排序 | recall_any@1 | recall_any@3 | recall_any@5 | recall_any@10 | recall_all@5 | ndcg_any@5 | 正例空返回率 | 首位错率 | 正确拒答率 | 误召回率 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ]
  for (const ranker of result.config.rankers) {
    const m = combineRanker(datasets, ranker)
    lines.push(`| \`${ranker}\` | ${K.map(k => metric(m, `recall_any@${k}`)).join(' | ')} | ${metric(m, 'recall_all@5')} | ${metric(m, 'ndcg_any@5')} | ${count(m.emptyReturn, 'empty', 'emptyRate')} | ${count(m.firstWrong, 'wrong', 'wrongRate')} | ${count(m.correctRejection, 'correct', 'correctRejectionRate')} | ${count(m.falseRecall, 'falseRecalled', 'falseRecallRate')} |`)
  }
  return lines.join('\n')
}

function datasetSummary(result) {
  const lines = [
    '| 数据集 | 排序 | recall_any@5 | recall_all@5 | ndcg_any@5 | 正例空返回率 | 首位错率 | 正确拒答率 | 误召回率 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ]
  for (const dataset of result.datasets) for (const ranker of result.config.rankers) {
    const m = dataset.rankers[ranker]
    lines.push(`| \`${dataset.data.path}\` | \`${ranker}\` | ${metric(m, 'recall_any@5')} | ${metric(m, 'recall_all@5')} | ${metric(m, 'ndcg_any@5')} | ${count(m.emptyReturn, 'empty', 'emptyRate')} | ${count(m.firstWrong, 'wrong', 'wrongRate')} | ${count(m.correctRejection, 'correct', 'correctRejectionRate')} | ${count(m.falseRecall, 'falseRecalled', 'falseRecallRate')} |`)
  }
  return lines.join('\n')
}

function scopeTable(result) {
  const lines = [
    '| 数据集 | 角色 | 事实 | 已失效事实 | 总用例 | 检索计分 | 正例 | 负例 | 便签适配 | 非检索协议未做 |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ]
  for (const dataset of result.datasets) {
    const s = dataset.scope
    lines.push(`| \`${dataset.data.path}\` | ${ROLE[dataset.role] || dataset.role} | ${s.seedFacts} | ${s.invalidatedFacts} | ${s.cases} | ${s.evaluated} | ${s.positive} | ${s.negative} | ${s.stagingAdapted} | ${s.nonRetrievalUnsupported} |`)
  }
  return lines.join('\n')
}

function dataTable(result) {
  const lines = ['| 数据集 | 字节数 | SHA-256 | 外部事实库 |', '| --- | ---: | --- | --- |']
  for (const dataset of result.datasets) {
    const d = dataset.data
    const source = d.seedFactsSource
      ? `\`${d.seedFactsSource.path}\`；引用 \`${d.seedFactsSource.reference}\`；解析=${d.seedFactsSource.resolution}；SHA-256=\`${d.seedFactsSource.sha256}\``
      : '内联 seedFacts'
    lines.push(`| \`${d.path}\` | ${d.bytes} | \`${d.sha256}\` | ${source} |`)
  }
  return lines.join('\n')
}

function positiveByCategory(result) {
  const lines = [
    '| 数据集 | 排序 | category | recall_any@5 | recall_all@5 | ndcg_any@5 | 空返回率 | 首位错率 |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: | ---: |'
  ]
  for (const dataset of result.datasets) for (const ranker of result.config.rankers) {
    const m = dataset.rankers[ranker]
    for (const [category, bucket] of Object.entries(m.byCategory)) {
      const empty = m.emptyReturn.byCategory[category]
      const wrong = m.firstWrong.byCategory[category] || { n: 0, wrong: 0, wrongRate: null }
      lines.push(`| \`${dataset.data.path}\` | \`${ranker}\` | ${category} | ${metric(bucket, 'recall_any@5')} | ${metric(bucket, 'recall_all@5')} | ${metric(bucket, 'ndcg_any@5')} | ${count(empty, 'empty', 'emptyRate')} | ${count(wrong, 'wrong', 'wrongRate')} |`)
    }
  }
  return lines.join('\n')
}

function negativeByCategory(result) {
  const lines = ['| 数据集 | 排序 | category | 正确拒答率 | 误召回率 |', '| --- | --- | --- | ---: | ---: |']
  for (const dataset of result.datasets) for (const ranker of result.config.rankers) {
    const m = dataset.rankers[ranker]
    for (const [category, bucket] of Object.entries(m.correctRejection.byCategory)) {
      const wrong = m.falseRecall.byCategory[category]
      lines.push(`| \`${dataset.data.path}\` | \`${ranker}\` | ${category} | ${count(bucket, 'correct', 'correctRejectionRate')} | ${count(wrong, 'falseRecalled', 'falseRecallRate')} |`)
    }
  }
  return lines.join('\n')
}

function allK(result) {
  const lines = ['| 数据集 | 排序 | 指标 | @1 | @3 | @5 | @10 |', '| --- | --- | --- | ---: | ---: | ---: | ---: |']
  for (const dataset of result.datasets) for (const ranker of result.config.rankers) {
    const m = dataset.rankers[ranker]
    for (const name of ['recall_any', 'recall_all', 'ndcg_any']) {
      lines.push(`| \`${dataset.data.path}\` | \`${ranker}\` | ${name} | ${K.map(k => metric(m, `${name}@${k}`)).join(' | ')} |`)
    }
  }
  return lines.join('\n')
}

function nonRetrieval(result) {
  const lines = ['| 数据集 | category | 未做题数 | mode 分布 |', '| --- | --- | ---: | --- |']
  for (const dataset of result.datasets) {
    const s = dataset.scope
    const entries = Object.entries(s.nonRetrievalByCategory)
    if (!entries.length) {
      lines.push(`| \`${dataset.data.path}\` | 无 | 0 | 无 |`)
      continue
    }
    for (const [category, n] of entries) {
      const modeCounts = s.nonRetrievalByCategoryMode?.[category]
      if (!modeCounts) throw new Error(`${dataset.data.path} 缺少 ${category} 的逐类 mode 统计`)
      const modeEntries = Object.entries(modeCounts)
      const total = modeEntries.reduce((sum, [, count]) => sum + count, 0)
      if (total !== n) throw new Error(`${dataset.data.path} 的 ${category} mode 合计 ${total} 不等于题数 ${n}`)
      const modes = modeEntries.map(([mode, count]) => `${mode}=${count}`).join('；')
      lines.push(`| \`${dataset.data.path}\` | ${category} | ${n} | ${modes} |`)
    }
  }
  return lines.join('\n')
}

function updateModes(result) {
  const lines = ['| 数据集 | mode | 题数 |', '| --- | --- | ---: |']
  for (const dataset of result.datasets) {
    const entries = Object.entries(dataset.scope.updateByMode || {})
    if (!entries.length) lines.push(`| \`${dataset.data.path}\` | 无更新类题 | 0 |`)
    else for (const [mode, n] of entries) lines.push(`| \`${dataset.data.path}\` | ${mode} | ${n} |`)
  }
  return lines.join('\n')
}

function runtime(result) {
  const lines = ['| 数据集 | 总耗时（秒） | 排序函数累计耗时（秒） | 采样 RSS 峰值（MiB） |', '| --- | ---: | --- | ---: |']
  for (const dataset of result.datasets) {
    const times = result.config.rankers.map(ranker => `${ranker}=${seconds(dataset.rankers[ranker].recallMs)}`).join('；')
    lines.push(`| \`${dataset.data.path}\` | ${seconds(dataset.runtime.totalMs)} | ${times} | ${mib(dataset.runtime.peakRssBytes)} |`)
  }
  lines.push(`| **整次运行** | **${seconds(result.runtime.totalMs)}** | 见上 | **${mib(result.runtime.peakRssBytes)}** |`)
  return lines.join('\n') + `\n\nNode ${result.runtime.node}；平台 ${result.runtime.platform}。数据集耗时包含各自读取、建库和清理；整次运行耗时还包含参数处理。`
}

function reproduceBlock(result) {
  const cont = ' ' + String.fromCharCode(92)
  return [
    '```sh',
    'git clone https://github.com/Tobi1chi/pa-mem-bench.git ../pa-mem-bench',
    'node --max-old-space-size=1536 tools/eval-pa-mem-bench.mjs' + cont,
    ...result.datasets.map(dataset => '  --data ' + shellArg('../pa-mem-bench/datasets/' + dataset.data.path) + cont),
    `  --rankers ${shellArg(result.config.rankers.join(','))}` + cont,
    '  --out docs/reports/pa-mem-bench-results.json',
    'node tools/render-pa-mem-bench-report.mjs',
    'node tools/render-pa-mem-bench-report.mjs --check',
    '```'
  ].join('\n')
}

export function renderPaMemBenchReport(result, markdown) {
  let out = markdown
  for (const [name, table] of [
    ['overview', overview(result)],
    ['holdout-main', mainTable(result)], ['dataset-summary', datasetSummary(result)],
    ['scope', scopeTable(result)], ['data', dataTable(result)],
    ['positive-by-category', positiveByCategory(result)], ['negative-by-category', negativeByCategory(result)],
    ['all-k', allK(result)], ['non-retrieval', nonRetrieval(result)],
    ['update-modes', updateModes(result)], ['runtime', runtime(result)],
    ['reproduce', reproduceBlock(result)]
  ]) out = replaceBlock(out, name, table)
  return out
}

const invoked = isMainModule(import.meta.url)
if (invoked) {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const resultPath = path.join(root, 'docs/reports/pa-mem-bench-results.json')
  const reportPath = path.join(root, 'docs/reports/pa-mem-bench-zh.md')
  const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'))
  const original = fs.readFileSync(reportPath, 'utf8')
  const rendered = renderPaMemBenchReport(result, original)
  if (process.argv.includes('--check')) {
    if (rendered !== original) {
      console.error('报告与结果 JSON 不一致；运行 node tools/render-pa-mem-bench-report.mjs')
      process.exitCode = 1
    }
  } else fs.writeFileSync(reportPath, rendered, 'utf8')
}
