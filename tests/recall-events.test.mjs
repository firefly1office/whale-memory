import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { safeRemove, tmpDir } from './_safety.mjs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import * as events from '../packages/core/lib/recall-events.js'
import * as exp from '../packages/core/lib/self-experience.js'
import { migrate, rollback } from '../tools/migrate-recall-events.mjs'
import { migrate as migrateLater } from '../tools/migrate-later-events.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const worker = path.join(root, 'tests', 'fixtures', 'append-worker.mjs')

function tmp(t) {
  const dir = tmpDir('whale-events-')
  t.after(() => safeRemove(dir))
  return dir
}

const hash = (file) => crypto.createHash('sha1').update(fs.readFileSync(file)).digest('hex')

test('事件：追加、计数、坏行跳过', (t) => {
  const dir = tmp(t)
  events.append(dir, { id: 'a', query: '灯塔' })
  events.append(dir, { id: 'a', query: '灯塔' })
  events.append(dir, { id: 'b' })

  const counts = events.countByExp(dir)
  assert.equal(counts.get('a').count, 2)
  assert.equal(counts.get('b').count, 1)
  assert.equal(events.list(dir, { id: 'a' }).length, 2)

  fs.appendFileSync(events.eventsFile(dir), '{"broken":\n', 'utf8')
  const read = events.readAll(dir)
  assert.equal(read.rows.length, 3)
  assert.equal(read.bad, 1)
})

test('事件：markRecalled 不重写经历正文', (t) => {
  const dir = tmp(t)
  const row = exp.addExperience(dir, { text: '翻到灯塔那一章' })
  const file = path.join(dir, 'self-experience.jsonl')
  const before = hash(file)

  assert.equal(exp.markRecalled(dir, row.id), true)
  assert.equal(hash(file), before, '经历文件一个字节都不该动')
  assert.equal(exp.currentView(dir, row.id).recalls, 1)

  exp.markRecalled(dir, row.id)
  assert.equal(exp.currentView(dir, row.id).recalls, 2)
  assert.equal(events.countByExp(dir).get(row.id).count, 2)
})

test('迁移：dry-run 不写，apply 后计数一致、可回滚', (t) => {
  const dir = tmp(t)
  const mem = path.join(dir, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  const file = path.join(mem, 'self-experience.jsonl')
  const rows = [
    { id: 'x1', day: '2026-11-10', then: { text: '灯塔' }, recalls: 2, lastRecalledAt: '2026-11-12T00:00:00.000Z' },
    { id: 'x2', day: '2026-11-11', then: { text: '折纸' }, recalls: 1 },
    { id: 'x3', day: '2026-11-12', then: { text: '码头' }, recalls: 0 }
  ]
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
  const original = fs.readFileSync(file, 'utf8')

  const dry = migrate({ dataDir: dir, apply: false })
  assert.equal(dry.ok, true)
  assert.equal(dry.eventsToCreate, 3)
  assert.equal(fs.readFileSync(file, 'utf8'), original, 'dry-run 不能改文件')
  assert.equal(fs.existsSync(events.eventsFile(mem)), false)

  const res = migrate({ dataDir: dir, apply: true })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(events.countByExp(mem).get('x1').count, 2)
  assert.equal(events.countByExp(mem).get('x2').count, 1)

  const after = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  assert.equal(after.every((r) => !('recalls' in r) && !('lastRecalledAt' in r)), true)
  assert.equal(exp.loadAll(mem).find((r) => r.id === 'x1').recalls, 2, '读路径从事件派生')
  assert.equal(fs.existsSync(res.backup), true)

  rollback({ dataDir: dir, backup: res.backup })
  assert.equal(fs.readFileSync(file, 'utf8'), original, '回滚后字节一致')
  assert.equal(fs.existsSync(events.eventsFile(mem)), false)
})

// 一条旧行，带着行内的想起次数和后记
const INLINE = { id: 'exp_a', day: '2026-11-10', at: '2026-11-10T08:00:00.000Z', then: { text: '去看了海' }, recalls: 2, lastRecalledAt: '2026-11-12T08:00:00.000Z', later: [{ at: '2026-11-12T08:00:00.000Z', thought: '还想去' }] }
function legacyDir(t) {
  const dir = tmp(t)
  const mem = path.join(dir, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), JSON.stringify(INLINE) + '\n', 'utf8')
  return { dir, mem, file: path.join(mem, 'self-experience.jsonl') }
}
// 在工具做某一步文件操作的那一刻插一段（等于别的进程正好这时写），跑完还原
function during(method, when, fn, run) {
  const real = fs[method]
  let fired = 0
  fs[method] = (...a) => {
    const out = real(...a)
    if (when(...a) && !fired) { fired += 1; fn() }
    return out
  }
  try { return { got: run(), fired } } finally { fs[method] = real }
}
const LATE = '迁移正跑着的时候写下的'

