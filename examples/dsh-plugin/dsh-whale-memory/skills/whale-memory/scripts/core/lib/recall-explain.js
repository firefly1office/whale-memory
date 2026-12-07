import { recall } from './self-experience.js'
import { readOnlyOptions } from './recall-view.js'

export function explainRecall(dir, query, opts = {}) {
  const options = readOnlyOptions(opts)
  const { mode = 'strict', gate = 'cover', maxNearMisses = 10 } = options
  const ranker = options.ranker ?? 'literal'
  const measures = []
  const onMeasure = m => measures.push(m)
  const literal = ranker === 'literal'
  const hits = recall(dir, query, literal ? { ...options, onMeasure } : options)
  if (!literal) recall(dir, query, { ...options, ranker: 'literal', onMeasure })
  const ids = new Set(hits.map(r => r.id))
  const counts = { noOverlap: 0, belowGate: 0, cutByLimit: 0 }
  const nearMisses = []
  for (const { id, day, at, matched, cover, score, required, passes } of measures) {
    if (ids.has(id)) continue
    const cut = literal && passes
    if (cut) counts.cutByLimit++
    else if (!matched.length) counts.noOverlap++
    else counts.belowGate++
    if (!matched.length) continue
    const reason = !literal ? 'hybrid-rejected' : cut ? 'cut-by-limit'
      : matched.length < required ? 'below-overlap' : 'below-cover'
    nearMisses.push({ id, day, at, reason, cover, matched, required, score })
  }
  nearMisses.sort((a, b) => b.score - a.score || String(b.at).localeCompare(String(a.at)) || a.id.localeCompare(b.id))
  return { hits, trace: { ranker, mode, gate, visible: measures.length, counts,
    nearMisses: nearMisses.slice(0, Math.max(0, maxNearMisses)).map(({ at, ...m }) => m) } }
}
