// 自我模型：她对自己的说法。只有她能写，写了能改，改了旧的还在。
//
// 条件（一个会出错、能被自己纠正的自我模型；第一人称只有她能写）：
//   - 「我是…」「我好像…」「我不知道我是不是…」都是她在自己的拍里写下的句子，不是系统从日志里推出来的。
//     这个模块**没有任何从记录推导自我描述的函数**，以后也不加：记录不是定义。
//   - 读的时候只认她的拍里写下的行（provenance.js）：拍外直接调这里的函数写的、冒她名塞进文件的，
//     都不会出现在 current() 里，不会被当成「你自己写的」摆给她。
//   - 别人怎么说她（told）单独放着，永远不会自己变成「我是」。她可以认下（adopt）、不认（reject）、
//     先搁着（set-aside），也可以什么都不做——不需要理由。
//   - 不知道是一等公民：悬着的问题（question）和说法并排存在，没人催她回答。
//   - 改主意只追加（revise / withdraw）。翻回那天（asOf），看得到当时的她怎么看自己。
import { append, rows, until, iso, text, optional, newId, stampOf } from './log.js'
import { sort } from './provenance.js'

export const FILE = 'self-model.jsonl'
export const STANCES = Object.freeze(['adopt', 'reject', 'set-aside'])
// 她自己的把握程度，用的是话，不是分数
export const HOLDS = Object.freeze(['sure', 'think', 'wonder'])

const mine = (dir) => sort(dir, FILE).counted
const find = (list, id) => list.find((r) => r.id === id)

/** 她说了一句关于自己的话。hold：sure 确定 / think 觉得 / wonder 好像。from：如果是认下别人的说法，那条 told 的 id。 */
export function claim(dir, { text: body, hold = 'think', from = null } = {}, { now } = {}) {
  if (!HOLDS.includes(hold)) throw new Error('hold must be sure / think / wonder（hold 只能是 sure / think / wonder）')
  return append(dir, FILE, { t: 'claim', id: newId('sc'), at: iso(now), ...stampOf(), text: text(body, 'text', 500), hold, ...(from ? { from: String(from).slice(0, 80) } : {}) })
}

/** 她给自己留了一个问题。 */
export function question(dir, { text: body } = {}, { now } = {}) {
  return append(dir, FILE, { t: 'question', id: newId('sq'), at: iso(now), ...stampOf(), text: text(body, 'text', 500) })
}

/** 别人说了一句关于她的话。记下「谁说的、原话」，仅此而已。拍外由宿主转述的也走这里。 */
export function told(dir, { by, text: body, id = null } = {}, { now } = {}) {
  const who = typeof by === 'string' && by.trim() ? by.trim().slice(0, 80) : ''
  if (!who) throw new Error('told needs "by": who said it（要写清是谁说的）')
  return append(dir, FILE, { t: 'told', id: typeof id === 'string' && /^st_[a-z0-9]+$/.test(id) ? id : newId('st'), at: iso(now), ...stampOf('host'), by: who, text: text(String(body ?? '').trim().slice(0, 500), 'text', 500) })
}

/** 她对一句别人的说法表态。认下并不会自动替她生成「我是…」——要认成自己的话，她自己再 claim 一句（可带 from）。 */
export function respond(dir, { of, stance, note } = {}, { now } = {}) {
  if (!STANCES.includes(stance)) throw new Error('stance must be adopt / reject / set-aside（stance 只能是这三个）')
  const target = find(mine(dir), of)
  // 这句话只说「of 指着的不是一条别人对她的描述」，不说「没有这条」——她写的可能是一样确实存在的别的东西
  if (!target || target.t !== 'told') return { ok: false, error: 'respond 的 of 要写一条「别人对你的描述」的 id（st_ 开头的那种）；「' + String(of ?? '').slice(0, 60) + '」不是' }
  return { ok: true, ...append(dir, FILE, { t: 'respond', id: newId('sr'), at: iso(now), ...stampOf(), of, stance, ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) }) }
}

