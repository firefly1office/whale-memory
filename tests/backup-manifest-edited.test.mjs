// 备份包只有清单动过、数据一个字节没坏：不许把整包说成「不可恢复」，也要让人照着提示一步拿得回来。
// 反过来也看：列着的文件有一个对不上，加了 --force 也不许进；没坏的包、旧版本打的包，说法一个字不变。
// 都从命令行跑：命令行会把带 code 的报错换成一句「操作失败」，只在代码里看不出来。
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as archive from '../packages/core/lib/archive.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { backup } from './_backup.mjs'

const bin = fileURLToPath(new URL('../packages/core/bin/cli.mjs', import.meta.url))
const MEM = path.join('plugin-data', 'biomimetic-memory')
const DOUBT = (n) => '清单动过，列着的 ' + n + ' 个文件都没坏；清单里会不会少列了几个，没法保证'

function whale(...args) {
  const r = spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' })
  return { status: r.status, out: JSON.parse(r.stdout), text: r.stdout }
}

function seeded(t) {
  const dir = tmpDir('whale-manifest-')
  t.after(() => safeRemove(dir))
  const data = path.join(dir, 'data')
  const mem = path.join(data, MEM)
  const a = exp.addExperience(mem, { text: '灯塔的潮汐表抄完了' })
  exp.reviseExperience(mem, { id: a.id, thought: '后来想，那天其实很累' })
  fs.writeFileSync(path.join(mem, 'autobiography.jsonl'), JSON.stringify({ day: '2026-12-21', event: '一篇日记' }) + '\n')
  return { dir, data, mem, pkg: archive.exportArchive(mem, path.join(dir, 'packages'), { name: 'pkg' }).dir }
}

