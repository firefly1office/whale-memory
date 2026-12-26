// 坏掉的备份，恢复演练不能说「可恢复」就完了：要查得出来、说得出是哪个文件。全部用临时目录和虚构数据。
//
// 分两种坏法：
//   · 打好以后坏的：包里每个文件，头、中、尾各翻一个字节，都判「不可恢复」。清单也有自己的校验值，坏一个字节都看得出来；
//     只有清单动过、列着的文件都没坏的，不判「不可恢复」，怎么说、怎么拿回来见 backup-manifest-edited.test.mjs；
//   · 打之前就坏的：校验和照着坏的样子算，对得上；平常读取把坏字节换成「�」，JSON 照样合法。演练逐行看原始字节才看得出来。
//   · 末尾断了半行的不算坏：写到一半断了电就会这样，那半行本来就没存成。只提醒，不叫人去更早的备份里找。
// 好的备份、旧版本打的备份不许误报。
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as archive from '../packages/core/lib/archive.js'
import * as audit from '../packages/core/lib/audit.js'
import * as factKey from '../packages/core/lib/fact-key.js'
import * as factStore from '../packages/core/lib/fact-store.js'
import * as imagined from '../packages/core/lib/imagined.js'
import * as recallEvents from '../packages/core/lib/recall-events.js'
import * as sealEvents from '../packages/core/lib/seal-events.js'
import * as selfPrompt from '../packages/core/lib/self-prompt.js'
import * as unfinishedEvents from '../packages/core/lib/unfinished-events.js'
import * as unsaid from '../packages/core/lib/unsaid.js'
import { open as openChapter } from '../packages/core/lib/chapter-events.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { link } from '../packages/core/lib/link-events.js'
import { leaveNote } from '../packages/core/lib/waking.js'
import { KNOWN_FILES } from '../packages/core/lib/storage-files.js'
import { openBackend } from '../packages/core/lib/storage/backend.js'
import { resignStorage } from '../packages/core/lib/ops/resign-storage.js'
import { restoreCheck } from '../packages/core/lib/ops/restore-check.js'
import { backup } from './_backup.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const sqlite = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null
const sq = sqlite ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)
const ALT = 'whale-memory-export.json'
const OWNER = 'local:owner'

function tmp(t) {
  const dir = tmpDir('whale-damage-')
  t.after(() => safeRemove(dir))
  return dir
}

function layout(t) {
  const data = tmp(t)
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  return { data, mem, out: tmp(t) }
}

const line = (row) => JSON.stringify(row) + '\n'

// 什么文件都有一份的虚构记忆目录：每个文件里都有汉字，坏字节就往汉字中间放
function seedAll(t) {
  const dirs = layout(t)
  const { data, mem } = dirs
  const [a, b, gone] = ['灯塔的潮汐表抄完了', '下雨，在窗边把信写完', '这一条后来撤回'].map((text) => exp.addExperience(mem, { text, thought: '想再去一次' }))
  exp.reviseExperience(mem, { id: a.id, thought: '后来想，那天其实很累' })
  recallEvents.append(mem, { id: a.id, query: '灯塔', chatKey: OWNER })
  unfinishedEvents.append(mem, { id: a.id, choice: 'done', note: '抄完了' })
  link(mem, { from: a.id, to: b.id, reason: '都在海边' })
  openChapter(mem, { name: '海边的日子', from: '2026-12-01' })
  assert.ok(unsaid.leaveUnsaid(mem, { chatKey: OWNER, kind: 'question', text: '那天为什么不说话' }).ok)
  assert.ok(imagined.leaveImagined(mem, { chatKey: OWNER, text: '想象在灯塔上过夜' }).ok)
  factKey.setFact(mem, { key: '室友.茶', value: '无糖' })
  factStore.saveFacts(mem, [{ kind: '喜欢', value: '无糖的茶', quote: '我只喝无糖的' }])
  audit.record(mem, { actor: 'self', action: 'read', ids: [a.id], note: '翻了翻旧的' })
  eraseExperience(mem, { id: gone.id, reason: '不想留着', actor: 'self' })
  exp.setSealed(mem, { id: b.id, sealed: true, note: '先收起来' })
  leaveNote(data, '记得还伞')
  selfPrompt.save(data, '说话慢一点。', '试一试')
  const write = (name, text) => fs.writeFileSync(path.join(mem, name), text, 'utf8')
  write('autobiography.jsonl', line({ day: '2026-12-21', event: '一篇日记，写得不长' }) + line({ day: '2026-12-22', event: '又一篇' }))
  write('self-actions.jsonl', line({ action: 'read', source: 'self', outcome: 'ok', itemRef: '第三章', at: 1 }))
  write('consolidate-events.jsonl', line({ v: 1, type: 'merge', id: 'c1', ids: [a.id], at: '2026-12-21T00:00:00.000Z', day: '2026-12-21', summary: '灯塔两条可以放一起看', reason: '同一天' }))
  write('later-events-migration-receipt.json', JSON.stringify({ migrated: 0, 备注: '迁移过' }, null, 2) + '\n')
  write('self-settings.json', JSON.stringify({ quietHours: null, note: '夜里不说话' }, null, 1))
  fs.writeFileSync(path.join(mem, 'my-photo.png'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0x80, 0xc3]))
  return dirs
}

const filesIn = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => path.relative(dir, path.join(e.parentPath || e.path, e.name)).split(path.sep).join('/')).sort()
const named = (r, name) => r.checks.filter((c) => !c.ok).some((c) => c.detail.includes(name))
const check = (r, name) => r.checks.find((c) => c.name === name)
const brief = (r) => r.verdict + ' ' + JSON.stringify(r.checks.filter((c) => !c.ok))

// 文件里第一个汉字的中间那个字节，换成哪里都不合法的 0xFF
function spoil(file) {
  const buf = fs.readFileSync(file)
  const at = buf.findIndex((b, i) => b >= 0xe4 && b <= 0xe9 && buf[i + 1] >= 0x80 && buf[i + 2] >= 0x80)
  assert.ok(at >= 0, path.basename(file) + ' 里要有汉字')
  const bad = Buffer.from(buf)
  bad[at + 1] = 0xff
  fs.writeFileSync(file, bad)
  return buf
}

