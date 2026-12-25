// 日记坏了一个字节以后接着每天备份：--keep 轮换几天，最后一份好的就没了，还一声不吭。
// 现在打完用恢复演练那一套逐行看一遍：有坏的就提醒、说得出是哪个文件第几行，这一轮一份旧的都不删；只提醒，不拦备份。
// 好的库照常轮换、不多话。全部用临时目录和虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as archive from '../packages/core/lib/archive.js'
import { leaveNote } from '../packages/core/lib/waking.js'
import { openBackend } from '../packages/core/lib/storage/backend.js'
import { restoreCheck } from '../packages/core/lib/ops/restore-check.js'
import { backup, nextMs } from './_backup.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const cli = path.join(root, 'packages/core/bin/whale-memory.mjs')
const sqlite = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null
const sq = sqlite ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)
const line = (row) => JSON.stringify(row) + '\n'

function seed(t) {
  const tmp = (prefix) => { const dir = tmpDir(prefix); t.after(() => safeRemove(dir)); return dir }
  const data = tmp('whale-keep-'), out = tmp('whale-keep-out-')
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  const a = exp.addExperience(mem, { text: '灯塔的潮汐表抄完了' })
  exp.reviseExperience(mem, { id: a.id, thought: '后来想，那天其实很累' })
  leaveNote(data, '记得还伞')
  fs.writeFileSync(path.join(mem, 'autobiography.jsonl'), line({ day: '2026-12-21', event: '一篇日记，写得不长' }) + line({ day: '2026-12-22', event: '又一篇' }))
  fs.writeFileSync(path.join(mem, 'self-settings.json'), JSON.stringify({ note: '夜里不说话' }))
  return { data, mem, out, id: a.id, tmp }
}

// 文件里第一个汉字的中间那个字节，换成哪里都不合法的 0xFF
function spoil(file) {
  const bytes = fs.readFileSync(file)
  bytes[bytes.findIndex((b, i) => b >= 0xe4 && b <= 0xe9 && bytes[i + 1] >= 0x80) + 1] = 0xff
  fs.writeFileSync(file, bytes)
}
const packs = (out) => fs.readdirSync(out).sort()
const goodCopies = (out, name, good) => packs(out).filter((n) => fs.readFileSync(path.join(out, n, ...name.split('/'))).equals(good)).length

for (const name of ['autobiography.jsonl', 'notes-to-tomorrow.jsonl', 'later-events.jsonl', 'self-experience.jsonl', 'self-settings.json']) {
  test(name + ' 坏了一个字节，接着每天备份：最后一份好的不许轮换掉；修好以后接着轮换', (t) => {
    const { data, mem, out } = seed(t)
    const file = path.join(mem, name)
    const good = fs.readFileSync(file)
    for (let day = 1; day <= 3; day += 1) assert.equal(backup({ data, out, keep: 2 }).warning, undefined)
    assert.equal(packs(out).length, 2, '好的时候照常轮换')
    spoil(file)
    for (let day = 4; day <= 7; day += 1) {
      const r = backup({ data, out, keep: 2 })
      assert.equal(r.ok, true)
      assert.deepEqual(r.removed, [], '第 ' + day + ' 天')
      assert.ok(r.warning.includes(name + ' 第 1 行有坏字节'), r.warning)
      assert.match(r.warning, /旧备份一份都没删.*更早/)
      assert.match(r.warning, /All older backups were kept/)
      assert.ok(!/灯塔|后来想|日记，|还伞|不说话/.test(r.warning), '只有文件名和行号：' + r.warning)
      assert.ok(!/里面有这一份没有/.test(r.warning), '不是经历少了，别那么说：' + r.warning)
    }
    assert.equal(packs(out).length, 6)
    assert.equal(goodCopies(out, name, good), 2, '两份好的都还在')
    fs.writeFileSync(file, good)
    const fixed = backup({ data, out, keep: 2 })
    assert.doesNotMatch(fixed.warning || '', /坏了的地方|一份都没删/)
    assert.ok(fixed.removed.length > 0, '修好以后接着轮换')
    assert.equal(goodCopies(out, name, good) >= 1, true)
  })
}

