#!/usr/bin/env node
// LoCoMo 报告中的所有结果表只从完整精度 JSON 渲染，避免手抄数字。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMainModule } from './lib/is-main.mjs'

const K = [1, 3, 5, 10]
const METRICS = ['recall_any', 'recall_all', 'ndcg_any']
const fixed = value => value === null || value === undefined ? 'N/A' : value.toFixed(4)
const seconds = value => fixed(value / 1000)
const bytes = value => value.toLocaleString('en-US')
const mib = value => (value / 1048576).toFixed(1)
const categoryName = category => ({ 1: '1 多跳', 2: '2 时间', 3: '3 开放域', 4: '4 单跳', 5: '5 对抗' })[category] || category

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
  return markdown.slice(0, start + begin.length) + newline + table.replace(/\n/g, newline) + newline + markdown.slice(stop)
}

function mainTable(result) {
  const lines = [
    '| 排序 | recall_any@5 | recall_all@10 | 第 5 类空返回率（越高越好） |',
    '| --- | ---: | ---: | ---: |'
  ]
  for (const ranker of rankersOf(result)) {
    const m = result.rankers[ranker]
    const empty = m.emptyReturn.adversarial
    lines.push(`| \`${ranker}\` | ${fixed(m['recall_any@5'])} (n=${m.n}) | ${fixed(m['recall_all@10'])} (n=${m.n}) | ${empty.empty}/${empty.n} = ${fixed(empty.rate)} |`)
  }
  return lines.join('\n')
}

// 是否真的写过库，看实际写入的经历数，不从排序方式推断：空输入选了 literal 也没有建库
const STORE_RANKERS = new Set(['literal', 'hybrid', 'search'])
const storeRankers = result => rankersOf(result).filter(ranker => STORE_RANKERS.has(ranker))
const wroteStore = result => storeRankers(result).length > 0 && Number(result.conversations?.experiences) > 0

function storeNote(result) {
  const stores = storeRankers(result).join('/')
  if (wroteStore(result)) return `是（${stores} 需要临时库）`
  if (stores) return `否（选了 ${stores}，但输入里没有可写入的经历）`
  return '否（仅完整排序，没有调用写接口或创建临时库）'
}

// 开头那句、耗时说明、复现命令都按本次实际运行的排序生成，只跑部分排序时不会写成四种
const COUNT_ZH = ['零', '一', '两', '三', '四', '五']

function introBlock(result) {
  const rankers = rankersOf(result)
  const count = COUNT_ZH[rankers.length] ?? String(rankers.length)
  return `本报告记录当前代码在 LoCoMo ${result.conversations.selected} 段对话、输入里全部 ${result.questions.selected} 道题上的${count}种排序基线（${rankers.map(ranker => '`' + ranker + '`').join('、')}）。`
}

const METHODS = {
  bm25: '直接调用 core 的 `buildIndex`、`bm25Scores`、`tokensOf`、`variantsOf`，对当前段对话的全部会话排序；同分和零分按语料原顺序。',
  fusion: '复用 LongMemEval 工具中的 core 排序组合。BM25 与 `corpusEmbedder` 的 PPMI 分布向量分别排序，正分候选按 `1 / (61 + rank)` 做 RRF，同分按语料原顺序。这里没有语义模型或外部请求。',
  literal: '公开默认召回，只看实际返回顺序，不补入未召回文档。',
  hybrid: '公开 `hybrid` 召回，只看实际返回顺序，不补入未召回文档。',
  search: '每段对话单独建库，开启 `isoDates` 和 `episode`，每个会话一组。按 `searchMemory` 装填前的组名次排序，只保留正分组，按会话序号对回会话。'
}

function methodsBlock(result) {
  const lines = rankersOf(result).map(ranker => {
    if (!Object.hasOwn(METHODS, ranker)) throw new Error(`缺少排序方式说明：${ranker}`)
    return `- \`${ranker}\`：${METHODS[ranker]}`
  })
  return ['本次运行的排序方式如下。', '', ...lines].join('\n')
}

function storeBlock(result) {
  const stores = storeRankers(result)
  const rule = stores.length ? `${stores.map(ranker => '`' + ranker + '`').join('、')} 需要临时隔离库` : '本次排序无需建库'
  return `- 每段对话独立处理，${rule}。` + '每个 `session_N` 是一篇文档，文档 id 为规范形式 `session_N`（N 是正的安全整数，不用前导零，数值不能重复）；会话按 N 的数值顺序排列。'
}

