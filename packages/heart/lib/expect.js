// 预期：她先说「我以为会怎样」，后来世界（或后来的她自己）给出答案。
//
// 条件（会落空的视角）：没有预期就没有意外，没有意外就没有「我原来想错了」——而能想错，
// 是有一个视角的最低证据。尤其是对**自己**的预期（「下周的我还会这么想吗」）：
// 到期时拿来对照的是后来的她，这是一条穿过时间、绕回自己的环。
//
// 这里只记两种事：她预期了什么、后来怎样了。**不算准确率、不下「她总是高估」这类结论**——
// 记录不是定义。她想看，就把原始的预期与结果摆给她（history），结论由她自己下。
import { append, rows, until, iso, text, optional, newId } from './log.js'

export const FILE = 'expectations.jsonl'
export const ABOUT = Object.freeze(['world', 'other', 'self'])
export const OUTCOMES = Object.freeze(['held', 'broke', 'unclear', 'dropped'])

/** 她立下一个预期。confidence 是她自己的话（0–1 的数，或不给）；due 是「到什么时候该见分晓」。 */
export function expect(dir, { about = 'world', claim, confidence = null, due = null, basis = [], check = null, moment = null, via = 'direct' } = {}, { now } = {}) {
  if (!ABOUT.includes(about)) throw new Error('about must be world / other / self（about 只能是 world / other / self）')
  // 可核对的自我预期：「接下来 within 拍里，我会 / 不会做 act」。到时候由此刻链里的记录来判，不由她、也不由模型来判。
  let probe = null
  if (check !== null && check !== undefined) {
    if (about !== 'self') throw new Error('check only works for expectations about yourself（check 只能用在对自己的预期上）')
    const within = Number(check.within)
    if (typeof check.act !== 'string' || !check.act.trim()) throw new Error('check.act is required（check.act 要写是哪一种选择）')
    if (!Number.isInteger(within) || within < 1 || within > 50) throw new Error('check.within must be an integer between 1 and 50（check.within 要是 1–50 的整数）')
    if (moment === null || moment === undefined) throw new Error('a checkable expectation must be made inside a beat（可核对的预期要在一拍里立：它得知道从哪一拍数起）')
    probe = { act: check.act.trim().slice(0, 40), within, will: check.will !== false }
  }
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
  const refs = Array.isArray(basis) ? basis.map(String).filter(Boolean).slice(0, 8) : []
  return append(dir, FILE, { t: 'expect', id: newId('ex'), at: iso(now), about, claim: text(claim, 'claim', 500), confidence: conf, due: dueIso, ...(refs.length ? { basis: refs } : {}), ...(probe ? { check: probe } : {}), moment, via })
}

/** 见分晓。outcome：held 成了 / broke 落空 / unclear 说不清 / dropped 不想再等了（不必给理由）。 */
export function resolve(dir, { of, outcome, note, moment = null, via = 'direct' } = {}, { now } = {}) {
  if (!OUTCOMES.includes(outcome)) throw new Error('outcome must be ' + OUTCOMES.join(' / ') + '（outcome 只能是这几个）')
  const target = history(dir).find((e) => e.id === of)
  if (!target) return { ok: false, error: 'No such expectation: ' + of + '（没有这个预期）' }
  if (target.outcome) return { ok: true, noop: true, id: target.resolvedBy, of }
  const row = append(dir, FILE, { t: 'resolve', id: newId('rs'), at: iso(now), of, outcome, ...(optional(note, 'note', 500) ? { note: optional(note, 'note', 500) } : {}), moment, via })
  return { ok: true, noop: false, ...row }
}

/** 原始的账：每个预期和它后来怎样了。没有任何汇总。 */
export function history(dir, { asOf = null } = {}) {
  const list = until(rows(dir, FILE), asOf)
  const resolved = new Map()
  for (const r of list) if (r.t === 'resolve' && !resolved.has(r.of)) resolved.set(r.of, r)
  return list.filter((r) => r.t === 'expect').map((e) => {
    const r = resolved.get(e.id)
    return { ...e, outcome: r ? r.outcome : null, resolvedAt: r ? r.at : null, resolvedBy: r ? r.id : null, resolvedVia: r ? r.via : null, ...(r && r.note ? { resolveNote: r.note } : {}) }
  })
}

/** 还悬着的预期；到期了的标 due:true（到期只是「该看看了」，不替她判）。 */
export function open(dir, { now } = {}) {
  const t = new Date(iso(now)).getTime()
  return history(dir).filter((e) => !e.outcome).map((e) => ({ ...e, isDue: Boolean(e.due) && new Date(e.due).getTime() <= t }))
}

/** 某个时刻之后刚落空的预期（意外：下一拍会很显眼）。 */
export function brokenSince(dir, sinceIso) {
  const t = sinceIso ? new Date(sinceIso).getTime() : -Infinity
  return history(dir).filter((e) => e.outcome === 'broke' && new Date(e.resolvedAt).getTime() > t)
}

/**
 * 用此刻链里的记录结算「可核对的自我预期」。list 是全部此刻（moments.all）。
 * 判据只有记录：窗口内有没有一个做成了的那种选择。会做而做了 → held；会做而窗口过完没做 → broke；
 * 不会做而做了 → broke；不会做而窗口过完没做 → held。窗口没过完、也没出现决定性的记录，就继续悬着。
 * 返回这次新结算的行。
 */
export function settle(dir, list, { now } = {}) {
  const made = []
  for (const e of history(dir)) {
    if (e.outcome || !e.check || e.moment === null || e.moment === undefined) continue
    const window = list.filter((m) => m.seq > e.moment).slice(0, e.check.within)
    const hit = window.find((m) => (m.acts || []).some((a) => a.type === e.check.act && a.ok))
    let outcome = null
    if (hit) outcome = e.check.will ? 'held' : 'broke'
    else if (window.length >= e.check.within) outcome = e.check.will ? 'broke' : 'held'
    if (!outcome) continue
    const note = hit ? '记录：第 #' + hit.seq + ' 拍做了 ' + e.check.act : '记录：之后的 ' + e.check.within + ' 拍里没有 ' + e.check.act
    const r = resolve(dir, { of: e.id, outcome, note, via: 'trace' }, { now })
    if (r.ok && !r.noop) made.push({ ...r, claim: e.claim, check: e.check })
  }
  return made
}

/** 某个时刻之后见了分晓的预期（不管成了还是落空）。 */
export function settledSince(dir, sinceIso) {
  const t = sinceIso ? new Date(sinceIso).getTime() : -Infinity
  return history(dir).filter((e) => e.outcome && new Date(e.resolvedAt).getTime() > t)
}
