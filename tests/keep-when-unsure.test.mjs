// 拿不准就留着：说不清一份旧东西还有没有用的时候，不删它，也不把没做完说成做完了。
//   · 备份轮换：新的那份顶不上（少了经历、读不出来）的旧备份不删；
//   · 迁移：新文件已经换上去了，旧的那份删不掉，不能当成没换成、把一起换的撤掉；
//   · 撤回：临时文件里有现用文件没有的行，不删，点名；记忆目录被断掉的导入挪开了，不说「没有这条」；
//     旧内容还有别的名字指着（硬链接），说一声。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'

import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as factKey from '../packages/core/lib/fact-key.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { importArchive, recoverImport, importJournalPath } from '../packages/core/lib/archive.js'
import { backup } from '../packages/core/lib/ops/backup.js'
import { restoreCheck } from '../packages/core/lib/ops/restore-check.js'
import { replaceIf, putBefore } from '../tools/lib/replace-file.mjs'
import { migrate as migrateLater } from '../tools/migrate-later-events.mjs'
import { migrate as migrateRecall } from '../tools/migrate-recall-events.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const HAS_SQLITE = typeof process.getBuiltinModule === 'function' && Boolean(process.getBuiltinModule('node:sqlite'))
const sq = HAS_SQLITE ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)
const MAIN = 'self-experience.jsonl'

function layout(t) {
  const base = tmpDir('whale-unsure-')
  t.after(() => safeRemove(base))
  const data = path.join(base, 'data')
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  return { base, data, mem, main: path.join(mem, MAIN), out: path.join(base, 'out') }
}
const fail = (code) => { throw Object.assign(new Error(code), { code }) }
// 只在 run 里头换掉 fs 的一个方法；make 拿到原来的那个
function patched(name, make, run) {
  const real = fs[name]
  fs[name] = make(real)
  try { return run() } finally { fs[name] = real }
}
const erase = (mem, id) => eraseExperience(mem, { id, reason: '测试：撤回', actor: 'self' })
const temps = (dir) => fs.readdirSync(dir).filter((n) => n.includes('.tmp-'))
const inline = (id, text) => JSON.stringify({ id, at: '2026-11-01T03:00:00.000Z', day: '2026-11-01', then: { text }, recalls: 2, later: [{ at: '2026-11-02T03:00:00.000Z', day: '2026-11-02', thought: '后来的想法' }] }) + '\n'

// ---------------------------------------------------------------- 备份轮换

test('轮换：正文坏一个字节，编号没变也留旧包', (t) => {
  const { data, mem, main, out } = layout(t)
  exp.addExperience(mem, { text: '去看了海!' })
  const good = backup({ data, out })
  const bytes = fs.readFileSync(main)
  bytes[bytes.indexOf('!')] = 255
  fs.writeFileSync(main, bytes)
  const res = backup({ data, out, keep: 1 })
  assert.ok(fs.existsSync(good.dir))
  assert.match(res.warning, /没删.*kept/)
  assert.doesNotMatch(res.warning, /去看了海/)
})

sq('轮换：库里坏字节解码后和文件里的替换字符一样，也不能删旧包', (t) => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '去看了海\uFFFD' })
  const r = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const first = backup({ data, out })
  const good = backup({ data, out, keep: 1 })
  assert.deepEqual(good.removed, [path.basename(first.dir)])
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const db = new DatabaseSync(path.join(mem, 'memory.sqlite'))
  try { db.exec("UPDATE records SET json = replace(json, char(65533), CAST(x'FF' AS TEXT))") } finally { db.close() }
  const res = backup({ data, out, keep: 1 })
  assert.ok(fs.existsSync(good.dir))
  assert.match(res.warning, /没删.*kept/)
})

test('轮换：新旧包哪边多一行截断或不合格的经历都不删', (t) => {
  for (const bad of ['{"id":', '{"id":"no_body"}']) for (const old of [false, true]) {
    const { data, mem, main, out } = layout(t)
    exp.addExperience(mem, { text: '去看了海' })
    const good = fs.readFileSync(main)
    if (old) fs.appendFileSync(main, bad + '\n')
    const first = backup({ data, out })
    if (old) fs.writeFileSync(main, good)
    else fs.appendFileSync(main, bad + '\n')
    const res = backup({ data, out, keep: 1 })
    assert.ok(fs.existsSync(first.dir))
    assert.match(res.warning, /没删.*kept/)
  }
})

