import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpDir, safeRemove } from './_safety.mjs'
import { backup } from './_backup.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as chapter from '../packages/core/lib/chapter-events.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { insertEvent, openDatabase, sqliteAvailable } from '../packages/core/lib/sqlite-store.js'

function setup(t) {
  const root = tmpDir('backup-events-')
  t.after(() => safeRemove(root))
  const data = path.join(root, 'old'), moved = path.join(root, 'moved'), out = path.join(root, '备份')
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  const { id } = exp.addExperience(mem, { text: '云船' })
  const { id: to } = exp.addExperience(mem, { text: '灯塔' })
  fs.cpSync(data, moved, { recursive: true }) // 目录名别带中文：Windows 上的 Node 22，cpSync 碰到就整个崩掉
  return { data, moved, out, mem, id, to }
}

for (const kind of ['later', 'recall', 'link', 'chapter']) test('搬完旧库才写入的事件不能轮换掉 ' + kind, (t) => {
  const { data, moved, out, mem, id, to } = setup(t)
  if (kind === 'later') exp.reviseExperience(mem, { id, thought: '靠岸' })
  if (kind === 'recall') exp.markRecalled(mem, id)
  if (kind === 'link') exp.linkExperiences(mem, { from: id, to, reason: '靠岸' })
  if (kind === 'chapter') chapter.open(mem, { name: '靠岸', from: '2026-01-01' })
  const a = backup({ data, out }), b = backup({ data, out })
  const now = backup({ data: moved, out, keep: 1 })
  assert.deepEqual(now.removed, [])
  assert.ok(fs.existsSync(a.dir) && fs.existsSync(b.dir))
  assert.equal(now.keptForEvents, 2)
  assert.match(now.warning, /2 份.*事件.*events/)
  assert.ok(!now.warning.includes('靠岸') && !now.warning.includes(id) && !now.warning.includes(data))
  const full = backup({ data, out, keep: 1 })
  assert.equal(full.removed.length, 3)
  assert.equal(full.warning, undefined)
  assert.equal('keptForEvents' in full, false)
})

test('相同的两次想起只剩一次也保留旧包', (t) => {
  const { data, out, mem, id } = setup(t)
  exp.markRecalled(mem, id)
  const file = path.join(mem, 'recall-events.jsonl')
  const line = fs.readFileSync(file, 'utf8')
  fs.appendFileSync(file, line)
  backup({ data, out })
  fs.writeFileSync(file, line)
  assert.equal(backup({ data, out, keep: 1 }).keptForEvents, 1)
})

test('撤回过的经历，它的后记、想起、关联不算缺：装着原文的旧备份照常轮换掉；别的经历少了事件仍留着', (t) => {
  for (const lost of [false, true]) {
    const { data, out, mem, id, to } = setup(t)
    exp.reviseExperience(mem, { id, thought: '靠岸' })
    exp.markRecalled(mem, id)
    exp.linkExperiences(mem, { from: to, to: id, reason: '同一夜' })
    exp.reviseExperience(mem, { id: to, thought: '还亮着' })
    const old = backup({ data, out })
    eraseExperience(mem, { id, actor: 'self', reason: '不想留' })
    if (lost) fs.writeFileSync(path.join(mem, 'later-events.jsonl'), '')
    const now = backup({ data, out, keep: 1 })
    assert.equal(fs.existsSync(old.dir), lost)
    assert.equal(now.keptForEvents, lost ? 1 : undefined)
  }
})

test('撤回过的旧 id 名下的事件也不算缺', (t) => {
  const { data, out, mem } = setup(t)
  const file = path.join(mem, 'self-experience.jsonl')
  fs.appendFileSync(file, JSON.stringify({ id: 'exp_new', formerId: 'exp_old', at: '2026-11-04T03:00:00.000Z', day: '2026-11-04', then: { text: '有旧 id 的' } }) + '\n')
  fs.writeFileSync(path.join(mem, 'later-events.jsonl'), JSON.stringify({ id: 'exp_old', at: '2026-11-05T03:00:00.000Z', day: '2026-11-05', thought: '写在旧 id 上', reason: '' }) + '\n')
  const old = backup({ data, out })
  eraseExperience(mem, { id: 'exp_new', actor: 'self', reason: '不想留' })
  assert.equal(fs.readFileSync(path.join(mem, 'later-events.jsonl'), 'utf8').includes('写在旧 id 上'), false)
  assert.deepEqual(backup({ data, out, keep: 1 }).removed, [path.basename(old.dir)])
})

