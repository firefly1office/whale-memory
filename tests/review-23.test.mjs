// 统一身份 ②③ 代码审第 1 轮（code-review-23-1.md）的回归用例。测试名都带「审23-…」。
// 全部用临时目录和虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'
import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as chapterEvents from '../packages/core/lib/chapter-events.js'
import * as factKey from '../packages/core/lib/fact-key.js'
import * as sealEvents from '../packages/core/lib/seal-events.js'
import * as unfinishedEvents from '../packages/core/lib/unfinished-events.js'
import * as linkEvents from '../packages/core/lib/link-events.js'
import { explainRecall } from '../packages/core/lib/recall-explain.js'
import { surface } from '../packages/core/lib/injection.js'
import { buildCueTable } from '../packages/core/lib/cue-table.js'
import { internals as readHook } from '../packages/core/lib/consistent-read.js'
import { exportArchive, importArchive, internals as archiveHook } from '../packages/core/lib/archive.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { withOuterWriteLock, withWriteLock, setWriteLockTimeout } from '../packages/core/lib/file-lock.js'
import { repairSealTail } from '../tools/lib/seal-maintenance.mjs'
import { resignStorage } from '../packages/core/lib/ops/resign-storage.js'
import { createApp } from '../packages/core/bin/whale-memory-serve.mjs'
import { buildTools } from '../packages/core/bin/whale-memory-mcp.mjs'

const repo = path.resolve(import.meta.dirname, '..')
const core = path.join(repo, 'packages/core')
const HAS_SQLITE = typeof process.getBuiltinModule === 'function' && Boolean(process.getBuiltinModule('node:sqlite'))
const sq = HAS_SQLITE ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)
const FULL = { includeSealed: true, reason: 'test:审23' }
const OWNER = 'local:owner'
const TOKEN = 'review-23-token-' + 'x'.repeat(32)

function tmp(t, prefix = 'wm-审23-') {
  const dir = tmpDir(prefix)
  t.after(() => safeRemove(dir))
  return dir
}
function memDir(t) {
  const data = tmp(t)
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  return { data, mem }
}
function migrate(dir) {
  const got = spawnSync(process.execPath, [path.join(repo, 'tools/migrate-storage.mjs'), dir, '--write'], { encoding: 'utf8' })
  assert.equal(got.status, 0, got.stdout + got.stderr)
}
const sealLine = (id, action = 'seal') => JSON.stringify({ id, at: new Date().toISOString(), day: new Date().toLocaleDateString('sv-SE'), action, note: '' })
const readLines = (dir, name) => {
  const file = path.join(dir, name)
  return fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()) : []
}
function snapshot(dir) {
  const out = {}
  if (!fs.existsSync(dir)) return out
  for (const name of fs.readdirSync(dir).sort()) {
    const file = path.join(dir, name)
    if (fs.statSync(file).isFile()) out[name] = fs.readFileSync(file, 'base64')
  }
  return out
}
function hookOnce(fn) {
  let fired = false
  readHook.beforeVerify = (dir, attempt) => {
    if (attempt === 0 && !fired) { fired = true; fn(dir) }
  }
  return () => { readHook.beforeVerify = null }
}

// ---------------------------------------------------------------- 阻断 1

test('审23-阻断1 召回解释：第一次计算作废后，作废那次的统计不混进 visible / counts / nearMisses', (t) => {
  const { mem } = memDir(t)
  exp.addExperience(mem, { text: '灯塔夜航的潮汐表' })
  const sealedLater = exp.addExperience(mem, { text: '灯塔夜航的潮汐表和星图' })
  exp.addExperience(mem, { text: '码头上的风' })
  const stop = hookOnce((dir) => fs.appendFileSync(path.join(dir, 'seal-events.jsonl'), sealLine(sealedLater.id) + '\n'))
  t.after(stop)
  const got = explainRecall(mem, '灯塔夜航', { limit: 1 })
  stop()
  const fresh = explainRecall(mem, '灯塔夜航', { limit: 1 })
  assert.deepEqual(got, fresh, '和封存之后重新解释一次的结果逐字段相同')
  assert.equal(JSON.stringify(got).includes(sealedLater.id), false, '作废那次读到的（现在封存了的）经历不出现')
  assert.equal(Object.values(got.trace.counts).reduce((a, b) => a + b, 0) + got.hits.length, got.trace.visible)
})

test('审23-阻断1 召回解释（混合召回）：两次 recall 读同一个快照，统计只算核验通过的那次', (t) => {
  const { mem } = memDir(t)
  exp.addExperience(mem, { text: '灯塔夜航的潮汐表' })
  const sealedLater = exp.addExperience(mem, { text: '灯塔夜航和潮汐的另一条记录' })
  const stop = hookOnce((dir) => fs.appendFileSync(path.join(dir, 'seal-events.jsonl'), sealLine(sealedLater.id) + '\n'))
  t.after(stop)
  const got = explainRecall(mem, '灯塔夜航', { ranker: 'hybrid', limit: 2 })
  stop()
  assert.deepEqual(got, explainRecall(mem, '灯塔夜航', { ranker: 'hybrid', limit: 2 }))
  assert.equal(JSON.stringify(got).includes(sealedLater.id), false)
})

// ---------------------------------------------------------------- 阻断 2

