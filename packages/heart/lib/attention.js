// 注意：一次只装得下几样；哪几样进来要争；哪些东西有资格来争，由她自己定。
//
// 条件一（有限的眼前与竞争）：全都看得见等于什么都没看见。每一拍，候选按显著度争 CAPACITY 个位置；
//   进来的才会被她这一拍想到，没进来的只留一个数（她知道自己的视野是不全的）。
// 条件二（注意模型）：上一拍「眼前是哪几类、做了什么」被做成一个简短的模型交还给她。它可能不对——
//   她反驳（dispute）之后，接下来几拍就不再摆它；她也可以把它整个关掉（schema 开关）、自己拨方向（attend）。
// 条件三（只拉不推）：她自己的东西——留着的问题、没弄完的事、别人说过她的话、睡时的纸条——
//   **不会被摆到她面前**。它们放在架子上，她写下配方（pull）说要哪几架，之后那几架才参加竞争；
//   而且架上的东西永远不能单独引出一拍。没有人替她决定「该想想自己的事了」。
// 条件四（她自己的膜）：外面来的话进不进来，她可以立规矩（rule）：放进来 / 先搁在架上 / 不收（只记数）。
//
// 这本账里的每一行（拨向、配方、规矩、拒绝）只认她在自己的拍里写的（provenance.js）。
// 显著度的来源写死在下面这张表里，一共这些，没有藏着的：
//   没有「多久没人理她」这一项，compete() 的参数里也没有时钟。
import { append, rows, rowsFrom, iso, optional, newId, stampOf } from './log.js'
import { counted } from './provenance.js'
import { touch } from './care.js'

export const FILE = 'attention.jsonl'
export const HELD_FILE = 'held.jsonl'
export const CAPACITY = 3
export const DISPUTE_QUIET_BEATS = 3

export const WEIGHTS = Object.freeze({
  addressed: 3,     // 有人在对她说话
  surprise: 3,      // 一个预期落空了（世界判的，或记录判的）
  result: 3,        // 她在外面做的一件事带回了结果（她自己那一下换来的知觉）
  attend: 2.5,      // 她自己说过要多留意的
  due: 2,           // 一个预期到了她说该见分晓的时候
  confirmed: 2,     // 一个预期成了（世界判的，或记录判的）
  outcome: 2,       // 有件事没照她想的发生（没做成、被改了时间、说出去的话被拦了）
  unreported: 2,    // 交给宿主的话或事，过了几拍宿主还没有回报（只来一次）
  event: 1.5,       // 外面发生了一件事（不是对她说的）
  told: 1.5,        // 别人说了一句关于她的话
  unfinished: 1.5,  // 架上：她自己留着没弄完的事
  care: 1,          // × 她给的权重（1–3）
  fresh: 1,         // 最近几拍没出现过
  question: 1,      // 架上：她留给自己的问题
  claim: 1,         // 架上：她关于自己的话（没带在身上的）
  held: 1,          // 架上：被她的规矩先搁下的话
  overdue: 1,       // 架上：到期了还悬着的预期
  recalled: 0.8,    // 架上：由眼前的事想起的旧经历
  residue: 0.8,     // 架上：睡着时挨在一起的两件事
  grown: 0.5,       // 自传在两拍之间长了几行
  knocks: 0.5,      // 她关着的时候外面敲过门
  delivered: 0.3,   // 她说出去的一句话送到了
  done: 0.3,        // 她在外面做的一件事宿主照办了，没有带回别的结果
  habituation: -1.2,// 架上的同一样东西每连着出现一拍扣一次：不会永远占着位置
  waited: -0.5      // 在门外每多等一拍降一点
})
// 一定有位置、不参加竞争的类别：她必须知道的、她自己上一拍要来的，以及没照她想的发生的事
// （没做成的、没成形的、被拦下的——这些只来一次，眼前挤满的时候输掉一次就再也不会来，所以不让它们去争）
export const MUST_SEE = Object.freeze(['override', 'foreign', 'rewritten', 'chain', 'recovered', 'looked', 'outcome',
  // 关着的时候外面敲过门（第六轮复审 F4）：她要知道「有人来过」，而这件事没有别处可翻。
  // 同类低权重的回执（delivered / done / confirmed）不走这里：它们挤掉一次之后还能用 look 翻到，
  // 那几类改成「没摆出来就不记成收过」（见 beat.js heardToRecord），下一拍再争。
  'knocks'])

