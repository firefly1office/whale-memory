// 记忆目录里的旧副本：重签前的库副本、迁移回滚挪开的旧文件。
// 库不再读它们，里面却是完整正文，撤回也碰不到。守住两件事：
//   · 工具不留下用不着的副本，也不让现在的内容在盘上一份都不剩；
//   · 真留下了，撤回的回执和体检要点名。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { exportArchive, importArchive } from '../packages/core/lib/archive.js'
import { openDatabase } from '../packages/core/lib/sqlite-store.js'
import * as storageFiles from '../packages/core/lib/storage-files.js'
import { runDoctor, renderReport } from '../packages/core/lib/ops/doctor.js'
import { resignStorage } from '../packages/core/lib/ops/resign-storage.js'
import { migrate as migrateLater, rollback as rollbackLater } from '../tools/migrate-later-events.mjs'
import { migrate as migrateRecall, rollback as rollbackRecall } from '../tools/migrate-recall-events.mjs'

const { classifyName, classifyEntry, isLeftoverCopy, skipInBackup } = storageFiles
const root = fileURLToPath(new URL('../', import.meta.url))
const HAS_SQLITE = typeof process.getBuiltinModule === 'function' && Boolean(process.getBuiltinModule('node:sqlite'))
const sq = HAS_SQLITE ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)

const OLD_COPY = '.memory.sqlite.resign-backup-2026-12-20T08-30-00-123Z-4321'
const SECRET = '这句话后来她要求整条撤回'

function tmp(t) {
  const dir = tmpDir('whale-leftover-')
  t.after(() => safeRemove(dir))
  return dir
}
const memOf = (data) => path.join(data, 'plugin-data', 'biomimetic-memory')

// 整棵树按字节找一段话，返回含有它的文件
function filesWith(dir, text) {
  const needle = Buffer.from(text, 'utf8')
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && fs.readFileSync(path.join(e.parentPath || e.path, e.name)).includes(needle))
    .map((e) => e.name)
}
function run(script, ...args) {
  const r = spawnSync(process.execPath, [path.join(root, 'tools', script), ...args], { encoding: 'utf8' })
  return { status: r.status, out: r.stdout, err: r.stderr }
}
function migrated(t) {
  const base = tmp(t)
  const mem = memOf(path.join(base, 'old'))
  const gone = exp.addExperience(mem, { text: SECRET })
  exp.addExperience(mem, { text: '别的事' })
  const r = run('migrate-storage.mjs', mem, '--write')
  assert.equal(r.status, 0, r.out + r.err)
  return { base, mem, gone }
}
const copiesIn = (dir) => fs.readdirSync(dir).filter((n) => n.includes('resign-backup'))

sq('重签成功：核过新库能打开以后删掉自己那份副本，撤回后目录和之后的备份里都搜不到正文', (t) => {
  const { base, mem, gone } = migrated(t)
  const r = run('resign-storage.mjs', mem, '--write')
  assert.equal(r.status, 0, r.err)
  assert.deepEqual(JSON.parse(r.out), { ok: true, write: true }, '没有副本，就不报副本在哪')
  assert.deepEqual(copiesIn(mem), [])
  assert.equal(exp.loadAll(mem, { backend: 'sqlite' }).length, 2, '重签过的库读得通')

  const res = eraseExperience(mem, { id: gone.id, reason: '她要求撤回', actor: 'self' })
  assert.equal(res.ok, true)
  assert.equal('leftoverCopies' in res, false, '没有旧副本，回执和以前一样')
  assert.deepEqual(filesWith(mem, SECRET), [])
  const pack = exportArchive(mem, path.join(base, 'backups'), { name: 'p' })
  const target = memOf(path.join(base, 'new'))
  assert.equal(importArchive(pack.dir, target).ok, true)
  assert.deepEqual(filesWith(target, SECRET), [], '撤回以后才打的备份，恢复到新位置也没有')
})

sq('重签没做成：副本留着，报错说清楚它在哪、里面有正文，不带本机路径', async (t) => {
  const { mem } = migrated(t)
  // 副本打好、还没拿到写锁：库里多出一条，事务里的复核会拦下来
  const real = fs.mkdirSync
  let fired = false
  fs.mkdirSync = (...a) => {
    if (!fired && String(a[0]).endsWith('.write.lock')) {
      fired = true
      const db = openDatabase(mem)
      try { db.prepare('DELETE FROM records WHERE rowid = (SELECT max(rowid) FROM records)').run() } finally { db.close() }
    }
    return real(...a)
  }
  let caught
  try { await resignStorage(mem, { write: true }) } catch (error) { caught = error } finally { fs.mkdirSync = real }
  assert.ok(fired, '夹具要真的插进去')
  assert.match(caught.message, /条数不一致/)
  const [name] = copiesIn(mem)
  assert.ok(name, '失败时副本留着')
  assert.ok(caught.message.includes(name), '报错里有副本的名字：' + caught.message)
  assert.match(caught.message, /正文/)
  assert.match(caught.message, /full text/)
  assert.equal(caught.message.includes(mem), false, '不带本机路径')
  assert.equal(caught.message.includes(SECRET), false)
})

