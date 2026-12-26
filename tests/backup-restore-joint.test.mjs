// 撤回归属要把 JSONL 和库里的经历放在一起算（复核挖出来的跨容器边界情况），以及撤回路径、恢复演练、校验、轮换的几处收尾。
// 全部用临时目录和虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as archive from '../packages/core/lib/archive.js'
import * as factKey from '../packages/core/lib/fact-key.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { restoreCheck } from '../packages/core/lib/ops/restore-check.js'
import { backup } from '../packages/core/lib/ops/backup.js'
import { lineHash } from '../packages/core/lib/withdrawal-plan.js'
import { legacyOnlyRecord, insertLegacyRecord, insertLegacyLater } from './_legacy-store.mjs'
import { resignStorage } from '../packages/core/lib/ops/resign-storage.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const sqlite = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null
const sq = sqlite ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)

function tmp(t) {
  const dir = tmpDir('whale-joint-')
  t.after(() => safeRemove(dir))
  return dir
}
function layout(t) {
  const data = tmp(t)
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  return { data, mem, out: tmp(t) }
}
const fresh = (t) => {
  const dir = path.join(tmp(t), 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(dir, { recursive: true })
  return dir
}
const migrate = (mem) => {
  const r = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8', timeout: 2 * 60 * 1000 })
  assert.equal(r.status, 0, r.stdout + r.stderr)
}
const appendToStore = async (mem, row) => insertLegacyRecord(mem, row)

const AT = '2025-03-01T10:00:00.000Z'
const MINUTE_ID = 'exp_legacy_' + AT.replace(/\D/g, '').slice(0, 12)
const modernRow = (id, text, extra = {}) => ({ id, at: AT, day: '2025-03-01', author: 'self', source: 'own-time', kind: '其它', weight: 'normal', then: { text, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: { at: AT } }, later: [], status: 'kept', ...extra })
const modern = (id, text, extra = {}) => JSON.stringify(modernRow(id, text, extra))
const legacy = (text, at = AT) => JSON.stringify({ text, at })
const tomb = (id, hash, ids) => JSON.stringify({ v: 1, id, at: AT, reason: '测试', actor: 'self', hash, ...(ids ? { ids } : {}) })
const ids = (rows) => rows.map((r) => r.id)
const append = (dir, name, line) => fs.appendFileSync(path.join(dir, name), line + '\n', 'utf8')
// 统一身份 ②（2.1 v2.1）：业务写 setFact 带 expId 时在锁里解析身份，弱旧 id / 只在库里的 id 一律 EXPERIENCE_NOT_FOUND。
// 这里要的是「旧版本早就挂在弱旧 id 上的事实」这种旧数据，所以按 setFact 的行格式直接追加原始事件造数。
const rawFact = (dir, key, value, expId) => append(dir, 'fact-events.jsonl', JSON.stringify({ v: 1, type: 'fact_set', id: 'fact_fixture_' + Math.random().toString(36).slice(2, 10), key, value, expId, at: AT, day: AT.slice(0, 10) }))

sq('旧 id 在 JSONL 里是两条共用的、过期的库里只见过一条：挂在它上面的事实不能当成撤回那条的一起删', (t) => {
  const { mem, out } = layout(t)
  const A = 'exp_legacy_20250301100000_aaaa1111'
  append(mem, 'self-experience.jsonl', modern(A, '迁移进库的那条', { formerId: MINUTE_ID }))
  migrate(mem)
  append(mem, 'self-experience.jsonl', legacy('后来追加、只在 JSONL 里的同一分钟那条'))
  rawFact(mem, '那天.地点', '码头', MINUTE_ID)
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const target = fresh(t)
  copyTree(mem, target)
  // 统一身份 ① fix2 保守规则（brief-fix2-conservative）：A 有共用的旧 id，撤回直接拒绝、零改动（不再走到导入那一步）
  void pkg
  assert.throws(() => eraseExperience(target, { id: A, reason: '测试：撤回', actor: 'self' }), (e) => e.code === 'ERASE_SHARED_ALIAS')
  assert.equal(fs.existsSync(path.join(target, 'tombstones.jsonl')), false, '没写墓碑')
  assert.equal(factKey.readFacts(target, { includeSealed: true, reason: 'test:joint' }).current.length, 1, '共用的旧 id 上的事实不删')
  // 代码审1 建议：全量里在，默认视图里看不见（共用旧 id 上的事实说不准是谁的）
  assert.equal(factKey.currentFacts(target).length, 0, '默认视图看不见共用旧 id 上的事实')
})

sq('JSONL 那一行用哈希认出了撤回的显式 id、库里同一条重新序列化过：一起剔掉，不报分不清', async (t) => {
  const { mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), ' ' + modern(MINUTE_ID, '行首多一个空格的那条') + '\n' + modern('exp_keep', '留着的') + '\n', 'utf8')
  migrate(mem)
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  eraseExperience(mem, { id: MINUTE_ID, reason: '测试：撤回', actor: 'self' })
  archive.importArchive(pkg.dir, mem, { force: true })
  await resignStorage(mem, { write: true })
  assert.deepEqual(ids(exp.loadAll(mem)), ['exp_keep'])
  assert.deepEqual(ids(exp.loadAll(mem, { backend: 'sqlite' })), ['exp_keep'])
})

