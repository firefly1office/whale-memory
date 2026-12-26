// 阶段 4 复审修复的回归测试（0.26.2）。
//
// 覆盖三条必修与一条"定下来"：
// 1. 有 memory.sqlite 时，擦除后按原始字节搜整个目录，正文必须搜不到；
// 2. 恢复"擦除之前"的备份，不会把撤回记录与审计一起抹掉；
// 3. 记录行已经不在、但这次清掉了残留事件时，审计要留一条；
// 4. 共用旧 id 的条目被擦掉时，墓碑记下这个旧 id（读路径维持"对不上"，见文档）。
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import { eraseExperience, internals as eraseInternals } from '../packages/core/lib/erase.js'
import { exportMemory } from '../packages/core/lib/export-memory.js'
import * as tombstones from '../packages/core/lib/tombstones.js'
import * as audit from '../packages/core/lib/audit.js'
import * as laterEvents from '../packages/core/lib/later-events.js'
import * as factKey from '../packages/core/lib/fact-key.js'
import { openDatabase } from '../packages/core/lib/sqlite-store.js'
import { exportArchive, importArchive } from '../packages/core/lib/archive.js'
import { runDoctor } from '../tools/doctor.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const HAS_SQLITE = typeof process.getBuiltinModule === 'function' && Boolean(process.getBuiltinModule('node:sqlite'))
const sq = HAS_SQLITE ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)

const NEW = (t) => {
  const dir = tmpDir('whale-erase-fix-')
  t.after(() => safeRemove(dir))
  return dir
}

const linesOf = (dir, name) => {
  try { return fs.readFileSync(path.join(dir, name), 'utf8').split('\n').filter((l) => l.trim()) } catch { return [] }
}

// 按原始字节搜整个目录（含 sqlite / -wal / -shm）
function hasBytes(dir, needle) {
  const target = Buffer.from(needle, 'utf8')
  const walk = (d) => {
    for (const entry of fs.readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) { const hit = walk(full); if (hit) return hit; continue }
      let buf
      try { buf = fs.readFileSync(full) } catch { continue }
      if (buf.includes(target)) return full
    }
    return ''
  }
  return walk(dir)
}

// 把 JSONL 迁移进 sqlite（与线上同一条路径）
function migrate(dir) {
  const r = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), dir, '--write'], { encoding: 'utf8' })
  assert.equal(r.status, 0, 'migrate 应该成功：' + String(r.stdout || '') + String(r.stderr || ''))
}

sq('擦除：有 sqlite 时，正文/想法/后记/未完成/备注/联想理由在库文件里也搜不到', (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '薄荷糖MARK1 的约定', thought: '想法MARK2', unfinished: '未完成MARK3' })
  exp.reviseExperience(dir, { id: a.id, thought: '后记MARK4' })
  exp.setUnfinishedState(dir, { id: a.id, choice: 'shelved', note: '结案MARK5' })
  const b = exp.addExperience(dir, { text: '另一条经历' })
  exp.linkExperiences(dir, { from: a.id, to: b.id, reason: '联想MARK6' })
  migrate(dir)

  const res = eraseExperience(dir, { id: a.id, reason: '她要求忘掉', actor: 'self' })
  assert.equal(res.removed.sqlite, true, '这次擦除应该动了库')

  for (const marker of ['薄荷糖MARK1', '想法MARK2', '未完成MARK3', '后记MARK4', '结案MARK5', '联想MARK6']) {
    const hit = hasBytes(dir, marker) || false
    assert.equal(hit, false, marker + ' 还留在 ' + hit)
  }
})

// 上面那条只有两条短经历，数据页从没挪过。条数多了、正文长了，SQLite 写入时会拆页挪行，原地留下旧拷贝
sq('擦除：写入时挪过的旧拷贝也不留在库文件里', (t) => {
  const dir = NEW(t)
  const ids = Array.from({ length: 120 }, (_, i) => exp.addExperience(dir, { text: '暗号' + String(i).padStart(4, '0') + '结尾' + '平常的一天'.repeat(4 + (i * 37) % 60) }).id)
  migrate(dir)
  const gone = ids.map((id, i) => ({ id, i })).filter(({ i }) => i % 4 === 0)
  for (const { id } of gone) {
    const r = eraseExperience(dir, { id, reason: '她要求忘掉', actor: 'self' })
    assert.equal(r.removed.sqliteRecords, 1)
    assert.equal('storeResidue' in r, false)
  }
  const left = gone.filter(({ i }) => hasBytes(dir, '暗号' + String(i).padStart(4, '0') + '结尾'))
  assert.deepEqual(left, [])
  assert.equal(exp.loadAll(dir).length, 90, '别的经历都在')
  assert.ok(hasBytes(dir, '暗号0001结尾'), '对照：没撤回的搜得到')
})