test('轮换：追加后记照常删，同一个 id 换了正文就不删', (t) => {
  const { data, mem, main, out } = layout(t)
  const { id } = exp.addExperience(mem, { text: '去看了海' })
  const first = backup({ data, out })
  exp.reviseExperience(mem, { id, thought: '还想再去' })
  const next = backup({ data, out, keep: 1 })
  assert.deepEqual(next.removed, [path.basename(first.dir)])
  fs.writeFileSync(main, fs.readFileSync(main, 'utf8').replace('去看了海', '去看了山'))
  const res = backup({ data, out, keep: 1 })
  assert.ok(fs.existsSync(next.dir))
  assert.match(res.warning, /没删.*kept/)
})

test('轮换：打包以后读后记碰上一次占用，也不删最后一份有经历的旧备份', (t) => {
  for (const code of ['EBUSY', 'EPERM']) {
    const { data, mem, main, out } = layout(t)
    const { id } = exp.addExperience(mem, { text: '去看了海' })
    exp.reviseExperience(mem, { id, thought: '还想再去' })
    const good = backup({ data, out })
    fs.rmSync(main)
    // 打包、校验都读完了，判断丢没丢的那一次读才碰上占用：按 utf8 读新包里的后记
    const res = patched('readFileSync', (real) => (p, ...rest) => {
      const file = String(p)
      return file.startsWith(out) && !file.startsWith(good.dir) && file.endsWith('later-events.jsonl') && rest[0] === 'utf8' && !/loadAll|exportArchive/.test(new Error().stack) ? fail(code) : real(p, ...rest)
    }, () => backup({ data, out, keep: 1 }))
    assert.deepEqual(res.removed, [])
    assert.ok(fs.existsSync(good.dir), code)
    assert.ok(res.warning)
  }
})

test('轮换：旧备份里有一条，新的没有、也没撤回过，就留着并提醒；撤回过的不算少', (t) => {
  const { data, mem, main, out } = layout(t)
  const a = exp.addExperience(mem, { text: '去看了海' })
  const both = backup({ data, out })
  // 主文件整份丢了，宿主照常往下写：条数一样多，可是不是原来那条
  fs.rmSync(main)
  exp.addExperience(mem, { text: '新的一条' })
  const bad = backup({ data, out, keep: 1 })
  assert.deepEqual(bad.removed, [])
  assert.ok(bad.kept.includes(path.basename(both.dir)))
  assert.match(bad.warning, /1 份没删/)
  assert.match(bad.warning, /1 older backup/)
  // 找回来以后照常轮换，不再提醒
  fs.appendFileSync(main, fs.readFileSync(path.join(both.dir, MAIN)))
  assert.equal(backup({ data, out, keep: 1 }).removed.length, 2)
  // 全撤回了：旧的可以轮换掉
  for (const row of exp.loadAll(mem)) erase(mem, row.id)
  assert.equal(exp.loadAll(mem).length, 0)
  const after = backup({ data, out, keep: 1 })
  assert.equal(after.removed.length, 1)
  assert.equal('warning' in after, false)
  assert.ok(a.id)
})

test('轮换：旧的那份、新的那份，哪边读不出来都不删', (t) => {
  const { data, mem, out } = layout(t)
  exp.addExperience(mem, { text: '去看了海' })
  const old = backup({ data, out })
  // 整包校验都读得出来，只让逐条核经历的那一次碰上占用
  for (const isOld of [true, false]) {
    const res = patched('openSync', (real) => (p, ...rest) => (
      String(p).endsWith(MAIN) && String(p).startsWith(old.dir) === isOld && /experienceIds/.test(new Error().stack) ? fail('EBUSY') : real(p, ...rest)
    ), () => backup({ data, out, keep: 1 }))
    assert.ok(fs.existsSync(old.dir))
    assert.ok(res.kept.includes(path.basename(old.dir)))
    assert.match(res.warning, /核不了/)
  }
  // 看文件在不在的那一下碰上占用，不当成「没有这个文件」
  const res = patched('statSync', (real) => (p, ...rest) => (String(p).startsWith(old.dir) && String(p).endsWith(MAIN) && /experienceIds/.test(new Error().stack) ? fail('EPERM') : real(p, ...rest)), () => backup({ data, out, keep: 1 }))
  assert.ok(res.kept.includes(path.basename(old.dir)))
  // 撤回记录有坏行，说不清哪些是撤回掉的
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), '{坏\n')
  assert.deepEqual(backup({ data, out, keep: 1 }).removed, [])
  fs.rmSync(path.join(mem, 'tombstones.jsonl'))
  assert.ok(fs.existsSync(old.dir))
  assert.ok(backup({ data, out, keep: 1 }).removed.includes(path.basename(old.dir)), '都读得出来了，照常轮换')
})