// 统一身份 ① fix2 保守规则（brief-fix2-conservative）：旧墓碑只记了分钟旧 id（不是哪一条的当前 id），证明不了，整次拒绝导入
test('早期墓碑只记了同一分钟的旧 id、哈希能对上其中一条：也证明不了是哪条的当前 id，拒绝导入', (t) => {
  const { mem, out } = layout(t)
  const a = legacy('撤回的那条')
  const b = JSON.stringify({ text: '同一分钟的另一条', at: AT })
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), a + '\n' + b + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), tomb(MINUTE_ID, lineHash(a)) + '\n', 'utf8')
  assert.throws(() => archive.importArchive(pkg.dir, mem, { force: true }), (e) => e.code === 'IMPORT_TOMBSTONE_UNCERTAIN' && e.count === 2)
})

test('只记了日期的旧经历，它的旧 id 不到 12 位：另一份备份里显式用这个 id 的经历不会被当成撤回的删掉', (t) => {
  const { mem, out } = layout(t)
  const DAY_ID = 'exp_legacy_20250301'
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), modern(DAY_ID, '显式用了这个 id 的另一条') + '\n', 'utf8')
  factKey.setFact(mem, { key: '另一条.事', value: '还在', expId: DAY_ID })
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const target = fresh(t)
  fs.writeFileSync(path.join(target, 'self-experience.jsonl'), legacy('只记了日期的旧经历', '2025-03-01') + '\n', 'utf8')
  const [old] = exp.loadAll(target)
  eraseExperience(target, { id: old.id, reason: '测试：撤回', actor: 'self' })
  assert.ok(JSON.parse(fs.readFileSync(path.join(target, 'tombstones.jsonl'), 'utf8').trim()).ids.includes(DAY_ID))
  assert.throws(() => archive.importArchive(pkg.dir, target, { force: true }), /分不清/)
})

sq('墓碑里的旧 id 在备份里是两条共用的、又有事实挂在上面：分不清归谁，拒绝导入', async (t) => {
  const { mem, out } = layout(t)
  append(mem, 'self-experience.jsonl', modern('exp_placeholder', '迁移前的一条'))
  migrate(mem)
  const A = 'exp_legacy_20250301100000_aaaa1111'
  const B = 'exp_legacy_20250301100030_bbbb2222'
  await appendToStore(mem, modernRow(A, '只写进库的那条', { formerId: MINUTE_ID }))
  await appendToStore(mem, modernRow(B, '后来写的同一分钟那条', { formerId: MINUTE_ID }))
  rawFact(mem, '那天.地点', '码头', MINUTE_ID)
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  // 目标：另一份副本里 A 独占这个旧 id，正常撤回 A，墓碑记下了旧 id
  const target = fresh(t)
  fs.writeFileSync(path.join(target, 'self-experience.jsonl'), modern(A, '只写进库的那条', { formerId: MINUTE_ID }) + '\n', 'utf8')
  eraseExperience(target, { id: A, reason: '测试：撤回', actor: 'self' })
  assert.ok(JSON.parse(fs.readFileSync(path.join(target, 'tombstones.jsonl'), 'utf8').trim()).ids.includes(MINUTE_ID))
  // 统一身份 ① fix2 保守规则（brief-fix2-conservative）：B 的旧 id 出现在墓碑里、又证明不了，按「分不清」拒绝，不再单列「共用」
  assert.throws(() => archive.importArchive(pkg.dir, target, { force: true }), (e) => e.code === 'IMPORT_TOMBSTONE_UNCERTAIN')
})

sq('撤回：这条经历的旧 id 被库里另一条经历当主键用着——不删别人，整次拒绝', async (t) => {
  const { mem } = layout(t)
  const A = 'exp_legacy_20250301100000_aaaa1111'
  append(mem, 'self-experience.jsonl', modern(A, '有旧 id 的那条', { formerId: MINUTE_ID }))
  migrate(mem)
  await appendToStore(mem, modernRow(MINUTE_ID, '只在库里、显式用了这个 id 的另一条'))
  insertLegacyLater(mem, MINUTE_ID, '另一条的后记')
  assert.throws(() => eraseExperience(mem, { id: A, reason: '测试：撤回', actor: 'self' }), (e) => e.code === 'ERASE_STORE_RECORD_CONFLICT')
  const rows = exp.loadAll(mem, { backend: 'sqlite', includeSealed: true, reason: 'test:conflict' })
  assert.ok(ids(rows).includes(MINUTE_ID) && ids(rows).includes(A), '两条都还在')
  assert.equal(rows.find((r) => r.id === MINUTE_ID).later.length, 1, '别人的后记还在')
// 统一身份 ① 代码审3-应改2：能事先看出的库内归属冲突在写墓碑之前就拒绝，不写墓碑，A 不会变成 retired
  assert.equal(fs.existsSync(path.join(mem, 'tombstones.jsonl')), false, '没写墓碑')
  assert.equal(rows.find((r) => r.id === A).retired, undefined, 'A 不是 retired')
})

