// 0.37 复核第四、五轮记下的「不急」项，0.38 一并收掉：
// 导出时大小写不同的 WAL 旁文件、-shm 是链接、导入切换目录前的墓碑窗口、联想 to 端的归属判据、
// 恢复演练里同分钟不同指纹的豁免、只在库里的旧经历撤回时漏删旧 id 上的事实。全部用临时目录和虚构数据。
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
import * as linkEvents from '../packages/core/lib/link-events.js'
import * as tombstones from '../packages/core/lib/tombstones.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { restoreCheck } from '../packages/core/lib/ops/restore-check.js'
import { lineHash } from '../packages/core/lib/withdrawal-plan.js'
import { storeOwnersOfAlias } from '../packages/core/lib/sqlite-store.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const sqlite = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null
const sq = sqlite ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)

function tmp(t) {
  const dir = tmpDir('whale-edges-')
  t.after(() => safeRemove(dir))
  return dir
}
function layout(t) {
  const data = tmp(t)
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  return { data, mem, out: tmp(t) }
}
const migrate = (mem) => {
  const r = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8', timeout: 2 * 60 * 1000 })
  assert.equal(r.status, 0, r.stdout + r.stderr)
}
const appendToStore = async (mem, row) => {
  const { openBackend } = await import('../packages/core/lib/storage/backend.js')
  const be = await openBackend({ kind: 'sqlite', dir: mem })
  await be.append(row)
  await be.close()
}
const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)

const AT = '2025-03-01T10:00:00.000Z'
const MINUTE_ID = 'exp_legacy_' + AT.replace(/\D/g, '').slice(0, 12)
const modernRow = (id, text, extra = {}) => ({ id, at: AT, day: '2025-03-01', author: 'self', source: 'own-time', kind: '其它', weight: 'normal', then: { text, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: { at: AT } }, later: [], status: 'kept', ...extra })
const modern = (id, text, extra = {}) => JSON.stringify(modernRow(id, text, extra))
const legacy = (text, at = AT) => JSON.stringify({ text, at })

// 这个盘分不分大小写：只差大小写的两个名字是不是同一个文件
function caseInsensitive(dir) {
  const probe = path.join(dir, 'case-probe.txt')
  fs.writeFileSync(probe, 'x')
  try { return fs.existsSync(path.join(dir, 'CASE-PROBE.TXT')) } finally { fs.rmSync(probe, { force: true }) }
}

sq('导出：不分大小写的盘上，旁文件叫 MEMORY.SQLITE-WAL 也认得是库的旁文件，导出的包能通过校验', (t) => {
  const { mem, out } = layout(t)
  if (!caseInsensitive(mem)) return t.skip('这个盘分大小写，MEMORY.SQLITE-WAL 是另一个文件')
  exp.addExperience(mem, { text: '写进 WAL 的那条之前' })
  migrate(mem)
  // 造一份带未合并 WAL 的库：连接开着、不自动合并，拷出主库和 WAL 的字节
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  db.exec('PRAGMA journal_mode = WAL')
  db.exec('PRAGMA wal_autocheckpoint = 0')
  db.exec('PRAGMA user_version = 7')
  const main = fs.readFileSync(path.join(mem, 'memory.sqlite'))
  const wal = fs.readFileSync(path.join(mem, 'memory.sqlite-wal'))
  db.close()
  assert.ok(wal.length > 0, '没造出 WAL')

  const mem2 = path.join(tmp(t), 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem2, { recursive: true })
  for (const name of fs.readdirSync(mem)) if (name.endsWith('.jsonl')) fs.copyFileSync(path.join(mem, name), path.join(mem2, name))
  fs.writeFileSync(path.join(mem2, 'memory.sqlite'), main)
  fs.writeFileSync(path.join(mem2, 'MEMORY.SQLITE-WAL'), wal)

  const pkg = archive.exportArchive(mem2, out, { name: 'pkg' })
  assert.doesNotThrow(() => archive.verifyArchive(pkg.dir))
  const names = JSON.parse(fs.readFileSync(path.join(pkg.dir, 'manifest.json'), 'utf8')).files.map((f) => f.name)
  assert.ok(names.includes('memory.sqlite'))
  assert.ok(!names.some((n) => n.toLowerCase() === 'memory.sqlite-wal'), 'WAL 已经收进库，不该再单独列：' + names.join(','))
})