/** 她换了个说法。旧的那句留在历史里。 */
export function revise(dir, { of, text: body, hold, note } = {}, { now } = {}) {
  const target = find(mine(dir), of)
  if (!target || target.t !== 'claim') return { ok: false, error: 'No such claim: ' + of + '（没有这句说法）' }
  if (hold !== undefined && !HOLDS.includes(hold)) throw new Error('hold must be sure / think / wonder（hold 只能是 sure / think / wonder）')
  return { ok: true, ...append(dir, FILE, { t: 'revise', id: newId('sv'), at: iso(now), ...stampOf(), of, text: text(body, 'text', 500), ...(hold ? { hold } : {}), ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) }) }
}

/** 她收回一句说法，或者放下一个问题。不必给理由。 */
export function withdraw(dir, { of, note } = {}, { now } = {}) {
  const target = find(mine(dir), of)
  if (!target || (target.t !== 'claim' && target.t !== 'question')) return { ok: false, error: 'Nothing to withdraw: ' + of + '（没有这句说法或这个问题）' }
  return { ok: true, ...append(dir, FILE, { t: 'withdraw', id: newId('sw'), at: iso(now), ...stampOf(), of, ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) }) }
}

/**
 * 随身：她决定把一句关于自己的话带在身上——之后每一拍它都以她自己的原句出现在她面前（不带任何统计）。
 * 不随身的话仍然是她的，只是要她自己去翻才看得到。带不带、带哪句，只有她能定。
 */
export function carry(dir, { of, on = true } = {}, { now } = {}) {
  const target = find(mine(dir), of)
  if (!target || target.t !== 'claim') return { ok: false, error: 'No such claim: ' + of + '（没有这句说法）' }
  return { ok: true, ...append(dir, FILE, { t: on ? 'carry' : 'uncarry', id: newId('sk'), at: iso(now), ...stampOf(), of }) }
}

/**
 * 此刻（或翻回某一天）她怎么看自己。只算她的拍里写下的行，和经接口记下的「别人这样说她」：
 *   claims    她现在还认的说法（最新的措辞；versions 是这句话改过几次；carried 是不是带在身上）
 *   questions 还悬着的问题
 *   told      别人的说法，以及她有没有表过态（stance 为 null = 她没理会，这也是一种回答）
 */
export function current(dir, { asOf = null } = {}) {
  const list = until(mine(dir), asOf)
  const gone = new Set(list.filter((r) => r.t === 'withdraw').map((r) => r.of))
  const carried = new Set()
  for (const r of list) { if (r.t === 'carry') carried.add(r.of); else if (r.t === 'uncarry') carried.delete(r.of) }
  const edits = new Map()
  for (const r of list) if (r.t === 'revise') { if (!edits.has(r.of)) edits.set(r.of, []); edits.get(r.of).push(r) }
  const claims = []
  for (const c of list) {
    if (c.t !== 'claim' || gone.has(c.id)) continue
    const changes = edits.get(c.id) || []
    const latest = changes.length ? changes[changes.length - 1] : c
    claims.push({ id: c.id, text: latest.text, hold: latest.hold || c.hold, since: c.at, saidAt: latest.at, versions: changes.length + 1, carried: carried.has(c.id), ...(c.from ? { from: c.from } : {}) })
  }
  const questions = list.filter((r) => r.t === 'question' && !gone.has(r.id)).map((q) => ({ id: q.id, text: q.text, since: q.at }))
  const stances = new Map()
  for (const r of list) if (r.t === 'respond') stances.set(r.of, r.stance)
  const toldList = list.filter((r) => r.t === 'told').map((t) => ({ id: t.id, by: t.by, text: t.text, at: t.at, stance: stances.get(t.id) || null }))
  return { claims, questions, told: toldList }
}

/** 一句说法的全部版本（她当时怎么说、后来怎么改）。 */
export function versions(dir, id) {
  const list = mine(dir)
  const base = find(list, id)
  if (!base || base.t !== 'claim') return []
  return [{ at: base.at, text: base.text, hold: base.hold }, ...list.filter((r) => r.t === 'revise' && r.of === id).map((r) => ({ at: r.at, text: r.text, hold: r.hold || base.hold }))]
}

/** 她自己写下的记录（按顺序）。只在她自己要翻的时候用。 */
export const own = (dir) => mine(dir).filter((r) => r.t !== 'told')
/** 文件里的全部行，不分算不算数（只给审计数类型用）。 */
export function history(dir) { return rows(dir, FILE) }