sq('撤回：库里记录的主键和内容身份对不上——不删别人的正文，整次拒绝', async (t) => {
  const { mem } = layout(t)
  const a = exp.addExperience(mem, { text: '迁移前的 A' })
  migrate(mem)
  const b = insertLegacyRecord(mem, legacyOnlyRecord(mem, '只在库里的 B'))
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  const ja = db.prepare('SELECT json FROM records WHERE id = ?').get(a.id).json
  const jb = db.prepare('SELECT json FROM records WHERE id = ?').get(b.id).json
  const upd = db.prepare('UPDATE records SET json = ? WHERE id = ?')
  upd.run(jb, a.id)
  upd.run(ja, b.id)
  db.close()
  assert.throws(() => eraseExperience(mem, { id: a.id, reason: '测试：撤回', actor: 'self' }), (e) => e.code === 'ERASE_STORE_RECORD_CONFLICT')
  // 统一身份 ① 代码审3-应改2：能事先看出的库内归属冲突在写墓碑之前就拒绝，不写墓碑
  assert.equal(fs.existsSync(path.join(mem, 'tombstones.jsonl')), false, '没写墓碑')
})

sq('恢复演练：导入剔过库时，原库的新鲜度登记变了也要报出来', (t) => {
  const { data, mem, out } = layout(t)
  const a = exp.addExperience(mem, { text: '迁移前的 A' })
  exp.addExperience(mem, { text: '迁移前的 B' })
  migrate(mem)
  // 原目录里留着 A 的墓碑、A 本身还在（比如被别的工具恢复回来过）：导入时会按墓碑剔
  const line = fs.readFileSync(path.join(mem, 'self-experience.jsonl'), 'utf8').split('\n').find((l) => l.includes(a.id))
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), tomb(a.id, lineHash(line), [a.id]) + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  db.prepare("UPDATE sources SET size = -1 WHERE file = 'self-experience.jsonl'").run()
  db.close()
  const r = restoreCheck({ from: pkg.dir, data })
  assert.ok((r.diffs || []).some((d) => /新鲜度登记/.test(d.field)), JSON.stringify(r))
})

sq('恢复演练：库里的记录 JSON 合法但没有正文，判不可恢复', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  const b = insertLegacyRecord(mem, legacyOnlyRecord(mem, '只在库里的一条'))
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  db.prepare("UPDATE records SET json = '{}' WHERE id = ?").run(b.id)
  db.close()
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  assert.equal(restoreCheck({ from: pkg.dir }).verdict, '不可恢复')
})

test('恢复演练：旧经历的时间只到分钟、按旧 id 撤回后别的经历还引用它——只提醒，不判不可恢复', (t) => {
  const { mem, out } = layout(t)
  const line = legacy('只记到分钟的旧经历', '2025-03-01T10:00')
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), line + '\n', 'utf8')
  const [old] = exp.loadAll(mem)
  assert.match(old.id, /^exp_legacy_202503011000_[0-9a-f]{8}$/)
  exp.addExperience(mem, { text: '引用了它', refs: [old.id] })
  const lines = fs.readFileSync(path.join(mem, 'self-experience.jsonl'), 'utf8').split('\n').filter((l) => l.trim())
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), lines.slice(1).join('\n') + '\n', 'utf8')
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), tomb('exp_legacy_202503011000', lineHash(line)) + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const r = restoreCheck({ from: pkg.dir })
  assert.notEqual(r.verdict, '不可恢复', JSON.stringify(r.checks))
})

test('整包校验按原名逐项对账：两个不同的文件不会因为大小写折叠被当成同一个', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  fs.writeFileSync(path.join(mem, 'K.txt'), '清单里的', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const kelvin = 'K.txt'
  fs.writeFileSync(path.join(pkg.dir, kelvin), '清单外的笔记', 'utf8')
  const names = fs.readdirSync(pkg.dir)
  if (!names.includes(kelvin) || !names.includes('K.txt')) {
    t.skip('这个文件系统把这两个名字当成同一个文件')
    return
  }
  assert.throws(() => archive.verifyArchive(pkg.dir), /不在清单里/)
})

test('备份轮换：目录里有时间更晚的同格式目录时，刚打的这一份照样留着', (t) => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  archive.exportArchive(mem, out, { name: 'memory-backup-2099-01-01T00-00-00-000Z' })
  const res = backup({ data, out, keep: 1 })
  assert.ok(fs.existsSync(res.dir), '刚打的备份还在')
  assert.equal(res.kept[0], path.basename(res.dir))
})