sq('导出：-shm 是链接时不打开库（不让 SQLite 顺着链接往外写），库按原样拷', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  migrate(mem)
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  db.exec('PRAGMA journal_mode = WAL')
  db.close()
  const victim = path.join(tmp(t), 'outside.bin')
  fs.writeFileSync(victim, 'keep me')
  try { fs.symlinkSync(victim, path.join(mem, 'memory.sqlite-shm')) } catch (error) {
    return t.skip('这台机器建不了符号链接：' + String(error && error.code))
  }
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  assert.equal(fs.readFileSync(victim, 'utf8'), 'keep me', '链接指向的文件被改了')
  assert.deepEqual(fs.readFileSync(path.join(pkg.dir, 'memory.sqlite')), fs.readFileSync(path.join(mem, 'memory.sqlite')), '库应按原样拷')
})

test('导入：最后一次核墓碑之后、挪走旧目录之前有人撤回，挪走之后能接住，旧目录原样放回', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '备份里有、后来被撤回的那条' })
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  exp.addExperience(mem, { text: '目标目录里另一条' })
  const lateTomb = JSON.stringify({ v: 1, id: 'exp_late', ids: ['exp_late'], at: AT, reason: '导入中途撤回', actor: 'self', hash: 'a'.repeat(64) })
  const target = path.resolve(mem)
  const realRename = fs.renameSync
  let injected = false
  fs.renameSync = function (from, to) {
    // 正要把旧目录挪走：模拟就在这之前有人写下一条墓碑
    if (!injected && path.resolve(String(from)) === target) {
      injected = true
      fs.appendFileSync(path.join(target, 'tombstones.jsonl'), lateTomb + '\n', 'utf8')
    }
    return realRename.apply(this, arguments)
  }
  try {
    assert.throws(() => archive.importArchive(pkg.dir, mem, { force: true }), /withdrawn in the target directory while importing/)
  } finally {
    fs.renameSync = realRename
  }
  assert.ok(injected, '没有走到挪旧目录那一步')
  assert.match(readText(path.join(mem, 'tombstones.jsonl')), /exp_late/, '新写的墓碑丢了')
  assert.equal(exp.loadAll(mem).length, 2, '旧目录没有原样放回')
  const leftovers = fs.readdirSync(path.dirname(target)).filter((n) => n.includes('.import-stage-') || n.includes('.pre-import-') || n.endsWith('.import-journal.json'))
  assert.deepEqual(leftovers, [], '留下了暂存目录、备份或日志')
})

sq('撤回：库里联想的正文是 B→A、索引误记成 C，撤回 A 和导入一样拒绝，库和文件都不改', (t) => {
  const { mem } = layout(t)
  const a = exp.addExperience(mem, { text: '被指向的 A' }).id
  const b = exp.addExperience(mem, { text: '指出去的 B' }).id
  const c = exp.addExperience(mem, { text: '无关的 C' }).id
  linkEvents.link(mem, { from: b, to: a, reason: '想到一起' })
  migrate(mem)
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  db.prepare("UPDATE events SET exp_id = ? WHERE kind = 'link'").run(c)
  db.close()
  const before = { rec: readText(path.join(mem, 'self-experience.jsonl')), link: readText(path.join(mem, 'link-events.jsonl')) }
  assert.throws(() => eraseExperience(mem, { id: a, reason: '测试', actor: 'self' }), (error) => error.code === 'ERASE_STORE_INDEX_CONFLICT')
  assert.equal(readText(path.join(mem, 'self-experience.jsonl')), before.rec)
  assert.equal(readText(path.join(mem, 'link-events.jsonl')), before.link)
  const db2 = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  assert.equal(db2.prepare("SELECT count(*) AS n FROM events WHERE kind = 'link'").get().n, 1)
  db2.close()
  assert.equal(tombstones.readAll(mem).rows.length, 0)
})

