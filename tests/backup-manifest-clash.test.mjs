// 记忆目录第一层自己就有 manifest.json（比如宿主插件自己的快照清单）时的备份：
// 它按原名原样打进包里，包的清单改叫 whale-memory-export.json；校验、导入、恢复演练都认这种包，
// 平常的包（没有这个文件）还是原来的样子。以前遇到这种目录直接报错拒绝，备份就一直打不成。
// 全部用临时目录和虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as archive from '../packages/core/lib/archive.js'
import { backup } from '../packages/core/lib/ops/backup.js'
import { restoreCheck } from '../packages/core/lib/ops/restore-check.js'

const ALT = 'whale-memory-export.json'
// 插件自己的快照清单大概长这样（内容是编的）：不是 whale-memory 的包清单
const PLUGIN_MANIFEST = JSON.stringify({ fileCount: 1, totalBytes: 3, files: [{ path: 'x.json', bytes: 3, sha256: '0'.repeat(64) }] }, null, 2) + '\n'

function tmp(t) {
  const dir = tmpDir('whale-clash-')
  t.after(() => safeRemove(dir))
  return dir
}

function layout(t, { pluginManifest = true } = {}) {
  const data = tmp(t)
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  exp.addExperience(mem, { text: '虚构的一条：下午看了一会儿云' })
  exp.addExperience(mem, { text: '虚构的第二条：晚上听了雨声' })
  if (pluginManifest) fs.writeFileSync(path.join(mem, 'manifest.json'), PLUGIN_MANIFEST, 'utf8')
  return { data, mem, out: tmp(t) }
}

const top = (dir) => fs.readdirSync(dir).sort()
const listed = (m) => m.files.map((f) => f.name)

test('有插件自己的 manifest.json：备份打得成，它原样在包里，包的清单叫 whale-memory-export.json', (t) => {
  const { data, mem, out } = layout(t)
  const r = backup({ data, out, keep: 0 })
  assert.equal(r.ok, true)
  assert.deepEqual(top(r.dir), ['manifest.json', 'self-experience.jsonl', ALT])
  assert.equal(fs.readFileSync(path.join(r.dir, 'manifest.json'), 'utf8'), PLUGIN_MANIFEST, '插件的文件原样')
  const m = archive.verifyArchive(r.dir)
  assert.equal(m.format, archive.FORMAT)
  assert.deepEqual(listed(m), ['manifest.json', 'self-experience.jsonl'], '插件的文件按普通文件记在清单里')
  assert.equal(r.counts.experiences, 2)
  assert.equal(fs.readFileSync(path.join(mem, 'manifest.json'), 'utf8'), PLUGIN_MANIFEST, '原目录里的不动')
})

test('这种包导入回来：插件的 manifest.json 原样回来，包的清单不进记忆目录', (t) => {
  const { mem, out } = layout(t)
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  const back = path.join(tmp(t), 'plugin-data', 'biomimetic-memory')
  const r = archive.importArchive(pkg.dir, back)
  assert.equal(r.ok, true)
  assert.equal(fs.readFileSync(path.join(back, 'manifest.json'), 'utf8'), PLUGIN_MANIFEST)
  assert.ok(!fs.existsSync(path.join(back, ALT)), '包的清单不该被当成数据导进去')
  assert.equal(exp.loadAll(back).length, 2)
})

test('这种包的恢复演练：可恢复，且与原数据一致', (t) => {
  const { data, out } = layout(t)
  const r = backup({ data, out, keep: 0 })
  const c = restoreCheck({ from: r.dir, data })
  assert.equal(c.verdict, '可恢复，且与原数据一致', JSON.stringify(c.checks))
})

test('平常的记忆目录（没有 manifest.json）：包还是原来的样子，不多出 whale-memory-export.json', (t) => {
  const { mem, out } = layout(t, { pluginManifest: false })
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  assert.deepEqual(top(pkg.dir), ['manifest.json', 'self-experience.jsonl'])
  const m = JSON.parse(fs.readFileSync(path.join(pkg.dir, 'manifest.json'), 'utf8'))
  assert.equal(m.format, archive.FORMAT)
  assert.deepEqual(listed(archive.verifyArchive(pkg.dir)), ['self-experience.jsonl'])
})