for (const backend of ['file', 'sqlite']) (backend === 'sqlite' ? sq : test)('轮换：封存日志截空要保留旧包，接着解封可以轮换（' + backend + '）', (t) => {
  const { data, mem, out } = layout(t)
  const { id } = exp.addExperience(mem, { text: '封存过的原话' })
  if (backend === 'sqlite') {
    const r = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
  }
  assert.ok(exp.setSealed(mem, { id, sealed: true }, { backend }).ok)
  const good = backup({ data, out })
  const log = path.join(mem, 'seal-events.jsonl')
  const saved = fs.readFileSync(log)
  fs.truncateSync(log)
  const result = backup({ data, out, keep: 1 })
  assert.deepEqual(result.removed, [])
  assert.match(result.warning, /封存.*Seal/)
  assert.ok(fs.existsSync(good.dir))
  fs.writeFileSync(log, saved)
  assert.ok(exp.setSealed(mem, { id, sealed: false }).ok)
  const next = backup({ data, out, keep: 1 })
  assert.ok(next.removed.includes(path.basename(good.dir)))
})

test('轮换：旧的解封行不能顶替后来丢失的封存，行内封存也要核', (t) => {
  const { data, mem, main, out } = layout(t)
  const { id } = exp.addExperience(mem, { text: '去看了海' })
  const row = JSON.parse(fs.readFileSync(main))
  fs.writeFileSync(main, JSON.stringify({ ...row, sealed: true }) + '\n')
  const good = backup({ data, out })
  fs.writeFileSync(main, JSON.stringify(row) + '\n')
  assert.deepEqual(backup({ data, out, keep: 1 }).removed, [])
  assert.ok(fs.existsSync(good.dir))
  const log = path.join(mem, 'seal-events.jsonl')
  const unseal = JSON.stringify({ id, action: 'unseal' }) + '\n'
  fs.writeFileSync(log, unseal)
  assert.ok(exp.setSealed(mem, { id, sealed: true }).ok)
  const sealed = backup({ data, out })
  fs.writeFileSync(log, unseal)
  assert.ok(backup({ data, out, keep: 1 }).kept.includes(path.basename(sealed.dir)))
})

sq('轮换：核对新旧包不在临时目录再复制整库', (t) => {
  const { data, mem, out } = layout(t)
  const { id } = exp.addExperience(mem, { text: '待撤回的原话' })
  const r = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  const old = backup({ data, out })
  erase(mem, id)
  const copies = []
  const res = patched('copyFileSync', (real) => (src, dest, ...args) => {
    if (src.startsWith(out) && path.basename(src) === 'memory.sqlite') copies.push(dest)
    return real(src, dest, ...args)
  }, () => backup({ data, out, keep: 1 }))
  assert.deepEqual(copies, [])
  assert.deepEqual(res.removed, [path.basename(old.dir)])
  assert.equal('warning' in res, false)
})

sq('轮换：经历只在库里也算有，照常轮换、不提醒，备份包里不留旁文件', (t) => {
  const { data, mem, main, out } = layout(t)
  const { id } = exp.addExperience(mem, { text: '去看了海' })
  exp.reviseExperience(mem, { id, thought: '还想再去' })
  const old = backup({ data, out })
  const r = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  fs.writeFileSync(main, '')
  const res = backup({ data, out, keep: 1 })
  assert.deepEqual(res.removed, [path.basename(old.dir)])
  assert.equal('warning' in res, false)
  assert.deepEqual(fs.readdirSync(res.dir).filter((n) => /-(wal|shm|journal)$/.test(n)), [])
  // 库也没了：旧的那份留着
  fs.rmSync(path.join(mem, 'memory.sqlite'))
  assert.deepEqual(backup({ data, out, keep: 1 }).removed, [])
  assert.ok(fs.existsSync(res.dir))
})

