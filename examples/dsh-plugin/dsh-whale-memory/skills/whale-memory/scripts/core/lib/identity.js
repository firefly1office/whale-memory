// 统一身份与封存判定。本文件只做纯计算，不读写文件，也不进入 package exports。
import crypto from 'node:crypto'
import { isImaginedRow } from './imagined-mark.js'

const KEY = /^[^\s,，|]+$/u
const HASH = /^[0-9a-f]{64}$/
const plain = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value)
const keysArray = (value) => Array.isArray(value) && value.every(isExperienceKey)
const sorted = (set) => [...set].sort()
// 原始 JSON 可以任意带 ok/cur/row 字段，内部分类结果只能靠不可落盘的 Symbol 辨认。
const CLASSIFIED = Symbol('then-later.identity.classified')

export function isExperienceKey(value) {
  return typeof value === 'string' && value.length > 0 && KEY.test(value)
}

export function legacyId(row) {
  const at = row && row.at
  const stamp = at ? String(at).replace(/\D/g, '').slice(0, 14) : 'noat'
  const body = String(row?.text || '') + '\u0000' + String(row?.thought || '') + '\u0000' + String(at || '')
  const fingerprint = crypto.createHash('sha1').update(body, 'utf8').digest('hex').slice(0, 8)
  return 'exp_legacy_' + stamp + '_' + fingerprint
}

export function preV010Id(row) {
  return row?.at ? 'exp_legacy_' + String(row.at).replace(/\D/g, '').slice(0, 12) : ''
}

// 成功结果保留原行，cur/raw/inline 是身份计算需要的轻量字段。
export function classifyRow(row) {
  if (!plain(row) || isImaginedRow(row)) return { ok: false, code: 'EXPERIENCE_CORRUPT' }
  if (Array.isArray(row.then)) return { ok: false, code: 'EXPERIENCE_CORRUPT' }
  if (plain(row.then)) {
    if (typeof row.then.text !== 'string' || row.then.text.length === 0 || !isExperienceKey(row.id)) {
      return { ok: false, code: 'EXPERIENCE_CORRUPT' }
    }
    const absent = row.formerId === undefined || row.formerId === null || row.formerId === ''
    if (!absent && !isExperienceKey(row.formerId)) return { ok: false, code: 'EXPERIENCE_CORRUPT' }
    if (row.then.refs !== undefined && !keysArray(row.then.refs)) return { ok: false, code: 'EXPERIENCE_CORRUPT' }
    const raw = absent ? '' : row.formerId
    return { [CLASSIFIED]: true, ok: true, row, cur: row.id, raw: raw === row.id ? '' : raw, inline: Boolean(row.sealed), v1: true, legacy: false }
  }
  if (typeof row.text !== 'string' || row.text.length === 0) return { ok: false, code: 'EXPERIENCE_CORRUPT' }
  if (row.id && !isExperienceKey(row.id)) return { ok: false, code: 'EXPERIENCE_CORRUPT' }
  const cur = row.id || legacyId(row)
  const original = row.id ? '' : preV010Id(row)
  return { [CLASSIFIED]: true, ok: true, row, cur, raw: original === cur ? '' : original, inline: Boolean(row.sealed), v1: false, legacy: true }
}

export function classifyTombstone(row) {
  const base = plain(row) && row.v === 1 && isExperienceKey(row.id)
    && typeof row.at === 'string' && Number.isFinite(Date.parse(row.at))
    && typeof row.reason === 'string' && typeof row.actor === 'string' && Boolean(row.actor.trim())
    && typeof row.hash === 'string' && HASH.test(row.hash)
    && (row.ids === undefined || keysArray(row.ids))
    && (row.ambiguousIds === undefined || keysArray(row.ambiguousIds))
  if (!base) return { ok: false, code: 'TOMBSTONES_CORRUPT' }
  if (row.basis !== undefined) {
    const b = row.basis
    if (!plain(b) || !isExperienceKey(b.cur) || !keysArray(b.curHeldBy) || !keysArray(b.own) || !keysArray(b.shared)) {
      return { ok: false, code: 'TOMBSTONES_CORRUPT' }
    }
  }
  return { [CLASSIFIED]: true, ok: true, row }
}

function classifiedRows(records) {
  const rows = []
  let bad = 0
  for (const [index, value] of (records || []).entries()) {
    const one = value && value[CLASSIFIED] === true ? value : classifyRow(value)
    if (!one.ok) { bad += 1; continue }
    rows.push({ ...one, line: one.line ?? index })
  }
  return { rows, bad }
}

function classifiedTombs(tombstones) {
  const rows = []
  let bad = 0
  for (const value of tombstones || []) {
    const one = value && value[CLASSIFIED] === true ? value : classifyTombstone(value)
    if (!one.ok) bad += 1
    else rows.push(one.row)
  }
  return { rows, bad }
}

