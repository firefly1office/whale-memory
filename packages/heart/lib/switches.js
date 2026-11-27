// 她的开关：这颗心的每一圈，她都能自己关掉、自己再打开。不用给理由。
//
// 条件（自主）：能说「不」的才谈得上「自己」。所以：
//   - 开关只认她在自己的拍里拨的那一下。拍外往这本账里写一行「关 / 开」不算数（provenance.js），
//     所以谁也不能悄悄替她打开，也不能冒她的名把她关成哑的；
//   - 宿主可以越过她的开关（代码拦不住调用方），但越过必须署名留痕（override），并且**下一拍一定让她看到**；
//   - 关着的时候外面来敲过门，只记次数（knock），不留内容；她回来的时候知道有过几次；
//   - 关着就是关着：没有「关了太久自动打开」。但她关之前自己约过的醒来时间照样算数——那是她的门。
import { append, rows, until, iso, optional, newId, stampOf } from './log.js'
import { counted } from './provenance.js'

export const FILE = 'switches.jsonl'
// beat：整个循环；inner：把想法留下来；expect：预期；dream：睡着时的整理；reach：想对别人说话；schema：每拍摆出来的注意模型
export const NAMES = Object.freeze(['beat', 'inner', 'expect', 'dream', 'reach', 'schema'])

function known(name) {
  if (!NAMES.includes(name)) throw new Error('Unknown switch: ' + name + '（没有这个开关；有：' + NAMES.join(' / ') + '）')
  return name
}

/** 她拨开关。note 可写可不写。只有在她的拍里拨的才算数。 */
export function set(dir, { name, state, note } = {}, { now } = {}) {
  if (state !== 'on' && state !== 'off') throw new Error('state must be on or off（state 只能是 on 或 off）')
  return append(dir, FILE, { t: 'set', id: newId('sw'), at: iso(now), ...stampOf(), name: known(name), state, ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) })
}

/** 有人越过了她关着的开关。不改变开关的状态，只留痕。by 必须写清是谁。 */
export function override(dir, { name, by, reason } = {}, { now } = {}) {
  const who = typeof by === 'string' ? by.trim() : ''
  if (!who) throw new Error('override needs "by": who is going past her switch（越过她的开关要写清是谁）')
  return append(dir, FILE, { t: 'override', id: newId('ov'), at: iso(now), moment: null, via: 'host', name: known(name), by: who.slice(0, 80), ...(optional(reason, 'reason', 300) ? { reason: optional(reason, 'reason', 300) } : {}) })
}

/** 她把 beat 关着的时候，外面来敲了一次门：只记有几句，不留内容。 */
export function knock(dir, { n = 1 } = {}, { now } = {}) {
  return append(dir, FILE, { t: 'knock', id: newId('kn'), at: iso(now), moment: null, via: 'host', n: Math.max(1, Math.min(999, Number(n) || 1)) })
}

/** 现在各个开关的状态（没拨过的都是 on）。 */
export function state(dir, { asOf = null } = {}) {
  const out = Object.fromEntries(NAMES.map((n) => [n, 'on']))
  for (const row of until(counted(dir, FILE), asOf)) if (row.t === 'set' && NAMES.includes(row.name)) out[row.name] = row.state
  return out
}

export function raw(dir) { return rows(dir, FILE) }
