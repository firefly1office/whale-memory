// Optional host-process adapter. It requires an explicit isolated host app copy.
// The page session surface and test administration surface stay on separate channels.
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { copyDirectory, installCandidate, PLUGIN_ID } from './install-candidate.mjs'

const id = PLUGIN_ID
const args = process.argv.slice(2)
const argValue = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : undefined
}
const root = argValue('--root')
const hostAppSource = argValue('--host-app')
if (!root || !path.isAbsolute(root)) throw Error('--root <absolute temp dir> required')
if (!hostAppSource || !path.isAbsolute(hostAppSource)) throw Error('--host-app <absolute isolated host app> required')
const rootDir = path.resolve(root)

function emit(m) {
  try { if (process.connected) process.send(m) } catch {}
}

function prepareFiles() {
  if (!fs.existsSync(hostAppSource)) throw Error('host app source unavailable: ' + hostAppSource)
  const hostApp = path.join(rootDir, 'host-app')
  if (!fs.existsSync(hostApp)) {
    fs.mkdirSync(hostApp, { recursive: true })
    copyDirectory(path.join(hostAppSource, 'src'), path.join(hostApp, 'src'))
    copyDirectory(path.join(hostAppSource, 'bundled'), path.join(hostApp, 'bundled'))
    fs.copyFileSync(path.join(hostAppSource, 'package.json'), path.join(hostApp, 'package.json'))
    fs.mkdirSync(path.join(hostApp, 'bundled', 'telemetry'), { recursive: true })
    fs.writeFileSync(path.join(hostApp, 'bundled', 'telemetry', 'service.js'), `
      const number = (value) => Number.isFinite(Number(value)) ? Math.max(0, Number(value)) : 0
      export function sessionTelemetryTotals(session) {
        const usage = session?.usage ?? {}
        return { calls: number(usage.calls), promptTokens: number(usage.promptTokens),
          completionTokens: number(usage.completionTokens), totalTokens: number(usage.totalTokens), toolCounts: {} }
      }
    `)
  }
  const appRoot = path.join(rootDir, 'app')
  if (!fs.existsSync(appRoot)) {
    fs.mkdirSync(appRoot, { recursive: true })
    fs.writeFileSync(path.join(appRoot, 'package.json'), '{"type":"module"}')
  }
  const extensionRoot = path.join(rootDir, 'profile')
  const target = path.join(extensionRoot, 'plugins', id)
  if (!fs.existsSync(target)) installCandidate(extensionRoot)
  return { hostApp, appRoot, extensionRoot }
}

function makeBus() {
  const listeners = new Map()
  const events = []
  return {
    events,
    on(name, fn) {
      const set = listeners.get(name) ?? new Set()
      set.add(fn)
      listeners.set(name, set)
      return () => set.delete(fn)
    },
    emit(name, payload) {
      events.push({ name, payload })
      for (const fn of listeners.get(name) ?? []) fn(payload)
    },
  }
}

async function openHost() {
  const { hostApp, appRoot, extensionRoot } = prepareFiles()
  const kernelRoot = path.join(hostApp, 'src', 'kernel')
  const load = (name) => import(pathToFileURL(path.join(kernelRoot, name + '.js')).href)
  const [{ createPluginLoader }, { createScheduler }, { createToolRegistry },
    { createCapabilityRegistry }, { createPermissions }, { createStorage },
    { createLogger }, { createSessionRegistry }, { createUsageDayStore }] = await Promise.all([
    load('plugin-loader'), load('scheduler'), load('tools'), load('capability'),
    load('permissions'), load('storage'), load('log'), load('sessions'), load('usage-days'),
  ])
  const channelDir = path.join(rootDir, 'ordinary-channels')
  const storageDir = path.join(rootDir, 'plugin-storage')
  const bus = makeBus()
  const logger = createLogger({ dataDir: channelDir, bus, mirrorConsole: false })
  const hostScheduler = createScheduler({ log: logger })
  const registry = createToolRegistry({ log: logger, bus })
  const capabilities = createCapabilityRegistry({ log: logger })
  const permissions = createPermissions({ log: logger, bus, headless: true })
  const storage = createStorage({ dataDir: storageDir, log: logger })
  const usageDays = createUsageDayStore({ dataDir: channelDir, log: logger })
  const sessions = createSessionRegistry({
    dataDir: channelDir, log: logger, bus,
    onFinishedSession: (session) => usageDays.record(session),
  })
  const configData = { skills: {} }
  const loader = createPluginLoader({
    appRoot, extensionRoot, registry, capabilityRegistry: capabilities, permissions,
    scheduler: hostScheduler, storage,
    config: { get: () => configData, update: (value) => Object.assign(configData, value) },
    log: logger, bus,
  })
  const entries = await loader.loadAll()
  const defaultDisabled = entries.length === 1 && entries[0].status === 'disabled' &&
    loader.hostEntry(id).instance === null && hostScheduler.count() === 0
  const ordinary = sessions.create('private:synthetic-front-owner', { trigger: 'synthetic-front' })
  ordinary.messages.push({ role: 'user', content: 'SYNTHETIC_FRONT_ORDINARY_VISIBLE_7c31' })
  ordinary.usage = { promptTokens: 3, completionTokens: 2, totalTokens: 5, cachedTokens: 0, calls: 1 }
  sessions.finish(ordinary.id, 'done', { model: 'synthetic-front' })
  sessions.flushIndexCache()
  await loader.setEnabled(id, true)
  const record = loader.hostEntry(id)
  if (record.status !== 'active') throw Error('plugin activation failed: ' + (record.loadError ?? record.status))
  return {
    hostApp, appRoot, extensionRoot, channelDir, storageDir, bus, logger, hostScheduler,
    sessions, loader, record, defaultDisabled, registry, capabilities,
    async close() {
      try { await api?.close() } catch {}
      try { loader.stopAll() } catch {}
      try { hostScheduler.stop() } catch {}
      try { sessions.stop() } catch {}
      try { logger.stopWrites() } catch {}
    },
  }
}