const shown = (r) => r.status + ' ' + r.text
const digest = (dir) => Object.fromEntries(fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => path.join(e.parentPath || e.path, e.name)).sort()
  .map((f) => [path.relative(dir, f).split(path.sep).join('/'), crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')]))
const check = (r, name) => r.out.checks.find((c) => c.name === name)

// 清单动过的几种样子，列着的文件一个没动
const EDITS = {
  '记事本存成 CRLF': (raw) => raw.replaceAll('\n', '\r\n'),
  '末尾少个换行': (raw) => raw.slice(0, -1),
  '打包时间坏一个字': (raw) => raw.replace('"exportedAt": "2', '"exportedAt": "3'),
  '存的时候开头多了 BOM': (raw) => '\uFEFF' + raw,
  '校验值那一行没了': (raw) => { const m = JSON.parse(raw); delete m.manifestSha256; return JSON.stringify(m, null, 2) + '\n' }
}

for (const [how, change] of Object.entries(EDITS)) {
  test('只有清单动过（' + how + '）：演练说清是清单，不说「不可恢复」；照提示一步导进来，一个字节不差', (t) => {
    const { dir, data, mem, pkg } = seeded(t)
    const manifest = path.join(pkg, 'manifest.json')
    const raw = fs.readFileSync(manifest, 'utf8')
    fs.writeFileSync(manifest, change(raw))
    assert.notEqual(fs.readFileSync(manifest, 'utf8'), raw)
    const n = JSON.parse(raw).files.length
    const before = digest(pkg)

    const drill = whale('restore-check', '--from', pkg)
    assert.equal(drill.status, 2, shown(drill))
    assert.equal(drill.out.ok, false, shown(drill))
    assert.equal(drill.out.verdict, '可恢复（未提供原数据，未做一致性比对）；' + DOUBT(n) + '（见 checks）')
    const item = check(drill, '备份包完整')
    assert.deepEqual([item.ok, item.fatal], [false, false], shown(drill))
    assert.ok(item.detail.startsWith(DOUBT(n)), item.detail)
    assert.match(item.detail, /清单就是包里的 manifest[.]json/)
    assert.match(item.detail, /导入时加 --force true/)
    assert.match(item.detail, /add --force true/)
    assert.equal(check(drill, '恢复后能读').ok, true, shown(drill))

    const same = whale('restore-check', '--from', pkg, '--data', data)
    assert.equal(same.status, 2, shown(same))
    assert.equal(same.out.verdict, '可恢复，且与原数据一致；' + DOUBT(n) + '（见 checks）')

    const target = path.join(dir, 'new')
    const refused = whale('import', '--data', target, '--from', pkg)
    assert.equal(refused.status, 1, shown(refused))
    assert.equal(fs.existsSync(target), false, '没导就什么都不留')
    assert.equal(refused.out.code, 'ARCHIVE_MANIFEST_MISMATCH')
    assert.ok(refused.out.error.includes('Checksum mismatch: manifest.json') && refused.out.error.includes(DOUBT(n)), shown(refused))
    assert.match(refused.out.error, /在同一条命令后面加 --force true/)
    assert.match(refused.out.error, /run the same command again with --force true/)
    assert.ok(!/pre-import/.test(refused.out.error), '目标是空的，不提要挪走什么：' + refused.out.error)

    // 照提示：同一条命令后面加 --force true
    const done = whale('import', '--data', target, '--from', pkg, '--force', 'true')
    assert.equal(done.status, 0, shown(done))
    assert.equal(done.out.ok, true)
    assert.equal(done.out.manifestMismatch, true, shown(done))
    assert.deepEqual(done.out.unlisted, [])
    assert.ok(done.out.warning.includes('清单对不上') && done.out.warning.includes(DOUBT(n)), shown(done))
    assert.equal(done.out.backup, '')
    assert.deepEqual(digest(path.join(target, MEM)), digest(mem))
    assert.deepEqual(digest(pkg), before, '备份包一个字节不动')
  })
}

test('包里有清单没列的文件：演练和导入都点名，不带进来；清单没动过的，照旧加了 --force 也拦', (t) => {
  const { dir, pkg } = seeded(t)
  fs.writeFileSync(path.join(pkg, 'stray.txt'), '有人放进来的')
  fs.mkdirSync(path.join(pkg, 'more'))
  fs.writeFileSync(path.join(pkg, 'more', 'deep.txt'), '又一个')
  const intact = whale('import', '--data', path.join(dir, 'x'), '--from', pkg, '--force', 'true')
  assert.equal(intact.status, 1, shown(intact))
  assert.match(intact.out.error, /not in manifest[.]json: more\/deep[.]txt, stray[.]txt/)
  assert.equal(whale('restore-check', '--from', pkg).out.verdict, '不可恢复')
  assert.equal(fs.existsSync(path.join(dir, 'x')), false)

  // 清单少列了日记：这一份谁也说不准是本来没有，还是后来被去掉的
  const file = path.join(pkg, 'manifest.json')
  const m = JSON.parse(fs.readFileSync(file, 'utf8'))
  m.files = m.files.filter((f) => f.name !== 'autobiography.jsonl')
  fs.writeFileSync(file, JSON.stringify(m, null, 2) + '\n')
  const names = ['autobiography.jsonl', 'more/deep.txt', 'stray.txt']
  const drill = whale('restore-check', '--from', pkg)
  assert.equal(drill.status, 2, shown(drill))
  assert.deepEqual(drill.out.unlisted.toSorted(), names)
  for (const name of names) assert.ok(check(drill, '备份包完整').detail.includes(name), name + '：' + shown(drill))
  const target = path.join(dir, 'new')
  const refused = whale('import', '--data', target, '--from', pkg)
  assert.equal(refused.status, 1)
  for (const name of names) assert.ok(refused.out.error.includes(name), name + '：' + shown(refused))
  const done = whale('import', '--data', target, '--from', pkg, '--force', 'true')
  assert.equal(done.status, 0, shown(done))
  assert.deepEqual(done.out.unlisted.toSorted(), names)
  for (const name of names) assert.ok(done.out.warning.includes(name), name + '：' + shown(done))
  assert.match(done.out.warning, /没有导入/)
  assert.deepEqual(Object.keys(digest(path.join(target, MEM))), ['later-events.jsonl', 'self-experience.jsonl'], '清单没列的一个不带')

  // 连经历主文件都没列：照它导进来一条经历都没有，不能说「可恢复」，也不许叫人加 --force
  m.files = m.files.filter((f) => f.name !== 'self-experience.jsonl')
  fs.writeFileSync(file, JSON.stringify(m, null, 2) + '\n')
  const hollow = whale('restore-check', '--from', pkg)
  assert.deepEqual([hollow.status, hollow.out.verdict], [1, '不可恢复'], shown(hollow))
  assert.ok(check(hollow, '备份包完整').detail.includes('self-experience.jsonl'), shown(hollow))
  for (const force of [[], ['--force', 'true']]) {
    const r = whale('import', '--data', path.join(dir, 'hollow'), '--from', pkg, ...force)
    assert.equal(r.status, 1, shown(r))
    assert.ok(r.out.error.includes('self-experience.jsonl') && !/--force/.test(r.out.error), shown(r))
  }
  assert.equal(fs.existsSync(path.join(dir, 'hollow')), false)
})

for (const [name, zh, en] of [['tombstones.jsonl', '撤回过的经历会重新看得见', 'withdrawn experiences would be readable again'], ['seal-events.jsonl', '封存的经历会重新看得见', 'sealed experiences would be readable again']]) {
  test('清单没列 ' + name + '：判「不可恢复」，加了 --force 也不收，说得出是哪个文件、收了会怎样；照文档手工拷得回来', (t) => {
    const { dir, mem } = seeded(t)
    const [sealed, gone] = ['后来封存的', '后来撤回的'].map((text) => exp.addExperience(mem, { text }).id)
    exp.setSealed(mem, { id: sealed, sealed: true })
    const records = path.join(mem, 'self-experience.jsonl')
    const line = fs.readFileSync(records, 'utf8').trim().split('\n').at(-1)
    eraseExperience(mem, { id: gone, reason: '不想留', actor: 'self' })
    fs.appendFileSync(records, line + '\n')   // 墓碑在，原文又被别的工具放了回来
    const pkg = archive.exportArchive(mem, path.join(dir, 'packages'), { name: 'full' }).dir
    const file = path.join(pkg, 'manifest.json')
    const m = JSON.parse(fs.readFileSync(file, 'utf8'))
    for (let i = 0; i < 6; i += 1) fs.writeFileSync(path.join(pkg, 'a' + i + '.txt'), '')   // 没列的一多，后面的就不点名了，这个得单独说
    fs.writeFileSync(file, JSON.stringify({ ...m, files: m.files.filter((f) => f.name !== name) }, null, 2) + '\n')
    const before = digest(pkg)
    const drill = whale('restore-check', '--from', pkg)
    assert.deepEqual([drill.status, drill.out.verdict], [1, '不可恢复'], shown(drill))
    for (const force of [[], ['--force', 'true']]) {
      const target = path.join(dir, 'new')
      const r = whale('import', '--data', target, '--from', pkg, ...force)
      assert.equal(r.status, 1, shown(r))
      for (const said of [r.out.error, check(drill, '备份包完整').detail]) assert.ok(said.includes('没有 ' + name + '，' + zh) && said.includes('Without ' + name + ', ' + en) && !/--force/.test(said), said)
      assert.equal(fs.existsSync(target), false)
    }
    assert.deepEqual(digest(pkg), before)
    // 文档：没有别的备份可用时，把清单以外的文件拷进一个新的记忆目录
    const by = path.join(dir, 'by-hand', MEM)
    copyTree(pkg, by)
    fs.rmSync(path.join(by, 'manifest.json'))
    assert.deepEqual(exp.loadAll(by).map((r) => r.then.text), ['灯塔的潮汐表抄完了'])
  })
}

test('清单动过、列着的文件又有一个对不上：还是「不可恢复」，加了 --force 也不导，说得出是哪个文件', (t) => {
  const { dir, pkg } = seeded(t)
  const manifest = path.join(pkg, 'manifest.json')
  const edited = fs.readFileSync(manifest, 'utf8').replaceAll('\n', '\r\n')
  fs.writeFileSync(manifest, edited)
  const diary = path.join(pkg, 'autobiography.jsonl')
  const good = fs.readFileSync(diary)
  const outside = path.join(dir, 'outside.txt')
  fs.writeFileSync(outside, '包外面的文件')
  const cases = {
    坏一个字节: () => { const bad = Buffer.from(good); bad[8] ^= 1; fs.writeFileSync(diary, bad) },
    短了一截: () => fs.writeFileSync(diary, good.subarray(0, good.length - 1)),
    不见了: () => fs.rmSync(diary),
    清单里的大小改了: () => fs.writeFileSync(manifest, edited.replace('"bytes": ' + good.length, '"bytes": ' + (good.length + 1))),
    清单里的名字指到包外面: () => fs.writeFileSync(manifest, edited.replace('"autobiography.jsonl"', '"../../outside.txt"'))
  }
  for (const [how, spoil] of Object.entries(cases)) {
    spoil()
    const drill = whale('restore-check', '--from', pkg)
    assert.equal(drill.status, 1, how + '：' + shown(drill))
    assert.equal(drill.out.verdict, '不可恢复', how)
    assert.match(drill.out.checks[0].detail, /Checksum mismatch: manifest[.]json.*(autobiography[.]jsonl|outside[.]txt)/, how)
    for (const force of [[], ['--force', 'true']]) {
      const target = path.join(dir, 'new')
      const r = whale('import', '--data', target, '--from', pkg, ...force)
      assert.equal(r.status, 1, how + '：' + shown(r))
      assert.ok(!/--force/.test(r.out.error), how + '，加了也没用的，不许叫人加：' + r.out.error)
      assert.equal(fs.existsSync(target), false, how)
    }
    fs.writeFileSync(manifest, edited)
    fs.writeFileSync(diary, good)
  }
  assert.equal(whale('restore-check', '--from', pkg).status, 2, '放回去就又只剩清单的事')
})

test('目标目录里已经有数据：报错先说清会把它挪到旁边；加了以后旧的一个不少', (t) => {
  const { dir, mem, pkg } = seeded(t)
  const manifest = path.join(pkg, 'manifest.json')
  fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replaceAll('\n', '\r\n'))
  const data = path.join(dir, 'other')
  const there = path.join(data, MEM)
  exp.addExperience(there, { text: '新电脑上已经写的一条' })
  const old = digest(there)
  const refused = whale('import', '--data', data, '--from', pkg)
  assert.equal(refused.status, 1, shown(refused))
  assert.match(refused.out.error, /已经有数据.*[.]pre-import-/)
  assert.match(refused.out.error, /already has data.*[.]pre-import-/)
  assert.deepEqual(digest(there), old, '没加就一个字节不动')
  const done = whale('import', '--data', data, '--from', pkg, '--force', 'true')
  assert.equal(done.status, 0, shown(done))
  assert.ok(done.out.backup.includes('.pre-import-') && done.out.manifestMismatch === true, shown(done))
  assert.deepEqual(digest(done.out.backup), old)
  assert.deepEqual(digest(there), digest(mem))
})

test('记忆目录里有自己的 manifest.json 的包：动过的是包的清单，照样一步导进来，你自己的那份一字不差', (t) => {
  const { dir, mem } = seeded(t)
  fs.writeFileSync(path.join(mem, 'manifest.json'), JSON.stringify({ files: ['x.json'] }))
  const pkg = archive.exportArchive(mem, path.join(dir, 'packages'), { name: 'own' }).dir
  const manifest = path.join(pkg, 'whale-memory-export.json')
  fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replaceAll('\n', '\r\n'))
  assert.equal(whale('restore-check', '--from', pkg).status, 2)
  const target = path.join(dir, 'new')
  assert.match(whale('import', '--data', target, '--from', pkg).out.error, /Checksum mismatch: whale-memory-export[.]json.*--force true/)
  assert.equal(whale('import', '--data', target, '--from', pkg, '--force', 'true').status, 0)
  assert.deepEqual(digest(path.join(target, MEM)), digest(mem))
})

