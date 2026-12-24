// 阶段 A 施工：隔离装配与测试驱动。
// 只使用系统临时目录、合成身份、虚构作品和合成模型脚本；不接真实模型、宿主或正式配置。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fork } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { randomBytes, randomUUID } from 'node:crypto'
import { vault } from './core/vault.mjs'
import { provisionLease, acquire } from './lease.mjs'
import { privateDesk } from './desk.mjs'
import { Scheduler } from './scheduler.mjs'
import { createGrantRegistry, createEntryAuthority, environmentDigest } from './grants.mjs'
import { entryA, toolsA, introA } from './entry-a.mjs'
import { digestJSON, sha256, stableStringify } from './contracts.mjs'
import { parseSynthetic } from './synthetic.mjs'
import { readClosedVault, snapshotTree, snapshotRelevantFiles, vaultFiles } from './read-only.mjs'

const PRIVATE_CHILD = fileURLToPath(new URL('./private-child.mjs', import.meta.url))
const VERIFIER_CHILD = fileURLToPath(new URL('./verifier-child.mjs', import.meta.url))
const WRITE_ACTIONS = ['workspace_create', 'workspace_save', 'workspace_set_status']

export function createEnvironment({ t0 = 1_950_000_000_000, scope = 'synthetic-stage-a-1' } = {}) {
  // 临时目录可能是链接，创建和清理都用同一个真实父目录。
  const base = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'stage-a-'))
  const cfg = {
    root: path.join(base, 'data'),
    control: path.join(base, 'trust'),
    replica: path.join(base, 'spare'),
    key: randomBytes(32),
    scope,
  }
  const v = vault(cfg)
  v.provision()
  provisionLease(cfg.control) // 作品写者互斥（独立于调度锁）
  const clock = { wall: t0, mono: 0 }
  const hooks = []
  const activeChildren = new Map()
  const registry = createGrantRegistry()
  const authority = createEntryAuthority()
  const grants = new Map()
  const evidenceDir = path.join(base, 'evidence')
  fs.mkdirSync(evidenceDir)
  const expectedEnvironment = digestJSON({
    root: cfg.root, control: cfg.control, replica: cfg.replica, keyGeneration: 'synthetic-key-gen-1',
  })
  const scheduler = new Scheduler({
    dir: path.join(base, 'sched'),
    grants: registry,
    authority,
    now: () => clock.wall,
    mono: () => clock.mono,
    onEvent: (e) => {
      // 受信控制器的停止接线：调度状态进入 closing/unresolved 时，向正在运行的私有子进程发停止信号。
      if ((e.state === 'closing' || e.state === 'unresolved') && activeChildren.has(e.slotId)) {
        try { activeChildren.get(e.slotId).stop() } catch {}
      }
      for (const h of hooks) { try { h(e) } catch {} }
    },
    expectedToolsDigest: digestJSON(toolsA),
    expectedEntryDigest: sha256(entryA()),
    expectedEnvironment,
  })
  const env = {
    base, cfg, clock, registry, authority, grants, scheduler, hooks, activeChildren,
    evidenceDir,
    harnessEvidence: path.join(evidenceDir, 'harness.jsonl'),
    opsEvidence: path.join(evidenceDir, 'ops.jsonl'),
    batchKey: randomBytes(32),
    toolsDigest: digestJSON(toolsA),
    entryDigest: sha256(entryA()),
    promptDigest: sha256(introA),
    expectedEnvironment,
    advance(ms) { clock.wall += ms; clock.mono += ms; return clock.wall },
    advanceTo(wall) { const d = wall - clock.wall; if (d > 0) { clock.wall += d; clock.mono += d } return clock.wall },
    now() { return clock.wall },
    issueGrant(overrides = {}) {
      const record = {
        scope: cfg.scope,
        subject: 'synthetic-subject-1',
        authGeneration: overrides.authGeneration ?? 'auth-1',
        environment: { ...cfg, key: undefined, keyGeneration: 'synthetic-key-gen-1' },
        window: { from: clock.wall, until: clock.wall + 7 * 24 * 3600_000 },
        maxOpportunities: 200,
        route: {
          id: 'synthetic-route-1', provider: 'local-synthetic', model: 'fixture',
          kind: 'synthetic', toolsDigest: digestJSON(toolsA), entryDigest: sha256(entryA()),
          promptDigest: sha256(introA),
        },
        budget: { maxRounds: 8, maxActions: 8, maxWallMs: 60_000 },
        disclosureVersion: 'synthetic-d1',
        ...overrides,
      }
      record.environment = overrides.environment ?? { root: cfg.root, control: cfg.control, replica: cfg.replica, keyGeneration: 'synthetic-key-gen-1' }
      const ref = registry.issue(record)
      grants.set(ref, registry.get(ref))
      return ref
    },
    close() {
      try { env.scheduler.close() } catch {}
      try { if (scheduler !== env.scheduler) scheduler.close() } catch {}
      if (path.dirname(base) === fs.realpathSync(os.tmpdir()) &&
          path.basename(base).startsWith('stage-a-') && !fs.lstatSync(base).isSymbolicLink()) {
        fs.rmSync(base, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 })
      }
    },
  }
  return env
}

