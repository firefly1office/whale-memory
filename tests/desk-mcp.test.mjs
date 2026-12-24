import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { createInterface } from 'node:readline'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { tmpDir, safeRemove } from './_safety.mjs'

const entry = fileURLToPath(new URL('../packages/desk/mcp.mjs', import.meta.url))
const [major, minor] = process.versions.node.split('.').map(Number)
const deskTest = major > 22 || (major === 22 && minor >= 13) ? test : test.skip

const roots = []
test.after(() => {
  for (const root of roots) safeRemove(root, { maxRetries: 5, retryDelay: 100 })
})

function dataDir() {
  const root = tmpDir('whale-desk-')
  roots.push(root)
  return path.join(root, 'desk')
}

function connect(t, data) {
  const child = spawn(process.execPath, [entry, '--data', data], { windowsHide: true })
  const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]()
  let stderr = '', id = 0
  child.stderr.setEncoding('utf8').on('data', (chunk) => { stderr += chunk })
  child.stdin.on('error', () => {})
  const exited = new Promise((resolve) => child.once('close', resolve))
  t.after(async () => { child.kill(); await exited })
  async function request(method, params) {
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) + '\n')
    const line = await lines.next()
    if (line.done) { await exited; return null }
    return JSON.parse(line.value).result
  }
  return {
    get stderr() { return stderr },
    init: () => request('initialize', { protocolVersion: '2025-06-18' }),
    call: async (name, args = {}) => (await request('tools/call', { name, arguments: args })).structuredContent,
    close() { child.stdin.end(); return exited },
  }
}

deskTest('首次通过同目录临时文件换名发布指针，重开不再写指针', async (t) => {
  const { createMcpSession } = await import('../packages/desk/mcp.mjs')
  const dir = dataDir()
  const pointer = path.join(dir, 'current.json')
  const writes = t.mock.method(fs, 'writeFileSync')
  const renames = t.mock.method(fs, 'renameSync')
  for (let i = 0; i < 2; i++) {
    const session = await createMcpSession(dir)
    try {
      assert.equal(JSON.parse(fs.readFileSync(pointer, 'utf8')).base, session.fixture.base)
      assert.equal(writes.mock.calls.filter(c => c.arguments[0] === pointer).length, 0)
      const moves = renames.mock.calls.filter(c => c.arguments[1] === pointer)
      assert.equal(moves.length, 1)
      assert.equal(path.dirname(moves[0].arguments[0]), dir)
    } finally { await session.close() }
  }
})

deskTest('第二个客户端收到双语占用提示，第一个仍能用', async (t) => {
  const dir = dataDir()
  const first = connect(t, dir)
  assert.ok(await first.init())
  const second = connect(t, dir)
  assert.equal(await second.init(), null)
  assert.match(second.stderr, /占用.*another client/i)
  assert.ok(!second.stderr.includes(dir))
  assert.doesNotMatch(second.stderr, /file:\/\/|\n\s+at /)
  assert.equal((await first.call('desk_status')).state, 'none')
})

deskTest('Windows 盘符大小写不改变已保存的指针', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = dataDir()
  const first = connect(t, dir)
  assert.ok(await first.init())
  await first.close()
  const pointer = () => fs.readFileSync(path.join(dir, 'current.json'), 'utf8')
  const before = pointer()
  const drive = dir[0] === dir[0].toUpperCase() ? dir[0].toLowerCase() : dir[0].toUpperCase()
  const second = connect(t, drive + dir.slice(1))
  assert.ok(await second.init())
  assert.equal(pointer(), before)
})

deskTest('搬家后保留指针并提示原位置，不泄露路径', async (t) => {
  const dir = dataDir()
  const first = connect(t, dir)
  assert.ok(await first.init())
  await first.close()
  const moved = dir + '-搬家'
  const before = fs.readFileSync(path.join(dir, 'current.json'))
  fs.renameSync(dir, moved)
  const second = connect(t, moved)
  assert.equal(await second.init(), null)
  assert.match(second.stderr, /原位置.*original location/i)
  assert.ok(!second.stderr.includes(dir))
  assert.deepEqual(fs.readFileSync(path.join(moved, 'current.json')), before)
})

