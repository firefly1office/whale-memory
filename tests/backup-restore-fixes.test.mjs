// 备份与恢复的四处修复：导入旧备份不让撤回过的经历回来（库、旧格式行、事实键）；备份是一致的快照、
// 库用 VACUUM INTO 打成单文件；备份不漏用户自己的文件；恢复演练会核对库。全部用临时目录和虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as archive from '../packages/core/lib/archive.js'
import * as factKey from '../packages/core/lib/fact-key.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { restoreCheck } from '../packages/core/lib/ops/restore-check.js'
import { backup } from './_backup.mjs'
import { runDoctor } from '../packages/core/lib/ops/doctor.js'
import { open as openChapter } from '../packages/core/lib/chapter-events.js'
import { legacyOnlyRecord, insertLegacyRecord } from './_legacy-store.mjs'
import { resignStorage } from '../packages/core/lib/ops/resign-storage.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const HAS_SQLITE = typeof process.getBuiltinModule === 'function' && Boolean(process.getBuiltinModule('node:sqlite'))
const sq = HAS_SQLITE ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)

function tmp(t) {
  const dir = tmpDir('whale-backup-fix-')
  t.after(() => safeRemove(dir))
  return dir
}

// 数据根 + 记忆目录
function layout(t) {
  const data = tmp(t)
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  const out = tmp(t)
  return { data, mem, out }
}

const migrate = (mem) => {
  const r = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8', timeout: 2 * 60 * 1000 })
  assert.equal(r.status, 0, r.stdout + r.stderr)
}

const ids = (rows) => rows.map((r) => r.id)

sq('sqlite 只写库的经历：撤回之后再导入撤回之前的备份，库里也不会回来', async (t) => {
  const { mem, out } = layout(t)
  const keep = exp.addExperience(mem, { text: '码头的风很大' })
  migrate(mem)
  const only = insertLegacyRecord(mem, legacyOnlyRecord(mem, '只写进库的那一条'))
  assert.ok(ids(exp.loadAll(mem, { backend: 'sqlite' })).includes(only.id))
  const pkg = archive.exportArchive(mem, out, { name: 'before-erase' })

  eraseExperience(mem, { id: only.id, reason: '测试：撤回', actor: 'self' })
  assert.ok(!ids(exp.loadAll(mem, { backend: 'sqlite' })).includes(only.id), '撤回之后库里没有了')

  const res = archive.importArchive(pkg.dir, mem, { force: true })
  assert.equal(res.ok, true)
  await resignStorage(mem, { write: true })
  const back = ids(exp.loadAll(mem, { backend: 'sqlite' }))
  assert.ok(!back.includes(only.id), '导入撤回之前的备份，撤回过的经历不能借库回来')
  assert.ok(back.includes(keep.id), '没撤回的照样在')
  assert.ok(!ids(exp.loadAll(mem)).includes(only.id))
})

sq('双写的库：导入旧备份后逐行重签，库和 JSONL 都剔干净且能读', async (t) => {
  const { mem, out } = layout(t)
  const first = exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  const a = exp.addExperience(mem, { text: '灯塔还亮着' }, { backend: 'sqlite' })
  const b = exp.addExperience(mem, { text: '后来撤回的这条' }, { backend: 'sqlite' })
  exp.setSealed(mem, { id: b.id, sealed: true }, { backend: 'sqlite' })
  const pkg = archive.exportArchive(mem, out, { name: 'dual' })
  eraseExperience(mem, { id: b.id, reason: '测试：撤回', actor: 'self' })
  archive.importArchive(pkg.dir, mem, { force: true })
  await resignStorage(mem, { write: true })
  const viaDb = ids(exp.loadAll(mem, { backend: 'sqlite' }))
  assert.deepEqual(viaDb, [first.id, a.id])
  assert.deepEqual(ids(exp.loadAll(mem)), [first.id, a.id])
})