test('撤回那条用过的旧 id，现在归了别的经历：名下的事件少了，照样留着旧备份', (t) => {
  const { data, out, mem } = setup(t)
  const file = path.join(mem, 'self-experience.jsonl'), notes = path.join(mem, 'later-events.jsonl')
  const row = (id, text) => JSON.stringify({ id, formerId: 'exp_old', at: '2026-11-04T03:00:00.000Z', day: '2026-11-04', then: { text } }) + '\n'
  fs.appendFileSync(file, row('exp_new', '有旧 id 的'))
  eraseExperience(mem, { id: 'exp_new', actor: 'self', reason: '不想留' })
  fs.appendFileSync(file, row('exp_next', '后来接着用这个旧 id 的'))
  fs.writeFileSync(notes, JSON.stringify({ id: 'exp_old', at: '2026-11-05T03:00:00.000Z', day: '2026-11-05', thought: '写在旧 id 上', reason: '' }) + '\n')
  const old = backup({ data, out })
  fs.writeFileSync(notes, '')
  assert.equal(backup({ data, out, keep: 1 }).keptForEvents, 1)
  assert.ok(fs.existsSync(old.dir))
})

// 旧包里的后记到底是谁的，照旧包自己的归属认；撤回的到底是不是它，拿原文核
for (const [name, swap] of Object.entries({
  '旧 id 后来换了主人，撤回的是新主人': (row) => row('exp_a', '第一条') + row('exp_x', '接手旧 id 的', 'exp_old'),
  '同一个 id 换了正文以后才撤回': (row) => row('exp_a', '换过的正文', 'exp_old')
})) test('撤回的不是它：唯一带着后记的旧备份留着（' + name + '）', (t) => {
  const { data, out, mem } = setup(t)
  const file = path.join(mem, 'self-experience.jsonl'), notes = path.join(mem, 'later-events.jsonl')
  const row = (id, text, formerId) => JSON.stringify({ id, ...(formerId ? { formerId } : {}), at: '2026-11-04T03:00:00.000Z', day: '2026-11-04', then: { text } }) + '\n'
  fs.writeFileSync(file, row('exp_a', '第一条', 'exp_old'))
  fs.writeFileSync(notes, JSON.stringify({ id: 'exp_old', at: '2026-11-05T03:00:00.000Z', day: '2026-11-05', thought: '第一条的后记', reason: '' }) + '\n')
  const old = backup({ data, out })
  fs.writeFileSync(notes, '')
  fs.writeFileSync(file, swap(row))
  eraseExperience(mem, { id: swap(row).includes('exp_x') ? 'exp_x' : 'exp_a', actor: 'self', reason: '不想留' })
  assert.equal(backup({ data, out, keep: 1 }).keptForEvents, 1)
  assert.ok(fs.existsSync(old.dir))
})

test('文件和 SQLite 双写的库：撤回过的经历名下的事件也不算缺', { skip: !sqliteAvailable() }, (t) => {
  const { data, out, mem } = setup(t)
  const row = { id: 'exp_new', formerId: 'exp_old', at: '2026-11-04T03:00:00.000Z', day: '2026-11-04', then: { text: '有旧 id 的' } }
  const note = { id: 'exp_old', at: '2026-11-05T03:00:00.000Z', day: '2026-11-05', thought: '写在旧 id 上', reason: '' }
  fs.appendFileSync(path.join(mem, 'self-experience.jsonl'), JSON.stringify(row) + '\n')
  fs.writeFileSync(path.join(mem, 'later-events.jsonl'), JSON.stringify(note) + '\n')
  const moved = spawnSync(process.execPath, [fileURLToPath(new URL('../tools/migrate-storage.mjs', import.meta.url)), mem, '--write'], { encoding: 'utf8' })
  assert.equal(moved.status, 0, moved.stderr)
  const old = backup({ data, out })
  eraseExperience(mem, { id: 'exp_new', actor: 'self', reason: '不想留' })
  assert.deepEqual(backup({ data, out, keep: 1 }).removed, [path.basename(old.dir)])
})

test('旧包里只写进 SQLite 的后记也要核对', { skip: !sqliteAvailable() }, (t) => {
  const { data, out, mem, moved, id } = setup(t)
  exp.reviseExperience(mem, { id, thought: '晚风' })
  const file = path.join(mem, 'later-events.jsonl')
  const db = openDatabase(mem, { create: true })
  try { insertEvent(db, 'later', JSON.parse(fs.readFileSync(file, 'utf8'))) } finally { db.close() }
  safeRemove(file)
  backup({ data, out })
  assert.equal(backup({ data: moved, out, keep: 1 }).keptForEvents, 1)
})