test('审23-阻断2 注入：线索和召回在同一个一致读里，中途封存的经历不会经由线索的 bestId 带出去', (t) => {
  const { mem } = memDir(t)
  const a = exp.addExperience(mem, { text: '夜里翻完灯塔那一章，守灯人整晚没睡' })
  exp.addExperience(mem, { text: '在海边捡到一只贝壳' })
  const table = buildCueTable(exp.loadAll(mem))
  const stop = hookOnce((dir) => fs.appendFileSync(path.join(dir, 'seal-events.jsonl'), sealLine(a.id) + '\n'))
  t.after(stop)
  const got = surface(mem, { chatKey: OWNER, text: '灯塔守灯人整晚没睡', cueTable: table })
  stop()
  assert.equal(got.block, '')
  assert.equal(JSON.stringify(got).includes(a.id), false, '线索、召回都按封存之后的同一个快照算')
})

test('审23-阻断2 注入：频控只在核验通过之后记一次；作废的那次计算不占次数', (t) => {
  const { mem } = memDir(t)
  exp.addExperience(mem, { text: '夜里翻完灯塔那一章，守灯人整晚没睡' })
  const other = exp.addExperience(mem, { text: '在海边捡到一只贝壳' })
  const table = buildCueTable(exp.loadAll(mem))
  const calls = { allow: 0, note: 0 }
  const gate = { allow: () => { calls.allow += 1; return true }, note: () => { calls.note += 1 } }
  const stop = hookOnce((dir) => fs.appendFileSync(path.join(dir, 'seal-events.jsonl'), sealLine(other.id) + '\n'))
  t.after(stop)
  const got = surface(mem, { chatKey: OWNER, text: '灯塔守灯人整晚没睡', cueTable: table, cueGate: gate, turn: 5, cueMinCover: 0 })
  stop()
  assert.equal(got.reason, 'ok')
  assert.equal(calls.allow, 2, '第一次计算作废、重算了一次')
  assert.equal(calls.note, 1, '频控只记一次')
})

test('审23-阻断2 注入：空文本、线索旁路这些提前返回也过门禁（坏封存日志照实报错）', (t) => {
  const { mem } = memDir(t)
  exp.addExperience(mem, { text: '夜里翻完灯塔那一章' })
  const table = buildCueTable(exp.loadAll(mem))
  fs.appendFileSync(path.join(mem, 'seal-events.jsonl'), '{坏行\n')
  for (const opts of [{ text: '' }, { text: '   ' }, { text: '今天股价', cueTable: table, cuePrefilter: 'any' }]) {
    assert.throws(() => surface(mem, { chatKey: OWNER, ...opts }), (error) => error.code === 'SEAL_EVENTS_CORRUPT', JSON.stringify(opts))
  }
})

sq('审23-阻断2 注入：有库时先核库 / JSONL 封存历史，分叉就拒绝（空文本也一样）', (t) => {
  const { mem } = memDir(t)
  const a = exp.addExperience(mem, { text: '夜里翻完灯塔那一章' })
  fs.writeFileSync(path.join(mem, 'seal-events.jsonl'), sealLine(a.id) + '\n' + sealLine(a.id, 'unseal') + '\n')
  migrate(mem)
  fs.writeFileSync(path.join(mem, 'seal-events.jsonl'), readLines(mem, 'seal-events.jsonl')[0] + '\n') // 库里多一条 JSONL 没有的
  for (const text of ['', '灯塔那一章']) {
    assert.throws(() => surface(mem, { chatKey: OWNER, text }), (error) => error.code === 'STORAGE_SEAL_DIVERGED', JSON.stringify(text))
  }
})

// ---------------------------------------------------------------- 阻断 3

sq('审23-阻断3 重签：JSONL 侧有坏行就拒签，库保持过期，sqlite 读取照旧拒读', async (t) => {
  const { mem } = memDir(t)
  const a = exp.addExperience(mem, { text: '一条经历' })
  fs.writeFileSync(path.join(mem, 'seal-events.jsonl'), sealLine(a.id) + '\n')
  migrate(mem)
  fs.appendFileSync(path.join(mem, 'seal-events.jsonl'), '{坏的封存行\n')
  await assert.rejects(resignStorage(mem, { write: true }), (error) => error.code === 'RESIGN_BAD_LINES')
  assert.throws(() => exp.loadAll(mem, { backend: 'sqlite' }), (error) => error.code === 'STORAGE_STALE', '没有被签成新鲜')
  await assert.rejects(resignStorage(mem, { write: false }), (error) => error.code === 'RESIGN_BAD_LINES', '演练也一样拒绝')
})

sq('审23-阻断3 重签：经历文件有坏行也拒签', async (t) => {
  const { mem } = memDir(t)
  exp.addExperience(mem, { text: '一条经历' })
  migrate(mem)
  fs.appendFileSync(path.join(mem, 'self-experience.jsonl'), '{"broken":\n')
  await assert.rejects(resignStorage(mem, { write: true }), (error) => error.code === 'RESIGN_BAD_LINES')
})

sq('审23-阻断3 补写：JSONL 有坏行时不补，一个字节不改', (t) => {
  const { mem } = memDir(t)
  const a = exp.addExperience(mem, { text: '一条经历' })
  fs.writeFileSync(path.join(mem, 'seal-events.jsonl'), sealLine(a.id) + '\n' + sealLine(a.id, 'unseal') + '\n')
  migrate(mem)
  const [first] = readLines(mem, 'seal-events.jsonl')
  fs.writeFileSync(path.join(mem, 'seal-events.jsonl'), first + '\n{坏行\n') // 去掉尾巴，再加一行坏的：剩下的合法行仍像前缀
  const before = fs.readFileSync(path.join(mem, 'seal-events.jsonl'), 'utf8')
  assert.throws(() => repairSealTail(mem, { write: true }), (error) => error.code === 'SEAL_REPAIR_BAD_LINES' && error.bad === 1)
  assert.equal(fs.readFileSync(path.join(mem, 'seal-events.jsonl'), 'utf8'), before)
})

