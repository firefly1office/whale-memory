// MCP 服务的回归：并着调用、几个客户端、放久了、搬过家、攒了很多稿之后，书桌还打得开。
// 只用虚构作品和全新临时目录，起真实的 stdio 子进程。
// usage: node mcp-regression-verify.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { makeTempRoot, removeRoot, sleep, waitFor } from './test-harness.mjs'
import { copyDirectory } from './install-candidate.mjs'
import { createMcpSession } from './mcp.mjs'
import { acquire } from './backend/lease.mjs'
import { vault } from './backend/core/vault.mjs'
import { createHostEnvironment } from './backend/host-environment.mjs'
import { createInteractiveFixture } from './interactive-host.mjs'

const entry = fileURLToPath(new URL('./mcp.mjs', import.meta.url))

function connect(data) {
  const child = spawn(process.execPath, [entry, '--data', data], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })
  const pending = new Map()
  let buffer = '', stderr = '', seq = 0, gone = false
  const exited = new Promise((resolve) => child.once('close', (code, signal) => {
    gone = true
    resolve({ code, signal })
    for (const settle of pending.values()) settle({ dead: true })
    pending.clear()
  }))
  child.stdin.on('error', () => {})
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
  child.stdout.setEncoding('utf8').on('data', (chunk) => {
    buffer += chunk
    for (let i; (i = buffer.indexOf('\n')) >= 0;) {
      const line = buffer.slice(0, i)
      buffer = buffer.slice(i + 1)
      if (!line.trim()) continue
      const message = JSON.parse(line)
      pending.get(message.id)?.(message)
      pending.delete(message.id)
    }
  })
  const request = (method, params) => new Promise((resolve) => {
    if (gone) { resolve({ dead: true }); return }
    const id = ++seq
    pending.set(id, resolve)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n')
  })
  const call = async (name, args = {}) => {
    const reply = await request('tools/call', { name, arguments: args })
    return reply.result?.structuredContent ?? reply
  }
  return {
    child, request, call, exited,
    get stderr() { return stderr },
    init: () => request('initialize', {
      protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'whale-desk-regression', version: '0' },
    }),
    // 约一段时间并等到开放。
    async reserve(ms = 8000, lead = 1000) {
      const { version } = await call('desk_status')
      const startMs = Date.now() + lead
      const set = await call('desk_time_set', { baseVersion: version, startMs, endMs: startMs + ms, operationId: 'reserve-' + startMs })
      return set.ok ? call('desk_wait', { timeoutMs: 5000 }) : set
    },
    async settled() {
      for (let i = 0; i < 150; i++) {
        const status = await call('desk_status')
        if (!['active', 'closing'].includes(status.state)) return status
        await sleep(100)
      }
      throw Error('desk did not settle')
    },
    async close() { child.stdin.end(); return exited },
    async kill() { child.kill(); return exited },
  }
}

// 每个用例一个新目录；收尾先等自己起的进程退干净，再删目录。
async function withDesk(fn) {
  const root = makeTempRoot('whale-desk-regression-')
  const clients = []
  try {
    return await fn({ root, open: (data = root) => { const client = connect(data); clients.push(client); return client } })
  } finally {
    await Promise.all(clients.map((client) => client.kill()))
    await sleep(200)
    removeRoot(root)
  }
}
const fixturesIn = (root) => fs.readdirSync(root).filter((name) => name.startsWith('front-fixture-'))

test('两个客户端同时第一次打开：只建一张书桌，存成功的作品重启后都在', () => withDesk(async ({ root, open }) => {
  const pair = [open(), open()]
  const up = await Promise.all(pair.map((client) => client.init()))
  const alive = pair.filter((_, i) => up[i].result)
  assert.ok(alive.length >= 1)
  const saved = []
  for (const [i, client] of alive.entries()) {
    assert.equal((await client.reserve()).state, 'offered')
    const title = '客户端 ' + i + ' 写的'
    const made = await client.call('desk_workspace_create', { title, text: '虚构', operationId: 'create-000' + i })
    if (made.ok) saved.push(title)
  }
  assert.ok(saved.length >= 1)
  await Promise.all(pair.map((client) => client.close()))
  assert.equal(fixturesIn(root).length, 1)
  // 同样的 JSON 直接覆盖也会截断文件，不能只比较内容。
  const pointer = path.join(root, 'current.json')
  fs.utimesSync(pointer, 1_600_000_000, 1_600_000_000)
  const before = fs.statSync(pointer).mtimeMs
  const again = open()
  await again.init()
  assert.equal(fs.statSync(pointer).mtimeMs, before)
  assert.equal((await again.reserve()).state, 'offered')
  const { items } = await again.call('desk_workspace_list')
  assert.deepEqual(items.map((item) => item.title).sort(), saved.sort())
  assert.equal('otherDesks' in await again.call('desk_status'), false)
}))

