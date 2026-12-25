// 迁移断在半路 → 宿主接着用 → 回滚：断了以后新写的只在挪开的文件里。回执要数得出来，一条命令接得回来，一条不多一条不少。
// 全部用临时目录和虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import * as later from '../tools/migrate-later-events.mjs'
import * as recall from '../tools/migrate-recall-events.mjs'
import { recover } from '../tools/recover-rolled-back.mjs'

const tool = fileURLToPath(new URL('../tools/recover-rolled-back.mjs', import.meta.url))
const MAIN = 'self-experience.jsonl', NOTES = 'later-events.jsonl', RECALLS = 'recall-events.jsonl'
const at = (n) => '2026-11-' + String(n).padStart(2, '0') + 'T03:00:00.000Z'
const note = (n, thought, extra = {}) => ({ at: at(n), day: at(n).slice(0, 10), thought, reason: '', ...extra })
const memOf = (data) => path.join(data, 'plugin-data', 'biomimetic-memory')
const put = (mem, name, rows) => fs.writeFileSync(path.join(mem, name), rows.map((r) => JSON.stringify(r) + '\n').join(''))
const view = (mem) => Object.fromEntries(exp.loadAll(mem, { includeSealed: true, reason: 'test:rolled-back' }).map((r) => [r.then.text, [(r.later || []).map((l) => l.thought), r.recalls || 0]]))
const bytes = (mem) => fs.readdirSync(mem).sort().map((n) => [n, fs.readFileSync(path.join(mem, n), 'latin1')])

function legacy(t, { events = true } = {}) {
  const data = tmpDir('whale-moved-')
  t.after(() => safeRemove(data))
  const mem = memOf(data)
  fs.mkdirSync(mem, { recursive: true })
  put(mem, MAIN, [
    { id: 'exp_a', at: at(1), day: '2026-11-01', then: { text: '灯塔' }, recalls: 2, lastRecalledAt: at(9), later: [note(2, '那天风很大', { feeling: ['平静'] }), { at: at(5), thought: '没写哪一天的' }] },
    { id: 'exp_b', at: at(2), day: '2026-11-02', then: { text: '折纸' }, later: [note(6, '一模一样的两条'), note(6, '一模一样的两条')] },
    { id: 'exp_d', formerId: 'old_d', at: at(4), day: '2026-11-04', then: { text: '有旧 id 的' }, recalls: 1 }
  ])
  if (events) put(mem, NOTES, [{ id: 'old_d', ...note(3, '早先写在旧 id 上') }])
  return { data, mem }
}

