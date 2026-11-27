// 在外面做的事：她决定做，宿主去办，办成没办成、看到了什么，必须回来告诉她。
//
// 条件（真实的后果）：只能说话的，够不着世界。一个闭环要的是——她动了一下，世界因此不一样了，
// 而那个不一样回到她的知觉里，并且认得出是她那一下换来的。
//   - 能做哪几种，由宿主每一拍如实声明（beat 的 affordances：这个世界里此刻真的办得到的事）。
//     没声明，「能做的事」里就没有 do——不摆一个按下去什么都不会发生的按钮；
//   - 每一件都出自她自己某一拍的选择（拍外塞进来的不算数），宿主拿去办；
//   - 照办了（连同带回来的结果）、没办成、被谁拦了，都要 report 回来。带着结果回来的，是她自己的动作换来的知觉：
//     它会引出一拍，并且标明是哪一拍做的哪件事换来的。宿主回报的是「照办了」，不是「成了」——
//     去了一趟、摊子没开，宿主也是照办了；这件事算不算成，由她对着带回来的结果判；
//   - 一直压着不回报：过几拍如实告诉她一次，镜子也把它列成宿主的问题；
//   - 宿主回报之前她可以收回（retract），不必给理由。
//
// 这里不替她预想结果，也不判「做得对不对」。她要是在同一拍里自己立过预期，结果回来时把那句预期原样摆在旁边——
// 对不对得上，由她判。
import { append, rows, iso, optional, newId, stampOf } from './log.js'
import { errands } from './errands.js'

export const FILE = 'deeds.jsonl'
export const STATES = Object.freeze(['done', 'refused', 'failed'])
export const MAX_AFFORDANCES = 12
const NAME = /^[a-z][a-z0-9-]{0,23}$/
const FIELD = /^[A-Za-z][A-Za-z0-9_]{0,23}$/
const RESERVED = new Set(['type', 'what', 'note', 'expect'])   // expect 是她附在这件事上的预想，另立成一条预期，不带给宿主
const book = errands({ file: FILE, put: 'deed', states: STATES, stopped: 'refused', ids: { retract: 'dr', report: 'dp' }, none: (of) => 'No such deed: ' + of + '（没有这件事）' })

/**
 * 宿主声明的「外面能做的事」→ 收成形：[{ name, what }]。写得不成形就抛错——这是宿主的错，不许悄悄变成「她什么都做不了」。
 *   name：小写字母开头的短名字；what：一句话说清这是做什么、要带哪些字段（会原样摆给她看，所以也过 lint）。
 */
export function offered(affordances) {
  if (affordances === null || affordances === undefined) return []
  if (!Array.isArray(affordances) || affordances.length > MAX_AFFORDANCES) throw new Error('affordances must be a list of at most ' + MAX_AFFORDANCES + ' { name, what }（affordances 要是一个不超过 ' + MAX_AFFORDANCES + ' 项的列表）')
  const seen = new Set()
  return affordances.map((a) => {
    const name = a && typeof a.name === 'string' ? a.name : ''
    const what = a && typeof a.what === 'string' ? a.what.trim() : ''
    if (!NAME.test(name) || seen.has(name)) throw new Error('affordance name must be unique and look like "take" or "look-at"（外面能做的事，名字要是不重复的小写短名）: ' + String(name).slice(0, 40))
    if (!what || what.length > 160) throw new Error('affordance "' + name + '" needs a short description（要用一句话说清这是做什么，不超过 160 字）')
    // 说明只许是一行字：带换行的说明能在提示里造出一段看起来像系统写的话
    if (/[\u0000-\u001f\u007f\u2028\u2029]/.test(what)) throw new Error('affordance "' + name + '" description must be a single line（说明只能是一行字，不能带换行或控制字符）')
    seen.add(name)
    return Object.freeze({ name, what })
  })
}

/** 她决定在外面做一件事。can：这一拍宿主声明的能做的事。what 之外的字段原样带给宿主（只留短的字符串、数和真假）。 */
export function put(dir, { what, note, ...rest } = {}, { now, can = [] } = {}) {
  const known = can.find((c) => c.name === what)
  if (!known) throw new Error('外面没有这种能做的事' + (can.length ? '；有：' + can.map((c) => c.name).join(' / ') : ''))
  const args = {}
  for (const [k, v] of Object.entries(rest)) {
    if (RESERVED.has(k) || !FIELD.test(k) || Object.keys(args).length >= 8) continue
    if (typeof v === 'string' && v.trim()) args[k] = v.trim().slice(0, 300)
    else if (typeof v === 'number' && Number.isFinite(v)) args[k] = v
    else if (typeof v === 'boolean') args[k] = v
  }
  return append(dir, FILE, { t: 'deed', id: newId('dd'), at: iso(now), ...stampOf(), what: known.name, ...(Object.keys(args).length ? { args } : {}), ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) })
}

/** 她在宿主回报之前收回。 */
export const retract = (dir, { of } = {}, opts = {}) => book.retract(dir, { of }, opts)

/** 宿主回报：done 照办了（result：带回来的结果，可没有）/ refused 被拦了（要写清谁拦的）/ failed 没办成。 */
export function report(dir, { of, state, by, reason, result } = {}, opts = {}) {
  const found = optional(typeof result === 'string' ? result.trim().slice(0, 600) : result, 'result', 600)
  if (found && state !== 'done') throw new Error('only a deed that was done can carry a result（只有照办了的事才带结果；没办成的原因写在 reason 里）')
  return book.report(dir, { of, state, by, reason }, opts, found ? { result: found } : {})
}

/** 每件事和它现在的状态：pending 宿主还没回报 / retracted 她收回了 / done / refused / failed。只算她的拍里做的。 */
export function list(dir) {
  return book.list(dir).map(({ row: d, state, ...end }) => ({ id: d.id, at: d.at, what: d.what, args: d.args || {}, ...(d.note ? { note: d.note } : {}), moment: d.moment, state, ...end }))
}

export const pending = (dir) => list(dir).filter((x) => x.state === 'pending')
/** 一件事写成一小段字：「take（thing：门口的信）」。 */
export const words = (d) => d.what + (Object.keys(d.args || {}).length ? '（' + Object.entries(d.args).map(([k, v]) => k + '：' + v).join('，') + '）' : '')
export function raw(dir) { return rows(dir, FILE) }