test('主文件只剩空行，事件还指着经历：和空文件一样算丢，旧备份不删，恢复演练不通过', (t) => {
  for (const blank of ['\r\n', '\n\n  \n']) {
    const { data, mem, main, out } = layout(t)
    const { id } = exp.addExperience(mem, { text: '去看了海' })
    factKey.setFact(mem, { key: '行程.车站', value: '南站', expId: id })
    const good = backup({ data, out })
    fs.writeFileSync(main, blank)
    const bad = backup({ data, out, keep: 1 })
    assert.match(bad.warning, /是空的/)
    assert.ok(fs.existsSync(good.dir))
    assert.equal(restoreCheck({ from: bad.dir }).verdict, '不可恢复')
  }
})

// ---------------------------------------------------------------- 迁移换文件

test('迁移：新文件换上去了、旧的那份删不掉，算做成了，后记和想起一条不少；回执点名，放开以后撤回会清', (t) => {
  for (const [migrate, file] of [[migrateLater, 'later-events.jsonl'], [migrateRecall, 'recall-events.jsonl']]) {
    for (const code of ['EBUSY', 'EPERM']) {
      const { data, mem, main } = layout(t)
      fs.writeFileSync(main, inline('exp_a', '一件事') + inline('exp_b', '另一件事'))
      // 事件文件先放一个空的：Windows 上刚用硬链接建出来的文件会被系统占一秒多，马上撤回会撞上，和这里要测的无关
      fs.writeFileSync(path.join(mem, file), '')
      const seen = () => exp.loadAll(mem).map((r) => [r.later.length, r.recalls])
      const before = seen()
      const res = patched('rmSync', (real) => (p, ...rest) => (String(p).startsWith(main + '.tmp-') ? fail(code) : real(p, ...rest)), () => migrate({ dataDir: data, apply: true }))
      assert.equal(res.ok, true, JSON.stringify(res))
      assert.equal(res.leftover.length, 1)
      assert.deepEqual(res.leftover.map((p) => path.basename(p)), temps(mem))
      assert.match(res.note, /不用重跑/)
      assert.ok(fs.statSync(path.join(mem, file)).size)
      assert.deepEqual(seen(), before)
      // 旧的那份每一行都有着落（后记搬进了事件文件），撤回时清掉
      assert.equal('leftoverCopies' in erase(mem, 'exp_b'), false)
      assert.deepEqual(temps(mem), [])
    }
  }
})

test('迁移：事件文件是新建的，用完的临时名删不掉，也算做成了，不多一条也不少一条', (t) => {
  for (const [migrate, file] of [[migrateLater, 'later-events.jsonl'], [migrateRecall, 'recall-events.jsonl']]) {
    const { data, mem, main } = layout(t)
    fs.writeFileSync(main, inline('exp_a', '一件事'))
    const temp = path.join(mem, file) + '.tmp-'
    const res = patched('rmSync', (real) => (p, ...rest) => (String(p).startsWith(temp) ? fail('EBUSY') : real(p, ...rest)), () => migrate({ dataDir: data, apply: true }))
    assert.equal(res.ok, true, JSON.stringify(res))
    assert.equal(res.leftover.length, 1)
    assert.deepEqual(exp.loadAll(mem).map((r) => [r.later.length, r.recalls]), [[1, 2]])
    assert.ok(!fs.readFileSync(main, 'utf8').includes(file.startsWith('later') ? '"later":[{' : '"recalls"'), '经历行里的已经搬走')
  }
})

test('迁移：换上去以后旧的那份读不出来，也不当成没换成', (t) => {
  const { data, mem, main } = layout(t)
  fs.writeFileSync(main, inline('exp_a', '一件事'))
  const res = patched('readFileSync', (real) => (p, ...rest) => (String(p).startsWith(main + '.tmp-') ? fail('EBUSY') : real(p, ...rest)), () => migrateLater({ dataDir: data, apply: true }))
  assert.equal(res.ok, true)
  assert.equal(res.leftover.length, 1)
  assert.equal(exp.loadAll(mem)[0].later.length, 1)
})

