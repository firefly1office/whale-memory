#!/usr/bin/env node
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import readline from 'node:readline'
import { randomUUID } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { openFrontFixture } from './interactive-host.mjs'
import { acquire, provisionLease } from './backend/lease.mjs'

const VERSION = (() => {
  try { return JSON.parse(fs.readFileSync(new URL('./package.json', import.meta.url), 'utf8')).version } catch { return '0.0.0' }
})()
const PROTOCOLS = ['2025-06-18', '2025-03-26', '2024-11-05']
const INSTRUCTIONS = [
  'This is a private, scheduled writing desk for an AI character. It is not autobiographical memory recall.',
  'Offered time does not require entry or output. noop, refusal, withdrawal, and changing one’s mind are valid.',
  'Use desk_status before changing a plan. Reuse operationId only for an identical retry; never reuse it for different content.',
  'Read a work before saving or changing its status, and use the revision/version returned by that read.',
  'MCP responses may contain titles and text requested by the client. Do not send them to unrelated channels.',
].join('\n')
const READ = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false }
const S = (properties, required = []) => ({ type: 'object', properties, required, additionalProperties: false })
const str = (description) => ({ type: 'string', description })
const int = (description) => ({ type: 'integer', description })
const operationId = str('Stable idempotency key, 8–128 chars. Reuse only for an identical retry.')
const baseVersion = int('Plan version returned by desk_status, normally 0 for the first reservation.')
const itemId = str('Work item ID returned by desk_workspace_list or create.')
const text = str('Fictional or explicitly authorized work text. It will be returned to this MCP client on reads.')
const runOperation = Symbol('runOperation')
const FIXTURE_DIR = /^front-fixture-[A-Za-z0-9_-]+$/

function parseArgs(argv) {
  const get = (name) => {
    const index = argv.indexOf('--' + name)
    if (index < 0) return ''
    const value = argv[index + 1]
    if (!value || value.startsWith('--')) throw Error('--' + name + ' requires a value')
    return value
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index]
    if (arg === '--data') { index++; continue }
    if (!['--help', '--version'].includes(arg) && !arg.startsWith('--data=')) {
      if (arg.startsWith('--')) throw Error('Unknown option: ' + arg)
      throw Error('Unexpected argument: ' + arg)
    }
  }
  const inline = argv.find((arg) => arg.startsWith('--data='))
  const dataText = inline ? inline.slice('--data='.length) : get('data')
  return {
    data: path.resolve(dataText || process.env.WHALE_DESK_DATA || path.join(os.homedir(), '.whale-memory', 'desk')),
    help: argv.includes('--help'),
    version: argv.includes('--version'),
  }
}

