#!/usr/bin/env node
// Default to development data. --check explicitly opens both frozen evaluation sets.
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { recall, loadAll } from '../packages/core/lib/self-experience.js'
import { hybridRank } from '../packages/core/lib/hybrid-recall.js'
import { loadEvalV2, buildCorpus, ROOT } from './lib/eval-v2-corpus.mjs'
import { safeRemove, tmpDir } from '../tests/_safety.mjs'

const args = process.argv.slice(2)
const check = args.includes('--check')
const details = args.includes('--cases')
const split = args.find(a => a.startsWith('--split='))?.slice(8) ?? (check ? 'acceptance' : 'dev')
assert.ok(['dev', 'holdout', 'blind', 'acceptance'].includes(split), 'unknown split')
assert.ok(!check || split === 'acceptance', '--check requires the complete acceptance suite')

// Optional independent replay of an exported baseline checkout, on the same corpus.
const baselineDir = args.find(a => a.startsWith('--baseline-dir='))?.slice('--baseline-dir='.length)
const frozenRecall = baselineDir
  ? (await import(pathToFileURL(path.resolve(baselineDir, 'packages/core/lib/self-experience.js')).href)).recall
  : null

function loadBlind() {
  const file = path.join(ROOT, 'eval/recall-blind-v3.json')
  const raw = fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
  const sha256 = crypto.createHash('sha256').update(raw).digest('hex')
  const frozen = fs.readFileSync(path.join(ROOT, 'eval/recall-blind-v3.sha256'), 'utf8').trim().split(/\s+/)[0]
  assert.equal(sha256, frozen, 'blind fixture changed after freeze')
  const { experiences, cases } = JSON.parse(raw)
  const ids = new Set(experiences.map(e => e.id))
  assert.equal(ids.size, experiences.length)
  assert.equal(new Set(cases.map(c => c.id)).size, cases.length)
  for (const c of cases) {
    assert.ok(c.id && c.query?.trim() && c.type)
    assert.ok(c.expect === null || ids.has(c.expect), 'invalid expectation in ' + c.id)
  }
  assert.equal(cases.filter(c => c.expect !== null).length, 150)
  assert.equal(cases.filter(c => c.expect === null).length, 100)
  return { corpus: { experiences, operations: [] }, cases, sha256 }
}

function stats() {
  return { top1: 0, top3: 0, top10: 0, falseRecalls: 0, privacyFailures: 0, times: [] }
}

function checkEvidence(hit) {
  const witness = hit.hybridEvidence
  assert.ok(witness?.text && witness.source, 'missing source on ' + hit.id)
  const sourceText = witness.source.replace(/\[(\d+)\]/g, '.$1').split('.').reduce((value, key) => value?.[key], hit)
  assert.ok(typeof sourceText === 'string' && sourceText.includes(witness.text), 'excerpt differs from source on ' + hit.id)
}

function rank(ids, expected) {
  const index = ids.indexOf(expected)
  return index < 0 ? null : index + 1
}

function percentiles(stats) {
  const sorted = stats.times.sort((a, b) => a - b)
  const at = p => Number(sorted[Math.ceil(sorted.length * p) - 1].toFixed(2))
  delete stats.times
  return { ...stats, p50ms: at(0.5), p95ms: at(0.95) }
}