// 清单还读得成、列着的文件照它一个个都对得上：坏的只是清单
function onlyManifest(pkg) {
  try {
    const m = JSON.parse(fs.readFileSync(path.join(pkg, 'manifest.json'), 'utf8'))
    return m.format === archive.FORMAT && m.files.every(({ name, bytes, sha256 }) => {
      const buf = fs.readFileSync(path.join(pkg, name))
      return buf.length === bytes && archive.sha256(buf) === sha256
    })
  } catch { return false }
}

test('打好以后坏的：包里每个文件头、中、尾各翻一个字节，都查得出、点出文件名；导入也拒绝，目标不动', (t) => {
  const { mem, out } = seedAll(t)
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' }).dir
  assert.equal(restoreCheck({ from: pkg }).ok, true, brief(restoreCheck({ from: pkg })))
  const all = filesIn(pkg)
  assert.ok(all.includes('manifest.json') && all.includes('my-photo.png') && all.some((n) => n.startsWith('prompt-overlay/versions/')), all.join(' '))
  const target = path.join(tmp(t), 'mem')
  for (const name of all) {
    const file = path.join(pkg, name)
    const good = fs.readFileSync(file)
    for (const [where, at] of [['头', 0], ['中', good.length >> 1], ['尾', good.length - 1]]) {
      for (const mask of [0x01, 0x2a, 0x80]) {
        const bad = Buffer.from(good)
        bad[at] ^= mask
        fs.writeFileSync(file, bad)
        const r = restoreCheck({ from: pkg })
        const label = name + ' ' + where + ' 0x' + mask.toString(16) + '：' + brief(r)
        assert.equal(r.ok, false, label)
        assert.equal(r.verdict === '不可恢复', !(name === 'manifest.json' && onlyManifest(pkg)), label)
        assert.ok(named(r, name), label)
        assert.throws(() => archive.importArchive(pkg, target), undefined, label)
        assert.equal(fs.existsSync(target), false, label)
      }
    }
    fs.writeFileSync(file, good)
  }
  assert.equal(restoreCheck({ from: pkg }).ok, true, '改回来就又好了')
})

test('清单自己：每一个字节翻了都看得出来；旧清单看不出来的（时间、条数、空格）也算', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '灯塔的潮汐表抄完了' })
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' }).dir
  const file = path.join(pkg, 'manifest.json')
  const good = fs.readFileSync(file)
  const said = { true: 0, false: 0 }
  for (let at = 0; at < good.length; at += 1) {
    const bad = Buffer.from(good)
    bad[at] ^= good[at] === 10 ? 0x2a : 0x01   // 换行变成空格，JSON 照样读得成
    fs.writeFileSync(file, bad)
    const only = onlyManifest(pkg)
    said[only] += 1
    assert.throws(() => archive.verifyArchive(pkg), (e) => (e.code === 'ARCHIVE_MANIFEST_MISMATCH') === only,
      '第 ' + at + ' 个字节：' + JSON.stringify(good.subarray(Math.max(0, at - 12), at + 12).toString()))
  }
  assert.ok(said.true > 100 && said.false > 100, '两种都要碰到：' + JSON.stringify(said))
  // 条数改了、文件一个没动：说是清单坏了，也说列着的文件都没坏，别让人把这一份扔了
  fs.writeFileSync(file, good.toString('utf8').replace('"experiences": 1', '"experiences": 7'))
  assert.throws(() => archive.verifyArchive(pkg), (e) => /Checksum mismatch: manifest[.]json/.test(e.message) && /列着的 1 个文件都没坏/.test(e.message))
  // 校验值整行没了：新版本打的包一定有，不能当成旧包放过
  const m = JSON.parse(good)
  assert.equal(m.version, 2)
  delete m.manifestSha256
  fs.writeFileSync(file, JSON.stringify(m, null, 2) + '\n')
  assert.throws(() => archive.verifyArchive(pkg), /Checksum mismatch: manifest[.]json/)
})

test('记忆目录里有自己的 manifest.json 时：坏的是哪一个就说哪一个', (t) => {
  const { mem, out } = layout(t)
  exp.addExperience(mem, { text: '灯塔的潮汐表抄完了' })
  const plugin = JSON.stringify({ files: ['x.json'], sha256: { 'x.json': '0' } }, null, 2) + '\n'
  // 你自己的那份可以是任何东西，也可以是以前拷回来的旧包清单
  const stale = JSON.stringify({ format: archive.FORMAT, version: 1, exportedAt: '', files: [{ name: 'old.jsonl', bytes: 1, sha256: '0'.repeat(64) }], counts: {} })
  for (const [label, mine] of [['plugin', plugin], ['stale', stale]]) {
    fs.writeFileSync(path.join(mem, 'manifest.json'), mine)
    const pkg = archive.exportArchive(mem, out, { name: label }).dir
    assert.equal(restoreCheck({ from: pkg }).ok, true, label)
    for (const name of [ALT, 'manifest.json']) {
      const file = path.join(pkg, name)
      const good = fs.readFileSync(file)
      for (const at of [0, good.indexOf('whale-memory-export'), good.indexOf('manifest.json'), good.length >> 1, good.length - 1].filter((n) => n >= 0)) {
        const bad = Buffer.from(good)
        bad[at] ^= 0x01
        fs.writeFileSync(file, bad)
        assert.throws(() => archive.verifyArchive(pkg), (e) => {
          // 错误话里第一个点名的就是坏的那个
          const first = e.message.match(/whale-memory-export[.]json|manifest[.]json/)
          return Boolean(first) && first[0] === name
        }, label + ' ' + name + ' 第 ' + at + ' 个字节')
      }
      fs.writeFileSync(file, good)
    }
  }
})