export function buildIdentityTable(records = [], tombstones = []) {
  const parsed = classifiedRows(records)
  const marks = classifiedTombs(tombstones)
  const byCur = new Map()
  for (const row of parsed.rows) {
    let identity = byCur.get(row.cur)
    if (!identity) {
      identity = { cur: row.cur, rows: [], raws: new Set(), inline: false, S: new Set(), W: new Set(), dead: new Set(), retired: false }
      byCur.set(row.cur, identity)
    }
    identity.rows.push(row)
    if (row.raw) identity.raws.add(row.raw)
    identity.inline ||= row.inline
  }
  const CUR = new Set(byCur.keys())
  const TK = new Set()
  const HELD = new Set()
  const RET = new Set()
  for (const mark of marks.rows) {
    const b = mark.basis
    for (const key of [mark.id, ...(mark.ids || []), ...(mark.ambiguousIds || [])]) if (isExperienceKey(key)) TK.add(key)
    if (b) {
      TK.add(b.cur)
      for (const key of [...b.own, ...b.shared]) TK.add(key)
      for (const held of b.curHeldBy) HELD.add(JSON.stringify([b.cur, held]))
      RET.add(b.cur)
      for (const key of b.own) RET.add(key)
    } else {
      RET.add(mark.id)
      for (const key of mark.ids || []) RET.add(key)
    }
  }
  const rowCount = new Map()
  for (const row of parsed.rows) if (row.raw) rowCount.set(row.raw, (rowCount.get(row.raw) || 0) + 1)
  const W_all = new Set()
  const strongOwners = new Map()
  for (const identity of byCur.values()) {
    identity.S.add(identity.cur)
    for (const key of identity.raws) {
      if (CUR.has(key) || HELD.has(JSON.stringify([key, identity.cur]))) identity.dead.add(key)
      else if (TK.has(key) || rowCount.get(key) !== 1) {
        identity.W.add(key)
        W_all.add(key)
      } else {
        identity.S.add(key)
        const owners = strongOwners.get(key) || []
        owners.push(identity.cur)
        strongOwners.set(key, owners)
      }
    }
    identity.retired = RET.has(identity.cur)
  }
  const resolve = (token) => {
    if (!isExperienceKey(token)) return { kind: 'notfound', cur: '', code: 'EXPERIENCE_NOT_FOUND' }
    const current = byCur.get(token)
    if (current) return { kind: 'found', cur: current.cur, identity: current, retired: current.retired }
    const strong = strongOwners.get(token) || []
    if (strong.length) {
      const identity = byCur.get(strong[0])
      return { kind: 'found', cur: identity.cur, identity, retired: identity.retired }
    }
    if (W_all.has(token)) {
      const candidates = [...byCur.values()].filter((identity) => identity.W.has(token)).map((identity) => identity.cur).sort()
      return { kind: 'ambiguous', cur: '', candidates, code: 'EXPERIENCE_AMBIGUOUS' }
    }
    return { kind: 'notfound', cur: '', code: 'EXPERIENCE_NOT_FOUND' }
  }
  return {
    rows: parsed.rows, tombstones: marks.rows, byCur, CUR, TK, HELD, RET, rowCount, W_all,
    badRows: parsed.bad, badTombstones: marks.bad, resolve,
    identities: [...byCur.values()],
    get(cur) { return byCur.get(cur) || null }
  }
}

function actionMap(actions) {
  if (actions instanceof Map) return actions
  const map = new Map()
  for (const [seq, row] of (actions || []).entries()) {
    if (!row || !isExperienceKey(row.id) || !['seal', 'unseal'].includes(row.action)) continue
    map.set(row.id, { ...row, seq: row.seq ?? seq })
  }
  return map
}

