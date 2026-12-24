// 留白书桌 · 前端正式接线隔离候选：交互式私有子进程。
// 新能力只在本目录：一次机会内逐条接收受信父进程转来的已映射动作。
// 授权、执行守卫、回合认领、截止、证据和作品库仍使用已签收阶段 A 后端，
// 后端文件在 backend/ 中按基线原样保存，本文件不修改它们。
import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'
import { vault } from './backend/core/vault.mjs'
import { privateDesk } from './backend/desk.mjs'
import { acquire } from './backend/lease.mjs'
import { createGateway } from './backend/gateway.mjs'
import { entryA, introA, toolsA } from './backend/entry-a.mjs'
import { createEvidence } from './backend/evidence.mjs'
import { createExecutionGuard } from './backend/execution-guard.mjs'
import { digestJSON, sha256 } from './backend/contracts.mjs'

const firstRequest = JSON.stringify({
  system: introA,
  tools: toolsA,
  messages: [{ role: 'user', content: '这里是一段空白的时间。' }],
})
const FIRST_SCREEN_DIGEST = sha256(firstRequest)
const TOOL_ORDER_DIGEST = digestJSON(toolsA.map((t) => t.name))

let stopped = false
let deadlineReached = false
let disconnectResolve = null
let dropArmed = false
let delayNextWriteMs = 0
// 从这一刻起作品库可能被动过。在这之前失败的（比如没拿到写者锁）什么都没写，
// 报 not_opened，由父进程按正常结束收；之后的失败一律 error，归未决。
let vaultTouched = false
const failedFinish = () => vaultTouched ? 'error' : 'not_opened'
const pending = []
let waitResolve = null
let pendingWait = null

function sendToParent(m, cb) {
  const done = cb || (() => {})
  try { if (process.connected) process.send(m, done); else done() } catch { done() }
}

function finishWith(out) {
  sendToParent({ type: 'end', firstScreenDigest: FIRST_SCREEN_DIGEST, toolOrderDigest: TOOL_ORDER_DIGEST,
    leaseSerializable: false, ...out }, () => { try { process.disconnect() } catch {}; process.exit(0) })
}

function wake() {
  if (waitResolve) { const r = waitResolve; waitResolve = null; r() }
}

process.on('disconnect', () => {
  stopped = true
  wake()
  if (disconnectResolve) { const r = disconnectResolve; disconnectResolve = null; r() }
})
process.on('message', (m) => {
  if (!m || typeof m !== 'object') return
  if (m.type === 'stop') { stopped = true; wake(); return }
  if (m.type === 'fault' && m.dropResultOnce === true) { dropArmed = true; return }
  if (m.type === 'delayNextWrite' && Number.isSafeInteger(m.ms) && m.ms >= 0) {
    delayNextWriteMs = m.ms
    return
  }
  if (m.type === 'act') { pending.push(m); wake() }
})
function waitForWork() {
  if (pending.length || stopped) return Promise.resolve()
  return new Promise((resolve) => { waitResolve = resolve })
}
async function nextCommand() {
  if (!pending.length) { await waitForWork() }
  return pending.shift() ?? null
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.once('message', (msg) => { run(msg).catch((e) => finishWith({ finish: failedFinish(), error: String((e && e.message) || e) })) })
}