test('迁移：拷完备份以后又写下一条经历，停下来，不拿旧快照盖掉它', (t) => {
  const { dir, mem, file } = legacyDir(t)
  const { got, fired } = during('copyFileSync', () => true, () => exp.addExperience(mem, { text: LATE }), () => migrate({ dataDir: dir, apply: true }))
  assert.equal(fired, 1)
  assert.deepEqual(exp.loadAll(mem).map((r) => r.then.text), ['去看了海', LATE], '回执：' + JSON.stringify(got))
  assert.equal(got.ok, false)
  assert.equal(got.code, 'CONCURRENT_WRITE')
  assert.match(got.error, /changed/)
  assert.equal(got.error.includes(dir), false, '不带本机路径')
  assert.equal(fs.existsSync(events.eventsFile(mem)), false, '还没写过的事件文件不留下')
  // 停写以后再跑一次就能迁完
  assert.equal(migrate({ dataDir: dir, apply: true }).ok, true)
  assert.equal(fs.readFileSync(file, 'utf8').includes('"recalls":'), false)
  assert.equal(events.countByExp(mem).get('exp_a').count, 2)
})

test('迁移：写完事件、换经历之前又写下一条，停下来并把事件文件放回原样', (t) => {
  const { dir, mem } = legacyDir(t)
  events.append(mem, { id: 'exp_other', query: '别的' })
  const evBefore = fs.readFileSync(events.eventsFile(mem), 'utf8')
  const { got, fired } = during('renameSync', (from, to) => String(to).endsWith('recall-events.jsonl'), () => exp.addExperience(mem, { text: LATE }), () => migrate({ dataDir: dir, apply: true }))
  assert.equal(fired, 1)
  assert.equal(got.ok, false, JSON.stringify(got))
  assert.deepEqual(exp.loadAll(mem).map((r) => r.then.text), ['去看了海', LATE])
  assert.equal(fs.readFileSync(events.eventsFile(mem), 'utf8'), evBefore)
  assert.equal(exp.currentView(mem, 'exp_a').recalls, 2, '行内次数还在，没有加重')
})

test('迁移：拷完备份以后又记了一次想起，停下来，不盖掉它', (t) => {
  const { dir, mem } = legacyDir(t)
  events.append(mem, { id: 'exp_other', query: '别的' })
  const { got } = during('copyFileSync', (from, to) => String(to).endsWith('.events'), () => events.append(mem, { id: 'exp_other', query: LATE }), () => migrate({ dataDir: dir, apply: true }))
  assert.equal(got.ok, false, JSON.stringify(got))
  assert.equal(got.code, 'CONCURRENT_WRITE')
  assert.deepEqual(events.list(mem, { id: 'exp_other' }).map((r) => r.query).sort(), ['别的', LATE].sort())
})

for (const [name, run] of [['想起', migrate], ['后记', migrateLater]]) {
  test(name + '迁移：换经历文件的时候拿着整库写锁，照规矩写的进程插不进来', (t) => {
    const { dir, mem, file } = legacyDir(t)
    let held = null
    const { got } = during('renameSync', (from, to) => String(to) === file, () => { held = fs.existsSync(path.join(mem, '.write.lock')) }, () => run({ dataDir: dir, apply: true }))
    assert.equal(got.ok, true, JSON.stringify(got))
    assert.equal(held, true)
    assert.equal(fs.existsSync(path.join(mem, '.write.lock')), false)
  })
}