test('指针没指到的书桌：stderr 和 desk_status 报数和目录名，不合并、不删', () => withDesk(async ({ root, open }) => {
  const first = open()
  await first.init()
  await first.close()
  // 旧版两个客户端同时首启会留下这样的第二张。
  const [kept] = fixturesIn(root)
  copyDirectory(path.join(root, kept), path.join(root, 'front-fixture-left01'))
  const client = open()
  await client.init()
  const status = await client.call('desk_status')
  assert.equal(status.otherDesks.count, 1)
  assert.deepEqual(status.otherDesks.directories, ['front-fixture-left01'])
  assert.match(client.stderr, /front-fixture-left01/)
  assert.equal(JSON.stringify(status).includes(JSON.stringify(root).slice(1, -1)), false)
  await client.close()
  assert.deepEqual(fixturesIn(root).sort(), [kept, 'front-fixture-left01'].sort())
}))

test('列作品和核验并着调：书桌照常开着，不会变成未决', () => withDesk(async ({ open }) => {
  const client = open()
  await client.init()
  assert.equal((await client.reserve()).state, 'offered')
  const listing = client.call('desk_workspace_list')
  // 是抢锁的先后问题：写者起来要一两百毫秒，这段时间里接连核验，总有一次撞上。
  const verifying = []
  for (let i = 0; i < 20; i++) {
    verifying.push(client.call('desk_verify'))
    await sleep(15)
  }
  const list = await listing
  for (const { verdict } of await Promise.all(verifying)) assert.ok(['match', 'indeterminate'].includes(verdict))
  const { state, reason, scopeUnresolved } = await client.call('desk_status')
  assert.deepEqual({ list, state, reason, scopeUnresolved },
    { list: { ok: true, items: [] }, state: 'active', reason: null, scopeUnresolved: false })
}))

// 直接开会话，才能从外面占住写者锁或注入故障。
async function withSession(fn) {
  const root = makeTempRoot('whale-desk-regression-')
  let session
  try {
    session = await createMcpSession(root)
    const plan = () => session.fixture.admin.plan()
    let n = 0
    const reserve = async (ms = 8000) => {
      const startMs = Date.now() + 600 // 慢的机器上，写一次盘就要一两百毫秒；约得太近，等处理到它，时间已经过了
      const set = await session.invoke('time_set', { baseVersion: plan().version, startMs, endMs: startMs + ms, operationId: 'session-reserve-' + (++n) })
      assert.equal(set.ok, true, JSON.stringify(set))
      await waitFor(() => plan().state === 'offered')
    }
    return await fn({ root, session, plan, reserve })
  } finally {
    await session?.close()
    removeRoot(root)
  }
}

test('写者没拿到锁、作品库还没打开就退出：这次记 closed，还能再约再写', () => withSession(async ({ session, plan, reserve }) => {
  await reserve()
  const lock = acquire(session.fixture.env.cfg.control)
  try { assert.equal((await session.invoke('workspace_list', {})).code, 'storage_error') } finally { lock.release() }
  await waitFor(() => !['active', 'closing'].includes(plan().state))
  assert.deepEqual([plan().state, plan().reason, plan().canSchedule], ['closed', 'not_opened', true])
  await reserve()
  assert.equal((await session.invoke('workspace_create', { title: '虚构', text: '一句', operationId: 'after-lock-1' })).ok, true)
}))

test('作品库打开以后写者没了、关库失败：仍然是未决', async () => {
  for (const [name, act] of [
    ['process_lost', (admin) => admin.killChild()],
    ['unresolved', (admin) => admin.stopSlot(admin.state().planRow.slot_ref)],
  ]) {
    await withSession(async ({ session, plan, reserve }) => {
      const { admin } = session.fixture
      if (name === 'unresolved') admin.setNextWriterFault('close_error')
      await reserve()
      assert.equal((await session.invoke('workspace_list', {})).ok, true)
      act(admin)
      await waitFor(() => !['active', 'closing'].includes(plan().state))
      assert.deepEqual([plan().state, plan().reason, plan().canSchedule], ['unresolved', name, false])
    })
  }
})

