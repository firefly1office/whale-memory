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