test('旧版本打的包（清单没有自己的校验值）：照样能恢复、能导入、照旧轮换，但说清清单没法核', (t) => {
  const { data, mem, out } = seedAll(t)
  const first = backup({ data, out })
  const file = path.join(first.dir, 'manifest.json')
  // 0.46.0 和更早的样子：version 1，最后一项是 counts
  const asOld = (f) => {
    const m = JSON.parse(fs.readFileSync(f, 'utf8'))
    delete m.manifestSha256
    fs.writeFileSync(f, JSON.stringify({ ...m, version: 1 }, null, 2) + '\n')
  }
  asOld(file)
  const r = restoreCheck({ from: first.dir })
  assert.equal(r.ok, true, brief(r))
  assert.match(r.verdict, /^可恢复（未提供原数据，未做一致性比对）.*清单本身没法核/)
  assert.match(check(r, '备份包完整').detail, /没法核/)
  assert.match(restoreCheck({ from: first.dir, data }).verdict, /^可恢复，且与原数据一致.*清单本身没法核/)
  const cli = spawnSync(process.execPath, [path.join(root, 'packages/core/bin/cli.mjs'), 'restore-check', '--from', first.dir], { encoding: 'utf8' })
  assert.equal(cli.status, 0, cli.stdout)
  assert.equal(archive.importArchive(first.dir, path.join(tmp(t), 'mem')).ok, true)
  // 旧包里别的文件坏了，照旧查得出
  const diary = path.join(first.dir, 'autobiography.jsonl')
  const good = fs.readFileSync(diary)
  fs.writeFileSync(diary, Buffer.concat([good.subarray(0, 5), Buffer.from('x'), good.subarray(6)]))
  assert.ok(named(restoreCheck({ from: first.dir }), 'autobiography.jsonl'))
  fs.writeFileSync(diary, good)
  // 轮换照旧认它
  assert.deepEqual(backup({ data, out, keep: 1 }).removed, [path.basename(first.dir)])
})

// 记忆目录里库自己写、或者按库的格式写的每一个文本文件；坏了补不回来的判不可恢复，别的只提醒
const TEXT = Object.entries(KNOWN_FILES).filter(([name, { category }]) => category !== 'runtime' && /[.]jsonl?$/.test(name)).map(([name]) => name)
const ONLY_NOTED = ['audit.jsonl', 'consolidate-events.jsonl', 'fact-cards.jsonl', 'later-events-migration-receipt.json', 'self-actions.jsonl', 'self-settings.json']

test('打之前就坏的：每一种文件里坏一个字节，演练都说得出是哪个文件、第几行', (t) => {
  const { data, mem, out } = seedAll(t)
  const overlay = filesIn(mem).filter((n) => /^prompt-overlay[/]/.test(n))
  assert.equal(overlay.length, 3, overlay.join(' '))
  let n = 0
  const pack = () => archive.exportArchive(mem, out, { name: 'p' + (n += 1) }).dir
  for (const name of [...TEXT, ...overlay]) {
    const file = path.join(mem, name)
    const good = spoil(file)
    const pkg = pack()
    const alone = restoreCheck({ from: pkg })
    const noted = ONLY_NOTED.includes(name) || name.startsWith('prompt-overlay/')
    assert.equal(alone.ok, false, name + '：' + brief(alone))
    assert.equal(alone.verdict === '不可恢复', !noted, name + '：' + brief(alone))
    assert.match(check(alone, '文件内容').detail, new RegExp(name.replaceAll('.', '[.]') + ' 第 [0-9]+ 行有坏字节'), name)
    if (noted) assert.match(alone.verdict, /要注意：文件内容/)
    // 原目录里也一样坏：备份如实带上了，不算备份坏了，但要提醒
    const same = restoreCheck({ from: pkg, data })
    assert.match(same.verdict, /^可恢复，且与原数据一致；要注意：文件内容/, name + '：' + brief(same))
    assert.match(check(same, '文件内容').detail, /原目录里也一样/)
    // 原目录后来修好了：坏的是这份备份
    fs.writeFileSync(file, good)
    const fixed = restoreCheck({ from: pkg, data })
    assert.equal(fixed.verdict === '不可恢复', !noted, name + '：' + brief(fixed))
    assert.match(check(fixed, '文件内容').detail, /重新备份一次/)
  }
  const good = restoreCheck({ from: pack(), data })
  assert.equal(good.verdict, '可恢复，且与原数据一致', '都修好再打的一份不许报：' + brief(good))
})

test('打之前就坏的：输出里只有文件名和行号，没有那一行的话；几处并在一起说', (t) => {
  const { data, mem, out } = layout(t)
  for (let i = 0; i < 7; i += 1) exp.addExperience(mem, { text: '第' + i + '回去灯塔' })
  const file = path.join(mem, 'self-experience.jsonl')
  fs.writeFileSync(file, Buffer.concat(fs.readFileSync(file, 'utf8').split('\n').filter(Boolean)
    .flatMap((l) => [Buffer.from(l.replace(/灯塔.*$/, ''), 'utf8'), Buffer.from([0xe7, 0x81]), Buffer.from(l.replace(/^.*灯/, '') + '\n', 'utf8')])))
  const r = restoreCheck({ from: backup({ data, out }).dir })
  assert.equal(r.verdict, '不可恢复', brief(r))
  assert.match(check(r, '文件内容').detail, /^self-experience[.]jsonl 第 1 行、第 2 行、第 3 行、第 4 行、第 5 行 等 7 处有坏字节/)
  assert.ok(!JSON.stringify(r).includes('回去'), '不带原文')
})

test('打之前就断掉的行：点出是哪个文件；原目录里也有的不判不可恢复，但也不能一声不吭', (t) => {
  const { data, mem, out } = seedAll(t)
  let n = 0
  for (const name of TEXT.filter((x) => x.endsWith('.jsonl') && !['tombstones.jsonl', 'seal-events.jsonl'].includes(x))) {
    const file = path.join(mem, name)
    const good = fs.readFileSync(file)
    fs.appendFileSync(file, '{"写到一半\n', 'utf8')
    const pkg = archive.exportArchive(mem, out, { name: 'p' + (n += 1) }).dir
    const alone = restoreCheck({ from: pkg })
    assert.equal(alone.ok, false, name + '：' + brief(alone))
    // 夜间整理的建议是例外：导入按墓碑剔的时候，说不清抄了谁的坏行一起剔掉了，但打包时确实坏了，照样说
    assert.ok(named(alone, name), name + '：' + brief(alone))
    const same = restoreCheck({ from: pkg, data })
    assert.notEqual(same.verdict, '不可恢复', name + '：' + brief(same))
    assert.equal(same.ok, false, name + '：' + brief(same))
    assert.ok(named(same, name), name + '：' + brief(same))
    fs.writeFileSync(file, good)
  }
})