test('恢复演练：新墓碑记明了 A 的当前 id，同一分钟、指纹不同的 B 找不到，就是真的找不到（判不可恢复，不只是提醒）', (t) => {
  const { mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), legacy('同一分钟的 A') + '\n' + legacy('同一分钟的 B') + '\n', 'utf8')
  const [ra, rb] = exp.loadAll(mem)
  assert.notEqual(ra.id, rb.id)
  assert.equal(ra.id.slice(0, 'exp_legacy_'.length + 12), MINUTE_ID)
  exp.addExperience(mem, { text: '引用了 B', refs: [rb.id] })
  const lines = fs.readFileSync(path.join(mem, 'self-experience.jsonl'), 'utf8').split('\n').filter((l) => l.trim())
  // A 正式撤回（墓碑记了当前 id 和分钟旧 id）；B 不知怎么没了，没有墓碑
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), lines.slice(2).join('\n') + '\n', 'utf8')
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), JSON.stringify({ v: 1, id: ra.id, ids: [ra.id, MINUTE_ID], at: AT, reason: '测试', actor: 'self', hash: lineHash(lines[0]) }) + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const r = restoreCheck({ from: pkg.dir })
  assert.equal(r.verdict, '不可恢复', JSON.stringify(r.checks))
  const refs = r.checks.find((c) => c.name === '出处都在')
  assert.ok(refs && !refs.ok, JSON.stringify(r.checks))
  assert.ok(!r.checks.some((c) => c.name === '出处核实'), '不该再归到「早期墓碑、没法核实」')
})

sq('撤回只写进库的旧经历：挂在它独占的旧 id 上的事实一起删，墓碑记下旧 id', async (t) => {
  const { mem } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  const A = 'exp_legacy_20250301100000_aaaa1111'
  await appendToStore(mem, modernRow(A, '只写进库的旧经历', { formerId: MINUTE_ID }))
  factKey.setFact(mem, { key: '那天.地点', value: '码头', expId: MINUTE_ID })
  assert.equal(factKey.currentFacts(mem).length, 1)
  const res = eraseExperience(mem, { id: A, reason: '测试', actor: 'self' })
  assert.equal(res.ok, true)
  assert.equal(res.alreadyGone, false)
  assert.equal(factKey.currentFacts(mem).length, 0, '旧 id 上的事实还读得到')
  const [mark] = tombstones.readAll(mem).rows
  assert.ok(mark.ids.includes(MINUTE_ID), JSON.stringify(mark))
  assert.equal(mark.ambiguousIds, undefined)
})

sq('撤回只写进库的旧经历：旧 id 在 JSONL 里还有别的经历用着，事实不删，墓碑记成共用', async (t) => {
  const { mem } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), modern('exp_legacy_20250301100000_cccc3333', 'JSONL 里同一分钟的旧经历', { formerId: MINUTE_ID }) + '\n', 'utf8')
  migrate(mem)
  const A = 'exp_legacy_20250301100000_aaaa1111'
  await appendToStore(mem, modernRow(A, '只写进库的旧经历', { formerId: MINUTE_ID }))
  factKey.setFact(mem, { key: '那天.地点', value: '码头', expId: MINUTE_ID })
  eraseExperience(mem, { id: A, reason: '测试', actor: 'self' })
  assert.equal(factKey.currentFacts(mem).length, 1, '共用旧 id 上的事实分不清归谁，不该删')
  const [mark] = tombstones.readAll(mem).rows
  assert.ok(!mark.ids.includes(MINUTE_ID), JSON.stringify(mark))
  assert.deepEqual(mark.ambiguousIds, [MINUTE_ID])
})

sq('撤回 JSONL 里的旧经历：库里还有只写进库的经历用同一个旧 id，旧 id 上的事实不删', async (t) => {
  const { mem } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), modern('exp_legacy_20250301100000_cccc3333', 'JSONL 里的旧经历', { formerId: MINUTE_ID }) + '\n', 'utf8')
  migrate(mem)
  const [ra] = exp.loadAll(mem)
  await appendToStore(mem, modernRow('exp_legacy_20250301100000_bbbb2222', '只写进库、同一分钟的另一条', { formerId: MINUTE_ID }))
  factKey.setFact(mem, { key: '那天.地点', value: '码头', expId: MINUTE_ID })
  eraseExperience(mem, { id: ra.id, reason: '测试', actor: 'self' })
  assert.equal(factKey.currentFacts(mem).length, 1)
  const [mark] = tombstones.readAll(mem).rows
  assert.deepEqual(mark.ambiguousIds, [MINUTE_ID])
})

