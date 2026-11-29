// Distributional vectors learned from the visible passages for this query.
// Each dimension is an observed context word. Positive PMI discounts terms
// that appear in almost every context. No model files or private index on disk.
const words = new Intl.Segmenter('zh', { granularity: 'word' })
const stop = new Set('我 你 他 她 它 的 地 得 了 是 有 在 和 又 把 被 从 这 那 吗 呢 什么 怎么'.split(' '))
function tokens(text) {
  return [...words.segment(text.normalize('NFKC').toLowerCase())]
    .filter(s => s.isWordLike && !stop.has(s.segment)).map(s => s.segment)
}
export function corpusEmbedder(texts) {
  const corpus = texts.map(tokens)
  const frequency = new Map()
  for (const doc of corpus) for (const t of new Set(doc)) frequency.set(t, (frequency.get(t) || 0) + 1)
  const dimensions = new Map([...frequency].sort((a, b) => b[1] - a[1]).slice(0, 512).map(([t], i) => [t, i]))
  const contextCounts = new Float64Array(dimensions.size)
  const counts = new Map()
  let total = 0
  for (const doc of corpus) for (const [i, word] of doc.entries()) {
    let neighbors = counts.get(word)
    if (!neighbors) { neighbors = new Map(); counts.set(word, neighbors) }
    for (let j = Math.max(0, i - 4); j <= Math.min(doc.length - 1, i + 4); j++) {
      const dim = dimensions.get(doc[j])
      if (j === i || dim === undefined) continue
      neighbors.set(dim, (neighbors.get(dim) || 0) + 1)
      contextCounts[dim]++
      total++
    }
  }
  for (const neighbors of counts.values()) {
    const marginal = [...neighbors.values()].reduce((sum, count) => sum + count, 0)
    for (const [dim, count] of neighbors) {
      neighbors.set(dim, Math.max(0, Math.log(count * total / (marginal * contextCounts[dim]))))
    }
  }
  return async input => input.map(text => {
    const vec = new Array(Math.max(1, dimensions.size)).fill(0)
    for (const word of new Set(tokens(text))) {
      const idf = Math.log1p(corpus.length / (frequency.get(word) || 1))
      for (const [dim, weight] of counts.get(word) || []) vec[dim] += weight * idf
    }
    return vec
  })
}