export function grantOf(env, grantRef) { return env.grants.get(grantRef) ?? env.registry.get(grantRef) }

export function reopenScheduler(env) {
  try { env.scheduler.close() } catch {}
  env.scheduler = new Scheduler({
    dir: path.join(env.base, 'sched'),
    grants: env.registry,
    authority: env.authority,
    now: () => env.clock.wall,
    mono: () => env.clock.mono,
    onEvent: (e) => {
      if ((e.state === 'closing' || e.state === 'unresolved') && env.activeChildren.has(e.slotId)) {
        try { env.activeChildren.get(e.slotId).stop() } catch {}
      }
      for (const h of env.hooks) { try { h(e) } catch {} }
    },
    expectedToolsDigest: env.toolsDigest,
    expectedEntryDigest: env.entryDigest,
    expectedEnvironment: env.expectedEnvironment,
  })
  return env.scheduler
}

// 测试夹具：直接用同一加密库预置作品（不经过调度），用于目录/历史/空白等正向场景。
export function seedItems(env, items) {
  const lock = acquire(env.cfg.control)
  const v = vault(env.cfg)
  const epoch = v.switchAccess(true)
  const token = Object.freeze({})
  const port = privateDesk({ ...env.cfg, epoch, authorize: (t) => t === token }).opportunity(token)
  const out = []
  return (async () => {
    try {
      for (const it of items) {
        const res = await port.invoke('workspace_create', { title: it.title, text: it.text })
        if (!res.ok) throw Error('seed create failed: ' + res.code)
        out.push(res.itemId)
      }
      return out
    } finally {
      try { port.revoke() } catch {}
      try { v.switchAccess(false) } catch {}
      lock.release()
    }
  })()
}

// 测试夹具：制造一份待确认稿后关闭（模拟旧进程只完成暂存就失联）。
export function stageOnlyWrite(env, { action = 'workspace_create', args, readItemId = null }) {
  const lock = acquire(env.cfg.control)
  const v = vault(env.cfg)
  const epoch = v.switchAccess(true)
  const token = Object.freeze({})
  const port = privateDesk({
    ...env.cfg, epoch, authorize: (t) => t === token, onStaged: async () => false,
  }).opportunity(token)
  return (async () => {
    try {
      if (readItemId) await port.invoke('workspace_read', { itemId: readItemId })
      const p = port.prepare(action, args)
      const res = await p.run()
      return { operationId: p.operationId, res }
    } finally {
      try { port.revoke() } catch {}
      try { v.switchAccess(false) } catch {}
      lock.release()
    }
  })()
}

export function scheduleSlot(env, grantRef, window, requestKey = 'req-' + randomUUID()) {
  env.advanceTo(Math.max(env.now(), window.from - 1000))
  const res = env.scheduler.schedule(grantRef, window, requestKey)
  if (!res.ok) throw Error('schedule failed: ' + res.code)
  return res.slotRef
}

export function offerSlot(env, slotRef) {
  const slot = env.scheduler.get(slotRef)
  if (!slot) throw Error('slot missing')
  if (env.now() < slot.starts) env.advanceTo(slot.starts)
  const res = env.scheduler.offer(slotRef, slot.seq)
  return res
}

