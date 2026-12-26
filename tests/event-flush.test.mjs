import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { writeSuggestions, planConsolidation } from '../tools/nightly-consolidate.mjs'
import * as chapters from '../packages/core/lib/chapter-events.js'
import { setFact } from '../packages/core/lib/fact-key.js'
import { leaveUnsaid } from '../packages/core/lib/unsaid.js'
import { append as settle } from '../packages/core/lib/unfinished-events.js'
import { refreshVectors } from '../packages/core/lib/refresh-vectors.js'

const fake = { embedKind: '虚构', embed: texts => texts.map(t => [1, t.length, 3]) }
const actions = {
  'later-events': (dir, id) => exp.reviseExperience(dir, { id, thought: '虚构的山' }),
  'recall-events': (dir, id) => exp.markRecalled(dir, id),
  'seal-events': (dir, id) => exp.setSealed(dir, { id }),
  'link-events': (dir, from, to) => exp.linkExperiences(dir, { from, to, reason: '一起出发' }),
  'unfinished-events': (dir, id) => settle(dir, { id, choice: 'done' }),
  'chapter-events': dir => chapters.open(dir, { name: '灯塔的夏天', from: '2026-07-01' }),
  'unsaid-events': dir => leaveUnsaid(dir, { chatKey: 'local:owner', text: '海边的那句' }),
  'fact-events': dir => setFact(dir, { key: '港口.方向', value: '北边' }),
  tombstones: (dir, id) => eraseExperience(dir, { id, reason: '测试', actor: 'self' }),
  audit: (dir, id) => eraseExperience(dir, { id, reason: '测试', actor: 'self' }),
  'consolidate-events': dir => writeSuggestions(dir, planConsolidation(exp.loadAll(dir)).suggestions),
  'meaning-vectors.v1': dir => refreshVectors(dir, fake)
}

for (const [name, run] of Object.entries(actions)) test(name + ' 同步失败不报成功，封存和墓碑不替换原件', async t => {
  const dir = tmpDir('event-flush-')
  t.after(() => safeRemove(dir))
  const { id } = exp.addExperience(dir, { text: '虚构的白鲸' })
  const other = exp.addExperience(dir, { text: '另一条' })
  exp.reviseExperience(dir, { id, thought: '旧的第一段' })
  exp.reviseExperience(dir, { id, thought: '旧的第二段' })
  if (name === 'meaning-vectors.v1') await refreshVectors(dir, { ...fake, max: 1 })
  const file = path.join(dir, name + '.jsonl')
  const content = () => fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0)
  const before = content()
  const real = fs.fsyncSync
  let hit = false
  fs.fsyncSync = fd => {
    const ino = fs.fstatSync(fd, { bigint: true }).ino
    for (const entry of fs.readdirSync(dir)) {
      const f = path.join(dir, entry)
      if ((f === file || f.startsWith(file + '.tmp-')) && fs.statSync(f, { bigint: true }).ino === ino) {
        hit = true
        throw Object.assign(new Error('模拟同步失败'), { code: 'EIO' })
      }
    }
    real(fd)
  }
  let result
  try { result = await run(dir, id, other.id) } catch (e) {
    if (!hit) throw e
  } finally { fs.fsyncSync = real }
  assert.ok(hit, '没有等这份文件落盘')
  assert.ok(!result || result.ok === false)
  if (name === 'seal-events' || name === 'tombstones') assert.deepEqual(content(), before)
  else assert.ok(content().length > before.length, '普通日志原地追加')
  if (name === 'tombstones') assert.equal(exp.loadAll(dir).length, 2)
  const again = await run(dir, id, other.id)
  assert.ok(again && again.ok !== false)
  if (name === 'audit') return // 上次已经完成删除，不能倒填审计
  assert.ok(content().length > before.length)
  assert.deepEqual(content().subarray(0, before.length), before)
  for (const line of content().toString().trim().split('\n')) JSON.parse(line)
})