async function run(config) {
  const cfg = { ...config.cfg, key: Buffer.from(config.cfg.keyBase64, 'base64') }
  const seed = config.seed
  const executionGuard = await createExecutionGuard(config)
  const expectedGrant = { scope: cfg.scope, slotId: seed.slotId, runId: seed.runId }
  const now = () => Date.now() + (config.clockOffset ?? 0)
  const evidence = createEvidence(config.evidenceFile)
  const batchKey = Buffer.from(config.batchKeyBase64, 'base64')
  const lease = Object.freeze({
    slotId: seed.slotId, generation: seed.generation, runId: seed.runId, scope: seed.scope,
    deadline: seed.deadline, route: seed.route, nonce: randomUUID(),
  })
  if (lease.scope !== cfg.scope) return finishWith({ finish: 'lease_mismatch' })
  if (lease.route?.kind !== 'synthetic') return finishWith({ finish: 'route_unsupported' })
  if (now() >= lease.deadline) return finishWith({ finish: 'lease_expired' })

  let lock = null
  let v = null
  let port = null
  let gateway = null
  let opened = false
  let blockedAtOpen = false
  let openedAt = null
  let closeError = null
  let currentEffect = null
  dropArmed = config.dropResultOnce === true
  const effects = []
  const wire = []
  let actions = 0
  let rounds = 0
  const budget = config.grant?.budget ?? {}
  const maxRounds = Number.isSafeInteger(budget.maxRounds) ? budget.maxRounds : 8
  const maxActions = Number.isSafeInteger(budget.maxActions) ? budget.maxActions : 8

  const closed = () => {
    gateway?.clearCreds()
    try { port?.revoke?.() } catch {}
    try { if (opened) v?.switchAccess(false) } catch (error) { closeError = String(error?.message ?? error) }
    try { lock?.release?.() } catch (error) { closeError ??= String(error?.message ?? error) }
    try { evidence.close() } catch (error) { closeError ??= String(error?.message ?? error) }
    try { executionGuard.close() } catch {}
  }

  let outcome = 'noop'
  let finishCode = 'closed'
  const deadlineTimer = setTimeout(() => {
    deadlineReached = true
    stopped = true
    wake()
  }, Math.max(0, lease.deadline - now()))

  try {
    async function openWorkspace() {
      if (opened) return
      lock = acquire(cfg.control)
      v = vault({
        ...cfg,
        fault: (phase) => {
          if (config.fault === 'close_error' && phase === 'close:before') throw Error('synthetic close failure')
        },
      })
      vaultTouched = true
      const epoch = v.switchAccess(true)
      opened = true
      const token = Object.freeze({})
      const desk = privateDesk({
        ...cfg, epoch,
        authorize: (t) => t === token,
        onStaged: config.fault === 'stage_only' ? async () => false : async () => true,
      })
      port = desk.opportunity(token)
      openedAt = now()
      let pendingIds = []
      try {
        const st = await port.staged()
        if (st && st.ok && Array.isArray(st.ids)) pendingIds = st.ids
      } catch {}
      if (pendingIds.length) blockedAtOpen = true
      gateway = createGateway({
        desk: port, evidence, batchKey, blocked: blockedAtOpen,
        onEffect: (effect) => {
          currentEffect = effect
          effects.push(effect)
          sendToParent({ type: 'effect', decisionId: effect.id, effect })
        },
      })
      sendToParent({ type: 'opened', pending: pendingIds.length > 0 })
    }

    sendToParent({ type: 'ready', pid: process.pid, deadline: lease.deadline })

    for (;;) {
      const cmd = await nextCommand()
      if (stopped || deadlineReached || now() >= lease.deadline) break
      if (!cmd) break
      if (cmd.action === 'noop') {
        wire.push({ id: cmd.id, action: 'noop', ok: true })
        sendToParent({ type: 'result', id: cmd.id, decisionId: cmd.decisionId, action: 'noop',
          result: { ok: true } })
        continue
      }
      if (!executionGuard.check(expectedGrant)) {
        sendToParent({ type: 'result', id: cmd.id, decisionId: cmd.decisionId, action: cmd.action,
          result: { ok: false, code: 'forbidden' } })
        finishCode = 'stopped'
        outcome = 'turn_failed'
        break
      }
      if (cmd.counted !== false) {
        if (rounds >= maxRounds || actions >= maxActions) {
          sendToParent({ type: 'result', id: cmd.id, decisionId: cmd.decisionId, action: cmd.action,
            result: { ok: false, code: 'budget' } })
          finishCode = 'budget_exceeded'
          outcome = 'turn_failed'
          break
        }
      }
      if (!opened) {
        const openedResult = await executionGuard.run(expectedGrant, async () => {
          await openWorkspace()
          return { ok: true }
        })
        if (!openedResult.ok) {
          sendToParent({ type: 'result', id: cmd.id, decisionId: cmd.decisionId, action: cmd.action,
            result: { ok: false, code: 'forbidden' } })
          finishCode = 'stopped'
          outcome = 'turn_failed'
          break
        }
      }
      if (blockedAtOpen) {
        const result = { ok: false, code: 'unresolved' }
        const effect = {
          id: cmd.decisionId, action: cmd.action, ok: false, code: 'unresolved',
          handle: null, itemId: null, operationId: null, revision: null, version: null,
          status: null, unchanged: null, baseVersion: null, baseRevision: null,
          explicit: null, listCount: null,
        }
        effects.push(effect)
        sendToParent({ type: 'effect', decisionId: effect.id, effect })
        currentEffect = effect
        sendToParent({ type: 'result', id: cmd.id, decisionId: cmd.decisionId, action: cmd.action, result })
        finishCode = 'unresolved_blocked'
        outcome = 'unresolved_blocked'
        break
      }
      if (cmd.deliver === true && gateway) gateway.deliver()
      currentEffect = null
      let result
      try {
        result = await executionGuard.run(expectedGrant, () => gateway.act(cmd.decisionId, cmd.action, cmd.args))
      } catch (error) {
        result = { ok: false, code: 'storage_error' }
        try { evidence.record({ type: 'error', id: cmd.decisionId, action: cmd.action, at: now() }) } catch {}
      }
      if (cmd.action === 'workspace_list' && result && result.ok && Array.isArray(result.items)) {
        // 只在本候选的受信私有进程内，把网关列表里的临时句柄配回真实 itemId；
        // 返回给页面的结果不含句柄。网关面向模型的说明与实现不因此改变。
        const known = gateway.knownItems()
        result = {
          ...result,
          items: result.items.map((item) => {
            const match = /^h(\d+)_(\d+)$/.exec(item.handle ?? '')
            const k = match ? known[Number(match[2]) - 1] : null
            return k && k.title === item.title && k.status === item.status
              ? { ...item, itemId: k.itemId } : item
          }),
        }
      }
      if (cmd.counted !== false) { rounds += 1; actions += 1 }
      wire.push({ id: cmd.id, action: cmd.action, ok: result.ok === true, code: result.ok ? null : result.code })
      if (delayNextWriteMs > 0 && ['workspace_create', 'workspace_save', 'workspace_set_status'].includes(cmd.action)) {
        const ms = delayNextWriteMs
        delayNextWriteMs = 0
        await new Promise((resolve) => setTimeout(resolve, ms))
      }
      if (dropArmed && ['workspace_create', 'workspace_save', 'workspace_set_status'].includes(cmd.action)) {
        // 合成故障：动作已执行，只丢弃本次写回执。原样重试同一决策号时由网关缓存返回。
        dropArmed = false
      } else {
        sendToParent({ type: 'result', id: cmd.id, decisionId: cmd.decisionId, action: cmd.action,
          result, effect: currentEffect })
      }
      if (result.code === 'commit_unknown' || result.code === 'storage_error') {
        finishCode = 'unresolved'
        outcome = 'commit_unknown'
        break
      }
      if (deadlineReached || now() >= lease.deadline) {
        finishCode = 'deadline'
        outcome = 'turn_failed'
        break
      }
      if (stopped) {
        finishCode = 'stopped'
        outcome = 'turn_failed'
        break
      }
    }
  } catch (e) {
    finishCode = failedFinish()
    outcome = 'turn_failed'
    sendToParent({ type: 'error', message: String((e && e.message) || e).slice(0, 200) })
  } finally {
    clearTimeout(deadlineTimer)
    closed()
    if (closeError) { finishCode = 'unresolved'; outcome = 'commit_unknown' }
  }
  finishWith({
    finish: finishCode, outcome, wire, effects, actionCount: actions, modelCalls: rounds,
    opened, openedAt, blockedAtOpen, stopped, leaseCreated: true, closeError,
    dropResultOnce: dropArmed,
  })
}
