// Trusted direct channel of the gateway (createGateway().direct): synthetic vault, fictional works only.
// Run: node backend/test/gateway-direct.mjs
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { randomBytes } from 'node:crypto'
import { createEnvironment, stageOnlyWrite } from '../harness.mjs'
import { vault } from '../core/vault.mjs'
import { privateDesk } from '../desk.mjs'
import { acquire } from '../lease.mjs'
import { createEvidence } from '../evidence.mjs'
import { createGateway } from '../gateway.mjs'

let passed = 0
const failed = []
async function test(name, fn) {
  try { await fn(); passed++; process.stdout.write('PASS ' + name + '\n') }
  catch (e) { failed.push([name, e && e.message]); process.stdout.write('FAIL ' + name + ': ' + (e && e.message) + '\n') }
}

// Open the synthetic vault the way a writer child does and hand the gateway a desk port.
async function openGateway(env, { blocked = false } = {}) {
  const lock = acquire(env.cfg.control)
  const v = vault(env.cfg)
  const epoch = v.switchAccess(true)
  const token = Object.freeze({})
  const port = privateDesk({ ...env.cfg, epoch, authorize: (t) => t === token }).opportunity(token)
  const evidenceFile = path.join(path.dirname(env.cfg.root), 'evidence-direct', 'ops.jsonl')
  const evidence = createEvidence(evidenceFile)
  const effects = []
  const gateway = createGateway({ desk: port, evidence, batchKey: randomBytes(32), blocked, onEffect: (e) => effects.push(e) })
  const close = () => {
    try { evidence.close?.() } catch {}
    try { port.revoke() } catch {}
    try { v.switchAccess(false) } catch {}
    lock.release()
  }
  const evidenceLines = () => fs.readFileSync(evidenceFile, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l))
  return { gateway, effects, close, evidenceLines, evidenceFile }
}
const withGateway = async (fn, opts) => {
  const env = createEnvironment()
  const g = await openGateway(env, opts)
  try { return await fn(g, env) } finally { g.close(); env.close() }
}

await test('direct: empty list, create, read back', () => withGateway(async ({ gateway }) => {
  const list0 = await gateway.direct('d-1', 'list', {})
  assert.deepEqual(list0, { ok: true, items: [] })
  const created = await gateway.direct('d-2', 'create', { title: 'Tide notes', text: 'first line' })
  assert.equal(created.ok, true)
  assert.match(created.itemId, /^it_/)
  assert.equal(created.revision, 1)
  const read = await gateway.direct('d-3', 'read', { itemId: created.itemId })
  assert.equal(read.ok, true)
  assert.equal(read.text, 'first line')
  assert.equal(read.revision, 1)
  assert.equal(read.version, created.version)
}))

await test('direct: same decision id + same args replays; different args is operation_conflict', () => withGateway(async ({ gateway }) => {
  const a = await gateway.direct('d-1', 'create', { title: 'A', text: 'x' })
  const again = await gateway.direct('d-1', 'create', { title: 'A', text: 'x' })
  assert.deepEqual(again, a)
  const list = await gateway.direct('d-2', 'list', {})
  assert.equal(list.items.length, 1, 'replay must not create a second work')
  const other = await gateway.direct('d-1', 'create', { title: 'A', text: 'y' })
  assert.equal(other.ok, false)
  assert.equal(other.code, 'operation_conflict')
}))

await test('direct: save checks expected revision+version; stale expected is a conflict and keeps the text', () => withGateway(async ({ gateway }) => {
  const c = await gateway.direct('d-1', 'create', { title: 'B', text: 'v1' })
  const s1 = await gateway.direct('d-2', 'save', { itemId: c.itemId, text: 'v2', expected: { revision: c.revision, version: c.version } })
  assert.equal(s1.ok, true)
  assert.equal(s1.revision, 2)
  assert.equal(s1.unchanged, false)
  const stale = await gateway.direct('d-3', 'save', { itemId: c.itemId, text: 'from stale read', expected: { revision: c.revision, version: c.version } })
  assert.equal(stale.ok, false)
  assert.equal(stale.code, 'conflict')
  assert.equal(stale.headRevision, 2)
  const read = await gateway.direct('d-4', 'read', { itemId: c.itemId })
  assert.equal(read.text, 'v2')
}))

