import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'

import { tmpDir, safeRemove } from './_safety.mjs'
import { fileVersion } from '../packages/core/lib/file-version.js'
import { internals as readHook } from '../packages/core/lib/consistent-read.js'
import * as exp from '../packages/core/lib/self-experience.js'
import * as recallEvents from '../packages/core/lib/recall-events.js'
import * as sealEvents from '../packages/core/lib/seal-events.js'
import { openBackend } from '../packages/core/lib/storage/backend.js'
import { DB_FILE, openDatabase } from '../packages/core/lib/sqlite-store.js'
import { repairSealTail } from '../tools/lib/seal-maintenance.mjs'
import { resignStorage } from '../packages/core/lib/ops/resign-storage.js'
import { exportArchive, importArchive, internals as archiveHook } from '../packages/core/lib/archive.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { outerWriteLockPath, withOuterWriteLock, setWriteLockTimeout } from '../packages/core/lib/file-lock.js'
import { createActiveMemory } from '../packages/core/lib/active-memory.js'
import { renderBook } from '../packages/core/lib/book.js'
import { checkSealStorage } from '../packages/core/lib/seal-storage.js'

const HAS_SQLITE = typeof process.getBuiltinModule === 'function' && Boolean(process.getBuiltinModule('node:sqlite'))
const sq = HAS_SQLITE ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)
const repo = path.resolve(import.meta.dirname, '..')
const MIGRATE = path.join(repo, 'tools/migrate-storage.mjs')
const FULL = { includeSealed: true, reason: 'test:③' }

function tmp(t, prefix = 'wm-③-') {
  const dir = tmpDir(prefix)
  t.after(() => safeRemove(dir))
  return dir
}
function migrate(dir) {
  const got = spawnSync(process.execPath, [MIGRATE, dir, '--write'], { encoding: 'utf8' })
  assert.equal(got.status, 0, got.stdout + got.stderr)
}
function row(id, text = id, at = '2026-12-19T01:00:00.000Z') {
  return { id, at, day: at.slice(0, 10), author: 'self', source: 'own-time', kind: '其它', weight: 'normal', then: { text, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: null }, later: [], status: 'kept' }
}
function sealRow(id, action = 'seal', at = '2026-12-19T02:00:00.000Z') {
  return { id, at, day: at.slice(0, 10), action, note: '' }
}
function writeRows(dir, name, rows) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, name), rows.map((r) => JSON.stringify(typeof r === 'string' ? JSON.parse(r) : r)).join('\n') + (rows.length ? '\n' : ''), 'utf8')
}
function readJsonl(dir, name) {
  const file = path.join(dir, name)
  if (!fs.existsSync(file)) return []
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim()).map((line) => JSON.parse(line))
}
function appendJsonl(dir, name, value) {
  fs.appendFileSync(path.join(dir, name), JSON.stringify(value) + '\n', 'utf8')
}

// ---------------------------------------------------------------- 3.1 / 3.2

test('③-3.2 版本键识别同长度原地改写，即使 mtime 被改回', (t) => {
  const dir = tmp(t)
  const file = path.join(dir, 'value.txt')
  fs.writeFileSync(file, 'aaaa', 'utf8')
  const before = fileVersion(file)
  const st = fs.statSync(file)
  fs.writeFileSync(file, 'bbbb', 'utf8')
  fs.utimesSync(file, st.atime, st.mtime)
  assert.equal(fs.statSync(file).size, 4)
  assert.notEqual(fileVersion(file), before)
})

test('③-3.2 版本键识别同长度改名替换，即使 mtime 被改回', (t) => {
  const dir = tmp(t)
  const file = path.join(dir, 'value.txt')
  const replacement = path.join(dir, 'replacement.txt')
  fs.writeFileSync(file, 'aaaa', 'utf8')
  fs.writeFileSync(replacement, 'bbbb', 'utf8')
  const before = fileVersion(file)
  const st = fs.statSync(file)
  fs.utimesSync(replacement, st.atime, st.mtime)
  fs.renameSync(replacement, file)
  assert.equal(fs.statSync(file).size, 4)
  assert.notEqual(fileVersion(file), before)
})