function runtimeNote(result) {
  return wroteStore(result)
    ? '总耗时包含输入哈希、流式解析、建库、召回和临时目录清理。'
    : '总耗时包含输入哈希、流式解析和排序；这次没有建库。'
}

function reproduceBlock(result) {
  const cont = ' ' + String.fromCharCode(92)
  return [
    '```sh',
    'node --max-old-space-size=1536 tools/eval-locomo.mjs' + cont,
    '  --data ../data/locomo10.json' + cont,
    `  --rankers ${rankersOf(result).join(',')}` + cont,
    '  --out docs/reports/locomo-results.json',
    '',
    'node tools/render-locomo-report.mjs',
    'node tools/render-locomo-report.mjs --check',
    '```'
  ].join('\n')
}

function scopeTable(result) {
  const q = result.questions
  const c = result.conversations
  const rows = [
    ['对话段数', c.selected], ['会话文档数', c.sessions], ['对话轮数', c.turns],
    ['超过写入上限而分段的会话数', c.splitSessions], ['实际写入经历数', c.experiences],
    ['是否实际写库', storeNote(result)],
    ['全部题目', q.selected],
    ...Object.entries(q.selectedByCategory).map(([category, n]) => [`第 ${category} 类题目`, n]),
    ['1–4 类无有效证据会话而排除出召回指标', q.excludedAnswerableNoCorrectEvidence],
    ['1–4 类召回指标分母', q.metricDenominator]
  ]
  return ['| 项目 | n |', '| --- | ---: |', ...rows.map(([name, n]) => `| ${name} | ${n} |`)].join('\n')
}

function dataTable(result) {
  return [
    '| 文件 | 字节数 | SHA-256 |',
    '| --- | ---: | --- |',
    `| \`${result.data.path}\` | ${result.data.bytes} | \`${result.data.sha256}\` |`
  ].join('\n')
}

function evidenceTable(result) {
  const lines = [
    '| 类别 | 题数 | 证据项 | 有效会话项 | 坏格式 | 未知会话 | 轮次越界 | 受影响题 | 无证据题 | 无有效会话题 |',
    '| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |'
  ]
  const e = result.evidence
  for (const [category, b] of Object.entries(e.byCategory)) {
    lines.push(`| ${categoryName(category)} | ${b.questions} | ${b.entries} | ${b.validSessionEntries} | ${b.malformed} | ${b.unknownSession} | ${b.turnOutOfRange} | ${b.affectedQuestions} | ${b.noEvidenceQuestions} | ${b.noValidSessionQuestions} |`)
  }
  lines.push(`| **全部** | **${result.questions.selected}** | **${e.entries}** | **${e.validSessionEntries}** | **${e.malformed}** | **${e.unknownSession}** | **${e.turnOutOfRange}** | **${e.affectedQuestions}** | **${e.noEvidenceQuestions}** | **${e.noValidSessionQuestions}** |`)
  return lines.join('\n')
}

function byCategoryTable(result) {
  const lines = [
    '| 排序 | 类别 | 指标 | @1 | @3 | @5 | @10 |',
    '| --- | --- | --- | ---: | ---: | ---: | ---: |'
  ]
  for (const ranker of rankersOf(result)) {
    const byType = result.rankers[ranker].byType
    for (const [category, bucket] of Object.entries(byType)) {
      for (const metric of METRICS) {
        const cells = K.map(k => `${fixed(bucket[`${metric}@${k}`])} (n=${bucket.n})`)
        lines.push(`| \`${ranker}\` | ${categoryName(category)} | ${metric} | ${cells.join(' | ')} |`)
      }
    }
  }
  return lines.join('\n')
}

function allKTable(result) {
  const lines = [
    '| 排序 | 指标 | @1 | @3 | @5 | @10 |',
    '| --- | --- | ---: | ---: | ---: | ---: |'
  ]
  for (const ranker of rankersOf(result)) {
    const m = result.rankers[ranker]
    for (const metric of METRICS) {
      const cells = K.map(k => `${fixed(m[`${metric}@${k}`])} (n=${m.n})`)
      lines.push(`| \`${ranker}\` | ${metric} | ${cells.join(' | ')} |`)
    }
  }
  return lines.join('\n')
}