sq('擦除：别的连接正占着读时，删得掉但清不干净，回执要说；它走了以后再撤一次就补上', async (t) => {
  const { DatabaseSync } = await import('node:sqlite')
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '薄荷糖MARK7 的约定' + '长'.repeat(1500) })
  for (let i = 0; i < 6; i++) exp.addExperience(dir, { text: '长'.repeat(1900) })
  migrate(dir)
  const reader = new DatabaseSync(path.join(dir, 'memory.sqlite'))
  t.after(() => { try { reader.close() } catch { } })
  reader.exec('PRAGMA journal_mode = WAL') // 不是 WAL 时，占着读的连接会让整个撤回做不成（一直如此）
  reader.exec('BEGIN')
  reader.prepare('SELECT count(*) FROM records').get()
  const r = eraseExperience(dir, { id: a.id, reason: '她要求忘掉', actor: 'self' })
  assert.equal(r.removed.sqliteRecords, 1)
  assert.equal(r.storeResidue, true)
  assert.equal(exp.loadAll(dir).some((row) => row.id === a.id), false, '接口读不到')
  reader.exec('COMMIT')
  reader.close()
  const again = eraseExperience(dir, { id: a.id, reason: '补清', actor: 'self' })
  assert.equal(again.alreadyGone, true)
  assert.equal('storeResidue' in again, false)
  assert.equal(hasBytes(dir, '薄荷糖MARK7'), '')
})

test('擦除：以前写到一半留下的临时文件，撤回时一起清掉；别的文件不碰', (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '第一件：普通的一天' })
  const b = exp.addExperience(dir, { text: '第二件：薄荷糖MARK8' })
  // 真起一个进程撤回第一件，在临时文件要换成正式文件的那一刻被杀掉
  const child = `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const real = fs.renameSync
fs.renameSync = (from, to) => { if (String(to).endsWith('self-experience.jsonl')) process.kill(process.pid, 'SIGKILL'); return real(from, to) }
syncBuiltinESMExports()
const { eraseExperience } = await import(${JSON.stringify(pathToFileURL(path.join(root, 'packages/core/lib/erase.js')).href)})
eraseExperience(${JSON.stringify(dir)}, { id: ${JSON.stringify(a.id)}, reason: 'r', actor: 'self' })`
  assert.notEqual(spawnSync(process.execPath, ['--input-type=module', '-e', child], { encoding: 'utf8' }).status, 0, '前提：子进程是被杀掉的')
  assert.ok(fs.readdirSync(dir).some((name) => name.startsWith('self-experience.jsonl.tmp-')), '前提：真的留下了临时文件')
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl.tmp-我自己留的'), '别动')
  assert.equal(eraseExperience(dir, { id: b.id, reason: '她要求忘掉', actor: 'self' }).ok, true)
  assert.equal(hasBytes(dir, '薄荷糖MARK8'), '')
  assert.equal(fs.readFileSync(path.join(dir, 'self-experience.jsonl.tmp-我自己留的'), 'utf8'), '别动')
})

test('撤回没删完（墓碑写了、行还在）的经历：默认导出里也没有它', (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '薄荷糖MARK9' })
  exp.addExperience(dir, { text: '另一件事' })
  exp.reviseExperience(dir, { id: a.id, thought: '后来的话MARK9' })
  const before = eraseInternals.beforeDelete
  eraseInternals.beforeDelete = () => { throw new Error('模拟：删行之前断电') }
  try { assert.throws(() => eraseExperience(dir, { id: a.id, reason: '她要求忘掉', actor: 'self' }), (e) => e.code === 'ERASE_FAILED') } finally { eraseInternals.beforeDelete = before }
  for (const opts of [undefined, { includeSealed: false }]) {
    const out = exportMemory(dir, opts)
    assert.equal(out.includes('MARK9'), false)
    assert.ok(out.includes('另一件事'))
  }
})