test('读不成的坏行也一样：说得出是哪个文件，一份旧的都不删', (t) => {
  const { data, mem, out } = seed(t)
  for (let day = 1; day <= 2; day += 1) backup({ data, out, keep: 1 })
  assert.equal(packs(out).length, 1)
  for (const [name, tells] of [['autobiography.jsonl', /autobiography[.]jsonl 第 1 行读不成 JSON/], ['later-events.jsonl', /later-events[.]jsonl 有 1 行读不成/], ['tombstones.jsonl', /tombstones[.]jsonl 第 1 行读不成 JSON/]]) {
    const file = path.join(mem, name)
    const good = fs.existsSync(file) ? fs.readFileSync(file) : null
    fs.writeFileSync(file, Buffer.concat([Buffer.from('{"写到一半\n'), good || Buffer.alloc(0)]))
    const r = backup({ data, out, keep: 1 })
    assert.deepEqual(r.removed, [], name)
    assert.match(r.warning, tells)
    assert.match(r.warning, /先到那里找.*找不到好的，就停掉写入，把那一行抄出来留着，再从文件里整行删掉.*下一次就接着轮换.*If no backup and no database has a good copy, stop all writers/)
    assert.match(r.warning, /tombstones[.]jsonl、seal-events[.]jsonl 的坏行别删.*Do not delete bad lines from tombstones[.]jsonl or seal-events[.]jsonl/)
    if (good) fs.writeFileSync(file, good); else fs.rmSync(file)
    if (name === 'tombstones.jsonl') continue   // 这一种本来就叫人别删
    // 照它说的，把那一行整行删掉以后
    const next = backup({ data, out, keep: 1 })
    assert.deepEqual([next.removed.length > 0, next.warning], [true, undefined], name + ' 下一次接着轮换')
  }
})

test('墓碑末尾断了半行算坏了，不算「没写完」：说不清那次撤回的是谁', (t) => {
  const { data, mem, out } = seed(t)
  fs.writeFileSync(path.join(mem, 'tombstones.jsonl'), '{"v":1,"id":"exp_')
  const r = backup({ data, out })
  assert.match(r.warning, /坏了的地方.*tombstones[.]jsonl 第 1 行读不成 JSON/)
  assert.ok(!/断了半行/.test(r.warning), r.warning)
})

test('文件末尾断了半行：一份旧的都不删，先叫人跟更早的备份比，再跑恢复演练；把半行删掉，下一次照常轮换', (t) => {
  const { data, mem, out } = seed(t)
  for (const name of ['autobiography.jsonl', 'self-experience.jsonl']) {
    const file = path.join(mem, name)
    const good = fs.readFileSync(file)
    for (let day = 1; day <= 3; day += 1) backup({ data, out, keep: 2 })
    fs.appendFileSync(file, good.subarray(0, 20))
    for (let day = 4; day <= 6; day += 1) {
      const r = backup({ data, out, keep: 2 })
      assert.deepEqual(r.removed, [], name)
      assert.ok(r.warning.startsWith(name + ' 末尾断了半行，这一轮旧备份一份都没删。'), r.warning)
      assert.match(r.warning, /先看更早的备份里这个文件：那里更长，或者有这一行的整行，就是被截短了，从那一份找回来，别删；都没有，才是没存成.*restore-check --from.*First look at this file in earlier backups.*do not delete anything/)
      assert.ok(!/坏了的地方/.test(r.warning), '断了半行不说成坏了：' + r.warning)
    }
    fs.writeFileSync(file, good)
    const fixed = backup({ data, out, keep: 2 })
    assert.equal(fixed.removed.length > 0, true, name)
  }
})

