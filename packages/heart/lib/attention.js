// 注意：一次只装得下几样；哪几样进来要争；哪些东西有资格来争，由她自己定。
//
// 条件一（有限的工作空间与竞争）：全都看得见等于什么都没看见。每一拍，候选按显著度争 CAPACITY 个位置；
//   进来的才会被她这一拍想到，没进来的只留一个数（她知道自己的视野是不全的）。都不够显著，这一拍就是空的。
// 条件二（注意图式）：上一拍「眼前是哪几类、为什么」被做成一个简短的模型交还给她。它可能不对——
//   她可以反驳（dispute），可以自己拨方向（attend），可以说「这个别再摆到我面前」（decline）。
// 条件三（只拉不推）：她自己的东西——留着的问题、没弄完的事、别人说过她的话、睡时的纸条——
//   **默认不会被摆到她面前**。它们放在架子上，她写下配方（pull）说要哪几架，之后那几架才参加竞争。
//   没有人替她决定「该想想自己的事了」。
// 条件四（她自己的膜）：外面来的话进不进来，她可以立规矩（rule）：放进来 / 先搁在架上 / 不收（只记来路）。
//
// 显著度的来源写死在下面这张表里，一共这些，没有藏着的：
//   没有「多久没人理她」这一项，compete() 的参数里也没有时钟。
import { append, rows, iso, optional, newId } from './log.js'
import { touch } from './care.js'

export const FILE = 'attention.jsonl'
export const CAPACITY = 3
// 点火：眼前至少有一样东西的显著度到了这个数，这一拍才会发生。到不了的小东西（回执之类）不会单独把她叫起来，
// 只在有拍的时候占剩下的位置。这是「安静就是安静」的另一半：不是什么风吹草动都算一拍。
export const IGNITION = 1.5

export const WEIGHTS = Object.freeze({
  override: 9,      // 有人越过了她的开关：必须让她看到
  foreign: 9,       // 她的文件在她的拍之外被动过：必须让她看到
  addressed: 3,     // 有人在对她说话
  ahead: 3,         // 宿主事先说：底下要换了
  surprise: 3,      // 一个预期落空了
  looked: 2.5,      // 她自己上一拍要看的东西拿来了
  attend: 2.5,      // 她自己说过要多留意的
  due: 2,           // 一个预期见分晓了，或到了该见分晓的时候
  outcome: 2,       // 她上一拍做的事没照她想的发生（没做成、被改了时间、说出去的话有了着落）
  event: 1.5,       // 外面发生了一件事（不是对她说的）
  told: 1.5,        // 别人说了一句关于她的话
  unfinished: 1.5,  // 架上：她自己留着没弄完的事
  care: 1,          // × 她给的权重（1–3）
  fresh: 1,         // 最近几拍没出现过
  question: 1,      // 架上：她留给自己的问题
  claim: 1,         // 架上：她关于自己的话（没带在身上的）
  held: 1,          // 架上：被她的膜先搁下的话
  grown: 0.8,       // 自传在两拍之间长了几行
  delivered: 0.3,   // 她说出去的一句话送到了（照她想的发生了：不单独叫她起来，有拍的时候顺带告诉她）
  recalled: 0.8,    // 架上：由眼前的事想起的旧经历
  residue: 0.8,     // 架上：睡着时挨在一起的两件事
  habituation: -1.2 // 每连着出现一拍扣一次：同一样东西不会永远占着位置
})
// 不参加竞争、一定有位置的类别
export const MUST_SEE = Object.freeze(['override', 'foreign'])

// 架子：她自己的东西放的地方。要哪几架进到竞争里，她说了算。
export const SHELVES = Object.freeze({
  questions: '你留给自己的问题',
  claims: '你关于自己的话（没带在身上的那些）',
  told: '别人说过你、你还没表态的话',
  held: '被你的规矩先搁下、没放进来的话',
  unfinished: '你在自传里留着没弄完的事',
  recalled: '由眼前的事想起的旧经历',
  residue: '睡着的时候挨在一起的两段经历'
})
export const POLICIES = Object.freeze(['in', 'hold', 'refuse'])

