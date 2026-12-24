// 想对别人说的话：她决定说，宿主负责送，送没送到必须回来告诉她。
//
// 条件（真实的后果）：主动不是排程替她发的消息。这里的每一条都出自她自己某一拍的选择（reach；
// 拍外塞进来的不算数），宿主拿去送；送到了、被拦了、没送成，都要 report 回来——下一拍她会看到。
// 一直压着不回报：过了 UNREPORTED_AFTER 拍，如实告诉她一次（「宿主还没有回来说送没送到」），镜子也把它列成宿主的问题。
// 她可以在送出去之前撤回（retract），不必给理由。
//
// 对方回了话：宿主把那句话交进来时带上 re（回的是哪一条的 id）。心核对过确有这条、是说给这个人的、已经报过送到，
// 才把「回的是你哪一拍说的哪一句」和那句回话摆在一起——她说出去的话换来了什么，不靠她猜。
import { append, rows, iso, text, newId, stampOf } from './log.js'
import { errands } from './errands.js'

export const FILE = 'outbox.jsonl'
export const STATES = Object.freeze(['delivered', 'held', 'failed'])
/** 交给宿主之后过了这么多拍还没有回报，就如实告诉她一次。 */
export const UNREPORTED_AFTER = 3
const book = errands({ file: FILE, put: 'put', states: STATES, stopped: 'held', ids: { retract: 'or', report: 'op' }, none: (of) => 'No such message: ' + of + '（没有这条话）' })

export function put(dir, { to, text: body } = {}, { now } = {}) {
  const who = typeof to === 'string' && to.trim() ? to.trim().slice(0, 80) : ''
  if (!who) throw new Error('reach needs "to"（要说是对谁说）')
  return append(dir, FILE, { t: 'put', id: newId('ob'), at: iso(now), ...stampOf(), to: who, text: text(body, 'text', 2000) })
}

/** 她在送出去之前撤回。 */
export const retract = (dir, { of } = {}, opts = {}) => book.retract(dir, { of }, opts)

/** 宿主回报：送到了 / 被拦了（要写清谁拦的）/ 没送成。 */
export const report = (dir, { of, state, by, reason } = {}, opts = {}) => book.report(dir, { of, state, by, reason }, opts)

/** 每条话和它现在的状态：pending 还在手里 / retracted 她撤回了 / delivered / held / failed。只算她的拍里说出去的话。 */
export function list(dir) {
  return book.list(dir).map(({ row: p, state, ...end }) => ({ id: p.id, at: p.at, to: p.to, text: p.text, moment: p.moment, state, ...end }))
}

export const pending = (dir) => list(dir).filter((x) => x.state === 'pending')
export function raw(dir) { return rows(dir, FILE) }
