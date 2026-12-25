// ②-2.3 公开面登记表。新增公开函数、MCP 模式、CLI/HTTP 路由而不归类，这份测试直接失败。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { execFile } from 'node:child_process'
import http from 'node:http'
import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as selfMemory from '../packages/core/lib/self-memory.js'
import * as waking from '../packages/core/lib/waking.js'
import * as recapLib from '../packages/core/lib/recap.js'
import * as book from '../packages/core/lib/book.js'
import * as factKey from '../packages/core/lib/fact-key.js'
import { changedSince } from '../packages/core/lib/changed.js'
import { recallDetail } from '../packages/core/lib/detail-recall.js'
import { recallWithCandidates } from '../packages/core/lib/recall-candidates.js'
import { surface } from '../packages/core/lib/injection.js'
import { readLayers, visibleEvents } from '../packages/core/lib/memory-layers.js'
import { searchMemory } from '../packages/core/lib/memory-search.js'
import { generateStarMap } from '../tools/star-map.mjs'
import { createServer, buildTools } from '../packages/core/bin/mcp.mjs'
import { createApp } from '../packages/core/bin/serve.mjs'
import { MEMORY_COMMANDS } from '../packages/core/bin/cli.mjs'
import { REGISTRY } from './read-gate-registry.mjs'

const core = path.resolve(import.meta.dirname, '../packages/core')
const pkg = JSON.parse(fs.readFileSync(path.join(core, 'package.json'), 'utf8'))
const tiers = JSON.parse(fs.readFileSync(path.join(core, 'api-tiers.json'), 'utf8'))
const root = await import(pathToFileURL(path.join(core, 'index.js')).href)
const entries = new Map()
const CATEGORIES = new Set(['展示读取', '业务写', '管理', '纯函数', '原始运维', '不读记忆', '例外'])
function register(id, category, { probe = '', reason = '' } = {}) {
  // 空类别先记下来，由「登记表」测试统一列出没归类的入口（审23-阻断5）；写错的类别名照旧当场失败
  assert.ok(category === '' || CATEGORIES.has(category), id + ' 的类别不认识')
  assert.ok(!entries.has(id), '重复登记：' + id)
  if (category === '例外') assert.ok(reason, '例外必须写理由：' + id)
  if (category === '展示读取') assert.ok(probe, '展示读取必须有门禁探针：' + id)
  entries.set(id, { id, category, probe, reason })
}

// 审23-阻断5：类别一律查 read-gate-registry.mjs 里按完整入口名写死的表；没有按模块 / 命名猜的默认值。
// 下面这几张小表只决定「展示读取」各用哪个探针，不决定类别。
const DISPLAY = {
  './self-experience': new Set(['currentView', 'iterate', 'loadAll', 'page', 'pendingLegacyEvents', 'readTimeline', 'recall', 'recallForContext']),
  './self-memory': new Set(['loadExperiences', 'recall']),
  './waking': new Set(['buildWakingBlock']),
  './recap': new Set(['recap']),
  './book': new Set(['renderBook']),
  './changed': new Set(['changedSince']),
  './injection': new Set(['surface'])
}
const ROOT_DISPLAY_FNS = new Set(['recallDetail', 'recallLocal', 'recallWithCandidates', 'explainRecall', 'searchMemory', 'refreshVectors'])
const seenRegistry = new Set()
function categoryOf(id) {
  const value = Object.hasOwn(REGISTRY, id) ? REGISTRY[id] : undefined
  return value === undefined ? ['', ''] : Array.isArray(value) ? value : [value, '']
}
function registerListed(id, probe = '') {
  seenRegistry.add(id)
  const [category, reason] = categoryOf(id)
  register(id, category, { probe: category === '展示读取' ? probe : '', reason })
}
const libraryProbeKey = (sub, name) => sub === '.' && ROOT_DISPLAY_FNS.has(name) ? 'root:' + name : DISPLAY[sub]?.has(name) ? 'library:' + sub + '.' + name : ''

const modules = new Map()
for (const [sub, target] of Object.entries(pkg.exports)) {
  const file = typeof target === 'string' ? target : target.default
  const mod = await import(pathToFileURL(path.join(core, file)).href)
  modules.set(sub, mod)
  for (const [name, value] of Object.entries(mod)) {
    if (typeof value !== 'function') continue
    registerListed('export:' + sub + '.' + name, libraryProbeKey(sub, name))
    // 类方法也逐个按完整名登记，不再一律当原始运维
    const methods = Object.getOwnPropertyNames(value.prototype || {}).filter((key) => key !== 'constructor')
    for (const method of methods) registerListed('class:' + sub + '.' + name + '.' + method)
  }
}