// ── 末尾断了半行 ──
const TAIL = '文件末尾'
const fileOf = (dir, name) => path.join(dir, ...name.split('/'))
// 再写一行、写到一半断了：拿这个文件最后一行，照 cut 留前半截接在后面，没有换行
function tear(file, cut) {
  const good = fs.readFileSync(file)
  assert.equal(good.at(-1), 10, path.basename(file) + ' 平常每一行都带换行')
  const last = good.subarray(good.lastIndexOf(10, good.length - 2) + 1, good.length - 1)
  const half = cut(last)
  if (!half) return null
  fs.appendFileSync(file, half)
  return { good, lines: good.toString('utf8').split('\n').filter((l) => l.trim()).length }
}
const CUTS = {
  行中间: (last) => last.subarray(0, last.length >> 1),
  只写了一个字: (last) => last.subarray(0, 1),
  差最后一个括号: (last) => last.subarray(0, last.length - 1),
  汉字中间: (last) => { const at = last.findIndex((b, i) => b >= 0xe4 && b <= 0xe9 && last[i + 1] >= 0x80); return at < 0 ? null : last.subarray(0, at + 2) }
}
// 逐行写的文件；墓碑除外（它断了半行，导入真的会拦）
const LINED = [...TEXT.filter((n) => n.endsWith('.jsonl') && n !== 'tombstones.jsonl'), 'prompt-overlay/history.jsonl']

test('末尾断了半行：每一种逐行写的文件都只提醒，说清前面几行都好；导入照样成功；删掉那半行就不再提醒', (t) => {
  const { data, mem, out } = seedAll(t)
  let n = 0
  const pack = () => archive.exportArchive(mem, out, { name: 'p' + (n += 1) }).dir
  const ONLY = '；要注意：文件末尾（见 checks）'
  const told = (r, label, torn) => {
    const item = check(r, TAIL)
    assert.deepEqual([item.ok, item.fatal], [false, false], label)
    for (const { name, lines } of torn) assert.ok(item.detail.includes(name + ' 前面 ' + lines + ' 行都好，最后一行没写完'), label + ' ' + name + '：' + item.detail)
    assert.match(item.detail, /先看更早的备份里这个文件：那里更长，或者有这一行的整行，就是文件被截短了，从那一份找回来，别删，后来撤回过的别带回来；都没有，才是.*没存成.*把那半行删掉.*导入照样能用/, label)
    assert.match(item.detail, /First look at this file in your earlier backups.*do not delete anything.*never saved.*delete that half line/, label)
  }
  // 一个一个断
  for (const name of LINED) {
    const torn = { name, ...tear(fileOf(mem, name), CUTS.行中间) }
    const r = restoreCheck({ from: pack() })
    assert.equal(r.verdict, '可恢复（未提供原数据，未做一致性比对）' + ONLY, name + '：' + brief(r))
    told(r, name, [torn])
    fs.writeFileSync(fileOf(mem, name), torn.good)
  }
  // 一起断，换着地方断
  for (const [how, cut] of Object.entries(CUTS)) {
    const torn = LINED.map((name) => ({ name, ...tear(fileOf(mem, name), cut) })).filter((x) => x.good)
    assert.ok(torn.length > LINED.length / 2, how)
    const pkg = pack()
    const alone = restoreCheck({ from: pkg })
    assert.equal(alone.verdict, '可恢复（未提供原数据，未做一致性比对）' + ONLY, how + '：' + brief(alone))
    told(alone, how, torn)
    const target = path.join(tmp(t), 'mem')
    assert.equal(archive.importArchive(pkg, target).ok, true, how)
    for (const { name } of torn) {
      // 夜间整理的建议是例外：有撤回记录时，说不清抄了谁的行导入会剔掉
      if (name !== 'consolidate-events.jsonl') assert.deepEqual(fs.readFileSync(fileOf(target, name)), fs.readFileSync(fileOf(mem, name)), how + ' ' + name + '，导进来一个字节不差')
    }
    const same = restoreCheck({ from: pkg, data })
    assert.equal(same.verdict, '可恢复，且与原数据一致' + ONLY, how + '：' + brief(same))
    for (const { name, good } of torn) fs.writeFileSync(fileOf(mem, name), good)
    const later = check(restoreCheck({ from: pkg, data }), TAIL).detail
    assert.match(later, /原目录里.*没有这半行.*再打一份备份/, how)
    assert.doesNotMatch(later, /没存成|截短/, how + '：原目录里说不定已经写完了')
    assert.equal(restoreCheck({ from: pack(), data }).verdict, '可恢复，且与原数据一致', how + '：删掉以后')
  }
})

test('末尾断了半行，宿主会先拒读的那几种：说得出，删掉那半行就读得了', (t) => {
  const { mem, out } = seedAll(t)
  const reads = {
    'self-experience.jsonl': [/拒读.*经历（EXPERIENCE_CORRUPT）/, (dir) => exp.loadAll(dir)],
    'seal-events.jsonl': [/拒读.*经历（SEAL_EVENTS_CORRUPT）/, (dir) => exp.loadAll(dir)],
    'fact-events.jsonl': [/拒读.*现行事实（[A-Z_]+）/, (dir) => factKey.currentFacts(dir)]
  }
  for (const [name, [says, read]] of Object.entries(reads)) {
    const file = path.join(mem, name)
    const { good } = tear(file, CUTS.行中间)
    const pkg = archive.exportArchive(mem, out, { name: 'p-' + name }).dir
    const target = path.join(tmp(t), 'mem')
    archive.importArchive(pkg, target)
    assert.throws(() => read(target), undefined, name)
    assert.match(check(restoreCheck({ from: pkg }), TAIL).detail, says, name)
    // 照提示：把最后那半行删掉
    fs.writeFileSync(path.join(target, name), good)
    assert.doesNotThrow(() => read(target), name)
    fs.writeFileSync(file, good)
  }
  // 别的文件断了半行，宿主照常读：不许说会拒读
  tear(path.join(mem, 'autobiography.jsonl'), CUTS.行中间)
  assert.ok(!/拒读/.test(check(restoreCheck({ from: archive.exportArchive(mem, out, { name: 'diary' }).dir }), TAIL).detail))
})