test('旧格式（行里没写 id）的经历：撤回之后导入旧备份，不会回来', (t) => {
  const { mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), JSON.stringify({ text: '很久以前写的一条', at: '2025-03-01T10:00:00.000Z' }) + '\n', 'utf8')
  const [legacy] = exp.loadAll(mem)
  assert.match(legacy.id, /^exp_legacy_/)
  const pkg = archive.exportArchive(mem, out, { name: 'legacy' })
  eraseExperience(mem, { id: legacy.id, reason: '测试：撤回旧格式', actor: 'self' })
  assert.deepEqual(exp.loadAll(mem), [])
  const res = archive.importArchive(pkg.dir, mem, { force: true })
  assert.equal(res.skippedTombstoned, 1)
  assert.deepEqual(exp.loadAll(mem), [], '按读路径同一口径算出来的 id 也要剔')
})

test('事实键：经历撤回后导入旧备份，依据它的事实不会重新成为现行事实', (t) => {
  const { mem, out } = layout(t)
  const e = exp.addExperience(mem, { text: '室友说她戒了咖啡' })
  factKey.setFact(mem, { key: '室友.咖啡', value: '戒了', expId: e.id })
  const other = factKey.setFact(mem, { key: '室友.茶', value: '无糖' })
  assert.ok(other)
  const pkg = archive.exportArchive(mem, out, { name: 'facts' })
  eraseExperience(mem, { id: e.id, reason: '测试：撤回', actor: 'self' })
  const keysAfterErase = factKey.currentFacts(mem).map((f) => f.key)
  assert.ok(!keysAfterErase.includes('室友.咖啡'))
  archive.importArchive(pkg.dir, mem, { force: true })
  const keys = factKey.currentFacts(mem).map((f) => f.key)
  assert.ok(!keys.includes('室友.咖啡'), '撤回过的事实不能借备份回来')
  assert.ok(keys.includes('室友.茶'), '不依据那条经历的事实照样在')
})

test('备份不漏用户自己的文件：名字带 .tmp- 或以 .lock 结尾的也打包；库自己的锁和临时文件不打包', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '纸船' })
  fs.writeFileSync(path.join(mem, 'self-settings.json.tmp-42-keep-my-copy'), '我自己留的副本', 'utf8')
  fs.writeFileSync(path.join(mem, 'my-notes.lock'), '我的笔记', 'utf8')
  fs.mkdirSync(path.join(mem, 'notes.tmp-archive'))
  fs.writeFileSync(path.join(mem, 'notes.tmp-archive', 'a.txt'), '旧笔记', 'utf8')
  fs.mkdirSync(path.join(mem, 'later-events.jsonl.lock'))
  fs.writeFileSync(path.join(mem, 'later-events.jsonl.lock', 'owner.json'), '{}', 'utf8')
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl.tmp-12-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20'), 'half', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'user-files' })
  const names = JSON.parse(fs.readFileSync(path.join(pkg.dir, 'manifest.json'), 'utf8')).files.map((f) => f.name)
  for (const n of ['self-settings.json.tmp-42-keep-my-copy', 'my-notes.lock', 'notes.tmp-archive/a.txt', 'self-experience.jsonl']) {
    assert.ok(names.includes(n), '备份里应该有 ' + n)
  }
  assert.ok(!names.some((n) => n.startsWith('later-events.jsonl.lock')), '库自己的锁不打包')
  assert.ok(!names.some((n) => n.includes('.tmp-12-3f2a9c1e')), '库自己的临时文件不打包')
})

sq('有库的备份：库打成单文件；恢复后因文件身份变化提醒重签，内容仍按库逐条比', (t) => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  exp.addExperience(mem, { text: '双写的一条' }, { backend: 'sqlite' })
  insertLegacyRecord(mem, legacyOnlyRecord(mem, '只在库里的一条'))
  const pkg = archive.exportArchive(mem, out, { name: 'with-db' })
  const names = JSON.parse(fs.readFileSync(path.join(pkg.dir, 'manifest.json'), 'utf8')).files.map((f) => f.name)
  assert.ok(names.includes('memory.sqlite'))
  assert.ok(!names.some((n) => /memory[.]sqlite-(wal|shm|journal)$/.test(n)))
  const r = restoreCheck({ from: pkg.dir, data })
  const db = r.checks.find((c) => c.name === '库能读')
  assert.ok(db && !db.ok, JSON.stringify(r.checks))
  assert.match(db.detail, /STORAGE_STALE/)
  assert.match(db.detail, /别对着它重签：先 import 到新目录.*whale-memory resign-storage <新的记忆目录> --write.*import it into a new directory first.*whale-memory resign-storage <new-memory-dir> --write/)
  assert.match(r.verdict, /^可恢复，且与原数据一致；要注意：库能读/)
})

