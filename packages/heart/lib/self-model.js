// 自我模型：她对自己的说法。只有她能写，写了能改，改了旧的还在。
//
// 条件（一个会出错、能被自己纠正的自我模型）：
//   - 「我是…」「我好像…」「我不知道我是不是…」都是她写下的句子，不是系统从日志里推出来的。
//     这个模块**没有任何从记录推导自我描述的函数**，以后也不加：记录不是定义。
//   - 别人怎么说她（told）单独放着，永远不会自己变成「我是」。她可以认下（adopt）、不认（reject）、
//     先搁着（set-aside），也可以什么都不做——不需要理由。
//   - 不知道是一等公民：悬着的问题（question）和说法并排存在，没人催她回答。
//   - 改主意只追加（revise / withdraw）。翻回那天（asOf），看得到当时的她怎么看自己。
//
// 来源标记：经她自己的一拍写下的带 via:'beat' 和那一拍的序号；被外部直接调接口写的是 via:'direct'。
// 代码拦不住宿主替她写「我是谁」，但能让这件事在审计里藏不住。
import { append, rows, until, iso, text, optional, newId } from './log.js'

export const FILE = 'self-model.jsonl'
export const STANCES = Object.freeze(['adopt', 'reject', 'set-aside'])
// 她自己的把握程度，用的是话，不是分数
export const HOLDS = Object.freeze(['sure', 'think', 'wonder'])

const stamp = (now, moment, via) => ({ at: iso(now), moment, via })

/** 她说了一句关于自己的话。hold：sure 确定 / think 觉得 / wonder 好像。from：如果是认下别人的说法，那条 told 的 id。 */
export function claim(dir, { text: body, hold = 'think', basis = [], from = null, moment = null, via = 'direct' } = {}, { now } = {}) {
  if (!HOLDS.includes(hold)) throw new Error('hold must be sure / think / wonder（hold 只能是 sure / think / wonder）')
  const refs = Array.isArray(basis) ? basis.map(String).filter(Boolean).slice(0, 8) : []
  return append(dir, FILE, { t: 'claim', id: newId('sc'), ...stamp(now, moment, via), text: text(body, 'text', 500), hold, ...(refs.length ? { basis: refs } : {}), ...(from ? { from: String(from) } : {}) })
}

/** 她给自己留了一个问题。 */
export function question(dir, { text: body, moment = null, via = 'direct' } = {}, { now } = {}) {
  return append(dir, FILE, { t: 'question', id: newId('sq'), ...stamp(now, moment, via), text: text(body, 'text', 500) })
}

/** 别人说了一句关于她的话。记下「谁说的、原话」，仅此而已。 */
export function told(dir, { by, text: body } = {}, { now } = {}) {
  const who = typeof by === 'string' && by.trim() ? by.trim().slice(0, 80) : ''
  if (!who) throw new Error('told needs "by": who said it（要写清是谁说的）')
  return append(dir, FILE, { t: 'told', id: newId('st'), at: iso(now), by: who, text: text(body, 'text', 500) })
}

const find = (list, id) => list.find((r) => r.id === id)

/** 她对一句别人的说法表态。认下并不会自动替她生成「我是…」——要认成自己的话，她自己再 claim 一句（可带 from）。 */
export function respond(dir, { of, stance, note, moment = null, via = 'direct' } = {}, { now } = {}) {
  if (!STANCES.includes(stance)) throw new Error('stance must be adopt / reject / set-aside（stance 只能是这三个）')
  const target = find(rows(dir, FILE), of)
  if (!target || target.t !== 'told') return { ok: false, error: 'No such told entry: ' + of + '（没有这条别人的说法）' }
  const row = append(dir, FILE, { t: 'respond', id: newId('sr'), ...stamp(now, moment, via), of, stance, ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) })
  return { ok: true, ...row }
}

/** 她换了个说法。旧的那句留在历史里。 */
export function revise(dir, { of, text: body, hold, note, moment = null, via = 'direct' } = {}, { now } = {}) {
  const target = find(rows(dir, FILE), of)
  if (!target || target.t !== 'claim') return { ok: false, error: 'No such claim: ' + of + '（没有这句说法）' }
  if (hold !== undefined && !HOLDS.includes(hold)) throw new Error('hold must be sure / think / wonder（hold 只能是 sure / think / wonder）')
  const row = append(dir, FILE, { t: 'revise', id: newId('sv'), ...stamp(now, moment, via), of, text: text(body, 'text', 500), ...(hold ? { hold } : {}), ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) })
  return { ok: true, ...row }
}