test('③-3.2 分页缓存用完整版本键识别同长度原地改写', async (t) => {
  const dir = tmp(t)
  const a = exp.addExperience(dir, { text: 'aaaa' })
  const first = await exp.page(dir, { limit: 1 })
  assert.equal(first.rows[0].then.text, 'aaaa')
  const file = path.join(dir, 'self-experience.jsonl')
  const before = fs.statSync(file)
  const rows = readJsonl(dir, 'self-experience.jsonl')
  rows[0].then.text = 'bbbb'
  writeRows(dir, 'self-experience.jsonl', rows)
  assert.equal(fs.statSync(file).size, before.size)
  fs.utimesSync(file, before.atime, before.mtime)
  const second = await exp.page(dir, { limit: 1 })
  assert.equal(second.rows[0].id, a.id)
  assert.equal(second.rows[0].then.text, 'bbbb')
})

test('③-3.2 想起计数缓存返回复制件，并用完整版本键失效', (t) => {
  const dir = tmp(t)
  writeRows(dir, 'self-experience.jsonl', [row('exp_a')])
  writeRows(dir, 'recall-events.jsonl', [{ id: 'exp_a', at: '2026-12-19T03:00:00.000Z', query: 'a' }])
  const opts = { includeSealed: true, reason: 'test:③-cache' }
  const first = recallEvents.countByExp(dir, opts)
  first.get('exp_a').count = 99
  first.set('exp_fake', { count: 1, lastAt: '' })
  const second = recallEvents.countByExp(dir, opts)
  assert.equal(second.get('exp_a').count, 1)
  assert.equal(second.has('exp_fake'), false)
  const file = recallEvents.eventsFile(dir)
  const beforeStat = fs.statSync(file)
  const old = readJsonl(dir, 'recall-events.jsonl')[0]
  const changed = { ...old, id: 'exp_b', query: 'b' }
  assert.equal(Buffer.byteLength(JSON.stringify(changed)), Buffer.byteLength(JSON.stringify(old)))
  fs.writeFileSync(file, JSON.stringify(changed) + '\n', 'utf8')
  fs.utimesSync(file, beforeStat.atime, beforeStat.mtime)
  const after = recallEvents.countByExp(dir, opts)
  assert.equal(after.has('exp_a'), false)
  assert.equal(after.get('exp_b').count, 1)
})

sq('③-3.1 所有 sqlite 写入口拒绝 dualWrite:false，而且一个字节都不写', (t) => {
  const dir = tmp(t)
  const a = exp.addExperience(dir, { text: '保留这一行' })
  migrate(dir)
  const files = fs.readdirSync(dir).filter((name) => name.endsWith('.jsonl'))
  const before = Object.fromEntries(files.map((name) => [name, fs.readFileSync(path.join(dir, name), 'utf8')]))
  const calls = [
    () => exp.addExperience(dir, { text: '不能写' }, { backend: 'sqlite', dualWrite: false }),
    () => exp.addExperienceChecked(dir, { text: '也不能写' }, { backend: 'sqlite', dualWrite: false }),
    () => exp.reviseExperience(dir, { id: a.id, thought: '不能写' }, { backend: 'sqlite', dualWrite: false }),
    () => exp.setSealed(dir, { id: a.id }, { backend: 'sqlite', dualWrite: false }),
    () => exp.markRecalled(dir, a.id, { backend: 'sqlite', dualWrite: false }),
    () => exp.recall(dir, '保留', { backend: 'sqlite', dualWrite: false })
  ]
  for (const call of calls) assert.throws(call, (error) => error.code === 'DUAL_WRITE_REMOVED')
  for (const name of files) assert.equal(fs.readFileSync(path.join(dir, name), 'utf8'), before[name])
})

