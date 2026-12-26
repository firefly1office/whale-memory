// 备份、导入、恢复演练的边界情况（复核挖出来的），各留一条回归：导入不错删、不放过坏墓碑和分不清的旧墓碑、库里按种类认归属；
// 备份不漏 prompt-overlay 里用户自己的文件、不覆盖用户的 manifest.json、0 字节的库原样留下；
// 恢复演练用严格读法、按顺序比、分清「核不了 / 要重新迁移 / 真坏了」、不把按墓碑剔掉的部分算成差异。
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
import * as chapterEvents from '../packages/core/lib/chapter-events.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { restoreCheck } from '../packages/core/lib/ops/restore-check.js'
import { lineHash } from '../packages/core/lib/withdrawal-plan.js'
import { legacyOnlyRecord, insertLegacyRecord, insertLegacyLater } from './_legacy-store.mjs'
import { resignStorage } from '../packages/core/lib/ops/resign-storage.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const sqlite = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null
const sq = sqlite ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)

function tmp(t) {
  const dir = tmpDir('whale-round3-')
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

const AT = '2025-03-01T10:00:00.000Z'
// 新格式的一行，显式写 id
const modern = (id, text) => JSON.stringify({ id, at: AT, day: '2025-03-01', author: 'self', source: 'own-time', kind: '其它', weight: 'normal', then: { text, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: { at: AT } }, later: [], status: 'kept' })
// 旧格式的一行（0.10 之前）：没有 id，读的时候按内容算；旧 id 按分钟算
const legacy = (text) => JSON.stringify({ text, at: AT })
const MINUTE_ID = 'exp_legacy_' + AT.replace(/\D/g, '').slice(0, 12)

const ids = (rows) => rows.map((r) => r.id)
const manifestNames = (dir) => JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8')).files.map((f) => f.name)

test('导入不错删：旧格式经历的分钟级旧 id 被另一条经历当显式 id 用了，撤回那一条之后导入旧备份，旧格式那条还在', (t) => {
  const { mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), legacy('很久以前的那条') + '\n' + modern(MINUTE_ID, '显式占用了这个 id 的那条') + '\n', 'utf8')
  const before = exp.loadAll(mem)
  assert.equal(before.length, 2)
  const old = before.find((r) => r.id !== MINUTE_ID)
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  eraseExperience(mem, { id: MINUTE_ID, reason: '测试：撤回显式那条', actor: 'self' })
  assert.deepEqual(ids(exp.loadAll(mem)), [old.id], '撤回只动显式那条')
  // 统一身份 ① fix2 保守规则（brief-fix2-conservative）：旧格式那条的旧 id 出现在墓碑里、又证明不了，整次拒绝导入
  assert.throws(() => archive.importArchive(pkg.dir, mem, { force: true }), (e) => e.code === 'IMPORT_TOMBSTONE_UNCERTAIN')
  assert.deepEqual(ids(exp.loadAll(mem)), [old.id], '拒绝导入之后，旧格式那条不能跟着被删')
})

test('墓碑有坏行：拒绝导入，目标目录原样不动', (t) => {
  const { mem, out } = layout(t)
  const a = exp.addExperience(mem, { text: '要撤回的那条' })
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  eraseExperience(mem, { id: a.id, reason: '测试：撤回', actor: 'self' })
  fs.appendFileSync(path.join(mem, 'tombstones.jsonl'), '{"这一行坏了\n', 'utf8')
  const tombBefore = fs.readFileSync(path.join(mem, 'tombstones.jsonl'), 'utf8')
  assert.throws(() => archive.importArchive(pkg.dir, mem, { force: true }), /tombstones[.]jsonl/)
  assert.deepEqual(exp.loadAll(mem, { allowSealCorrupt: true }), [], '撤回过的没有回来')
  assert.equal(fs.readFileSync(path.join(mem, 'tombstones.jsonl'), 'utf8'), tombBefore, '目标目录没被换掉')
})

test('旧格式墓碑（没记 ids）只记了当前 id：经历剔掉，挂在它独占的分钟级旧 id 上的事实也一起剔掉', (t) => {
  const { mem, out } = layout(t)
  const line = legacy('旧格式的那条')
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), line + '\n', 'utf8')
  const [old] = exp.loadAll(mem)
  factKey.setFact(mem, { key: '旧事.地点', value: '码头', expId: MINUTE_ID })
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  // 早期版本写的墓碑：只有 id（当前 id）和那一行的哈希，没有 ids
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), JSON.stringify({ v: 1, id: old.id, at: AT, reason: '旧版本撤回', actor: 'self', hash: lineHash(line) }) + '\n', 'utf8')
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), '', 'utf8')
  archive.importArchive(pkg.dir, mem, { force: true })
  assert.deepEqual(exp.loadAll(mem), [])
  assert.deepEqual(factKey.currentFacts(mem).map((f) => f.key), [], '挂在旧 id 上的事实也要剔')
})