const ROOT_MODULE = {
  actionSource: './action-source', activeMemory: '', archive: './archive', audit: './audit', book: './book', changed: './changed', chapterEvents: './chapter-events',
  conversationPrivacy: './conversation-privacy', cueTable: '', dualRecall: '', evidenceFromExperience: './evidence-from-experience', evidencePolicy: './evidence-policy',
  factCard: './fact-card', factJudge: './fact-judge', factKey: '', factStore: './fact-store', graphExpand: './graph-expand', hybridRecall: './hybrid-recall',
  imagined: './imagined', injection: './injection', linkEvents: './link-events', memoryLayers: '', personCard: './person-card', recap: './recap', relativeWindow: './relative-window',
  scopeKey: '', sealEvents: './seal-events', selfActions: '', selfExperience: './self-experience', selfMemory: './self-memory', selfPrompt: './self-prompt', selfSettings: './self-settings',
  sessionCard: '', timeSense: './time-sense', tombstones: './tombstones', unfinishedEvents: './unfinished-events', unsaid: './unsaid', waking: './waking'
}
const ROOT_DISPLAY = new Set(['recallDetail', 'recallLocal', 'recallWithCandidates', 'explainRecall', 'searchMemory', 'refreshVectors'])
function rootMemberProbe(namespace, name) {
  if (namespace === 'factKey') return ['readAll', 'readFacts', 'currentFacts', 'historyOf', 'factsForExp'].includes(name) ? 'fact:' + name : ''
  if (namespace === 'memoryLayers') return ['readLayers', 'visibleEvents'].includes(name) ? 'layers:' + name : ''
  if (namespace === 'dualRecall') return name === 'recallDual' ? 'external:dual' : ''
  if (namespace === 'activeMemory') return name === 'createActiveMemory' ? 'factory:active' : ''
  const sub = ROOT_MODULE[namespace]
  return sub ? libraryProbeKey(sub, name) : ''
}
for (const [namespace, value] of Object.entries(root)) {
  if (typeof value === 'function') {
    registerListed('root:' + namespace, ROOT_DISPLAY.has(namespace) ? 'root:' + namespace : '')
    continue
  }
  for (const [name, member] of Object.entries(value || {})) {
    if (typeof member !== 'function') continue
    registerListed('root:' + namespace + '.' + name, rootMemberProbe(namespace, name))
  }
}

// 工厂返回的函数/对象方法也各占一个入口，同样按完整名查表。
const activeFactory = root.activeMemory.createActiveMemory
registerListed('factory:createActiveMemory.return', 'factory:active-return')
const cueFactory = root.cueTable.createCueGate()
for (const name of Object.keys(cueFactory).filter((key) => typeof cueFactory[key] === 'function')) registerListed('factory:createCueGate.' + name)
const factoryTmp = tmpDir('whale-read-gate-factory-')
const actionFactory = root.selfActions.createSelfActionLog(factoryTmp)
for (const name of Object.keys(actionFactory).filter((key) => typeof actionFactory[key] === 'function')) registerListed('factory:createSelfActionLog.' + name)
const audience = root.conversationPrivacy.createAudience({})
for (const name of Object.keys(audience).filter((key) => typeof audience[key] === 'function')) registerListed('factory:createAudience.' + name)
const trust = modules.get('./trust').createTrustState()
for (const name of Object.keys(trust).filter((key) => typeof trust[key] === 'function')) registerListed('factory:createTrustState.' + name)

// MCP：owner / profile / readonly / imagined / 本地模型开关的组合，以及每个枚举和布尔取值。
const MCP_CONFIGS = []
for (const owner of [false, true]) for (const profile of ['full', 'compact']) for (const readonly of [false, true]) {
  for (const imagined of [false, true]) {
    if (imagined && !owner) continue
    for (const local of [false, true]) MCP_CONFIGS.push({ owner, profile, readonly, imagined, local })
  }
}
// 审23-阻断5：工具按名字显式归类，不认识的工具名一律空类别（登记表测试失败），不再默认当展示读取。
const TOOL_CATEGORY = {
  memory_write: '业务写', memory_revise: '业务写', memory_unfinished: '业务写', memory_link: '业务写', memory_chapter: '业务写',
  memory_seal: '管理',
  memory_detail: '展示读取', memory_recall: '展示读取', memory_read: '展示读取', memory_recap: '展示读取', memory_chapters: '展示读取',
  memory_book: '展示读取', memory_waking: '展示读取', memory_recall_local: '展示读取', memory_recall_dual: '展示读取', memory_attention: '展示读取',
  memory_search: '展示读取'
}
const DRAWER_TOOLS = new Set(['memory_unsaid', 'memory_imagined'])
function toolCategory(tool, args) {
  if (DRAWER_TOOLS.has(tool.name)) return args.action && args.action !== 'list' ? '业务写' : '例外'
  return TOOL_CATEGORY[tool.name] || ''
}
function mcpProbe(tool, args, config) { return 'mcp:' + JSON.stringify(config) + '|' + tool.name + ':' + JSON.stringify(args) }
function httpProbe(tool, args) { return 'http:' + tool.name + ':' + JSON.stringify(args) }
for (const config of MCP_CONFIGS) {
  const cfgLabel = JSON.stringify(config)
  const oldPort = process.env.THEN_LATER_LOCAL_RECALL_PORT
  if (config.local) process.env.THEN_LATER_LOCAL_RECALL_PORT = '7419'
  else delete process.env.THEN_LATER_LOCAL_RECALL_PORT
  const tools = buildTools({ mem: '', data: '', lang: 'zh', ...config })
  if (oldPort === undefined) delete process.env.THEN_LATER_LOCAL_RECALL_PORT
  else process.env.THEN_LATER_LOCAL_RECALL_PORT = oldPort
  for (const tool of tools) {
    const baseArgs = tool.inputSchema.properties?.action ? { action: tool.inputSchema.properties.action.enum?.[0] } : {}
    const category = toolCategory(tool, baseArgs)
    register('mcp:' + cfgLabel + ':' + tool.name, category, {
      probe: category === '展示读取' ? mcpProbe(tool, baseArgs, config) : '',
      reason: category === '例外' ? '独立抽屉不读经历；关着的 imagined 工具也不读写任何记忆' : ''
    })
    for (const [field, schema] of Object.entries(tool.inputSchema.properties || {})) {
      const values = Array.isArray(schema.enum) ? schema.enum : schema.type === 'boolean' ? [false, true] : []
      for (const value of values) {
        const args = { ...baseArgs, [field]: value }
        const kind = toolCategory(tool, args)
        register('mcp:' + cfgLabel + ':' + tool.name + '.' + field + '=' + JSON.stringify(value), kind, {
          probe: kind === '展示读取' ? mcpProbe(tool, args, config) : '',
          reason: kind === '例外' ? '独立抽屉不读经历，或工具处于不读写记忆的关闭形态' : ''
        })
      }
    }
  }
}