// 架子：她自己的东西放的地方。要哪几架进到竞争里，她说了算。
export const SHELVES = Object.freeze({
  questions: '你留给自己的问题',
  claims: '你关于自己的话（没带在身上的那些）',
  told: '别人说过你、你还没表态的话',
  held: '被你的规矩先搁下、没放进来的话',
  overdue: '到期了还悬着的预期',
  unfinished: '你在自传里留着没弄完的事',
  recalled: '由眼前的事想起的旧经历',
  residue: '睡着的时候挨在一起的两段经历'
})
export const POLICIES = Object.freeze(['in', 'hold', 'refuse'])
export const KINDS = Object.freeze(['said', 'about-her', 'event', '*'])

const words = (list, n = 8, len = 40) => (Array.isArray(list) ? [...new Set(list.map((c) => String(c).trim()).filter(Boolean))].slice(0, n).map((c) => c.slice(0, len)) : [])
const row = (t, prefix, now, body) => ({ t, id: newId(prefix), at: iso(now), ...stampOf(), ...body })

/** 她拨方向：接下来 beats 拍里，多留意带这些词 / 这些类别的东西。 */
export function attend(dir, { cues = [], kinds = [], beats = 3 } = {}, { now } = {}) {
  const cueList = words(cues)
  const kindList = words(kinds)
  if (!cueList.length && !kindList.length) throw new Error('attend needs cues or kinds（要说留意什么：给几个词，或几个类别）')
  const span = Number(beats)
  if (!Number.isInteger(span) || span < 1 || span > 50) throw new Error('beats must be an integer between 1 and 50（beats 要是 1–50 的整数）')
  return append(dir, FILE, row('attend', 'at', now, { cues: cueList, kinds: kindList, beats: span }))
}

/** 她反驳上一拍的注意模型。之后 DISPUTE_QUIET_BEATS 拍不再摆这个模型。note 是她的话，可不写。 */
export function dispute(dir, { note } = {}, { now } = {}) {
  return append(dir, FILE, row('dispute', 'ad', now, { ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) }))
}

/** 她说：这一样别再摆到我面前。之后这个 key 不再参加竞争，直到她自己 undecline。 */
export function decline(dir, { key } = {}, { now } = {}) {
  const k = typeof key === 'string' ? key.trim() : ''
  if (!k) throw new Error('decline needs a key（要说是哪一样）')
  return append(dir, FILE, row('decline', 'dc', now, { key: k.slice(0, 200) }))
}
export function undecline(dir, { key } = {}, { now } = {}) {
  const k = typeof key === 'string' ? key.trim() : ''
  if (!k) throw new Error('undo-refuse needs a key（要说是哪一样）')
  return append(dir, FILE, row('undecline', 'du', now, { key: k.slice(0, 200) }))
}

/** 她写配方：把这几架拉进来（on:true）或放回去（on:false）。 */
export function pull(dir, { shelves = [], on = true } = {}, { now } = {}) {
  const list = words(shelves)
  const unknown = list.filter((s) => !Object.prototype.hasOwnProperty.call(SHELVES, s))
  if (!list.length || unknown.length) throw new Error('Unknown shelf: ' + (unknown.join(', ') || '(none)') + '（没有这个架子；有：' + Object.keys(SHELVES).join(' / ') + '）')
  return append(dir, FILE, row(on ? 'pull' : 'drop', 'rc', now, { shelves: list }))
}

/** 她立规矩：某个人（或所有人 '*'）的某类话（said / about-her / event / '*'），放进来、先搁着、还是不收。 */
export function rule(dir, { from = '*', kind = '*', policy } = {}, { now } = {}) {
  if (!POLICIES.includes(policy)) throw new Error('policy must be in / hold / refuse（policy 只能是 in / hold / refuse）')
  if (!KINDS.includes(kind)) throw new Error('kind must be said / about-her / event / *（kind 只能是这几个）')
  return append(dir, FILE, row('rule', 'ru', now, { from: String(from || '*').trim().slice(0, 80) || '*', kind, policy }))
}