sq('③-3.1 没有 node:sqlite 时目录里有库也拒绝默认读取', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '需要核封存' })
  migrate(dir)
  const lib = new URL('../packages/core/lib/self-experience.js', import.meta.url).href
  const script = `import { loadAll } from ${JSON.stringify(lib)}; loadAll(${JSON.stringify(dir)})`
  const got = spawnSync(process.execPath, ['--no-experimental-sqlite', '--input-type=module', '-e', script], { encoding: 'utf8' })
  assert.equal(got.status, 1, got.stdout + got.stderr)
  assert.match(got.stderr, /STORAGE_SEAL_UNVERIFIABLE/)
  assert.match(got.stderr, /先在有 SQLite 的环境里跑核对工具/)
})

sq('③-3.1 JSONL 先写，库写失败回 storeStale；markRecalled 按实际成功计', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '海边贝壳' })
  migrate(dir)
  const db = openDatabase(dir, { readOnly: false })
  db.exec(`CREATE TRIGGER fail_recall BEFORE INSERT ON events WHEN NEW.kind = 'recall' BEGIN SELECT RAISE(FAIL, 'injected'); END`)
  db.close()
  const hits = exp.recall(dir, '贝壳', { backend: 'sqlite', mark: true })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].recalls, 1, 'JSONL 写成的一笔必须算进去')
  assert.equal(readJsonl(dir, 'recall-events.jsonl').length, 1)
  assert.throws(() => exp.loadAll(dir, { backend: 'sqlite' }), (error) => error.code === 'STORAGE_STALE')
  assert.equal(exp.markRecalled(dir, hits[0].id, { backend: 'sqlite' }), false, '过期库会在 JSONL 写入前拒绝，这次什么都没写成')

  const other = tmp(t)
  const a = exp.addExperience(other, { text: '要封存的事' })
  migrate(other)
  const otherDb = openDatabase(other, { readOnly: false })
  otherDb.exec(`CREATE TRIGGER fail_seal BEFORE INSERT ON events WHEN NEW.kind = 'seal' BEGIN SELECT RAISE(FAIL, 'injected'); END`)
  otherDb.close()
  const result = exp.setSealed(other, { id: a.id }, { backend: 'sqlite' })
  assert.deepEqual(result, { ok: true, storeStale: true })
  assert.equal(readJsonl(other, 'seal-events.jsonl').length, 1)
  assert.deepEqual(exp.loadAll(other), [], 'file 视图里的封存已经生效')
  assert.throws(() => exp.loadAll(other, { backend: 'sqlite' }), (error) => error.code === 'STORAGE_STALE')
})

sq('③-3.1 原始 openBackend 写入同事务作废 sources，sqlite 默认读取拒绝', async (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '迁移前的一条' })
  migrate(dir)
  const backend = await openBackend({ kind: 'sqlite', dir })
  await backend.append(row('exp_raw', '原始库写入'))
  await backend.close()
  assert.throws(() => exp.loadAll(dir, { backend: 'sqlite' }), (error) => error.code === 'STORAGE_STALE')
})

sq('③-3.1 库中历史中间多一行时分叉拒读，补写工具也拒绝', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '一条经历', refs: [] })
  const id = readJsonl(dir, 'self-experience.jsonl')[0].id
  writeRows(dir, 'seal-events.jsonl', [sealRow(id, 'seal', '2026-12-19T01:00:00.000Z'), sealRow(id, 'unseal', '2026-12-19T02:00:00.000Z'), sealRow(id, 'seal', '2026-12-19T03:00:00.000Z')])
  migrate(dir)
  const all = readJsonl(dir, 'seal-events.jsonl')
  writeRows(dir, 'seal-events.jsonl', [all[0], all[2]]) // 库 [S1,U2,S3]，JSONL [S1,S3]
  assert.throws(() => exp.loadAll(dir), (error) => error.code === 'STORAGE_SEAL_DIVERGED')
  assert.throws(() => repairSealTail(dir, { write: true }), (error) => error.code === 'SEAL_REPAIR_REFUSED')
  assert.equal(readJsonl(dir, 'seal-events.jsonl').length, 2, '拒绝时不能改 JSONL')
})