function tools() {
  return [
    {
      name: 'desk_status', title: 'Read the current desk plan', annotations: READ,
      description: 'Read the current time plan, state, version, and whether editing/cancelling is possible. This does not start a writer or list works.',
      inputSchema: S({}),
    },
    {
      name: 'desk_wait', title: 'Wait for an offered time slot', annotations: READ,
      description: 'Wait for the current plan to leave scheduled state, normally until offered. It never enters the slot or starts a writer. timeoutMs is optional and capped at 60000.',
      inputSchema: S({ timeoutMs: int('Optional wait limit, 1–60000 milliseconds; default 10000.') }),
      [runOperation]: true,
    },
    {
      name: 'desk_time_set', title: 'Schedule or revise private time', annotations: WRITE,
      description: 'Schedule or revise a private opportunity. startMs/endMs are Unix milliseconds. This only reserves time; entry requires a later workspace action.',
      inputSchema: S({ startMs: int('Start Unix time in milliseconds, in the future.'), endMs: int('End Unix time in milliseconds, after startMs.'), baseVersion, operationId }, ['startMs', 'endMs', 'baseVersion', 'operationId']),
      [runOperation]: 'time_set',
    },
    {
      name: 'desk_time_cancel', title: 'Withdraw private time', annotations: WRITE,
      description: 'Explicitly withdraw the current opportunity. Closing an MCP client alone does not equal withdrawal.',
      inputSchema: S({ baseVersion, operationId }, ['baseVersion', 'operationId']),
      [runOperation]: 'time_cancel',
    },
    {
      name: 'desk_workspace_list', title: 'List works', annotations: READ,
      description: 'List work item IDs, titles, and statuses. Requires an offered opportunity and starts a private writer only when the list is requested. Read a work to obtain its revision/version.',
      inputSchema: S({}),
      [runOperation]: 'workspace_list',
    },
    {
      name: 'desk_workspace_read', title: 'Read a work', annotations: READ,
      description: 'Read a work and return its title/text, status, revision, and version. Text is returned to this MCP client. An optional revision reads history and does not grant a save base.',
      inputSchema: S({ itemId, revision: int('Optional historical revision, starting at 1.') }, ['itemId']),
      [runOperation]: 'workspace_read',
    },
    {
      name: 'desk_workspace_create', title: 'Create a work', annotations: WRITE,
      description: 'Create a work during an offered opportunity. The same operationId and same content replay the original receipt; different content is rejected.',
      inputSchema: S({ title: str('Work title; blank is allowed.'), text, operationId }, ['title', 'text', 'operationId']),
      [runOperation]: 'workspace_create',
    },
    {
      name: 'desk_workspace_save', title: 'Append a revision', annotations: WRITE,
      description: 'Append a revision using baseRevision/baseVersion returned by desk_workspace_read. Earlier versions are preserved.',
      inputSchema: S({ itemId, baseRevision: int('Revision returned by the current read.'), baseVersion: int('Version returned by the current read.'), text, operationId }, ['itemId', 'baseRevision', 'baseVersion', 'text', 'operationId']),
      [runOperation]: 'workspace_save',
    },
    {
      name: 'desk_workspace_set_status', title: 'Change work status', annotations: WRITE,
      description: 'Set a work to active, paused, or done using the version returned by the current read.',
      inputSchema: S({ itemId, baseVersion: int('Version returned by the current read.'), status: { type: 'string', enum: ['active', 'paused', 'done'] }, operationId }, ['itemId', 'baseVersion', 'status', 'operationId']),
      [runOperation]: 'workspace_set_status',
    },
    {
      name: 'desk_verify', title: 'Verify sealed work read-only', annotations: READ,
      description: 'Run read-only evidence verification. match means evidence matches; indeterminate means locked, missing, or unresolved evidence and must not be treated as a match.',
      inputSchema: S({}),
    },
    {
      name: 'desk_noop', title: 'Do nothing, intentionally', annotations: READ,
      description: 'Perform no action and create no work, reservation, or evidence. noop is a complete and valid result.',
      inputSchema: S({}),
    },
  ]
}

function publicPlan(fixture) {
  const { slotId: _slotId, ...plan } = fixture.admin.plan()
  return plan
}

function publicStatus({ fixture, otherDesks }) {
  return otherDesks.length ? {
    ...publicPlan(fixture),
    otherDesks: { count: otherDesks.length, directories: otherDesks, note: otherDesksNote(otherDesks) },
  } : publicPlan(fixture)
}

function otherDesksNote(names) {
  return `数据目录里还有 ${names.length} 张没在用的书桌（子目录 ${names.join('、')}），里面可能有作品；没有合并，也没有删。` +
    ` / The data directory also holds ${names.length} desk(s) not in use (subdirectory ${names.join(', ')}). They may contain works; nothing was merged or deleted.`
}

async function waitForOffer(fixture, timeoutMs) {
  const started = Date.now()
  while (Date.now() - started <= timeoutMs) {
    const plan = publicPlan(fixture)
    if (plan.state !== 'scheduled') return plan
    await new Promise((resolve) => setTimeout(resolve, 50))
  }
  return { ...publicPlan(fixture), waited: true, timeout: true }
}

