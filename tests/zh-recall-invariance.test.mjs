// 中文召回不变：查询和上下文里没有拉丁字母时，所有按目录召回的入口，完整返回结果都必须跟基线一样，
// 记忆里夹不夹英文词都一样。基线最初生成于 main @ cd0b406；统一身份三单（6182239）有意改了封存相关的输出和图扩展的 via.seeds（不再截断），在 6182239 上重写过一次。
// 用途：守住已有的召回入口。新功能（比如英文召回）走新入口或新开关，不应该让这里变。
// 基线存在 tests/fixtures/zh-invariance-baseline.json：每个「层 + 入口」一个哈希，外加用例数。
// 语料在 tests/fixtures/zh-invariance/（虚构），这里只读、不重建。三层：
//   tier1 纯中文；tier2 夹英文词；tier3 压力层——直接写进 JSONL 的旧形状记录（缺想法、感受等键，
//   想法为 null、引用没有出处、顶层旧格式、行内后记），长正文、长问题，以及 NFKC 以后才变出字母的兼容符号。
// 「中文查询」按原文判：原文里没有任何拉丁字母（不先做 NFKC）。线索表三层都要跟 main 一样。
//
// 放宽只有三处：onMeasure 回调的对象只比 main 当时就有的键（以后加诊断字段不算变）；
// 「依据后来有更新」是后加的一项（指路上的 laterSince、文字里单独的一行），比之前先去掉，去掉以后必须跟基线一字不差；
// memory_recall 查空那句后面接的半句（请它换 memory_search）也一样，先去掉再比。
// 这两项本身对不对，由 refs-updated.test.mjs、empty-recall-note.test.mjs 管。
//
// 只有「有意改变中文召回」的提交才可以重写基线：
//   WHALE_ZH_BASELINE_WRITE=1 node --test tests/zh-recall-invariance.test.mjs
// 并在提交说明里写清改了哪些入口、为什么。英文的改动不应该让这里变。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { fileURLToPath } from 'node:url'

// ---- 确定性环境：时区、语言、时钟、随机数、本地模型和向量服务（桩，不联网）----
process.env.TZ = 'Asia/Shanghai'
process.env.THEN_LATER_LANG = 'zh'
let clock = Date.parse('2026-10-01T02:00:00.000Z')
const RealDate = Date
class FrozenDate extends RealDate {
  constructor(...args) { if (args.length) super(...args); else super(clock) }
  static now() { return clock }
}
globalThis.Date = FrozenDate
let seed = 0x2f6b1d3
Math.random = () => {
  seed = (seed + 0x6D2B79F5) | 0
  let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
  t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296
}
const fnv = (s) => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 0x01000193) } return h >>> 0 }
function vec(text) {
  const v = new Array(48).fill(0)
  const s = Array.from(String(text || ''))
  for (let i = 0; i < s.length; i++) { v[fnv(s[i]) % 48] += 0.5; if (i + 1 < s.length) v[fnv(s[i] + s[i + 1]) % 48] += 1 }
  v[47] += 0.25
  const n = Math.sqrt(v.reduce((a, x) => a + x * x, 0)) || 1
  return v.map((x) => Math.round((x / n) * 1e6) / 1e6)
}
const transcript = []
const reply = (obj) => new Response(JSON.stringify(obj), { status: 200, headers: { 'content-type': 'application/json' } })
function longestData(input) {
  let best = ''
  const skip = new Set(['查询', '问句', '上轮', '上轮话题', '当前问题', 'query', 'context'])
  const walk = (x, key) => {
    if (typeof x === 'string') { if (!skip.has(key) && x.length > best.length) best = x } else if (Array.isArray(x)) x.forEach((y) => walk(y, key))
    else if (x && typeof x === 'object') for (const [k, y] of Object.entries(x)) walk(y, k)
  }
  walk(input, '')
  return Array.from(best.replace(/^[\s\p{P}\p{S}]+/u, '')).slice(0, 12).join('')
}
function fromSchema(schema, input) {
  if (!schema || typeof schema !== 'object') return null
  if (Array.isArray(schema.enum) && schema.enum.length) return schema.enum[0]
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type
  if (type === 'string') return Array.from(longestData(input)).slice(0, schema.maxLength || 50).join('')
  if (type === 'integer' || type === 'number') return Number.isFinite(schema.minimum) ? Math.max(1, schema.minimum) : 1
  if (type === 'boolean') return true
  if (type === 'array') return schema.minItems ? [fromSchema(schema.items, input)] : []
  if (type === 'object' || schema.properties) return Object.fromEntries(Object.entries(schema.properties || {}).map(([k, p]) => [k, fromSchema(p, input)]))
  return null
}
globalThis.fetch = async (url, init = {}) => {
  const u = String(url)
  let body = null
  try { body = JSON.parse(String(init.body || 'null')) } catch { body = String(init.body || '') }
  transcript.push({ url: u.replace(/^http:\/\/127\.0\.0\.1:\d+/, ''), body })
  if (u.endsWith('/v1/embeddings')) return reply({ data: (Array.isArray(body?.input) ? body.input : [body?.input]).map((t, index) => ({ index, embedding: vec(t) })) })
  if (u.endsWith('/v1/chat/completions')) {
    let input = null
    try { input = JSON.parse(body?.messages?.find((m) => m.role === 'user')?.content || 'null') } catch { input = null }
    const g = typeof body?.grammar === 'string' ? /^root ::= \[(.*)\]$/.exec(body.grammar) : null
    if (g) {
      const content = g[1].includes('1') ? '1' : g[1].includes('A') ? 'A' : g[1][0]
      return reply({ choices: [{ message: { content }, finish_reason: 'stop', logprobs: { content: [{ token: content, logprob: -0.02, top_logprobs: [{ token: content, logprob: -0.02 }] }] } }] })
    }
    const schema = body?.response_format?.json_schema?.schema
    return reply({ choices: [{ message: { content: schema ? JSON.stringify(fromSchema(schema, input)) : '1' }, finish_reason: 'stop' }] })
  }
  return new Response('not found', { status: 404 })
}
const PORT = 18999
process.env.THEN_LATER_LOCAL_RECALL_PORT = String(PORT)
process.env.THEN_LATER_EMBED_PORT = '18998'
process.env.THEN_LATER_EMBED_MODEL = 'guard-embed'
process.env.THEN_LATER_LOCAL_RECALL_MODEL = 'guard-model'