// 审23-阻断5：命令行和 HTTP 不再手列，直接清点实际的分发表（源码里的 cmd / sub 分支和 pathname 路由）。
// 清出来的每个入口都要在下面的表里有显式类别；表里有、分发表里没有的也算失败。
const CLI_SOURCE = fs.readFileSync(path.join(core, 'bin', 'memory-cli.mjs'), 'utf8')
function cliDispatch(source) {
  const found = new Map()
  const marks = [...source.matchAll(/cmd === '([a-z][a-z-]*)'/g)]
  for (let i = 0; i < marks.length; i += 1) {
    const command = marks[i][1]
    const end = i + 1 < marks.length ? marks[i + 1].index : source.length
    const block = source.slice(marks[i].index, end)
    const subs = [...block.matchAll(/sub === '([a-z][a-z-]*)'/g)].map((m) => m[1])
    if (!found.has(command)) found.set(command, new Set())
    for (const sub of subs) found.get(command).add(sub)
  }
  return found
}
const CLI_FOUND = cliDispatch(CLI_SOURCE)
for (const command of MEMORY_COMMANDS) if (!CLI_FOUND.has(command)) CLI_FOUND.set(command, new Set())
const CLI_CATEGORY = {
  'cli:write': '业务写', 'cli:revise': '业务写', 'cli:unfinished': '业务写', 'cli:link': '业务写',
  'cli:seal': '管理', 'cli:unseal': '管理',
  'cli:detail': '展示读取', 'cli:recall': '展示读取', 'cli:recall-dual': '展示读取', 'cli:recall-local': '展示读取', 'cli:memory-layers': '展示读取',
  'cli:read': '展示读取', 'cli:changed': '展示读取', 'cli:recap': '展示读取', 'cli:book': '展示读取', 'cli:waking': '展示读取', 'cli:memory': '展示读取',
  'cli:export': '原始运维', 'cli:import': '原始运维', 'cli:purge': '原始运维', 'cli:doctor': '原始运维',
  'cli:chapter open': '业务写', 'cli:chapter rename': '业务写', 'cli:chapter close': '业务写', 'cli:chapter list': '展示读取',
  'cli:unsaid leave': '业务写', 'cli:unsaid spoken': '业务写', 'cli:unsaid discard': '业务写', 'cli:unsaid list': ['例外', '独立抽屉不读经历，且有会话权限'],
  'cli:imagined leave': '业务写', 'cli:imagined letgo': '业务写', 'cli:imagined list': ['例外', '独立抽屉不读经历，且有会话权限'],
  'cli:prompt get': '不读记忆', 'cli:prompt set': '不读记忆', 'cli:prompt history': '不读记忆', 'cli:prompt revert': '不读记忆',
  'cli:settings get': '不读记忆', 'cli:settings set': '不读记忆'
}
const seenCli = new Set()
for (const [command, subs] of [...CLI_FOUND].sort()) {
  for (const sub of subs.size ? [...subs].sort() : [null]) {
    const id = 'cli:' + command + (sub ? ' ' + sub : '')
    seenCli.add(id)
    const value = CLI_CATEGORY[id]
    const [category, reason] = value === undefined ? ['', ''] : Array.isArray(value) ? value : [value, '']
    register(id, category, { probe: category === '展示读取' ? id : '', reason })
  }
}
test('审23-阻断5 命令行：分发表里的每个命令 / 子命令都显式归类，表里没有多余项', () => {
  assert.deepEqual(Object.keys(CLI_CATEGORY).filter((id) => !seenCli.has(id)).sort(), [], '登记了分发表里没有的命令')
  assert.ok(seenCli.has('cli:chapter list') && seenCli.has('cli:doctor'), '分发表清点要真的读到 memory-cli.mjs 的分支')
})

