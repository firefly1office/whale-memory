// 留白书桌 · 前端正式接线隔离候选：受信适配层。
// 浏览器只提交白名单方法和用户意图；真实编号、版本、授权引用、进入凭据、
// 回合号、操作号、写者跟踪与执行守卫都在这里或私有子进程中持有或核定。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID, createHmac } from 'node:crypto'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { DatabaseSync } from 'node:sqlite'
import { createHostEnvironment } from './backend/host-environment.mjs'
import { acquire } from './backend/lease.mjs'
import { vault } from './backend/core/vault.mjs'
import { readClosedVault } from './backend/read-only.mjs'
import {
  issueProof, verify, snapshotValue,
} from './backend/harness.mjs'
import { digestJSON } from './backend/contracts.mjs'

const CHILD = fileURLToPath(new URL('./interactive-child.mjs', import.meta.url))
const WORKSPACE = new Set(['workspace_list', 'workspace_create', 'workspace_read', 'workspace_save', 'workspace_set_status'])
const WRITE = new Set(['workspace_create', 'workspace_save', 'workspace_set_status'])
const TIME = new Set(['time_read', 'time_set', 'time_cancel'])
const PAGE_METHODS = new Set([...WORKSPACE, ...TIME])
const ITEM_RE = /^it_[a-f0-9]{16}$/
const TOKEN_RE = /^[A-Za-z0-9_.:-]{8,128}$/
const MAX_TITLE = 200
const MAX_TEXT_BYTES = 16 * 1024
const MAX_PAGES = 64
const TERMINAL = new Set(['closed', 'cancelled', 'expired', 'declined', 'not_entered', 'blocked'])
const schedulerFile = (env) => path.join(env.base, 'sched', 'slots.sqlite')

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))
const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v) &&
  (Object.getPrototypeOf(v) === Object.prototype || Object.getPrototypeOf(v) === null)
const isInt = (v) => Number.isSafeInteger(v)
const has = (o, k) => Object.hasOwn(o, k)
const tokenOk = (v) => typeof v === 'string' && v !== '__proto__' && TOKEN_RE.test(v)

function invalid(error) {
  return error ? { ok: false, code: 'invalid', error } : { ok: false, code: 'invalid' }
}

const fields = {
  workspace_list: [], time_read: [],
  workspace_read: ['itemId', 'revision'],
  workspace_create: ['title', 'text', 'operationId'],
  workspace_save: ['itemId', 'baseRevision', 'baseVersion', 'text', 'operationId'],
  workspace_set_status: ['itemId', 'baseVersion', 'status', 'operationId'],
  time_set: ['baseVersion', 'startMs', 'endMs', 'operationId'],
  time_cancel: ['baseVersion', 'operationId'],
}

// 白名单和字段校验只留在受信侧。页面传来的路径、作用域、授权引用、证明、回合号、
// 钥匙或写者选项都没有入口。
function validatePageArgs(name, args) {
  if (!isPlain(args) || !has(fields, name)) return invalid()
  const allowed = fields[name]
  if (Object.keys(args).some((key) => !allowed.includes(key)))
    return invalid('含多余参数。 / Unexpected argument.')
  const checked = {}
  for (const key of allowed) {
    if (!has(args, key)) {
      if (key === 'revision') continue
      return invalid(`缺少参数 ${key}。 / Missing argument ${key}.`)
    }
    const value = args[key]
    if (key === 'itemId' && (typeof value !== 'string' || !ITEM_RE.test(value)))
      return invalid('itemId 请用目录或新建返回的编号。 / Use the itemId from list or create.')
    if (key === 'title' && (typeof value !== 'string' || value.length > MAX_TITLE))
      return invalid('title 须为字符串，最多 200 个 UTF-16 码元。 / Use at most 200 UTF-16 code units for title.')
    if (key === 'text' && (typeof value !== 'string' || Buffer.byteLength(value, 'utf8') > MAX_TEXT_BYTES))
      return invalid('text 须为字符串，按 UTF-8 最多 16 KiB。 / Use a string up to 16 KiB in UTF-8 for text.')
    if (key === 'operationId' && !tokenOk(value))
      return invalid('operationId 限 8–128 位英文字母、数字或 _.:-，禁用 __proto__。 / Use 8–128 ASCII letters, digits or _.:- except __proto__.')
    if (key === 'status' && !['active', 'paused', 'done'].includes(value))
      return invalid('status 只能是 active、paused 或 done。 / Use active, paused or done for status.')
    if (key === 'baseVersion' || key === 'baseRevision' || key === 'revision') {
      const min = TIME.has(name) ? 0 : 1
      if (!isInt(value) || value < min)
        return invalid(`${key} 须为不小于 ${min} 的安全整数。 / Use a safe integer of at least ${min} for ${key}.`)
    }
    if ((key === 'startMs' || key === 'endMs') && !isInt(value))
      return invalid(`${key} 须为整数毫秒。 / Use integer milliseconds for ${key}.`)
    checked[key] = value
  }
  if (name === 'time_set' && checked.endMs <= checked.startMs)
    return invalid('endMs 须晚于 startMs。 / endMs must be after startMs.')
  return { ok: true, args: checked }
}

function payloadOf(args) {
  const { operationId: _omit, ...rest } = args
  return rest
}

function mapTimeError(code) {
  switch (code) {
    case 'scope_unresolved': return 'unresolved'
    case 'grant': case 'grant_revoked': case 'route_not_supported':
    case 'environment_mismatch': case 'tools_mismatch': case 'entry_mismatch':
      return 'forbidden'
    case 'outside_grant': return 'outside_window'
    case 'request_conflict': return 'operation_conflict'
    case 'stale': return 'conflict'
    case 'too_late': return 'too_late'
    case 'quota': return 'quota'
    case 'overlap': return 'overlap'
    case 'not_found': return 'not_found'
    case 'closed': case 'clock': return 'storage_error'
    default: return 'invalid'
  }
}

function openAdapterDb(file) {
  const db = new DatabaseSync(file)
  db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL')
  db.exec(`
    CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY, value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS plan(
      id INTEGER PRIMARY KEY CHECK(id=1), version INTEGER NOT NULL,
      slot_ref TEXT, grant_ref TEXT NOT NULL, updated_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS tokens(
      token TEXT PRIMARY KEY, page_id TEXT NOT NULL, kind TEXT NOT NULL,
      payload_hash TEXT NOT NULL, slot_ref TEXT, state TEXT NOT NULL,
      result TEXT, intent TEXT, plan_version INTEGER, at INTEGER NOT NULL)`)
  return db
}