test('换文件：建新文件时别人抢先建了，不盖掉；撤下来时后来追加的留着', (t) => {
  const { mem } = layout(t)
  const file = path.join(mem, 'later-events.jsonl')
  const res = patched('writeFileSync', (real) => (p, ...rest) => {
    if (String(p).startsWith(file + '.tmp-')) real(file, '别人刚写的\n')
    return real(p, ...rest)
  }, () => replaceIf(file, '', '新的\n'))
  assert.equal(res.ok, false)
  assert.equal(fs.readFileSync(file, 'utf8'), '别人刚写的\n')
  assert.deepEqual(temps(mem), [])

  fs.writeFileSync(file, '新的\n后来追加的\n')
  assert.equal(putBefore(file, '新的\n', '旧的\n'), true)
  assert.equal(fs.readFileSync(file, 'utf8'), '旧的\n后来追加的\n')
  fs.writeFileSync(file, '新的\n后来追加的\n')
  assert.equal(putBefore(file, '新的\n', null), true)
  assert.equal(fs.readFileSync(file, 'utf8'), '后来追加的\n', '原来没有这个文件，后来追加的也留着')
})

test('换文件：建不了硬链接时改用复制，要在 stderr 说一声', (t) => {
  const { data, mem, main } = layout(t)
  fs.writeFileSync(main, inline('exp_a', '一件事'))
  const preload = path.join(data, 'no-link.mjs')
  fs.writeFileSync(preload, "import fs from 'node:fs'\nfs.linkSync = () => { throw Object.assign(new Error('x'), { code: 'EPERM' }) }\n")
  const r = spawnSync(process.execPath, ['--import', pathToFileURL(preload).href, path.join(root, 'tools/migrate-later-events.mjs'), '--data', data, '--apply'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(r.stderr.match(/硬链接/g)?.length, 1, '说一次就够：' + r.stderr)
  assert.match(r.stderr, /EPERM/)
  assert.equal(exp.loadAll(mem)[0].later.length, 1)
  assert.deepEqual(temps(mem), [])
})

// ---------------------------------------------------------------- 撤回

const tempOf = (mem, name = MAIN) => path.join(mem, name + '.tmp-4321-' + crypto.randomUUID())

test('撤回：哪次列目录失败都说明没核清，撤回成功，同一个 id 再撤能补清', (t) => {
  for (const failAt of [1, 2]) {
    const { mem, main } = layout(t)
    const { id } = exp.addExperience(mem, { text: '只撤这一句' })
    const temp = main + '.tmp-1234-abcdef'
    fs.copyFileSync(main, temp)
    let calls = 0
    const res = patched('readdirSync', (real) => (dir, ...args) => (
      dir === mem && ++calls === failAt ? fail('EBUSY') : real(dir, ...args)
    ), () => erase(mem, id))
    assert.ok(res.ok && res.tombstone)
    assert.equal(res.removed.records, 1)
    assert.equal(res.uncheckedDirectory, mem)
    assert.match(res.warning, /再撤一次.*Retry/)
    assert.equal('leftoverCopies' in res, false)
    assert.equal(fs.existsSync(temp), failAt === 1)
    const retry = erase(mem, id)
    assert.ok(retry.ok && retry.alreadyGone && retry.tombstone)
    assert.equal('uncheckedDirectory' in retry || 'warning' in retry, false)
    assert.equal(fs.existsSync(temp), false)
  }
})

test('撤回：临时文件里有现用文件没有的行，不删，点名；补回去以后再撤一次就清', (t) => {
  const { mem, main } = layout(t)
  const a = exp.addExperience(mem, { text: '要撤的' })
  const b = exp.addExperience(mem, { text: '要留的' })
  exp.reviseExperience(mem, { id: b.id, thought: '后来的想法' })
  const only = JSON.stringify({ ...JSON.parse(fs.readFileSync(main, 'utf8').split('\n')[1]), id: 'exp_only', then: { text: '只有这一份' } })
  const temp = tempOf(mem)
  fs.writeFileSync(temp, fs.readFileSync(main, 'utf8') + only + '\n')
  const event = tempOf(mem, 'later-events.jsonl')
  fs.writeFileSync(event, JSON.stringify({ id: b.id, at: '2026-11-03T03:00:00.000Z', day: '2026-11-03', thought: '只在这里的后记' }) + '\n')

  const res = erase(mem, a.id)
  assert.equal(res.removed.records, 1)
  assert.deepEqual(res.leftoverCopies, [path.basename(event), path.basename(temp)].sort())
  assert.ok(fs.readFileSync(temp, 'utf8').includes('只有这一份'))

  fs.appendFileSync(main, only + '\n')
  fs.appendFileSync(path.join(mem, 'later-events.jsonl'), fs.readFileSync(event))
  assert.equal('leftoverCopies' in erase(mem, a.id), false)
  assert.deepEqual(temps(mem), [])
  assert.equal(exp.loadAll(mem).length, 2)
})

test('撤回：同一个 id、内容却不一样的行，也算没着落；读不出来的不删', (t) => {
  const { mem, main } = layout(t)
  const a = exp.addExperience(mem, { text: '要撤的' })
  exp.addExperience(mem, { text: '要留的' })
  const temp = tempOf(mem)
  fs.writeFileSync(temp, fs.readFileSync(main, 'utf8').replace('要留的', '别的内容'))
  assert.deepEqual(erase(mem, a.id).leftoverCopies, [path.basename(temp)])
  fs.copyFileSync(main, temp)
  const res = patched('readFileSync', (real) => (p, ...rest) => (String(p) === temp ? fail('EACCES') : real(p, ...rest)), () => erase(mem, a.id))
  assert.deepEqual(res.leftoverCopies, [path.basename(temp)])
  assert.equal('leftoverCopies' in erase(mem, a.id), false)
})

test('撤回过的那条的旧 id，现在归了别的经历：临时文件里那条经历的行不当成撤回掉的', (t) => {
  const { mem, main } = layout(t)
  const row = (id, text, extra) => JSON.stringify({ id, at: '2026-11-01T03:00:00.000Z', day: '2026-11-01', then: { text }, ...extra }) + '\n'
  fs.writeFileSync(main, row('exp_now', '要撤的', { formerId: 'exp_before' }) + row('exp_other', '别的'))
  erase(mem, 'exp_now')
  fs.appendFileSync(main, row('exp_before', '后来的另一条'))
  const temp = tempOf(mem, 'later-events.jsonl')
  fs.writeFileSync(temp, JSON.stringify({ id: 'exp_before', at: '2026-11-03T03:00:00.000Z', day: '2026-11-03', thought: '写给后来那条的' }) + '\n')
  assert.deepEqual(erase(mem, 'exp_other').leftoverCopies, [path.basename(temp)])
})

test('撤回：写到一半断掉的临时文件，每一行都对得上就照样清掉，包括断在半截的最后一行', (t) => {
  for (const which of [0, 1]) {
    const { mem, main } = layout(t)
    const rows = [exp.addExperience(mem, { text: '去看了海，风很大' }), exp.addExperience(mem, { text: '去看了山，雾很大' })]
    const whole = fs.readFileSync(main)
    // 断在一个汉字中间
    const cut = whole.indexOf(Buffer.from(which ? '山' : '海')) + 1
    fs.writeFileSync(tempOf(mem), whole.subarray(0, cut))
    fs.writeFileSync(tempOf(mem, 'later-events.jsonl'), '')
    const first = erase(mem, rows[0].id)
    assert.equal('leftoverCopies' in first, false, JSON.stringify(first))
    assert.deepEqual(temps(mem), [])
    // 上一次就撤回掉的那条，断在半截也认得出
    fs.writeFileSync(tempOf(mem), whole.subarray(0, whole.indexOf(Buffer.from('海')) + 1))
    assert.equal('leftoverCopies' in erase(mem, rows[1].id), false)
    assert.deepEqual(temps(mem), [])
  }
})

test('撤回：恢复备份断在两次改名之间，不说「没有这条」；接回来以后能撤', (t) => {
  const { base, data, mem, out } = layout(t)
  const a = exp.addExperience(mem, { text: '去看了海' })
  const pack = backup({ data, out })
  const lib = pathToFileURL(path.join(root, 'packages/core/lib/archive.js')).href
  const r = spawnSync(process.execPath, ['--input-type=module', '-e', `import { importArchive, internals } from ${JSON.stringify(lib)}
internals.beforeRename = () => process.kill(process.pid, 'SIGKILL')
importArchive(process.argv[1], process.argv[2], { force: true })`, pack.dir, mem], { encoding: 'utf8' })
  assert.notEqual(r.status, 0)
  assert.equal(fs.existsSync(mem), false, '前提：断在旧目录挪开以后')
  assert.throws(() => erase(mem, a.id), (e) => e.code === 'ERASE_IMPORT_INTERRUPTED' && /没有撤回/.test(e.message) && /nothing was erased/.test(e.message))
  assert.throws(() => exp.addExperience(mem, { text: '重启后写入' }), { code: 'WRITE_IMPORT_INTERRUPTED' })
  assert.equal(fs.existsSync(mem), false)
  // 日志丢了，备份和暂存还在旁边，也一样
  const journal = importJournalPath(mem)
  const kept = fs.readFileSync(journal)
  fs.rmSync(journal)
  assert.throws(() => erase(mem, a.id), { code: 'ERASE_IMPORT_INTERRUPTED' })
  assert.equal(fs.existsSync(mem), false, '只拒绝，不动手恢复')
  assert.throws(() => exp.addExperience(mem, { text: '日志丢了' }), { code: 'WRITE_IMPORT_INTERRUPTED' })
  fs.writeFileSync(journal, kept)
  // 旧宿主已经建了同名目录，不能把它当成安装完的库。
  fs.mkdirSync(mem)
  const extra = path.join(mem, 'host.txt')
  fs.writeFileSync(extra, '另存')
  const { backup: moved, stage } = JSON.parse(kept)
  assert.throws(() => exp.addExperience(mem, { text: '又写入' }), { code: 'WRITE_IMPORT_INTERRUPTED' })
  assert.throws(() => erase(mem, a.id), { code: 'ERASE_IMPORT_INTERRUPTED' })
  assert.equal(recoverImport(mem).action, 'target-conflict')
  assert.throws(() => importArchive(pack.dir, mem, { force: true }), { code: 'IMPORT_TARGET_CONFLICT' })
  assert.deepEqual(fs.readFileSync(journal), kept)
  assert.ok(fs.existsSync(moved) && fs.existsSync(stage))
  assert.equal(fs.readFileSync(extra, 'utf8'), '另存')
  fs.renameSync(mem, mem + '-host')
  assert.equal(recoverImport(mem).recovered, true)
  const res = erase(mem, a.id)
  assert.equal(res.alreadyGone, false)
  assert.equal(res.removed.records, 1)
  // 导入早就做完、只剩一份 .pre-import-* 的：目录是人自己删的，照旧回「没有这条」
  const gone = path.join(base, 'gone', 'biomimetic-memory')
  fs.mkdirSync(gone + '.pre-import-2026-12-01', { recursive: true })
  const none = erase(gone, a.id)
  assert.equal(none.alreadyGone, true)
  assert.equal(none.tombstone, false)
})

test('导入日志读不懂、记忆目录好好的：照常写、照常备份；旧目录和暂存都在旁边才拦', (t) => {
  // 第三种是整个目录搬过家，日志里记的还是老地方
  for (const text of ['', '{"format":"whale-mem', JSON.stringify({ format: 'whale-memory-import-journal', version: 1, target: path.resolve('/搬家前/biomimetic-memory') })]) {
    const { data, mem, out } = layout(t)
    fs.writeFileSync(importJournalPath(mem), text)
    fs.mkdirSync(mem + '.pre-import-留着的旧库')
    assert.ok(exp.addExperience(mem, { text: '照常写' }).id)
    assert.ok(backup({ data, out }).ok)
    assert.equal('error' in recoverImport(mem), false)
    fs.mkdirSync(mem + '.import-stage-没装完')
    assert.throws(() => exp.addExperience(mem, { text: '写不进' }), { code: 'WRITE_IMPORT_INTERRUPTED' })
    assert.throws(() => backup({ data, out }), { code: 'IMPORT_TARGET_CONFLICT' })
    assert.match(recoverImport(mem).error, /对不上.*interrupted/)
  }
})

test('撤回：旧内容还有别的名字指着（硬链接），回执提醒；库自己的临时名不算', (t) => {
  const { base, mem, main } = layout(t)
  const a = exp.addExperience(mem, { text: '要撤的' })
  const b = exp.addExperience(mem, { text: '也要撤的' })
  exp.reviseExperience(mem, { id: a.id, thought: '后来的想法' })
  fs.linkSync(main, path.join(base, '我的快照.jsonl'))
  fs.linkSync(main, main + '.tmp-4321-ab12cd')
  const res = erase(mem, a.id)
  assert.deepEqual(res.hardLinked, [MAIN], '只点有别的名字的那一个文件')
  assert.equal('leftoverCopies' in res, false)
  assert.ok(fs.readFileSync(path.join(base, '我的快照.jsonl'), 'utf8').includes('要撤的'), '不去找它，也不删')
  // 已经换成新文件了，只剩这一个名字
  fs.linkSync(main, main + '.tmp-4321-ab12cd')
  const next = erase(mem, b.id)
  assert.equal(next.removed.records, 1)
  assert.equal('hardLinked' in next, false, '迁移断掉留下的临时名已经一起清了')
  assert.deepEqual(temps(mem), [])
})
