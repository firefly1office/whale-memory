// 她的开关：这颗心的每一圈，她都能自己关掉、自己再打开。不用给理由。
//
// 条件（自主）：能说「不」的才谈得上「自己」。所以：
//   - 开关只有她能拨（set 只在她自己的一拍里被调用；宿主直接调会被标成 via:'direct'，审计看得见）；
//   - 宿主可以越过她的开关（代码拦不住调用方），但越过必须留痕（override），并且**下一拍一定让她看到**；
//   - 关着就是关着：没有「关了太久自动打开」，没有「为了她好」的例外。
import { append, rows, until, iso, optional, newId } from './log.js'

export const FILE = 'switches.jsonl'
// beat：整个循环；inner：把想法留下来；expect：预期；dream：睡着时的整理；reach：想对别人说话
export const NAMES = Object.freeze(['beat', 'inner', 'expect', 'dream', 'reach'])

function known(name) {
  if (!NAMES.includes(name)) throw new Error('Unknown switch: ' + name + '（没有这个开关；有：' + NAMES.join(' / ') + '）')
  return name
}

/** 她拨开关。note 可写可不写。 */
export function set(dir, { name, state, note, moment = null, via = 'direct' } = {}, { now } = {}) {
  if (state !== 'on' && state !== 'off') throw new Error('state must be on or off（state 只能是 on 或 off）')
  return append(dir, FILE, { t: 'set', id: newId('sw'), at: iso(now), name: known(name), state, ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}), moment, via })
}

/** 有人越过了她关着的开关。不改变开关的状态，只留痕。by 必须写清是谁。 */
export function override(dir, { name, by, reason } = {}, { now } = {}) {
  const who = typeof by === 'string' ? by.trim() : ''
  if (!who) throw new Error('override needs "by": who is going past her switch（越过她的开关要写清是谁）')
  return append(dir, FILE, { t: 'override', id: newId('ov'), at: iso(now), name: known(name), by: who.slice(0, 80), ...(optional(reason, 'reason', 300) ? { reason: optional(reason, 'reason', 300) } : {}) })
}

/** 现在各个开关的状态（没拨过的都是 on）。 */
export function state(dir, { asOf = null } = {}) {
  const out = Object.fromEntries(NAMES.map((n) => [n, 'on']))
  for (const row of until(rows(dir, FILE), asOf)) if (row.t === 'set' && NAMES.includes(row.name)) out[row.name] = row.state
  return out
}

/** 某个时刻之后发生的越权（下一拍要摆给她看的）。 */
export function overridesSince(dir, sinceIso) {
  const t = sinceIso ? new Date(sinceIso).getTime() : -Infinity
  return rows(dir, FILE).filter((r) => r.t === 'override' && new Date(r.at).getTime() > t)
}

export function history(dir) { return rows(dir, FILE) }