sq('恢复演练：备份里的库坏了就判不可恢复，不能因为 JSONL 读得出来就放行', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  fs.writeFileSync(path.join(mem, 'memory.sqlite'), 'not a database at all, just bytes', 'utf8')
  // 坏掉的库也要原样备份下来（备份不能因为库坏了就失败）
  const pkg = archive.exportArchive(mem, out, { name: 'bad-db' })
  const names = JSON.parse(fs.readFileSync(path.join(pkg.dir, 'manifest.json'), 'utf8')).files.map((f) => f.name)
  assert.ok(names.includes('memory.sqlite'), '坏掉的库也原样打包')
  const r = restoreCheck({ from: pkg.dir })
  const db = r.checks.find((c) => c.name === '库能读')
  assert.ok(db && !db.ok, JSON.stringify(r.checks))
  assert.equal(r.verdict, '不可恢复')
})

sq('恢复演练：库里的内容和原数据对不上时报出来', (t) => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  exp.addExperience(mem, { text: '备份前的一条' }, { backend: 'sqlite' })
  const pkg = archive.exportArchive(mem, out, { name: 'then' })
  insertLegacyRecord(mem, legacyOnlyRecord(mem, '备份之后才写进库的'))
  const r = restoreCheck({ from: pkg.dir, data })
  assert.match(r.verdict, /^可恢复，但与原数据有差异/)
  assert.ok(r.diffs.some((d) => d.field === '库里整条缺失'), JSON.stringify(r.diffs))
})

// 经历主文件丢了、事件文件还在：体检判红，备份和演练也不能说好
function lostMain(t, keep = 2) {
  const { data, mem, out } = layout(t)
  const row = exp.addExperience(mem, { text: '去看了海' })
  exp.reviseExperience(mem, { id: row.id, thought: '后来还想再去' })
  const good = backup({ data, out, keep })
  assert.equal('warning' in good, false, '好的目录，回执和以前一样')
  fs.rmSync(path.join(mem, 'self-experience.jsonl'))
  return { data, mem, out, good }
}

test('经历主文件丢了：备份照打、回执提醒，这一轮一份旧的都不删', (t) => {
  const { data, mem, out, good } = lostMain(t)
  const bad = [backup({ data, out, keep: 2 }), backup({ data, out, keep: 2 }), backup({ data, out, keep: 1 })]
  for (const res of bad) {
    assert.equal(res.ok, true)
    assert.ok(fs.existsSync(res.dir))
    assert.match(res.warning, /self-experience[.]jsonl/)
    assert.match(res.warning, /later-events[.]jsonl/)
    assert.match(res.warning, /missing/)
    assert.deepEqual(res.removed, [])
  }
  assert.ok(fs.existsSync(good.dir), '最后一份有经历的备份还在')
  assert.equal(bad[2].kept.length, 4, 'kept 照实列出全部留着的')
  assert.ok(bad[2].kept.includes(path.basename(good.dir)))
  // 从好的那份找回来以后，轮换照常
  fs.copyFileSync(path.join(good.dir, 'self-experience.jsonl'), path.join(mem, 'self-experience.jsonl'))
  const after = backup({ data, out, keep: 2 })
  assert.equal('warning' in after, false)
  assert.equal(after.kept.length, 2)
  assert.equal(after.removed.length, 3)
})

test('经历主文件丢了：恢复演练算不通过，给不给原目录都一样', (t) => {
  const { data, out, good } = lostMain(t)
  const bad = backup({ data, out, keep: 0 })
  const run = (...args) => {
    const r = spawnSync(process.execPath, [path.join(root, 'tools/restore-check.mjs'), ...args], { encoding: 'utf8' })
    return { status: r.status, report: JSON.parse(r.stdout) }
  }
  for (const args of [['--from', bad.dir], ['--from', bad.dir, '--data', data]]) {
    const { status, report } = run(...args)
    assert.equal(status, 1, JSON.stringify(report))
    assert.equal(report.verdict, '不可恢复')
    const item = report.checks.find((c) => c.name === '恢复后能读')
    assert.equal(item.ok, false)
    assert.match(item.detail, /经历主文件 self-experience[.]jsonl 不见了/)
  }
  // 对照：好的那份照旧
  const ok = run('--from', good.dir)
  assert.equal(ok.status, 0)
  assert.equal(ok.report.checks.find((c) => c.name === '恢复后能读').detail, '1 条经历')
})