const root = fileURLToPath(new URL('../', import.meta.url))
const FIX = path.join(root, 'tests', 'fixtures', 'zh-invariance')
const BASELINE = path.join(root, 'tests', 'fixtures', 'zh-invariance-baseline.json')
const core = await import('../packages/core/index.js')
const mcp = await import('../packages/core/bin/mcp.mjs')
const spec = JSON.parse(fs.readFileSync(path.join(FIX, 'queries.json'), 'utf8'))
const MEASURE_KEYS = ['id', 'day', 'at', 'matched', 'cover', 'score', 'required', 'passes']
const embed = (text) => Float64Array.from(vec(text))

function canon(x) {
  return JSON.stringify(x, (k, v) => {
    if (k === 'laterSince') return undefined
    if (k === 'note' && typeof v === 'string') return v.replace(mcp.TRY_SEARCH_NOTE.zh, '')
    if (typeof v === 'string' && v.includes('\n- 依据后来有更新：')) return v.replace(/\n- 依据后来有更新：[^\n]*/g, '')
    if (v instanceof Set) return { $set: [...v] }
    if (v instanceof Map) return { $map: [...v] }
    if (ArrayBuffer.isView(v)) return { $typed: Array.from(v) }
    if (typeof v === 'function') return '$fn'
    return v
  }) ?? 'null'
}