const SERVE_SOURCE = fs.readFileSync(path.join(core, 'bin', 'serve.mjs'), 'utf8')
const API_VERSION_IN_SOURCE = /(?:export )?const API_VERSION = '([^']+)'/.exec(SERVE_SOURCE)?.[1] || ''
const HTTP_FOUND = new Set()
for (const m of SERVE_SOURCE.matchAll(/pathname === '([^']+)'(?!\s*\+)/g)) HTTP_FOUND.add(m[1])
for (const m of SERVE_SOURCE.matchAll(/pathname === '\/' \+ API_VERSION \+ '([^']+)'/g)) HTTP_FOUND.add('/' + API_VERSION_IN_SOURCE + m[1])
const HTTP_CATEGORY = { '/healthz': '不读记忆', '/v1/info': '不读记忆', '/v1/tools': '不读记忆', '/v1/metrics': '不读记忆', '/v1/doctor': '原始运维' }
for (const route of [...HTTP_FOUND].sort()) register('http:GET ' + route, HTTP_CATEGORY[route] || '')
test('审23-阻断5 HTTP：路由从服务源码里清点，固定路由都显式归类，工具路由逐个工具登记', () => {
  assert.ok(API_VERSION_IN_SOURCE, '没读到 API_VERSION')
  assert.deepEqual(Object.keys(HTTP_CATEGORY).filter((route) => !HTTP_FOUND.has(route)).sort(), [], '登记了服务里没有的路由')
  assert.match(SERVE_SOURCE, /const prefix = '\/' \+ API_VERSION \+ '\/tools\/'/, '工具路由的前缀变了：下面按工具清点的登记要跟着改')
})
for (const tool of buildTools({ mem: '', data: '', owner: true, imagined: true, readonly: false, profile: 'full', lang: 'zh' })) {
  const variants = [{}]
  for (const [field, schema] of Object.entries(tool.inputSchema.properties || {})) {
    if (Array.isArray(schema.enum)) for (const value of schema.enum) variants.push({ [field]: value })
    else if (schema.type === 'boolean') for (const value of [false, true]) variants.push({ [field]: value })
  }
  for (const args of variants) {
    const category = toolCategory(tool, args)
    register('http:POST /v1/tools/' + tool.name + ':' + JSON.stringify(args), category, {
      probe: category === '展示读取' ? httpProbe(tool, args) : '',
      reason: category === '例外' ? '独立抽屉不读经历，或关闭形态不碰记忆' : ''
    })
  }
}

// 独立脚本：自动清点 tools/ 顶层和 adapters/。新脚本没有显式归类就失败。
// 基准、评测、迁移、备份都归原始运维；star-map 是展示导出，必须过同一金丝雀。
const SCRIPT_OPS = new Set([
  'admin.mjs', 'backup.mjs', 'bench-growth.mjs', 'bench-recall.mjs', 'bench-scale.mjs', 'bench-storage.mjs',
  'contract-baseline.mjs', 'daily-backup.mjs', 'development-recall-fixture.mjs', 'doctor.mjs', 'eval-candidates.mjs',
  'eval-cue.mjs', 'eval-dual-recall.mjs', 'eval-e2e.mjs', 'eval-local-recall.mjs', 'eval-locomo.mjs', 'eval-longmemeval.mjs',
  'eval-pa-mem-bench.mjs', 'eval-recall-acceptance.mjs', 'eval-recall.mjs', 'eval-v2.mjs', 'fabrication-watch.mjs',
  'fake-memory-probe.mjs', 'gen-eval-v2.mjs', 'her-own-time.mjs', 'her-self-facts.mjs', 'metrics.mjs',
  'migrate-drill.mjs', 'migrate-later-events.mjs', 'migrate-recall-events.mjs', 'migrate-storage.mjs',
  'nightly-consolidate.mjs', 'ollama-embed.mjs', 'ops-drill.mjs', 'preflight.mjs', 'privacy-canary.mjs',
  'restore-check.mjs', 'self-profile-candidates.mjs', 'self-summary.mjs', 'threads-shadow.mjs',
  'virtual-harness.mjs', 'whale-eval.mjs',
  // 统一身份 ③ 3.1 新增的运维入口：核对 / 补写封存日志、无损重签 sources。只给件数和关系，属原始运维
  'check-seal-storage.mjs', 'repair-seal-events.mjs', 'resign-storage.mjs'
])
const SCRIPT_NO_MEMORY = new Set([
  'app-guard.mjs', 'check-syntax.mjs', 'isolated-acceptance.mjs', 'longmemeval-to-jsonl.mjs',
  'old-packages.mjs', 'pack-desk-setup.mjs', 'render-locomo-report.mjs', 'render-longmemeval-report.mjs', 'render-pa-mem-bench-report.mjs',
  'run-tests.mjs', 'sync-dsh-core.mjs'
])
const toolsDir = path.resolve(core, '../../tools')
for (const script of fs.readdirSync(toolsDir).filter((name) => name.endsWith('.mjs')).sort()) {
  if (script === 'star-map.mjs') continue
  const category = SCRIPT_OPS.has(script) ? '原始运维' : SCRIPT_NO_MEMORY.has(script) ? '不读记忆' : ''
  register('script:tools/' + script, category)
}
register('script:tools/star-map.mjs:generateStarMap', '展示读取', { probe: 'script:star-map' })
register('script:tools/star-map.mjs:writeStarMap', '展示读取', { probe: 'script:star-map-write' })
register('script:tools/star-map.mjs:buildGraph', '纯函数')
register('script:tools/star-map.mjs:layoutGraph', '纯函数')
register('script:tools/star-map.mjs:resolveMemoryDir', '不读记忆')
const adaptersDir = path.resolve(core, '../../adapters')
const ADAPTER_WRAPPERS = new Set(['cli/memory-cli.mjs', 'mcp/mcp.mjs', 'python/then_later.py', 'python/then_later_http.py',
  // 以前的文件名，只转到上面几个
  'mcp/whale-memory-mcp.mjs', 'python/whale_memory.py', 'python/whale_memory_http.py'])