test('还没写过经历的目录：备份、演练照旧通过，不误报', (t) => {
  const { data, mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-settings.json'), '{}', 'utf8')
  const res = backup({ data, out })
  assert.equal('warning' in res, false)
  assert.equal(restoreCheck({ from: res.dir }).ok, true)
  // 经历全都撤回了：主文件在、是空的，不算丢
  const row = exp.addExperience(mem, { text: '去看了海' })
  exp.reviseExperience(mem, { id: row.id, thought: '后来还想再去' })
  const before = backup({ data, out })
  eraseExperience(mem, { id: row.id, reason: '测试：撤回', actor: 'self' })
  const after = backup({ data, out })
  assert.equal('warning' in after, false)
  assert.equal(restoreCheck({ from: after.dir, data }).ok, true)
  assert.equal(archive.importArchive(before.dir, mem, { force: true }).ok, true)
  assert.equal('warning' in backup({ data, out }), false, '导入时把唯一一条剔掉了，主文件也还在')
})

test('只剩一条带 expId 的事实、经历主文件丢了：也算丢，不删旧备份', (t) => {
  for (const blank of [false, true]) {
    const { data, mem, out } = layout(t)
    const row = exp.addExperience(mem, { text: '去看了海' })
    factKey.setFact(mem, { key: '行程.车站', value: '南站', expId: row.id })
    const good = backup({ data, out })
    if (blank) fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), '')
    else fs.rmSync(path.join(mem, 'self-experience.jsonl'))
    const bad = backup({ data, out, keep: 1 })
    assert.match(bad.warning, /fact-events[.]jsonl/)
    assert.match(bad.warning, blank ? /是空的/ : /不见了/)
    assert.ok(fs.existsSync(good.dir))
    assert.equal(restoreCheck({ from: bad.dir }).verdict, '不可恢复')
    assert.equal(runDoctor(mem).ok, false)
  }
})

test('只建过章节、只记过不带经历的事实：是新库，不误报', (t) => {
  const { data, mem, out } = layout(t)
  openChapter(mem, { name: '秋天', from: '2026-11-01' })
  factKey.setFact(mem, { key: '行程.车站', value: '南站' })
  const res = backup({ data, out })
  assert.equal('warning' in res, false)
  assert.equal(restoreCheck({ from: res.dir }).ok, true)
  assert.equal(runDoctor(mem).ok, true, JSON.stringify(runDoctor(mem).checks.filter((c) => !c.ok)))
})

test('备份、恢复演练的命令：看帮助、开关写错都不动手，旧备份一份不少', (t) => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '去看了海' })
  backup({ data, out })
  const before = fs.readdirSync(out)
  const go = (tool, ...args) => spawnSync(process.execPath, [path.join(root, 'tools', tool), ...args], { encoding: 'utf8' })
  const base = ['--data', data, '--out', out, '--keep', '1']
  for (const extra of [['--help'], ['-h']]) {
    const r = go('backup.mjs', ...base, ...extra)
    assert.equal(r.status, 0)
    assert.match(r.stdout, /--keep/)
  }
  for (const extra of [['--dry-run'], ['--keeep=3'], ['多出来的'], ['--keep=2'], ['--out=']]) {
    const r = go('backup.mjs', ...base, ...extra)
    assert.equal(r.status, 1, extra.join(' '))
    assert.equal(JSON.parse(r.stdout).ok, false)
  }
  assert.match(JSON.parse(go('backup.mjs', ...base, '--quiet').stdout).error, /remove it.*--keep.*去掉它再跑/)
  assert.deepEqual(fs.readdirSync(out), before)
  assert.equal(go('restore-check.mjs', '--help').status, 0)
  assert.equal(go('restore-check.mjs', '--from', path.join(out, before[0]), '--json').status, 0)
  assert.equal(go('restore-check.mjs', '--from', path.join(out, before[0]), '--dta', data).status, 1)
  // 写在定时任务里的旧命令：加了也不改变结果的 --json、同一个值写了两遍，照样备份
  assert.equal(go('backup.mjs', '--data=' + data, '--out=' + out, '--keep=1', '--keep', '1', '--json').status, 0)
  assert.equal(fs.readdirSync(out).length, 1)
  assert.notDeepEqual(fs.readdirSync(out), before)
})