async function offered(t) {
  const client = connect(t, dataDir())
  assert.ok(await client.init())
  const startMs = Date.now() + 300
  const plan = await client.call('desk_time_set', {
    startMs, endMs: startMs + 8000, baseVersion: 0, operationId: 'reserve-001',
  })
  assert.ok(plan.ok)
  assert.equal((await client.call('desk_wait')).state, 'offered')
  return client
}

deskTest('刚打开书架就断开，进程三秒内正常退出', async (t) => {
  const client = await offered(t)
  assert.ok((await client.call('desk_workspace_list')).ok)
  assert.equal(await Promise.race([client.close(), sleep(3000, '超时', { ref: false })]), 0)
})

deskTest('清空正文后，空稿和旧稿都可读，核验匹配', async (t) => {
  const { call } = await offered(t)
  const { itemId } = await call('desk_workspace_create', {
    title: '虚构', text: '旧稿', operationId: 'create-001',
  })
  const { revision, version } = await call('desk_workspace_read', { itemId })
  const saved = await call('desk_workspace_save', {
    itemId, baseRevision: revision, baseVersion: version, text: '', operationId: 'save-001',
  })
  assert.equal(saved.revision, 2)
  assert.equal((await call('desk_workspace_read', { itemId })).text, '')
  assert.equal((await call('desk_workspace_read', { itemId, revision })).text, '旧稿')
  const status = await call('desk_status')
  assert.ok((await call('desk_time_cancel', { baseVersion: status.version, operationId: 'cancel-001' })).ok)
  let result
  for (let i = 0; i < 40; i++) {
    await sleep(100)
    result = await call('desk_verify')
    if (!result.reasons.includes('writer_locked')) break
  }
  assert.deepEqual([result.verdict, result.reasons], ['match', []])
})

deskTest('参数错误给出字段和限制，不回显内容，合法边界仍能提交', async (t) => {
  const { call } = await offered(t)
  const create = { title: '标题', text: '私有样本', operationId: 'create-001' }
  const startMs = Date.now() + 5000
  const plan = { baseVersion: 1, startMs, endMs: startMs + 1000, operationId: 'reserve-002' }
  for (const [name, args, expected] of [
    ['workspace_create', { ...create, text: '私有样本'.repeat(1500) }, /text.*16 KiB/],
    ['workspace_create', { ...create, text: undefined }, /text/],
    ['workspace_create', { ...create, title: '字'.repeat(201) }, /title.*200/],
    ['workspace_create', { ...create, operationId: '短' }, /operationId.*8.*128/],
    ['workspace_read', { itemId: 'it_0123456789abcdef', revision: '1' }, /revision/],
    ['time_set', { ...plan, baseVersion: '1' }, /baseVersion/],
    ['time_set', { ...plan, endMs: startMs + 3600001 }, /endMs.*1 小时/],
    ['time_set', { ...plan, startMs: 0 }, /startMs/],
  ]) {
    const result = await call('desk_' + name, args)
    assert.equal(result.code, 'invalid')
    assert.match(result.error, expected)
    assert.match(result.error, /[\u4e00-\u9fff].*\/ [A-Za-z]/)
    assert.doesNotMatch(result.error, /私有样本|[A-Z]:\\/)
  }
  assert.ok((await call('desk_workspace_create', {
    ...create, title: '字'.repeat(200), text: 'a'.repeat(16384),
  })).ok)
})

deskTest('搁置稿不能直接定稿或重复搁置，提示恢复步骤，真冲突回执不变', async (t) => {
  const { call } = await offered(t)
  const { itemId } = await call('desk_workspace_create', {
    title: '虚构', text: '初稿', operationId: 'create-001',
  })
  let n = 0
  async function change(status, offset = 0) {
    const { version } = await call('desk_workspace_read', { itemId })
    return call('desk_workspace_set_status', {
      itemId, baseVersion: version + offset, status, operationId: 'status-00' + (++n),
    })
  }
  assert.ok((await change('paused')).ok)
  assert.deepEqual(await change('done', 1), { ok: false, code: 'conflict' })
  for (const status of ['done', 'paused']) {
    const result = await change(status)
    assert.equal(result.code, 'conflict')
    assert.match(result.error, /状态.*active.*\/ .*active/)
  }
  assert.ok((await change('active')).ok)
  assert.ok((await change('done')).ok)
})