sq('审23-阻断3 库里的封存行坏了：补写拒绝，默认读取按核不了拒读', (t) => {
  const { mem } = memDir(t)
  const a = exp.addExperience(mem, { text: '一条经历' })
  fs.writeFileSync(path.join(mem, 'seal-events.jsonl'), sealLine(a.id) + '\n')
  migrate(mem)
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(path.join(mem, 'memory.sqlite'))
  try { db.prepare("INSERT INTO events (kind, exp_id, at, json) VALUES ('seal', ?, ?, ?)").run(a.id, new Date().toISOString(), '{"不是封存行":1}') } finally { db.close() }
  assert.throws(() => repairSealTail(mem, { write: true }), (error) => error.code === 'SEAL_REPAIR_BAD_LINES' && error.storeBad === 1)
  assert.throws(() => exp.loadAll(mem), (error) => error.code === 'STORAGE_SEAL_UNVERIFIABLE')
})

// ---------------------------------------------------------------- 阻断 4

test('审23-阻断4 目录还不存在时，章节 / 经历 / 事实的写入也先等目录外的锁，不抢先把目录建出来', (t) => {
  const root = tmp(t)
  const dir = path.join(root, 'memory')
  const previous = setWriteLockTimeout(0)
  t.after(() => setWriteLockTimeout(previous))
  const writes = [
    () => chapterEvents.open(dir, { name: '灯塔月', from: '2026-01-01' }),
    () => exp.addExperience(dir, { text: '不能越过外锁' }),
    () => factKey.setFact(dir, { key: '灯塔.颜色', value: '白' })
  ]
  for (const write of writes) {
    assert.throws(() => withOuterWriteLock(dir, write), (error) => error.code === 'LOCK_TIMEOUT')
    assert.equal(fs.existsSync(dir), false, '外锁被别人拿着时，目录不能被建出来')
  }
})

test('审23-阻断4 章节写入和撤回、导入共用目录写锁（同一调用栈里重入不会自己等自己）', (t) => {
  const { mem } = memDir(t)
  const a = exp.addExperience(mem, { text: '甲' })
  const b = exp.addExperience(mem, { text: '乙' })
  // linkExperiences 在目录写锁里再走事件日志的 decide：重入直接执行
  assert.equal(exp.linkExperiences(mem, { from: a.id, to: b.id, reason: '同一天' }).ok, true)
  const previous = setWriteLockTimeout(0)
  t.after(() => setWriteLockTimeout(previous))
  assert.throws(() => withOuterWriteLock(mem, () => chapterEvents.open(mem, { name: '灯塔月', from: '2026-01-01' })), (error) => error.code === 'LOCK_TIMEOUT')
  assert.equal(fs.existsSync(path.join(mem, 'chapter-events.jsonl')), false)
})

test('审23-阻断4 导入换目录期间另一个进程写章节：等导入装完再写进新目录，导入不失败、写入不丢', async (t) => {
  const root = tmp(t)
  const source = path.join(root, 'source')
  const target = path.join(root, 'target')
  exp.addExperience(source, { text: '备份里的一条' })
  const pkg = exportArchive(source, path.join(root, 'out'), { name: 'pkg' }).dir
  exp.addExperience(target, { text: '现有目录里的一条' })
  const started = path.join(root, 'child-started')
  const script = path.join(root, 'writer.mjs')
  const lib = pathToFileURL(path.join(core, 'lib/chapter-events.js')).href
  fs.writeFileSync(script, `import fs from 'node:fs'\nimport * as chapterEvents from ${JSON.stringify(lib)}\nfs.writeFileSync(${JSON.stringify(started)}, '1')\nconst out = chapterEvents.open(${JSON.stringify(target)}, { name: '换目录时写的章节', from: '2026-01-01' })\nprocess.stdout.write(JSON.stringify(out))\n`)
  let child = null
  let windowSeen = false
  archiveHook.beforeRename = (live) => {
    windowSeen = !fs.existsSync(live)
    child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] })
    const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    const begin = Date.now()
    while (!fs.existsSync(started) && Date.now() - begin < 15000) sleep(20)
    sleep(800) // 让子进程真的走到拿锁那一步
    assert.equal(fs.existsSync(live), false, '换目录窗口里目标目录不能被别人建出来')
  }
  t.after(() => { archiveHook.beforeRename = null })
  const result = importArchive(pkg, target, { force: true })
  archiveHook.beforeRename = null
  assert.equal(result.ok, true)
  assert.equal(windowSeen, true, '钩子确实落在旧目录挪走、新目录没装上的窗口里')
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', (c) => { stdout += c })
  child.stderr.on('data', (c) => { stderr += c })
  const code = await new Promise((resolve) => child.on('close', resolve))
  assert.equal(code, 0, stderr)
  assert.equal(JSON.parse(stdout).ok, true)
  const chapters = readLines(target, 'chapter-events.jsonl').map((line) => JSON.parse(line))
  assert.deepEqual(chapters.map((c) => c.name), ['换目录时写的章节'], '写进了装好的新目录')
  assert.deepEqual(exp.loadAll(target).map((r) => r.then.text), ['备份里的一条'])
  assert.equal(fs.existsSync(path.join(result.backup, 'chapter-events.jsonl')), false, '没有写进被挪走的旧目录')
})

// ---------------------------------------------------------------- 应改 1