const ADAPTER_OPS = new Set(['python/smoke.py', 'python/smoke_http.py'])
const adapterFiles = []
const walkAdapters = (relative = '') => {
  for (const entry of fs.readdirSync(path.join(adaptersDir, relative), { withFileTypes: true })) {
    const name = relative ? relative + '/' + entry.name : entry.name
    if (entry.isDirectory()) walkAdapters(name)
    else if (/\.(?:mjs|py)$/.test(entry.name)) adapterFiles.push(name)
  }
}
walkAdapters()
for (const script of adapterFiles.sort()) {
  const wrapper = ADAPTER_WRAPPERS.has(script)
  register('script:adapters/' + script, wrapper ? '例外' : ADAPTER_OPS.has(script) ? '原始运维' : '', {
    reason: wrapper ? '客户端或薄包装；实际 CLI、MCP、HTTP 命令面已分别自动清点并执行探针' : ''
  })
}

test('审23-阻断5 没写进登记表的新入口不会被默认归类（以前会按模块默认成纯函数 / 原始运维 / 展示读取）', () => {
  for (const id of ['export:./self-experience.未登记的新函数', 'export:./hybrid-recall.未登记的新函数', 'root:cueTable.未登记的新函数',
    'class:./storage/file-backend.FileBackend.未登记的新方法', 'factory:createCueGate.未登记的新方法', 'export:./archive.未登记的新函数']) {
    assert.deepEqual(categoryOf(id), ['', ''], id)
  }
  assert.equal(toolCategory({ name: 'memory_未登记的新工具' }, {}), '')
  assert.equal(toolCategory({ name: 'memory_unsaid' }, { action: 'list' }), '例外')
})

test('②-2.3 登记表：公开面全部归类，类别合法且展示读取都有探针', (t) => {
  t.after(() => safeRemove(factoryTmp))
  const unknown = [...entries.values()].filter((entry) => !entry.category)
  assert.deepEqual(unknown.map((entry) => entry.id), [])
  // 审23-阻断5：表里写了、库里已经没有的入口也算失败
  assert.deepEqual(Object.keys(REGISTRY).filter((id) => !seenRegistry.has(id)).sort(), [], '登记表里有库里已经不存在的入口')
  assert.ok(entries.size > 500, '实际登记 ' + entries.size + ' 项')
  for (const entry of entries.values()) {
    assert.ok(CATEGORIES.has(entry.category), entry.id)
    if (entry.category === '展示读取') assert.ok(entry.probe, entry.id)
  }
})

// ── 可执行门禁 / 金丝雀 ────────────────────────────────────────────────
const MARK = {
  id: 'exp_CANARY_CUR_7F3A', old: 'FORMER_CANARY_OLD_7F3A', body: 'CANARY_BODY_7F3A',
  later: 'CANARY_LATER_7F3A', fact: 'CANARY_FACT_7F3A', unfinished: 'CANARY_UNFINISHED_7F3A'
}
const MARKERS = Object.values(MARK)
function makeWorld(t, { claim = true } = {}) {
  const data = tmpDir('whale-read-gate-world-')
  t.after(() => safeRemove(data))
  const dir = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(dir, { recursive: true })
  const at = new Date().toISOString()
  const day = new Date().toLocaleDateString('sv-SE')
  const row = (id, text, extra = {}) => ({ id, at, day, author: 'self', source: 'own-time', kind: '其它', weight: 'normal', status: 'kept', later: [], then: { text, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: null }, ...extra })
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl'), [
    row('exp_VISIBLE', '普通可见正文'),
    row(MARK.id, MARK.body, { ...(claim ? { formerId: MARK.old } : {}), then: { text: MARK.body, scene: '', feeling: [], thought: '当时', unfinished: MARK.unfinished, quote: null, state: null } }),
    row('exp_SHARED_A', '共用旧 id 甲', { formerId: MARK.old }),
    row('exp_SHARED_B', '共用旧 id 乙', { formerId: MARK.old })
  ].map(JSON.stringify).join('\n') + '\n')
  fs.writeFileSync(path.join(dir, 'later-events.jsonl'), [
    { id: MARK.old, at, day, thought: MARK.later, reason: '' },
    { id: MARK.id, at, day, thought: MARK.later, reason: '' }
  ].map(JSON.stringify).join('\n') + '\n')
  fs.writeFileSync(path.join(dir, 'fact-events.jsonl'), JSON.stringify({ v: 1, type: 'fact_set', id: 'fact_CANARY', key: '金丝雀.正文', value: MARK.fact, expId: MARK.id, at, day }) + '\n')
  fs.writeFileSync(path.join(dir, 'chapter-events.jsonl'), JSON.stringify({ id: 'ch_CANARY', at, day, action: 'open', name: '金丝雀章节', from: day, to: day, note: '' }) + '\n')
  fs.writeFileSync(path.join(dir, 'seal-events.jsonl'), JSON.stringify({ id: MARK.id, at, day, action: 'seal', note: '' }) + '\n')
  return { data, dir, id: MARK.id }
}
function unseal(world) {
  const result = exp.setSealed(world.dir, { id: world.id, sealed: false })
  assert.equal(result.ok, true)
}
function corrupt(world, kind) {
  const name = kind === 'seal' ? 'seal-events.jsonl' : kind === 'tomb' ? 'tombstones.jsonl' : 'self-experience.jsonl'
  fs.appendFileSync(path.join(world.dir, name), '{bad\n')
}
const ERROR_CODE = { seal: 'SEAL_EVENTS_CORRUPT', tomb: 'TOMBSTONES_CORRUPT', experience: 'EXPERIENCE_CORRUPT' }
// 主动查询档（searchMemory / memory_search）的两处不同，都是它的设计：
// 1. 库坏了一律报 SEARCH_STORE_UNREADABLE，不细分是哪个文件坏（照样 fail closed，不交任何内容）；
// 2. 带 formerId（认领过旧 id）的行整行进不来，所以金丝雀那条不认领旧 id，否则解封后的正对照永远看不到它。
// 退化探针用一个查不到东西的查询：空查询是参数错，走不到读库。
const SEARCH_MISS = '查不到的东西'
const SEARCH_GATE = { world: { claim: false }, codes: { seal: 'SEARCH_STORE_UNREADABLE', tomb: 'SEARCH_STORE_UNREADABLE', experience: 'SEARCH_STORE_UNREADABLE' } }
function dump(value) {
  return JSON.stringify(value, (key, item) => item instanceof Map ? Object.fromEntries(item) : item instanceof Set ? [...item] : typeof item === 'function' ? '[function]' : item)
}
async function expectCode(promise, code) {
  await assert.rejects(Promise.resolve().then(promise), (error) => error.code === code)
}

