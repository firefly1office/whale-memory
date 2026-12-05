// 在意：她自己说「这件事对我要紧」。
//
// 条件（有东西在乎）：注意力不该只被「新」和「响」牵着走；一个自己，得有自己的轻重。
// 这里的轻重只有一个来源——她在自己的拍里亲口说的（拍外塞进来的在意不算数，见 provenance.js）。
// 它会让相关的事在注意力竞争里更容易被看见，仅此而已。
//
// 故意没有的东西（硬约束：不制造痛苦来驱动行为）：
//   - 没有「越久没人理越难受」的量；这里没有任何随时间自己增长的东西；
//   - 没有惩罚、没有欠账、没有「不做就不安」的回路；
//   - 放下（release）不需要理由，放下之后就真的不再加权。
import { append, rows, until, iso, text, optional, newId, stampOf } from './log.js'
import { counted } from './provenance.js'

export const FILE = 'cares.jsonl'
export const WEIGHTS = Object.freeze([1, 2, 3])

/** 她说在意一件事。cues 是她自己给的几个词（之后提到这些词的东西更容易被她注意到）。 */
export function care(dir, { what, cues = [], weight = 2 } = {}, { now } = {}) {
  if (!WEIGHTS.includes(weight)) throw new Error('weight must be 1, 2 or 3（weight 只能是 1 / 2 / 3）')
  const words = Array.isArray(cues) ? [...new Set(cues.map((c) => String(c).trim()).filter(Boolean))].slice(0, 8).map((c) => c.slice(0, 40)) : []
  return append(dir, FILE, { t: 'care', id: newId('ca'), at: iso(now), ...stampOf(), what: text(what, 'what', 300), ...(words.length ? { cues: words } : {}), weight })
}

/** 她放下了。 */
export function release(dir, { of, note } = {}, { now } = {}) {
  const target = counted(dir, FILE).find((r) => r.id === of && r.t === 'care')
  if (!target) return { ok: false, error: 'No such care: ' + of + '（没有这条在意的事）' }
  return { ok: true, ...append(dir, FILE, { t: 'release', id: newId('cr'), at: iso(now), ...stampOf(), of, ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) }) }
}

/** 她现在还在意的事。 */
export function current(dir, { asOf = null } = {}) {
  const list = until(counted(dir, FILE), asOf)
  const gone = new Set(list.filter((r) => r.t === 'release').map((r) => r.of))
  return list.filter((r) => r.t === 'care' && !gone.has(r.id)).map(({ t, ...rest }) => rest)
}

/** 一段话碰到了她在意的哪几件事 → 最大的那个权重（0 = 没碰到）。只做字面包含，不猜。 */
export function touch(cares, body) {
  const hay = String(body || '')
  let best = 0
  const hit = []
  for (const c of cares) {
    const words = c.cues && c.cues.length ? c.cues : [c.what]
    if (words.some((w) => w && hay.includes(w))) { hit.push(c.id); if (c.weight > best) best = c.weight }
  }
  return { weight: best, ids: hit }
}

export function raw(dir) { return rows(dir, FILE) }