test('审23-应改1 HTTP 重放：撤回以后只剩墓碑的经历 id 不再随重放回执交出去；原请求给过的、管理操作照旧', (t) => {
  const { data, mem } = memDir(t)
  const app = createApp({ data, mem, owner: true, readonly: false, lang: 'zh', token: TOKEN }, { logError: () => {} })
  const call = (tool, body, key) => app.handle({ method: 'POST', url: '/v1/tools/' + tool, headers: { host: '127.0.0.1', authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json', 'idempotency-key': key }, body: JSON.stringify(body) })
  const first = call('memory_write', { text: '会被撤回的一条' }, 'k-write')
  const id = first.body.result.id
  assert.ok(id)
  const other = exp.addExperience(mem, { text: '留着的一条' })
  const link = call('memory_link', { from: id, to: other.id, reason: '同一天' }, 'k-link')
  assert.equal(link.body.result.ok, true)
  const seal = call('memory_seal', { id: other.id, sealed: true }, 'k-seal')
  assert.equal(seal.body.result.ok, true)
  eraseExperience(mem, { id, reason: '测试：撤回', actor: 'test' })

  const again = call('memory_write', { text: '会被撤回的一条' }, 'k-write')
  assert.equal(again.headers['Idempotent-Replay'], 'true')
  assert.equal(again.body.result.replayed, true)
  assert.equal(again.body.result.id, undefined, '撤回后只剩墓碑：重放不交出这个 id')
  assert.equal(JSON.stringify(again.body).includes(id), false)

  const linkAgain = call('memory_link', { from: id, to: other.id, reason: '同一天' }, 'k-link')
  assert.equal(linkAgain.body.result.from, id, '原请求逐字给过的 id 可以保留')
  assert.equal(linkAgain.body.result.to, other.id)

  const sealAgain = call('memory_seal', { id: other.id, sealed: true }, 'k-seal')
  assert.equal(sealAgain.body.result.id, other.id, '管理操作的回执原样保留')
  assert.equal(sealAgain.body.result.replayed, true)
})

// ---------------------------------------------------------------- 应改 2

test('审23-应改2 写失败一律带 code；章节结束日期报错不回显存储里的开始日期', (t) => {
  const { data, mem } = memDir(t)
  const opened = chapterEvents.open(mem, { name: '灯塔月', from: '2026-03-17' })
  assert.throws(() => chapterEvents.close(mem, { id: opened.id, to: '2026-01-01' }), (error) => error.code === 'CHAPTER_END_BEFORE_START' && !error.message.includes('2026-03-17'))
  assert.throws(() => chapterEvents.open(mem, { name: '' }), (error) => error.code === 'INVALID_INPUT')
  assert.throws(() => exp.addExperience(mem, { text: '' }), (error) => error.code === 'INVALID_INPUT')
  assert.throws(() => exp.addExperience(mem, { text: '长'.repeat(5000) }), (error) => error.code === 'INVALID_INPUT')
  const a = exp.addExperience(mem, { text: '一条' })
  assert.throws(() => eraseExperience(mem, { id: a.id, reason: '', actor: 'self' }), (error) => error.code === 'INVALID_INPUT')
  assert.throws(() => eraseExperience(mem, { id: a.id, reason: '测试', actor: '' }), (error) => error.code === 'INVALID_INPUT')

  // MCP：库层的公开错误原样转成 { ok:false, code, error }，不拼存储值
  const tools = buildTools({ mem, data, lang: 'zh', owner: true, readonly: false, profile: 'full' })
  const chapterTool = tools.find((tool) => tool.name === 'memory_chapter')
  let mcp
  try { mcp = chapterTool.run({ action: 'close', id: opened.id, to: '2026-01-01' }) } catch (error) { mcp = { thrown: true, code: error.code, message: error.message } }
  assert.equal(mcp.code, 'CHAPTER_END_BEFORE_START')
  assert.equal(JSON.stringify(mcp).includes('2026-03-17'), false)

  // HTTP：输入错误是 400 rejected，带 code，库的原话（只含调用方给的值）照给
  const app = createApp({ data, mem, owner: true, readonly: false, lang: 'zh', token: TOKEN }, { logError: () => {} })
  const res = app.handle({ method: 'POST', url: '/v1/tools/memory_chapter', headers: { host: '127.0.0.1', authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }, body: JSON.stringify({ action: 'close', id: opened.id, to: '2026-01-01' }) })
  assert.equal(res.status, 400)
  assert.equal(res.body.error.code, 'rejected')
  assert.equal(res.body.error.detail, 'CHAPTER_END_BEFORE_START')
  assert.equal(JSON.stringify(res.body).includes('2026-03-17'), false)
})

// ---------------------------------------------------------------- 应改 3

test('审23-应改3 事实：判断前任看不看得见的读取失败时，不抛错（新事实已写），只是不给 supersededBy', (t) => {
  const { mem } = memDir(t)
  const a = exp.addExperience(mem, { text: '码头那天' })
  const first = factKey.setFact(mem, { key: '那天.地点', value: '码头', expId: a.id })
  assert.equal(first.ok, true)
  // 封存日志变成读不出来的目录：前任归属核不了
  fs.mkdirSync(path.join(mem, 'seal-events.jsonl'))
  const second = factKey.setFact(mem, { key: '那天.地点', value: '灯塔' })
  assert.equal(second.ok, true)
  assert.equal(second.noop, false)
  assert.equal('supersededBy' in second, false, '核不清前任看不看得见，就不给')
  assert.equal(readLines(mem, 'fact-events.jsonl').length, 2)
})

test('审23-应改3 事实：封存日志有坏行时也不给 supersededBy（看不清就不说）', (t) => {
  const { mem } = memDir(t)
  const a = exp.addExperience(mem, { text: '码头那天' })
  factKey.setFact(mem, { key: '那天.地点', value: '码头', expId: a.id })
  fs.appendFileSync(path.join(mem, 'seal-events.jsonl'), '{坏行\n')
  const second = factKey.setFact(mem, { key: '那天.地点', value: '灯塔' })
  assert.equal(second.ok, true)
  assert.equal('supersededBy' in second, false)
})

// ---------------------------------------------------------------- 应改 4

const DTS = (name) => fs.readFileSync(path.join(core, 'lib', name), 'utf8')
function declaration(text, fn) {
  const at = text.indexOf('export function ' + fn + '(')
  assert.ok(at >= 0, '找不到声明：' + fn)
  const rest = text.slice(at + 1)
  const next = rest.search(/\n(?:export |\/\*\*)/)
  return next < 0 ? rest : rest.slice(0, next)
}
function typeBody(text, name) {
  const at = text.search(new RegExp('export (?:type|interface) ' + name + '\\b'))
  assert.ok(at >= 0, '找不到类型：' + name)
  const rest = text.slice(at)
  const next = rest.slice(1).search(/\nexport /)
  return next < 0 ? rest : rest.slice(0, next + 1)
}
function assertDeclared(file, fn, results, extraTypes = [], { newRow = false } = {}) {
  const text = DTS(file)
  const decl = declaration(text, fn) + extraTypes.map((name) => typeBody(text, name)).join('\n')
  // newRow：addExperienceChecked 写成时交回的是本次新写的那一行（契约 §3.1-1），不是存储旧行
  if (!newRow) assert.doesNotMatch(declaration(text, fn), /\brow: |\bevent: /, fn + ' 还在承诺已删除的 row / event 字段')
  for (const result of results) {
    for (const key of Object.keys(result)) assert.match(decl, new RegExp('\\b' + key + '\\??:'), file + ' ' + fn + ' 没有声明回执字段 ' + key)
  }
}

test('审23-应改4 公开类型和实际回执一致：新写、空操作、失败三种形状的字段都有声明，旧的 row / event 不再承诺', (t) => {
  const { mem } = memDir(t)
  const a = exp.addExperience(mem, { text: '甲', unfinished: '没弄完' })
  const b = exp.addExperience(mem, { text: '乙' })
  assert.equal(typeof a.id, 'string')
  // fact-key
  const fact = factKey.setFact(mem, { key: '甲.事', value: '一', expId: a.id })
  const fact2 = factKey.setFact(mem, { key: '甲.事', value: '二', expId: a.id })
  const factNoop = factKey.setFact(mem, { key: '甲.事', value: '二', expId: a.id })
  assertDeclared('fact-key.d.ts', 'setFact', [fact, fact2, factNoop], ['FactSetResult'])
  // 章节
  const opened = chapterEvents.open(mem, { name: '灯塔月', from: '2026-01-01' })
  assertDeclared('chapter-events.d.ts', 'open', [opened, chapterEvents.open(mem, { name: '灯塔月', from: '2026-01-01' })])
  assertDeclared('chapter-events.d.ts', 'rename', [chapterEvents.rename(mem, { id: opened.id, name: '灯塔季' }), chapterEvents.rename(mem, { id: opened.id, name: '灯塔季' })])
  assertDeclared('chapter-events.d.ts', 'close', [chapterEvents.close(mem, { id: opened.id, to: '2026-01-31' }), chapterEvents.close(mem, { id: opened.id, to: '2026-01-31' })])
  // 业务写与管理操作
  const revised = exp.reviseExperience(mem, { id: a.id, thought: '后来' })
  const reviseFail = exp.reviseExperience(mem, { id: 'exp_nope', thought: '后来' })
  assertDeclared('self-experience.d.ts', 'reviseExperience', [revised, reviseFail], ['WriteFail'])
  const linked = exp.linkExperiences(mem, { from: a.id, to: b.id, reason: '同一天' })
  assertDeclared('self-experience.d.ts', 'linkExperiences', [linked, exp.linkExperiences(mem, { from: a.id, to: b.id, reason: '同一天' }), exp.linkExperiences(mem, { from: a.id, to: 'exp_nope', reason: 'x' })], ['WriteFail'])
  const decided = exp.setUnfinishedState(mem, { id: a.id, choice: 'done' })
  assertDeclared('self-experience.d.ts', 'setUnfinishedState', [decided, exp.setUnfinishedState(mem, { id: a.id, choice: 'done' }), exp.setUnfinishedState(mem, { id: 'exp_nope', choice: 'done' })], ['WriteFail'])
  const sealed = exp.setSealed(mem, { id: b.id, sealed: true })
  assertDeclared('self-experience.d.ts', 'setSealed', [sealed, exp.setSealed(mem, { id: b.id, sealed: true }), exp.setSealed(mem, { id: 'exp_nope', sealed: true })], ['WriteFail'])
  assertDeclared('self-experience.d.ts', 'addExperienceChecked', [exp.addExperienceChecked(mem, { text: '丙' })], [], { newRow: true })
  // 事件模块的公开 decide / link（原始事件层，不解析身份；这里只核回执形状）
  assertDeclared('seal-events.d.ts', 'decide', [sealEvents.decide(mem, { id: 'exp_raw1', action: 'seal' }), sealEvents.decide(mem, { id: 'exp_raw1', action: 'seal' }), sealEvents.decide(mem, { id: 'exp_raw2', action: 'seal', dryRun: true })])
  assertDeclared('unfinished-events.d.ts', 'decide', [unfinishedEvents.decide(mem, { id: 'exp_raw1', choice: 'done' }), unfinishedEvents.decide(mem, { id: 'exp_raw1', choice: 'done' })])
  assertDeclared('link-events.d.ts', 'link', [linkEvents.link(mem, { from: 'exp_raw1', to: 'exp_raw2', reason: 'x' }), linkEvents.link(mem, { from: 'exp_raw1', to: 'exp_raw2', reason: 'x' })])
  // 失败带 code：类型里的失败形状要有 code
  assert.match(typeBody(DTS('self-experience.d.ts'), 'WriteFail'), /code: string/)
})

// ---------------------------------------------------------------- 应改 5

function sealedPointers(rows) {
  const out = []
  for (const row of rows) {
    for (const field of ['refsInfo', 'citedBy', 'links']) {
      for (const p of row[field] || []) if (p && p.sealed) out.push({ owner: row.id, field, p })
    }
  }
  return out
}
async function threePaths(mem, { sqlite }) {
  const paths = { 'loadAll(file)': exp.loadAll(mem, FULL) }
  const page = await exp.page(mem, { ...FULL, limit: 50 })
  paths['page(file)'] = page.rows
  if (sqlite) paths['loadAll(sqlite)'] = exp.loadAll(mem, { ...FULL, backend: 'sqlite' })
  return paths
}

for (const sqlite of [false, true]) {
  const run = sqlite ? sq : test
  run('审23-应改5 全量视图里指向封存经历的指路精确是 { id, sealed: true }：refsInfo / citedBy / links，三条读取路径' + (sqlite ? '（含 sqlite）' : '（file）'), async (t) => {
    const { mem } = memDir(t)
    const hidden = exp.addExperience(mem, { text: '后来封存的那件事' })
    const linked = exp.addExperience(mem, { text: '和它连着的一件事' })
    const citer = exp.addExperience(mem, { text: '从那件事想到的', refs: [hidden.id] })
    const cited = exp.addExperience(mem, { text: '被封存的那件事引用的' })
    const hiddenCiter = exp.addExperience(mem, { text: '后来也封存了的回想', refs: [cited.id] })
    assert.equal(exp.linkExperiences(mem, { from: hidden.id, to: linked.id, reason: '同一天' }).ok, true)
    assert.equal(exp.setSealed(mem, { id: hidden.id, sealed: true }).ok, true)
    assert.equal(exp.setSealed(mem, { id: hiddenCiter.id, sealed: true }).ok, true)
    if (sqlite) migrate(mem)
    const paths = await threePaths(mem, { sqlite })
    assert.equal(Object.keys(paths).length, sqlite ? 3 : 2)
    for (const [label, rows] of Object.entries(paths)) {
      const pointers = sealedPointers(rows)
      const where = (owner, field) => pointers.filter((x) => x.owner === owner && x.field === field).map((x) => x.p)
      assert.deepEqual(where(linked.id, 'links'), [{ id: hidden.id, sealed: true }], label + ' links')
      assert.deepEqual(where(citer.id, 'refsInfo'), [{ id: hidden.id, sealed: true }], label + ' refsInfo')
      assert.deepEqual(where(cited.id, 'citedBy'), [{ id: hiddenCiter.id, sealed: true }], label + ' citedBy')
      for (const { p } of pointers) assert.deepEqual(Object.keys(p).sort(), ['id', 'sealed'], label + ' 多了字段：' + JSON.stringify(p))
    }
  })
}

// ---------------------------------------------------------------- 建议：3.5 的适用范围

test('审23-建议 3.5 范围：有强旧 id 的经历在「墓碑写完、删行之前」被杀掉，重启后看不见；按保守规则重撤拒绝、零改动', async (t) => {
  const root = tmp(t)
  const dir = path.join(root, 'memory')
  fs.mkdirSync(dir, { recursive: true })
  const at = '2026-12-19T01:00:00.000Z'
  const row = (id, text, extra = {}) => ({ id, at, day: at.slice(0, 10), author: 'self', source: 'own-time', kind: '其它', weight: 'normal', then: { text, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: null }, later: [], status: 'kept', ...extra })
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl'), [row('exp_a', '有旧 id 的那条', { formerId: 'exp_old_a' }), row('exp_b', '其他身份不变')].map((r) => JSON.stringify(r)).join('\n') + '\n')
  fs.writeFileSync(path.join(dir, 'later-events.jsonl'), JSON.stringify({ id: 'exp_old_a', at, day: at.slice(0, 10), thought: '挂在旧 id 上的后记', reason: '' }) + '\n')
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), ['exp_a', 'exp_b'])
  const marker = path.join(root, 'before-delete.json')
  const script = path.join(root, 'crash-erase.mjs')
  const eraseUrl = pathToFileURL(path.join(core, 'lib/erase.js')).href
  fs.writeFileSync(script, `import fs from 'node:fs'\nimport { eraseExperience, internals } from ${JSON.stringify(eraseUrl)}\ninternals.beforeDelete = () => { fs.writeFileSync(${JSON.stringify(marker)}, '{}'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000) }\neraseExperience(${JSON.stringify(dir)}, { id: 'exp_a', reason: 'test', actor: 'test' })\n`)
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += String(chunk) })
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  const started = Date.now()
  while (!fs.existsSync(marker)) {
    if (Date.now() - started > 10000) { child.kill('SIGKILL'); throw new Error('子进程没到删除前钩子：' + stderr) }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  child.kill('SIGKILL')
  assert.equal((await exited).signal, 'SIGKILL')
  // 写锁目录可能留在盘上（进程被杀），下面的重撤靠过时锁回收拿到锁
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), ['exp_b'], '墓碑已落盘：这条看不见，其他身份不变')
  assert.equal(JSON.stringify(exp.loadAll(dir)).includes('挂在旧 id 上的后记'), false)
  const keep = (snap) => Object.fromEntries(Object.entries(snap).filter(([name]) => name.endsWith('.jsonl')))
  const before = keep(snapshot(dir))
  assert.throws(() => eraseExperience(dir, { id: 'exp_a', reason: 'test', actor: 'test' }), (error) => error.code === 'ERASE_SHARED_ALIAS')
  assert.throws(() => eraseExperience(dir, { id: 'exp_old_a', reason: 'test', actor: 'test' }), (error) => error.code === 'ERASE_NEEDS_CURRENT_ID')
  assert.deepEqual(keep(snapshot(dir)), before, '保守拒绝：一个字节不改')
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), ['exp_b'], '拒绝之后也仍然看不见')
})