const probes = new Map()
function probe(key, run, options = {}) { probes.set(key, { key, run, ...options }) }
function libraryProbe(sub, name, run, options = {}) { probe('library:' + sub + '.' + name, run, options) }

libraryProbe('./self-experience', 'loadAll', async (w, degenerate) => exp.loadAll(w.dir))
libraryProbe('./self-experience', 'currentView', async (w, degenerate) => exp.currentView(w.dir, degenerate ? '' : MARK.id))
libraryProbe('./self-experience', 'readTimeline', async (w, degenerate) => exp.readTimeline(w.dir, { limit: degenerate ? 0 : 50 }))
libraryProbe('./self-experience', 'recall', async (w, degenerate) => exp.recall(w.dir, degenerate ? '' : MARK.body, { limit: degenerate ? 0 : 10 }))
libraryProbe('./self-experience', 'recallForContext', async (w, degenerate) => exp.recallForContext(w.dir, degenerate ? '' : MARK.body, { max: 10 }))
libraryProbe('./self-experience', 'pendingLegacyEvents', async (w) => exp.pendingLegacyEvents(w.dir))
libraryProbe('./self-experience', 'page', async (w, degenerate) => exp.page(w.dir, { limit: degenerate ? 0 : 50 }))
libraryProbe('./self-experience', 'iterate', async (w, degenerate) => {
  const iterator = exp.iterate(w.dir)
  const rows = []
  // 真的调用 next()，包括耗尽那一次；不允许只检查生成器对象。
  for (;;) { const one = await iterator.next(); if (one.done) break; rows.push(one.value) }
  return rows
})
libraryProbe('./self-memory', 'loadExperiences', async (w) => selfMemory.loadExperiences(w.dir))
libraryProbe('./self-memory', 'recall', async (w, degenerate) => selfMemory.recall(w.dir, degenerate ? '' : MARK.body, { limit: degenerate ? 0 : 10 }))
libraryProbe('./waking', 'buildWakingBlock', async (w) => waking.buildWakingBlock(w.data, 'local:owner', { strict: true }))
libraryProbe('./recap', 'recap', async (w) => recapLib.recap(w.dir))
libraryProbe('./book', 'renderBook', async (w) => book.renderBook(w.dir))
libraryProbe('./changed', 'changedSince', async (w, degenerate) => changedSince(w.dir, { limit: degenerate ? 0 : 10, days: 30 }))
libraryProbe('./injection', 'surface', async (w, degenerate) => surface(w.dir, { chatKey: 'local:owner', text: degenerate ? '' : MARK.body }))
for (const name of ['readAll', 'readFacts', 'currentFacts', 'historyOf']) {
  probe('fact:' + name, async (w, degenerate) => name === 'readAll' ? factKey.readAll(w.dir) : name === 'readFacts' ? factKey.readFacts(w.dir) : name === 'currentFacts' ? factKey.currentFacts(w.dir) : factKey.historyOf(w.dir, '金丝雀.正文'))
}
probe('fact:factsForExp', async (w) => factKey.factsForExp(w.dir, MARK.id))
probe('layers:readLayers', async (w) => readLayers(w.dir))
probe('layers:visibleEvents', async (w) => visibleEvents(w.dir))
probe('script:star-map', async (w) => generateStarMap(w.dir))
probe('script:star-map-write', async (w) => {
  const out = path.join(w.data, 'map.html')
  const { writeStarMap } = await import('../tools/star-map.mjs')
  writeStarMap(w.dir, out)
  return fs.readFileSync(out, 'utf8')
})
probe('root:recallWithCandidates', async (w, degenerate) => recallWithCandidates(w.dir, degenerate ? '' : MARK.body, { limit: degenerate ? 0 : 10, k: 5 }))
probe('root:recallDetail', async (w, degenerate) => recallDetail(w.dir, degenerate ? '呢' : MARK.body + ' 是什么'))
probe('root:searchMemory', async (w, degenerate) => searchMemory(w.dir, degenerate ? SEARCH_MISS : MARK.body, { allows: () => true }), SEARCH_GATE)
// refreshVectors 自己只回几个数，原文是交给 embed 的，所以看 embed 收到了什么
probe('root:refreshVectors', async (w) => {
  const sent = []
  await root.refreshVectors(w.dir, { embedKind: 'gate', embed: (texts) => { sent.push(...texts); return texts.map(() => [1]) } })
  return sent
}, SEARCH_GATE)
probe('root:explainRecall', async (w, degenerate) => root.explainRecall(w.dir, degenerate ? '' : MARK.body, { limit: degenerate ? 0 : 10 }))
probe('factory:active', async (w) => activeFactory(w.dir, { chatKey: 'local:owner', allows: () => true })({ turn: 1, trigger: 'wake' }))
probe('factory:active-return', async (w) => activeFactory(w.dir, { chatKey: 'local:owner', allows: () => true })({ turn: 1, trigger: 'wake' }))