test('迁移：经历文件读不出来就报错，不当成空库', (t) => {
  const { dir, file } = legacyDir(t)
  const real = fs.readFileSync
  fs.readFileSync = (f, ...rest) => {
    if (String(f) === file) throw Object.assign(new Error('EACCES: permission denied, open ' + file), { code: 'EACCES' })
    return real(f, ...rest)
  }
  try {
    assert.throws(() => migrate({ dataDir: dir }), (error) => /EACCES/.test(error.message) && /cannot be read/.test(error.message) && !error.message.includes(dir))
  } finally { fs.readFileSync = real }
  // 真的没有这个文件：照旧当空库演练
  assert.equal(migrate({ dataDir: tmp(t) }).experiences, 0)
})

test('并发：4 个进程各追加 25 条，一条不丢', async (t) => {
  const dir = tmp(t)
  const runs = [0, 1, 2, 3].map(() => new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [worker, dir, '25', 'exp_shared'], { stdio: 'inherit' })
    child.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('worker exit ' + code))))
  }))
  await Promise.all(runs)

  const { rows, bad } = events.readAll(dir)
  assert.equal(bad, 0)
  assert.equal(rows.length, 100)
  assert.equal(events.countByExp(dir).get('exp_shared').count, 100)
})

for (const [name, run] of [['想起', migrate], ['后记', migrateLater]]) {
  test(name + '迁移：核完快照、换上去之前，不拿锁的进程追加了一条，接到新文件后面，不丢', (t) => {
    const { dir, mem, file } = legacyDir(t)
    const real = fs.renameSync
    let late = 0
    fs.renameSync = (from, to) => {
      if (to === file && !late++) fs.appendFileSync(file, JSON.stringify({ id: 'exp_late', at: '2026-12-10T08:00:00.000Z', then: { text: LATE } }) + '\n')
      return real(from, to)
    }
    let got
    try { got = run({ dataDir: dir, apply: true }) } finally { fs.renameSync = real }
    assert.equal(late, 1)
    assert.equal(got.ok, true, JSON.stringify(got))
    assert.deepEqual(exp.loadAll(mem).map((r) => r.then.text), ['去看了海', LATE])
    assert.deepEqual(fs.readdirSync(mem).filter((n) => n.includes('.tmp-')), [])
  })

  test(name + '迁移：核完快照以后，不拿锁的进程整份换过文件，停下，留着它的', (t) => {
    const { dir, mem, file } = legacyDir(t)
    const real = fs.linkSync
    let done = 0
    fs.linkSync = (from, to) => {
      if (from === file && !done++) { fs.writeFileSync(file + '.x', JSON.stringify({ ...INLINE, then: { text: LATE } }) + '\n'); fs.renameSync(file + '.x', file) }
      return real(from, to)
    }
    let got
    try { got = run({ dataDir: dir, apply: true }) } finally { fs.linkSync = real }
    assert.equal(got.ok, false, JSON.stringify(got))
    assert.deepEqual(exp.loadAll(mem).map((r) => r.then.text), [LATE])
  })

  test(name + '迁移：文件里有坏字节就停下，不把它换成 U+FFFD', (t) => {
    const { dir, file } = legacyDir(t)
    const raw = Buffer.concat([fs.readFileSync(file), Buffer.from('{"id":"exp_bad","at":"2026-12-10T08:00:00.000Z","then":{"text":"'), Buffer.from([0xe8, 0x9b]), Buffer.from('"}}\n')])
    fs.writeFileSync(file, raw)
    let got
    try { got = run({ dataDir: dir, apply: true }) } catch (error) { got = { ok: false, error: error.message } }
    assert.equal(got.ok, false)
    assert.match(got.error, /UTF-8/)
    assert.deepEqual(fs.readFileSync(file), raw)
  })
}
