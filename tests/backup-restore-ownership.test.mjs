// 撤回归属、恢复演练判据、备份轮换和临时文件清理的边界情况（复核挖出来的），各留一条回归。全部用临时目录和虚构数据。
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
import * as factStore from '../packages/core/lib/fact-store.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { restoreCheck } from '../packages/core/lib/ops/restore-check.js'
import { backup } from '../packages/core/lib/ops/backup.js'
import { lineHash } from '../packages/core/lib/withdrawal-plan.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const sqlite = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null
const sq = sqlite ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)

function tmp(t) {
  const dir = tmpDir('whale-round4-')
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
const MINUTE_ID = 'exp_legacy_' + AT.replace(/\D/g, '').slice(0, 12)
const modern = (id, text, extra = {}) => JSON.stringify({ id, at: AT, day: '2025-03-01', author: 'self', source: 'own-time', kind: '其它', weight: 'normal', then: { text, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: { at: AT } }, later: [], status: 'kept', ...extra })
const legacy = (text) => JSON.stringify({ text, at: AT })
const tomb = (id, hash, ids) => JSON.stringify({ v: 1, id, at: AT, reason: '测试', actor: 'self', hash, ...(ids ? { ids } : {}) })
const ids = (rows) => rows.map((r) => r.id)
// 统一身份 ②（2.1 v2.1）：业务写 setFact 带 expId 时在锁里解析身份，弱旧 id / 只在库里的 id 一律 EXPERIENCE_NOT_FOUND。
// 这里要的是「旧版本早就挂在弱旧 id 上的事实」这种旧数据，所以按 setFact 的行格式直接追加原始事件造数。
const rawFact = (dir, key, value, expId) => fs.appendFileSync(path.join(dir, 'fact-events.jsonl'), JSON.stringify({ v: 1, type: 'fact_set', id: 'fact_fixture_' + Math.random().toString(36).slice(2, 10), key, value, expId, at: AT, day: AT.slice(0, 10) }) + String.fromCharCode(10), 'utf8')

test('墓碑里的分钟级旧 id 碰上另一份快照里显式用这个 id 的经历：分不清，拒绝导入，不删它', (t) => {
  const { mem, out } = layout(t)
  // 备份里：一条显式 id 恰好是分钟格式的经历
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), modern(MINUTE_ID, '显式用了分钟 id 的那条') + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  // 目标目录：另一条旧格式经历，按当前 id 撤回，墓碑记下了它独占的分钟旧 id
  const target = path.join(tmp(t), 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(target, { recursive: true })
  fs.writeFileSync(path.join(target, 'self-experience.jsonl'), legacy('目标里的旧格式那条') + '\n', 'utf8')
  const [old] = exp.loadAll(target)
  eraseExperience(target, { id: old.id, reason: '测试：撤回', actor: 'self' })
  assert.ok(JSON.parse(fs.readFileSync(path.join(target, 'tombstones.jsonl'), 'utf8').trim()).ids.includes(MINUTE_ID))
  assert.throws(() => archive.importArchive(pkg.dir, target, { force: true }), /分不清/)
})

test('早期墓碑只记了分钟旧 id，同一分钟有两条、哈希都对不上：分不清，拒绝导入（以前会放行，撤回过的回来）', (t) => {
  const { mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), ' ' + legacy('撤回过的那条') + '\n' + JSON.stringify({ text: '同一分钟的另一条', at: AT }) + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), tomb(MINUTE_ID, lineHash(legacy('撤回过的那条'))) + '\n', 'utf8')
  assert.throws(() => archive.importArchive(pkg.dir, mem, { force: true }), /分不清/)
})

sq('库里记录的主键和内容里的 id 对不上、又牵涉到撤回过的经历：拒绝导入', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  const a = exp.addExperience(mem, { text: '要撤回的' }, { backend: 'sqlite' })
  const target = path.join(tmp(t), 'plugin-data', 'biomimetic-memory')
  copyTree(mem, target)
  eraseExperience(target, { id: a.id, reason: '测试：撤回', actor: 'self' })
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  const row = db.prepare('SELECT json FROM records WHERE id = ?').get(a.id)
  db.prepare('UPDATE records SET json = ? WHERE id = ?').run(JSON.stringify({ ...JSON.parse(row.json), id: 'exp_someone_else' }), a.id)
  db.close()
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  assert.throws(() => archive.importArchive(pkg.dir, target, { force: true }), /主键/)
})