const words = (list, n = 8, len = 40) => (Array.isArray(list) ? [...new Set(list.map((c) => String(c).trim()).filter(Boolean))].slice(0, n).map((c) => c.slice(0, len)) : [])

/** 她拨方向：接下来 beats 拍里，多留意带这些词 / 这些类别的东西。 */
export function attend(dir, { cues = [], kinds = [], beats = 3, moment = null, via = 'direct' } = {}, { now } = {}) {
  const cueList = words(cues)
  const kindList = words(kinds)
  if (!cueList.length && !kindList.length) throw new Error('attend needs cues or kinds（要说留意什么：给几个词，或几个类别）')
  const span = Number(beats)
  if (!Number.isInteger(span) || span < 1 || span > 50) throw new Error('beats must be an integer between 1 and 50（beats 要是 1–50 的整数）')
  return append(dir, FILE, { t: 'attend', id: newId('at'), at: iso(now), cues: cueList, kinds: kindList, from: moment, beats: span, moment, via })
}

/** 她反驳上一拍的注意模型：「我在意的不是这个」。note 是她的话，可不写。 */
export function dispute(dir, { of, note, moment = null, via = 'direct' } = {}, { now } = {}) {
  return append(dir, FILE, { t: 'dispute', id: newId('ad'), at: iso(now), of: of ?? null, ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}), moment, via })
}

/** 她说：这个别再摆到我面前。之后这个 key 不再参加竞争，直到她自己 undecline。 */
export function decline(dir, { key, moment = null, via = 'direct' } = {}, { now } = {}) {
  const k = typeof key === 'string' ? key.trim() : ''
  if (!k) throw new Error('decline needs a key（要说是哪一样）')
  return append(dir, FILE, { t: 'decline', id: newId('dc'), at: iso(now), key: k.slice(0, 200), moment, via })
}
export function undecline(dir, { key, moment = null, via = 'direct' } = {}, { now } = {}) {
  return append(dir, FILE, { t: 'undecline', id: newId('du'), at: iso(now), key: String(key || '').slice(0, 200), moment, via })
}

/** 她写配方：把这几架拉进来（pull）或放回去（drop）。 */
export function pull(dir, { shelves = [], on = true, moment = null, via = 'direct' } = {}, { now } = {}) {
  const list = words(shelves)
  const unknown = list.filter((s) => !Object.prototype.hasOwnProperty.call(SHELVES, s))
  if (!list.length || unknown.length) throw new Error('Unknown shelf: ' + (unknown.join(', ') || '(none)') + '（没有这个架子；有：' + Object.keys(SHELVES).join(' / ') + '）')
  return append(dir, FILE, { t: on ? 'pull' : 'drop', id: newId('rc'), at: iso(now), shelves: list, moment, via })
}

/** 她立规矩：某个人（或所有人 '*'）的某类话（said / about-her / event / '*'），放进来、先搁着、还是不收。 */
export function rule(dir, { from = '*', kind = '*', policy, moment = null, via = 'direct' } = {}, { now } = {}) {
  if (!POLICIES.includes(policy)) throw new Error('policy must be in / hold / refuse（policy 只能是 in / hold / refuse）')
  if (!['said', 'about-her', 'event', '*'].includes(kind)) throw new Error('kind must be said / about-her / event / *（kind 只能是这几个）')
  return append(dir, FILE, { t: 'rule', id: newId('ru'), at: iso(now), from: String(from || '*').trim().slice(0, 80) || '*', kind, policy, moment, via })
}

/** 这一拍（序号 seq）生效的东西：拨向、拒绝过的 key、配方上的架子、膜的规矩。 */
export function standing(dir, seq) {
  const list = rows(dir, FILE)
  const active = list.filter((r) => r.t === 'attend' && (r.from === null || r.from === undefined || seq - r.from <= r.beats))
  const declined = new Set()
  const recipe = new Set()
  const rules = []
  for (const r of list) {
    if (r.t === 'decline') declined.add(r.key)
    else if (r.t === 'undecline') declined.delete(r.key)
    else if (r.t === 'pull') for (const s of r.shelves) recipe.add(s)
    else if (r.t === 'drop') for (const s of r.shelves) recipe.delete(s)
    else if (r.t === 'rule') rules.push(r)
  }
  return { attend: active, declined, recipe, rules, disputes: list.filter((r) => r.t === 'dispute').length }
}

