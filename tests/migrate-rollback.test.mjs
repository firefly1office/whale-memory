// 迁移的回滚：碰到拿不准的就停下，目录里一个字节都不动。拿不准的有三样：备份不全、后来撤回过、后来又写过；
// 只有「又写过」能用 force 绕过。停下以后照它说的直接再跑，都跑得完。两个迁移一样。全部用临时目录和虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import * as later from '../tools/migrate-later-events.mjs'
import * as recall from '../tools/migrate-recall-events.mjs'

const MAIN = 'self-experience.jsonl', NOTES = 'later-events.jsonl', RECALLS = 'recall-events.jsonl', TOMBS = 'tombstones.jsonl'
const KINDS = { 后记: { ...later, events: NOTES }, 想起: { ...recall, events: RECALLS } }
const at = (n) => '2026-11-' + String(n).padStart(2, '0') + 'T03:00:00.000Z'
const note = (n, thought, extra = {}) => ({ at: at(n), day: at(n).slice(0, 10), thought, reason: '', ...extra })
const memOf = (data) => path.join(data, 'plugin-data', 'biomimetic-memory')
const text = (rows) => rows.map((r) => JSON.stringify(r) + '\n').join('')
const read = (file) => fs.readFileSync(file, 'utf8')
const view = (mem) => Object.fromEntries(exp.loadAll(mem, { includeSealed: true, reason: 'test:rollback' }).map((r) => [r.then.text, [(r.later || []).map((l) => l.thought), r.recalls || 0]]))
// 整棵树（记忆目录和备份）每个文件的字节
const bytes = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.join(e.parentPath || e.path, e.name)).sort().map((f) => [f, fs.readFileSync(f, 'latin1')])

function legacy(t, { events = true } = {}) {
  const data = tmpDir('whale-rollback-')
  t.after(() => safeRemove(data))
  const mem = memOf(data)
  fs.mkdirSync(mem, { recursive: true })
  fs.writeFileSync(path.join(mem, MAIN), text([
    { id: 'exp_a', at: at(1), day: '2026-11-01', then: { text: '灯塔' }, recalls: 2, lastRecalledAt: at(9), later: [note(2, '那天风很大', { feeling: ['平静'] }), { at: at(5), thought: '没写哪一天的' }] },
    { id: 'exp_b', at: at(2), day: '2026-11-02', then: { text: '折纸' }, later: [note(6, '一模一样的两条'), note(6, '一模一样的两条')] },
    { id: 'exp_d', formerId: 'old_d', at: at(4), day: '2026-11-04', then: { text: '有旧 id 的' }, recalls: 1 }
  ]))
  if (events) {
    fs.writeFileSync(path.join(mem, NOTES), text([{ id: 'old_d', ...note(3, '早先写在旧 id 上') }]))
    fs.writeFileSync(path.join(mem, RECALLS), text([{ id: 'exp_b', at: at(3), query: '纸', chatKey: '' }]))
  }
  return { data, mem, before: view(mem) }
}

// 0.46.0 断在半路留下的样子：备份都在，事件文件换好了，经历文件没换，没有回执
function cut(t, data, { migrate, events }) {
  const mem = memOf(data)
  const whole = tmpDir('whale-rollback-whole-')
  t.after(() => safeRemove(whole))
  copyTree(mem, memOf(whole))
  const out = migrate({ dataDir: whole, apply: true, backupDir: path.join(data, 'backups') })
  assert.equal(out.ok, true, JSON.stringify(out))
  fs.copyFileSync(path.join(memOf(whole), events), path.join(mem, events))
  return out.backup
}
const finish = (data, { migrate }) => { const out = migrate({ dataDir: data, apply: true }); assert.equal(out.ok, true, JSON.stringify(out)); return out.backup }

// 停下：错误码对、说了为什么和该怎么办、每个文件逐字节没变。返回那句话
function stops(data, { rollback }, args, code) {
  const before = bytes(data)
  let error = null
  assert.throws(() => { try { rollback({ dataDir: data, ...args }) } catch (e) { error = e; throw e } }, { code }, code)
  assert.match(error.message, /^没有回滚，一个文件都没动。.*直接再跑一次迁移就好.*（Not rolled back, nothing was changed: .*run /, error.message)
  assert.deepEqual(bytes(data), before, '停下的，一个字节都不动')
  return error.message
}

