// 想对别人说的话：她决定说，宿主负责送，送没送到必须回来告诉她。
//
// 条件（真实的后果）：主动不是排程替她发的消息。这里的每一条都出自她自己某一拍的选择（reach；
// 拍外塞进来的不算数），宿主拿去送；送到了、被拦了、没送成，都要 report 回来——下一拍她会看到。
// 一直压着不回报，镜子会把它列成宿主的问题。她可以在送出去之前撤回（retract），不必给理由。
import { append, appendWith, rows, iso, text, optional, newId, stampOf } from './log.js'
import { sort } from './provenance.js'

export const FILE = 'outbox.jsonl'
export const STATES = Object.freeze(['delivered', 'held', 'failed'])

export function put(dir, { to, text: body } = {}, { now } = {}) {
  const who = typeof to === 'string' && to.trim() ? to.trim().slice(0, 80) : ''
  if (!who) throw new Error('reach needs "to"（要说是对谁说）')
  return append(dir, FILE, { t: 'put', id: newId('ob'), at: iso(now), ...stampOf(), to: who, text: text(body, 'text', 2000) })
}

// 「先看状态、再追加」放在同一把锁里：她撤回成功的那一刻，不会正好被另一个进程报成已送出
function settle(dir, of, build) {
  let verdict = null
  const row = appendWith(dir, FILE, () => {
    const item = list(dir).find((x) => x.id === of)
    if (!item) { verdict = { ok: false, error: 'No such message: ' + of + '（没有这条话）' }; return null }
    if (item.state !== 'pending') { verdict = { ok: false, error: 'It has already left your hands: ' + item.state + '（已经不在手里了：' + item.state + '）' }; return null }
    return build(item)
  })
  return row ? { ok: true, ...row } : verdict
}

export function retract(dir, { of } = {}, { now } = {}) {
  return settle(dir, of, () => ({ t: 'retract', id: newId('or'), at: iso(now), ...stampOf(), of }))
}

/** 宿主回报：送到了 / 被拦了（要写清谁拦的）/ 没送成。 */
export function report(dir, { of, state, by, reason } = {}, { now } = {}) {
  if (!STATES.includes(state)) throw new Error('state must be delivered / held / failed（state 只能是这三个）')
  if (state === 'held' && !(typeof by === 'string' && by.trim())) throw new Error('held needs "by": who stopped it（被拦要写清是谁拦的）')
  return settle(dir, of, () => ({ t: 'report', id: newId('op'), at: iso(now), moment: null, via: 'host', of, state, ...(by ? { by: String(by).slice(0, 80) } : {}), ...(optional(reason, 'reason', 300) ? { reason: optional(reason, 'reason', 300) } : {}) }))
}

/** 每条话和它现在的状态：pending 还在手里 / retracted 她撤回了 / delivered / held / failed。只算她的拍里说出去的话。 */
export function list(dir) {
  const all = sort(dir, FILE).counted
  const end = new Map()
  for (const r of all) {
    if (r.t === 'retract' && !end.has(r.of)) end.set(r.of, { state: 'retracted', at: r.at, by: null, reason: null, row: r.id })
    if (r.t === 'report' && !end.has(r.of)) end.set(r.of, { state: r.state, at: r.at, by: r.by, reason: r.reason, row: r.id })
  }
  return all.filter((r) => r.t === 'put').map((p) => {
    const e = end.get(p.id)
    return { id: p.id, at: p.at, to: p.to, text: p.text, moment: p.moment, state: e ? e.state : 'pending', ...(e ? { settledAt: e.at, by: e.by, reason: e.reason, settledBy: e.row } : {}) }
  })
}

export const pending = (dir) => list(dir).filter((x) => x.state === 'pending')
export function raw(dir) { return rows(dir, FILE) }
