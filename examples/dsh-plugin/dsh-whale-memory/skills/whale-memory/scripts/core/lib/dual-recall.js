import { bm25Scores, buildIndex, tokensOf, variantsOf } from './hybrid-recall.js'
import { readRecallLayers, resolveRecallLayer, visibleEvents } from './memory-layers.js'
import { assertSealReadable } from './visibility.js'
import { corpusEmbedder } from './context-vectors.js'
import { judgeCandidates, judgeReflection, recallLocal, reviewCandidate } from './local-recall.js'
import { SAYS_TOO_LONG, malformed } from './embed-error.js'
import { readEnv } from './env.js'

const CHUNK = 160
const BATCH = 8

function normalize(vector, allowEmpty) {
  if (!Array.isArray(vector) || !vector.length || !vector.every(Number.isFinite)) throw Error('invalid embedding')
  const length = Math.sqrt(vector.reduce((sum, v) => sum + v * v, 0))
  if (!length && allowEmpty) return vector
  if (!Number.isFinite(length) || !length) throw Error('invalid embedding norm')
  return vector.map(v => v / length)
}

// OpenAI-compatible local embeddings. Response indices can be out of order.
export function localEmbedder(port, model) {
  if ((port === 0 || Number.isNaN(port)) && !model) return undefined
  if (!Number.isInteger(port) || port < 1 || port > 65535 || !model?.trim()) throw Error('set a local embedding port and model')
  return async (input, signal) => {
    const timeout = AbortSignal.timeout(30000)
    const res = await fetch('http://127.0.0.1:' + port + '/v1/embeddings', {
      // Node 20.3 以前没有 AbortSignal.any，叫不停，只能等到 30 秒
      method: 'POST', redirect: 'error', signal: signal instanceof AbortSignal && AbortSignal.any ? AbortSignal.any([signal, timeout]) : timeout,
      headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model, input: input.map((text) => text.toWellFormed()), encoding_format: 'float' })
    })
    if (!res.ok) {
      // 是不是嫌字太长，正文里才说得清。只带走这一点：有的服务会把送去的原文抄在正文里
      let reason = ''
      try { reason = await res.text() } catch { }
      throw Object.assign(Error('local embedding service returned HTTP ' + res.status), { status: res.status, tooLong: SAYS_TOO_LONG.test(reason) })
    }
    let body
    try { body = await res.json() } catch { throw malformed('malformed local embedding response') }
    const data = body?.data
    if (!Array.isArray(data) || data.length !== input.length || !data.every(Boolean)) throw malformed('incomplete embedding batch')
    return data.sort((a, b) => a.index - b.index).map((v, i) => {
      if (v.index !== i) throw malformed('invalid embedding index')
      return v.embedding
    })
  }
}

function passages(entries) {
  const out = []
  for (const event of entries) {
    if (!event.fields.length) {
      out.push({ id: event.id, background: event.background, searchText: event.background.map(f => f.text).join('\n') })
      continue
    }
    for (const field of event.fields) {
      const chars = Array.from(field.text)
      for (let start = 0; start < chars.length; start += CHUNK - 24) {
        const text = chars.slice(start, start + CHUNK).join('')
        const background = event.background
        const searchText = background ? [...background.map(f => f.text), text].join('\n') : text
        out.push({ id: event.id, source: field.source, layer: field.layer, at: field.at, fullText: field.text,
          text, searchText, background })
        if (start + CHUNK >= chars.length) break
      }
    }
  }
  return out
}

function ranked(scores) {
  return scores.map((score, i) => ({ score, i })).filter(hit => hit.score > 0)
    .sort((a, b) => b.score - a.score || a.i - b.i)
}

function eventOrder(hits, docs) {
  return [...new Set(hits.map(hit => docs[hit.i].id))].slice(0, 20)
}