sq('重签还没打副本就被拒：报错只说原因，不提副本', async (t) => {
  const { mem } = migrated(t)
  fs.appendFileSync(path.join(mem, 'self-experience.jsonl'), '{"broken":\n')
  await assert.rejects(resignStorage(mem, { write: true }), (error) => error.code === 'RESIGN_BAD_LINES' && error.message === '经历：JSONL 有 1 行坏行，不能重签（not re-signed: experiences, 1 bad line(s) in JSONL）')
  assert.deepEqual(copiesIn(mem), [])
})

test('旧版本留下的库副本：不自动删；撤回的回执和体检都点名，没过的项一个不多', (t) => {
  const mem = path.join(tmp(t), 'mem')
  const gone = exp.addExperience(mem, { text: SECRET })
  fs.writeFileSync(path.join(mem, OLD_COPY), '假装是一份库：' + SECRET)
  const res = eraseExperience(mem, { id: gone.id, reason: '她要求撤回', actor: 'self' })
  assert.deepEqual(res.leftoverCopies, [OLD_COPY])
  assert.deepEqual(eraseExperience(mem, { id: gone.id, reason: '再说一次', actor: 'self' }).leftoverCopies, [OLD_COPY], '已经撤回过的，再问一次也照样说')
  assert.deepEqual(eraseExperience(mem, { id: 'exp_nobody', reason: '库里没有这条', actor: 'self' }).leftoverCopies, [OLD_COPY], '库里找不到的，也许只剩在旧副本里，更要说')
  assert.equal(fs.existsSync(path.join(mem, OLD_COPY)), true, '撤回不替人删')

  const report = runDoctor(mem)
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => !c.ok)))
  assert.deepEqual(report.inventory.unknown, [])
  assert.equal(report.notices.length, 1)
  assert.ok(report.notices[0].includes(OLD_COPY))
  assert.match(renderReport(report), /提醒：.*撤回/)
  assert.equal(JSON.stringify(report).includes(SECRET), false)
})

test('迁移中断的临时库和日志可能有原文，撤回和体检都提醒，不跟着打包', t => {
  const dir = tmp(t)
  const { id } = exp.addExperience(dir, { text: SECRET })
  const db = '.memory.sqlite.migrating-123-mf3k2a1bx7q2'
  const names = [db, db + '-journal', db + '-wal']
  for (const name of names) {
    fs.writeFileSync(path.join(dir, name), SECRET)
    assert.equal(skipInBackup(name, 'file'), true)
  }
  for (const name of [db + '-shm', '.memory.sqlite.migrating-old']) fs.writeFileSync(path.join(dir, name), '')
  const res = eraseExperience(dir, { id, reason: '虚构', actor: 'self' })
  assert.deepEqual(res.leftoverCopies, names)
  assert.match(res.warning, /原文.*withdrawn/)
  const notice = runDoctor(dir).notices.join(' ')
  for (const name of names) assert.ok(notice.includes(name))
  assert.match(notice, /撤回.*withdraw/i)
  assert.ok(!notice.includes(dir) && !notice.includes(SECRET))
})

test('旧副本的名字：只认工具真会写的格式；照旧打进备份包', () => {
  assert.equal(classifyName(OLD_COPY).category, 'record')
  assert.match(classifyName(OLD_COPY).what, /完整正文/)
  assert.equal(isLeftoverCopy(OLD_COPY, 'file'), true)
  assert.equal(isLeftoverCopy(OLD_COPY, 'dir'), false)
  assert.equal(classifyEntry(OLD_COPY, 'link'), null)
  assert.equal(skipInBackup(OLD_COPY, 'file'), false)
  for (const name of ['.memory.sqlite.resign-backup-old', '.memory.sqlite.resign-backup-2026-12-20T08-30-00-123-4321', 'memory.sqlite.resign-backup-2026-12-20T08-30-00-123Z-4321']) {
    assert.equal(classifyName(name), null, name)
    assert.equal(isLeftoverCopy(name, 'file'), false, name)
  }
  assert.equal(isLeftoverCopy('later-events.jsonl.rolled-back-2026-12-07T14-50-22-512', 'file'), true)
  assert.equal(isLeftoverCopy('self-experience.jsonl', 'file'), false)
  // 迁移回滚挪开的经历文件
  const oldRows = 'self-experience.jsonl.rolled-back-2026-12-07T14-50-22-512'
  assert.equal(classifyName(oldRows).category, 'record')
  assert.match(classifyName(oldRows).what, /完整正文/)
  assert.equal(isLeftoverCopy(oldRows, 'file'), true)
  assert.equal(skipInBackup(oldRows, 'file'), false)
  // 补写封存日志前的旧日志：和封存日志一样没有经历正文，只登记，不点名
  const sealBackup = 'seal-events.jsonl.backup-2026-12-20T08-30-00-123Z-4321'
  assert.equal(classifyName(sealBackup).category, 'record')
  assert.equal(isLeftoverCopy(sealBackup, 'file'), false)
})