// 直接铺成攒了很多稿之后的样子。每件作品最多 1000 版，日常用得到这个量。
function seedWorks(cfg, count) {
  const store = vault(cfg)
  const epoch = store.switchAccess(true)
  store.access(epoch, 'stage', ({ state }) => {
    for (let i = 0; i < count; i++) {
      state.items['it_' + i.toString(16).padStart(16, '0')] = {
        title: '稿 ' + i, status: 'active', version: 1, seq: state.nextSeq++,
        versions: [{ revision: 1, text: '字'.repeat(5461), operationId: 'seed-' + String(i).padStart(8, '0') }],
      }
    }
    return { result: { ok: true }, dirty: true }
  })
  store.switchAccess(false)
}

test('稿子攒多了，约的时间自然走完：正常合上，下次还能约', () => withSession(async ({ session, plan, reserve }) => {
  seedWorks(session.fixture.env.cfg, 900) // 约 14 MB
  await reserve(4000)
  assert.equal((await session.invoke('workspace_list', {})).items?.length, 900)
  await waitFor(() => !['active', 'closing'].includes(plan().state), { timeoutMs: 30_000 })
  assert.deepEqual([plan().state, plan().reason, plan().canSchedule], ['closed', 'closed', true])
}))

test('写者已经报了正常结束，后面补的一刀不改判', () => withSession(async ({ session, plan, reserve }) => {
  await reserve()
  assert.equal((await session.invoke('workspace_list', {})).ok, true)
  const [writer] = session.fixture.env.activeChildren.values()
  session.fixture.admin.stopSlot(writer.slotRef)
  while (!writer.state.end) await new Promise(setImmediate)
  writer.kill()
  await waitFor(() => plan().state !== 'closing')
  assert.deepEqual([plan().state, plan().canSchedule], ['closed', true])
}))

test('写者还没收到任何动作就没了：作品库没打开过，记 closed', () => withSession(async ({ session, plan, reserve }) => {
  await reserve()
  const listing = session.invoke('workspace_list', {})
  const { activeChildren } = session.fixture.env
  while (!activeChildren.size) await new Promise(setImmediate)
  for (const writer of activeChildren.values()) writer.kill()
  assert.equal((await listing).code, 'storage_error')
  await waitFor(() => plan().state !== 'active')
  assert.deepEqual([plan().state, plan().reason, plan().canSchedule], ['closed', 'not_opened', true])
}))

// 授权：一次 7 天、开放 200 次。到期和用完由 MCP 续，撤回的不续。
const realNow = Date.now
const DAY = 86_400_000
const bookAt = (session, id, fromNow = 3600_000) => session.invoke('time_set', {
  startMs: Date.now() + fromNow, endMs: Date.now() + fromNow + 1800_000,
  baseVersion: session.fixture.admin.plan().version, operationId: id,
})
const grantRefOf = (session) => session.fixture.admin.state().planRow.grant_ref

test('装好第 8 天：重启后还能约，以前的作品还在', async () => {
  const root = makeTempRoot('whale-desk-regression-')
  let session
  try {
    session = await createMcpSession(root)
    seedWorks(session.fixture.env.cfg, 1)
    const firstGrant = grantRefOf(session)
    await session.close()
    Date.now = () => realNow() + 8 * DAY
    session = await createMcpSession(root)
    assert.equal(session.fixture.admin.plan().canSchedule, true)
    assert.notEqual(grantRefOf(session), firstGrant)
    const booked = await bookAt(session, 'day-eight-1', 1000)
    assert.equal(booked.ok, true, JSON.stringify(booked))
    await waitFor(() => session.fixture.admin.plan().state === 'offered')
    assert.deepEqual((await session.invoke('workspace_list', {})).items.map((item) => item.title), ['稿 0'])
    // 没到期就不换。
    const secondGrant = grantRefOf(session)
    await session.close()
    session = await createMcpSession(root)
    assert.equal(grantRefOf(session), secondGrant)
    // 电脑时间曾经走快、后来校准回来：新授权的起点在将来，也算不在有效期内。
    await session.close()
    Date.now = realNow
    session = await createMcpSession(root)
    assert.equal((await bookAt(session, 'clock-back-1')).ok, true)
  } finally {
    Date.now = realNow
    await session?.close()
    removeRoot(root)
  }
})

