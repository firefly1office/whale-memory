import { clipText } from './text-boundary.js'
import { loadAll, recall } from './self-experience.js'
import { readOnlyOptions } from './recall-view.js'
import { tokensOf, buildIndex, bm25Scores } from './hybrid-recall.js'
import { queryTerms, matchedTerms, contentUnits, coverage } from './query-match.js'
import { evidenceWindows } from './evidence-windows.js'
import { beforeImaginedLabel } from './event-evidence.js'
import { withConsistentRead } from './consistent-read.js'

// 0.40：每个字段先截掉「（想象）」标签及其后面的部分——候选和它的原文窗口都不从想象里出（见 event-evidence.js）。
// 没有标签的字段逐字不变。
function searchableText(row) {
  const t = row.then
  const f = (v) => (typeof v === 'string' && v ? beforeImaginedLabel(v) : v)
  return [f(t.text), f(t.thought), ...(t.feeling || []).map(f), f(t.quote?.text), f(t.quote?.source),
    ...row.later.flatMap(note => [f(note.thought), ...(note.feeling || []).map(f)])].filter(Boolean).join('\n')
}

function candidateEvidence(text, query, matched) {
  const { windows } = evidenceWindows(text, query, matched, 240, 2)
  if (windows.length) return windows
  const prefix = clipText(text, 240)
  return [{ offset: 0, end: prefix.length, text: prefix }]
}

export function recallWithCandidates(dir, query, opts = {}) {
  // 基础命中和候选池是两次读取，必须作为一个整体重试。
  return withConsistentRead(dir, () => recallWithCandidatesOnce(dir, query, opts))
}

function recallWithCandidatesOnce(dir, query, opts = {}) {
  const options = readOnlyOptions(opts)
  const { k = 3, floor = 1 / 3 } = options
  if (!Number.isSafeInteger(k) || k < 0) throw new RangeError('k must be a non-negative integer')
  if (!Number.isFinite(floor) || floor < 0 || floor > 1) throw new RangeError('floor must be between 0 and 1')
  const hits = recall(dir, query, options)
  const seen = new Set(hits.map(row => row.id))
  const { terms } = queryTerms(query)
  if (!k || !terms.size) return { hits, candidates: [] }
  const pool = loadAll(dir, { asOf: options.asOf, backend: options.backend }).filter(row => !row.sealed && !seen.has(row.id))
  const texts = pool.map(searchableText)
  const scores = bm25Scores(buildIndex(texts), tokensOf(query))
  const threshold = floor * scores.reduce((max, s) => Math.max(max, s), 0)
  const units = contentUnits(query)
  const ranked = []
  for (let i = 0; i < pool.length; i++) {
    if (scores[i] <= 0 || scores[i] < threshold) continue
    const matched = [...matchedTerms(terms, texts[i])]
    if (matched.length) ranked.push({ i, matched, score: scores[i] })
  }
  ranked.sort((a,b) => b.score - a.score || String(pool[b.i].at).localeCompare(String(pool[a.i].at)) || pool[a.i].id.localeCompare(pool[b.i].id))
  const candidates = ranked.slice(0, Math.min(k, 5)).map(({ i, matched, score }) => ({
    id: pool[i].id, day: pool[i].day, score, matched, cover: coverage(units, texts[i]),
    evidence: candidateEvidence(texts[i], query, matched), status: 'unconfirmed'
  }))
  return { hits, candidates }
}