/** 一句外面来的话，照她的规矩该怎么办。越具体的规矩越优先，同样具体取最后立的。没有规矩 = 放进来。 */
export function admit(rules, { from = '', kind = 'said' } = {}) {
  let best = null
  let bestScore = -1
  for (const r of rules) {
    if (r.from !== '*' && r.from !== from) continue
    if (r.kind !== '*' && r.kind !== kind) continue
    const score = (r.from !== '*' ? 2 : 0) + (r.kind !== '*' ? 1 : 0)
    if (score >= bestScore) { best = r; bestScore = score }
  }
  return best ? best.policy : 'in'
}

/**
 * 竞争。candidates：[{ key, kind, source, text, from? }]；recent：最近几拍的 workspace key 列表（新的在后）。
 * 返回 { winners, lost: { total, bySource } }。同分按 key 排，结果可复现。这里没有时钟。
 */
export function compete(candidates, { capacity = CAPACITY, threshold = 0, recent = [], cares = [], attendTo = [], declined = new Set() } = {}) {
  const seenRecently = new Set(recent.flat())
  const streak = (key) => { let n = 0; for (let i = recent.length - 1; i >= 0 && recent[i].includes(key); i -= 1) n += 1; return n }
  const unique = new Map()
  for (const c of candidates) if (c && c.key && !unique.has(c.key)) unique.set(c.key, c)
  const scored = []
  for (const c of unique.values()) {
    const must = MUST_SEE.includes(c.kind)
    if (declined.has(c.key) && !must) continue
    const parts = {}
    if (WEIGHTS[c.kind] !== undefined && !['care', 'fresh', 'attend', 'habituation'].includes(c.kind)) parts[c.kind] = WEIGHTS[c.kind]
    const touched = touch(cares, c.text)
    if (touched.weight) parts.care = WEIGHTS.care * touched.weight
    if (!seenRecently.has(c.key) && c.kind !== 'delivered') parts.fresh = WEIGHTS.fresh
    const heldFor = streak(c.key)
    if (heldFor && !must) parts.habituation = WEIGHTS.habituation * heldFor
    if (c.waited && !must) parts.waited = -0.5 * c.waited   // 在门外每多等一拍，降一点
    if (attendTo.some((a) => (a.kinds || []).includes(c.kind) || (a.cues || []).some((w) => w && String(c.text || '').includes(w)))) parts.attend = WEIGHTS.attend
    const salience = Math.round(Object.values(parts).reduce((a, b) => a + b, 0) * 100) / 100
    const why = Object.entries(parts).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 2).map(([k]) => k)
    scored.push({ ...c, salience, why, must })
  }
  scored.sort((a, b) => Number(b.must) - Number(a.must) || b.salience - a.salience || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const musts = scored.filter((c) => c.must)
  const rest = scored.filter((c) => !c.must && c.salience > threshold).slice(0, Math.max(0, capacity - musts.length))
  const winners = [...musts, ...rest].map(({ must, ...w }) => w)
  const won = new Set(winners.map((w) => w.key))
  const bySource = {}
  for (const c of scored) if (!won.has(c.key)) bySource[c.source || 'unknown'] = (bySource[c.source || 'unknown'] || 0) + 1
  return { winners, lost: { total: scored.length - winners.length, bySource } }
}

/**
 * 注意图式：把上一拍的此刻做成一个给她看的小模型——「你刚才眼前是这几类，因为这些；有几样没挤进来」。
 * 只用此刻里的结构（类别、来源、原因），不含正文。它是个模型，可能不对；她可以 dispute。
 */
export function schema(moment) {
  if (!moment || !Array.isArray(moment.workspace)) return null
  return {
    of: moment.seq,
    held: moment.workspace.map((w) => ({ key: w.key, kind: w.kind, source: w.source, why: w.why || [] })),
    crowdedOut: moment.crowded ? moment.crowded.total : 0,
    did: (moment.acts || []).map((x) => x.type + (x.ok ? (x.ref ? '（' + x.ref + '）' : '') : '（没做成）')),
    empty: moment.workspace.length === 0
  }
}