test('末尾断了半行，从命令行走一遍：备份、演练退出 2、导入退出 0；删掉再备份，演练退出 0', (t) => {
  const { data, mem, out } = seedAll(t)
  const whale = (...args) => { const r = spawnSync(process.execPath, [path.join(root, 'packages/core/bin/cli.mjs'), ...args], { encoding: 'utf8' }); return { status: r.status, out: JSON.parse(r.stdout) } }
  const file = path.join(mem, 'autobiography.jsonl')
  const { good } = tear(file, CUTS.行中间)
  const made = whale('backup', '--data', data, '--out', out)
  assert.equal(made.status, 0)
  assert.equal(whale('restore-check', '--from', made.out.dir).status, 2)
  assert.equal(whale('import', '--data', path.join(tmp(t), 'new'), '--from', made.out.dir).status, 0)
  fs.writeFileSync(file, good)
  assert.equal(whale('restore-check', '--from', whale('backup', '--data', data, '--out', out).out.dir).status, 0)
})

test('不是写到一半的，还是按坏了说：夹在中间的、带着换行的、写完以后坏掉的、一片空字节', (t) => {
  const { data, mem, out } = seedAll(t)
  let n = 0
  for (const name of ['autobiography.jsonl', 'later-events.jsonl', 'self-experience.jsonl', 'notes-to-tomorrow.jsonl']) {
    const file = path.join(mem, name)
    const good = fs.readFileSync(file)
    const last = good.subarray(good.lastIndexOf(10, good.length - 2) + 1, good.length - 1)
    const before = good.subarray(0, good.length - last.length - 1)
    const quote = Buffer.from(last)
    quote[last.indexOf('":')] = 0x21   // 头一个键的引号坏成叹号：这一行是写完了的，别的字都在
    const kinds = {
      宿主接着写了一行: Buffer.concat([good, last.subarray(0, last.length >> 1), Buffer.from('\n'), last, Buffer.from('\n')]),
      断的半行带着换行: Buffer.concat([good, last.subarray(0, last.length >> 1), Buffer.from('\n')]),
      最后一行写完了又坏了一个字节: Buffer.concat([before, quote]),
      换行自己坏成了别的字节: Buffer.concat([good.subarray(0, good.length - 1), Buffer.from([0x0b])]),
      后面跟着一片空字节: Buffer.concat([good, Buffer.alloc(40)])
    }
    for (const [how, bytes] of Object.entries(kinds)) {
      fs.writeFileSync(file, bytes)
      const r = restoreCheck({ from: archive.exportArchive(mem, out, { name: 'p' + (n += 1) }).dir })
      assert.equal(r.verdict, '不可恢复', name + ' ' + how + '：' + brief(r))
      if (check(r, '文件内容')) assert.match(check(r, '文件内容').detail, /照样能导入.*can still be imported/, name + ' ' + how + '，坏了几处不等于整份没用')
      assert.equal(check(r, TAIL), undefined, name + ' ' + how + '，不许说成没写完：' + brief(r))
      assert.ok(named(r, name), name + ' ' + how + '：' + brief(r))
    }
    // 只是少了最后的换行，这一行好好的：什么都不用说
    fs.writeFileSync(file, good.subarray(0, good.length - 1))
    const r = restoreCheck({ from: archive.exportArchive(mem, out, { name: 'p' + (n += 1) }).dir, data })
    assert.equal(r.verdict, '可恢复，且与原数据一致', name + '：' + brief(r))
    fs.writeFileSync(file, good)
  }
})

test('墓碑末尾断了半行：导入真的会拦，照旧判不可恢复', (t) => {
  const { mem, out } = seedAll(t)
  tear(path.join(mem, 'tombstones.jsonl'), CUTS.行中间)
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' }).dir
  assert.throws(() => archive.importArchive(pkg, path.join(tmp(t), 'mem')), /tombstones[.]jsonl has 1 bad lines/)
  const r = restoreCheck({ from: pkg })
  assert.equal(r.verdict, '不可恢复', brief(r))
  assert.equal(check(r, TAIL), undefined, brief(r))
  assert.match(check(r, '文件内容').detail, /tombstones[.]jsonl 第 2 行读不成 JSON/)
  assert.doesNotMatch(check(r, '文件内容').detail, /能导入|can still be imported/, '导不进来的不许这么说')
})

test('末尾断了半行、前面又真有坏的：两样分开说，不说「都好」', (t) => {
  const { data, mem, out } = seedAll(t)
  let n = 0
  for (const name of ['autobiography.jsonl', 'later-events.jsonl']) {
    const file = path.join(mem, name)
    const good = fs.readFileSync(file)
    for (const [how, bytes] of [['坏字节', () => { spoil(file); return fs.readFileSync(file) }], ['坏行', () => Buffer.concat([Buffer.from('{"写到一半\n'), good])]]) {
      fs.writeFileSync(file, bytes())
      tear(file, CUTS.行中间)
      const pkg = archive.exportArchive(mem, out, { name: 'p' + (n += 1) }).dir
      const r = restoreCheck({ from: pkg })
      assert.equal(r.verdict, '不可恢复', name + how + '：' + brief(r))
      assert.ok(check(r, TAIL).detail.startsWith(name + ' 最后一行没写完。'), name + how + '：' + brief(r))
      // 原目录里也一样坏的，只提醒；坏的行和没写完的行都要说
      const same = restoreCheck({ from: pkg, data })
      assert.match(same.verdict, /^可恢复，且与原数据一致；要注意：/, name + how + '：' + brief(same))
      assert.ok(same.checks.filter((c) => !c.ok).length >= 2, name + how + '：' + brief(same))
      fs.writeFileSync(file, good)
    }
  }
})

test('宿主会拒读时，是断了的半行惹的还是别处的坏行惹的，不许说混', (t) => {
  const { data, mem, out } = seedAll(t)
  const records = path.join(mem, 'self-experience.jsonl')
  const good = fs.readFileSync(records)
  // 经历断了半行、后记里有一行坏的：拒读的是那半行惹的，坏的后记只是跳过
  const later = path.join(mem, 'later-events.jsonl')
  const notes = fs.readFileSync(later)
  fs.writeFileSync(later, Buffer.concat([Buffer.from('{"写到一半\n'), notes]))
  tear(records, CUTS.行中间)
  const half = restoreCheck({ from: archive.exportArchive(mem, out, { name: 'half' }).dir, data })
  assert.match(check(half, TAIL).detail, /先拒读经历（EXPERIENCE_CORRUPT）：那半行和别处的坏行都要弄好/)
  assert.match(check(half, '正常读取').detail, /later-events[.]jsonl 1 行），宿主读的时候会跳过/)
  // 经历中间也有一行坏的：光删掉半行还是读不了，不许说删了就好
  fs.writeFileSync(later, notes)
  fs.writeFileSync(records, Buffer.concat([Buffer.from('{"写到一半\n'), good]))
  tear(records, CUTS.行中间)
  const both = restoreCheck({ from: archive.exportArchive(mem, out, { name: 'both' }).dir, data })
  assert.doesNotMatch(check(both, TAIL).detail, /拒读/, brief(both))
  assert.match(check(both, '正常读取').detail, /会拒读：经历（EXPERIENCE_CORRUPT）。要先修好那几行/)
})

