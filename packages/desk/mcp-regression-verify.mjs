// MCP 服务的回归：并着调用、几个客户端、放久了、搬过家、攒了很多稿之后，书桌还打得开。
// 只用虚构作品和全新临时目录，起真实的 stdio 子进程。
// usage: node mcp-regression-verify.mjs
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { makeTempRoot, removeRoot, sleep } from './test-harness.mjs'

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
    async reserve(ms = 8000, lead = 300) {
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
  const again = open()
  await again.init()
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
  fs.cpSync(path.join(root, kept), path.join(root, 'front-fixture-left01'), { recursive: true })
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