sq('③-3.1 只缺连续尾巴时先备份再补写，缓存键能认出 WAL 新封存', async (t) => {
  const dir = tmp(t)
  const a = exp.addExperience(dir, { text: '一条经历' })
  writeRows(dir, 'seal-events.jsonl', [sealRow(a.id, 'seal', '2026-12-19T01:00:00.000Z'), sealRow(a.id, 'unseal', '2026-12-19T02:00:00.000Z')])
  migrate(dir)
  const all = readJsonl(dir, 'seal-events.jsonl')
  writeRows(dir, 'seal-events.jsonl', [all[0]])
  assert.throws(() => exp.loadAll(dir), (error) => error.code === 'STORAGE_SEAL_DIVERGED')
  const repaired = repairSealTail(dir, { write: true })
  assert.equal(repaired.appended, 1)
  assert.equal(fs.existsSync(repaired.backup), true)
  assert.equal(exp.loadAll(dir).length, 1)

  // 先建立一次成功缓存，再用原始后端只写库。WAL/主库版本变化必须让缓存失效。
  const b = await openBackend({ kind: 'sqlite', dir })
  await b.appendEvent('seal', sealRow(a.id, 'seal', '2026-12-19T04:00:00.000Z'))
  await b.close()
  assert.throws(() => exp.loadAll(dir), (error) => error.code === 'STORAGE_SEAL_DIVERGED')
})

sq('③-3.1 封存核对缓存返回复制件，调用方改不动内部结果', (t) => {
  const dir = tmp(t)
  const a = exp.addExperience(dir, { text: '缓存核对' })
  writeRows(dir, 'seal-events.jsonl', [sealRow(a.id)])
  migrate(dir)
  const first = checkSealStorage(dir)
  first.relation = 'diverged'
  first.jsonl[0].id = 'exp_fake'
  first.store.length = 0
  const second = checkSealStorage(dir)
  assert.equal(second.relation, 'equal')
  assert.equal(second.jsonl[0].id, a.id)
  assert.equal(second.store.length, 1)
})

sq('③-3.1 JSONL 文件不存在也能先留空备份再补连续尾巴', (t) => {
  const dir = tmp(t)
  const a = exp.addExperience(dir, { text: '补回封存' })
  writeRows(dir, 'seal-events.jsonl', [sealRow(a.id)])
  migrate(dir)
  fs.rmSync(path.join(dir, 'seal-events.jsonl'))
  const got = repairSealTail(dir, { write: true })
  assert.equal(got.appended, 1)
  assert.equal(fs.readFileSync(got.backup, 'utf8'), '')
  assert.deepEqual(exp.loadAll(dir), [])
})

sq('③-3.2 旧 sources 只有字节数判过期；逐行一致可无损重签', async (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '重签不能改内容' })
  migrate(dir)
  const db = openDatabase(dir, { readOnly: false })
  db.exec('UPDATE sources SET version = NULL')
  db.close()
  assert.throws(() => exp.loadAll(dir, { backend: 'sqlite' }), (error) => error.code === 'STORAGE_STALE')
  const before = fs.readFileSync(path.join(dir, 'self-experience.jsonl'), 'utf8')
  const got = await resignStorage(dir, { write: true })
  assert.equal(got.write, true)
  assert.deepEqual(fs.readdirSync(dir).filter((n) => n.includes('resign-backup')), [], '重签成功就不留库副本')
  assert.equal(fs.readFileSync(path.join(dir, 'self-experience.jsonl'), 'utf8'), before)
  assert.equal(exp.loadAll(dir, { backend: 'sqlite' }).length, 1)
})

// ---------------------------------------------------------------- 3.3