export function sealState(table, actions = new Map()) {
  const last = actionMap(actions)
  const byCur = new Map()
  const hidden = new Set()
  const H_exist = new Set()
  const V_own = new Set()
  for (const identity of table.identities || []) {
    const c = last.get(identity.cur) || null
    let a = null
    for (const key of [...identity.S, ...identity.W]) {
      if (key === identity.cur) continue
      const action = last.get(key)
      if (action?.action === 'seal' && (!a || Number(action.seq) > Number(a.seq))) a = action
    }
    const byAlias = Boolean(a && (!c || Number(a.seq) > Number(c.seq)))
    const byCurrent = Boolean(c && c.action === 'seal')
    const byInline = Boolean(!a && !c && identity.inline)
    const isHidden = identity.retired || byAlias || byCurrent || byInline
    let sealed
    if (byCurrent && (!a || Number(c.seq) >= Number(a.seq))) sealed = { at: c.at, day: c.day, note: c.note || '' }
    else if (byAlias) sealed = { at: a.at, day: a.day, note: a.note || '' }
    else if (byInline) {
      const first = identity.rows.find((row) => row.inline)
      sealed = first?.row?.sealed
    }
    const one = { identity, cur: identity.cur, isHidden, hidden: isHidden, retired: identity.retired, c, a, sealed, S: identity.S, W: identity.W }
    byCur.set(identity.cur, one)
    if (isHidden) {
      hidden.add(identity.cur)
      for (const key of [...identity.S, ...identity.W]) H_exist.add(key)
    } else for (const key of identity.S) V_own.add(key)
  }
  const H_all = new Set([...H_exist, ...table.W_all])
  for (const key of table.TK) if (!V_own.has(key)) H_all.add(key)
  for (const [key, action] of last) if (action.action === 'seal' && !V_own.has(key)) H_all.add(key)
  const E = new Set([...table.TK].filter((key) => !table.CUR.has(key) && !H_exist.has(key) && !table.W_all.has(key)))
  const resolve = (token) => table.resolve(token)
  const resolveForWrite = (token, operation = 'write', { corrupt = false, sealCorrupt = false } = {}) => {
    const hit = resolve(token)
    if (hit.kind === 'notfound') return hit
    // 数据坏了（经历坏行、坏墓碑、封存日志坏行）：只认合法行的当前 id，旧 id 一律找不到（① 1.9 与冻结后澄清）
    if (corrupt && token !== hit.cur) return { kind: 'notfound', cur: '', code: 'EXPERIENCE_NOT_FOUND' }
    // 只是封存日志坏了：身份认得准，封没封不知道。业务写用旧 id 拒绝（免得回执交出隐藏经历的当前 id）；
    // 封存 / 解封 / 撤回是她的管理操作，照常解析旧 id
    if (sealCorrupt && token !== hit.cur && !['seal', 'erase'].includes(operation)) return { kind: 'notfound', cur: '', code: 'EXPERIENCE_NOT_FOUND' }
    if (hit.kind === 'ambiguous') {
      if (hit.candidates.some((cur) => byCur.get(cur)?.isHidden)) return { kind: 'notfound', cur: '', code: 'EXPERIENCE_NOT_FOUND' }
      return { ...hit, code: operation === 'erase' ? 'ERASE_AMBIGUOUS_ID' : 'EXPERIENCE_AMBIGUOUS' }
    }
    if (hit.retired && operation !== 'erase') return { kind: 'notfound', cur: '', code: 'EXPERIENCE_NOT_FOUND' }
    // ② 2.1：业务写连当前 id 也不能绕过隐藏门禁。否则 noop、未完状态等回执会泄露封存状态。
    if (hit.identity && byCur.get(hit.cur)?.isHidden && !['seal', 'erase'].includes(operation)) {
      return { kind: 'notfound', cur: '', code: 'EXPERIENCE_NOT_FOUND' }
    }
    return hit
  }
  const sealDecision = (identityOrCur) => {
    const cur = typeof identityOrCur === 'string' ? identityOrCur : identityOrCur?.cur
    const one = byCur.get(cur)
    if (!one) return { noop: false, append: true, action: 'seal', cur }
    const noop = Boolean(one.c && one.c.action === 'seal')
    return { noop, append: !noop, action: 'seal', cur, row: noop ? one.c : null }
  }
  const unsealDecision = (identityOrCur) => {
    const cur = typeof identityOrCur === 'string' ? identityOrCur : identityOrCur?.cur
    const one = byCur.get(cur)
    if (!one) return { noop: false, append: true, action: 'unseal', cur }
    return { noop: !one.isHidden, append: one.isHidden, action: 'unseal', cur, row: !one.isHidden ? one.c : null }
  }
  const representative = (identityOrCur, rows = null) => {
    const identity = typeof identityOrCur === 'string' ? table.byCur.get(identityOrCur) : identityOrCur
    if (!identity) return null
    if (!rows) return identity.rows[0] || null
    const allowed = new Set(rows)
    return identity.rows.find((row) => allowed.has(row) || allowed.has(row.row)) || null
  }
  return {
    table, byCur, hidden, H_exist, H_all, E, V_own,
    S: (cur) => table.byCur.get(cur)?.S || new Set(), W: (cur) => table.byCur.get(cur)?.W || new Set(),
    W_all: table.W_all, resolve, resolveForWrite, sealDecision, unsealDecision, representative,
    isHidden: (cur) => Boolean(byCur.get(typeof cur === 'string' ? cur : cur?.cur)?.isHidden),
    retired: (cur) => Boolean(byCur.get(typeof cur === 'string' ? cur : cur?.cur)?.retired),
    hidesId: (key) => H_all.has(key), hidesRef: (key) => H_all.has(key) && !E.has(key)
  }
}

export function tombstoneBasis(table, identityOrCur) {
  const identity = typeof identityOrCur === 'string' ? table.byCur.get(identityOrCur) : identityOrCur
  if (!identity) return null
  const curHeldBy = table.identities
    .filter((other) => other.cur !== identity.cur && other.raws.has(identity.cur))
    .map((other) => other.cur)
    .sort()
  return {
    cur: identity.cur,
    curHeldBy,
    own: sorted(new Set([...identity.S].filter((key) => key !== identity.cur))),
    shared: sorted(identity.W)
  }
}

export function idIsOccupied(table, id, sealKeys = []) {
  if (table.CUR.has(id) || table.TK.has(id) || table.rowCount.has(id)) return true
  return sealKeys instanceof Map ? sealKeys.has(id) : new Set(sealKeys).has(id)
}