sq('旧 id 只有库里认得：身份核不清时保守拒绝撤回，原始库记录仍在', async (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  const { openBackend } = await import('../packages/core/lib/storage/backend.js')
  const current = 'exp_legacy_20250301100000_abcd1234'
  const be = await openBackend({ kind: 'sqlite', dir: mem })
  await be.append(JSON.parse(modern(current, '只在库里的旧格式经历', { formerId: MINUTE_ID })))
  await be.close()
  rawFact(mem, '旧事.地点', '码头', MINUTE_ID)
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const target = path.join(tmp(t), 'plugin-data', 'biomimetic-memory')
  copyTree(mem, target)
  // 统一身份 ① fix2 保守规则（brief-fix2-conservative）：只在库里、又带旧 id 的记录，身份核不清，撤回拒绝、零改动（只写库归 ③）
  void pkg
  const tombsBefore = fs.existsSync(path.join(target, 'tombstones.jsonl'))
  assert.throws(() => eraseExperience(target, { id: current, reason: '测试：撤回', actor: 'self' }), (e) => e.code === 'ERASE_STORE_RECORD_UNCERTAIN')
  assert.equal(fs.existsSync(path.join(target, 'tombstones.jsonl')), tombsBefore, '没写墓碑')
  const raw = await openBackend({ kind: 'sqlite', dir: target })
  assert.ok(ids(await raw.all()).includes(current), '原始库里那条还在')
  await raw.close()
})

test('恢复演练：剔过行的文件里还有真的差异（备份之后改过的事实），照样报出来', (t) => {
  const { data, mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), modern('exp_a', '要撤回的') + '\n' + modern('exp_b', '留着的') + '\n', 'utf8')
  factKey.setFact(mem, { key: '撤回的.事', value: '旧', expId: 'exp_a' })
  factKey.setFact(mem, { key: '留着的.事', value: '旧值' })
  // 原目录里留着一条墓碑、记录还在（比如被别的工具恢复回来过）：导入时会按墓碑剔
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), tomb('exp_a', lineHash(modern('exp_a', '要撤回的')), ['exp_a']) + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  factKey.setFact(mem, { key: '留着的.事', value: '新值' })
  const r = restoreCheck({ from: pkg.dir, data })
  assert.equal(r.verdict, '可恢复，但与原数据有差异', JSON.stringify(r))
  assert.ok(r.diffs.some((d) => d.field === '内容不同：fact-events.jsonl'), JSON.stringify(r.diffs))
})

test('恢复演练：事实键有坏行，宿主读现行事实会拒读，要说出来', (t) => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  factKey.setFact(mem, { key: '室友.茶', value: '无糖' })
  fs.appendFileSync(path.join(mem, 'fact-events.jsonl'), '{"写到一半\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const r = restoreCheck({ from: pkg.dir, data })
  assert.match(r.verdict, /要注意：正常读取/, JSON.stringify(r))
  assert.equal(restoreCheck({ from: pkg.dir }).verdict, '不可恢复', '没给原数据时，事实键的坏行不能当成没有')
})

sq('恢复演练：库里只写进库的后记坏了，判不可恢复（经历视图会跳过它，不能放行）', (t) => {
  const { mem, out } = layout(t)
  const a = exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  exp.reviseExperience(mem, { id: a.id, thought: '库里被改坏的后记' }, { backend: 'sqlite' })
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  db.prepare("UPDATE events SET json = '{写到一半' WHERE kind = 'later'").run()
  db.close()
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const r = restoreCheck({ from: pkg.dir })
  assert.equal(r.verdict, '不可恢复', JSON.stringify(r.checks))
})

sq('恢复演练：备份里的库过期、原目录后来重新迁移过——不判不可恢复，照实提醒', (t) => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  exp.addExperience(mem, { text: '只写进 JSONL 的一条' })
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  for (const n of fs.readdirSync(mem)) if (n.startsWith('memory.sqlite')) fs.rmSync(path.join(mem, n))
  migrate(mem)
  const r = restoreCheck({ from: pkg.dir, data })
  assert.notEqual(r.verdict, '不可恢复', JSON.stringify(r.checks))
  assert.match(r.verdict, /要注意：库能读/)
})

