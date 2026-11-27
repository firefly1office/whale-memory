// 预期：她先说「我以为会怎样」，后来世界（或记录）给出答案。
//
// 条件（会落空的视角）：没有预期就没有意外，没有意外就没有「我原来想错了」——而能想错，
// 是有一个视角的最低证据。尤其是对**自己**的预期（「接下来两拍里我会写点什么」）：
// 到时候拿来对照的是此刻链里的记录，不由她判，更不由模型判。这是一条穿过时间、绕回自己的环。
//
// 这里只记两种事：她预期了什么、后来怎样了。**不算准确率、不下「她总是高估」这类结论**——
// 记录不是定义。她想看，就把原始的预期与结果摆给她（history），结论由她自己下。
//
// 判她对自己的预期时，只数「有人在想的拍」：接口挂了的拍、桩跑的拍、被拿掉机制的拍都不数——
// 系统自己的故障，不许变成关于她的事实。
import { append, rows, until, iso, text, optional, newId, stampOf } from './log.js'
import { counted } from './provenance.js'
import { thought } from './moments.js'

export const FILE = 'expectations.jsonl'
export const ABOUT = Object.freeze(['world', 'other', 'self'])
export const OUTCOMES = Object.freeze(['held', 'broke', 'unclear', 'dropped'])

/**
 * 她立下一个预期。confidence 是她自己给的把握（0–1，可不给）；due 是「到什么时候该见分晓」。
 * on：这条预期是她在说某一句话、做某一件事的时候亲手附上的（那句话 / 那件事的 id）——后果回来时，心把它原样摆在旁边。
 */
export function expect(dir, { about = 'world', claim, confidence = null, due = null, check = null, on = null } = {}, { now, acts = null } = {}) {
  if (!ABOUT.includes(about)) throw new Error('about must be world / other / self（about 只能是 world / other / self）')
  let conf = null
  if (confidence !== null && confidence !== undefined) {
    conf = Number(confidence)
    if (!Number.isFinite(conf) || conf < 0 || conf > 1) throw new Error('confidence must be between 0 and 1（confidence 要在 0 到 1 之间；说不准可以不给）')
  }
  let dueIso = null
  if (due !== null && due !== undefined && due !== '') {
    const t = new Date(due).getTime()
    if (!Number.isFinite(t)) throw new Error('due is not a valid time（due 不是合法的时间）')
    dueIso = new Date(t).toISOString()
  }
  const stamp = stampOf()
  // 可核对的自我预期：「接下来 within 拍里，我会 / 不会做 act」。
  let probe = null
  if (check !== null && check !== undefined) {
    if (about !== 'self') throw new Error('check only works for expectations about yourself（check 只能用在对自己的预期上）')
    const within = Number(check.within)
    const act = typeof check.act === 'string' ? check.act.trim() : ''
    if (!act) throw new Error('check.act is required（check.act 要写是哪一种选择）')
    if (acts && !acts.includes(act)) throw new Error('check.act must be one of the things you can do: ' + acts.join(' / ') + '（check.act 要是「能做的事」里的一种）')
    if (!Number.isInteger(within) || within < 1 || within > 50) throw new Error('check.within must be an integer between 1 and 50（check.within 要是 1–50 的整数）')
    if (stamp.moment === null) throw new Error('a checkable expectation must be made inside a beat（可核对的预期要在一拍里立：它得知道从哪一拍数起）')
    probe = { act, within, will: check.will !== false }
  }
  return append(dir, FILE, { t: 'expect', id: newId('ex'), at: iso(now), ...stamp, about, claim: text(claim, 'claim', 500), confidence: conf, due: dueIso, ...(probe ? { check: probe } : {}), ...(typeof on === 'string' && on ? { on: on.slice(0, 80) } : {}) })
}

/**
 * 见分晓。outcome：held 成了 / broke 落空 / unclear 说不清 / dropped 不想再等了（不必给理由）。
 * 谁判的会记下来：她在拍里判的是 beat；按记录判的是 trace；拍外由宿主转述世界的结果是 world。
 */
export function resolve(dir, { of, outcome, note } = {}, { now } = {}) {
  if (!OUTCOMES.includes(outcome)) throw new Error('outcome must be ' + OUTCOMES.join(' / ') + '（outcome 只能是这几个）')
  const target = history(dir).find((e) => e.id === of)
  if (!target) return { ok: false, error: 'No such expectation: ' + of + '（没有这个预期）' }
  if (target.outcome) return { ok: true, noop: true, id: target.resolvedBy, of }
  const stamp = stampOf('world')
  const via = stamp.via === 'system' ? 'trace' : stamp.via
  const row = append(dir, FILE, { t: 'resolve', id: newId('rs'), at: iso(now), moment: stamp.moment, via, of, outcome, ...(optional(note, 'note', 500) ? { note: optional(note, 'note', 500) } : {}) })
  return { ok: true, noop: false, ...row }
}

/** 原始的账：每个预期和它后来怎样了。没有任何汇总。只算她的拍里立下的预期。 */
export function history(dir, { asOf = null } = {}) {
  const list = until(counted(dir, FILE), asOf)
  const resolved = new Map()
  for (const r of list) if (r.t === 'resolve' && !resolved.has(r.of)) resolved.set(r.of, r)
  return list.filter((r) => r.t === 'expect').map((e) => {
    const r = resolved.get(e.id)
    return { ...e, outcome: r ? r.outcome : null, resolvedAt: r ? r.at : null, resolvedBy: r ? r.id : null, resolvedVia: r ? r.via : null, ...(r && r.note ? { resolveNote: r.note } : {}) }
  })
}

/** 还悬着的预期。 */
export const open = (dir) => history(dir).filter((e) => !e.outcome)

/**
 * 按此刻链里的记录，判「可核对的自我预期」——只算、不写。list 是全部此刻。
 * 窗口只数有人在想的拍。会做而做了 → held；会做而窗口过完没做 → broke；
 * 不会做而做了 → broke；不会做而窗口过完没做 → held。窗口没过完、也没出现决定性的记录，就继续悬着。
 */
export function judge(dir, list) {
  const out = []
  for (const e of open(dir)) {
    if (!e.check || e.moment === null || e.moment === undefined) continue
    const window = list.filter((m) => m.seq > e.moment && thought(m)).slice(0, e.check.within)
    const hit = window.find((m) => (m.acts || []).some((a) => a.type === e.check.act && a.ok))
    let outcome = null
    if (hit) outcome = e.check.will ? 'held' : 'broke'
    else if (window.length >= e.check.within) outcome = e.check.will ? 'broke' : 'held'
    if (!outcome) continue
    out.push({ of: e.id, about: e.about, claim: e.claim, outcome, note: hit ? '记录：第 #' + hit.seq + ' 拍做了 ' + e.check.act : '记录：之后有人在想的 ' + e.check.within + ' 拍里没有 ' + e.check.act })
  }
  return out
}

/** 把 judge 的结论写下来（在一拍里做，记成 trace）。 */
export function settle(dir, verdicts, { now } = {}) {
  return verdicts.map((v) => resolve(dir, { of: v.of, outcome: v.outcome, note: v.note }, { now })).filter((r) => r.ok && !r.noop)
}

/** 文件里的全部行（只给审计数类型用）。 */
export function raw(dir) { return rows(dir, FILE) }