test('恢复"擦除之前"的备份：撤回记录与审计不能被抹掉', (t) => {
  const dir = NEW(t)
  const out = NEW(t)
  const a = exp.addExperience(dir, { text: '会被撤回的一条' })
  exp.addExperience(dir, { text: '留着的一条' })

  const exported = exportArchive(dir, out)
  const archiveDir = typeof exported === 'string' ? exported : (exported && (exported.dir || exported.path)) || ''
  assert.ok(archiveDir, '导出应该返回目录')

  eraseExperience(dir, { id: a.id, reason: '她要求忘掉', actor: 'self' })
  assert.equal(tombstones.readAll(dir).rows.length, 1, '擦除后有一条墓碑')

  const imported = importArchive(archiveDir, dir, { force: true })
  assert.equal(imported.skippedTombstoned, 1, '恢复时应剔掉 1 条已撤回记录')

  // 恢复"擦除之前"的备份，不该把撤回过的经历带回来：她要求忘掉的，不能靠翻旧备份复活。
  assert.equal(exp.loadAll(dir).some((r) => r.id === a.id), false, '已撤回的记录不能被恢复带回来')
  const after = tombstones.readAll(dir)
  assert.equal(after.rows.length, 1, '墓碑不能被换掉')
  assert.equal(after.rows[0].id, a.id)

  const erases = audit.read(dir, { action: 'erase' })
  assert.ok(erases.length >= 1, '审计里的擦除记录也要留着')

  // 记录没回来，体检不该报"已撤回的 id 又出现"
  const report = runDoctor(dir)
  const check = report.checks.find((c) => c.name === '封存一致性')
  assert.equal(check.ok, true, '没有复活记录，体检应当全绿：' + JSON.stringify(check))
})

// 统一身份 ① fix2 保守规则（brief-fix2-conservative）：不再顺手清孤儿事件：记录行和墓碑都没有时回「没有这条」，零改动、不记审计
test('记录行已不在、也没有墓碑：回「没有这条」，残留事件原样留着，不清孤儿', (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '崩溃后重跑的那一条' })
  laterEvents.append(dir, { id: a.id, thought: '残留后记' })

  // 模拟"删了记录、没来得及删事件就崩了"
  const kept = linesOf(dir, 'self-experience.jsonl').filter((line) => JSON.parse(line).id !== a.id)
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl'), kept.join('\n') + '\n', 'utf8')

  const res = eraseExperience(dir, { id: a.id, reason: '补删残留', actor: 'self' })
  assert.equal(res.alreadyGone, true)
  assert.equal(res.tombstone, false)
  assert.equal(Number(res.removed.later), 0, '残留后记不清')
  assert.equal(linesOf(dir, 'later-events.jsonl').length, 1)

  const notes = audit.read(dir, { action: 'erase' })
  assert.equal(notes.length, 0, '什么都没删，不记审计')
})

// 统一身份 ① fix2 保守规则（brief-fix2-conservative）：有共用旧 id 的经历不撤，拒绝、零改动，要人工处理
test('共用旧 id：擦掉其中一条时拒绝（ERASE_SHARED_ALIAS），不写墓碑、不删行', (t) => {
  const dir = NEW(t)
  const at = '2020-01-01T10:00:00.000Z'
  // 两条 0.10 之前的记录，同一分钟 → 认领出同一个旧 id
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl'),
    JSON.stringify({ at, text: '甲DELTA', thought: '甲的想法' }) + '\n' +
    JSON.stringify({ at, text: '乙EPSILON', thought: '乙的想法' }) + '\n', 'utf8')

  const rows = exp.loadAll(dir)
  assert.equal(rows.length, 2)
  // loadAll 遇到共用旧 id 会把 formerId 清掉（对不上就不归任何人），所以这里按规则自己算一遍
  const former = 'exp_legacy_' + at.replace(/\D/g, '').slice(0, 12)

  void former
  const before = fs.readFileSync(path.join(dir, 'self-experience.jsonl'), 'utf8')
  assert.throws(() => eraseExperience(dir, { id: rows[0].id, reason: '只撤甲', actor: 'self' }), (e) => e.code === 'ERASE_SHARED_ALIAS')
  assert.equal(tombstones.readAll(dir).rows.length, 0, '没写墓碑')
  assert.equal(fs.readFileSync(path.join(dir, 'self-experience.jsonl'), 'utf8'), before, '一行都没删')
})