test('③-3.3 默认读取中途封存并写后记，整次重算而不拼两个时刻', (t) => {
  const dir = tmp(t)
  const a = exp.addExperience(dir, { text: '将要封存' })
  const b = exp.addExperience(dir, { text: '要有后记' })
  let calls = 0
  readHook.beforeVerify = (changedDir) => {
    if (changedDir !== dir || calls++) return
    assert.equal(exp.setSealed(dir, { id: a.id }).ok, true)
    assert.equal(exp.reviseExperience(dir, { id: b.id, thought: '封存之后写的后记' }).ok, true)
  }
  t.after(() => { readHook.beforeVerify = null })
  const rows = exp.loadAll(dir)
  assert.equal(calls, 2, '第一次变化后必须完整重算一次')
  assert.deepEqual(rows.map((r) => r.id), [b.id])
  assert.equal(rows[0].later.some((note) => note.thought === '封存之后写的后记'), true)
})

test('③-3.3 连续变化抛 MEMORY_CHANGED，recall 重试不会重复记想起', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '海边贝壳' })
  let calls = 0
  readHook.beforeVerify = (changedDir) => {
    if (changedDir !== dir) return
    calls += 1
    appendJsonl(dir, 'seal-events.jsonl', sealRow('exp_other_' + calls, 'seal', '2026-12-19T0' + calls + ':00:00.000Z'))
  }
  t.after(() => { readHook.beforeVerify = null })
  assert.throws(() => exp.recall(dir, '贝壳', { mark: true }), (error) => error.code === 'MEMORY_CHANGED')
  assert.equal(calls, 2)
  assert.equal(readJsonl(dir, 'recall-events.jsonl').length, 0, '核验没通过就不能提交想起事件')
})

test('③-3.3 一次变化后召回成功，想起副作用至多提交一次', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '海边贝壳' })
  let calls = 0
  readHook.beforeVerify = (changedDir) => {
    if (changedDir !== dir || calls++) return
    appendJsonl(dir, 'seal-events.jsonl', sealRow('exp_unrelated', 'seal'))
  }
  t.after(() => { readHook.beforeVerify = null })
  const hits = exp.recall(dir, '贝壳', { mark: true })
  assert.equal(hits.length, 1)
  assert.equal(calls, 2)
  assert.equal(readJsonl(dir, 'recall-events.jsonl').length, 1)
})

test('③-3.3 经历文件同 ino 只变长不算变化', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '原来的经历' })
  let calls = 0
  readHook.beforeVerify = (changedDir) => {
    if (changedDir !== dir || calls++) return
    appendJsonl(dir, 'self-experience.jsonl', row('exp_appended', '读取期间追加'))
  }
  t.after(() => { readHook.beforeVerify = null })
  assert.doesNotThrow(() => exp.loadAll(dir))
  assert.equal(calls, 1, '追加不该触发重算')
})

test('③-3.3 经历文件同长度原地改写不是追加，必须整次重算', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: 'aaaa' })
  let calls = 0
  readHook.beforeVerify = (changedDir) => {
    if (changedDir !== dir || calls++) return
    const file = path.join(dir, 'self-experience.jsonl')
    const before = fs.statSync(file)
    const rows = readJsonl(dir, 'self-experience.jsonl')
    rows[0].then.text = 'bbbb'
    writeRows(dir, 'self-experience.jsonl', rows)
    assert.equal(fs.statSync(file).size, before.size)
    fs.utimesSync(file, before.atime, before.mtime)
  }
  t.after(() => { readHook.beforeVerify = null })
  const rows = exp.loadAll(dir)
  assert.equal(calls, 2)
  assert.equal(rows[0].then.text, 'bbbb')
})