test('只提醒，不拦：命令行照样打好、退出 0，包和记忆目录一个字节不改；--keep 0 也提醒', (t) => {
  const { data, mem, out } = seed(t)
  spoil(path.join(mem, 'autobiography.jsonl'))
  const before = fs.readFileSync(path.join(mem, 'autobiography.jsonl'))
  for (const keep of ['2', '0']) {
    nextMs()
    const r = spawnSync(process.execPath, [cli, 'backup', '--data', data, '--out', out, '--keep', keep], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stdout + r.stderr)
    const made = JSON.parse(r.stdout)
    assert.equal(made.ok, true)
    assert.match(made.warning, /autobiography[.]jsonl 第 1 行有坏字节/)
    assert.doesNotThrow(() => archive.verifyArchive(made.dir))
    assert.deepEqual(fs.readFileSync(path.join(made.dir, 'autobiography.jsonl')), before)
    assert.equal(restoreCheck({ from: made.dir }).verdict, '不可恢复', '演练说的是同一件事')
  }
  assert.deepEqual(fs.readFileSync(path.join(mem, 'autobiography.jsonl')), before)
  // 有一样东西根本读不出来（这里是个同名的目录），也一样照打
  const odd = seed(t)
  fs.mkdirSync(path.join(odd.mem, 'unsaid-events.jsonl'))
  fs.writeFileSync(path.join(odd.mem, 'unsaid-events.jsonl', 'x'), 'x')
  assert.match(backup({ data: odd.data, out: odd.out }).warning, /有文件读不出来/)
})

test('好的库不多话、照常轮换：CRLF、BOM、最后一行没换行、你自己放的文件', (t) => {
  const { data, mem, out } = seed(t)
  fs.writeFileSync(path.join(mem, 'autobiography.jsonl'), '\uFEFF' + line({ day: '2026-12-21', event: '别的程序写的' }).replace('\n', '\r\n') + '\r\n' + JSON.stringify({ day: '2026-12-22', event: '没有换行' }))
  fs.writeFileSync(path.join(mem, 'my-notes.txt'), Buffer.from([0xc4, 0xe3, 0xba, 0xc3]))
  fs.writeFileSync(path.join(mem, 'my.jsonl'), '{"写到一半')
  for (let day = 1; day <= 4; day += 1) assert.equal(backup({ data, out, keep: 2 }).warning, undefined)
  assert.equal(packs(out).length, 2)
})

sq('库里坏了一个字节也看得出；WAL 模式原样拷的库不在包里打开', async (t) => {
  const { data, mem, out, id } = seed(t)
  const moved = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8' })
  assert.equal(moved.status, 0, moved.stdout + moved.stderr)
  assert.equal(backup({ data, out, keep: 2 }).warning, undefined)
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  const bytes = Buffer.from(db.prepare('SELECT CAST(json AS BLOB) AS json FROM records').get().json)
  bytes[bytes.findIndex((b, i) => b >= 0xe4 && b <= 0xe9 && bytes[i + 1] >= 0x80) + 1] = 0xff
  db.prepare('UPDATE records SET json = CAST(? AS TEXT)').run(bytes)
  db.close()
  for (let day = 2; day <= 4; day += 1) {
    const r = backup({ data, out, keep: 2 })
    assert.deepEqual(r.removed, [])
    assert.ok(r.warning.includes('memory.sqlite 经历 ' + id + '有坏字节'), r.warning)
  }
  // 拿不到 node:sqlite 的 Node 打的包，库是原样拷的（WAL 模式）：核的时候不许在包里开库，开了就多出清单外的文件
  const old = seed(t)
  assert.equal(spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), old.mem, '--write'], { encoding: 'utf8' }).status, 0)
  const backend = await openBackend({ kind: 'sqlite', dir: old.mem })
  assert.equal((await backend.all()).length, 1)
  await backend.close()
  const made = spawnSync(process.execPath, ['--no-experimental-sqlite', cli, 'backup', '--data', old.data, '--out', old.out], { encoding: 'utf8' })
  if (/bad option/i.test(made.stderr)) return
  const raw = JSON.parse(made.stdout).dir
  assert.deepEqual([...fs.readFileSync(path.join(raw, 'memory.sqlite')).subarray(18, 20)], [2, 2])
  const { damageIn } = await import('../packages/core/lib/ops/damage.js')
  assert.deepEqual(damageIn(raw), { places: '', torn: [] })
  assert.doesNotThrow(() => archive.verifyArchive(raw), '包里没有多出文件')
})