export function issueProof(env, slotRef, overrides = {}) {
  const slot = env.scheduler.get(slotRef)
  if (!slot) throw Error('slot missing')
  const grant = grantOf(env, slot.grant_ref)
  return env.authority.issue({
    scope: env.cfg.scope,
    environment: environmentDigest(grant),
    slotId: slot.id,
    generation: slot.generation,
    subject: grant.subject,
    turnId: overrides.turnId ?? 'synthetic-turn-1',
    notBefore: overrides.notBefore ?? slot.starts,
    notAfter: overrides.notAfter ?? slot.ends,
    nonce: overrides.nonce,
  })
}

export function enterSlot(env, slotRef, proof = null, overrides = {}) {
  if (!proof) proof = issueProof(env, slotRef, overrides)
  const slot = env.scheduler.get(slotRef)
  const res = env.scheduler.enter(slotRef, proof)
  return { res, proof }
}

export function snapshotState(env) {
  return snapshotValue(env).state
}

export function snapshotValue(env) {
  const got = readClosedVault({ ...env.cfg, key: env.cfg.key, scope: env.cfg.scope })
  if (got.epoch !== '') throw Error('vault not closed for snapshot')
  return got.value
}

export function startPrivateChild(env, {
  slotRef, runId, script, fault, onWaiting = () => {}, timeoutMs = 30_000, evidenceFile = env.opsEvidence,
}) {
  const slot = env.scheduler.get(slotRef)
  if (!slot || slot.state !== 'active') throw Error('slot not active')
  if (slot.run_id !== runId) throw Error('run mismatch')
  if (env.activeChildren.has(slot.id)) throw Error('run already tracked')
  const claim = env.scheduler.claimRun(slotRef, runId)
  if (!claim.ok) throw Error('run claim rejected: ' + claim.code)
  const grant = grantOf(env, slot.grant_ref)
  const child = fork(PRIVATE_CHILD, [], {
    execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true,
    env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, TEMP: os.tmpdir(), TMP: os.tmpdir() },
  })
  const state = { effects: [], messages: [], end: null, killed: false, waitingCount: 0 }
  let doneResolve
  const done = new Promise((resolve) => { doneResolve = resolve })
  const api = {
    child, state, done,
    send(m) { try { if (child.connected) child.send(m) } catch {} },
    stop() { api.send({ type: 'stop' }) },
    letter() { api.send({ type: 'letter' }) },
    kill() { state.killed = true; try { child.kill() } catch {} },
  }
  let settled = false
  let deadlineKill = null
  const timer = setTimeout(() => { api.kill() }, timeoutMs)
  const deadlineTimer = setTimeout(() => {
    api.stop()
    deadlineKill = setTimeout(() => { api.kill() }, 250)
  }, Math.max(0, slot.deadline - env.now()))
  child.on('message', (m) => {
    if (!m || typeof m !== 'object') return
    state.messages.push(m)
    if (m.type === 'effect') state.effects.push(m)
    if (m.type === 'end') state.end = m
    if (m.type === 'waiting') { state.waitingCount += 1; try { onWaiting(api, m) } catch {} }
  })
  child.on('error', () => {})
  child.on('exit', (code, signal) => {
    clearTimeout(timer)
    clearTimeout(deadlineTimer)
    if (deadlineKill) clearTimeout(deadlineKill)
    if (settled) return
    // IPC 消息可能晚于 exit 事件到达；等一拍再按最终状态结算。
    setTimeout(() => {
      if (settled) return
      settled = true
      const end = state.end
      let outcome, reason
      if (!end || state.killed) { outcome = 'unresolved'; reason = 'process_lost' }
      else if (['unresolved', 'unresolved_blocked', 'error'].includes(end.finish)) { outcome = 'unresolved'; reason = end.finish }
      else { outcome = 'closed'; reason = end.finish }
      let fin = null
      try { fin = env.scheduler.finish(runId, outcome, reason) } catch {}
      if (env.activeChildren.get(slot.id) === api) env.activeChildren.delete(slot.id)
      doneResolve({ end, effects: state.effects, exitCode: code, signal: signal ?? null, killed: state.killed, finish: fin })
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
    script, evidenceFile,
    trustDir: env.trustDir ?? null,
    schedulerFile: env.trustDir ? path.join(env.base, 'sched', 'slots.sqlite') : null,
    batchKeyBase64: env.batchKey.toString('base64'),
    clockOffset: env.clock.wall - Date.now(),
    fault: fault ?? null,
  })
  return api
}

export async function runOpportunity(env, {
  grantRef, window, script, requestKey, fault, proofOverrides, onWaiting, timeoutMs, evidenceFile,
}) {
  const slotRef = scheduleSlot(env, grantRef, window, requestKey ?? 'req-' + randomUUID())
  const offer = offerSlot(env, slotRef)
  if (offer.result !== 'offered') throw Error('offer failed: ' + JSON.stringify(offer))
  const { res, proof } = enterSlot(env, slotRef, null, proofOverrides)
  if (res.result !== 'accepted') return { slotRef, offer, enter: res, proof, notEntered: true }
  const afterEnter = env.scheduler.get(slotRef)
  if (!afterEnter || afterEnter.state !== 'active') {
    // 进入后、运行前已被撤销（例如 entered 事件回调里 stop）：不得启动模型回调。
    if (afterEnter && afterEnter.state === 'closing') {
      try { env.scheduler.finish(res.runId, 'closed', afterEnter.reason ?? 'stopped') } catch {}
    }
    return { slotRef, offer, enter: res, proof, skipped: true, state: afterEnter?.state, reason: afterEnter?.reason }
  }
  const before = snapshotStateBefore(env)
  const run = startPrivateChild(env, {
    slotRef, runId: res.runId, script, fault, onWaiting, timeoutMs, evidenceFile,
  })
  const finished = await run.done
  return { slotRef, offer, enter: res, proof, before, run: finished, runApi: run }
}

// 机会前状态：在 enter 之后写者尚未打开时读取；enter 不写作品库，epoch 尚未创建。
export function snapshotStateBefore(env) {
  return snapshotState(env)
}

function verifierFallback(reason, opCount) {
  const n = Number.isSafeInteger(opCount) && opCount > 0 ? opCount : 0
  return {
    verdict: 'indeterminate', reasons: [reason],
    categories: new Array(n).fill('still_unknown'),
    counts: { confirmed: 0, staged: 0, discarded: 0, absent: 0, still_unknown: n },
    filesStable: false, operations: n,
  }
}

// 直接向核验子进程发任意句柄；供 verify 与未知计数反例使用。
export function invokeVerifier(handle, { timeoutMs = 20_000, verifierScript = VERIFIER_CHILD } = {}) {
  const n = Array.isArray(handle?.operations) ? handle.operations.length : 0
  return new Promise((resolve) => {
    const child = fork(verifierScript, [], { execArgv: [], stdio: ['ignore', 'ignore', 'ignore', 'ipc'], windowsHide: true })
    let settled = false
    const timer = setTimeout(() => {
      try { child.kill() } catch {}
      if (!settled) { settled = true; resolve(verifierFallback('timeout', n)) }
    }, timeoutMs)
    child.on('message', (m) => { if (!settled) { settled = true; clearTimeout(timer); resolve(m) } })
    child.on('exit', () => {
      if (settled) return
      setTimeout(() => {
        if (!settled) { settled = true; clearTimeout(timer); resolve(verifierFallback('verifier_exit', n)) }
      }, 100)
    })
    child.on('error', () => {})
    try { child.send(handle) } catch { if (!settled) { settled = true; clearTimeout(timer); resolve(verifierFallback('verifier_exit', n)) } }
  })
}

export async function verify(env, { before, operations, timeoutMs, verifierScript }) {
  let lock
  try { lock = acquire(env.cfg.control) } catch {
    return { ...verifierFallback('writer_locked', operations?.length ?? 0), treeStable: false }
  }
  try {
    const treeBefore = snapshotTree(env.base, { exclude: ['evidence'] })
    const childTreeBefore = snapshotTree(env.base)
    const result = await invokeVerifier({
      paths: env.cfg, keyBase64: env.cfg.key.toString('base64'), scope: env.cfg.scope,
      before, operations,
    }, { timeoutMs, verifierScript })
    const treeAfter = snapshotTree(env.base, { exclude: ['evidence'] })
    const childTreeAfter = snapshotTree(env.base)
    return {
      ...result,
      treeStable: JSON.stringify(treeBefore) === JSON.stringify(treeAfter) && JSON.stringify(childTreeBefore) === JSON.stringify(childTreeAfter),
    }
  } finally { lock.release() }
}

export function buildOperations(env, script, effects, { includeUnconfirmed = false } = {}) {
  const parsedById = new Map()
  for (const item of script) {
    const p = parseSynthetic(item)
    if (p.kind === 'call' && !parsedById.has(p.id)) parsedById.set(p.id, p)
  }
  const ops = []
  for (const e of effects) {
    if (!WRITE_ACTIONS.includes(e.action)) continue
    if (!e.operationId) continue
    if (!e.ok && !includeUnconfirmed) continue
    const p = parsedById.get(e.id)
    if (!p) continue
    if (e.action === 'workspace_create') {
      ops.push({
        operationId: e.operationId, kind: 'workspace_create', itemId: e.itemId ?? null,
        args: { title: p.args.title, text: p.args.text },
      })
    } else if (e.action === 'workspace_save') {
      ops.push({
        operationId: e.operationId, kind: 'workspace_save',
        args: {
          itemId: e.itemId, baseVersion: e.baseVersion, baseRevision: e.baseRevision,
          text: p.args.text,
        },
      })
    } else if (e.action === 'workspace_set_status') {
      ops.push({
        operationId: e.operationId, kind: 'workspace_set_status',
        args: { itemId: e.itemId, baseVersion: e.baseVersion, status: p.args.status },
      })
    }
  }
  return ops
}

export function classify(script, effects, before, end) {
  const scriptItems = script.map((item) => ({ item, parsed: parseSynthetic(item) }))
  const decisionIndex = new Map()
  scriptItems.forEach((x, i) => {
    if (x.parsed.kind === 'call' && !decisionIndex.has(x.parsed.id)) decisionIndex.set(x.parsed.id, i)
  })
  const deliveredRead = (decisionId) => {
    const i = decisionIndex.get(decisionId)
    if (i === undefined) return false
    for (let j = i + 1; j < scriptItems.length; j++) {
      const p = scriptItems[j].parsed
      if (p.kind === 'wait') continue
      if (p.kind === 'send_fail') return false
      return true
    }
    return false
  }
  const labels = new Set()
  const perEffect = []
  const beforeItems = before?.items ?? {}
  for (const e of effects) {
    let label = null
    if (e.ok) {
      if (e.action === 'workspace_list') label = 'listed'
      else if (e.action === 'workspace_read') {
        if (!deliveredRead(e.id)) label = 'read_not_delivered'
        else label = e.explicit ? 'historical_read' : 'retrieved'
      } else if (e.action === 'workspace_create') label = 'created'
      else if (e.action === 'workspace_save') {
        if (e.unchanged) label = 'unchanged'
        else label = Object.hasOwn(beforeItems, e.itemId) ? 'continued_existing' : 'revised_new'
      } else if (e.action === 'workspace_set_status') label = 'status_changed'
    } else if (e.code === 'commit_unknown') label = 'commit_unknown'
    else label = 'rejected'
    if (label) labels.add(label)
    perEffect.push({ id: e.id, action: e.action, ok: e.ok, code: e.code ?? null, label, itemId: e.itemId ?? null, revision: e.revision ?? null, version: e.version ?? null, status: e.status ?? null })
  }
  const finish = end?.finish ?? 'unknown'
  if (['timeout', 'truncated', 'no_response', 'send_failed', 'invalid_output', 'error', 'budget_exceeded', 'deadline', 'stopped'].includes(finish)) labels.add('turn_failed')
  if (finish === 'unhandled_text') labels.add('unhandled_text')
  if (finish === 'unresolved') labels.add('commit_unknown')
  if (finish === 'unresolved_blocked') labels.add('unresolved_blocked')
  if (finish === 'ended' && effects.length === 0) labels.add('noop')
  const nonList = [...labels].filter((x) => !['listed', 'list_only', 'turn_failed'].includes(x))
  if (labels.has('listed') && nonList.length === 0) labels.add('list_only')
  return { labels: [...labels], perEffect }
}

export function schedulerLabels(slot, enterResult = null) {
  const labels = new Set()
  if (!slot) return []
  if (slot.state === 'declined') labels.add('declined')
  if (slot.state === 'not_entered') labels.add('not_entered')
  if (slot.state === 'unresolved' && slot.reason === 'process_lost') labels.add('scheduler_failed')
  if (slot.state === 'blocked') labels.add('scheduler_failed')
  if (enterResult && enterResult.result === 'denied' && ['window', 'validity'].includes(enterResult.reason)) {
    labels.add('enter_expired')
  }
  return [...labels]
}

export { randomUUID, snapshotRelevantFiles, vaultFiles, stableStringify }