test('③-3.3 书的经历与章节读取在同一个一致读外壳里', (t) => {
  const dir = tmp(t)
  const a = exp.addExperience(dir, { text: '收进书里' })
  const b = exp.addExperience(dir, { text: '中途封存' })
  let calls = 0
  readHook.beforeVerify = (changedDir) => {
    if (changedDir !== dir || calls++) return
    assert.equal(exp.setSealed(dir, { id: b.id }).ok, true)
  }
  t.after(() => { readHook.beforeVerify = null })
  const text = renderBook(dir)
  assert.equal(calls, 2)
  assert.match(text, /收进书里/)
  assert.doesNotMatch(text, /中途封存/)
  assert.equal(a.then.text, '收进书里')
})

test('③-3.3 active-memory 重试后才提交轮次，同一轮不会重复生效', async (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '醒来事项', unfinished: '接着收拾桌面' })
  const active = createActiveMemory(dir, { chatKey: 'private:③', allows: () => true, now: () => Date.parse('2026-12-19T03:00:00.000Z') })
  let calls = 0
  readHook.beforeVerify = (changedDir) => {
    if (changedDir !== dir || calls++) return
    appendJsonl(dir, 'seal-events.jsonl', sealRow('exp_unrelated'))
  }
  t.after(() => { readHook.beforeVerify = null })
  const first = await active({ turn: 7, trigger: 'wake' })
  assert.equal(calls, 2)
  assert.match(first.block, /接着收拾桌面/)
  assert.deepEqual(await active({ turn: 7, trigger: 'wake' }), { block: '', reason: 'already-processed' })
})

test('③-3.3 active-memory 模型阶段变化不重复请求，也不提交轮次', async (t) => {
  const dir = tmp(t)
  const a = exp.addExperience(dir, { text: '模型期间封存', unfinished: '模型期间待办' })
  let embedCalls = 0
  const active = createActiveMemory(dir, {
    chatKey: 'private:③-side-effect', allows: () => true, port: 1,
    embed: async (texts) => {
      embedCalls += 1
      assert.equal(exp.setSealed(dir, { id: a.id }).ok, true)
      return texts.map(() => [1])
    }
  })
  await assert.rejects(active({ turn: 8, trigger: 'message', text: '模型期间待办' }), (error) => error.code === 'MEMORY_CHANGED')
  assert.equal(embedCalls, 1)
  assert.deepEqual(await active({ turn: 8, trigger: 'wake' }), { block: '', reason: 'nothing-due' })
})

for (const backend of ['file', 'sqlite']) {
  const test_ = backend === 'sqlite' ? sq : test
  test_(`③-3.3 iterate 中途封存，${backend} 后端在下一次 next 抛 MEMORY_CHANGED`, async (t) => {
    const dir = tmp(t)
    const a = exp.addExperience(dir, { text: '第一条' })
    const b = exp.addExperience(dir, { text: '第二条' })
    if (backend === 'sqlite') migrate(dir)
    const it = exp.iterate(dir, { backend })[Symbol.asyncIterator]()
    assert.equal((await it.next()).value.id, a.id)
    appendJsonl(dir, 'seal-events.jsonl', sealRow(b.id, 'seal'))
    await assert.rejects(it.next(), (error) => error.code === 'MEMORY_CHANGED')
  })
}

test('③-3.3 iterate 允许同文件追加，只交建立快照时已有的行', async (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '第一条' })
  exp.addExperience(dir, { text: '第二条' })
  const it = exp.iterate(dir)[Symbol.asyncIterator]()
  await it.next()
  appendJsonl(dir, 'self-experience.jsonl', row('exp_late', '第三条追加'))
  const rest = []
  for (;;) {
    const next = await it.next()
    if (next.done) break
    rest.push(next.value)
  }
  assert.equal(rest.length, 1)
  assert.notEqual(rest[0].id, 'exp_late')
})

// ---------------------------------------------------------------- 3.4