function emptyTable(result) {
  const lines = [
    '| 排序 | 类别 | 空返回 | n | 空返回率 |',
    '| --- | --- | ---: | ---: | ---: |'
  ]
  for (const ranker of rankersOf(result)) {
    const answerable = result.rankers[ranker].emptyReturn.answerable
    for (const [category, b] of Object.entries(answerable.byType)) {
      lines.push(`| \`${ranker}\` | ${categoryName(category)} | ${b.empty} | ${b.n} | ${fixed(b.rate)} |`)
    }
    lines.push(`| \`${ranker}\` | **1–4 类合计** | **${answerable.empty}** | **${answerable.n}** | **${fixed(answerable.rate)}** |`)
    const adversarial = result.rankers[ranker].emptyReturn.adversarial
    lines.push(`| \`${ranker}\` | **5 对抗（越高越好）** | **${adversarial.empty}** | **${adversarial.n}** | **${fixed(adversarial.rate)}** |`)
  }
  return lines.join('\n')
}

function firstWrongTable(result) {
  const lines = [
    '| 排序 | 类别 | 非空返回 n | 首位错 | 首位错率 |',
    '| --- | --- | ---: | ---: | ---: |'
  ]
  for (const ranker of rankersOf(result)) {
    const first = result.rankers[ranker].firstWrong
    for (const [category, b] of Object.entries(first.byType)) {
      lines.push(`| \`${ranker}\` | ${categoryName(category)} | ${b.n} | ${b.wrong} | ${fixed(b.rate)} |`)
    }
    lines.push(`| \`${ranker}\` | **1–4 类合计** | **${first.n}** | **${first.wrong}** | **${fixed(first.rate)}** |`)
  }
  return lines.join('\n')
}

function adversarialTable(result) {
  const lines = [
    '| 排序 | 第 5 类非空返回 n | 首位是证据会话 | 比例 |',
    '| --- | ---: | ---: | ---: |'
  ]
  for (const ranker of rankersOf(result)) {
    const first = result.rankers[ranker].adversarialFirstEvidence
    lines.push(`| \`${ranker}\` | ${first.n} | ${first.hit} | ${fixed(first.rate)} |`)
  }
  return lines.join('\n')
}

function runtimeTable(result) {
  return [
    '| 项目 | 值 |',
    '| --- | ---: |',
    `| 总耗时（秒） | ${seconds(result.runtime.totalMs)} |`,
    `| 采样 RSS 峰值（字节） | ${bytes(result.runtime.peakRssBytes)} |`,
    `| 采样 RSS 峰值（MiB） | ${mib(result.runtime.peakRssBytes)} |`,
    `| Node | ${result.runtime.node} |`,
    `| 平台 | ${result.runtime.platform} |`,
    ...rankersOf(result).map(ranker => `| \`${ranker}\` 排序函数累计耗时（秒） | ${seconds(result.rankers[ranker].recallMs)} |`)
  ].join('\n')
}

export function renderLocomoReport(result, markdown) {
  let out = markdown
  for (const [name, table] of [
    ['main', mainTable(result)], ['scope', scopeTable(result)], ['data', dataTable(result)],
    ['evidence', evidenceTable(result)], ['by-category', byCategoryTable(result)],
    ['all-k', allKTable(result)], ['empty', emptyTable(result)],
    ['first-wrong', firstWrongTable(result)], ['adversarial-first', adversarialTable(result)],
    ['runtime', runtimeTable(result)],
    ['store', storeBlock(result)], ['methods', methodsBlock(result)],
    ['intro', introBlock(result)], ['runtime-note', runtimeNote(result)], ['reproduce', reproduceBlock(result)]
  ]) out = replaceBlock(out, name, table)
  return out
}

const invoked = isMainModule(import.meta.url)
if (invoked) {
  const args = process.argv.slice(2)
  if (args.some(arg => arg !== '--check') || args.length > 1) {
    console.error('用法：node tools/render-locomo-report.mjs [--check]')
    process.exitCode = 2
  } else {
    try {
      const root = fileURLToPath(new URL('../', import.meta.url))
      const resultPath = path.join(root, 'docs/reports/locomo-results.json')
      const reportPath = path.join(root, 'docs/reports/locomo-zh.md')
      const result = JSON.parse(fs.readFileSync(resultPath, 'utf8'))
      const original = fs.readFileSync(reportPath, 'utf8')
      const rendered = renderLocomoReport(result, original)
      if (args[0] === '--check') {
        if (rendered !== original) {
          console.error('报告表格与结果 JSON 不一致；运行 node tools/render-locomo-report.mjs')
          process.exitCode = 1
        }
      } else {
        fs.writeFileSync(reportPath, rendered, 'utf8')
      }
    } catch (error) {
      console.error(error.stack || error.message || String(error))
      process.exitCode = 1
    }
  }
}