// 统一身份 ① fix2 保守规则（brief-fix2-conservative）：甲撤不了（有共用旧 id）；读路径上旧后记仍不挂到任何一条名下
test('共用旧 id：撤回甲被拒绝，写给甲的旧后记不挂到乙名下（读路径）', (t) => {
  const dir = NEW(t)
  const at = '2020-01-01T10:00:00.000Z'
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl'),
    JSON.stringify({ at, text: '甲DELTA' }) + '\n' +
    JSON.stringify({ at, text: '乙EPSILON' }) + '\n', 'utf8')
  const former = 'exp_legacy_' + at.replace(/\D/g, '').slice(0, 12)
  laterEvents.append(dir, { id: former, thought: '写给甲的旧后记GAMMA' })

  const rows = exp.loadAll(dir)
  assert.equal(rows.length, 2)
  // 擦除前：两条共用旧 id，谁都认领不了 → 后记两边都不显示（对不上）
  assert.deepEqual(rows.map((r) => r.later.length), [0, 0])

  assert.throws(() => eraseExperience(dir, { id: rows[0].id, reason: '只撤甲', actor: 'self' }), (e) => e.code === 'ERASE_SHARED_ALIAS')

  const left = exp.loadAll(dir)
  assert.equal(left.length, 2, '甲乙都还在')
  assert.deepEqual(left.map((r) => r.later), [[], []], '写给甲的旧后记不挂到任何一条名下')
  assert.equal(JSON.stringify(left).includes('GAMMA'), false)
  // 事件本身还在盘上（旧 id 上的东西不归乙，也不该被乙的撤回带走）
  assert.equal(fs.readFileSync(path.join(dir, 'later-events.jsonl'), 'utf8').includes('GAMMA'), true)
})

test('已经撤回过、又被带回来的记录，还能再撤掉（不能返回"已撤回"却不删）', async (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '会被带回来的一条BETA' })
  const raw = fs.readFileSync(path.join(dir, 'self-experience.jsonl'), 'utf8')

  eraseExperience(dir, { id: a.id, reason: '第一次撤回', actor: 'self' })
  assert.equal(exp.loadAll(dir).length, 0)

  // 模拟一份"擦除之前"的备份被手工恢复（不走 import，那条路现在会剔掉撤回记录）
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl'), raw, 'utf8')
  assert.equal(exp.loadAll(dir, { includeSealed: true, reason: 'test:resurrected' }).length, 1, '记录确实被带回来了，全量可见但默认仍 retired')
  // 代码审1 建议：默认视图看不见，全量视图带 retired: true；先预热分页缓存，再重撤
  assert.equal(exp.loadAll(dir).length, 0, '默认视图看不见复活的 retired 行')
  assert.equal(exp.loadAll(dir, { includeSealed: true, reason: 'test:resurrected' })[0].retired, true, '全量视图带 retired: true')
  const warm = await exp.page(dir, { limit: 5 })
  assert.deepEqual(warm.rows, [], '预热分页：默认也看不见')
  assert.equal((await exp.page(dir, { limit: 5, includeSealed: true, reason: 'test:resurrected' })).rows[0].retired, true)

  const again = eraseExperience(dir, { id: a.id, reason: '再撤一次', actor: 'self' })
  assert.equal(again.resurrected, true, '这次是复活后重撤')
  assert.equal(again.alreadyGone, false, '不能谎报已撤回')
  assert.equal(exp.loadAll(dir).length, 0, '记录必须真的没了')
  assert.deepEqual((await exp.page(dir, { limit: 5, includeSealed: true, reason: 'test:resurrected' })).rows, [], '预热过的分页在重撤后全量也没有这条')
  assert.equal(fs.readFileSync(path.join(dir, 'self-experience.jsonl'), 'utf8').includes('BETA'), false)
  assert.equal(tombstones.readAll(dir).rows.length, 1, '墓碑仍只有一份')
  const notes = audit.read(dir, { action: 'erase' }).map((r) => String(r.note || ''))
  assert.ok(notes.includes('erase-resurrected'), '审计要记下这次是复活后重撤：' + JSON.stringify(notes))
})