await test('direct: set_status bumps version only; saving a done work is inactive; resume works', () => withGateway(async ({ gateway }) => {
  const c = await gateway.direct('d-1', 'create', { title: 'C', text: 'body' })
  const done = await gateway.direct('d-2', 'set_status', { itemId: c.itemId, status: 'done', expected: { revision: c.revision, version: c.version } })
  assert.equal(done.ok, true)
  assert.equal(done.status, 'done')
  assert.equal(done.revision, c.revision)
  assert.equal(done.version, c.version + 1)
  const blockedSave = await gateway.direct('d-3', 'save', { itemId: c.itemId, text: 'edit after done', expected: { revision: done.revision, version: done.version } })
  assert.equal(blockedSave.code, 'inactive')
  const resumed = await gateway.direct('d-4', 'set_status', { itemId: c.itemId, status: 'active', expected: { revision: done.revision, version: done.version } })
  assert.equal(resumed.ok, true)
  assert.equal(resumed.status, 'active')
}))

await test('direct: explicit old revision can be read; head stays the same', () => withGateway(async ({ gateway }) => {
  const c = await gateway.direct('d-1', 'create', { title: 'D', text: 'old' })
  await gateway.direct('d-2', 'save', { itemId: c.itemId, text: 'new', expected: { revision: 1, version: c.version } })
  const old = await gateway.direct('d-3', 'read', { itemId: c.itemId, revision: 1 })
  assert.equal(old.ok, true)
  assert.equal(old.text, 'old')
  assert.equal(old.headRevision, 2)
}))

await test('direct: malformed arguments are rejected as invalid', () => withGateway(async ({ gateway }) => {
  const c = await gateway.direct('d-1', 'create', { title: 'E', text: 't' })
  const cases = [
    ['d-2', 'list', { extra: 1 }],
    ['d-3', 'read', { itemId: c.itemId, revision: 0 }],
    ['d-4', 'save', { itemId: c.itemId, text: 't2' }],
    ['d-5', 'save', { itemId: c.itemId, text: 't2', expected: { revision: 1 } }],
    ['d-6', 'save', { itemId: c.itemId, text: 't2', expected: { revision: 1, version: 1, extra: 1 } }],
    ['d-7', 'set_status', { itemId: c.itemId, status: 'deleted', expected: { revision: 1, version: 1 } }],
    ['d-8', 'shred', {}],
    ['', 'list', {}],
  ]
  for (const [id, action, args] of cases) {
    const r = await gateway.direct(id, action, args)
    assert.equal(r.ok, false, JSON.stringify([action, args]))
    assert.equal(r.code, 'invalid', JSON.stringify([action, args, r]))
  }
}))

await test('direct: a blocked gateway refuses everything with unresolved', () => withGateway(async ({ gateway }) => {
  const r = await gateway.direct('d-1', 'list', {})
  assert.equal(r.code, 'unresolved')
  const w = await gateway.direct('d-2', 'create', { title: 'F', text: 't' })
  assert.equal(w.code, 'unresolved')
}, { blocked: true }))

await test('direct: a pending staged draft makes the vault refuse new writes (unresolved)', async () => {
  const env = createEnvironment()
  try {
    await stageOnlyWrite(env, { action: 'workspace_create', args: { title: 'pending', text: 'staged only' } })
    const g = await openGateway(env)
    try {
      const r = await g.gateway.direct('d-1', 'create', { title: 'G', text: 'new' })
      assert.equal(r.ok, false)
      assert.equal(r.code, 'unresolved')
    } finally { g.close() }
  } finally { env.close() }
})

await test('direct: writes leave prepared/result evidence without the text; effects are reported', () => withGateway(async ({ gateway, effects, evidenceLines }) => {
  const c = await gateway.direct('d-1', 'create', { title: 'H', text: 'secret-body-canary' })
  await gateway.direct('d-2', 'save', { itemId: c.itemId, text: 'second-body-canary', expected: { revision: 1, version: c.version } })
  const ev = evidenceLines()
  const raw = JSON.stringify(ev)
  assert.ok(!raw.includes('secret-body-canary') && !raw.includes('second-body-canary'), 'evidence must not carry text')
  for (const id of ['d-1', 'd-2']) {
    assert.equal(ev.filter((e) => e.decisionId === id && e.type === 'prepared').length, 1, id + ' prepared once')
    const res = ev.filter((e) => e.decisionId === id && e.type === 'result')
    assert.equal(res.length, 1, id + ' one result')
    assert.equal(res[0].ok, true)
  }
  assert.ok(effects.some((e) => e.id === 'd-1' && e.action === 'direct_create' && e.ok === true))
  assert.ok(effects.some((e) => e.id === 'd-2' && e.action === 'direct_save' && e.revision === 2))
}))

process.stdout.write(`\n${passed} passed, ${failed.length} failed\n`)
if (failed.length) process.exitCode = 1
