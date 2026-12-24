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
import { resignStorage } from '../tools/lib/resign-storage.mjs'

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

sq('重签还没打副本就被拒：报错和以前一样，不提副本', async (t) => {
  const { mem } = migrated(t)
  fs.appendFileSync(path.join(mem, 'self-experience.jsonl'), '{"broken":\n')
  await assert.rejects(resignStorage(mem, { write: true }), (error) => error.code === 'RESIGN_BAD_LINES' && error.message === '经历：JSONL 有 1 行坏行，不能重签')
  assert.deepEqual(copiesIn(mem), [])
})

test('旧版本留下的库副本：不自动删；撤回的回执和体检都点名，没过的项一个不多', (t) => {
  const mem = path.join(tmp(t), 'mem')
  const gone = exp.addExperience(mem, { text: SECRET })
  fs.writeFileSync(path.join(mem, OLD_COPY), '假装是一份库：' + SECRET)
  const res = eraseExperience(mem, { id: gone.id, reason: '她要求撤回', actor: 'self' })
  assert.deepEqual(res.leftoverCopies, [OLD_COPY])
  assert.deepEqual(eraseExperience(mem, { id: gone.id, reason: '再说一次', actor: 'self' }).leftoverCopies, [OLD_COPY], '已经撤回过的，再问一次也照样说')
  assert.equal('leftoverCopies' in eraseExperience(mem, { id: 'exp_nobody', reason: 'id 抄错了', actor: 'self' }), false, '什么都没撤回，就不提')
  assert.equal(fs.existsSync(path.join(mem, OLD_COPY)), true, '撤回不替人删')

  const report = runDoctor(mem)
  assert.equal(report.ok, true, JSON.stringify(report.checks.filter((c) => !c.ok)))
  assert.deepEqual(report.inventory.unknown, [])
  assert.equal(report.notices.length, 1)
  assert.ok(report.notices[0].includes(OLD_COPY))
  assert.match(renderReport(report), /提醒：.*撤回/)
  assert.equal(JSON.stringify(report).includes(SECRET), false)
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
  // 补写封存日志前的旧日志：和封存日志一样没有经历正文，只登记，不点名
  const sealBackup = 'seal-events.jsonl.backup-2026-12-20T08-30-00-123Z-4321'
  assert.equal(classifyName(sealBackup).category, 'record')
  assert.equal(isLeftoverCopy(sealBackup, 'file'), false)
})