// 头一次那行其实已经写进去了，只是同步报错。重试看见它在，也得等它落盘，不能白白说成功
for (const name of Object.keys(actions).filter(name => name !== 'audit')) test(name + ' 同步一直失败，重试也不报成功；盘好了再试才算', async t => {
  const dir = tmpDir('event-reflush-')
  t.after(() => safeRemove(dir))
  const { id } = exp.addExperience(dir, { text: '虚构的白鲸' })
  const other = exp.addExperience(dir, { text: '另一条' })
  exp.reviseExperience(dir, { id, thought: '旧的第一段' })
  exp.reviseExperience(dir, { id, thought: '旧的第二段' })
  const file = path.join(dir, name + '.jsonl')
  const real = fs.fsyncSync
  const synced = failing => {
    const seen = { count: 0 }
    fs.fsyncSync = fd => {
      const ino = fs.fstatSync(fd, { bigint: true }).ino
      if (fs.readdirSync(dir).some(entry => entry.startsWith(name + '.jsonl') && !entry.endsWith('.lock') && fs.statSync(path.join(dir, entry), { bigint: true }).ino === ino)) {
        seen.count += 1
        if (failing) throw Object.assign(new Error('模拟同步失败'), { code: 'EIO' })
      }
      real(fd)
    }
    return seen
  }
  try {
    for (const round of ['头一次', '重试']) {
      const seen = synced(true)
      let result
      try { result = await actions[name](dir, id, other.id) } catch (error) { result = { ok: false, error } }
      assert.ok(!result || result.ok === false, round + '不该报成功')
      assert.ok(seen.count > 0, round + '没有去同步')
    }
    const seen = synced(false)
    const result = await actions[name](dir, id, other.id)
    assert.ok(result && result.ok !== false)
    assert.ok(seen.count > 0, '报成功之前同步过')
  } finally { fs.fsyncSync = real }
  assert.ok(fs.existsSync(file))
})

for (const backend of ['file', 'sqlite']) test(backend + ' 八条想起只追加一次、同步一次，文件号不变', async t => {
  const dir = tmpDir('recall-batch-')
  t.after(() => safeRemove(dir))
  if (backend === 'sqlite') {
    const sql = await import('../packages/core/lib/sqlite-store.js')
    if (!sql.sqliteAvailable()) return t.skip()
    const db = sql.openDatabase(dir, { create: true })
    try { sql.writeSources(db, sql.sourceVersions(dir)) } finally { db.close() }
  }
  const opts = { backend }
  const ids = Array.from({ length: 8 }, (_, i) => exp.addExperience(dir, { text: '琥珀沙洲' + i }, opts).id)
  assert.ok(exp.markRecalled(dir, ids[0], opts))
  const file = path.join(dir, 'recall-events.jsonl')
  const ino = fs.statSync(file, { bigint: true }).ino
  const counts = [0, 0]
  for (const [i, op] of ['writeFileSync', 'fsyncSync'].entries()) {
    const real = fs[op]
    t.mock.method(fs, op, (fd, ...args) => {
      if (typeof fd === 'number' && fs.fstatSync(fd, { bigint: true }).ino === ino) counts[i]++
      return real(fd, ...args)
    })
  }
  const hits = exp.recall(dir, '琥珀沙洲', { backend, limit: 8, mark: true })
  assert.equal(hits.length, 8)
  assert.deepEqual(counts, [1, 1])
  assert.equal(fs.statSync(file, { bigint: true }).ino, ino)
  assert.equal(exp.loadAll(dir, opts).reduce((n, r) => n + r.recalls, 0), 9)
})

for (const name of ['seal-events', 'tombstones']) test(name + ' 换名被占用，短等后原地追加并同步', t => {
  const dir = tmpDir('held-')
  t.after(() => safeRemove(dir))
  const add = text => exp.addExperience(dir, { text }).id
  const a = add('虚构甲'), b = add('虚构乙')
  assert.ok(actions[name](dir, a).ok)
  const file = path.join(dir, name + '.jsonl')
  const ino = fs.statSync(file, { bigint: true }).ino
  const { renameSync, fsyncSync } = fs
  let tries = 0, syncs = 0
  t.mock.method(fs, 'renameSync', (from, to) => {
    if (to !== file) return renameSync(from, to)
    tries++
    throw Object.assign(Error('占读'), { code: 'EPERM' })
  })
  t.mock.method(fs, 'fsyncSync', fd => {
    if (fs.fstatSync(fd, { bigint: true }).ino === ino) syncs++
    return fsyncSync(fd)
  })
  assert.ok(actions[name](dir, b).ok)
  assert.equal(tries, 10)
  assert.equal(syncs, 1)
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 2)
  assert.deepEqual(exp.loadAll(dir), [])
  assert.ok(!fs.readdirSync(dir).some(f => f.startsWith(name + '.jsonl.tmp-')))
})

