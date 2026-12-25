import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { buildCorpus, loadEvalV2, ROOT } from './lib/eval-v2-corpus.mjs'
import { loadAll } from '../packages/core/lib/self-experience.js'
import { readEnv } from '../packages/core/lib/env.js'
import { hybridRank, topicFocus } from '../packages/core/lib/hybrid-recall.js'
import { explicitEvidenceAllows } from '../packages/core/lib/verified-recall.js'
import { candidatesFor, judgeCandidates, reviewCandidate, recallLocal } from '../packages/core/lib/local-recall.js'
import { safeRemove, tmpDir } from '../tests/_safety.mjs'

const args = process.argv.slice(2)
const arg = (name, fallback) => args.find(a => a.startsWith('--' + name + '='))?.split('=').slice(1).join('=') ?? fallback
const split = arg('split', 'dev'), port = Number(arg('port', '18473'))
const trace = arg('trace', '')
const guard = arg('guard', 'semantic')
if (!['literal', 'semantic'].includes(guard)) throw Error('unknown guard')
const check = args.includes('--check')
const prod = args.includes('--prod')   // 用生产入口 recallLocal 计分，而不是在评测里重写一遍判定
const review = arg('review', check ? 'grounded' : 'binary')
if (check && review === 'binary') throw Error('--check requires an evidence review')
if (!['contrast', 'grounded', 'premise', 'binary', 'event'].includes(review)) throw Error('unknown review mode')
if (review === 'event' && !prod) throw Error('event requires --prod')
const dir = tmpDir('whale-local-judge-')
try {
  let corpus, cases
  if (split === 'external') {
    if (!prod) throw Error('external fixtures require --prod')
    const bytes = fs.readFileSync(arg('fixture', ''))
    const digest = crypto.createHash('sha256').update(bytes).digest('hex')
    if (digest !== arg('sha256', '').toLowerCase()) throw Error('External fixture digest mismatch')
    const data = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/u, ''))
    corpus = { experiences: data.experiences, operations: [] }
    cases = data.cases
    const ids = new Set(corpus.experiences.map(e => e.id))
    if (!cases.length || ids.size !== corpus.experiences.length || new Set(cases.map(c => c.id)).size !== cases.length ||
      cases.some(c => !c.id || typeof c.query !== 'string' || !c.query.trim() || (c.expect !== null && !ids.has(c.expect)))) {
      throw Error('Invalid external evaluation cases')
    }
  } else if (['dev', 'holdout'].includes(split)) {
    const v2 = loadEvalV2()
    corpus = v2.corpus
    cases = v2.caseFile.cases.filter(c => c.split === split && (c.expect != null || ['none', 'near'].includes(c.type)))
  } else if (['v3', 'pairs', 'smoke'].includes(split)) {
    const name = { v3: 'recall-blind-v3.json', pairs: 'recall-pairs-v4.json', smoke: 'recall-premise-smoke.json' }[split]
    const raw = fs.readFileSync(path.join(ROOT, 'eval', name), 'utf8').replaceAll('\r\n', '\n')
    const sha = crypto.createHash('sha256').update(raw).digest('hex')
    const frozen = fs.readFileSync(path.join(ROOT, 'eval', name.replace('.json', '.sha256')), 'utf8').trim().split(/\s+/)[0]
    if (sha !== frozen) throw Error('Fixture digest mismatch')
    const data = JSON.parse(raw)
    corpus = { experiences: data.experiences, operations: [] }
    cases = data.cases
  } else throw Error('Unknown split')
  const { memoryDir } = buildCorpus(dir, corpus)
  const rows = loadAll(memoryDir).filter(row => !row.sealed)
  const results = []
  let index = 0
  async function worker() {
    while (index < cases.length) {
      const c = cases[index++]
      const start = performance.now()
      if (prod) {
        const out = await recallLocal(memoryDir, c.query, { port, context: c.prev || '', review, limit: 10, deep: true })
        results.push({ elapsedMs: Math.round(performance.now() - start), case: c.id, expected: c.expect,
          ...(split === 'external' ? { type: c.type, sub: c.sub } : {}),
          prod: { ids: out.items.map(i => i.id), status: out.status } })
        continue
      }
      const candidates = candidatesFor(rows, c.query, c.prev, review)
      const judged = await judgeCandidates(candidates, c.query, c.prev, port)
      const selected = candidates.find(candidate => candidate.id === judged.id)
      const focus = topicFocus(rows, c.query, c.prev)
      const explicit = selected && (!focus || focus.has(selected.id))
        ? explicitEvidenceAllows(c.query, selected.fields.map(f => f.text), c.prev, guard) : false
      const lexical = hybridRank({ rows, query: c.query, context: c.prev, verified: true, limit: 10 })
        .map(r => r.id)
      let witness = null
      if (review !== 'binary' && selected && !lexical.includes(selected.id) && explicit && Math.min(judged.confirmation, judged.choice) >= 0.9) {
        witness = await reviewCandidate(selected, c.query, c.prev, port, review)
      }
      let prodRecall = null
      if (prod) {
        const out = await recallLocal(() => rows.filter(r => !r.sealed), c.query, { port, context: c.prev || '', review, limit: 10 })
        prodRecall = { ids: out.items.map(i => i.id), status: out.status }
      }
      results.push({ elapsedMs: Math.round(performance.now() - start), case: c.id, expected: c.expect, pool: candidates.map(x => x.id), explicit, lexical, ...judged, witness, ...(prodRecall ? { prod: prodRecall } : {}) })
    }
  }
  // Let all outstanding requests finish before disposing of the fixture on failure.
  const workers = await Promise.allSettled(Array.from({ length: Math.max(1, Number(readEnv('EVAL_WORKERS')) || 4) }, worker))
  const failure = workers.find(w => w.status === 'rejected')
  if (failure) throw failure.reason
  if (trace) fs.writeFileSync(trace, JSON.stringify(results), { flag: 'wx' })
  const positives = results.filter(r => r.expected != null)
  const negatives = results.filter(r => r.expected == null)
  const stages = {}
  for (const threshold of (prod ? [] : [-1, 0, 0.9, 0.99])) {
    const take = r => r.id != null && (threshold === -1 || (r.confirmation > 0 && r.confirmation >= threshold && r.choice >= threshold))
    stages[threshold === -1 ? 'selection' : 'confirmed-' + threshold] = {
      correct: positives.filter(r => take(r) && r.id === r.expected).length,
      wrongEvent: positives.filter(r => take(r) && r.id !== r.expected).length,
      falseRecall: negatives.filter(take).length }
  }
  for (const threshold of (prod ? [] : [0, 0.9, 0.99])) {
    const ids = r => [...new Set([...r.lexical, ...(r.id && r.explicit && r.confirmation > 0 && Math.min(r.choice, r.confirmation) >= threshold ? [r.id] : [])])].slice(0, 10)
    stages['combined-' + threshold] = {
      correct: positives.filter(r => ids(r).includes(r.expected)).length,
      wrongEvent: positives.filter(r => ids(r).length && !ids(r).includes(r.expected)).length,
      falseRecall: negatives.filter(r => ids(r).length).length,
      top1: positives.filter(r => ids(r)[0] === r.expected).length }
  }
  if (!prod && review !== 'binary') {
    const ids = r => [...new Set([...r.lexical, ...(r.witness ? [r.id] : [])])].slice(0, 10)
    const reviewed = { correct: positives.filter(r => ids(r).includes(r.expected)).length,
      wrongEvent: positives.filter(r => ids(r).length && !ids(r).includes(r.expected)).length,
      withOtherIds: positives.filter(r => ids(r).some(id => id !== r.expected)).length,
      falseRecall: negatives.filter(r => ids(r).length).length, top1: positives.filter(r => ids(r)[0] === r.expected).length,
      top3: positives.filter(r => ids(r).slice(0, 3).includes(r.expected)).length }
    stages[review === 'premise' ? 'premise' : 'grounded'] = reviewed
    if (check && (reviewed.correct < Math.ceil(positives.length * 0.9) || reviewed.falseRecall > 0)) process.exitCode = 1
  }
  if (prod) {
    const ids = r => (r.prod ? r.prod.ids : [])
    stages.prod = { correct: positives.filter(r => ids(r).includes(r.expected)).length,
      top1: positives.filter(r => ids(r)[0] === r.expected).length,
      top3: positives.filter(r => ids(r).slice(0, 3).includes(r.expected)).length,
      falseRecall: negatives.filter(r => ids(r).length).length }
    if (split === 'external') {
      const groups = new Map()
      for (const row of negatives) {
        const name = [row.type, row.sub].filter(Boolean).join('/')
        const group = groups.get(name) || { count: 0, falseRecall: 0 }
        group.count++
        if (ids(row).length) group.falseRecall++
        groups.set(name, group)
      }
      stages.prod.negativeGroups = Object.fromEntries(groups)
    }
    if (check && (stages.prod.correct < Math.ceil(positives.length * 0.9) || stages.prod.falseRecall > 0)) process.exitCode = 1
  }
  const durations = results.map(r => r.elapsedMs).sort((a, b) => a - b)
  const percentile = p => durations[Math.ceil(durations.length * p) - 1]
  console.log(JSON.stringify({ latencyMs: { p50: percentile(0.5), p95: percentile(0.95) }, split, review, guard, positives: positives.length, negatives: negatives.length,
    candidateHits: prod ? null : positives.filter(r => r.pool.includes(r.expected)).length, stages }, null, 2))
} finally {
  safeRemove(dir)
}