// ================================================================ 第 2 轮（code-review-23-2.md）

// 在导入「旧目录已挪走、新目录还没装上」的窗口里起一个子进程跑 body；等子进程真的开始、再多等一会儿，让它走到拿锁那一步
function childInWindow(root, body) {
  const started = path.join(root, 'child-started-' + Math.random().toString(36).slice(2))
  const script = path.join(root, 'child-' + Math.random().toString(36).slice(2) + '.mjs')
  const url = (name) => JSON.stringify(pathToFileURL(path.join(core, 'lib', name)).href)
  fs.writeFileSync(script, [
    "import fs from 'node:fs'",
    'import * as exp from ' + url('self-experience.js'),
    'import { eraseExperience } from ' + url('erase.js'),
    'fs.writeFileSync(' + JSON.stringify(started) + ", '1')",
    'const out = {}',
    body,
    'process.stdout.write(JSON.stringify(out))'
  ].join('\n') + '\n')
  const state = { child: null, stdout: '', stderr: '' }
  state.start = () => {
    state.child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] })
    state.child.stdout.on('data', (c) => { state.stdout += c })
    state.child.stderr.on('data', (c) => { state.stderr += c })
    state.closed = new Promise((resolve) => state.child.on('close', resolve))
    const sleep = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
    const begin = Date.now()
    while (!fs.existsSync(started) && Date.now() - begin < 15000) sleep(20)
    sleep(800)
  }
  state.result = async () => {
    const code = await state.closed
    assert.equal(code, 0, state.stderr)
    return JSON.parse(state.stdout)
  }
  return state
}