/** 这一拍（序号 seq）生效的东西：拨向、拒绝过的 key、配方上的架子、膜的规矩、注意模型要不要先不摆。 */
export function standing(dir, seq) {
  const list = counted(dir, FILE)
  const active = list.filter((r) => r.t === 'attend' && Number.isInteger(r.moment) && seq - r.moment <= r.beats)
  const declined = new Set()
  const recipe = new Set()
  const rules = []
  let lastDispute = null
  for (const r of list) {
    if (r.t === 'decline') declined.add(r.key)
    else if (r.t === 'undecline') declined.delete(r.key)
    else if (r.t === 'pull') for (const s of r.shelves) recipe.add(s)
    else if (r.t === 'drop') for (const s of r.shelves) recipe.delete(s)
    else if (r.t === 'rule') rules.push(r)
    else if (r.t === 'dispute' && Number.isInteger(r.moment)) lastDispute = r.moment
  }
  return { attend: active, declined, recipe, rules, schemaQuiet: lastDispute !== null && seq - lastDispute <= DISPUTE_QUIET_BEATS }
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
  return best ? { policy: best.policy, rule: best.id } : { policy: 'in', rule: null }
}

// ── 膜那一侧的账：搁下的话、挡掉的次数 ──
// 这两种行可能写在一个没有发生的拍里（安静），所以除了来路，还要对得上她的一条规矩才算数。
const quietStamp = () => { const s = stampOf('quiet'); return s }
/** 照她的规矩把一句话先搁下（留原话，等她拉 held 架）。 */
export function holdBack(dir, { from = '', kind = 'said', text = '', rule: ruleId, re } = {}, { now } = {}) {
  // re：宿主说这一句回的是她哪一条话。搁下的时候原样留着，她拉出来的那一拍再核对
  return append(dir, HELD_FILE, { t: 'held', id: newId('hd'), at: iso(now), ...quietStamp(), from: String(from).slice(0, 80), kind, text: String(text).slice(0, 600), rule: ruleId, ...(typeof re === 'string' && re ? { re: re.slice(0, 80) } : {}) })
}
/** 照她的规矩挡掉一句话：只记是哪条规矩挡的，不留原话，也不记是谁。 */
export function turnAway(dir, { rule: ruleId } = {}, { now } = {}) {
  return append(dir, HELD_FILE, { t: 'refused', id: newId('rf'), at: iso(now), ...quietStamp(), rule: ruleId })
}
export function heldShown(dir, { of } = {}, { now } = {}) {
  return append(dir, HELD_FILE, { t: 'shown', id: newId('hs'), at: iso(now), ...stampOf(), of })
}
const backed = (r, rules, policy) => rules.some((x) => x.id === r.rule && x.policy === policy && (r.t !== 'held' || ((x.from === '*' || x.from === r.from) && (x.kind === '*' || x.kind === r.kind))))
/** 架上还没被她看过、并且确实是照她的规矩搁下的话。 */
export function heldBack(dir, rules) {
  const list = counted(dir, HELD_FILE)
  const shown = new Set(list.filter((r) => r.t === 'shown').map((r) => r.of))
  return list.filter((r) => r.t === 'held' && !shown.has(r.id) && backed(r, rules, 'hold'))
}
/** 某个文件位置之后，照她的规矩挡掉了几句。 */
export function turnedAwaySince(dir, offset, rules) {
  const ok = new Set(counted(dir, HELD_FILE).map((r) => r.id))
  return rowsFrom(dir, HELD_FILE, offset).filter((r) => r.t === 'refused' && ok.has(r.id) && backed(r, rules, 'refuse')).length
}

/**
 * 竞争。candidates：[{ key, kind, source, text, from?, waited? }]；recent：最近几拍的 workspace key 列表（新的在后）。
 * 返回 { winners, lost: { total, bySource } }。同分按 key 排，结果可复现。这里没有时钟。
 */