// 0.46.0 断在半路留下的样子：备份都在，事件文件换好了，经历文件没换，没有回执
function cut(t, data, which, name) {
  const mem = memOf(data)
  const whole = tmpDir('whale-moved-whole-')
  t.after(() => safeRemove(whole))
  fs.mkdirSync(memOf(whole), { recursive: true })
  for (const n of fs.readdirSync(mem)) fs.copyFileSync(path.join(mem, n), path.join(memOf(whole), n))
  const out = which.migrate({ dataDir: whole, apply: true, backupDir: path.join(data, 'backups') })
  assert.equal(out.ok, true, JSON.stringify(out))
  fs.copyFileSync(path.join(memOf(whole), name), path.join(mem, name))
  return out.backup
}
const cli = (...args) => { const r = spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8', timeout: 60000 }); return { status: r.status, out: r.stdout, err: r.stderr } }

for (const events of [true, false]) test('后记迁移断过、接着用了几天再回滚（' + (events ? '原来就有' : '还没有') + '事件文件）：回执数得出新写的，一条命令接回来，重跑以后正好一份', (t) => {
  const { data, mem } = legacy(t, { events })
  const before = view(mem)
  const backup = cut(t, data, later, NOTES)
  const fresh = exp.addExperience(mem, { text: '断了以后写的一条' })
  exp.reviseExperience(mem, { id: fresh.id, thought: '挂在新经历上的后记' })
  exp.reviseExperience(mem, { id: 'exp_b', thought: '断了以后写的后记' })
  exp.markRecalled(mem, fresh.id, { query: '海' })

  const back = later.rollback({ dataDir: data, backup })
  const names = [back.movedExperiencesTo, back.movedTo].map((f) => path.basename(f))
  assert.deepEqual([back.ok, back.onlyInMoved], [true, { experiences: 1, later: 2, recalls: 0, files: names }])
  assert.ok(back.warning.startsWith('迁移开始以后写的 1 条经历、2 条后记，现在只在挪开的文件里，读不到：' + names.join('、')), back.warning)
  assert.match(back.warning, /recover-rolled-back[.]mjs --data <数据根目录> --apply.*1 experience\(s\), 2 later note\(s\) written after/)
  assert.deepEqual(view(mem), before, '这时读到的只有迁移前的')
  // 再回滚一次，什么都不用挪，可那几条还是读不到：照样说
  assert.deepEqual(later.rollback({ dataDir: data, backup }), { ...back, movedTo: '', movedExperiencesTo: '' })

  const still = bytes(mem)
  const dry = cli('--data', data)
  assert.deepEqual([dry.status, JSON.parse(dry.out)], [0, { ok: true, dryRun: true, experiences: 1, later: 2, recalls: 0, files: names }], dry.err)
  assert.deepEqual(bytes(mem), still, '不加 --apply 一个字节不动')
  const done = cli('--data', data, '--apply')
  assert.deepEqual([done.status, JSON.parse(done.out).dryRun], [0, false], done.err)
  const want = { ...before, 折纸: [[...before['折纸'][0], '断了以后写的后记'], 0], 断了以后写的一条: [['挂在新经历上的后记'], 1] }
  assert.deepEqual(view(mem), want)
  const kept = Object.fromEntries(still)
  for (const n of names) assert.equal(fs.readFileSync(path.join(mem, n), 'latin1'), kept[n], '挪开的文件不动')

  const again = later.migrate({ dataDir: data, apply: true })
  assert.deepEqual([again.ok, again.eventsCreated, again.unsure], [true, 4, undefined], JSON.stringify(again))
  assert.deepEqual(view(mem), want, '重跑迁移以后还是正好一份')
  const settled = bytes(mem)
  assert.deepEqual(recover({ dataDir: data, apply: true }), { ok: true, dryRun: false, experiences: 0, later: 0, recalls: 0, files: [] })
  assert.deepEqual(bytes(mem), settled, '接过的不再接')
})

test('想起迁移回滚以后：新的想起数得出来；行里还留着次数的先等着，迁移跑完再接，次数对得上', (t) => {
  const { data, mem } = legacy(t)
  const backup = cut(t, data, recall, RECALLS)
  exp.markRecalled(mem, 'exp_a', { query: '海' })
  exp.markRecalled(mem, 'exp_b', { query: '纸' })
  const want = view(mem)
  assert.deepEqual([want['灯塔'][1], want['折纸'][1]], [3, 1])
  const back = recall.rollback({ dataDir: data, backup })
  assert.deepEqual(back.onlyInMoved, { experiences: 0, later: 0, recalls: 2, files: [path.basename(back.movedTo)] })
  assert.match(back.warning, /^迁移开始以后写的 2 条想起，/)
  const first = recover({ dataDir: data, apply: true })
  assert.deepEqual([first.recalls, first.recallsWaiting], [1, 1])
  assert.match(first.note, /1 条想起要等一等.*migrate-recall-events.*must wait/)
  assert.deepEqual([view(mem)['灯塔'][1], view(mem)['折纸'][1]], [2, 1], '行里那个 2 没有被挡掉')
  assert.equal(recall.migrate({ dataDir: data, apply: true }).ok, true)
  const second = recover({ dataDir: data, apply: true })
  assert.deepEqual([second.recalls, second.recallsWaiting], [1, undefined])
  assert.deepEqual(view(mem), want)
})

test('没有新写过东西的，回滚不多话；撤回过的不算、也接不回来；现用文件末尾缺换行也接得对', (t) => {
  const { data, mem } = legacy(t)
  const res = later.migrate({ dataDir: data, apply: true })
  const quiet = later.rollback({ dataDir: data, backup: res.backup })
  assert.deepEqual([quiet.onlyInMoved, quiet.warning], [{ experiences: 0, later: 0, recalls: 0 }, undefined])

  const redo = later.migrate({ dataDir: data, apply: true })
  const [gone, kept] = ['后来撤回的', '留下的'].map((text) => exp.addExperience(mem, { text }))
  for (const { id } of [gone, kept]) exp.reviseExperience(mem, { id, thought: '各有一条后记' })
  assert.equal(later.rollback({ dataDir: data, backup: redo.backup }).onlyInMoved.experiences, 2)
  const main = path.join(mem, MAIN)
  fs.writeFileSync(main, fs.readFileSync(main, 'utf8').trimEnd())
  assert.equal(recover({ dataDir: data, apply: true }).experiences, 2)
  assert.deepEqual([view(mem)['后来撤回的'], view(mem)['留下的']], [[['各有一条后记'], 0], [['各有一条后记'], 0]])
  assert.equal(eraseExperience(mem, { id: gone.id, reason: '不想留', actor: 'self' }).ok, true)
  const after = bytes(mem)
  assert.deepEqual(recover({ dataDir: data, apply: true }), { ok: true, dryRun: false, experiences: 0, later: 0, recalls: 0, files: [] })
  assert.deepEqual(bytes(mem), after)
  assert.equal(JSON.stringify(view(mem)).includes('后来撤回的'), false)
})

test('挪开的文件读不成：回滚照样算做成，说没数清；接的那条命令停下，什么都不写', (t) => {
  const { data, mem } = legacy(t)
  const res = later.migrate({ dataDir: data, apply: true })
  exp.addExperience(mem, { text: '迁移以后写的' })
  fs.appendFileSync(path.join(mem, MAIN), Buffer.from([0x22, 0xff, 0x22, 0x0a]))
  const back = later.rollback({ dataDir: data, backup: res.backup })
  assert.deepEqual([back.ok, back.onlyInMoved], [true, null])
  assert.match(back.warning, /没数清.*NOT_UTF8.*自己核对.*could not be checked/)
  const before = bytes(mem)
  const r = cli('--data', data, '--apply')
  assert.equal(r.status, 1)
  assert.match(r.err, /rolled-back-.*不是 UTF-8/)
  assert.deepEqual(bytes(mem), before)
})

test('命令用法：不给 --data、开关写错退出 2；目录不在退出 1，不替人建', (t) => {
  const { data, mem } = legacy(t)
  const before = bytes(mem)
  for (const args of [[], ['--data', data, '--aply'], ['--data', data, '--apply', '--dry-run']]) assert.equal(cli(...args).status, 2, args.join(' '))
  const nowhere = path.join(data, '没有这里')
  assert.equal(cli('--data', nowhere, '--apply').status, 1)
  assert.equal(fs.existsSync(nowhere), false)
  assert.match(cli('--help').out, /^用法：node tools\/recover-rolled-back[.]mjs[^]*Usage: node tools/)
  assert.deepEqual(bytes(mem), before)
})

test('不回滚、直接重跑：认不出是不是同一条的多留一份，说得出几条、是哪几条，不带原话；认得出的不报', (t) => {
  const { data, mem } = legacy(t)
  cut(t, data, later, NOTES)
  // 断了以后行里又多出来的一条：事件文件里没有，不该一起报
  const main = path.join(mem, MAIN)
  put(mem, MAIN, fs.readFileSync(main, 'utf8').trim().split('\n').map((s) => JSON.parse(s)).map((r) => r.id === 'exp_d' ? { ...r, later: [note(8, '还没写进去的')] } : r))
  const plain = { ...view(mem), ...Object.fromEntries(Object.entries(view(legacy(t).mem)).filter(([k]) => k !== '有旧 id 的')) }
  const out = later.migrate({ dataDir: data, apply: true })
  assert.deepEqual([out.ok, out.eventsCreated, out.eventsMatched], [true, 5, 0])
  assert.deepEqual(out.unsure, [{ id: 'exp_a', at: at(2), extra: 1 }, { id: 'exp_a', at: at(5), extra: 1 }, { id: 'exp_b', at: at(6), extra: 2 }])
  assert.match(out.warning, /^有 4 条后记认不出是不是同一条，多留了一份，没有删.*4 later note\(s\) were kept twice/)
  assert.equal(JSON.stringify(out).includes('风很大'), false)
  assert.deepEqual(view(mem)['折纸'][0].length, 4, '一条没删')
  // 照它说的，把一模一样的行删到该有的份数
  const file = path.join(mem, NOTES), seen = new Map()
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').filter((line) => { const n = (seen.get(line) || 0) + 1; seen.set(line, n); return n <= (line.includes('一模一样') ? 2 : 1) }).join('\n'))
  assert.deepEqual(view(mem), plain)

  const clean = legacy(t)
  const fine = later.migrate({ dataDir: clean.data, apply: true })
  assert.deepEqual([fine.ok, 'unsure' in fine, 'warning' in fine], [true, false, false])
})