test('撤回：墓碑同步一直失败，重试也不删原文；盘好了再试才删', t => {
  const dir = tmpDir('erase-reflush-')
  t.after(() => safeRemove(dir))
  const { id } = exp.addExperience(dir, { text: '虚构的白鲸' })
  const file = path.join(dir, 'tombstones.jsonl')
  const { fsyncSync, renameSync } = fs
  const text = () => fs.readFileSync(path.join(dir, 'self-experience.jsonl'), 'utf8')
  // Windows 上读者占着文件，换不了名，只能原地追加
  fs.renameSync = (from, to) => { if (to === file) throw Object.assign(new Error('模拟占用'), { code: 'EPERM' }); renameSync(from, to) }
  let bad = true
  let count = 0
  fs.fsyncSync = fd => {
    if (fs.existsSync(file) && fs.statSync(file, { bigint: true }).ino === fs.fstatSync(fd, { bigint: true }).ino) {
      count += 1
      if (bad) throw Object.assign(new Error('模拟同步失败'), { code: 'EIO' })
    }
    fsyncSync(fd)
  }
  try {
    for (const round of ['头一次', '重试']) {
      count = 0
      assert.throws(() => eraseExperience(dir, { id, reason: '测试', actor: 'self' }), { code: 'ERASE_TOMBSTONE_FAILED' }, round)
      assert.ok(count > 0, round + '没有去同步')
      assert.match(text(), /虚构的白鲸/)
    }
    bad = false
    eraseExperience(dir, { id, reason: '测试', actor: 'self' })
  } finally { Object.assign(fs, { fsyncSync, renameSync }) }
  assert.doesNotMatch(text(), /虚构的白鲸/)
  assert.equal(fs.readFileSync(file, 'utf8').trim().split('\n').length, 1)
})

test('撤回、撤销建议：重试时日志刚读完就被挪走，报错停下，不当成已经落盘', t => {
  const dir = tmpDir('log-moved-')
  t.after(() => safeRemove(dir))
  const { id } = exp.addExperience(dir, { text: '虚构的白鲸' })
  const body = path.join(dir, 'self-experience.jsonl')
  const { readFileSync, renameSync } = fs
  const moved = (file, run) => {
    fs.readFileSync = (name, ...args) => {
      const data = readFileSync(name, ...args)
      if (name === file && fs.existsSync(file)) renameSync(file, file + '.另存')
      return data
    }
    try { return run() } finally { fs.readFileSync = readFileSync }
  }
  const tombstones = path.join(dir, 'tombstones.jsonl')
  // 头一次写进了墓碑，删原文之前停下
  const real = fs.fsyncSync
  fs.renameSync = (from, to) => { if (to === tombstones) throw Object.assign(new Error('模拟占用'), { code: 'EPERM' }); renameSync(from, to) }
  fs.fsyncSync = fd => {
    if (fs.existsSync(tombstones) && fs.statSync(tombstones, { bigint: true }).ino === fs.fstatSync(fd, { bigint: true }).ino) throw Object.assign(new Error('模拟同步失败'), { code: 'EIO' })
    real(fd)
  }
  const erase = () => eraseExperience(dir, { id, reason: '测试', actor: 'self' })
  try { assert.throws(erase, { code: 'ERASE_TOMBSTONE_FAILED' }) } finally { Object.assign(fs, { fsyncSync: real, renameSync }) }
  assert.throws(() => moved(tombstones, erase), { code: 'ERASE_TOMBSTONE_FAILED' })
  assert.match(readFileSync(body, 'utf8'), /虚构的白鲸/)

  const rows = [{ id: '虚构建议', type: 'merge', ids: [id], summary: '虚构', reason: '虚构' }]
  const log = path.join(dir, 'consolidate-events.jsonl')
  writeSuggestions(dir, rows)
  assert.throws(() => moved(log, () => writeSuggestions(dir, rows)), { code: 'ENOENT' })
})