for (const [name, tool] of Object.entries(KINDS)) for (const events of [true, false]) {
  const which = name + '迁移（' + (events ? '原来就有' : '还没有') + '事件文件）'

  test(which + '：跑完了、断在半路，什么都没再写过的，照样回滚，返回值跟 0.46.0 一样；再跑、再回滚都行', (t) => {
    for (const how of ['跑完了', '断在半路']) {
      const { data, mem, before } = legacy(t, { events })
      // 事件文件里早就有的坏行，迁移原样留着，不能当成备份没拷全
      if (events) fs.appendFileSync(path.join(mem, tool.events), '{"id":"exp_a","at":"断在这\n')
      const files = [MAIN, tool.events].map((n) => path.join(mem, n)).filter((f) => fs.existsSync(f)).map((f) => [f, read(f)])
      const backup = how === '跑完了' ? finish(data, tool) : cut(t, data, tool)
      for (const time of [1, 2]) {
        const back = tool.rollback({ dataDir: data, backup })
        assert.deepEqual(Object.keys(back), ['ok', 'restoredEvents', 'movedTo', 'movedExperiencesTo'], how)
        assert.deepEqual([back.ok, back.restoredEvents, Boolean(back.movedTo), Boolean(back.movedExperiencesTo)], [true, events, time === 1, time === 1 && how === '跑完了'], how)
        for (const [f, was] of files) assert.equal(read(f), was)
        assert.deepEqual(view(mem), before)
      }
      finish(data, tool)
      assert.deepEqual(view(mem), before)
    }
  })

  test(which + '：手工删行没有墓碑，照样回滚，数出带回来的，不带原话', (t) => {
    const { data, mem, before } = legacy(t, { events })
    const backup = finish(data, tool)
    const main = path.join(mem, MAIN)
    fs.writeFileSync(main, read(main).split('\n').filter((l) => !l.includes('exp_d')).join('\n'))
    if (events) {
      const file = path.join(mem, tool.events)
      const old = read(backup + '.events')
      fs.writeFileSync(file, read(file).replace(old, ''))
    }
    const back = tool.rollback({ dataDir: data, backup })
    assert.equal(back.ok, true)
    assert.deepEqual(view(mem), before)
    assert.deepEqual(back.onlyInBackup, { experiences: 1, later: Number(events && tool.events === NOTES), recalls: Number(events && tool.events === RECALLS) })
    assert.match(back.warning, /1 条经历.*撤回记录.*1 experience/)
    assert.doesNotMatch(back.warning, /exp_d|old_d|有旧 id 的|早先写在旧 id 上/)
    assert.ok(!back.warning.includes(data))
    const again = tool.rollback({ dataDir: data, backup })
    assert.equal(again.onlyInBackup, undefined)
    assert.equal(again.warning, undefined)
  })

  test(which + '：主文件整个不见了又写了新经历，强制回滚两边都提醒', (t) => {
    const { data, mem } = legacy(t, { events })
    const backup = finish(data, tool)
    fs.writeFileSync(path.join(mem, MAIN), text([{ id: 'exp_z', at: at(1), then: { text: '新的' } }]))
    const back = tool.rollback({ dataDir: data, backup, force: true })
    assert.equal(back.onlyInMoved.experiences, 1)
    assert.equal(back.onlyInBackup.experiences, 3)
    assert.match(back.warning, /^备份里没有的 1 条经历.*3 条经历.*3 experience/)
  })

  test(which + '：旁边没有清单的老备份，什么都没再写过的，照样回滚', (t) => {
    const { data, mem, before } = legacy(t, { events })
    const backup = finish(data, tool)
    fs.rmSync(backup + '.manifest.json')
    const back = tool.rollback({ dataDir: data, backup })
    assert.deepEqual([back.ok, back.restoredEvents], [true, events])
    assert.deepEqual(view(mem), before)
  })

  test(which + '：断在打备份的时候，备份不全，回滚停下，force 也不行；直接再跑就好', (t) => {
    const half = (b) => b.subarray(0, (b.length >> 1) + 3), lines = (b) => b.subarray(0, b.indexOf(10) + 1), zeros = (b) => Buffer.alloc(b.length)
    const flip = (b) => { const out = Buffer.from(b); out[out.indexOf('灯塔')] = 0xff; return out }
    // [经历那份拷成什么样, 事件那份拷成什么样（null 是还没拷）, 清单写了没有]
    const cases = {
      断在一行中间: [half, null, false], '空的（停电）': [() => Buffer.alloc(0), null, false], '全是 0（停电）': [zeros, null, false], 恰好断在行末: [lines, null, false],
      '清单写好了，经历那份没落盘': [zeros, (b) => b, true], '清单写好了，经历那份是空的': [() => Buffer.alloc(0), (b) => b, true], 坏了一个字节: [flip, (b) => b, true],
      ...(events ? { 事件那份还没拷: [(b) => b, null, false], 事件那份断在一行中间: [(b) => b, half, false], '事件那份是空的': [(b) => b, () => Buffer.alloc(0), false], '清单写好了，事件那份没落盘': [(b) => b, zeros, true], '清单写好了，事件那份不见了': [(b) => b, null, true] } : {})
    }
    for (const [how, [main, second, listed]] of Object.entries(cases)) {
      const { data, mem, before } = legacy(t, { events })
      const backup = path.join(data, 'backups', 'self-experience-pre-x-2026-12-20T01-00-00-000.jsonl')
      fs.mkdirSync(path.dirname(backup))
      fs.writeFileSync(backup, main(fs.readFileSync(path.join(mem, MAIN))))
      if (events && second) fs.writeFileSync(backup + '.events', second(fs.readFileSync(path.join(mem, tool.events))))
      if (listed) fs.writeFileSync(backup + '.manifest.json', JSON.stringify({ hadEvents: events, eventsBackup: events ? backup + '.events' : '' }) + '\n')
      for (const force of [false, true]) assert.match(stops(data, tool, { backup, force }, 'ROLLBACK_BACKUP_INCOMPLETE'), /备份不全.*多半断在打备份的时候.*the backup is incomplete/, how)
      finish(data, tool)
      assert.deepEqual(view(mem), before, how)
    }
  })

  test(which + '：后来撤回过，或者撤回记录读不全，回滚停下，force 也不行；直接再跑，撤回过的不回来', (t) => {
    const hash = (line) => createHash('sha256').update(line).digest('hex')
    const mark = (id, line) => JSON.stringify({ v: 1, id, at: at(20), reason: '不想留', actor: 'self', hash: hash(line) }) + '\n'
    const erase = (mem, id) => assert.equal(eraseExperience(mem, { id, reason: '不想留', actor: 'self' }).ok, true)
    // 0.26.0 按旧 id 撤回的：墓碑里只有旧 id。拿掉那一行和它的事件，添一块墓碑
    const byHand = (mem, id, tomb) => {
      const rows = read(path.join(mem, MAIN)).trim().split('\n')
      fs.writeFileSync(path.join(mem, MAIN), rows.filter((l) => JSON.parse(l).id !== id).join('\n') + '\n')
      for (const n of [NOTES, RECALLS].map((x) => path.join(mem, x)).filter((f) => fs.existsSync(f))) fs.writeFileSync(n, read(n).split('\n').filter((l) => l && ![id, tomb].includes(JSON.parse(l).id)).map((l) => l + '\n').join(''))
      fs.appendFileSync(path.join(mem, TOMBS), mark(tomb, rows.find((l) => JSON.parse(l).id === id)))
    }
    const other = (mem, spoil) => { erase(mem, exp.addExperience(mem, { text: '不相干的一条' }).id); const f = path.join(mem, TOMBS); fs.writeFileSync(f, spoil(fs.readFileSync(f))) }
    const cases = {
      ...(events ? { '早就撤回过、只剩事件的，后来清掉了': [(mem) => { const f = path.join(mem, tool.events); fs.writeFileSync(f, read(f).split('\n').filter((l) => !l.includes('exp_走了')).join('\n')) }, ''] } : {}),
      按现在的id: [(mem) => erase(mem, 'exp_a'), '灯塔'], 按旧id: [(mem) => byHand(mem, 'exp_d', 'old_d'), '有旧 id 的'], 只有哈希对得上: [(mem) => byHand(mem, 'exp_a', 'exp_认不得'), '灯塔'],
      '撤到一半，墓碑写了、行还在': [(mem) => fs.writeFileSync(path.join(mem, TOMBS), mark('exp_a', '别的')), ''], 只有旧id对得上: [(mem) => fs.writeFileSync(path.join(mem, TOMBS), mark('old_d', '别的')), ''],
      撤回记录断了半行: [(mem) => other(mem, (b) => Buffer.concat([b, b.subarray(0, 60)])), ''], 撤回记录坏了一行: [(mem) => other(mem, (b) => Buffer.concat([Buffer.from('{"v":1,\n'), b])), ''],
      撤回记录坏了一个字节: [(mem) => other(mem, (b) => { b[b.indexOf('"id":"') + 8] = 0xff; return b }), ''], 撤回记录的哈希不合格: [(mem) => other(mem, (b) => Buffer.from(b.toString().replace(/"hash":"./, '"hash":"z'))), '']
    }
    for (const [how, [withdraw, gone]] of Object.entries(cases)) for (const when of ['跑完了', '断在半路']) {
      const { data, mem } = legacy(t, { events })
      if (how.startsWith('早就')) {
        fs.appendFileSync(path.join(mem, tool.events), text([{ id: 'exp_走了', ...note(3, '撤回过的后记'), query: '撤回过的' }]))
        fs.writeFileSync(path.join(mem, TOMBS), mark('exp_走了', '早就没了的那行'))
      }
      const backup = when === '跑完了' ? finish(data, tool) : cut(t, data, tool)
      withdraw(mem)
      const said = [false, true].map((force) => stops(data, tool, { backup, force }, 'ROLLBACK_WITHDRAWN'))
      assert.match(said[0], how.startsWith('撤回记录') ? /tombstones[.]jsonl 有 1 行读不出来/ : /备份里还有撤回过的原文/, how)
      assert.equal(said[1], said[0])
      finish(data, tool)
      if (gone) assert.equal(read(path.join(mem, MAIN)).includes(gone), false, how + when)
    }
    // 跟备份里的都不相干：迁移以后写的、撤掉了，照样回滚
    const { data, mem, before } = legacy(t, { events })
    const backup = finish(data, tool)
    other(mem, (b) => b)
    assert.equal(tool.rollback({ dataDir: data, backup }).ok, true)
    assert.deepEqual(view(mem), before)
  })

  test(which + '：后来又写过，回滚停下，说几条、在哪；真要回去加 force，挪到旁边、照样说；再回滚一次不多话', (t) => {
    const mine = name === '后记'
    const cases = {
      写了一条经历: [(mem) => exp.addExperience(mem, { text: '后来写的' }), [1, 0, 0], [MAIN]],
      '给旧经历写了后记、想起一次': [(mem) => { exp.reviseExperience(mem, { id: 'exp_b', thought: '后来写的' }); exp.markRecalled(mem, 'exp_b', { query: '海' }) }, mine ? [0, 1, 0] : [0, 0, 1], [tool.events]],
      都写了: [(mem) => { const { id } = exp.addExperience(mem, { text: '后来写的' }); exp.reviseExperience(mem, { id, thought: '后来写的' }); exp.markRecalled(mem, id, { query: '海' }) }, mine ? [1, 1, 0] : [1, 0, 1], [MAIN, tool.events]],
      旧版本把原来那行改过: [(mem) => { const f = path.join(mem, MAIN); fs.writeFileSync(f, read(f).replace('"折纸"}', '"折纸"},"sealed":{"at":"' + at(15) + '"}')) }, [1, 0, 0], [MAIN]],
      写到一半断了: [(mem) => fs.appendFileSync(path.join(mem, MAIN), '{"id":"exp_z","at":'), [0, 0, 0], [MAIN]],
      事件写到一半断了: [(mem) => fs.appendFileSync(path.join(mem, tool.events), '{"id":"exp_a","at":'), [0, 0, 0], [tool.events]]
    }
    for (const [how, [write, counts, files]] of Object.entries(cases)) for (const when of ['跑完了', '断在半路']) {
      const { data, mem, before } = legacy(t, { events })
      const backup = when === '跑完了' ? finish(data, tool) : cut(t, data, tool)
      write(mem)
      const said = [' 条经历', ' 条后记', ' 条想起'].map((x, i) => counts[i] && counts[i] + x).filter(Boolean).join('、') || '1 行读不出来的'
      assert.ok(stops(data, tool, { backup }, 'ROLLBACK_NEWER_WRITES').includes('现用的比备份多出 ' + said + '（在 ' + files.join('、') + '）'), how)
      // 没有清单的老备份，分不清是没拷全还是后来写的：不让 force
      fs.renameSync(backup + '.manifest.json', backup + '.收起来')
      stops(data, tool, { backup, force: true }, 'ROLLBACK_BACKUP_INCOMPLETE')
      fs.renameSync(backup + '.收起来', backup + '.manifest.json')

      const now = Object.fromEntries([MAIN, tool.events].map((n) => [n, read(path.join(mem, n))]))
      const back = tool.rollback({ dataDir: data, backup, force: true })
      const moved = [[MAIN, back.movedExperiencesTo], [tool.events, back.movedTo]].filter(([n]) => files.includes(n))
      for (const [n, aside] of moved) assert.equal(read(aside), now[n], '挪开的那份一个字节不差')
      const names = moved.map(([, aside]) => path.basename(aside))
      assert.deepEqual([back.ok, back.onlyInMoved], [true, { experiences: counts[0], later: counts[1], recalls: counts[2], files: names }], how)
      assert.ok(back.warning.startsWith('备份里没有的 ' + said + '（在 ' + names.join('、') + '），现在只在挪开的文件里，读不到。'), back.warning)
      if (!(how.startsWith('给旧经历') || how === '都写了')) assert.deepEqual(view(mem), before, how)
      assert.deepEqual(Object.keys(tool.rollback({ dataDir: data, backup })), ['ok', 'restoredEvents', 'movedTo', 'movedExperiencesTo'])
    }
  })
}

test('写过两行一模一样的，只删掉一行：回滚数得出带回来一行', (t) => {
  for (const [tool, name, line] of [[KINDS.后记, 'later', { id: 'exp_a', ...note(3, '同一句') }], [KINDS.想起, 'recalls', { id: 'exp_b', at: at(4), query: '同一句', chatKey: '' }]]) {
    const { data, mem } = legacy(t)
    const file = path.join(mem, tool.events)
    fs.appendFileSync(file, text([line, line]))
    const backup = finish(data, tool)
    const rows = read(file).split('\n')
    rows.splice(rows.findIndex((l) => l.includes('同一句')), 1)
    fs.writeFileSync(file, rows.join('\n'))
    const back = tool.rollback({ dataDir: data, backup })
    assert.deepEqual(back.onlyInBackup, { experiences: 0, later: 0, recalls: 0, [name]: 1 })
  }
})

test('两个迁移都跑过：先退后跑的那个，再退先跑的，回到原样；后记先跑、想起后跑的，直接退后记也行；反过来停下，免得后记成了两份', (t) => {
  for (const [first, second, straight] of [[later, recall, true], [recall, later, false]]) {
    const { data, mem, before } = legacy(t)
    const [one, two] = [first, second].map((tool) => finish(data, tool))
    const was = read(one)
    if (straight) assert.equal(first.rollback({ dataDir: data, backup: one }).ok, true)
    else {
      assert.match(stops(data, first, { backup: one }, 'ROLLBACK_NEWER_WRITES'), /两个迁移都跑过的，先退后跑的那个，别加 force.*roll back the later one first/)
      for (const [tool, backup] of [[second, two], [first, one]]) assert.equal(tool.rollback({ dataDir: data, backup }).ok, true)
    }
    assert.equal(read(path.join(mem, MAIN)), was)
    assert.deepEqual(view(mem), before)
  }
})

test('不回滚、直接重跑：认不出是不是同一条的多留一份，说得出几条、是哪几条，不带原话；认得出的不报', (t) => {
  const { data, mem } = legacy(t)
  cut(t, data, KINDS.后记)
  // 断了以后行里又多出来的一条：事件文件里没有，不该一起报
  const main = path.join(mem, MAIN)
  fs.writeFileSync(main, text(read(main).trim().split('\n').map((s) => JSON.parse(s)).map((r) => r.id === 'exp_d' ? { ...r, later: [note(8, '还没写进去的')] } : r)))
  const plain = { ...view(mem), ...Object.fromEntries(Object.entries(legacy(t).before).filter(([k]) => k !== '有旧 id 的')) }
  const out = later.migrate({ dataDir: data, apply: true })
  assert.deepEqual([out.ok, out.eventsCreated, out.eventsMatched], [true, 5, 0])
  assert.deepEqual(out.unsure, [{ id: 'exp_a', at: at(2), extra: 1 }, { id: 'exp_a', at: at(5), extra: 1 }, { id: 'exp_b', at: at(6), extra: 2 }])
  assert.match(out.warning, /^有 4 条后记认不出是不是同一条，多留了一份，没有删.*4 later note\(s\) were kept twice/)
  assert.equal(JSON.stringify(out).includes('风很大'), false)
  assert.deepEqual(view(mem)['折纸'][0].length, 4, '一条没删')
  // 照它说的，把一模一样的行删到该有的份数
  const file = path.join(mem, NOTES), seen = new Map()
  fs.writeFileSync(file, read(file).split('\n').filter((line) => { const n = (seen.get(line) || 0) + 1; seen.set(line, n); return n <= (line.includes('一模一样') ? 2 : 1) }).join('\n'))
  assert.deepEqual(view(mem), plain)

  const clean = legacy(t)
  const fine = later.migrate({ dataDir: clean.data, apply: true })
  assert.deepEqual([fine.ok, 'unsure' in fine, 'warning' in fine], [true, false, false])
})