test('记忆目录里只有一个叫 whale-memory-export.json 的文件（没有 manifest.json）：照常用 manifest.json 当清单，那个文件原样打包、导回', (t) => {
  const { mem, out } = layout(t, { pluginManifest: false })
  fs.writeFileSync(path.join(mem, ALT), '{"mine":true}', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  assert.deepEqual(listed(archive.verifyArchive(pkg.dir)), ['self-experience.jsonl', ALT])
  const back = path.join(tmp(t), 'mem')
  archive.importArchive(pkg.dir, back)
  assert.equal(fs.readFileSync(path.join(back, ALT), 'utf8'), '{"mine":true}')
})

test('大写的 Manifest.json 也按插件的文件处理（不分大小写的盘上它和 manifest.json 是同一个文件）', (t) => {
  const { mem, out } = layout(t, { pluginManifest: false })
  fs.writeFileSync(path.join(mem, 'Manifest.json'), PLUGIN_MANIFEST, 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  assert.ok(fs.existsSync(path.join(pkg.dir, ALT)))
  assert.ok(listed(archive.verifyArchive(pkg.dir)).includes('Manifest.json'))
  const back = path.join(tmp(t), 'mem')
  archive.importArchive(pkg.dir, back)
  assert.equal(fs.readFileSync(path.join(back, 'Manifest.json'), 'utf8'), PLUGIN_MANIFEST)
})

test('叫 manifest.json 的目录也算：里面的文件照常打包，包的清单让开', (t) => {
  const { mem, out } = layout(t, { pluginManifest: false })
  fs.mkdirSync(path.join(mem, 'manifest.json'))
  fs.writeFileSync(path.join(mem, 'manifest.json', 'inner.txt'), 'x', 'utf8')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  assert.ok(fs.existsSync(path.join(pkg.dir, ALT)))
  assert.ok(listed(archive.verifyArchive(pkg.dir)).includes('manifest.json/inner.txt'))
})

test('同时有 manifest.json 和 whale-memory-export.json：拒绝备份，说清楚，不留半成品', (t) => {
  const { mem, out } = layout(t)
  fs.writeFileSync(path.join(mem, ALT), '{"mine":true}', 'utf8')
  assert.throws(() => archive.exportArchive(mem, out, { name: 'pkg' }), /whale-memory-export[.]json/)
  assert.ok(!fs.existsSync(path.join(out, 'pkg')), '不留半成品')
})

test('记忆目录里原有的 manifest.json 本身是一份旧的包清单（以前把备份包整个拷回记忆目录时留下的）：照样打包，校验认改名的清单，导回来原样', (t) => {
  const { data, mem, out } = layout(t, { pluginManifest: false })
  // 一份旧包清单：点名的文件和现在的记忆目录对不上（也点名了 manifest.json 以外的东西）
  const stale = JSON.stringify({ format: archive.FORMAT, version: 1, exportedAt: '2026-11-21T00:00:00.000Z', files: [{ name: 'self-experience.jsonl', bytes: 1, sha256: '0'.repeat(64) }, { name: 'gone.jsonl', bytes: 1, sha256: '1'.repeat(64) }], counts: {} }, null, 2) + '\n'
  fs.writeFileSync(path.join(mem, 'manifest.json'), stale, 'utf8')
  const r = backup({ data, out, keep: 0 })
  assert.deepEqual(top(r.dir), ['manifest.json', 'self-experience.jsonl', ALT])
  assert.equal(fs.readFileSync(path.join(r.dir, 'manifest.json'), 'utf8'), stale, '旧清单原样在包里')
  assert.deepEqual(listed(archive.verifyArchive(r.dir)), ['manifest.json', 'self-experience.jsonl'], '认的是改名的清单')
  const back = path.join(tmp(t), 'mem')
  archive.importArchive(r.dir, back)
  assert.equal(fs.readFileSync(path.join(back, 'manifest.json'), 'utf8'), stale)
  assert.ok(!fs.existsSync(path.join(back, ALT)))
  assert.equal(restoreCheck({ from: r.dir, data }).verdict, '可恢复，且与原数据一致')
  // 改名的清单丢了：剩下的旧清单对不上包里的东西，校验不通过
  fs.rmSync(path.join(r.dir, ALT))
  assert.throws(() => archive.verifyArchive(r.dir))
})

test('记忆目录里有一个本身就是包清单的 whale-memory-export.json（没有 manifest.json）：校验时会被认成这个包的清单，拒绝，不留半成品', (t) => {
  const { mem, out } = layout(t, { pluginManifest: false })
  fs.writeFileSync(path.join(mem, ALT), JSON.stringify({ format: archive.FORMAT, version: 1, files: [{ name: 'manifest.json', bytes: 1, sha256: '0'.repeat(64) }] }), 'utf8')
  assert.throws(() => archive.exportArchive(mem, out, { name: 'pkg' }), /export manifest|备份包的清单/)
  assert.ok(!fs.existsSync(path.join(out, 'pkg')), '不留半成品')
})

test('这种包被动过手脚，校验照样拦得住：插件的文件被改、包的清单被删、包里多出文件', (t) => {
  const { mem, out } = layout(t)
  const make = (name) => archive.exportArchive(mem, out, { name }).dir
  const a = make('changed')
  fs.writeFileSync(path.join(a, 'manifest.json'), PLUGIN_MANIFEST.replace('x.json', 'y.json'), 'utf8')
  assert.throws(() => archive.verifyArchive(a), /Checksum mismatch: manifest[.]json/)
  const b = make('no-alt')
  fs.rmSync(path.join(b, ALT))
  assert.throws(() => archive.verifyArchive(b), /manifest[.]json is malformed/, '剩下的 manifest.json 是插件的，不是包清单')
  const c = make('extra')
  fs.writeFileSync(path.join(c, 'stray.txt'), 'x', 'utf8')
  assert.throws(() => archive.verifyArchive(c), /not in whale-memory-export[.]json: stray[.]txt/)
  const d = make('no-plugin-file')
  fs.rmSync(path.join(d, 'manifest.json'))
  assert.throws(() => archive.verifyArchive(d), /File missing from export: manifest[.]json/)
})

test('只有一个 whale-memory-export.json、而且没点名 manifest.json：不认它当清单', (t) => {
  const dir = tmp(t)
  fs.writeFileSync(path.join(dir, ALT), JSON.stringify({ format: archive.FORMAT, version: 1, files: [] }), 'utf8')
  assert.throws(() => archive.verifyArchive(dir), /whale-memory-export[.]json is malformed/)
  const empty = tmp(t)
  assert.throws(() => archive.verifyArchive(empty), /manifest[.]json is missing/)
})

test('备份期间才冒出来的 manifest.json 也按插件的文件处理（按每一轮拷的文件定清单名字）', (t) => {
  const { mem, out } = layout(t, { pluginManifest: false })
  // 第一次列目录之后、真正拷之前写进去：用一个只在第一次 readdir 后触发的钩子模拟
  const realReaddir = fs.readdirSync
  let calls = 0
  t.after(() => { fs.readdirSync = realReaddir })
  fs.readdirSync = function (dir, opts) {
    const r = realReaddir.call(this, dir, opts)
    if (path.resolve(String(dir)) === path.resolve(mem) && ++calls === 1) fs.writeFileSync(path.join(mem, 'manifest.json'), PLUGIN_MANIFEST, 'utf8')
    return r
  }
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' })
  fs.readdirSync = realReaddir
  assert.ok(fs.existsSync(path.join(pkg.dir, ALT)), '包的清单让开了')
  assert.equal(fs.readFileSync(path.join(pkg.dir, 'manifest.json'), 'utf8'), PLUGIN_MANIFEST)
  archive.verifyArchive(pkg.dir)
})