test('旧格式墓碑只记了分钟级旧 id、那一行的哈希又对不上：分不清，拒绝导入', (t) => {
  const { mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), legacy('同一分钟写的那条') + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), JSON.stringify({ v: 1, id: MINUTE_ID, at: AT, reason: '旧版本按旧 id 撤回', actor: 'self', hash: 'f'.repeat(64) }) + '\n', 'utf8')
  assert.throws(() => archive.importArchive(pkg.dir, mem, { force: true }), /分不清/)
})

test('导入不改没碰到的文件：只有不相干的墓碑时，经历文件一个字节都不变（包括没有结尾换行）', (t) => {
  const { mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), modern('exp_keep', '留着的这条'), 'utf8')
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), JSON.stringify({ v: 1, id: 'exp_gone', at: AT, reason: '别的', actor: 'self', hash: 'a'.repeat(64), ids: ['exp_gone'] }) + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const fresh = path.join(tmp(t), 'plugin-data', 'biomimetic-memory')
  const res = archive.importArchive(pkg.dir, fresh)
  assert.deepEqual(res.purged, {})
  assert.equal(fs.readFileSync(path.join(fresh, 'self-experience.jsonl'), 'utf8'), modern('exp_keep', '留着的这条'))
})

sq('库里按种类认归属：经历 id 和章节 id 同名时，撤回和导入都不会删章节', async (t) => {
  const { mem, out } = layout(t)
  chapterEvents.open(mem, { name: '海边的那些天', from: '2025-03-01' })
  const chId = chapterEvents.chapters(mem)[0].id
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), modern('exp_keep', '留着的') + '\n' + modern(chId, '和章节同名的经历') + '\n', 'utf8')
  migrate(mem)
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  eraseExperience(mem, { id: chId, reason: '测试：撤回', actor: 'self' })
  const chaptersInDb = (dir) => {
    const db = new sqlite.DatabaseSync(path.join(dir, 'memory.sqlite'))
    try { return db.prepare("SELECT count(*) AS n FROM events WHERE kind = 'chapter'").get().n } finally { db.close() }
  }
  assert.equal(chaptersInDb(mem), 1, '撤回不删章节')
  archive.importArchive(pkg.dir, mem, { force: true })
  await resignStorage(mem, { write: true })
  assert.equal(chaptersInDb(mem), 1, '导入也不删章节')
  assert.deepEqual(ids(exp.loadAll(mem, { backend: 'sqlite' })), ['exp_keep'])
})

sq('库里事件的索引和内容对不上、又牵涉到撤回过的经历：撤回和导入都不猜归属，整次拒绝，别人的后记还在', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  const a = exp.addExperience(mem, { text: '要撤回的' }, { backend: 'sqlite' })
  const b = insertLegacyRecord(mem, legacyOnlyRecord(mem, '别人的'))
  insertLegacyLater(mem, b.id, '别人的后记')
  // 干净的一份留作导入目标：在它上面正常撤回 a，得到墓碑
  const target = path.join(tmp(t), 'plugin-data', 'biomimetic-memory')
  copyTree(mem, target)
  eraseExperience(target, { id: a.id, reason: '测试：撤回', actor: 'self' })
  // 原目录里把 b 的后记的索引错记成 a（内容还是 b 的）
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  db.prepare("UPDATE events SET exp_id = ? WHERE kind = 'later'").run(a.id)
  db.close()
  const laterOfB = (dir) => exp.loadAll(dir, { backend: 'sqlite' }).find((r) => r.id === b.id).later.length
  assert.equal(laterOfB(mem), 1)
  // 撤回：拒绝，b 的后记还在，a 也还在（库和文件都没改）
  assert.throws(() => eraseExperience(mem, { id: a.id, reason: '测试：撤回', actor: 'self' }), (e) => e.code === 'ERASE_STORE_INDEX_CONFLICT')
  assert.equal(laterOfB(mem), 1, '别人的后记不能被删')
  assert.ok(exp.loadAll(mem, { backend: 'sqlite', includeSealed: true, reason: 'test:erase-conflict' }).some((r) => r.id === a.id))
  // 导入：带冲突的备份导进有 a 墓碑的目录，拒绝
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  assert.throws(() => archive.importArchive(pkg.dir, target, { force: true }), /对不上/)
})

test('备份不漏 prompt-overlay 里你自己的文件；库自己的锁和临时文件照旧跳过', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  const po = path.join(mem, 'prompt-overlay')
  fs.mkdirSync(path.join(po, 'versions'), { recursive: true })
  fs.mkdirSync(path.join(po, 'custom', '.lock'), { recursive: true })
  fs.writeFileSync(path.join(po, 'prompt-overlay.md'), '多说一句晚安', 'utf8')
  fs.writeFileSync(path.join(po, 'notes.tmp-42-keep'), '我自己的笔记', 'utf8')
  fs.writeFileSync(path.join(po, 'custom', '.lock', 'entry'), '我自己的目录', 'utf8')
  fs.mkdirSync(path.join(po, '.lock'))
  fs.writeFileSync(path.join(po, '.lock', 'owner.json'), '{}', 'utf8')
  fs.writeFileSync(path.join(po, 'prompt-overlay.md.tmp-123-k3x9a1'), 'half', 'utf8')
  fs.writeFileSync(path.join(po, 'versions', '2026-12-07T15-24-21-561.md.tmp-9-x'), 'half', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const names = manifestNames(pkg.dir)
  for (const n of ['prompt-overlay/prompt-overlay.md', 'prompt-overlay/notes.tmp-42-keep', 'prompt-overlay/custom/.lock/entry']) assert.ok(names.includes(n), '应该打包 ' + n)
  for (const n of ['prompt-overlay/.lock/owner.json', 'prompt-overlay/prompt-overlay.md.tmp-123-k3x9a1', 'prompt-overlay/versions/2026-12-07T15-24-21-561.md.tmp-9-x']) assert.ok(!names.includes(n), '不该打包 ' + n)
})