test('审23b-阻断1 撤回撞上导入换目录：等导入装完再撤，写下墓碑，这条不会在导入后又看得见', async (t) => {
  const root = tmp(t)
  const source = path.join(root, 'source')
  const target = path.join(root, 'target')
  const doomed = exp.addExperience(source, { text: '要撤回的那条' })
  exp.addExperience(source, { text: '留着的那条' })
  const pkg = exportArchive(source, path.join(root, 'out'), { name: 'pkg' }).dir
  exp.addExperience(target, { text: '现有目录里的一条' })
  const child = childInWindow(root, 'out.erase = eraseExperience(' + JSON.stringify(target) + ', { id: ' + JSON.stringify(doomed.id) + ", reason: '测试：换目录时撤回', actor: 'test' })")
  let windowSeen = false
  archiveHook.beforeRename = (live) => { windowSeen = !fs.existsSync(live); child.start() }
  t.after(() => { archiveHook.beforeRename = null })
  assert.equal(importArchive(pkg, target, { force: true }).ok, true)
  archiveHook.beforeRename = null
  assert.equal(windowSeen, true)
  const { erase } = await child.result()
  assert.equal(erase.ok, true)
  assert.equal(erase.alreadyGone, false, '不能因为目录暂时不在就回 alreadyGone')
  assert.equal(readLines(target, 'tombstones.jsonl').length, 1, '墓碑写在装好的新目录里')
  assert.deepEqual(exp.loadAll(target).map((r) => r.then.text), ['留着的那条'])
})