export function createInteractiveFixture({ env, options = {} }) {
  if (!env || !env.base) throw TypeError('host environment required')
  const dir = path.join(env.base, 'front-desk')
  fs.mkdirSync(dir, { recursive: true })
  const db = openAdapterDb(path.join(dir, 'adapter.sqlite'))

  const metaGet = (key) => db.prepare('SELECT value FROM meta WHERE key=?').get(key)?.value ?? null
  if (!metaGet('secret')) {
    db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run('secret', randomUUID() + randomUUID())
  }
  const secret = Buffer.from(metaGet('secret'), 'utf8')
  const requestKeyFor = (token) => 'fd.' + createHmac('sha256', secret).update('time:' + token).digest('hex')

  const getPlan = () => db.prepare('SELECT * FROM plan WHERE id=1').get()
  const getToken = (token) => db.prepare('SELECT * FROM tokens WHERE token=?').get(token)

  function cleanupOrphanTimeSlots() {
    const row = getPlan()
    function cleanupReason(slot) {
      if (slot.state !== 'scheduled' && slot.state !== 'offered') return null
      // 旧版可能在空档尚未结束时换了计划授权，不能让两张授权互相代替。
      if (slot.id === row.slot_ref) return slot.grant_ref === row.grant_ref ? null : 'grant_unverified'
      return slot.grant_ref === row.grant_ref ? 'orphan_cleanup' : null
    }
    let clean = true
    for (const slot of env.scheduler.list(env.cfg.scope)) {
      const reason = cleanupReason(slot)
      if (!reason) continue
      try {
        const stopped = env.scheduler.stop(slot.id, reason, 'fd.orphan.' + slot.id)
        if (!stopped?.ok || !['accepted', 'alreadyStopped'].includes(stopped.result)) clean = false
      } catch { clean = false }
    }
    if (clean) {
      try {
        if (env.scheduler.list(env.cfg.scope).some(cleanupReason)) clean = false
      } catch { clean = false }
    }
    return clean
  }
  function abandonPendingTimeTokens() {
    db.prepare("UPDATE tokens SET state='abandoned' WHERE state='pending' AND kind IN ('time_set','time_cancel')").run()
  }

  let plan = getPlan()
  if (!plan) {
    const now = env.now()
    const windowMs = isInt(options.grantWindowMs) && options.grantWindowMs > 0
      ? options.grantWindowMs : 7 * 24 * 3600 * 1000
    const maxOpportunities = isInt(options.maxOpportunities) && options.maxOpportunities > 0
      ? options.maxOpportunities : 200
    const budget = {
      maxRounds: isInt(options.budget?.maxRounds) && options.budget.maxRounds > 0 ? options.budget.maxRounds : 10_000,
      maxActions: isInt(options.budget?.maxActions) && options.budget.maxActions > 0 ? options.budget.maxActions : 10_000,
      maxWallMs: isInt(options.budget?.maxWallMs) && options.budget.maxWallMs > 0 ? options.budget.maxWallMs : 3_600_000,
    }
    const grantRef = env.issueGrant({
      window: { from: now, until: now + windowMs },
      maxOpportunities,
      budget,
    })
    db.prepare('INSERT INTO plan(id,version,slot_ref,grant_ref,updated_at) VALUES(1,0,NULL,?,?)')
      .run(grantRef, now)
    plan = getPlan()
  }
  const planGrant = env.registry.get(plan.grant_ref)
  if (planGrant) env.grants.set(plan.grant_ref, planGrant)

  // 撤回、环境或工具对不上：和调度器用同一份判断，报 error。
  // lapsed 只有两种：不在有效期内，或开放次数用完。
  function grantStatus(grantRef) {
    const { grant, error } = env.scheduler._grantUsable(grantRef)
    if (error) return { error }
    const now = env.now()
    const offered = env.scheduler.list(env.cfg.scope)
      .filter((slot) => slot.grant_ref === grantRef && slot.offered_at !== null).length
    return { grant, lapsed: now < grant.window.from || now >= grant.window.until ||
      offered >= (grant.maxOpportunities ?? 1) }
  }
  // 宿主开了 renewGrant 才续。只续到期（含要约的时间落在到期之后）和次数用完，条件照原样；
  // 被撤回的在 grantStatus 就是 error，走不到签新的那一步。
  function renewLapsedGrant(neededUntil = 0) {
    if (options.renewGrant !== true) return
    const row = getPlan()
    // 最后一次开放已用掉额度，但进入和撤回仍要靠这张授权。
    if (row.slot_ref && !TERMINAL.has(env.scheduler.get(row.slot_ref)?.state)) return
    const { grant, error, lapsed } = grantStatus(row.grant_ref)
    if (error) return
    const now = env.now()
    const until = now + (grant.window.until - grant.window.from)
    if (!lapsed && !(neededUntil > grant.window.until && neededUntil <= until)) return
    const renewed = env.issueGrant({
      window: { from: now, until }, maxOpportunities: grant.maxOpportunities, budget: { ...grant.budget },
    })
    db.prepare('UPDATE plan SET grant_ref=?, updated_at=? WHERE id=1').run(renewed, now)
  }

  // 崩溃后恢复：中止上次未完成的排期留下的孤儿 slot，防止它们在无人知情时打开。
  // 清理未能确认时必须在 tick 启动前拒绝打开；pending 令牌保留给下一次受信清理，
  // 不能在这里标成 abandoned 后继续放行。
  if (!cleanupOrphanTimeSlots()) {
    const error = new Error('front desk startup cleanup unconfirmed; reopen after stop recovers')
    error.code = 'cleanup_unconfirmed'
    try { db.close() } catch {}
    try { env.close() } catch {}
    throw error
  }
  abandonPendingTimeTokens()
  // 孤儿空档按计划里的授权认，所以清理完才能换授权。
  renewLapsedGrant()

  const pages = new Map()
  let currentWriter = null
  let lastWriter = null
  let queue = Promise.resolve()
  let closed = false
  let closePromise = null
  let nextWriterOptions = { fault: null, dropResultOnce: false }
  let requestTimeoutMs = isInt(options.requestTimeoutMs) && options.requestTimeoutMs > 0
    ? options.requestTimeoutMs : 8000
  let lastProof = null
  let lastProofSlot = null

  const enqueue = (fn) => {
    const run = queue.then(fn)
    queue = run.then(() => {}, () => {})
    return run
  }

  const planState = () => {
    const row = getPlan()
    const now = env.now()
    let state = 'none', reason = null, window = null, slotId = null
    if (row.slot_ref) {
      const slot = env.scheduler.get(row.slot_ref)
      if (slot) {
        state = slot.state; reason = slot.reason ?? null
        window = { startMs: slot.starts, endMs: slot.ends }
        slotId = slot.id
      }
    }
    const scopeUnresolved = env.scheduler.scopeBlocked(env.cfg.scope)
    const writerExited = !slotId || !env.activeChildren.has(slotId)
    const canEdit = state === 'scheduled' && window && now < window.startMs && !scopeUnresolved
    const canCancel = ['scheduled', 'offered', 'active'].includes(state)
    let canSchedule = !scopeUnresolved && (state === 'none' || TERMINAL.has(state))
    if (canSchedule) {
      const { error, lapsed } = grantStatus(row.grant_ref)
      canSchedule = !error && (!lapsed || options.renewGrant === true)
    }
    return {
      ok: true, version: row.version, slot: window, slotId, state, reason,
      ...(reason === 'grant_unverified' && { note: '无法核实预约的原授权，预约已取消。 / Reservation cancelled because its original grant could not be verified.' }),
      ...(reason === 'grant_revoked' && { note: '预约授权已撤回，预约已取消。 / Reservation cancelled because its grant was revoked.' }),
      scopeUnresolved, writerExited, canEdit, canCancel, canSchedule, now,
    }
  }

  const timeResult = (extra = {}) => ({ ...planState(), ...extra })
  const pageTimeView = (view) => {
    const { slotId: _slotId, now: _now, operation: _operation, ...rest } = view
    return rest
  }

  function pageRecord(handle) { return pages.get(handle) ?? null }
  function pageValid(handle) { return !closed && pages.has(handle) }
  function clearReads() { for (const p of pages.values()) p.lastRead = null }

  function recordToken(token, pageId, kind, payloadHash, slotRef, state = 'submitted') {
    db.prepare(`INSERT INTO tokens(token,page_id,kind,payload_hash,slot_ref,state,result,intent,plan_version,at)
      VALUES(?,?,?,?,?,?,NULL,NULL,NULL,?)`).run(token, pageId, kind, payloadHash, slotRef, state, env.now())
  }
  function markTokenTime(token, pageId, kind, payloadHash, slotRef, state, result, intent, planVersion) {
    db.prepare(`INSERT INTO tokens(token,page_id,kind,payload_hash,slot_ref,state,result,intent,plan_version,at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).run(
      token, pageId, kind, payloadHash, slotRef, state,
      result === undefined ? null : JSON.stringify(result),
      intent === undefined ? null : JSON.stringify(intent),
      planVersion ?? null, env.now())
  }
  function finishTokenTime(token, result, planVersion, slotRef) {
    db.prepare('UPDATE tokens SET state=?, result=?, plan_version=?, slot_ref=?, at=? WHERE token=?')
      .run('done', result === undefined ? null : JSON.stringify(result), planVersion ?? null,
        slotRef ?? null, env.now(), token)
  }

  function timeTokenResponse(row, planRow) {
    const stored = row.result ? JSON.parse(row.result) : null
    if (!stored) return { ok: false, code: 'storage_error' }
    if (!stored.ok) return stored
    const view = pageTimeView(timeResult({ version: planRow.version }))
    if (stored.op === 'time_cancel') view.accepted = true
    return view
  }

  function schedulerIntent(intent, requestKey) {
    if (intent.op === 'schedule') return env.scheduler.schedule(intent.grantRef, intent.window, requestKey)
    if (intent.op === 'revise') return env.scheduler.revise(intent.slotRef, intent.expectedSeq, intent.window, requestKey)
    if (intent.op === 'stop') return env.scheduler.stop(intent.slotRef, intent.reason, requestKey)
    throw Error('unknown time intent')
  }

  function reconcileTimeToken(tokenRow, intent, requestKey) {
    // 上一次调用可能已提交但 plan 或 token 行尚未写入。用同一请求键重放，
    // 调度器自身的 requests 幂等记录会给出原结果。
    const result = schedulerIntent(intent, requestKey)
    const row = getToken(tokenRow.token)
    const current = getPlan()
    if (!result.ok) {
      const err = { ok: false, code: mapTimeError(result.code) }
      if (current.version !== intent.versionBefore) {
        return { ok: false, code: 'operation_conflict' }
      }
      finishTokenTime(row.token, err, intent.versionBefore, intent.oldSlotRef ?? null)
      return err
    }
    const accepted = intent.op === 'stop' ? result.result === 'accepted'
      : result.result !== 'unresolved' && result.result !== 'stale' && result.result !== 'alreadyStopped'
    if (intent.op === 'stop' && !accepted) {
      const code = result.result === 'unresolved' ? 'unresolved' : 'conflict'
      finishTokenTime(row.token, { ok: false, code }, intent.versionBefore, intent.oldSlotRef ?? null)
      return { ok: false, code }
    }
    const newSlotRef = intent.op === 'stop' ? intent.oldSlotRef : result.slotRef
    if (current.version === intent.versionBefore) {
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('UPDATE plan SET version=?, slot_ref=?, updated_at=? WHERE id=1')
          .run(intent.versionBefore + 1, newSlotRef, env.now())
        db.prepare('UPDATE tokens SET state=?, result=?, intent=?, plan_version=?, slot_ref=?, at=? WHERE token=?')
          .run('done', JSON.stringify({ ok: true, op: intent.op }), JSON.stringify(intent),
            intent.versionBefore + 1, newSlotRef, env.now(), row.token)
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch {}
        throw error
      }
    } else if (current.version === intent.versionBefore + 1 && current.slot_ref === newSlotRef) {
      finishTokenTime(row.token, { ok: true, op: intent.op }, intent.versionBefore + 1, newSlotRef)
    } else {
      return { ok: false, code: 'operation_conflict' }
    }
    return timeTokenResponse(getToken(row.token), getPlan())
  }

  function handleTime(handle, name, args) {
    if (name === 'time_read') return pageTimeView(planState())
    const token = args.operationId
    const kind = name
    const payloadHash = digestJSON([kind, payloadOf(args)])
    const page = pageRecord(handle)
    if (!page) return { ok: false, code: 'page_expired' }
    const prior = getToken(token)
    if (prior) {
      if (prior.page_id !== handle || prior.kind !== kind || prior.payload_hash !== payloadHash)
        return { ok: false, code: 'operation_conflict' }
      if (prior.state === 'abandoned') return { ok: false, code: 'operation_conflict' }
      if (prior.kind === 'time_set' || prior.kind === 'time_cancel') {
        if (prior.state === 'done' && prior.result) {
          const current = getPlan()
          if (prior.plan_version !== current.version) return { ok: false, code: 'operation_conflict' }
          return timeTokenResponse(prior, current)
        }
        if (prior.state === 'pending' && prior.intent) {
          return reconcileTimeToken(prior, JSON.parse(prior.intent), requestKeyFor(token))
        }
        return { ok: false, code: 'operation_conflict' }
      }
      return { ok: false, code: 'operation_conflict' }
    }
    // 新请求：先按 baseVersion 和当前状态判断，再决定是否写 token 行。
    // 同进程也按重启口径清理上次回执丢失的排期：同号重试走上面的 reconcile；
    // 换号新预约不得留下 plan 之外的孤儿空档偷偷开放。
    const pendingTime = db.prepare(
      "SELECT 1 FROM tokens WHERE state='pending' AND kind IN ('time_set','time_cancel') LIMIT 1"
    ).get()
    if (pendingTime) {
      if (!cleanupOrphanTimeSlots()) return { ok: false, code: 'storage_error' }
      abandonPendingTimeTokens()
    }
    env.scheduler.tick()
    const planNow = getPlan()
    if (args.baseVersion !== planNow.version) return { ok: false, code: 'conflict' }
    const slot = planNow.slot_ref ? env.scheduler.get(planNow.slot_ref) : null
    const scopeUnresolved = env.scheduler.scopeBlocked(env.cfg.scope)
    if (name === 'time_set') {
      const now = env.now()
      if (args.startMs <= now) return invalid('startMs 须晚于现在。 / startMs must be in the future.')
      if (args.endMs - args.startMs > 3_600_000)
        return invalid('endMs 与 startMs 最多相差 1 小时。 / Maximum duration is 1 hour.')
      if (slot && slot.state === 'unresolved') return { ok: false, code: 'unresolved' }
      if (scopeUnresolved) return { ok: false, code: 'unresolved' }
      if (slot && ['offered', 'active', 'closing'].includes(slot.state))
        return { ok: false, code: slot.state === 'closing' ? 'closing' : 'too_late' }
      let intent
      if (slot && slot.state === 'scheduled') {
        if (now >= slot.starts) return { ok: false, code: 'too_late' }
        intent = { op: 'revise', slotRef: slot.id, expectedSeq: slot.seq,
          window: { from: args.startMs, until: args.endMs }, versionBefore: planNow.version,
          oldSlotRef: slot.id }
      } else if (!slot || TERMINAL.has(slot.state)) {
        renewLapsedGrant(args.endMs)
        intent = { op: 'schedule', grantRef: getPlan().grant_ref, window: { from: args.startMs, until: args.endMs },
          versionBefore: planNow.version, oldSlotRef: slot?.id ?? null }
      } else {
        return { ok: false, code: 'too_late' }
      }
      markTokenTime(token, handle, kind, payloadHash, slot?.id ?? null, 'pending', null, intent)
      let result
      try { result = schedulerIntent(intent, requestKeyFor(token)) }
      catch (error) { return { ok: false, code: 'storage_error' } }
      if (!result.ok) {
        const err = { ok: false, code: mapTimeError(result.code) }
        finishTokenTime(token, err, planNow.version, slot?.id ?? null)
        return err
      }
      const current = getPlan()
      if (current.version !== planNow.version) return { ok: false, code: 'operation_conflict' }
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('UPDATE plan SET version=?, slot_ref=?, updated_at=? WHERE id=1')
          .run(planNow.version + 1, result.slotRef, env.now())
        db.prepare('UPDATE tokens SET state=?, result=?, intent=?, plan_version=?, slot_ref=?, at=? WHERE token=?')
          .run('done', JSON.stringify({ ok: true, op: intent.op }), JSON.stringify(intent),
            planNow.version + 1, result.slotRef, env.now(), token)
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch {}
        return { ok: false, code: 'storage_error' }
      }
      return timeTokenResponse(getToken(token), getPlan())
    }
    if (name === 'time_cancel') {
      if (!slot) return { ok: false, code: 'invalid' }
      if (slot.state === 'unresolved') return { ok: false, code: 'unresolved' }
      if (slot.state === 'closing') {
        return pageTimeView(timeResult({ accepted: false, alreadyClosing: true }))
      }
      if (!['scheduled', 'offered', 'active'].includes(slot.state)) return { ok: false, code: 'invalid' }
      const intent = { op: 'stop', slotRef: slot.id, reason: 'revoked',
        versionBefore: planNow.version, oldSlotRef: slot.id }
      markTokenTime(token, handle, kind, payloadHash, slot.id, 'pending', null, intent)
      let result
      try { result = schedulerIntent(intent, requestKeyFor(token)) }
      catch (error) { return { ok: false, code: 'storage_error' } }
      if (!result.ok) {
        const err = { ok: false, code: mapTimeError(result.code) }
        finishTokenTime(token, err, planNow.version, slot.id)
        return err
      }
      if (result.result === 'unresolved') {
        const err = { ok: false, code: 'unresolved' }
        finishTokenTime(token, err, planNow.version, slot.id)
        return err
      }
      if (result.result === 'stale' || result.result === 'alreadyStopped') {
        const err = { ok: false, code: 'conflict' }
        finishTokenTime(token, err, planNow.version, slot.id)
        return err
      }
      const current = getPlan()
      if (current.version !== planNow.version) return { ok: false, code: 'operation_conflict' }
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare('UPDATE plan SET version=?, updated_at=? WHERE id=1').run(planNow.version + 1, env.now())
        db.prepare('UPDATE tokens SET state=?, result=?, intent=?, plan_version=?, slot_ref=?, at=? WHERE token=?')
          .run('done', JSON.stringify({ ok: true, op: 'time_cancel' }), JSON.stringify(intent),
            planNow.version + 1, slot.id, env.now(), token)
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch {}
        return { ok: false, code: 'storage_error' }
      }
      return timeTokenResponse(getToken(token), getPlan())
    }
    return invalid()
  }

  // 收尾要把整份密文重写进主库和备用库，稿子越多越久，给少了会把正常合上杀成未决。
  // 按主库大小给，封顶是为了写者真卡住时仍会停下来。
  function closeGraceMs() {
    let bytes = 0
    try { bytes = fs.statSync(path.join(env.cfg.root, 'desk.sqlite')).size } catch {}
    return Math.min(60_000, 5000 + Math.ceil(bytes / 1_048_576) * 500)
  }

  // 交互式私有子进程：沿用已签收的执行守卫、回合认领、截止与 IPC 边界，
  // 只增加一次机会内逐条动作的交互协议。
  function startWriter(slot, runId, before, opts = {}) {
    if (env.activeChildren.has(slot.id)) throw Error('writer already tracked')
    const grant = env.grants.get(slot.grant_ref) ?? env.registry.get(slot.grant_ref)
    if (!grant) throw Error('grant unavailable')
    const claim = env.scheduler.claimRun(slot.id, runId)
    if (!claim.ok) throw Error('run claim rejected: ' + claim.code)
      const child = fork(CHILD, [], {
      execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
      env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: os.tmpdir(), TMP: os.tmpdir() },
    })
    const state = { messages: [], effects: [], end: null, error: null, killed: false, ready: false }
    const api = {
      child, state,
      slotRef: slot.id, runId, grantRef: slot.grant_ref, generation: slot.generation,
      ready: false,
      asked: false,
      ended: false,
      alive: true,
      settled: false,
      kill() { state.killed = true; try { child.kill() } catch {} },
      stop() { try { if (child.connected) child.send({ type: 'stop' }) } catch {} },
      send(msg) { try { if (child.connected) child.send(msg) } catch {} },
      handles: new Map(),
      lastReads: new Map(),
      operations: [],
      operationsSeen: new Set(),
      requestsByToken: new Map(),
      requestsByDecision: new Map(),
      pending: new Map(),
      before,
      proof: opts.proof ?? null,
      dropNextWriteArmed: opts.dropResultOnce === true,
      childPid: child.pid,
      spawnargs: child.spawnargs,
      endedPromise: null,
      doneResolve: null,
      currentOperation: null,
    }
    api.done = new Promise((resolve) => { api.doneResolve = resolve })
    let readyResolve, readyReject
    api.readyPromise = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject })
    let deadlineKill = null
    const deadlineTimer = setTimeout(() => {
      api.stop()
      deadlineKill = setTimeout(() => { api.kill() }, closeGraceMs())
    }, Math.max(0, slot.deadline - env.now()))

    function noteEffect(decisionId, effect) {
      const meta = api.requestsByDecision.get(decisionId)
      if (!meta || !effect) return
      if (!meta.effect) meta.effect = { ...effect }
      if (effect.itemId) meta.itemId = effect.itemId
      if (effect.ok === true && effect.operationId && meta.name && WRITE.has(meta.name)) {
        if (api.operationsSeen.has(effect.operationId)) return
        api.operationsSeen.add(effect.operationId)
        let op
        if (meta.name === 'workspace_create') {
          if (!effect.itemId) return
          op = { operationId: effect.operationId, kind: 'workspace_create', itemId: effect.itemId,
            args: { title: meta.args.title, text: meta.args.text } }
        } else if (meta.name === 'workspace_save') {
          op = { operationId: effect.operationId, kind: 'workspace_save',
            args: { itemId: meta.args.itemId, baseVersion: effect.baseVersion,
              baseRevision: effect.baseRevision, text: meta.args.text } }
        } else {
          op = { operationId: effect.operationId, kind: 'workspace_set_status',
            args: { itemId: meta.args.itemId, baseVersion: effect.baseVersion, status: meta.args.status } }
        }
        if (op) api.operations.push(op)
      }
    }

    child.on('message', (m) => {
      if (!m || typeof m !== 'object') return
      state.messages.push(m)
      if (m.type === 'ready') { state.ready = true; readyResolve() }
      else if (m.type === 'opened') { state.opened = true; state.openedPending = m.pending === true }
      else if (m.type === 'effect') { state.effects.push(m.effect); noteEffect(m.decisionId, m.effect) }
      else if (m.type === 'result') {
        if (m.effect) noteEffect(m.decisionId, m.effect)
        const p = api.pending.get(m.id)
        if (p) { api.pending.delete(m.id); p({ kind: 'result', result: m.result, effect: m.effect,
          decisionId: m.decisionId, action: m.action }) }
      } else if (m.type === 'error') { state.error = m.message }
      else if (m.type === 'end') { state.end = m }
    })
    child.on('error', (error) => { state.error = String(error?.message ?? error) })
    child.on('exit', (code, signal) => {
      clearTimeout(deadlineTimer)
      if (deadlineKill) clearTimeout(deadlineKill)
      api.alive = false
      state.exitCode = code; state.signal = signal ?? null
      if (!state.ready) {
        try { readyReject(new Error('writer exited before ready')) } catch {}
      }
      setTimeout(() => {
        if (api.settled) return
        api.settled = true
        const end = state.end
        let outcome, reason
        // end 是写者关好库以后才发的，收到了就按它算，不管后面有没有补一刀。
        // 从没派过动作的写者没打开过作品库，丢了也不留疑问。
        if (!end && !api.asked) { outcome = 'closed'; reason = 'not_opened' }
        else if (!end) { outcome = 'unresolved'; reason = 'process_lost' }
        else if (['unresolved', 'unresolved_blocked', 'error'].includes(end.finish)) {
          outcome = 'unresolved'; reason = end.finish
        } else { outcome = 'closed'; reason = end.finish }
        let fin = null
        try { fin = env.scheduler.finish(runId, outcome, reason) } catch {}
        if (env.activeChildren.get(slot.id) === api) env.activeChildren.delete(slot.id)
        for (const resolve of api.pending.values()) resolve({ kind: 'dead' })
        api.pending.clear()
        api.ended = true
        api.end = { outcome, reason, fin }
        clearReads()
        if (currentWriter === api) currentWriter = null
        lastWriter = api
        api.doneResolve({ end, effects: api.operations, exitCode: code, signal: signal ?? null,
          killed: state.killed, finish: fin, outcome, reason })
      }, 100)
    })
    env.activeChildren.set(slot.id, api)
    child.send({
      cfg: {
        root: env.cfg.root, control: env.cfg.control, replica: env.cfg.replica,
        scope: env.cfg.scope, keyBase64: env.cfg.key.toString('base64'),
      },
      seed: {
        slotId: slot.id, generation: slot.generation, runId: slot.run_id, scope: slot.scope,
        deadline: slot.deadline, route: grant.route, grantRef: slot.grant_ref,
      },
      grant: { budget: grant.budget, route: grant.route },
      trustDir: env.trustDir,
      schedulerFile: schedulerFile(env),
      batchKeyBase64: env.batchKey.toString('base64'),
      evidenceFile: env.opsEvidence,
      clockOffset: env.clock.wall - Date.now(),
      fault: opts.fault ?? null,
      dropResultOnce: opts.dropResultOnce === true,
    })
    return api
  }

  function requestChild(writer, cmd, timeout = requestTimeoutMs) {
    return new Promise((resolve) => {
      if (!writer || writer.ended || !writer.alive || !writer.child.connected) {
        resolve({ kind: 'dead' }); return
      }
      const id = 'r.' + randomUUID()
      const timer = setTimeout(() => {
        writer.pending.delete(id)
        resolve({ kind: 'timeout' })
      }, timeout)
      writer.pending.set(id, (msg) => { clearTimeout(timer); resolve(msg) })
      writer.asked = true
      try { writer.child.send({ type: 'act', id, ...cmd }) }
      catch (error) {
        clearTimeout(timer)
        writer.pending.delete(id)
        resolve({ kind: 'dead' })
      }
    })
  }

  async function sendGateway(writer, action, args, { decisionId = 'internal.' + randomUUID(),
    deliver = false, counted = false, token = null, name = action, timeout = requestTimeoutMs } = {}) {
    let cmd = { decisionId, action, args, deliver, counted }
    if (token && writer.dropNextWriteArmed && WRITE.has(action)) {
      // 合成故障：这次写的结果在私有子进程回传前被丢弃，主机侧以短超时确认回执不明。
      writer.dropNextWriteArmed = false
      timeout = Math.min(timeout, 900)
      try { writer.child.send({ type: 'fault', dropResultOnce: true }) } catch {}
    }
    const reply = await requestChild(writer, cmd, timeout)
    if (reply.kind === 'timeout') return { ok: false, code: 'storage_error', timeout: true }
    if (reply.kind === 'dead') return { ok: false, code: 'storage_error', dead: true }
    if (!reply.result || typeof reply.result !== 'object') return { ok: false, code: 'storage_error' }
    return { ...reply.result, _effect: reply.effect ?? null, _received: true }
  }

  async function listAll(writer, { counted = false } = {}) {
    let cursor = null
    const items = []
    for (let pageNo = 0; pageNo < 1000; pageNo++) {
      const args = cursor ? { cursor } : {}
      const r = await sendGateway(writer, 'workspace_list', args, { counted })
      if (!r.ok) return r
      const raw = Array.isArray(r.items) ? r.items : []
      for (const it of raw) {
        if (typeof it.handle !== 'string' || typeof it.itemId !== 'string') continue
        writer.handles.set(it.itemId, it.handle)
        items.push({ itemId: it.itemId, title: it.title, status: it.status })
      }
      cursor = r.nextCursor ?? null
      if (!cursor) return { ok: true, items }
    }
    return { ok: false, code: 'capacity_exceeded' }
  }

  async function ensureHandle(writer, itemId) {
    if (writer.handles.has(itemId)) return { ok: true, handle: writer.handles.get(itemId) }
    const listed = await listAll(writer, { counted: false })
    if (!listed.ok) return listed
    if (writer.handles.has(itemId)) return { ok: true, handle: writer.handles.get(itemId) }
    return { ok: false, code: 'conflict' }
  }

  function writerAlive(writer) {
    if (!writer || writer.ended || !writer.alive || writer.settled) return false
    const slot = env.scheduler.get(writer.slotRef)
    return slot?.state === 'active' && Date.now() < slot.deadline
  }

  async function waitForWriter(api) {
    let timer
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('writer ready timeout')), 10_000)
    })
    try { await Promise.race([api.readyPromise, timeout]) }
    finally { clearTimeout(timer) }
  }

  async function ensureWriter() {
    if (closed) return { ok: false, code: 'unavailable' }
    let writer = currentWriter
    if (writer) {
      if (writerAlive(writer)) return { ok: true, writer }
      const slot = env.scheduler.get(writer.slotRef)
      if (slot?.state === 'closing') return { ok: false, code: 'closing' }
      if (slot?.state === 'unresolved') return { ok: false, code: 'unresolved' }
      if (slot && slot.state !== 'active') {
        currentWriter = null
      } else if (!writerAlive(writer)) {
        return { ok: false, code: 'closing' }
      }
    }
    env.scheduler.tick()
    if (env.scheduler.scopeBlocked(env.cfg.scope)) return { ok: false, code: 'unresolved' }
    const planRow = getPlan()
    if (!planRow.slot_ref) return { ok: false, code: 'no_opportunity' }
    let slot = env.scheduler.get(planRow.slot_ref)
    if (!slot) return { ok: false, code: 'no_opportunity' }
    if (slot.state === 'offered') {
      const proof = issueProof(env, slot.id, { turnId: 'front-page-' + randomUUID() })
      const entered = env.scheduler.enter(slot.id, proof)
      if (entered.result !== 'accepted') {
        return { ok: false, code: entered.reason === 'state' ? 'conflict' : 'not_open' }
      }
      lastProof = proof; lastProofSlot = slot.id
      slot = env.scheduler.get(slot.id)
      let before
      try { before = snapshotValue(env).state } catch { before = null }
      if (!before) return { ok: false, code: 'storage_error' }
      let api
      try {
        api = startWriter(slot, entered.runId, before, {
          proof, fault: nextWriterOptions.fault ?? null, dropResultOnce: nextWriterOptions.dropResultOnce === true,
        })
      } catch (error) {
        try {
          if (!env.activeChildren.has(slot.id)) env.scheduler.finish(entered.runId, 'closed', 'start_failed')
        } catch {}
        return { ok: false, code: 'unavailable' }
      }
      nextWriterOptions = { fault: null, dropResultOnce: false }
      currentWriter = api
      clearReads()
      try {
        await waitForWriter(api)
      } catch {
        api.kill()
        return { ok: false, code: 'storage_error' }
      }
      return { ok: true, writer: api }
    }
    if (slot.state === 'active') {
      if (env.activeChildren.has(slot.id)) {
        currentWriter = env.activeChildren.get(slot.id)
        return { ok: true, writer: currentWriter }
      }
      if (slot.start_claimed_at === null) {
        try {
          const before = snapshotValue(env).state
          const api = startWriter(slot, slot.run_id, before, {
            proof: lastProof, fault: nextWriterOptions.fault ?? null,
            dropResultOnce: nextWriterOptions.dropResultOnce === true,
          })
          nextWriterOptions = { fault: null, dropResultOnce: false }
          currentWriter = api
          clearReads()
          await waitForWriter(api)
          return { ok: true, writer: api }
        } catch { return { ok: false, code: 'storage_error' } }
      }
      return { ok: false, code: 'closing' }
    }
    if (slot.state === 'scheduled') return { ok: false, code: 'not_open' }
    if (slot.state === 'closing') return { ok: false, code: 'closing' }
    if (slot.state === 'unresolved') return { ok: false, code: 'unresolved' }
    return { ok: false, code: 'no_opportunity' }
  }

  async function handleList(handle) {
    const ensured = await ensureWriter()
    if (!ensured.ok) return { ok: false, code: ensured.code }
    const writer = ensured.writer
    if (!writerAlive(writer)) return { ok: false, code: 'closing' }
    const listed = await listAll(writer, { counted: true })
    if (!listed.ok) return mapGatewayError(listed)
    if (!pageValid(handle)) return { ok: false, code: 'page_expired' }
    return { ok: true, items: listed.items }
  }

  function mapGatewayError(result) {
    if (!result) return { ok: false, code: 'storage_error' }
    const code = result.code ?? 'storage_error'
    if (code === 'commit_unknown' || code === 'storage_error') return { ok: false, code: 'storage_error' }
    if (code === 'handle' || code === 'invalid') return { ok: false, code: 'conflict' }
    return { ok: false, code }
  }

  async function handleRead(handle, args) {
    const ensured = await ensureWriter()
    if (!ensured.ok) return { ok: false, code: ensured.code }
    const writer = ensured.writer
    if (!writerAlive(writer)) return { ok: false, code: 'closing' }
    const page = pageRecord(handle)
    if (!page) return { ok: false, code: 'page_expired' }
    const h = await ensureHandle(writer, args.itemId)
    if (!h.ok) return h
    const gatewayArgs = { handle: h.handle, ...(args.revision !== undefined ? { revision: args.revision } : {}) }
    const r = await sendGateway(writer, 'workspace_read', gatewayArgs, { counted: true })
    if (!r.ok) {
      if (args.revision !== undefined) page.lastRead = null
      return mapGatewayError(r)
    }
    if (!writerAlive(writer)) return { ok: false, code: 'closing' }
    if (!pageValid(handle)) return { ok: false, code: 'page_expired' }
    if (args.revision === undefined) {
      page.lastRead = { itemId: args.itemId, revision: r.revision, version: r.version, status: r.status }
    } else {
      page.lastRead = null
    }
    return { ok: true, itemId: args.itemId, title: r.title, text: r.text, status: r.status,
      revision: r.revision, headRevision: r.headRevision, version: r.version }
  }

  async function handleWrite(handle, name, args) {
    const page = pageRecord(handle)
    if (!page) return { ok: false, code: 'page_expired' }
    const token = args.operationId
    const payloadHash = digestJSON([name, payloadOf(args)])
    const existing = getToken(token)
    if (existing) {
      if (existing.page_id !== handle || existing.kind !== name || existing.payload_hash !== payloadHash)
        return { ok: false, code: 'operation_conflict' }
      if (existing.state === 'abandoned') return { ok: false, code: 'operation_conflict' }
      if (!currentWriter || !writerAlive(currentWriter) || existing.slot_ref !== currentWriter.slotRef)
        return { ok: false, code: 'operation_conflict' }
      const meta = currentWriter.requestsByToken.get(token)
      if (!meta) return { ok: false, code: 'operation_conflict' }
      return sendWrite(currentWriter, handle, name, args, meta, true)
    }
    const ensured = await ensureWriter()
    if (!ensured.ok) return { ok: false, code: ensured.code }
    const writer = ensured.writer
    if (!writerAlive(writer)) return { ok: false, code: 'closing' }
    if (!pageValid(handle)) return { ok: false, code: 'page_expired' }
    if (name === 'workspace_save' || name === 'workspace_set_status') {
      const pr = page.lastRead
      if (!pr || pr.itemId !== args.itemId) return { ok: false, code: 'read_required' }
      if (pr.version !== args.baseVersion ||
          (name === 'workspace_save' && pr.revision !== args.baseRevision)) {
        return { ok: false, code: 'conflict' }
      }
    }
    let gatewayArgs
    if (name === 'workspace_create') {
      gatewayArgs = { title: args.title, text: args.text }
    } else {
      const h = await ensureHandle(writer, args.itemId)
      if (!h.ok) return h
      gatewayArgs = name === 'workspace_save'
        ? { handle: h.handle, text: args.text }
        : { handle: h.handle, status: args.status }
    }
    const decisionId = 'page.' + token
    const meta = {
      token, pageId: handle, name, args, payloadHash, slotRef: writer.slotRef,
      decisionId, gatewayArgs, itemId: name === 'workspace_create' ? null : args.itemId,
      effect: null, counted: true,
    }
    writer.requestsByToken.set(token, meta)
    writer.requestsByDecision.set(decisionId, meta)
    recordToken(token, handle, name, payloadHash, writer.slotRef)
    return sendWrite(writer, handle, name, args, meta, false)
  }

  async function sendWrite(writer, handle, name, args, meta, isRetry) {
    if (!writerAlive(writer)) return { ok: false, code: 'operation_conflict' }
    const deliver = name === 'workspace_save' || name === 'workspace_set_status'
    const r = await sendGateway(writer, name, meta.gatewayArgs, {
      decisionId: meta.decisionId, deliver, counted: true, token: meta.token, name,
    })
    clearReads()
    // A write may have rebuilt the gateway snapshot even when its receipt will be
    // withheld (timeout / revoked / old page). Never keep an old handle mapping.
    writer.handles = new Map()
    if (!r.ok) {
      if (r.code === 'commit_unknown' || r.code === 'storage_error' || r.timeout || r.dead)
        return { ok: false, code: 'storage_error' }
      // 有操作号才说明已通过句柄检查，到达了后端的状态转换校验。
      if (name === 'workspace_set_status' && r.code === 'invalid' && meta.effect?.operationId)
        return { ok: false, code: 'conflict', error: '状态不能重复设置，paused 和 done 之间须先恢复为 active。 / Choose a different status. Switch to active before moving between paused and done.' }
      return mapGatewayError(r)
    }
    if (!writerAlive(writer)) return { ok: false, code: 'storage_error' }
    if (!pageValid(handle)) return { ok: false, code: 'page_expired' }
    const itemId = meta.itemId ?? r.itemId ?? null
    if (name === 'workspace_create' && !itemId) return { ok: false, code: 'storage_error' }
    const out = { ok: true, itemId, revision: r.revision, version: r.version, status: r.status }
    if (name === 'workspace_save') out.unchanged = r.unchanged === true
    return out
  }

  async function dispatchPage(handle, name, args) {
    if (closed) return { ok: false, code: 'unavailable' }
    if (!pageValid(handle)) return { ok: false, code: 'page_expired' }
    if (TIME.has(name)) return handleTime(handle, name, args)
    if (name === 'workspace_list') return handleList(handle)
    if (name === 'workspace_read') return handleRead(handle, args)
    if (WRITE.has(name)) return handleWrite(handle, name, args)
    return invalid()
  }

  const adapter = Object.freeze({
    async attach() {
      if (closed) return { ok: false, code: 'unavailable' }
      if (pages.size >= MAX_PAGES) {
        const oldest = pages.keys().next().value
        if (oldest) pages.delete(oldest)
      }
      const handle = 'pg_' + randomUUID()
      pages.set(handle, { handle, lastRead: null, at: env.now() })
      return { ok: true, handle }
    },
    async invoke(handle, name, args) {
      if (closed) return { ok: false, code: 'unavailable' }
      if (!pageValid(handle)) return { ok: false, code: 'page_expired' }
      if (typeof name !== 'string' || !PAGE_METHODS.has(name)) return invalid()
      const checked = validatePageArgs(name, args)
      if (!checked.ok) return checked
      let out
      try {
        out = await enqueue(() => dispatchPage(handle, name, checked.args))
      } catch {
        out = { ok: false, code: 'storage_error' }
      }
      if (!pageValid(handle)) return { ok: false, code: 'page_expired' }
      return out
    },
    async detach(handle) {
      if (pages.has(handle)) pages.delete(handle)
      return { ok: true }
    },
    async close(handle) {
      // 合上书桌只撤销这一个页面临时句柄；不撤回未来空档，也不结束当前机会。
      // 写者继续被受信侧跟踪，直到截止、受信停止或宿主关闭；新页面可重新接管当前机会。
      pages.delete(handle)
      return { ok: true }
    },
  })

  async function stopWriter(reason) {
    const writer = currentWriter
    if (!writer || writer.ended) return { ok: true, stopped: false }
    const slot = env.scheduler.get(writer.slotRef)
    if (!slot) return { ok: true, stopped: false }
    if (slot.state === 'active' || slot.state === 'closing') {
      try { env.scheduler.stop(slot.id, reason, 'fd.stop.' + randomUUID()) } catch {}
      try { writer.stop() } catch {}
    }
    return { ok: true, stopped: true }
  }

  const admin = Object.freeze({
    plan: () => planState(),
    state() {
      const row = getPlan()
      const slots = env.scheduler.list(env.cfg.scope).map((s) => ({
        id: s.id, state: s.state, reason: s.reason, starts: s.starts, ends: s.ends,
        seq: s.seq, run_id: s.run_id, grant_ref: s.grant_ref, generation: s.generation,
        start_claimed_at: s.start_claimed_at, offered_at: s.offered_at,
        entered_at: s.entered_at, closed_at: s.closed_at, deadline: s.deadline,
        supersedes: s.supersedes,
      }))
      const summary = (w) => w ? ({
        slotRef: w.slotRef, runId: w.runId, alive: w.alive, ended: w.ended,
        pid: w.childPid, state: {
          ready: w.state.ready, opened: w.state.opened, killed: w.state.killed,
          error: w.state.error, messageCount: w.state.messages.length,
          effectCount: w.state.effects.length, end: w.state.end,
        }, end: w.end,
        outcome: w.ended ? w.end?.outcome ?? null : null,
        operationCount: w.operations.length, beforeCaptured: w.before !== null,
        spawnargs: w.spawnargs,
      }) : null
      return {
        ok: true, base: env.base, plan: planState(), planRow: row,
        slots, scopeUnresolved: env.scheduler.scopeBlocked(env.cfg.scope),
        activeChildren: [...env.activeChildren.keys()], pageCount: pages.size,
        writer: summary(currentWriter), lastWriter: summary(lastWriter),
        closed, requestTimeoutMs,
      }
    },
    lastProof: () => ({ proof: lastProof, slotRef: lastProofSlot }),
    timeKey: (token) => ({ ok: true, key: requestKeyFor(String(token)) }),
    // 核验要拿写者锁。和页面动作排同一条队，免得写者起来时锁正被核验占着。
    verify() {
      return enqueue(() => {
        const w = currentWriter ?? lastWriter
        if (!w || !w.before) return { verdict: 'indeterminate', reasons: ['no_writer'], operations: 0 }
        return verify(env, { before: w.before, operations: w.operations })
      })
    },
    snapshot() {
      try {
        const value = snapshotValue(env)
        return { ok: true, state: value.state, pending: Object.keys(value.pending ?? {}) }
      } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    },
    epoch() {
      try {
        const db2 = new DatabaseSync(path.join(env.cfg.control, 'control.sqlite'),
          { readOnly: true, allowExtension: false })
        try {
          db2.exec('PRAGMA busy_timeout=1000')
          return { ok: true, epoch: db2.prepare('SELECT epoch FROM guard WHERE id=1').get()?.epoch ?? null }
        } finally { db2.close() }
      } catch (error) { return { ok: false, error: String(error?.message ?? error) } }
    },
    childMessages() {
      const w = currentWriter ?? lastWriter
      if (!w) return { ok: false, messages: [] }
      return { ok: true, messages: w.state.messages, spawnargs: w.spawnargs, pid: w.childPid }
    },
    tryEnter() {
      const planRow = getPlan()
      const slot = planRow.slot_ref ? env.scheduler.get(planRow.slot_ref) : null
      if (!slot) return { ok: true, result: 'denied', reason: 'slot' }
      const proof = issueProof(env, slot.id, { turnId: 'front-admin-' + randomUUID() })
      const res = env.scheduler.enter(slot.id, proof)
      return { ok: true, ...res }
    },
    enterWithProof(slotRef, proof) {
      return { ok: true, ...env.scheduler.enter(slotRef, proof) }
    },
    tryStart() {
      const planRow = getPlan()
      const slot = planRow.slot_ref ? env.scheduler.get(planRow.slot_ref) : null
      if (!slot) return { ok: false, code: 'state' }
      if (slot.state !== 'active') return { ok: false, code: 'state', state: slot.state }
      if (env.activeChildren.has(slot.id)) return { ok: false, code: 'already_tracked' }
      if (slot.start_claimed_at !== null) return { ok: false, code: 'already_claimed' }
      return { ok: false, code: 'not_started' }
    },
    stopSlot(slotRef, reason = 'revoked') {
      const res = env.scheduler.stop(slotRef, reason, 'fd.admin.stop.' + randomUUID())
      return { ok: true, res, slot: env.scheduler.get(slotRef) ?? null }
    },
    stopGrant(grantRef, reason = 'revoked') {
      const res = env.scheduler.stop(grantRef, reason, 'fd.admin.stop.' + randomUUID())
      return { ok: true, res }
    },
    schedule(grantRef, from, until, requestKey = 'fd.admin.schedule.' + randomUUID()) {
      return env.scheduler.schedule(grantRef, { from, until }, requestKey)
    },
    offer(slotRef) {
      const slot = env.scheduler.get(slotRef)
      if (!slot) return { ok: false, code: 'not_found' }
      return env.scheduler.offer(slotRef, slot.seq)
    },
    finish(runId, outcome = 'closed', reason = 'admin') {
      return env.scheduler.finish(runId, outcome, reason)
    },
    killChild() {
      const w = currentWriter
      if (!w || !w.alive) return { ok: false, code: 'no_child' }
      w.kill()
      return { ok: true, pid: w.childPid }
    },
    armDropNextWrite() {
      if (currentWriter && currentWriter.alive) {
        currentWriter.dropNextWriteArmed = true
        currentWriter.send({ type: 'fault', dropResultOnce: true })
        return { ok: true, armed: true }
      }
      nextWriterOptions.dropResultOnce = true
      return { ok: true, armed: 'next-writer' }
    },
    delayNextWrite(ms) {
      if (!isInt(ms) || ms < 0 || ms > 10_000) return { ok: false, code: 'invalid' }
      if (!currentWriter || !currentWriter.alive) return { ok: false, code: 'no_child' }
      currentWriter.send({ type: 'delayNextWrite', ms })
      return { ok: true, ms }
    },
    setNextWriterFault(fault) {
      if (![null, 'stage_only', 'close_error'].includes(fault)) return { ok: false, code: 'invalid' }
      nextWriterOptions.fault = fault
      return { ok: true, fault }
    },
    setRequestTimeout(ms) {
      if (!isInt(ms) || ms < 100 || ms > 30_000) return { ok: false, code: 'invalid' }
      requestTimeoutMs = ms
      return { ok: true, requestTimeoutMs }
    },
    recoverWriter() {
      const planRow = getPlan()
      const slot = planRow.slot_ref ? env.scheduler.get(planRow.slot_ref) : null
      if (!slot || slot.state !== 'unresolved' || slot.reason !== 'process_lost')
        return { ok: false, code: 'not_eligible' }
      if (env.activeChildren.has(slot.id)) return { ok: false, code: 'writer_attached' }
      const lock = acquire(env.cfg.control)
      try {
        const current = readClosedVault({ ...env.cfg, key: env.cfg.key, scope: env.cfg.scope })
        if (current.epoch === '') return { ok: true, writerClosed: false }
        vault(env.cfg).switchAccess(false)
        return { ok: true, writerClosed: true }
      } finally { lock.release() }
    },
    issueGrant(overrides = {}) {
      return env.issueGrant(overrides)
    },
  })

  async function close() {
    if (closePromise) return closePromise
    closePromise = (async () => {
      closed = true
      pages.clear()
      for (const slot of env.scheduler.list(env.cfg.scope)) {
        if (['active', 'closing'].includes(slot.state)) {
          try { env.scheduler.stop(slot.id, 'host_disposed', 'fd.close.' + randomUUID()) } catch {}
        }
      }
      const children = [...env.activeChildren.values()]
      for (const child of children) { try { child.stop() } catch {} }
      await Promise.all(children.map((child) => child.done.catch(() => {})))
      env.close()
      try { db.close() } catch {}
    })()
    return closePromise
  }

  return {
    env, base: env.base, adapter, admin, close,
    get currentWriter() { return currentWriter },
    get lastWriter() { return lastWriter },
    get pages() { return pages },
    _db: db,
  }
}

export function openFrontFixture({ context, restoreBase, options = {} }) {
  if (!context || context.bundled) throw Error('isolated fixture only')
  const baseRoot = context.storage.dir
  fs.mkdirSync(baseRoot, { recursive: true })
  let base
  if (restoreBase !== undefined) {
    base = path.resolve(restoreBase)
    // 授权绑定了保存时的绝对路径。只接受同一目录的大小写差异，沿用原拼写。
    const parent = path.dirname(base)
    const root = path.resolve(baseRoot)
    if (parent !== root && (path.relative(root, parent) !== '' ||
        fs.realpathSync.native(parent) !== fs.realpathSync.native(root))) {
      throw Object.assign(Error('invalid fixture restore root'), { code: 'DESK_ROOT_MISMATCH' })
    }
    if (!/^front-fixture-[A-Za-z0-9_-]+$/.test(path.basename(base)) ||
        !fs.lstatSync(base).isDirectory() || fs.lstatSync(base).isSymbolicLink()) {
      throw Error('invalid fixture restore root')
    }
  } else {
    base = fs.mkdtempSync(path.join(baseRoot, 'front-fixture-'))
  }
  const env = createHostEnvironment({ base })
  let fixture
  try {
    fixture = createInteractiveFixture({ env, options })
  } catch (error) {
    try { env.close() } catch {}
    throw error
  }
  let ticks = 0
  // 启动清理未确认时 createInteractiveFixture 会抛错并关闭 env；墙钟 timer 只能在它成功返回后注册。
  const timer = context.scheduler.every(20, () => {
    ticks += 1
    try { env.scheduler.tick() } catch {}
  }, { name: 'front-desk-real-wall-clock' })
  const originalClose = fixture.close
  let closed = false
  const api = {
    ...fixture,
    get ticks() { return ticks },
    close() {
      if (closed) return Promise.resolve()
      closed = true
      timer.stop()
      return originalClose()
    },
  }
  return api
}