sq('导入时剔掉了撤回过的行、库却重写不了：不装上去，说清原话可能还在', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '码头的风很大' })
  const gone = exp.addExperience(mem, { text: '后来要求忘掉的' })
  migrate(mem)
  const pkg = archive.exportArchive(mem, out, { name: 'before-erase' })
  eraseExperience(mem, { id: gone.id, reason: '测试：撤回', actor: 'self' })
  const before = fs.readdirSync(mem).sort()
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const { exec } = DatabaseSync.prototype
  DatabaseSync.prototype.exec = function (text) { if (text === 'VACUUM') throw new Error('磁盘满了'); return exec.call(this, text) }
  try { assert.throws(() => archive.importArchive(pkg.dir, mem, { force: true }), /可能还留在文件的空闲处/) } finally { DatabaseSync.prototype.exec = exec }
  assert.deepEqual(fs.readdirSync(mem).sort(), before)
  assert.deepEqual(ids(exp.loadAll(mem)).includes(gone.id), false)
})

test('每日备份按启动目录定位，拒绝放进原数据目录', t => {
  const { data, out } = layout(t)
  // 用 node 模拟 7z，按子进程的工作目录解释输出路径。旁边放一个 package.json：上级目录里标了 "type": "module" 的也管不到它。
  fs.writeFileSync(path.join(data, 'package.json'), '{}')
  fs.writeFileSync(path.join(data, 'a'), "const fs = require('node:fs'); fs.mkdirSync(require('node:path').dirname(process.argv[2]), { recursive: true }); fs.writeFileSync(process.argv[2], '7z')")
  const script = path.join(out, 'daily.mjs')
  fs.writeFileSync(script, fs.readFileSync(path.join(root, 'tools/daily-backup.mjs'), 'utf8')
    .replace("'C:/Users/USER/QQAgentData'", JSON.stringify(data))
    .replace("'C:/Program Files/7-Zip/7z.exe'", JSON.stringify(process.execPath))
    .replace("'../packages/core/lib/archive.js'", JSON.stringify(new URL('../packages/core/lib/archive.js', import.meta.url).href)))
  const run = cwd => spawnSync(process.execPath, [script], { cwd, encoding: 'utf8' })
  const made = run(out)
  assert.equal(made.status, 0, made.stderr)
  assert.equal(fs.readdirSync(path.join(out, 'backups/daily')).filter(f => f.endsWith('.7z')).length, 1)
  const refused = run(data)
  assert.equal(refused.status, 1)
  assert.ok(!refused.stderr.includes(data))
  assert.equal(fs.existsSync(path.join(data, 'backups')), false)
})

sq('恢复后的体检先建议重签，重签后再体检能通过', t => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '去看了海' })
  migrate(mem)
  const restored = path.join(tmp(t), 'plugin-data', 'biomimetic-memory')
  archive.importArchive(backup({ data, out }).dir, restored)
  const run = (name, ...args) => spawnSync(process.execPath, [path.join(root, 'tools', name), restored, ...args], { encoding: 'utf8' })
  const doc = run('doctor.mjs')
  assert.equal(doc.status, 1)
  assert.match(doc.stdout, /STORAGE_STALE.*whale-memory resign-storage <memory-dir> --write.*whale-memory resign-storage <记忆目录> --write/)
  assert.equal(spawnSync(process.execPath, [path.join(root, 'packages/core/bin/whale-memory.mjs'), 'resign-storage', restored, '--write']).status, 0, '照它说的跑')
  assert.equal(run('doctor.mjs').status, 0)
})