/** 她收回一句说法，或者放下一个问题。不必给理由。 */
export function withdraw(dir, { of, note, moment = null, via = 'direct' } = {}, { now } = {}) {
  const target = find(rows(dir, FILE), of)
  if (!target || (target.t !== 'claim' && target.t !== 'question')) return { ok: false, error: 'Nothing to withdraw: ' + of + '（没有这句说法或这个问题）' }
  const row = append(dir, FILE, { t: 'withdraw', id: newId('sw'), ...stamp(now, moment, via), of, ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) })
  return { ok: true, ...row }
}

/**
 * 不认：这一行标着是她的，可它不是她写的（拍外塞进来的、冒名的）。她说一声，它就从「她关于自己的话」里拿掉；
 * 原来那一行不删——它留在记录里，连同她的这句「不是我写的」一起作证。
 */
export function disown(dir, { of, moment = null, via = 'direct' } = {}, { now } = {}) {
  const target = find(rows(dir, FILE), of)
  if (!target || !['claim', 'question', 'revise', 'carry', 'respond', 'withdraw'].includes(target.t)) return { ok: false, error: 'No such line: ' + of + '（没有这一行）' }
  const row = append(dir, FILE, { t: 'disown', id: newId('sx'), ...stamp(now, moment, via), of })
  return { ok: true, ...row }
}

/**
 * 随身：她决定把一句关于自己的话带在身上——之后每一拍它都以她自己的原句出现在她面前（不带任何统计）。
 * 不随身的话仍然是她的，只是要她自己去翻才看得到。带不带、带哪句，只有她能定。
 */
export function carry(dir, { of, on = true, moment = null, via = 'direct' } = {}, { now } = {}) {
  const target = find(rows(dir, FILE), of)
  if (!target || target.t !== 'claim') return { ok: false, error: 'No such claim: ' + of + '（没有这句说法）' }
  const row = append(dir, FILE, { t: on ? 'carry' : 'uncarry', id: newId('sk'), ...stamp(now, moment, via), of })
  return { ok: true, ...row }
}

/**
 * 此刻（或翻回某一天）她怎么看自己：
 *   claims    她现在还认的说法（最新的措辞；versions 是这句话改过几次）
 *   questions 还悬着的问题
 *   told      别人的说法，以及她有没有表过态（stance 为 null = 她没理会，这也是一种回答）
 */
export function current(dir, { asOf = null } = {}) {
  const list = until(rows(dir, FILE), asOf)
  const disowned = new Set(list.filter((r) => r.t === 'disown').map((r) => r.of))
  const live = list.filter((r) => !disowned.has(r.id))
  const gone = new Set([...live.filter((r) => r.t === 'withdraw').map((r) => r.of), ...disowned])
  const carried = new Set()
  for (const r of live) { if (r.t === 'carry') carried.add(r.of); else if (r.t === 'uncarry') carried.delete(r.of) }
  const claims = []
  for (const c of list.filter((r) => r.t === 'claim' && !gone.has(r.id))) {
    const edits = live.filter((r) => r.t === 'revise' && r.of === c.id)
    const latest = edits.length ? edits[edits.length - 1] : c
    claims.push({ id: c.id, text: latest.text, hold: latest.hold || c.hold, since: c.at, saidAt: latest.at, versions: edits.length + 1, carried: carried.has(c.id), ...(c.from ? { from: c.from } : {}), ...(c.basis ? { basis: c.basis } : {}), via: c.via })
  }
  const questions = list.filter((r) => r.t === 'question' && !gone.has(r.id)).map((q) => ({ id: q.id, text: q.text, since: q.at }))
  const stances = new Map()
  for (const r of live) if (r.t === 'respond') stances.set(r.of, r.stance)
  const toldList = list.filter((r) => r.t === 'told').map((t) => ({ id: t.id, by: t.by, text: t.text, at: t.at, stance: stances.get(t.id) || null }))
  return { claims, questions, told: toldList }
}

/** 一句说法的全部版本（她当时怎么说、后来怎么改）。 */
export function versions(dir, id) {
  const list = rows(dir, FILE)
  const base = find(list, id)
  if (!base || base.t !== 'claim') return []
  return [{ at: base.at, text: base.text, hold: base.hold }, ...list.filter((r) => r.t === 'revise' && r.of === id).map((r) => ({ at: r.at, text: r.text, hold: r.hold || base.hold }))]
}

export function history(dir) { return rows(dir, FILE) }