function createServer(session) {
  const byName = new Map(tools().map((tool) => [tool.name, tool]))
  const ok = (id, result) => ({ jsonrpc: '2.0', id, result })
  const err = (id, code, message) => ({ jsonrpc: '2.0', id, error: { code, message } })
  return async function handle(msg) {
    const hasId = typeof msg?.id === 'string' || Number.isFinite(msg?.id)
    if (msg?.jsonrpc === '2.0' && !('method' in msg) && (hasId || msg.id === null)) return null
    if (!msg || typeof msg !== 'object' || Array.isArray(msg) || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string' || ('id' in msg && !hasId)) {
      return err(msg && (typeof msg.id === 'string' || typeof msg.id === 'number') ? msg.id : null, -32600, 'Invalid JSON-RPC 2.0 request')
    }
    if (!('id' in msg)) return null
    const { id, method, params = {} } = msg
    if (method === 'initialize') {
      const want = params?.protocolVersion
      return ok(id, {
        protocolVersion: PROTOCOLS.includes(want) ? want : PROTOCOLS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'whale-desk', title: 'whale-desk · private writing time', version: VERSION },
        instructions: INSTRUCTIONS,
      })
    }
    if (method === 'ping') return ok(id, {})
    if (method === 'tools/list') return ok(id, { tools: tools().map(({ [runOperation]: _run, ...tool }) => tool) })
    if (method !== 'tools/call') return err(id, -32601, 'Unsupported method: ' + method)
    const tool = byName.get(params?.name)
    if (!tool) return err(id, -32602, 'No such tool: ' + params?.name)
    const args = params.arguments && typeof params.arguments === 'object' && !Array.isArray(params.arguments) ? params.arguments : {}
    let result
    try {
      if (tool.name === 'desk_status') result = publicStatus(session)
      else if (tool.name === 'desk_noop') result = { ok: true, code: 'noop', changed: false }
      else if (tool.name === 'desk_verify') result = await session.fixture.admin.verify()
      else if (tool.name === 'desk_wait') {
        const timeoutMs = args.timeoutMs ?? 10_000
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) throw Error('timeoutMs must be an integer from 1 to 60000')
        result = await waitForOffer(session.fixture, timeoutMs)
      } else if (tool.name === 'desk_workspace_list' || tool.name === 'desk_workspace_read') {
        result = await session.invoke(tool[runOperation], args)
      } else {
        const allowed = Object.keys(tool.inputSchema.properties)
        if (Object.keys(args).some((key) => !allowed.includes(key))) throw Error('Unexpected argument')
        result = await session.invoke(tool[runOperation], args)
      }
    } catch (error) {
      result = { ok: false, code: 'invalid', error: String(error?.message ?? error) }
    }
    return ok(id, {
      // JSON.stringify leaves U+0085, U+2028 and U+2029 as they are, and a title containing one would start a new line
      content: [{ type: 'text', text: JSON.stringify(result, null, 1).replace(/[\u0085\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0')) }],
      structuredContent: result,
      isError: result && result.ok === false,
    })
  }
}

export function serve(session, input = process.stdin, output = process.stdout) {
  const handle = createServer(session)
  const rl = readline.createInterface({ input, crlfDelay: Infinity })
  rl.on('line', (line) => {
    if (!line.trim()) return
    let msg
    try { msg = JSON.parse(line) } catch {
      output.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Invalid JSON' } }) + '\n')
      return
    }
    Promise.resolve(handle(msg)).then((reply) => {
      if (reply) output.write(JSON.stringify(reply) + '\n')
    }, (error) => {
      output.write(JSON.stringify({ jsonrpc: '2.0', id: msg?.id ?? null, error: { code: -32603, message: String(error?.message ?? error) } }) + '\n')
    })
  })
  rl.on('close', () => { void session.close() })
  return rl
}

// 几个客户端可能同时第一次打开同一个数据目录。从看指针到写指针都在这把锁里，
// 否则各建各的书桌，后写指针的会让先建的那张、连同里面的作品没有入口。
// 锁由 SQLite 持有，进程没了就自动放开。
async function lockDataRoot(root) {
  if (!fs.existsSync(path.join(root, 'writer.sqlite'))) {
    try { provisionLease(root) } catch (error) { if (error?.code !== 'EEXIST') throw error }
  }
  const giveUpAt = Date.now() + 10_000
  for (;;) {
    try { return acquire(root) } catch (error) {
      if (Date.now() >= giveUpAt) throw error
      await new Promise((resolve) => setTimeout(resolve, 50))
    }
  }
}

function writePointer(pointer, value) {
  const temp = pointer + '.' + randomUUID() + '.tmp'
  fs.writeFileSync(temp, JSON.stringify(value, null, 2), { mode: 0o600 })
  fs.renameSync(temp, pointer)
}

export async function createMcpSession(dataRoot) {
  const root = path.resolve(dataRoot)
  fs.mkdirSync(root, { recursive: true, mode: 0o700 })
  const pointer = path.join(root, 'current.json')
  const timers = new Set()
  const context = {
    bundled: false,
    storage: { dir: root },
    scheduler: {
      every(ms, fn) {
        const timer = setInterval(fn, ms)
        timers.add(timer)
        return { stop() { clearInterval(timer); timers.delete(timer) } }
      },
    },
  }
  const lock = await lockDataRoot(root)
  let fixture, otherDesks
  try {
    let restoreBase
    if (fs.existsSync(pointer)) {
      const saved = JSON.parse(fs.readFileSync(pointer, 'utf8'))
      if (saved?.version === 1 && typeof saved.base === 'string') restoreBase = saved.base
    }
    fixture = openFrontFixture({ context, restoreBase, options: { renewGrant: true } })
    if (!restoreBase) writePointer(pointer, { version: 1, base: fixture.base })
    otherDesks = fs.readdirSync(root, { withFileTypes: true })
      .filter((item) => item.isDirectory() && FIXTURE_DIR.test(item.name) && item.name !== path.basename(fixture.base))
      .map((item) => item.name).sort()
  } finally { lock.release() }
  const attached = await fixture.adapter.attach()
  if (!attached.ok) throw Error('Unable to attach desk session')
  const handle = attached.handle
  let closed = false
  return {
    fixture, otherDesks,
    invoke: (name, args) => fixture.adapter.invoke(handle, name, args),
    async close() {
      if (closed) return
      closed = true
      try { await fixture.adapter.detach(handle) } catch {}
      for (const timer of timers) clearInterval(timer)
      timers.clear()
      await fixture.close()
    },
  }
}

export async function main(argv) {
  const cfg = parseArgs(argv)
  if (cfg.help) {
    process.stdout.write('Usage: whale-desk-mcp [--data <directory>]\n')
    return null
  }
  if (cfg.version) {
    process.stdout.write(VERSION + '\n')
    return null
  }
  let session
  try { session = await createMcpSession(cfg.data) } catch (error) {
    if (!isMain) throw error
    const message = error.code === 'DESK_BUSY'
      ? '书桌已被占用，请先关闭另一个客户端。 / Another client is using this desk. Close it first.'
      : error.code === 'DESK_ROOT_MISMATCH'
        ? '书桌路径不符，数据目录可能已移动，请恢复到原位置。 / Desk path mismatch. Restore the data directory to its original location.'
        : '书桌启动失败，请检查数据目录和权限。 / Cannot open desk. Check the data directory and permissions.'
    process.stderr.write(message + '\n')
    process.exitCode = 1
    return null
  }
  process.stderr.write('whale-desk-mcp ' + VERSION + ' · local data: ' + cfg.data + '\n')
  if (session.otherDesks.length) process.stderr.write(otherDesksNote(session.otherDesks) + '\n')
  return serve(session)
}

const isMain = (() => {
  try { return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
})()
if (isMain) await main(process.argv.slice(2))