test('审23b-阻断1 上级目录被导入并发建出来：撤回、后记都等导入装完、在锁里做，不在锁外跑写回调', async (t) => {
  const root = tmp(t)
  const source = path.join(root, 'source')
  const target = path.join(root, 'new1', 'new2', 'memory')
  const keep = exp.addExperience(source, { text: '要加后记的那条' })
  const doomed = exp.addExperience(source, { text: '要撤回的那条' })
  const pkg = exportArchive(source, path.join(root, 'out'), { name: 'pkg' }).dir
  assert.equal(fs.existsSync(path.dirname(target)), false, '开始时上级目录不存在')
  const child = childInWindow(root, [
    'out.revise = exp.reviseExperience(' + JSON.stringify(target) + ', { id: ' + JSON.stringify(keep.id) + ", thought: '换目录时写的后记' })",
    'out.erase = eraseExperience(' + JSON.stringify(target) + ', { id: ' + JSON.stringify(doomed.id) + ", reason: '测试', actor: 'test' })"
  ].join('\n'))
  let parentDuringWindow = false
  archiveHook.beforeRename = (live) => { parentDuringWindow = fs.existsSync(path.dirname(live)) && !fs.existsSync(live); child.start() }
  t.after(() => { archiveHook.beforeRename = null })
  assert.equal(importArchive(pkg, target).ok, true)
  archiveHook.beforeRename = null
  assert.equal(parentDuringWindow, true, '窗口里上级目录已被导入建出来、目标目录还不在')
  const out = await child.result()
  assert.equal(out.revise.ok, true, JSON.stringify(out.revise))
  assert.equal(out.erase.ok, true)
  assert.equal(out.erase.alreadyGone, false)
  const rows = exp.loadAll(target)
  assert.deepEqual(rows.map((r) => r.id), [keep.id])
  assert.deepEqual(rows[0].later.map((l) => l.thought), ['换目录时写的后记'], '后记写进了装好的新目录')
})