function measure(name, corpus, cases, dir) {
  const { memoryDir } = buildCorpus(dir, corpus)
  const visible = loadAll(memoryDir).filter(r => !r.sealed)
  const sealed = new Set(corpus.operations.filter(op => op.op === 'seal').map(op => op.id))
  const markers = [...Object.values(corpus.sealedMarkers ?? {}).flat(), ...(corpus.unsaidMarkers ?? [])]
  const runs = { hybrid: stats(), verified: stats() }
  let positives = 0, negatives = 0, privacyProbes = 0
  const pool = { bm25Top10: 0, merged: 0, gained: 0, lost: 0, bm25FalseRecalls: 0 }
  const perCase = []
  const byType = {}
  for (const [index, c] of cases.entries()) {
    const probe = name !== 'blind' && ['sealed', 'drawer', 'attr'].includes(c.type)
    if (probe) privacyProbes += Number(c.type !== 'attr')
    else if (c.expect === null) negatives++
    else positives++
    const ids = {}
    // Alternate order so neither ranker always gets a warm file cache.
    const order = index % 2 === 0 ? ['hybrid', 'verified'] : ['verified', 'hybrid']
    for (const ranker of order) {
      const s = runs[ranker]
      const start = performance.now()
      const hits = recall(memoryDir, c.query, { ranker, context: c.prev, limit: 10 })
      s.times.push(performance.now() - start)
      if (ranker === 'verified') hits.forEach(checkEvidence)
      ids[ranker] = hits.map(h => h.id)
      const pos = rank(ids[ranker], c.expect)
      if (pos !== null && !probe) {
        s.top1 += Number(pos === 1)
        s.top3 += Number(pos <= 3)
        s.top10++
      }
      if (!probe && c.expect === null && hits.length) s.falseRecalls++
      const exposed = JSON.stringify(hits)
      if (ids[ranker].some(id => sealed.has(id)) || markers.some(m => exposed.includes(m))) s.privacyFailures++
    }
    if (frozenRecall) {
      const original = frozenRecall(memoryDir, c.query, { ranker: 'hybrid', context: c.prev, limit: 10 })
      assert.deepEqual(ids.hybrid, original.map(r => r.id), 'baseline drift on ' + c.id)
    }
    if (probe) continue
    let audit
    const checked = hybridRank({ rows: visible, query: c.query, context: c.prev, limit: 10,
      verified: true, onAudit: record => { audit = record } })
    assert.deepEqual(checked.map(row => row.id), ids.verified, 'diagnostic diverged from public recall')
    assert.ok(Array.isArray(audit?.candidates) && Array.isArray(audit.bm25Ids) && Array.isArray(audit.acceptedIds), 'incomplete diagnostic')
    assert.deepEqual(audit.acceptedIds.slice(0, 10), ids.verified)
    const accepted = audit.candidates.filter(row => row.decision === 'accepted').map(row => row.id)
    assert.deepEqual(new Set(accepted), new Set(audit.acceptedIds))
    const candidates = new Set(audit.candidates.map(row => row.id))
    assert.equal(candidates.size, audit.candidates.length)
    assert.ok(audit.bm25Ids.every(id => candidates.has(id)))
    const base = rank(ids.hybrid, c.expect), result = rank(ids.verified, c.expect)
    const bm25 = rank(audit.bm25Ids, c.expect)
    if (c.expect === null && audit.bm25Ids.length) pool.bm25FalseRecalls++
    const candidate = audit.candidates.find(row => row.id === c.expect)
    const bucket = byType[c.type] ??= { positives: 0, negatives: 0, hybridHits: 0, verifiedHits: 0, verifiedFalseRecalls: 0 }
    if (c.expect === null) {
      bucket.negatives++
      bucket.verifiedFalseRecalls += Number(ids.verified.length > 0)
    } else {
      bucket.positives++
      bucket.hybridHits += Number(base !== null)
      bucket.verifiedHits += Number(result !== null)
      pool.bm25Top10 += Number(bm25 !== null)
      pool.merged += Number(Boolean(candidate))
      pool.gained += Number(base === null && result !== null)
      pool.lost += Number(base !== null && result === null)
    }
    if (details) perCase.push({ id: c.id, type: c.type, expected: c.expect, base, bm25, result,
      reason: c.expect === null ? null : (candidate?.reason ?? 'outside-pool'),
      baselineIds: ids.hybrid, verifiedIds: ids.verified, acceptedIds: audit.acceptedIds,
      bm25Ids: audit.bm25Ids, candidates: audit.candidates.map(({id, decision, reason}) => ({id, decision, reason})) })
  }
  return { experiences: corpus.experiences.length, positives, negatives, privacyProbes, pool, byType,
    hybrid: percentiles(runs.hybrid), verified: percentiles(runs.verified),
    ...(frozenRecall ? { baselineReplaysMatched: cases.length } : {}), ...(details ? { cases: perCase } : {}) }
}

const tmp = tmpDir('whale-recall-acceptance-')
try {
  const report = {}
  const names = split === 'acceptance' ? ['holdout', 'blind'] : [split]
  for (const name of names) {
    if (name === 'blind') {
      const { corpus, cases, sha256 } = loadBlind()
      report.blind = { sha256, ...measure(name, corpus, cases, path.join(tmp, name)) }
    } else {
      const { corpus, caseFile } = loadEvalV2()
      report[name] = measure(name, corpus, caseFile.cases.filter(c => c.split === name), path.join(tmp, name))
    }
  }
  const failures = []
  if (split === 'acceptance') {
    for (const [name, numerator, positives, negatives] of [['holdout', 90, 99, 8], ['blind', 135, 150, 100]]) {
      const r = report[name]
      if (r.positives !== positives || r.negatives !== negatives) failures.push(name + ': denominators')
      if (r.verified.top10 < numerator) failures.push(name + ': top10 below ' + numerator)
      if (r.verified.falseRecalls) failures.push(name + ': false recalls')
      if (r.verified.privacyFailures) failures.push(name + ': privacy')
      for (const k of ['top1', 'top3']) if (r.verified[k] < r.hybrid[k]) failures.push(name + ': ' + k + ' below baseline')
    }
    report.accepted = failures.length === 0
    report.failures = failures
  }
  console.log(JSON.stringify(report, null, 2))
  if (check && failures.length) process.exitCode = 1
} finally {
  safeRemove(tmp)
}