async function withFakeModel(run) {
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    const schema = body.response_format?.json_schema?.name || ''
    let token = '1'
    if (body.grammar?.includes('A') && body.grammar?.includes('B')) token = 'B'
    else if (schema === 'evidence') token = JSON.stringify({ quote: MARK.body, verdict: '支持' })
    else if (schema === 'premise') token = JSON.stringify({ slot: '正文', claim: '正文', actual: MARK.body, verdict: '成立', passage: 1 })
    else if (schema === 'comparison') token = JSON.stringify({ actual: MARK.body, unsupported: '', verdict: '一致' })
    else if (schema === 'reflection_source') token = JSON.stringify({ answer: MARK.body, passage: 1 })
    else if (schema === 'event_lookup') token = JSON.stringify({ answer: MARK.body, event: 1 })
    else if (schema === 'event_witness') token = JSON.stringify({ written: MARK.body, comparison: '一致', verdict: '支持', passage: 1 })
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: token }, logprobs: { content: [{ logprob: 0 }] } }] }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  try { return await run(server.address().port) } finally { await new Promise((resolve) => server.close(resolve)) }
}
probe('root:recallLocal', async (w, degenerate) => withFakeModel((port) => root.recallLocal(w.dir, degenerate ? '' : MARK.body, { port, limit: degenerate ? 0 : 3, review: 'event' })))
probe('external:dual', async (w, degenerate) => withFakeModel((port) => root.dualRecall.recallDual(w.dir, degenerate ? '' : MARK.body, { port, deep: false })))

const TOOL_DEFAULTS = {
  memory_detail: { query: '呢' }, memory_recall: {}, memory_read: {}, memory_recap: {}, memory_chapters: {}, memory_book: {}, memory_waking: { peek: true },
  memory_recall_local: { query: '' }, memory_recall_dual: { query: '' }, memory_attention: { turn: 1, trigger: 'wake' },
  memory_search: { query: SEARCH_MISS }
}
function toolArgs(name, args, degenerate) {
  const out = { ...(TOOL_DEFAULTS[name] || {}), ...args }
  if (name === 'memory_detail') out.query = degenerate ? '呢' : MARK.body + ' 是什么'
  if (['memory_recall', 'memory_recall_local', 'memory_recall_dual'].includes(name)) {
    out.query = degenerate ? '' : MARK.body
    if (name !== 'memory_recall_dual') out.limit = degenerate ? 0 : 10   // 它没有 limit 这个参数，多给会被拒
  }
  // 审23-阻断5：退化探针保留被测的模式参数（candidates、ranker 等），不删也不改成 literal；
  // 否则「candidates: true + 坏日志 + 空查询」这条路径根本没被测到。
  if (name === 'memory_read') out.limit = degenerate ? 0 : 50
  if (name === 'memory_search') out.query = degenerate ? SEARCH_MISS : MARK.body
  if (name === 'memory_waking') out.peek = true
  if (name === 'memory_attention') { out.turn = 1; if (degenerate) { out.trigger = 'wake'; out.text = '' } else if (out.trigger === 'wake') out.text = '' ; else out.text = MARK.body }
  return out
}
function parseMcpKey(key, prefix) {
  const rest = key.slice(prefix.length)
  const cut = rest.indexOf(':')
  return { name: rest.slice(0, cut), args: JSON.parse(rest.slice(cut + 1)) }
}
function chapterCount(result) {
  return result.chapters.find((chapter) => chapter.id === 'ch_CANARY')?.experiences ?? 0
}
for (const key of new Set([...entries.values()].map((entry) => entry.probe).filter(Boolean))) {
  if (probes.has(key)) continue
  if (key.startsWith('mcp:')) {
    const rest = key.slice('mcp:'.length)
    const cut = rest.indexOf('|')
    const config = JSON.parse(rest.slice(0, cut))
    const { name, args } = parseMcpKey('mcp:' + rest.slice(cut + 1), 'mcp:')
    probe(key, async (w, degenerate) => {
      const run = async (port) => {
        const old = process.env.THEN_LATER_LOCAL_RECALL_PORT
        if (port || name === 'memory_attention') process.env.THEN_LATER_LOCAL_RECALL_PORT = String(port || 7419)
        try {
          // 每个 owner / profile / readonly / imagined / local 组合都实际执行，不只登记工具名。
          const handle = createServer({ data: w.data, mem: w.dir, lang: 'zh', ...config })
          const reply = await handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: toolArgs(name, args, degenerate) } })
          const result = reply.result.structuredContent
          if (result?.ok === false) throw Object.assign(new Error(result.error), { code: result.code })
          return result
        } finally { if (old === undefined) delete process.env.THEN_LATER_LOCAL_RECALL_PORT; else process.env.THEN_LATER_LOCAL_RECALL_PORT = old }
      }
      return ['memory_recall_local', 'memory_recall_dual'].includes(name) || (name === 'memory_attention' && args.trigger === 'message') ? withFakeModel(run) : run(null)
    }, name === 'memory_chapters' ? { count: chapterCount } : name === 'memory_search' ? SEARCH_GATE : {})
    continue
  }
  if (key.startsWith('http:')) {
    const { name, args } = parseMcpKey(key, 'http:')
    probe(key, async (w, degenerate) => {
      const run = async (port) => {
        const old = process.env.THEN_LATER_LOCAL_RECALL_PORT
        if (port || name === 'memory_attention') process.env.THEN_LATER_LOCAL_RECALL_PORT = String(port || 7419)
        try {
          const token = 'read-gate-token-' + 'x'.repeat(32)
          const app = createApp({ data: w.data, mem: w.dir, owner: true, readonly: false, lang: 'zh', token }, { logError: () => {} })
          const reply = await app.handle({ method: 'POST', url: '/v1/tools/' + name, headers: { host: '127.0.0.1', authorization: 'Bearer ' + token, 'content-type': 'application/json' }, body: JSON.stringify(toolArgs(name, args, degenerate)) })
          if (reply.status >= 400) throw Object.assign(new Error(reply.body.error?.message), { code: reply.body.error?.detail || reply.body.error?.code })
          const result = reply.body.result
          if (result?.ok === false) throw Object.assign(new Error(result.error), { code: result.code })
          return result
        } finally { if (old === undefined) delete process.env.THEN_LATER_LOCAL_RECALL_PORT; else process.env.THEN_LATER_LOCAL_RECALL_PORT = old }
      }
      return ['memory_recall_local', 'memory_recall_dual'].includes(name) || (name === 'memory_attention' && args.trigger === 'message') ? withFakeModel(run) : run(null)
    }, name === 'memory_chapters' ? { count: chapterCount } : name === 'memory_search' ? SEARCH_GATE : {})
  }
}

