#!/usr/bin/env node
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const entry = fileURLToPath(new URL('./mcp.mjs', import.meta.url))
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-desk-mcp-'))
const children = new Set()
const stray = []

async function connect(data) {
  const child = spawn(process.execPath, [entry, '--data', data], { stdio: ['pipe', 'pipe', 'pipe'] })
  children.add(child)
  let buffer = ''
  let nextId = 0
  const pending = new Map()
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })))
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (chunk) => {
    buffer += chunk
    while (buffer.includes('\n')) {
      const index = buffer.indexOf('\n')
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (!line.trim()) continue
      const message = JSON.parse(line)
      const waiter = pending.get(message.id)
      if (waiter) {
        pending.delete(message.id)
        waiter(message)
      } else stray.push(line)
    }
  })
  const request = (method, params) => new Promise((resolve, reject) => {
    const id = ++nextId
    pending.set(id, resolve)
    const text = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
    child.stdin.write(text, (error) => { if (error) reject(error) })
    setTimeout(() => {
      if (pending.delete(id)) reject(Error('MCP request timed out: ' + method))
    }, 20_000).unref()
  })
  const call = async (name, args = {}) => {
    const response = await request('tools/call', { name, arguments: args })
    if (response.error) throw Error(JSON.stringify(response.error))
    return response.result.structuredContent
  }
  const init = await request('initialize', {
    protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'whale-desk-test', version: '0.2.0' },
  })
  assert.equal(init.result.serverInfo.name, 'whale-desk')
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n')
  return {
    child, request, call, exited,
    async close() {
      child.stdin.end()
      const result = await exited
      assert.equal(result.code, 0)
      children.delete(child)
    },
  }
}

async function reserve(client, operationId) {
  const status = await client.call('desk_status')
  const startMs = Date.now() + 1000
  const result = await client.call('desk_time_set', {
    baseVersion: status.version, startMs, endMs: startMs + 8000, operationId,
  })
  assert.equal(result.ok, true, JSON.stringify(result))
  const offered = await client.call('desk_wait', { timeoutMs: 5000 })
  assert.equal(offered.state, 'offered', JSON.stringify(offered))
  return result.version
}

let first
let second
try {
  first = await connect(root)
  const listed = await first.request('tools/list')
  const names = listed.result.tools.map((tool) => tool.name)
  assert.equal(names.length, 11)
  for (const name of ['desk_status', 'desk_wait', 'desk_time_set', 'desk_time_cancel',
    'desk_workspace_list', 'desk_workspace_read', 'desk_workspace_create', 'desk_workspace_save',
    'desk_workspace_set_status', 'desk_verify', 'desk_noop']) assert.ok(names.includes(name), name)
  assert.deepEqual(await first.call('desk_noop'), { ok: true, code: 'noop', changed: false })
  assert.equal((await first.call('desk_status')).state, 'none')
  const planVersion = await reserve(first, 'mcp-reserve-1')

  const created = await first.call('desk_workspace_create', {
    title: '虚构的MCP笔记', text: '第一版：今天只写这一句。', operationId: 'mcp-create-1',
  })
  assert.equal(created.ok, true, JSON.stringify(created))
  assert.equal(created.revision, 1)
  assert.match(created.itemId, /^it_[a-f0-9]{16}$/)

  const replay = await first.call('desk_workspace_create', {
    title: '虚构的MCP笔记', text: '第一版：今天只写这一句。', operationId: 'mcp-create-1',
  })
  assert.equal(replay.itemId, created.itemId)
  assert.equal(replay.revision, 1)

  const read = await first.call('desk_workspace_read', { itemId: created.itemId })
  assert.equal(read.text, '第一版：今天只写这一句。')
  const saved = await first.call('desk_workspace_save', {
    itemId: created.itemId, baseRevision: read.revision, baseVersion: read.version,
    text: '第二版：明天可以接着写，也可以不写。', operationId: 'mcp-save-1',
  })
  assert.equal(saved.revision, 2, JSON.stringify(saved))
  const afterSave = await first.call('desk_workspace_read', { itemId: created.itemId })
  const paused = await first.call('desk_workspace_set_status', {
    itemId: created.itemId, baseVersion: afterSave.version, status: 'paused', operationId: 'mcp-status-1',
  })
  assert.equal(paused.ok, true, JSON.stringify(paused))

  const cancelled = await first.call('desk_time_cancel', { baseVersion: planVersion, operationId: 'mcp-cancel-1' })
  assert.equal(cancelled.ok, true, JSON.stringify(cancelled))
  let verification
  for (let i = 0; i < 40; i++) {
    verification = await first.call('desk_verify')
    if (verification.verdict === 'match') break
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  assert.equal(verification.verdict, 'match', JSON.stringify(verification))
  await first.close()
  first = null

  second = await connect(root)
  await reserve(second, 'mcp-reserve-2')
  const works = await second.call('desk_workspace_list')
  assert.equal(works.items.length, 1)
  assert.equal(works.items[0].status, 'paused')
  const restored = await second.call('desk_workspace_read', { itemId: created.itemId })
  assert.equal(restored.text, '第二版：明天可以接着写，也可以不写。')
  await second.call('desk_time_cancel', { baseVersion: 2, operationId: 'mcp-cancel-2' })
  await second.close()
  second = null

  assert.deepEqual(stray, [])
  console.log(JSON.stringify({
    conclusion: 'PASS', tools: names.length,
    create: 1, revision: 2, replay: true, verify: 'match', restart: true,
    restoredStatus: 'paused', protocolOnly: true,
  }, null, 2))
} finally {
  try { if (first) await first.close() } catch {}
  try { if (second) await second.close() } catch {}
  for (const child of children) { try { child.kill() } catch {} }
  fs.rmSync(root, { recursive: true, force: true, maxRetries: 30, retryDelay: 100 })
}