sq('恢复演练：原目录的库新鲜度登记变了（现在读会报过期），报差异', (t) => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '迁移前的一条' })
  migrate(mem)
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  db.prepare("UPDATE sources SET version = 'stale' WHERE file = 'self-experience.jsonl'").run()
  db.close()
  const r = restoreCheck({ from: pkg.dir, data })
  assert.match(r.verdict, /^可恢复，但与原数据有差异；要注意：库能读/, JSON.stringify(r))
  assert.ok(r.diffs.some((d) => /新鲜度登记/.test(d.field)))
})

test('恢复演练：早期墓碑按分钟旧 id 撤回，别的经历引用它的当前 id——只提醒，不判不可恢复', (t) => {
  const { mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), legacy('先写的旧格式那条') + '\n', 'utf8')
  const [old] = exp.loadAll(mem)
  exp.addExperience(mem, { text: '引用了它', refs: [old.id] })
  // 早期版本的撤回：只记分钟旧 id，没有 ids；那一行已经删掉
  const lines = fs.readFileSync(path.join(mem, 'self-experience.jsonl'), 'utf8').split('\n').filter((l) => l.trim())
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), lines.slice(1).join('\n') + '\n', 'utf8')
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), tomb(MINUTE_ID, lineHash(lines[0])) + '\n', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const r = restoreCheck({ from: pkg.dir })
  assert.notEqual(r.verdict, '不可恢复', JSON.stringify(r.checks))
  assert.match(r.verdict, /要注意：出处核实/)
})

test('备份包里有清单外的文件（清单被改过、或者有人往包里放了东西）：校验不通过，不让导入悄悄丢文件', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const manifestFile = path.join(pkg.dir, 'manifest.json')
  const m = JSON.parse(fs.readFileSync(manifestFile, 'utf8'))
  m.files = m.files.filter((f) => f.name !== 'self-experience.jsonl')
  fs.writeFileSync(manifestFile, JSON.stringify(m), 'utf8')
  assert.throws(() => archive.verifyArchive(pkg.dir), /不在清单里/)
  assert.equal(restoreCheck({ from: pkg.dir }).verdict, '不可恢复')
})

test('记忆目录里有大小写不同的 Manifest.json：一样按你的文件原样打包，包的清单让开（不分大小写的盘上它们是同一个文件）', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  fs.writeFileSync(path.join(mem, 'Manifest.json'), '{"mine":true}', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  assert.ok(fs.existsSync(path.join(pkg.dir, 'whale-memory-export.json')), '包的清单改叫 whale-memory-export.json')
  assert.equal(fs.readFileSync(path.join(pkg.dir, 'Manifest.json'), 'utf8'), '{"mine":true}')
  assert.ok(archive.verifyArchive(pkg.dir).files.some((f) => f.name === 'Manifest.json'))
})

test('备份轮换不删你手工起名的 memory-backup-* 目录，也不删放了你自己东西的旧备份', (t) => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  archive.exportArchive(mem, out, { name: 'memory-backup-2025-personal' })
  fs.writeFileSync(path.join(out, 'memory-backup-2025-personal', '我的笔记.txt'), '只有这里有', 'utf8')
  const old = archive.exportArchive(mem, out, { name: 'memory-backup-2020-01-01T00-00-00-000Z' })
  fs.writeFileSync(path.join(old.dir, '另一份笔记.txt'), '只有这里有', 'utf8')
  const res = backup({ data, out, keep: 1 })
  assert.deepEqual(res.removed, [])
  assert.ok(fs.existsSync(path.join(out, 'memory-backup-2025-personal', '我的笔记.txt')))
  assert.ok(fs.existsSync(path.join(old.dir, '另一份笔记.txt')))
})

test('保存事实卡只清库自己的临时文件，不删你自己名字相近的文件', (t) => {
  const { mem } = layout(t)
  fs.writeFileSync(path.join(mem, 'fact-cards.jsonl.tmp-keep-my-copy'), '我自己的副本', 'utf8')
  fs.writeFileSync(path.join(mem, 'fact-cards.jsonl.tmp-12-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20'), 'half', 'utf8')
  factStore.saveFacts(mem, [{ kind: 'like', value: '无糖茶', subject: '室友', ts: 1000 }])
  assert.ok(fs.existsSync(path.join(mem, 'fact-cards.jsonl.tmp-keep-my-copy')), '你自己的文件还在')
  assert.ok(!fs.existsSync(path.join(mem, 'fact-cards.jsonl.tmp-12-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20')), '库自己的临时文件清掉了')
})