sq('按旧 id 撤回只写进库的经历：拒绝并给出当前 id，什么都不改', async (t) => {
  const { mem } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  const A = 'exp_legacy_20250301100000_aaaa1111'
  await appendToStore(mem, modernRow(A, '只写进库的旧经历', { formerId: MINUTE_ID }))
  factKey.setFact(mem, { key: '那天.地点', value: '码头', expId: MINUTE_ID })
  assert.throws(() => eraseExperience(mem, { id: MINUTE_ID, reason: '测试', actor: 'self' }), (error) => error.code === 'ERASE_AMBIGUOUS_ID' && error.message.includes(A))
  assert.equal(factKey.currentFacts(mem).length, 1)
  assert.equal(tombstones.readAll(mem).rows.length, 0)
})

// ---- 0.38 复核（Codex）挖出来的，修完补的回归

const storeCount = (mem, id) => {
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  try { return db.prepare('SELECT count(*) AS n FROM records WHERE id = ?').get(id).n } finally { db.close() }
}

sq('撤回：墓碑里只有旧 id 对得上的，不算同一条被带回来——另一条拿这个 id 当主键的经历撤回时要写自己的墓碑', async (t) => {
  const { mem } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  const A = 'exp_legacy_20250301100000_aaaa1111'
  await appendToStore(mem, modernRow(A, '只写进库的旧经历', { formerId: MINUTE_ID }))
  eraseExperience(mem, { id: A, reason: '测试', actor: 'self' })
  // 后来有一条显式主键就是这个分钟号的 B
  await appendToStore(mem, modernRow(MINUTE_ID, '主键是分钟号的 B'))
  factKey.setFact(mem, { key: '那天.天气', value: '晴', expId: MINUTE_ID })
  const res = eraseExperience(mem, { id: MINUTE_ID, reason: '测试', actor: 'self' })
  assert.equal(res.resurrected, false, '借了 A 的墓碑')
  assert.equal(storeCount(mem, MINUTE_ID), 0)
  assert.equal(factKey.currentFacts(mem).length, 0)
  const marks = tombstones.readAll(mem).rows
  assert.equal(marks.length, 2, JSON.stringify(marks))
  assert.equal(marks[1].id, MINUTE_ID)
})

sq('撤回前查库归属：库被别的连接锁着时抛错，不当成「没有别人用」', (t) => {
  const { mem } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  migrate(mem)
  const holder = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  holder.exec('BEGIN EXCLUSIVE')
  try {
    assert.throws(() => storeOwnersOfAlias(mem, MINUTE_ID), (error) => error.code === 'ERASE_STORE_UNREADABLE')
  } finally {
    holder.exec('ROLLBACK')
    holder.close()
  }
})

sq('撤回：按只写进库的 B 的显式主键撤回，另一条旧经历 A 拿它当旧 id 也不拦——主键优先，删 B 留 A', async (t) => {
  const { mem } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  const A = 'exp_legacy_20250301100000_aaaa1111'
  await appendToStore(mem, modernRow(A, '拿分钟号当旧 id 的 A', { formerId: MINUTE_ID }))
  await appendToStore(mem, modernRow(MINUTE_ID, '主键是分钟号的 B'))
  const res = eraseExperience(mem, { id: MINUTE_ID, reason: '测试', actor: 'self' })
  assert.equal(res.ok, true)
  assert.equal(storeCount(mem, MINUTE_ID), 0)
  assert.equal(storeCount(mem, A), 1, 'A 不该被删')
})