test('只有半行、前面什么都没有：照样说得清', (t) => {
  const { mem, out } = seedAll(t)
  fs.writeFileSync(path.join(mem, 'notes-to-tomorrow.jsonl'), '{"id":"n1","text":"记得还')
  const r = restoreCheck({ from: archive.exportArchive(mem, out, { name: 'pkg' }).dir })
  assert.match(r.verdict, /^可恢复.*要注意：文件末尾/, brief(r))
  assert.ok(check(r, TAIL).detail.startsWith('notes-to-tomorrow.jsonl 只有半行，没写完。'), brief(r))
  assert.ok(!JSON.stringify(r).includes('记得还'), '不带原文')
})

test('经历文件被截短了，末尾一样是断了半行：事件还指着后面那些经历，不能说「没存成」', (t) => {
  const { data, mem, out } = layout(t)
  const ids = ['灯塔的潮汐表抄完了', '下雨，在窗边把信写完', '在河边看见一只白鹭'].map((text) => exp.addExperience(mem, { text }).id)
  recallEvents.append(mem, { id: ids[2], query: '白鹭', chatKey: OWNER })
  const file = path.join(mem, 'self-experience.jsonl')
  const good = fs.readFileSync(file)
  fs.writeFileSync(file, good.subarray(0, good.indexOf(10) + 40))   // 第 2 条断在中间，第 3 条整个没了
  const pkg = archive.exportArchive(mem, out, { name: 'cut' }).dir
  const r = restoreCheck({ from: pkg })
  assert.equal(r.verdict, '不可恢复', brief(r))
  assert.match(check(r, TAIL).detail, /截短/)
  assert.match(check(r, TAIL).detail, /更早的备份/)
  assert.ok(!/没存成/.test(check(r, TAIL).detail), brief(r))
  assert.match(restoreCheck({ from: pkg, data }).verdict, /^可恢复，且与原数据一致；要注意：.*文件末尾/)
})

test('经历文件末尾断了半行，事件指着的经历都在、或者是撤回过的：不说被截短', (t) => {
  const { mem, out } = layout(t)
  const [a, gone] = ['灯塔的潮汐表抄完了', '这一条后来撤回'].map((text) => exp.addExperience(mem, { text }).id)
  recallEvents.append(mem, { id: a, query: '灯塔', chatKey: OWNER })
  eraseExperience(mem, { id: gone, reason: '不要了', actor: 'self' })
  recallEvents.append(mem, { id: gone, query: '撤回以后又记了一笔', chatKey: OWNER })
  tear(path.join(mem, 'self-experience.jsonl'), CUTS.行中间)
  const r = restoreCheck({ from: archive.exportArchive(mem, out, { name: 'pkg' }).dir })
  assert.match(r.verdict, /^可恢复.*要注意：文件末尾/, brief(r))
  assert.match(check(r, TAIL).detail, /^self-experience[.]jsonl 前面 1 行都好，最后一行没写完。先看更早的备份里这个文件.*没存成/)
})

test('导入按墓碑剔行：剩下的经历和后记保留坏字节，演练仍能定位', (t) => {
  const { mem, out } = seedAll(t)
  // 备份里还有一条撤回过的（被别的工具恢复回来过）：恢复时会剔，经历文件整份重写
  const row = JSON.stringify({ id: 'exp_back', at: '2026-12-20T00:00:00.000Z', day: '2026-12-20', then: { text: '又回来了的一条' }, author: 'self', source: 'own-time' })
  fs.appendFileSync(path.join(mem, 'self-experience.jsonl'), row + '\n')
  fs.appendFileSync(path.join(mem, 'tombstones.jsonl'), line({ v: 1, id: 'exp_back', at: '2026-12-21T00:00:00.000Z', reason: '不要了', actor: 'self', hash: crypto.createHash('sha256').update(row).digest('hex') }))
  const records = path.join(mem, 'self-experience.jsonl')
  spoil(records)
  const kept = fs.readFileSync(records)
  const later = path.join(mem, 'later-events.jsonl')
  spoil(later)
  const note = fs.readFileSync(later).subarray(0, -1)
  const gone = { id: 'exp_back', at: '2026-12-21T00:00:00.000Z', day: '2026-12-21', thought: '应该一并剔掉' }
  fs.writeFileSync(later, Buffer.concat([Buffer.from(JSON.stringify(gone) + '\r\n'), note]))
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' }).dir
  const target = path.join(tmp(t), 'mem')
  const { purged } = archive.importArchive(pkg, target)
  assert.equal(purged['self-experience.jsonl'], 1)
  assert.equal(purged['later-events.jsonl'], 1)
  const restored = fs.readFileSync(path.join(target, 'self-experience.jsonl'))
  assert.ok(restored.includes(0xff), '经历里的坏字节不应变成 �')
  assert.deepEqual(restored, kept.subarray(0, kept.indexOf(row)))
  assert.deepEqual(fs.readFileSync(path.join(target, 'later-events.jsonl')), note)
  const r = restoreCheck({ from: pkg })
  assert.equal(r.verdict, '不可恢复', brief(r))
  assert.match(check(r, '文件内容').detail, /self-experience[.]jsonl 第 1 行有坏字节/)
  assert.match(check(r, '文件内容').detail, /later-events[.]jsonl 第 2 行有坏字节/)
})

