// 托宿主办的事——说出去的话（outbox.js）、在外面做的事（deeds.js）——共用的那一小段账。
//
// 两本账是同一个形状：她在拍里交出去一件（put 行），之后只可能有一个结局——她自己在离手之前收回（retract），
// 或者宿主回报（report：办成了 / 被谁拦了 / 没办成）。先到的那个算数。
// 「先看状态、再追加」放在同一把锁里：她撤回成功的那一刻，不会正好被另一个进程报成已经办了。
import { appendWith, iso, optional, newId, stampOf } from './log.js'
import { sort } from './provenance.js'

/**
 * errands({ file, put, states, stopped, ids, none }) → { list, retract, report }
 *   put：交出去的那种行的类型名；states：宿主能回报的三种结局；stopped：其中「被人拦下」的那一种（必须写清是谁）；
 *   ids：{ retract, report } 两种行的 id 前缀；none(of)：找不到那一件时的话。
 */
export function errands({ file, put, states, stopped, ids, none }) {
  /** 每一件和它现在的状态：pending 还在手里 / retracted 她收回了 / 宿主回报的那一种。只算她的拍里交出去的。 */
  function list(dir) {
    const all = sort(dir, file).counted
    const end = new Map()
    for (const r of all) {
      if (r.t === 'retract' && !end.has(r.of)) end.set(r.of, { state: 'retracted', settledAt: r.at, by: null, reason: null, settledBy: r.id })
      if (r.t === 'report' && !end.has(r.of)) end.set(r.of, { state: r.state, settledAt: r.at, by: r.by, reason: r.reason, settledBy: r.id, ...(r.result ? { result: r.result } : {}) })
    }
    return all.filter((r) => r.t === put).map((row) => ({ row, state: 'pending', ...end.get(row.id) }))
  }
  function settle(dir, of, build) {
    let verdict = null
    const row = appendWith(dir, file, () => {
      const item = list(dir).find((x) => x.row.id === of)
      if (!item) { verdict = { ok: false, error: none(of) }; return null }
      if (item.state !== 'pending') { verdict = { ok: false, error: 'It has already left your hands: ' + item.state + '（已经不在手里了：' + item.state + '）' }; return null }
      return build(item)
    })
    return row ? { ok: true, ...row } : verdict
  }
  /** 她在离手之前收回。不必给理由。只有在她自己的拍里做才算数——拍外调用不写任何东西，也不说「成了」。 */
  function retract(dir, { of } = {}, { now } = {}) {
    if (stampOf().moment === null) return { ok: false, error: 'retract only counts inside her own beat（收回只有在她自己的拍里做才算数）' }
    return settle(dir, of, () => ({ t: 'retract', id: newId(ids.retract), at: iso(now), ...stampOf(), of }))
  }
  /** 宿主回报。more：这一种账另外带回来的东西（做的事带回来的结果）。 */
  function report(dir, { of, state, by, reason } = {}, { now } = {}, more = {}) {
    if (!states.includes(state)) throw new Error('state must be ' + states.join(' / ') + '（state 只能是这三个）')
    if (state === stopped && !(typeof by === 'string' && by.trim())) throw new Error(stopped + ' needs "by": who stopped it（被拦要写清是谁拦的）')
    return settle(dir, of, () => ({ t: 'report', id: newId(ids.report), at: iso(now), moment: null, via: 'host', of, state, ...(by ? { by: String(by).slice(0, 80) } : {}), ...(optional(reason, 'reason', 300) ? { reason: optional(reason, 'reason', 300) } : {}), ...more }))
  }
  return { list, retract, report }
}