function archiveOf(t, root, seals) {
  const src = path.join(root, 'archive-source-' + Math.random().toString(36).slice(2))
  writeRows(src, 'self-experience.jsonl', [row('exp_a', '经历 A'), row('exp_b', '经历 B')])
  writeRows(src, 'seal-events.jsonl', seals)
  const out = path.join(root, 'exports')
  fs.mkdirSync(out, { recursive: true })
  return exportArchive(src, out, { name: 'archive-' + Math.random().toString(36).slice(2) }).dir
}

test('③-3.4 恢复按前缀合并两个方向，时钟回拨也不按时间重排', (t) => {
  const root = tmp(t)
  const s1 = sealRow('exp_a', 'seal', '2026-12-19T05:00:00.000Z')
  const u2 = sealRow('exp_a', 'unseal', '2026-12-18T01:00:00.000Z') // 故意更早
  for (const direction of ['live-longer', 'backup-longer']) {
    const target = path.join(root, 'target-' + direction)
    writeRows(target, 'self-experience.jsonl', [row('exp_a', '经历 A'), row('exp_b', '经历 B')])
    writeRows(target, 'seal-events.jsonl', direction === 'live-longer' ? [s1, u2] : [s1])
    const archive = archiveOf(t, root, direction === 'live-longer' ? [s1] : [s1, u2])
    const got = importArchive(archive, target, { force: true })
    assert.equal(got.ok, true)
    assert.deepEqual(readJsonl(target, 'seal-events.jsonl'), [s1, u2])
  }
})

test('③-3.4 封存日志分叉拒绝导入', (t) => {
  const root = tmp(t)
  const target = path.join(root, 'target')
  writeRows(target, 'self-experience.jsonl', [row('exp_a'), row('exp_b')])
  writeRows(target, 'seal-events.jsonl', [sealRow('exp_a'), sealRow('exp_b')])
  const archive = archiveOf(t, root, [sealRow('exp_a'), sealRow('exp_a', 'unseal')])
  assert.throws(() => importArchive(archive, target, { force: true }), (error) => error.code === 'IMPORT_SEAL_LOG_DIVERGED')
  assert.equal(readJsonl(target, 'seal-events.jsonl').length, 2, '拒绝不能吞掉现有日志')
})

sq('③-3.4 导入前现有目录或备份的库 / JSONL 分叉都拒绝', (t) => {
  for (const side of ['target', 'backup']) {
    const root = tmp(t)
    const target = path.join(root, 'target')
    const a = exp.addExperience(target, { text: '现有经历' })
    writeRows(target, 'seal-events.jsonl', [sealRow(a.id)])
    migrate(target)
    const archive = archiveOf(t, root, [sealRow('exp_a')])
    const diverged = side === 'target' ? target : archive
    if (side === 'backup') {
      const b = exp.addExperience(diverged, { text: '备份经历' })
      writeRows(diverged, 'seal-events.jsonl', [sealRow(b.id)])
      migrate(diverged)
      writeRows(diverged, 'seal-events.jsonl', [])
      // 改备份后重新打包，保证清单与字节一致。
      const packed = exportArchive(diverged, path.join(root, 'repack'))
      fs.rmSync(archive, { recursive: true, force: true })
      fs.renameSync(packed.dir, archive)
    }
    const log = readJsonl(diverged, 'seal-events.jsonl')
    if (side === 'target') {
      assert.ok(log.length > 0)
      writeRows(diverged, 'seal-events.jsonl', [])
    }
    assert.throws(() => importArchive(archive, target, { force: true }), (error) => error.code === 'IMPORT_STORAGE_DIVERGED')
  }
})

test('③-3.4 业务写先拿目录外兄弟锁', (t) => {
  const dir = path.join(tmp(t), 'memory')
  fs.mkdirSync(dir)
  const previous = setWriteLockTimeout(0)
  t.after(() => setWriteLockTimeout(previous))
  assert.throws(() => withOuterWriteLock(dir, () => exp.addExperience(dir, { text: '不能越过外锁' })), (error) => error.code === 'LOCK_TIMEOUT')
  assert.equal(fs.existsSync(path.join(dir, 'self-experience.jsonl')), false)
  assert.equal(outerWriteLockPath(dir), path.join(path.dirname(dir), '.memory.write.lock'))
})