test('好的备份不许误报：换行、BOM、少见的字、你自己放的文件、空目录', (t) => {
  const { data, mem, out } = layout(t)
  const empty = backup({ data, out })
  assert.equal(restoreCheck({ from: empty.dir, data }).ok, true, brief(restoreCheck({ from: empty.dir, data })))
  exp.addExperience(mem, { text: '本来就写着 � 的一句，还有 🐳、\u2028 和 \u0000 这样的字符' })
  const records = path.join(mem, 'self-experience.jsonl')
  fs.writeFileSync(records, fs.readFileSync(records, 'utf8').replaceAll('\n', '\r\n') + '\r\n', 'utf8')
  fs.writeFileSync(path.join(mem, 'autobiography.jsonl'), '\uFEFF' + line({ day: '2026-12-21', event: '别的程序写的，带 BOM' }) + '\n\r\n' + JSON.stringify({ day: '2026-12-22', event: '最后一行没有换行' }), 'utf8')
  fs.writeFileSync(path.join(mem, 'my-notes.txt'), Buffer.from([0xc4, 0xe3, 0xba, 0xc3]))          // GBK 的「你好」
  fs.writeFileSync(path.join(mem, 'my.jsonl'), Buffer.from([0xff, 0x0a]))
  fs.writeFileSync(path.join(mem, 'seal-events.jsonl.backup-2026-12-20T00-00-00-000Z-12'), '{"写到一半\n')
  fs.mkdirSync(path.join(mem, 'prompt-overlay', 'versions'), { recursive: true })
  const pkg = backup({ data, out })
  for (const r of [restoreCheck({ from: pkg.dir }), restoreCheck({ from: pkg.dir, data })]) {
    assert.equal(r.ok, true, brief(r))
    assert.ok(!/没法核|要注意/.test(r.verdict), r.verdict)
  }
})

test('存成 CRLF 的日记、留言、抽屉不说成坏的；里面真坏了一个字节，照样说得出第几行', (t) => {
  const { data, mem, out } = seedAll(t)
  for (const name of LINED) {
    const file = fileOf(mem, name)
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replaceAll('\n', '\r\n'), 'utf8')
  }
  const good = restoreCheck({ from: backup({ data, out }).dir, data })
  assert.equal(good.verdict, '可恢复，且与原数据一致', brief(good))
  spoil(path.join(mem, 'autobiography.jsonl'))
  const bad = restoreCheck({ from: backup({ data, out }).dir })
  assert.equal(bad.verdict, '不可恢复', brief(bad))
  assert.match(check(bad, '文件内容').detail, /^autobiography[.]jsonl 第 1 行有坏字节/)
})

test('演练用的临时目录里有全部正文：不管结论是什么，跑完都要删掉', (t) => {
  const { data, mem, out } = seedAll(t)
  const packs = { 好的: backup({ data, out }).dir }
  const file = path.join(mem, 'autobiography.jsonl')
  const { good } = tear(file, CUTS.行中间)
  packs.末尾断了半行 = backup({ data, out }).dir
  fs.writeFileSync(file, good)
  spoil(file)
  packs.打之前就坏的 = backup({ data, out }).dir
  fs.writeFileSync(file, good)
  fs.appendFileSync(path.join(mem, 'tombstones.jsonl'), '{"写到一半\n')
  packs.导入会拒绝的 = archive.exportArchive(mem, out, { name: 'refused' }).dir
  packs.打好以后坏的 = archive.exportArchive(mem, out, { name: 'spoiled' }).dir
  spoil(path.join(packs.打好以后坏的, 'autobiography.jsonl'))
  for (const [how, from] of Object.entries(packs)) {
    const temp = tmp(t)
    const r = spawnSync(process.execPath, [path.join(root, 'packages/core/bin/cli.mjs'), 'restore-check', '--from', from, '--data', data], { encoding: 'utf8', env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp } })
    assert.ok(JSON.parse(r.stdout).checks.length, how + r.stderr)
    assert.deepEqual(fs.readdirSync(temp, { recursive: true }), [], how)
  }
})

// 用 sqlite 后端时，每写一行先 JSONL、后库。停电那一下，库落了盘，JSONL 不一定：那一行就只在库里是全的
sq('库里有那一行的整行：不说「没存成」，也不叫人删；照文档把整行补回去、重签，就又对得上', async (t) => {
  const { mem, out } = layout(t)
  const a = exp.addExperience(mem, { text: '灯塔的潮汐表抄完了' })
  exp.reviseExperience(mem, { id: a.id, thought: '后来想，那天其实很累' })
  const moved = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8', timeout: 2 * 60 * 1000 })
  assert.equal(moved.status, 0, moved.stdout + moved.stderr)
  exp.addExperience(mem, { text: '下雨，在窗边把信写完' }, { backend: 'sqlite' })
  exp.reviseExperience(mem, { id: a.id, thought: '又想起那天的风' }, { backend: 'sqlite' })
  leaveNote(path.dirname(path.dirname(mem)), '记得还伞')
  let n = 0
  const drill = () => restoreCheck({ from: archive.exportArchive(mem, out, { name: 'p' + (n += 1) }).dir })
  for (const [name, sql] of [
    ['self-experience.jsonl', 'SELECT json FROM records ORDER BY rowid DESC LIMIT 1'],
    ['later-events.jsonl', "SELECT json FROM events WHERE kind = 'later' ORDER BY seq DESC LIMIT 1"]
  ]) {
    const file = path.join(mem, name)
    const good = fs.readFileSync(file)
    const start = good.lastIndexOf(10, good.length - 2) + 1
    for (const size of [1, (good.length - start) >> 1, good.length - start - 2]) {
      fs.writeFileSync(file, good.subarray(0, start + size))
      const r = drill()
      assert.match(r.verdict, /^可恢复.*要注意：.*文件末尾/, name + ' ' + brief(r))
      assert.ok(check(r, TAIL).detail.startsWith(name + ' 最后一行没写完，可 memory.sqlite 里有它的整行'), brief(r))
      assert.doesNotMatch(JSON.stringify(r), /没存成|别处也找不到|把那半行删掉|截短/, name)
    }
    const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'), { readOnly: true })
    const { json } = db.prepare(sql).get()
    db.close()
    fs.writeFileSync(file, Buffer.concat([good.subarray(0, start), Buffer.from(json + '\n')]))
    assert.deepEqual(fs.readFileSync(file), good, '补回去的和断之前一个字节不差')
    assert.deepEqual(await resignStorage(mem, { write: true }), { ok: true, write: true })
    assert.equal(check(drill(), TAIL), undefined)
  }
  // 反过来：库里也没有（两边都没存成），日记、留言这类库里本来就不收的，说法不变
  for (const name of ['self-experience.jsonl', 'later-events.jsonl', 'notes-to-tomorrow.jsonl']) {
    const { good } = tear(path.join(mem, name), CUTS.行中间)
    const r = drill()
    assert.match(check(r, TAIL).detail, /先看更早的备份里这个文件.*没存成.*把那半行删掉/, name + ' ' + brief(r))
    assert.doesNotMatch(check(r, TAIL).detail, /memory[.]sqlite/, name)
    fs.writeFileSync(path.join(mem, name), good)
  }
})