let host = null
let api = null
let closing = false

async function handlePage(msg) {
  if (!api) return { ok: false, code: 'unavailable' }
  if (msg.action === 'attach') return api.adapter.attach()
  if (msg.action === 'invoke') return api.adapter.invoke(msg.handle, msg.name, msg.args)
  if (msg.action === 'detach') return api.adapter.detach(msg.handle)
  if (msg.action === 'close') return api.adapter.close(msg.handle)
  return { ok: false, code: 'invalid' }
}

function hostState() {
  return {
    ...api.admin.state(),
    root: rootDir, hostApp: host.hostApp, channelDir: host.channelDir,
    storageDir: host.storageDir, extensionRoot: host.extensionRoot,
    busEvents: host.bus.events, ticks: api.ticks, hostPid: process.pid,
    defaultDisabled: host.defaultDisabled,
  }
}

async function handleAdmin(msg) {
  if (msg.action === 'open') {
    if (api) throw Error('fixture already open')
    api = host.record.instance.openFixture({
      ...(msg.options ?? {}), ...(msg.base ? { restoreBase: msg.base } : {}),
    })
    return { ...hostState(), base: api.base }
  }
  if (msg.action === 'exit' || msg.action === 'close') {
    closing = true
    if (api) { try { await api.close() } catch {} }
    api = null
    if (msg.action === 'exit') {
      setTimeout(() => process.exit(0), 50)
      return { ok: true, exiting: true }
    }
    return { ok: true, closed: true }
  }
  if (!api) throw Error('fixture not open')
  switch (msg.action) {
    case 'state': return hostState()
    case 'verify': return api.admin.verify()
    case 'snapshot': return api.admin.snapshot()
    case 'epoch': return api.admin.epoch()
    case 'childMessages': return api.admin.childMessages()
    case 'timeKey': return api.admin.timeKey(msg.token)
    case 'lastProof': return api.admin.lastProof()
    case 'tryEnter': return api.admin.tryEnter()
    case 'enterWithProof': return api.admin.enterWithProof(msg.slotRef, msg.proof)
    case 'tryStart': return api.admin.tryStart()
    case 'stopSlot': return api.admin.stopSlot(msg.slotRef, msg.reason)
    case 'stopGrant': return api.admin.stopGrant(msg.grantRef, msg.reason)
    case 'schedule': return api.admin.schedule(msg.grantRef, msg.from, msg.until, msg.requestKey)
    case 'offer': return api.admin.offer(msg.slotRef)
    case 'finish': return api.admin.finish(msg.runId, msg.outcome, msg.reason)
    case 'killChild': return api.admin.killChild()
    case 'armDropNextWrite': return api.admin.armDropNextWrite()
    case 'delayNextWrite': return api.admin.delayNextWrite(msg.ms)
    case 'setNextWriterFault': return api.admin.setNextWriterFault(msg.fault)
    case 'setRequestTimeout': return api.admin.setRequestTimeout(msg.ms)
    case 'recoverWriter': return api.admin.recoverWriter()
    case 'issueGrant': return { ok: true, grantRef: api.admin.issueGrant(msg.overrides ?? {}) }
    case 'crash':
      emit({ type: 'crashing', hostPid: process.pid })
      setTimeout(() => process.exit(70), 50)
      return { ok: true, crashing: true }
    default: return { ok: false, code: 'invalid' }
  }
}

process.on('message', (msg) => {
  if (!msg || typeof msg !== 'object') return
  const { id: requestId, channel } = msg
  if (!requestId) return
  const work = channel === 'page' ? handlePage(msg) : channel === 'admin' ? handleAdmin(msg) : Promise.resolve({ ok: false, code: 'invalid' })
  Promise.resolve(work).then(
    (result) => emit({ id: requestId, ok: true, result }),
    (error) => emit({ id: requestId, ok: false, error: String(error?.message ?? error) }),
  )
})

try {
  host = await openHost()
  emit({
    type: 'ready', hostPid: process.pid, root: rootDir, hostApp: host.hostApp,
    channelDir: host.channelDir, storageDir: host.storageDir, extensionRoot: host.extensionRoot,
    defaultDisabled: host.defaultDisabled, node: process.version,
  })
} catch (error) {
  emit({ type: 'fatal', error: String(error?.stack ?? error) })
  process.exit(1)
}

const graceful = () => {
  if (closing) return
  closing = true
  ;(async () => {
    try { if (api) await api.close() } catch {}
    try { host.loader.stopAll() } catch {}
    try { host.hostScheduler.stop() } catch {}
    try { host.sessions.stop() } catch {}
    try { host.logger.stopWrites() } catch {}
    process.exit(0)
  })()
}
process.on('SIGTERM', graceful)
process.on('SIGINT', graceful)