sq('擦除：在任何一步被杀掉，用同一个 id 再撤一次都能清干净', (t) => {
  const base = path.join(NEW(t), 'base')
  const a = exp.addExperience(base, { text: '薄荷糖MARK9 的约定' })
  const b = exp.addExperience(base, { text: '留着的那一条' })
  exp.reviseExperience(base, { id: a.id, thought: '薄荷糖MARK9 的后记' })
  exp.reviseExperience(base, { id: b.id, thought: '别的经历的后记' })
  exp.linkExperiences(base, { from: b.id, to: a.id, reason: '薄荷糖MARK9 让人想起' })
  factKey.setFact(base, { key: '约定.东西', value: '薄荷糖MARK9', expId: a.id })
  migrate(base)
  // 子进程在第 k 次改动磁盘以后立刻退出，不走任何收尾：等于断电
  const child = `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
let left = Number(process.argv[2])
const step = () => { if (--left === 0) process.exit(83) }
for (const name of ['renameSync', 'appendFileSync', 'writeFileSync']) { const real = fs[name]; fs[name] = (...a) => { const out = real(...a); step(); return out } }
const exec = DatabaseSync.prototype.exec
DatabaseSync.prototype.exec = function (text) { const out = exec.call(this, text); if (/COMMIT|VACUUM/.test(text)) step(); return out }
syncBuiltinESMExports()
const { eraseExperience } = await import(process.argv[3])
eraseExperience(process.argv[4], { id: process.argv[5], reason: '她要求忘掉', actor: 'self' })`
  const script = path.join(path.dirname(base), 'die.mjs')
  fs.writeFileSync(script, child)
  let died = 0
  for (let k = 1; k < 60; k++) {
    const dir = path.join(path.dirname(base), 'k' + k)
    copyTree(base, dir)
    const r = spawnSync(process.execPath, ['--no-warnings', script, String(k), pathToFileURL(path.join(root, 'packages/core/lib/erase.js')).href, dir, a.id], { encoding: 'utf8' })
    if (r.status === 0) break
    assert.equal(r.status, 83, r.stderr)
    died += 1
    const again = eraseExperience(dir, { id: a.id, reason: '再撤一次', actor: 'self' })
    assert.equal(again.ok, true)
    assert.equal(hasBytes(dir, '薄荷糖MARK9'), '', '死在第 ' + k + ' 步，重撤的回执：' + JSON.stringify(again))
    assert.ok(hasBytes(dir, '留着的那一条') && hasBytes(dir, '别的经历的后记'))
    assert.equal(eraseExperience(dir, { id: a.id, reason: '再撤一次', actor: 'self' }).cleaned, 0, '第三次就没有东西可清了')
  }
  assert.ok(died >= 6, '至少断在六个不同的地方，实际 ' + died)
})

sq('擦除：主文件没了、库里还有同一个 id 却不是墓碑说的那条，不撤也不报成功', (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '原来那条' })
  migrate(dir)
  eraseExperience(dir, { id: a.id, reason: '她要求忘掉', actor: 'self' })
  const db = openDatabase(dir)
  db.prepare('INSERT INTO records (id, day, at, json) VALUES (?, ?, ?, ?)').run(a.id, '', '', JSON.stringify({ id: a.id, at: new Date().toISOString(), then: { text: '另一条' } }))
  db.close()
  assert.throws(() => eraseExperience(dir, { id: a.id, reason: '再撤一次', actor: 'self' }), { code: 'ERASE_RETIRED_UNVERIFIED' })
  assert.ok(hasBytes(dir, '另一条'))
})