sq('库里的正文坏一个字节：经历文件是好的，也要点名 memory.sqlite 和那一条', (t) => {
  const { data, mem, out } = layout(t)
  const kept = exp.addExperience(mem, { text: '灯塔的潮汐表抄完了' })
  exp.reviseExperience(mem, { id: kept.id, thought: '后来想，那天其实很累' })
  const moved = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8', timeout: 2 * 60 * 1000 })
  assert.equal(moved.status, 0, moved.stdout + moved.stderr)
  const good = restoreCheck({ from: archive.exportArchive(mem, out, { name: 'good' }).dir })
  assert.equal(check(good, '库里的内容'), undefined, brief(good))
  // 只换一个汉字中间的那个字节，别的不动
  const damage = (table, where) => {
    const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
    const { json } = db.prepare('SELECT CAST(json AS BLOB) AS json FROM ' + table + where).get()
    const bytes = Buffer.from(json)
    const at = bytes.findIndex((b, i) => b >= 0xe4 && b <= 0xe9 && bytes[i + 1] >= 0x80)
    const bad = Buffer.from(bytes)
    bad[at + 1] = 0xff
    db.prepare('UPDATE ' + table + ' SET json = CAST(? AS TEXT)' + where).run(bad)
    db.close()
    return bytes
  }
  const undo = (table, where, bytes) => {
    const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
    db.prepare('UPDATE ' + table + ' SET json = CAST(? AS TEXT)' + where).run(bytes)
    db.close()
  }
  for (const [name, table, where, tells] of [
    ['r', 'records', '', new RegExp('memory[.]sqlite 经历 ' + kept.id + '有坏字节')],
    ['e', 'events', " WHERE kind = 'later'", /memory[.]sqlite later 事件（seq [0-9]+）有坏字节/]
  ]) {
    const bytes = damage(table, where)
    const pkg = archive.exportArchive(mem, out, { name }).dir
    const r = restoreCheck({ from: pkg })
    assert.equal(r.verdict, '不可恢复', brief(r))
    assert.match(check(r, '库里的内容').detail, tells)
    const same = restoreCheck({ from: pkg, data })
    assert.match(same.verdict, /^可恢复，且与原数据一致；要注意：.*库里的内容/, brief(same))
    undo(table, where, bytes)
    assert.equal(restoreCheck({ from: pkg, data }).verdict, '不可恢复', '原目录里的库是好的')
  }
})

// 拿不到 node:sqlite 的 Node（22.5 以下）打的包，库是原样拷的。宿主平时开着的库是 WAL 模式：这样的库就算只读，
// 一打开旁边也会多出 -shm、-wal。在包里开过一次，包就多了清单外的文件，再也校验不过
async function rawBackup(t, spoil = () => { }) {
  const { data, mem, out } = layout(t)
  const kept = exp.addExperience(mem, { text: '灯塔的潮汐表抄完了' })
  sealEvents.decide(mem, { id: exp.addExperience(mem, { text: '这一条收起来' }).id, action: 'seal' })
  const moved = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8', timeout: 2 * 60 * 1000 })
  assert.equal(moved.status, 0, moved.stdout + moved.stderr)
  // 宿主平时就是这样开库的：读过一次，库就是 WAL 模式了
  const backend = await openBackend({ kind: 'sqlite', dir: mem })
  assert.ok((await backend.all()).some((r) => r.id === kept.id))
  await backend.close()
  spoil(mem)
  const cli = path.join(root, 'packages/core/bin/cli.mjs')
  const made = spawnSync(process.execPath, ['--no-experimental-sqlite', cli, 'backup', '--data', data, '--out', out], { encoding: 'utf8' })
  if (/bad option/i.test(made.stderr)) return t.skip('这个 Node 不认 --no-experimental-sqlite')
  const pkg = JSON.parse(made.stdout).dir
  // SQLite 文件头第 18、19 字节：2 就是 WAL
  assert.deepEqual([...fs.readFileSync(path.join(pkg, 'memory.sqlite')).subarray(18, 20)], [2, 2])
  return pkg
}

sq('库原样拷进去的包（WAL 模式）：演练和导入都不许往包里添东西，好的包不能越核越坏', async (t) => {
  const pkg = await rawBackup(t)
  if (!pkg) return
  const before = filesIn(pkg)
  for (const round of [1, 2]) {
    const r = restoreCheck({ from: pkg })
    assert.notEqual(r.verdict, '不可恢复', '第 ' + round + ' 遍演练：' + brief(r))
    assert.equal(archive.importArchive(pkg, path.join(tmp(t), 'mem')).ok, true, '第 ' + round + ' 遍导入')
    assert.deepEqual(filesIn(pkg), before, '第 ' + round + ' 遍以后，包里的文件一个不多')
  }
})

sq('库原样拷进去的包，库和 JSONL 的封存对不上：每次都说同一个原因，包里也不添东西', async (t) => {
  const pkg = await rawBackup(t, (mem) => fs.writeFileSync(path.join(mem, 'seal-events.jsonl'), ''))
  if (!pkg) return
  const before = filesIn(pkg)
  for (const round of [1, 2]) {
    const r = restoreCheck({ from: pkg })
    assert.equal(r.verdict, '不可恢复', '第 ' + round + ' 遍演练：' + brief(r))
    assert.match(check(r, '恢复后能读').detail, /IMPORT_STORAGE_DIVERGED/, '第 ' + round + ' 遍演练：' + brief(r))
    assert.match(check(r, '库能读').detail, /memory[.]sqlite 按 sqlite 后端读不了/, '第 ' + round + ' 遍演练：' + brief(r))
    assert.throws(() => archive.importArchive(pkg, path.join(tmp(t), 'mem')), { code: 'IMPORT_STORAGE_DIVERGED' }, '第 ' + round + ' 遍导入')
    assert.deepEqual(filesIn(pkg), before, '第 ' + round + ' 遍以后，包里的文件一个不多')
  }
})