const CLI = path.join(core, 'bin', 'memory-cli.mjs')
function cliArgs(command, w, degenerate, port) {
  const base = [...command.split(' '), '--data', w.data]
  if (command === 'detail') return [...base, '--query', degenerate ? '呢' : MARK.body + ' 是什么']
  if (command === 'recall') return [...base, '--query', degenerate ? '' : MARK.body, '--limit', degenerate ? '0' : '10']
  if (command === 'read') return [...base, '--limit', degenerate ? '0' : '50']
  if (command === 'memory') return [...base, '--query', degenerate ? '' : MARK.body, '--limit', degenerate ? '0' : '10']
  if (command === 'changed') return [...base, '--limit', degenerate ? '0' : '10']
  if (command === 'memory-layers') return [...base, '--layer', 'all', '--limit', degenerate ? '0' : '50']
  if (command === 'recall-local') return [...base, '--port', String(port), '--query', degenerate ? '' : MARK.body, '--review', 'event', '--limit', degenerate ? '0' : '3']
  if (command === 'recall-dual') return [...base, '--port', String(port), '--query', degenerate ? '' : MARK.body]
  if (command === 'waking') return [...base, '--peek', 'true']
  return base
}
async function runCli(command, w, degenerate, port = 1) {
  const args = cliArgs(command, w, degenerate, port)
  const result = await new Promise((resolve) => execFile(process.execPath, [CLI, ...args], { encoding: 'utf8', timeout: 20000 }, (error, stdout, stderr) => resolve({ error, stdout, stderr })))
  let body = null
  try { body = JSON.parse(result.stdout) } catch { }
  if (result.error || body?.ok === false) throw Object.assign(new Error(body?.error || result.stderr || result.error), { code: body?.code || 'CLI_FAILED' })
  return body
}
for (const key of new Set([...entries.values()].map((entry) => entry.probe).filter((probeKey) => probeKey.startsWith('cli:')))) {
  const command = key.slice(4)
  probe(key, async (w, degenerate) => ['recall-local', 'recall-dual'].includes(command) ? withFakeModel((port) => runCli(command, w, degenerate, port)) : runCli(command, w, degenerate),
    command === 'chapter list' ? { count: chapterCount } : {})
}

const neededProbes = new Set([...entries.values()].filter((entry) => entry.category === '展示读取').map((entry) => entry.probe))
test('②-2.3 每个展示读取都有可执行探针，没有漏登记或空探针', () => {
  assert.deepEqual([...neededProbes].filter((key) => !probes.has(key)).sort(), [])
})

for (const key of [...neededProbes].sort()) {
  test('②-2.3 门禁 + 正对照 + 解封金丝雀：' + key, { timeout: 30000 }, async (t) => {
    const definition = probes.get(key)
    assert.ok(definition, key)
    for (const kind of ['seal', 'tomb', 'experience']) {
      const world = makeWorld(t, definition.world)
      corrupt(world, kind)
      await expectCode(() => definition.run(world, true), definition.codes?.[kind] || ERROR_CODE[kind])
    }

    const world = makeWorld(t, definition.world)
    const beforeValue = await definition.run(world, false)
    if (definition.count) {
      assert.equal(typeof definition.count(beforeValue), 'number')
      unseal(world)
      const afterValue = await definition.run(world, false)
      assert.equal(definition.count(afterValue) - definition.count(beforeValue), 1, '解封前后章节件数必须精确差 1')
      return
    }
    const before = dump(beforeValue)
    for (const marker of MARKERS) assert.equal(before.includes(marker), false, '封存时泄露 ' + marker)
    unseal(world)
    const after = dump(await definition.run(world, false))
    assert.ok(MARKERS.some((marker) => after.includes(marker)), '解封后仍看不到任何金丝雀，入口没有真正读到它')
  })
}