// ---------------------------------------------------------------- 迁移回滚

const TWO = [
  { id: 'exp_a', day: '2026-11-10', at: '2026-11-10T08:00:00.000Z', then: { text: '看了一场雨' }, recalls: 2, later: [{ at: '2026-11-11T00:00:00.000Z', day: '2026-11-11', thought: '后来觉得雨很好' }] },
  { id: 'exp_b', day: '2026-11-11', at: '2026-11-11T08:00:00.000Z', then: { text: '折了一只纸船' }, recalls: 0, later: [] }
]
function legacy(t) {
  const data = tmp(t)
  const mem = memOf(data)
  fs.mkdirSync(mem, { recursive: true })
  const original = TWO.map((r) => JSON.stringify(r)).join('\n') + '\n'
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), original, 'utf8')
  return { data, mem, original }
}
// 让几个文件操作在碰到某个目标时报错，返回还原用的函数
function failing(methods, when, code) {
  const real = Object.fromEntries(methods.map((m) => [m, fs[m]]))
  for (const m of methods) fs[m] = (...a) => { if (when(...a)) throw Object.assign(new Error(code), { code }); return real[m](...a) }
  return () => Object.assign(fs, real)
}
const rolledBack = (mem) => fs.readdirSync(mem).filter((n) => n.includes('.rolled-back-')).sort()

for (const [name, migrate, rollback] of [['后记', migrateLater, rollbackLater], ['想起', migrateRecall, rollbackRecall]]) {
  test(name + '迁移：迁移后写下的经历，回滚后挪到旁边、不丢，返回值说在哪', (t) => {
    const { data, mem, original } = legacy(t)
    const res = migrate({ dataDir: data, apply: true })
    assert.equal(res.ok, true, JSON.stringify(res))
    const fresh = exp.addExperience(mem, { text: '迁移之后才写下的一整条经历' })
    const now = fs.readFileSync(path.join(mem, 'self-experience.jsonl'))
    const back = rollback({ dataDir: data, backup: res.backup, force: true })
    assert.equal(back.ok, true)
    assert.equal(fs.readFileSync(path.join(mem, 'self-experience.jsonl'), 'utf8'), original, '读到的还是迁移前那份')
    assert.ok(back.movedExperiencesTo, JSON.stringify(back))
    assert.equal(path.dirname(back.movedExperiencesTo), mem)
    assert.deepEqual(fs.readFileSync(back.movedExperiencesTo), now, '挪开的那份一个字节不差')
    assert.equal(exp.loadAll(mem).some((r) => r.id === fresh.id), false)

    // 挪开的文件有正文：体检认得、会提醒；撤回的回执点名
    const report = runDoctor(mem)
    assert.deepEqual(report.inventory.unknown, [])
    assert.ok(report.notices.some((n) => n.includes(path.basename(back.movedExperiencesTo))))
    const gone = eraseExperience(mem, { id: 'exp_b', reason: '她要求撤回', actor: 'self' })
    assert.deepEqual(gone.leftoverCopies, rolledBack(mem))
    assert.ok(gone.leftoverCopies.includes(path.basename(back.movedExperiencesTo)))
  })
}

test('后记迁移：迁移前就有事件文件时，迁移后写的后记，回滚后也挪到旁边', (t) => {
  const { data, mem } = legacy(t)
  exp.reviseExperience(mem, { id: 'exp_b', thought: '迁移前就有的后记' })
  const res = migrateLater({ dataDir: data, apply: true })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.ok(exp.reviseExperience(mem, { id: 'exp_b', thought: '迁移之后新写的后记' }).ok)
  const now = fs.readFileSync(path.join(mem, 'later-events.jsonl'))
  const back = rollbackLater({ dataDir: data, backup: res.backup, force: true })
  assert.equal(back.restoredEvents, true)
  assert.deepEqual(exp.currentView(mem, 'exp_b').later.map((l) => l.thought), ['迁移前就有的后记'])
  assert.ok(back.movedTo, JSON.stringify(back))
  assert.deepEqual(fs.readFileSync(back.movedTo), now)
})