export async function recallDual(dir, query, options) {
  const { port, model = readEnv('LOCAL_RECALL_MODEL'), context = '' } = options
  const endpoint = { port, model }
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('expected local judge port')
  if (typeof query !== 'string' || typeof context !== 'string' || query.length > 500 || context.length > 500) throw Error('expected query and context of up to 500 characters')
  const empty = { status: 'unmatched', items: [] }
  // 空查询也先确认封存状态读得出来，不交出成功的空结果
  if (typeof dir !== 'function') assertSealReadable(dir)
  if (!query.trim()) return empty
  const layer = resolveRecallLayer(query, options.layer, context)
  const read = () => readRecallLayers(dir, { ...options, layer })
  // Preserve the established event verifier for unrestricted questions. Each
  // snapshot enforces the same source closure as the dual-channel search.
  // A question about a specified time must select evidence from that time.
  if (options.deep !== false && layer === 'all') {
    const anchored = await recallLocal(() => visibleEvents(dir, options), query, {
      port, model, context, review: 'premise', deep: true, limit: 10
    })
    if (anchored.items.length) {
      const current = new Map(read().map(r => [r.id, r.fields]))
      for (const hit of anchored.items) {
        const quote = hit.passages[0]
        const field = current.get(hit.id)?.find(f => f.source === quote.source && f.text.includes(quote.text))
        if (field) return { status: 'related', route: 'event', items: [{ id: hit.id, layer: field.layer, passages: [{ ...quote, at: field.at }] }] }
      }
    }
  }
  const docs = passages(read())
  if (!docs.some(p => p.source)) return empty
  const corpusMode = options.embed === undefined
  const texts = docs.map(p => p.searchText)
  const embed = corpusMode ? corpusEmbedder(texts) : options.embed

  // Recheck the exact field at each asynchronous boundary, including deletion,
  // a changed permission, or a working-memory item that was resolved mid-turn.
  const snapshot = () => new Map(read().map(row => [row.id, row]))
  const visible = (p, current) => {
    const row = current.get(p.id)
    if (!row || (p.background && JSON.stringify(p.background) !== JSON.stringify(row.background))) return false
    if (!p.source) return row.fields.length === 0
    return row.fields.some(f => f.source === p.source && f.text === p.fullText && f.at === p.at)
  }
  const subject = context ? context + '\n' + query : query
  const lex = ranked(bm25Scores(buildIndex(texts), tokensOf(variantsOf(subject).join(' '))))
  const response = await embed([subject])
  if (response.length !== 1) throw Error('missing query embedding')
  const q = normalize(response[0], corpusMode)
  const sims = new Array(docs.length).fill(0)
  for (let offset = 0; offset < docs.length; offset += BATCH) {
    // The in-process corpus encoder receives no outbound requests. External
    // model batches must check current visibility immediately before sending.
    const current = corpusMode ? null : snapshot()
    const batch = docs.slice(offset, offset + BATCH).map((p, i) => ({ p, i })).filter(({ p }) => !current || visible(p, current))
    if (!batch.length) continue
    const vectors = await embed(batch.map(({ p }) => p.searchText))
    if (vectors.length !== batch.length) throw Error('incomplete embedding batch')
    for (const [j, vector] of vectors.entries()) {
      const unit = normalize(vector, corpusMode)
      if (unit.length !== q.length) throw Error('embedding dimensions changed')
      sims[offset + batch[j].i] = unit.reduce((sum, v, k) => sum + v * q[k], 0)
    }
  }
  const dense = ranked(sims)
  const current = snapshot()
  const orders = [lex, dense].map(list => list.filter(hit => visible(docs[hit.i], current)))
  // Reciprocal rank fusion at event level keeps a long event from winning by chunk count.
  const scores = new Map()
  for (const order of orders) eventOrder(order, docs).forEach((id, i) => scores.set(id, (scores.get(id) || 0) + 1 / (61 + i)))
  const candidates = [...scores.keys()].sort((a, b) => scores.get(b) - scores.get(a)).slice(0, 5).map(id => {
    const lists = orders.map(order => order.filter(hit => docs[hit.i].id === id).slice(0, 3))
    const indices = new Set()
    for (let i = 0; i < 3; i++) for (const list of lists) if (list[i]) indices.add(list[i].i)
    const matched = [...indices].slice(0, 3).map(i => docs[i])
    return { id, fields: matched.filter(p => p.source), background: matched[0].background }
  })
  const live = cand => {
    const latest = snapshot()
    return cand && cand.fields.length > 0 && cand.fields.every(field => visible(field, latest))
  }
  if (layer === 'then' || layer === 'later') {
    if (!candidates.some(c => c.fields.length)) return empty
    const item = await judgeReflection(candidates, layer === 'then' ? '当时' : '后来', query, context, endpoint, live)
    if (!item || !live(candidates.find(c => c.id === item.id))) return empty
    return { status: 'related', route: 'fusion', items: [item] }
  }
  const judged = await judgeCandidates(candidates, query, context, endpoint, live)
  const selected = candidates.find(c => c.id === judged.id)
  if (!selected || Math.min(judged.choice, judged.confirmation) < 0.9 || !live(selected)) return empty
  const witness = await reviewCandidate(selected, query, context, endpoint, 'premise', () => live(selected))
  if (!witness || !live(selected)) return empty
  const field = selected.fields.find(f => f.source === witness.source && f.text.includes(witness.text))
  if (!field) return empty
  return { status: 'related', route: 'fusion', items: [{ id: selected.id, layer: field.layer, passages: [{ ...witness, at: field.at }] }] }
}
