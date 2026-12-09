// 0.37 复核第四、五轮记下的「不急」项里，0.38 收掉的这几条：导出时大小写不同的 WAL 旁文件、-shm 是链接、
// 导出遇到和库文件只差大小写的用户文件、导入切换目录前的墓碑窗口、联想 to 端的归属判据、撤回前查库被锁。
// 旧 id 归属那几条（只写进库的旧经历、恢复演练的豁免）留给单独的设计，不在这里。全部用临时目录和虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as archive from '../packages/core/lib/archive.js'
import * as linkEvents from '../packages/core/lib/link-events.js'
import * as tombstones from '../packages/core/lib/tombstones.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { storeRecordJson } from '../packages/core/lib/sqlite-store.js'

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
const readText = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : null)

const AT = '2025-03-01T10:00:00.000Z'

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

sq('撤回前查库：库被别的连接锁着时抛错，不当成「库里没有」', (t) => {
  const { mem } = layout(t)
  exp.addExperience(mem, { text: '一条' })
  migrate(mem)
  const holder = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  holder.exec('BEGIN EXCLUSIVE')
  try {
    assert.throws(() => storeRecordJson(mem, ['exp_whatever']), (error) => error.code === 'ERASE_STORE_UNREADABLE')
  } finally {
    holder.exec('ROLLBACK')
    holder.close()
  }
})

test('导出：分大小写的盘上，用户自己的 MEMORY.SQLITE-WAL 和库的旁文件只差大小写，拒绝导出并说出文件名', (t) => {
  const { mem, out } = layout(t)
  if (caseInsensitive(mem)) return t.skip('这个盘不分大小写，造不出两个只差大小写的文件')
  exp.addExperience(mem, { text: '一条' })
  fs.writeFileSync(path.join(mem, 'memory.sqlite'), 'not really a database')
  fs.writeFileSync(path.join(mem, 'MEMORY.SQLITE-WAL'), '用户自己的笔记')
  assert.throws(() => archive.exportArchive(mem, out, { name: 'pkg' }), /MEMORY\.SQLITE-WAL/)
})
