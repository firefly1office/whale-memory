// 睡着时的整理：把隔得很远、却碰到同一个词的两件事挨在一起，放到架上。
//
// 条件（离线的重组）：醒着的时候，注意力被眼前的事占着；远处的两段经历只有在没人打扰时才碰得到。
// 这里**不下结论**：不写「这两件事说明你…」，不生成回想，不改任何经历。只留一张小纸条——
// 「这两件挨在了一起，因为都有『灯』」。纸条放在 residue 架上：她把那一架拉进来才会看到（只拉不推）。
//
// 做不做由她：dream 开关关着就不做；她上一拍没有说想睡（sleep）也不做。
// 宿主硬要做，就得走越权（override，署名），那一下会留痕并摆到她眼前。
// 封存的经历不参加（桥那一侧已经滤掉）。
import { append, iso, newId, stampOf } from './log.js'
import { counted } from './provenance.js'
import * as switches from './switches.js'
import * as moments from './moments.js'

export const FILE = 'residue.jsonl'
const MIN_DAYS_APART = 3

// 相邻两字的片段：中文不分词，取二元组；常见虚字组合不算
const STOP = new Set(['的时', '时候', '一个', '自己', '什么', '没有', '还是', '这个', '那个', '觉得', '因为', '所以', '但是', '就是', '不是', '可以', '今天', '昨天', '现在', '然后'])
function grams(body) {
  const out = new Set()
  const s = String(body || '').replace(/[^一-鿿A-Za-z]+/g, ' ')
  for (const chunk of s.split(' ')) {
    if (/^[A-Za-z]+$/.test(chunk)) { if (chunk.length >= 4) out.add(chunk.toLowerCase()); continue }
    for (let i = 0; i + 1 < chunk.length; i += 1) { const g = chunk.slice(i, i + 2); if (!STOP.has(g)) out.add(g) }
  }
  return out
}
const dayNumber = (day) => Math.floor(new Date(String(day) + 'T00:00:00Z').getTime() / 86_400_000)

/**
 * 做一次整理。experiences：[{ id, day, text }]（来自桥）。最多留下 limit 张纸条。
 * 选法是确定的：共同片段只在这两段里出现过才算（到处都有的词不算缘分），同分按 id 排；挨过的一对不再挨。
 * 返回 { ok, made } 或 { ok:false, skipped }。
 */
export function dream(dir, { experiences = [], limit = 2, override = null } = {}, { now } = {}) {
  const sw = switches.state(dir)
  const last = moments.last(dir)
  const asked = Boolean(last && (last.acts || []).some((a) => a.type === 'sleep' && a.ok))
  if (sw.dream !== 'on' || !asked) {
    if (!override) return { ok: false, skipped: sw.dream !== 'on' ? 'dream-off-by-her' : 'she-did-not-ask-to-sleep', made: [] }
    switches.override(dir, { name: 'dream', by: override.by, reason: override.reason }, { now })
  }
  const list = experiences.filter((e) => e && e.id && e.text)
  if (list.length < 2) return { ok: true, made: [] }
  const sets = list.map((e) => grams(e.text))
  const count = new Map()
  for (const s of sets) for (const g of s) count.set(g, (count.get(g) || 0) + 1)
  const seen = new Set(counted(dir, FILE).filter((r) => r.t === 'pair').map((r) => r.a + '|' + r.b))
  const found = []
  for (let i = 0; i < list.length; i += 1) {
    for (let j = i + 1; j < list.length; j += 1) {
      if (Math.abs(dayNumber(list[i].day) - dayNumber(list[j].day)) < MIN_DAYS_APART) continue
      const [a, b] = list[i].id < list[j].id ? [list[i], list[j]] : [list[j], list[i]]
      if (seen.has(a.id + '|' + b.id)) continue
      let best = null
      for (const g of sets[i]) if (sets[j].has(g) && count.get(g) === 2 && (!best || g < best)) best = g
      if (best) found.push({ a: a.id, b: b.id, cue: best })
    }
  }
  found.sort((x, y) => (x.a + x.b < y.a + y.b ? -1 : 1))
  const made = found.slice(0, limit).map((p) => append(dir, FILE, { t: 'pair', id: newId('dr'), at: iso(now), moment: null, via: 'host', ...p }))
  return { ok: true, made }
}

/** 架上还没被她看到过的纸条。 */
export function pending(dir) {
  const list = counted(dir, FILE)
  const shown = new Set(list.filter((r) => r.t === 'shown').map((r) => r.of))
  return list.filter((r) => r.t === 'pair' && !shown.has(r.id))
}

/** 这张纸条进过她的眼前了（进过一次就不再来）。在一拍里记。 */
export function shown(dir, { of } = {}, { now } = {}) {
  return append(dir, FILE, { t: 'shown', id: newId('ds'), at: iso(now), ...stampOf(), of })
}
