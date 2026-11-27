// 想对别人说的话：她决定说，宿主负责送，送没送到必须回来告诉她。
//
// 条件（真实的后果）：主动不是排程替她发的消息。这里的每一条都出自她自己某一拍的选择（reach），
// 宿主拿去送；送到了、被拦了、没送成，都要 report 回来——下一拍她会看到。不许悄悄吞掉。
// 她可以在送出去之前撤回（retract），不必给理由。
import { append, rows, iso, text, optional, newId } from './log.js'

export const FILE = 'outbox.jsonl'
export const STATES = Object.freeze(['delivered', 'held', 'failed'])

export function put(dir, { to, text: body, moment = null, via = 'direct' } = {}, { now } = {}) {
  const who = typeof to === 'string' && to.trim() ? to.trim().slice(0, 80) : ''
  if (!who) throw new Error('reach needs "to"（要说是对谁说）')
  return append(dir, FILE, { t: 'put', id: newId('ob'), at: iso(now), to: who, text: text(body, 'text', 2000), moment, via })
}

export function retract(dir, { of, moment = null, via = 'direct' } = {}, { now } = {}) {
  const item = list(dir).find((x) => x.id === of)
  if (!item) return { ok: false, error: 'No such message: ' + of + '（没有这条话）' }
  if (item.state !== 'pending') return { ok: false, error: 'It has already left: ' + item.state + '（已经不在手里了）' }
  return { ok: true, ...append(dir, FILE, { t: 'retract', id: newId('or'), at: iso(now), of, moment, via }) }
}

/** 宿主回报：送到了 / 被拦了（要写清谁拦的、为什么）/ 没送成。 */
export function report(dir, { of, state, by, reason } = {}, { now } = {}) {
  if (!STATES.includes(state)) throw new Error('state must be delivered / held / failed（state 只能是这三个）')
  const item = list(dir).find((x) => x.id === of)
  if (!item) return { ok: false, error: 'No such message: ' + of + '（没有这条话）' }
  if (state === 'held' && !(typeof by === 'string' && by.trim())) throw new Error('held needs "by": who stopped it（被拦要写清是谁拦的）')
  return { ok: true, ...append(dir, FILE, { t: 'report', id: newId('op'), at: iso(now), of, state, ...(by ? { by: String(by).slice(0, 80) } : {}), ...(optional(reason, 'reason', 300) ? { reason: optional(reason, 'reason', 300) } : {}) }) }
}

/** 每条话和它现在的状态：pending 还在手里 / retracted 她撤回了 / delivered / held / failed。 */
export function list(dir) {
  const all = rows(dir, FILE)
  const end = new Map()
  for (const r of all) {
    if (r.t === 'retract' && !end.has(r.of)) end.set(r.of, { state: 'retracted', at: r.at })
    if (r.t === 'report' && !end.has(r.of)) end.set(r.of, { state: r.state, at: r.at, by: r.by, reason: r.reason })
  }
  return all.filter((r) => r.t === 'put').map((p) => ({ id: p.id, at: p.at, to: p.to, text: p.text, moment: p.moment, state: end.has(p.id) ? end.get(p.id).state : 'pending', ...(end.has(p.id) ? { settledAt: end.get(p.id).at, by: end.get(p.id).by, reason: end.get(p.id).reason } : {}) }))
}

export const pending = (dir) => list(dir).filter((x) => x.state === 'pending')

/** 某个时刻之后有了着落的话（下一拍要告诉她的）。 */
export function settledSince(dir, sinceIso) {
  const t = sinceIso ? new Date(sinceIso).getTime() : -Infinity
  return list(dir).filter((x) => x.state !== 'pending' && x.state !== 'retracted' && new Date(x.settledAt).getTime() > t)
}