test('回滚重复跑：现在的文件和备份一样时没有东西会丢，不再多留一份', (t) => {
  const { data, mem } = legacy(t)
  exp.reviseExperience(mem, { id: 'exp_b', thought: '迁移前就有的后记' })
  const res = migrateLater({ dataDir: data, apply: true })
  rollbackLater({ dataDir: data, backup: res.backup })
  const once = rolledBack(mem)
  assert.equal(once.length, 2, '经历和事件各一份')
  const again = rollbackLater({ dataDir: data, backup: res.backup })
  assert.deepEqual(again, { ok: true, restoredEvents: true, movedTo: '', movedExperiencesTo: '' })
  assert.deepEqual(rolledBack(mem), once)
})

test('回滚时挪不开现在的文件：停下，一个字节不改', (t) => {
  const { data, mem } = legacy(t)
  const res = migrateLater({ dataDir: data, apply: true })
  exp.addExperience(mem, { text: '迁移之后才写下的一整条经历' })
  const before = fs.readFileSync(path.join(mem, 'self-experience.jsonl'))
  const stop = failing(['copyFileSync', 'linkSync'], (from, to) => String(to).includes('.rolled-back-'), 'ENOSPC')
  try { assert.throws(() => rollbackLater({ dataDir: data, backup: res.backup, force: true }), { code: 'ENOSPC' }) } finally { stop() }
  assert.deepEqual(fs.readFileSync(path.join(mem, 'self-experience.jsonl')), before)
})

test('回滚时经历换好了、事件挪不开：经历也放回去，不留一半', (t) => {
  const { data, mem } = legacy(t)
  const res = migrateLater({ dataDir: data, apply: true })
  exp.addExperience(mem, { text: '迁移之后才写下的一整条经历' })
  const files = ['self-experience.jsonl', 'later-events.jsonl'].map((n) => path.join(mem, n))
  const before = files.map((f) => fs.readFileSync(f))
  const stop = failing(['renameSync'], (from) => from === files[1], 'EBUSY')
  try { assert.throws(() => rollbackLater({ dataDir: data, backup: res.backup, force: true }), { code: 'EBUSY' }) } finally { stop() }
  assert.deepEqual(files.map((f) => fs.readFileSync(f)), before)
  assert.deepEqual(rolledBack(mem), [])
  assert.equal(rollbackLater({ dataDir: data, backup: res.backup, force: true }).ok, true)
})

for (const link of [true, false]) test('回滚换文件的那一刻拿着整库写锁；' + (link ? '不拿锁的进程这时追加的，在挪开的那份里' : '盘不支持硬链接时改用复制，照样能回滚'), (t) => {
  const { data, mem } = legacy(t)
  const res = migrateLater({ dataDir: data, apply: true })
  const main = path.join(mem, 'self-experience.jsonl')
  const real = fs.renameSync
  const stop = link ? () => {} : failing(['linkSync'], () => true, 'ENOTSUP')
  let held = null
  fs.renameSync = (from, to) => {
    if (to === main && held === null) { held = fs.existsSync(path.join(mem, '.write.lock')); if (link) fs.appendFileSync(main, '{"late":"刚追加的"}\n') }
    return real(from, to)
  }
  let back
  try { back = rollbackLater({ dataDir: data, backup: res.backup }) } finally { fs.renameSync = real; stop() }
  assert.equal(held, true)
  assert.equal(back.ok, true)
  if (link) assert.ok(fs.readFileSync(back.movedExperiencesTo, 'utf8').includes('刚追加的'))
  if (link) assert.match(back.warning, /^备份里没有的 1 行读不出来的（在 self-experience[.]jsonl[.]rolled-back-/, '看过以后才写进来的也要说')
  assert.deepEqual(fs.readdirSync(mem).filter((n) => n.includes('.tmp-')), [])
})

sq('重签提交以后，新开的连接读不通：不删副本，报错点名', async (t) => {
  const { mem } = migrated(t)
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const { exec, prepare } = DatabaseSync.prototype
  let committed = false
  DatabaseSync.prototype.exec = function (text) { const out = exec.call(this, text); if (text === 'COMMIT') committed = true; return out }
  DatabaseSync.prototype.prepare = function (text) { if (committed) throw new Error('读不通'); return prepare.call(this, text) }
  let caught
  try { await resignStorage(mem, { write: true }) } catch (error) { caught = error } finally { Object.assign(DatabaseSync.prototype, { exec, prepare }) }
  assert.ok(committed)
  assert.equal(copiesIn(mem).length, 1)
  assert.ok(caught?.message.includes(copiesIn(mem)[0]), String(caught?.message))
})