async function collect() {
  const groups = new Map()
  const put = (key, text) => {
    const g = groups.get(key) || { hash: crypto.createHash('sha256'), n: 0 }
    g.hash.update(text + '\n')
    g.n++
    groups.set(key, g)
  }
  const work = fs.mkdtempSync(path.join(os.tmpdir(), 'zh-invariance-'))
  try {
    for (const tier of ['t1', 't2', 't3']) {
      const dir = path.join(work, tier)
      copyTree(path.join(FIX, 'tier' + tier.slice(1)), dir)
      const now = spec.tiers[tier].now
      clock = now
      const rows = core.selfExperience.loadAll(dir).filter((r) => !r.sealed)
      const texts = rows.map((r) => [r.then.text, r.then.thought, (r.then.feeling || []).join(' '), r.then.quote ? r.then.quote.text + ' ' + r.then.quote.source : '', r.then.scene || '',
        ...(r.later || []).map((l) => String(l.thought || '') + ' ' + (l.feeling || []).join(' '))].join('\n'))
      const midDay = rows[Math.floor(rows.length / 2)].day
      const table = core.cueTable.buildCueTable(rows)
      put(tier + ' cue.table', canon(table))
      const tools = new Map(mcp.buildTools({ mem: dir, lang: 'zh', owner: true, readonly: false }).map((t) => [t.name, t]))
      const call = (name, args) => tools.get(name).run(args)
      const rec = async (entry, fn) => {
        const t0 = transcript.length
        let out
        try { out = await fn() } catch (e) { out = { $error: String((e && e.message) || e) } }
        const calls = transcript.slice(t0)
        transcript.length = 0
        put(tier + ' ' + entry, canon(out) + (calls.length ? canon(calls) : ''))
      }
      let turn = 0
      const queries = spec.queries[tier]
      for (let qi = 0; qi < queries.length; qi++) {
        const { q, ctx } = queries[qi]
        const c = ctx || undefined
        const R = (opts) => core.selfExperience.recall(dir, q, opts)
        await rec('lit', () => R({ limit: 3 }))
        if (c) await rec('lit.ctx', () => R({ limit: 3, context: c }))
        await rec('lit.graph', () => R({ limit: 8, graphExpand: true }))
        await rec('lit.loose', () => R({ limit: 5, mode: 'loose' }))
        await rec('lit.legacy', () => R({ limit: 5, gate: 'legacy' }))
        await rec('lit.min0', () => R({ limit: 4, mode: 'loose', minOverlap: 0 }))
        await rec('lit.sealed', () => R({ limit: 3, includeSealed: true }))
        await rec('lit.asof', () => R({ limit: 3, asOf: midDay }))
        await rec('lit.measure', () => { const m = []; R({ limit: 3, context: c, onMeasure: (x) => m.push(x) }); return m.map((x) => Object.fromEntries(MEASURE_KEYS.map((k) => [k, x[k]]))) })
        await rec('hyb', () => R({ ranker: 'hybrid', limit: 3, context: c }))
        await rec('hyb.embed', () => R({ ranker: 'hybrid', limit: 3, context: c, embed }))
        await rec('hyb.graph', () => R({ ranker: 'hybrid', limit: 6, graphExpand: true }))
        await rec('ver', () => R({ ranker: 'verified', limit: 3, context: c }))
        await rec('emb', () => R({ ranker: 'embed', limit: 3, context: c }))
        await rec('emb.inj', () => R({ ranker: 'embed', limit: 3, embed, embedKind: 'guard' }))
        await rec('forctx', () => core.selfExperience.recallForContext(dir, q, { max: 2 }))
        await rec('smem', () => core.selfMemory.recall(dir, q, { includeDiary: true }))
        await rec('smem.loose', () => core.selfMemory.recall(dir, q, { mode: 'loose', limit: 6 }))
        await rec('detail', () => core.recallDetail(dir, q, { context: c }))
        await rec('cand', () => core.recallWithCandidates(dir, q, { k: 3 }))
        await rec('cand.hyb', () => core.recallWithCandidates(dir, q, { k: 5, ranker: 'hybrid', limit: 2, context: c }))
        await rec('explain', () => core.explainRecall(dir, q, {}))
        await rec('explain.hyb', () => core.explainRecall(dir, q, { ranker: 'hybrid', context: c }))
        await rec('ctxbudget', () => core.renderHitsForContext(R({ limit: 3 }), { query: q, budgetChars: 900, excerptChars: 160, now: new Date(now) }))
        await rec('mcp.recall', () => call('memory_recall', { query: q, candidates: true, excerptChars: 120 }))
        await rec('mcp.recall.hyb', () => call('memory_recall', { query: q, ranker: 'hybrid', ...(c ? { context: c } : {}), limit: 2 }))
        await rec('mcp.detail', () => call('memory_detail', { query: q, ...(c ? { context: c } : {}) }))
        await rec('surface', () => core.injection.surface(dir, { chatKey: 'local:owner', text: q, history: [], now }))
        await rec('surface.cue', () => core.injection.surface(dir, { chatKey: 'local:owner', text: q, now, cueTable: table, turn: qi, cuePrefilter: 'short' }))
        await rec('hybrank', () => { let audit = null; const hits = core.hybridRecall.hybridRank({ rows, query: q, context: c || '', limit: 4, onAudit: (a) => { audit = a } }); return { hits, audit } })
        await rec('tokens', () => [core.hybridRecall.tokensOf(q), core.hybridRecall.variantsOf(q)])
        await rec('bm25', () => core.hybridRecall.bm25Scores(core.hybridRecall.buildIndex(texts), core.hybridRecall.tokensOf(q)))
        const norm = (s) => String(s || '').toLowerCase().replace(/[\s\p{P}\p{S}]+/gu, '')
        const chars = Array.from(norm(q))
        const grams = [...new Set(chars.slice(0, -1).map((ch, i) => ch + chars[i + 1]))]
        let shown = 0
        for (let i = 0; i < rows.length && shown < 2; i++) {
          const got = grams.filter((g) => norm(texts[i]).includes(g))
          if (!got.length) continue
          shown++
          await rec('evw', () => core.evidenceWindows(texts[i], q, got, 120, 3))
          // 公开类型收 Iterable<string>：Set、一次性迭代器、生成器都要跟数组一样
          await rec('evw.iterables', () => [
            core.evidenceWindows(texts[i], q, new Set(got), 120, 3),
            core.evidenceWindows(texts[i], q, got.values(), 120, 3),
            core.evidenceWindows(texts[i], q, (function* () { yield* got })(), 80)
          ])
          await rec('twopart', () => core.selfExperience.renderTwoPart(rows[i], { now: new Date(now), excerpt: { query: q, maxChars: 100 } }))
        }
        // 旧五参数调用：中文查询（或空查询）带着原文里的英文词作为 matched，显式给出的命中要照旧定位
        for (let i = 0, en = 0; i < rows.length && en < 1; i++) {
          const words = [...new Set(texts[i].match(/[A-Za-z]+/g) || [])].slice(0, 3)
          if (!words.length || (qi + i) % 5) continue
          en++
          await rec('evw.en', () => [core.evidenceWindows(texts[i], q, words, 80, 2), core.evidenceWindows(texts[i], '', words.values(), 80, 2)])
        }
        // 显式 matched 是英文碎片（词的前两个字母、缩写里的单字母、大写词）：main 在小写全文里按子串找，
        // 不看词边界，也不把 matched 转小写。查询没有拉丁字母时这些都要跟 main 一样（含 matchedWindowChars）
        for (let i = 0, fr = 0; i < rows.length && fr < 1; i++) {
          const words = [...new Set(texts[i].match(/[A-Za-z]+/g) || [])]
          if (!words.length || (qi + i) % 5 !== 2) continue
          fr++
          const frags = [...new Set([...words.filter((w) => w.length >= 3).slice(0, 3).map((w) => w.slice(0, 2).toLowerCase()), 't', 's', words[0].toUpperCase()])]
          await rec('evw.frag', () => [core.evidenceWindows(texts[i], q, frags, 80, 2), core.evidenceWindows(texts[i], '', frags, 120, 3)])
        }
        await rec('cue', () => core.cueTable.lookupCues(table, q))
        if (qi % 5 === 0) {
          for (const review of ['grounded', 'premise', 'event']) await rec('local.' + review, () => core.recallLocal(dir, q, { port: PORT, context: c || '', limit: 3, review }))
          await rec('dual', () => core.dualRecall.recallDual(dir, q, { port: PORT, context: c || '', embed: core.dualRecall.localEmbedder(18998, 'guard-embed'), allows: () => true }))
          await rec('mcp.attention', () => call('memory_attention', { turn: turn++, trigger: 'message', text: q, ...(c ? { context: c } : {}) }))
        }
      }
      // 记次：另拷一份库，记完把库里的文件内容也算进来
      const dir2 = path.join(work, tier + '-mark')
      copyTree(path.join(FIX, 'tier' + tier.slice(1)), dir2)
      for (const { q, ctx } of queries.slice(0, 15)) {
        await rec('mark', () => [
          core.selfExperience.recall(dir2, q, { limit: 2, mark: true }),
          core.selfExperience.recall(dir2, q, { ranker: 'hybrid', limit: 2, mark: true, context: ctx || undefined })
        ])
      }
      // Windows 上 autocrlf 可能把夹具检出成 CRLF：比内容时统一成 LF
      await rec('mark.store', () => Object.fromEntries(fs.readdirSync(dir2).sort().map((f) => [f, fs.readFileSync(path.join(dir2, f), 'utf8').replace(/\r\n/g, '\n')])))
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true })
  }
  return Object.fromEntries([...groups].sort(([a], [b]) => a.localeCompare(b)).map(([k, g]) => [k, { n: g.n, sha256: g.hash.digest('hex').slice(0, 16) }]))
}

test('中文召回不变：不含拉丁字母的查询，全部入口的完整返回与 main @ 6182239 相同', async () => {
  const got = await collect()
  if (process.env.WHALE_ZH_BASELINE_WRITE === '1') {
    fs.writeFileSync(BASELINE, JSON.stringify({
      about: '中文召回不变的基线：不含拉丁字母的查询和上下文，在各召回入口上的完整返回结果（每个「层 + 入口」一个哈希）。须与 main @ 6182239 相同；只有有意改变中文召回的提交才可以重写，并在提交说明里写清原因',
      baseline: '6182239',
      groups: got
    }, null, 1) + '\n')
    return
  }
  const saved = JSON.parse(fs.readFileSync(BASELINE, 'utf8'))
  const want = saved.groups
  const differ = Object.keys({ ...want, ...got })
    .filter((k) => JSON.stringify(want[k]) !== JSON.stringify(got[k]))
  assert.deepEqual(differ, [], '这些入口的中文召回结果跟基线不一样：' + differ.join('、') + '。如果是有意的中文改动，按文件头的说明重写基线；否则就是回退')
})