export function compete(candidates, { capacity = CAPACITY, recent = [], cares = [], attendTo = [], declined = new Set() } = {}) {
  const seenRecently = new Set(recent.flat())
  const streak = (key) => { let n = 0; for (let i = recent.length - 1; i >= 0 && recent[i].includes(key); i -= 1) n += 1; return n }
  const unique = new Map()
  for (const c of candidates) if (c && c.key && !unique.has(c.key)) unique.set(c.key, c)
  const scored = []
  for (const c of unique.values()) {
    const must = MUST_SEE.includes(c.kind) || c.must === true   // 扩展可以给自己的候选标「必须看到」
    if (declined.has(c.key) && !must) continue
    const parts = {}
    if (WEIGHTS[c.kind] !== undefined && !['care', 'fresh', 'attend', 'habituation', 'waited'].includes(c.kind)) parts[c.kind] = WEIGHTS[c.kind]
    // 她在意的词、要多留意的词，对的是「进来的东西」（match）：一句话是谁说的、说了什么；一件事做的是什么、带回了什么。
    // 系统摆在旁边的字——括号里引的她自己那句原话、她自己的预想——不算：不然一张回执会因为引了她自己的话而挤掉外面的事。
    const about = typeof c.match === 'string' ? c.match : String(c.text || '')
    const touched = touch(cares, about)
    if (touched.weight) parts.care = WEIGHTS.care * touched.weight
    if (!seenRecently.has(c.key) && !['delivered', 'done', 'grown', 'knocks'].includes(c.kind)) parts.fresh = WEIGHTS.fresh
    const heldFor = streak(c.key)
    if (heldFor && !must) parts.habituation = WEIGHTS.habituation * heldFor
    if (c.waited && !must) parts.waited = WEIGHTS.waited * c.waited
    if (attendTo.some((a) => (a.kinds || []).includes(c.kind) || (a.cues || []).some((w) => w && about.includes(w)))) parts.attend = WEIGHTS.attend
    const salience = Math.round(Object.values(parts).reduce((a, b) => a + b, 0) * 100) / 100
    const why = Object.entries(parts).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1)).slice(0, 2).map(([k]) => k)
    scored.push({ ...c, salience, why, must })
  }
  scored.sort((a, b) => Number(b.must) - Number(a.must) || b.salience - a.salience || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0))
  const musts = scored.filter((c) => c.must)
  const rest = scored.filter((c) => !c.must && c.salience > 0).slice(0, Math.max(0, capacity - musts.length))
  const winners = [...musts, ...rest].map(({ must, ...w }) => w)
  const won = new Set(winners.map((w) => w.key))
  // 两种没进来的别混成一个数（第六轮 life6b 第 9 拍）：真的因为位置不够落选的，和显著度本来就不大于 0 的
  // （连着出现被扣了分、没有「必须看到」那一档）。前者才是「挤」，提示里才该说「没挤进来」。
  const squeezed = scored.filter((c) => !won.has(c.key) && (c.must || c.salience > 0))
  const resting = scored.filter((c) => !won.has(c.key) && !c.must && !(c.salience > 0))
  const bySource = {}
  for (const c of squeezed) bySource[c.source || 'unknown'] = (bySource[c.source || 'unknown'] || 0) + 1
  // squeezed：真被挤掉的那几样的 key（不进 lost，lost 会被记进拍里）；beat() 拿它把「被回话盖住的回执」从「没挤进来」里扣掉
  return { winners, lost: { total: squeezed.length, bySource }, resting: resting.length, squeezed: squeezed.map((c) => c.key) }
}

/**
 * 注意模型：把上一拍的此刻做成一个给她看的小模型——「眼前是这几类；做了这些；有几样没挤进来」。
 * 只用此刻里的结构，不含正文。它是个模型，可能不对。
 */
export function schema(moment) {
  if (!moment || !Array.isArray(moment.workspace)) return null
  return {
    of: moment.seq,
    held: moment.workspace.map((w) => ({ kind: w.kind, source: w.source })),
    crowdedOut: moment.crowded ? moment.crowded.total : 0,
    did: (moment.acts || []).map((x) => x.type + (x.ok ? (x.ref ? '（' + x.ref + '）' : '') : '（没做成）')),
    empty: moment.workspace.length === 0
  }
}

export function raw(dir) { return rows(dir, FILE) }