test('擦除：改后记文件之前读不出原文，整个停下；放回去的时候不把别人的后记删掉', (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '要撤的' })
  const b = exp.addExperience(dir, { text: '要留的' })
  for (const { id } of [a, b]) exp.reviseExperience(dir, { id, thought: '后记' })
  const later = path.join(dir, 'later-events.jsonl')
  const before = fs.readFileSync(later)
  const real = fs.readFileSync
  eraseInternals.beforeDelete = () => { fs.readFileSync = (p, ...rest) => { if (p === later) throw Object.assign(new Error('读取失败'), { code: 'EIO' }); return real(p, ...rest) } }
  try { assert.throws(() => eraseExperience(dir, { id: a.id, reason: '她要求忘掉', actor: 'self' }), { code: 'EIO' }) } finally { fs.readFileSync = real; eraseInternals.beforeDelete = null }
  assert.deepEqual(fs.readFileSync(later), before)
  assert.equal(eraseExperience(dir, { id: a.id, reason: '再撤一次', actor: 'self' }).removed.later, 1)
  assert.equal(exp.currentView(dir, b.id).later.length, 1)
})

test('擦除：核过以后有不拿锁的进程追加了一条，停下，不盖掉它', (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '要撤的' })
  exp.addExperience(dir, { text: '要留的' })
  const line = JSON.stringify({ id: 'exp_late', at: new Date().toISOString(), then: { text: '刚写下的' } }) + '\n'
  eraseInternals.beforeDelete = () => fs.appendFileSync(path.join(dir, 'self-experience.jsonl'), line)
  try { assert.throws(() => eraseExperience(dir, { id: a.id, reason: '她要求忘掉', actor: 'self' }), { code: 'CONCURRENT_WRITE' }) } finally { eraseInternals.beforeDelete = null }
  assert.ok(exp.loadAll(dir).some((r) => r.id === 'exp_late'))
  assert.equal(eraseExperience(dir, { id: a.id, reason: '再撤一次', actor: 'self' }).removed.records, 1)
  assert.deepEqual(exp.loadAll(dir).map((r) => r.then.text).sort(), ['刚写下的', '要留的'].sort())
})

test('擦除：以前留下的临时文件被占着、清不掉，回执要点名；放开以后再撤一次就没了', (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '薄荷糖MARK10' })
  const name = 'self-experience.jsonl.tmp-4321-' + crypto.randomUUID()
  fs.copyFileSync(path.join(dir, 'self-experience.jsonl'), path.join(dir, name))
  const real = fs.rmSync
  fs.rmSync = (p, ...rest) => { if (String(p).endsWith(name)) throw Object.assign(new Error('占着'), { code: 'EBUSY' }); return real(p, ...rest) }
  let r
  try { r = eraseExperience(dir, { id: a.id, reason: '她要求忘掉', actor: 'self' }) } finally { fs.rmSync = real }
  assert.deepEqual(r.leftoverCopies, [name])
  assert.equal('leftoverCopies' in eraseExperience(dir, { id: a.id, reason: '再撤一次', actor: 'self' }), false)
  assert.equal(hasBytes(dir, '薄荷糖MARK10'), '')
})

test('擦除：上一次没删完，剩下的后记挂在旧 id 上，重撤也清；旧 id 现在归了别的经历就不动', (t) => {
  for (const taken of [false, true]) {
    const dir = NEW(t)
    const at = '2026-11-01T03:00:00.000Z'
    const row = (id, extra) => JSON.stringify({ id, at, day: '2026-11-01', then: { text: '一件事 ' + id }, ...extra }) + '\n'
    const main = path.join(dir, 'self-experience.jsonl')
    fs.writeFileSync(main, row('exp_now', { formerId: 'exp_before' }) + row('exp_other'))
    laterEvents.append(dir, { id: 'exp_before', thought: '挂在旧 id 上的后记' })
    const later = path.join(dir, 'later-events.jsonl')
    const old = fs.readFileSync(later)
    assert.equal(eraseExperience(dir, { id: 'exp_now', reason: '她要求忘掉', actor: 'self' }).removed.later, 1)
    fs.writeFileSync(later, old)
    if (taken) fs.appendFileSync(main, row('exp_before'))
    const again = eraseExperience(dir, { id: 'exp_now', reason: '再撤一次', actor: 'self' })
    assert.equal(again.alreadyGone, true)
    assert.equal(again.removed.later, taken ? 0 : 1)
    assert.equal(again.cleaned, taken ? 0 : 1)
    assert.equal(linesOf(dir, 'audit.jsonl').filter((l) => l.includes('erase-resumed')).length, taken ? 0 : 1, '补删了东西要留一笔账')
  }
})
