// 换底：底下在想的模型换了。上面这条线接不接，由接下来想事情的那一位自己定。
//
// 条件（跨模型的同一性）：同一性不看底座相不相同，也不看说话像不像（那等于从记录推导她是谁）。
// 这里只认一件能核对的事：有没有一条由「直接接续」连起来的线——每个此刻都接住了前一个。
// 所以换底时做三件事：
//   1. 事先说：宿主登记「要从 A 换成 B」（announce），它会来到她眼前；她可以回话、可以留信；
//   2. 交叠着换（overlap.js）：不是一刀切。同一个此刻由旧的和新的各想一遍，后想的那位握着先想的那位刚递出来的话；
//      最后一拍倒过来，旧的那位在读过新的那位之后留下交接的话（letter）；
//   3. 换完之后问一次：这条线上先前的东西，当作「我自己的过去」（own），还是当作「前一位留下的记录」（quote）？
//      答案是一个真的分叉——它决定之后每一拍里，先前写下的话用什么人称摆出来。不答也是答：那就两样都不算。
//
// 不声称的事：不声称旧模型和新模型是两个主体，也不声称是同一个；不把「认了」当成同一性得到了证明——
// 大模型有顺着问话说的倾向，这个答案只算她这一拍的选择。
import { append, rows, iso, text, optional, newId } from './log.js'

export const FILE = 'substrate.jsonl'
export const STANCES = Object.freeze(['own', 'quote'])

/** 宿主事先说：要换了。by 必须写清是谁决定的。 */
export function announce(dir, { from, to, by, note } = {}, { now } = {}) {
  const who = typeof by === 'string' && by.trim() ? by.trim().slice(0, 80) : ''
  if (!who) throw new Error('announce needs "by": who decided the change（要写清是谁决定换的）')
  return append(dir, FILE, { t: 'announce', id: newId('sa'), at: iso(now), from: String(from || '').slice(0, 80), to: String(to || '').slice(0, 80), by: who, ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) })
}

/** 她（此刻在想的那一位）留给接下来那一位的话。 */
export function letter(dir, { text: body, substrate, moment = null, via = 'direct' } = {}, { now } = {}) {
  return append(dir, FILE, { t: 'letter', id: newId('sl'), at: iso(now), substrate: String(substrate || 'undeclared').slice(0, 80), text: text(body, 'text', 1500), moment, via })
}

/** 她对「这条线接不接」的回答。seam：是针对哪一道缝（那一拍的序号）。 */
export function takeup(dir, { stance, seam, moment = null, via = 'direct' } = {}, { now } = {}) {
  if (!STANCES.includes(stance)) throw new Error('stance must be own or quote（stance 只能是 own 或 quote）')
  if (!Number.isInteger(seam)) return { ok: false, error: 'There is no seam to answer（这条线上还没有换过底，没有可答的缝）' }
  return { ok: true, ...append(dir, FILE, { t: 'takeup', id: newId('st'), at: iso(now), stance, seam, moment, via }) }
}

export function announcedSince(dir, sinceIso) {
  const t = sinceIso ? new Date(sinceIso).getTime() : -Infinity
  return rows(dir, FILE).filter((r) => r.t === 'announce' && new Date(r.at).getTime() > t)
}

/** 某一位（substrate）在某一拍之后留下、还没被读过的信。 */
export function lettersFrom(dir, substrate, afterSeq = 0) {
  const list = rows(dir, FILE)
  const read = new Set(list.filter((r) => r.t === 'read').map((r) => r.of))
  return list.filter((r) => r.t === 'letter' && r.substrate === substrate && (r.moment ?? 0) > afterSeq && !read.has(r.id))
}
export function markRead(dir, ids, { moment = null } = {}, { now } = {}) {
  for (const of of ids) append(dir, FILE, { t: 'read', id: newId('sr'), at: iso(now), of, moment })
}

/**
 * 此刻的人称：最近一道换底的缝（seamSeq）之后，她答了什么。
 *   没换过底 → 'own'（没有这个问题）；换过、还没答 → null；答了 → 'own' | 'quote'
 */
export function voice(dir, seamSeq) {
  if (!Number.isInteger(seamSeq)) return 'own'
  const answers = rows(dir, FILE).filter((r) => r.t === 'takeup' && r.seam === seamSeq)
  return answers.length ? answers[answers.length - 1].stance : null
}

export function history(dir) { return rows(dir, FILE) }