test('清单没动过的包和旧版本打的包：说法、回执、退出码都不变；清单读不成 JSON 的照旧不收', (t) => {
  const { dir, data, pkg } = seeded(t)
  const manifest = path.join(pkg, 'manifest.json')
  const raw = fs.readFileSync(manifest, 'utf8')
  const drill = whale('restore-check', '--from', pkg, '--data', data)
  assert.deepEqual([drill.status, drill.out.verdict], [0, '可恢复，且与原数据一致'], shown(drill))
  assert.equal(Object.hasOwn(drill.out, 'unlisted'), false)
  for (const force of [[], ['--force', 'true']]) {
    const done = whale('import', '--data', path.join(dir, 'a' + force.length), '--from', pkg, ...force)
    assert.equal(done.status, 0, shown(done))
    for (const key of ['manifestMismatch', 'unlisted', 'warning']) assert.equal(Object.hasOwn(done.out, key), false, key)
  }
  // 0.46.0 和更早的样子：没有自己的校验值，存成什么换行都一样
  const { manifestSha256, ...m } = JSON.parse(raw)
  assert.equal(manifestSha256.length, 64)
  fs.writeFileSync(manifest, JSON.stringify({ ...m, version: 1 }, null, 2).replaceAll('\n', '\r\n'))
  assert.equal(whale('restore-check', '--from', pkg).status, 0)
  const old = whale('import', '--data', path.join(dir, 'b'), '--from', pkg)
  assert.equal(old.status, 0, shown(old))
  assert.equal(Object.hasOwn(old.out, 'manifestMismatch'), false)
  for (const broken of [raw.slice(0, -4), raw.replace('"whale-memory-export"', '"whale-memory-exporT"')]) {
    fs.writeFileSync(manifest, broken)
    const r = whale('restore-check', '--from', pkg)
    assert.deepEqual([r.status, r.out.verdict], [1, '不可恢复'], shown(r))
    assert.equal(whale('import', '--data', path.join(dir, 'c'), '--from', pkg, '--force', 'true').status, 1)
  }
})

test('清单动过的旧备份，轮换不碰：它顶不顶得上说不准，留着', (t) => {
  const { data, dir } = seeded(t)
  const out = path.join(dir, 'daily')
  const first = backup({ data, out })
  const manifest = path.join(first.dir, 'manifest.json')
  fs.writeFileSync(manifest, fs.readFileSync(manifest, 'utf8').replaceAll('\n', '\r\n'))
  const second = backup({ data, out, keep: 1 })
  assert.deepEqual(second.removed, [])
  assert.ok(fs.existsSync(first.dir))
})