test('审23b-阻断1 连上级目录都没有：不拿锁也不跑写回调，只给确定的「找不到」，一个目录都不建', (t) => {
  const root = tmp(t)
  const dir = path.join(root, 'no-parent', 'memory')
  const before = snapshot(root)
  let ran = false
  assert.throws(() => withWriteLock(dir, () => { ran = true }), (error) => error.code === 'MEMORY_DIR_MISSING')
  assert.equal(withWriteLock(dir, () => { ran = true; return 'fn' }, { missing: () => 'missing' }), 'missing')
  assert.equal(ran, false, '写回调一次都没跑')
  const id = 'exp_nope'
  for (const [label, res] of [
    ['revise', exp.reviseExperience(dir, { id, thought: '后来' })],
    ['unfinished', exp.setUnfinishedState(dir, { id, choice: 'done' })],
    ['link', exp.linkExperiences(dir, { from: id, to: 'exp_other', reason: 'x' })],
    ['seal', exp.setSealed(dir, { id, sealed: true })]
  ]) {
    assert.deepEqual(res, { ok: false, code: 'EXPERIENCE_NOT_FOUND', error: res.error }, label)
    assert.match(res.error, /exp_nope/, label + ' 只回显调用方给的 token')
  }
  assert.throws(() => exp.markRecalled(dir, id), (error) => error.code === 'EXPERIENCE_NOT_FOUND')
  const erased = eraseExperience(dir, { id, reason: '测试', actor: 'test' })
  assert.equal(erased.alreadyGone, true)
  assert.equal(erased.tombstone, false)
  assert.deepEqual(snapshot(root), before)
  assert.equal(fs.existsSync(path.join(root, 'no-parent')), false)
})

// ---------------------------------------------------------------- 第 2 轮 阻断 2

test('审23b-阻断2 注入：导入换目录、目录暂时不在时，旧线索里后来封存的 id 不从 cue.bestId 带出来', (t) => {
  const root = tmp(t)
  const source = path.join(root, 'source')
  const target = path.join(root, 'target')
  exp.addExperience(source, { text: '在海边捡到一只贝壳' })
  const pkg = exportArchive(source, path.join(root, 'out'), { name: 'pkg' }).dir
  const later = exp.addExperience(target, { text: '夜里翻完灯塔那一章，守灯人整晚没睡' })
  const table = buildCueTable(exp.loadAll(target)) // 宿主早先建的表：那时这条还看得见
  assert.equal(exp.setSealed(target, { id: later.id, sealed: true }).ok, true)
  let during = null
  archiveHook.beforeRename = (live) => {
    assert.equal(fs.existsSync(live), false)
    during = surface(live, { chatKey: OWNER, text: '灯塔守灯人整晚没睡', cueTable: table })
  }
  t.after(() => { archiveHook.beforeRename = null })
  assert.equal(importArchive(pkg, target, { force: true }).ok, true)
  archiveHook.beforeRename = null
  assert.ok(during, '钩子里真的跑了一次注入')
  assert.equal(during.block, '')
  assert.equal(during.cue.bestId, '')
  assert.equal(JSON.stringify(during).includes(later.id), false)
})

test('审23b-阻断2 注入：旧线索里已经撤回（不存在、也不在隐藏集合里）的 id 同样去掉', (t) => {
  const { mem } = memDir(t)
  const gone = exp.addExperience(mem, { text: '夜里翻完灯塔那一章，守灯人整晚没睡' })
  exp.addExperience(mem, { text: '在海边捡到一只贝壳' })
  const table = buildCueTable(exp.loadAll(mem))
  eraseExperience(mem, { id: gone.id, reason: '测试', actor: 'test' })
  const got = surface(mem, { chatKey: OWNER, text: '灯塔守灯人整晚没睡', cueTable: table })
  assert.equal(got.cue.bestId, '')
  assert.equal(JSON.stringify(got).includes(gone.id), false)
})

// ---------------------------------------------------------------- 第 2 轮 应改

test('审23b-应改 章节的非法日历日期、相近检查的非法阈值：库层是带 code 的公开输入错误', (t) => {
  const { data, mem } = memDir(t)
  for (const run of [
    () => chapterEvents.open(mem, { name: '灯塔月', from: '2026-02-30' }),
    () => chapterEvents.open(mem, { name: '灯塔月', from: '2026-01-01', to: '2026-02-31' })
  ]) {
    assert.throws(run, (error) => error.code === 'INVALID_INPUT' && error.publicMessage === true && /2026-02-3/.test(error.message))
  }
  const opened = chapterEvents.open(mem, { name: '灯塔月', from: '2026-01-01' })
  assert.throws(() => chapterEvents.close(mem, { id: opened.id, to: '2026-02-30' }), (error) => error.code === 'INVALID_INPUT')
  for (const similar of [{ threshold: 2 }, { threshold: 0 }, { windowMs: -1 }, { maxCompare: 0 }, { excerptChars: Number.NaN }]) {
    assert.throws(() => exp.addExperienceChecked(mem, { text: '一条' }, { similar }), (error) => error.code === 'INVALID_INPUT' && error.publicMessage === true, JSON.stringify(similar))
  }
  // MCP 外壳原样转成 { ok:false, code }
  const tools = buildTools({ mem, data, lang: 'zh', owner: true, readonly: false, profile: 'full' })
  let res
  try { res = tools.find((tool) => tool.name === 'memory_chapter').run({ action: 'open', name: '灯塔季', from: '2026-02-30' }) } catch (error) { res = { code: error.code } }
  assert.equal(res.code, 'INVALID_INPUT')
})