test('③-3.4 换目录前复核封存日志，并发动作不被吞掉', (t) => {
  const root = tmp(t)
  const target = path.join(root, 'target')
  writeRows(target, 'self-experience.jsonl', [row('exp_a'), row('exp_b')])
  writeRows(target, 'seal-events.jsonl', [sealRow('exp_a')])
  const archive = archiveOf(t, root, [sealRow('exp_a')])
  archiveHook.beforeInstall = (live) => appendJsonl(live, 'seal-events.jsonl', sealRow('exp_b'))
  t.after(() => { archiveHook.beforeInstall = null })
  assert.throws(() => importArchive(archive, target, { force: true }), (error) => error.code === 'IMPORT_SEAL_LOG_CHANGED')
  assert.equal(readJsonl(target, 'seal-events.jsonl').length, 2)
})

// ---------------------------------------------------------------- 3.5

test('③-3.5 墓碑写完、删行之前 SIGKILL，重启后隐藏且再撤回能删完', async (t) => {
  const root = tmp(t)
  const dir = path.join(root, 'memory')
  const a = exp.addExperience(dir, { text: '要撤回的经历' })
  const b = exp.addExperience(dir, { text: '其他身份不变' })
  const otherBefore = readJsonl(dir, 'self-experience.jsonl').find((r) => r.id === b.id)
  const marker = path.join(root, 'before-delete.json')
  const script = path.join(root, 'crash-erase.mjs')
  const eraseUrl = new URL('../packages/core/lib/erase.js', import.meta.url).href
  fs.writeFileSync(script, `import fs from 'node:fs'\nimport { eraseExperience, internals } from ${JSON.stringify(eraseUrl)}\ninternals.beforeDelete = () => { fs.writeFileSync(${JSON.stringify(marker)}, '{}'); Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30000) }\neraseExperience(${JSON.stringify(dir)}, { id: ${JSON.stringify(a.id)}, reason: 'test', actor: 'test' })\n`)
  const child = spawn(process.execPath, [script], { stdio: ['ignore', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (chunk) => { stderr += String(chunk) })
  const exited = new Promise((resolve) => child.on('exit', (code, signal) => resolve({ code, signal })))
  const started = Date.now()
  while (!fs.existsSync(marker)) {
    if (Date.now() - started > 10000) {
      child.kill('SIGKILL')
      throw new Error('子进程没到删除前钩子：' + stderr)
    }
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  child.kill('SIGKILL')
  const ended = await exited
  assert.equal(ended.signal, 'SIGKILL')
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), [b.id], '墓碑已落盘，正行还在也不能显示')
  const again = eraseExperience(dir, { id: a.id, reason: 'test', actor: 'test' })
  assert.equal(again.ok, true)
  assert.equal(again.removed.records, 1)
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), [b.id])
  assert.deepEqual(readJsonl(dir, 'self-experience.jsonl'), [otherBefore])
  void FULL
})

test('封存核对拒绝不存在的目录，无 SQLite 时照样数有效行和坏行', t => {
  const dir = tmp(t)
  const run = target => spawnSync(process.execPath, [path.join(repo, 'tools/check-seal-storage.mjs'), target], { encoding: 'utf8' })
  const missing = run(path.join(dir, 'missing'))
  assert.equal(missing.status, 2)
  assert.ok(!missing.stderr.includes(dir))
  assert.equal(run(dir).status, 0)
  writeRows(dir, 'seal-events.jsonl', [sealRow('exp_a')])
  fs.appendFileSync(sealEvents.eventsFile(dir), '{坏行')
  const r = run(dir)
  assert.equal(r.status, 1)
  assert.deepEqual(JSON.parse(r.stdout), { present: false, relation: 'none', jsonl: 1, store: 0, bad: 1, storeBad: 0 })
})