sq('导入：早期备份里只有 A 用这个旧 id，后来撤回 B 时墓碑记过「共用」，也照样能导回（剔掉 A 和它的事实）', async (t) => {
  const { mem, out } = layout(t)
  const A = 'exp_legacy_20250301100000_aaaa1111'
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), modern(A, '有旧 id 的 A', { formerId: MINUTE_ID }) + '\n', 'utf8')
  exp.addExperience(mem, { text: '无关的一条' })
  migrate(mem)
  factKey.setFact(mem, { key: '那天.地点', value: '码头', expId: MINUTE_ID })
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const B = 'exp_legacy_20250301100000_bbbb2222'
  await appendToStore(mem, modernRow(B, '后来只写进库的 B', { formerId: MINUTE_ID }))
  eraseExperience(mem, { id: B, reason: '测试', actor: 'self' })
  eraseExperience(mem, { id: A, reason: '测试', actor: 'self' })
  assert.equal(factKey.currentFacts(mem).length, 0)
  assert.ok(tombstones.readAll(mem).rows.some((m) => Array.isArray(m.ambiguousIds) && m.ambiguousIds.includes(MINUTE_ID)))
  const res = archive.importArchive(pkg.dir, mem, { force: true })
  assert.equal(res.ok, true)
  assert.deepEqual(exp.loadAll(mem).map((r) => r.then.text), ['无关的一条'])
  assert.equal(factKey.currentFacts(mem).length, 0, '撤回过的事实借导入回来了')
})

test('导出：分大小写的盘上，用户自己的 MEMORY.SQLITE-WAL 和库的旁文件只差大小写，拒绝导出并说出文件名', (t) => {
  const { mem, out } = layout(t)
  if (caseInsensitive(mem)) return t.skip('这个盘不分大小写，造不出两个只差大小写的文件')
  exp.addExperience(mem, { text: '一条' })
  fs.writeFileSync(path.join(mem, 'memory.sqlite'), 'not really a database')
  fs.writeFileSync(path.join(mem, 'MEMORY.SQLITE-WAL'), '用户自己的笔记')
  assert.throws(() => archive.exportArchive(mem, out, { name: 'pkg' }), /MEMORY\.SQLITE-WAL/)
})

test('恢复演练：早期墓碑只有分钟号，但导入按哈希认出撤回的是 A——同一分钟的 B 找不到就判不可恢复', (t) => {
  const { mem, out } = layout(t)
  const lineA = legacy('同一分钟的 A')
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), lineA + '\n' + legacy('同一分钟的 B') + '\n', 'utf8')
  const [, rb] = exp.loadAll(mem)
  exp.addExperience(mem, { text: '引用了 B', refs: [rb.id] })
  const lines = fs.readFileSync(path.join(mem, 'self-experience.jsonl'), 'utf8').split('\n').filter((l) => l.trim())
  // A 的原行还在（导入会按墓碑哈希剔掉它）；B 没了，也没有墓碑
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), [lines[0], ...lines.slice(2)].join('\n') + '\n', 'utf8')
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), JSON.stringify({ v: 1, id: MINUTE_ID, at: AT, reason: '测试', actor: 'self', hash: lineHash(lineA) }) + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const r = restoreCheck({ from: pkg.dir })
  assert.equal(r.verdict, '不可恢复', JSON.stringify(r.checks))
  assert.ok(!r.checks.some((c) => c.name === '出处核实'))
})

test('恢复演练：新墓碑 id=分钟号、ids=[分钟号]（撤回的是主键就是分钟号的那条），同一分钟别的指纹找不到就判不可恢复', (t) => {
  const { mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), legacy('同一分钟的 B') + '\n', 'utf8')
  const [rb] = exp.loadAll(mem)
  exp.addExperience(mem, { text: '引用了 B', refs: [rb.id] })
  const lines = fs.readFileSync(path.join(mem, 'self-experience.jsonl'), 'utf8').split('\n').filter((l) => l.trim())
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), lines.slice(1).join('\n') + '\n', 'utf8')
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), JSON.stringify({ v: 1, id: MINUTE_ID, ids: [MINUTE_ID], at: AT, reason: '测试', actor: 'self', hash: 'b'.repeat(64) }) + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const r = restoreCheck({ from: pkg.dir })
  assert.equal(r.verdict, '不可恢复', JSON.stringify(r.checks))
})