test('记忆目录里有你自己的 manifest.json：原样打进包里，不被备份清单覆盖（包的清单改叫 whale-memory-export.json）', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  fs.writeFileSync(path.join(mem, 'manifest.json'), '{"mine":true}', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  assert.equal(fs.readFileSync(path.join(pkg.dir, 'manifest.json'), 'utf8'), '{"mine":true}', '你的 manifest.json 原样在包里')
  const m = JSON.parse(fs.readFileSync(path.join(pkg.dir, 'whale-memory-export.json'), 'utf8'))
  assert.ok(m.files.some((f) => f.name === 'manifest.json'), '包的清单点名了它')
  assert.equal(archive.verifyArchive(pkg.dir).format, archive.FORMAT)
})

sq('0 字节的 memory.sqlite：原样留下，不被 SQLite 当空库写成一个新库', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  fs.writeFileSync(path.join(mem, 'memory.sqlite'), '')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  assert.equal(fs.statSync(path.join(pkg.dir, 'memory.sqlite')).size, 0)
})

sq('恢复演练用严格读法：库里有解析不了的记录就判不可恢复', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  insertLegacyRecord(mem, legacyOnlyRecord(mem, '只在库里的一条'))
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  db.prepare("UPDATE records SET json = '{这一行坏了' WHERE rowid = (SELECT max(rowid) FROM records)").run()
  db.close()
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const r = restoreCheck({ from: pkg.dir })
  assert.equal(r.verdict, '不可恢复', JSON.stringify(r.checks))
})

sq('恢复演练按顺序比库：章节改名和开篇的顺序换了，判成有差异', (t) => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  const db0 = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  const ins = db0.prepare("INSERT INTO events (kind, exp_id, at, json) VALUES ('chapter', ?, ?, ?)")
  ins.run('ch_x', AT, JSON.stringify({ id: 'ch_x', at: AT, day: '2025-03-01', action: 'open', name: '旧名', from: '2025-03-01', to: '', note: '' }))
  ins.run('ch_x', AT, JSON.stringify({ id: 'ch_x', at: AT, day: '2025-03-01', action: 'rename', name: '新名' }))
  db0.close()
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  // 原目录里把两行的顺序对调（内容不变）
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  const rows = db.prepare("SELECT seq, json FROM events WHERE kind = 'chapter' ORDER BY seq").all()
  const upd = db.prepare('UPDATE events SET json = ? WHERE seq = ?')
  upd.run(rows[1].json, rows[0].seq)
  upd.run(rows[0].json, rows[1].seq)
  db.close()
  const r = restoreCheck({ from: pkg.dir, data })
  assert.notEqual(r.verdict, '可恢复，且与原数据一致', JSON.stringify(r))
  assert.ok((r.diffs || []).some((d) => /事件内容或顺序不同/.test(d.field)), JSON.stringify(r.diffs))
})

sq('恢复演练：库和 JSONL 对不上（要重新迁移）不判不可恢复，但会提醒', (t) => {
  const { mem, out } = layout(t)
  const a = exp.addExperience(mem, { text: '迁移前的一条' })
  const b = exp.addExperience(mem, { text: '迁移前的另一条' })
  migrate(mem)
  // 联想还没切到 sqlite：迁移之后用它会让库过期
  const linked = exp.linkExperiences(mem, { from: a.id, to: b.id, reason: '同一天' })
  assert.ok(linked && linked.ok !== false, JSON.stringify(linked))
  assert.throws(() => exp.loadAll(mem, { backend: 'sqlite' }), (e) => e.code === 'STORAGE_STALE')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const r = restoreCheck({ from: pkg.dir })
  assert.notEqual(r.verdict, '不可恢复', JSON.stringify(r.checks))
  assert.match(r.verdict, /要注意：库能读/)
})

test('恢复演练：出处指向撤回过的经历是合法的，不算悬空；撤回之后的备份和原目录一致', (t) => {
  const { data, mem, out } = layout(t)
  const a = exp.addExperience(mem, { text: '先写的' })
  exp.addExperience(mem, { text: '引用了前一条', refs: [a.id] })
  exp.setSealed(mem, { id: a.id, sealed: true })
  eraseExperience(mem, { id: a.id, reason: '测试：撤回', actor: 'self' })
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const r = restoreCheck({ from: pkg.dir, data })
  assert.equal(r.verdict, '可恢复，且与原数据一致', JSON.stringify(r))
})
