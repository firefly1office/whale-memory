import assert from 'node:assert/strict'
import { explainRecall, recallWithCandidates } from '../packages/core/index.js'
import { corpus, queries, seedDevelopmentCorpus } from './development-recall-fixture.mjs'
import { tmpDir, safeRemove } from '../tests/_safety.mjs'

const dir = tmpDir('whale-dev-candidates-')
const control = tmpDir('whale-dev-control-')
const grid = []
try {
  seedDevelopmentCorpus(dir)
  // Same visible records, but the sealed records do not exist in the control store.
  const privateIds = new Set(Object.keys(corpus.sealedMarkers))
  seedDevelopmentCorpus(control, { experiences: corpus.experiences.filter(r => !privateIds.has(r.id)),
    operations: corpus.operations.filter(op => ![op.id, op.from, op.to].some(id => privateIds.has(id))) })
  function checkCandidates(query, options, candidates) {
    assert.ok(candidates.every(c => !privateIds.has(c.id)), 'sealed id in candidates')
    assert.deepEqual(candidates, recallWithCandidates(control, query, options).candidates)
  }
  const markers = Object.values(corpus.sealedMarkers).flat()
  for (const query of markers) assert.deepEqual(explainRecall(dir, query).trace, explainRecall(control, query).trace)
  for (const k of [2, 3, 5]) {
    for (const floor of [0, 1/3, 1/2]) {
      const positives = { attr: { found: 0, total: 0 } }, negatives = {}
      for (const { query, type, expect } of queries) {
        const { hits, candidates } = recallWithCandidates(dir, query, { k, floor })
        checkCandidates(query, { k, floor }, candidates)
        if (expect.length) {
          const group = positives[type] ??= { found: 0, total: 0 }
          group.total++
          if ([...hits, ...candidates].some(r => expect.includes(r.id))) group.found++
        } else {
          const group = negatives[type] ??= { total: 0, count: 0, max: 0, nonempty: 0 }
          group.total++
          group.count += candidates.length
          group.max = Math.max(group.max, candidates.length)
          if (candidates.length) group.nonempty++
        }
      }
      for (const group of Object.values(negatives)) group.mean = group.count / group.total
      const markerMatches = markers.map(query => {
        const { candidates } = recallWithCandidates(dir, query, { k, floor })
        checkCandidates(query, { k, floor }, candidates)
        return candidates.map(c => ({ id: c.id, matched: c.matched }))
      })
      const sealed = markerMatches.map(rows => rows.length)
      grid.push({ k, floor, positives, negatives, sealed, markerMatches })
    }
  }
  console.log(JSON.stringify(grid, null, 2))
} finally {
  safeRemove(control)
  safeRemove(dir)
}