test('撤回的授权不续：没到期、到期以后、重启以后都约不了，canSchedule 说 false', async () => {
  const root = makeTempRoot('whale-desk-regression-')
  let session
  try {
    session = await createMcpSession(root)
    const grantRef = grantRefOf(session)
    session.fixture.admin.stopGrant(grantRef)
    assert.equal(session.fixture.admin.plan().canSchedule, false)
    assert.equal((await bookAt(session, 'revoked-now-1')).code, 'forbidden')
    await session.close()
    for (const days of [0, 8]) {
      Date.now = () => realNow() + days * DAY
      session = await createMcpSession(root)
      assert.equal(session.fixture.admin.plan().canSchedule, false)
      assert.equal((await bookAt(session, 'revoked-day-' + days)).code, 'forbidden')
      assert.equal(grantRefOf(session), grantRef)
      assert.equal(session.fixture.env.registry.size(), 1)
      await session.close()
    }
  } finally {
    Date.now = realNow
    await session?.close()
    removeRoot(root)
  }
})

// 授权短一点、次数少一点，才能在同一次运行里等到它到期、用完。
async function withFixture(options, fn) {
  const base = makeTempRoot('whale-desk-regression-')
  const env = createHostEnvironment({ base })
  const fixture = createInteractiveFixture({ env, options })
  const timer = setInterval(() => env.scheduler.tick(), 20)
  const { handle } = await fixture.adapter.attach()
  const session = { fixture, invoke: (name, args) => fixture.adapter.invoke(handle, name, args) }
  try { return await fn(session, () => fixture.admin.plan()) } finally {
    clearInterval(timer)
    await fixture.close()
    removeRoot(base)
  }
}

for (const renewGrant of [true, false]) {
  test(`一直开着、授权半路到期：${renewGrant ? '开了续签就能接着约' : '没开续签照旧拒绝，canSchedule 说 false'}`, () =>
    withFixture({ grantWindowMs: 4000, renewGrant }, async (session, plan) => {
      const grantRef = grantRefOf(session)
      await sleep(4100)
      assert.equal(plan().canSchedule, renewGrant)
      const booked = await session.invoke('time_set', { baseVersion: 0, startMs: Date.now() + 2500, endMs: Date.now() + 3500, operationId: 'expired-01' })
      assert.equal(booked.code, renewGrant ? undefined : 'outside_window')
      assert.equal(grantRefOf(session) !== grantRef, renewGrant)
    }))

  test(`开放次数用完：${renewGrant ? '开了续签就能接着约' : '没开续签照旧拒绝，canSchedule 说 false'}`, () =>
    withFixture({ maxOpportunities: 1, renewGrant }, async (session, plan) => {
      assert.equal((await session.invoke('time_set', { baseVersion: 0, startMs: Date.now() + 1000, endMs: Date.now() + 60_000, operationId: 'quota-0001' })).ok, true)
      await waitFor(() => plan().state === 'offered')
      assert.equal((await session.invoke('time_cancel', { baseVersion: 1, operationId: 'quota-0002' })).ok, true)
      assert.equal(plan().canSchedule, renewGrant)
      const booked = await bookAt(session, 'quota-0003')
      assert.equal(booked.code, renewGrant ? undefined : 'quota')
    }))
}

test('要约的时间落在到期之后就先续；一次续签盖不住的（7 天以后）照旧拒绝，也不白换授权', () =>
  withFixture({ grantWindowMs: 60_000, renewGrant: true }, async (session) => {
    const grantRef = grantRefOf(session)
    const at = (start, ms, id) => session.invoke('time_set', {
      baseVersion: session.fixture.admin.plan().version, startMs: Date.now() + start, endMs: Date.now() + start + ms, operationId: id,
    })
    assert.equal((await at(3600_000, 1000, 'too-far-001')).code, 'outside_window')
    assert.equal(grantRefOf(session), grantRef)
    await sleep(1200)
    assert.equal((await at(58_000, 1500, 'past-end-001')).ok, true)
    assert.notEqual(grantRefOf(session), grantRef)
  }))
