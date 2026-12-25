// 想象的抽屉（0.40）：写下、放下、打开看；三种「坏」；归属不明；经历那一侧的闸；证据那一侧的标签；
// 备份恢复；入口（MCP、serve、CLI）；升级场景。隔离（读路径不打开抽屉）另见 imagined-isolation.test.mjs。
// 设计稿：v1.2（第十节 T1–T14）。只用虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as imagined from '../packages/core/lib/imagined.js'
import * as archive from '../packages/core/lib/archive.js'
import { hybridRank } from '../packages/core/lib/hybrid-recall.js'
import { recallDetail } from '../packages/core/lib/detail-recall.js'
import { readLayers, readRecallLayers } from '../packages/core/lib/memory-layers.js'
import { familyAlias } from '../packages/core/lib/verified-recall.js'
import { recallWithCandidates } from '../packages/core/lib/recall-candidates.js'
import { recallLocal } from '../packages/core/lib/local-recall.js'
import { renderHitsForContext } from '../packages/core/lib/context-budget.js'
import * as unsaid from '../packages/core/lib/unsaid.js'
import http from 'node:http'
import { runDoctor } from '../packages/core/lib/ops/doctor.js'
import { backup } from '../packages/core/lib/ops/backup.js'
import { restoreCheck } from '../packages/core/lib/ops/restore-check.js'
import { buildTools, createServer, parseArgs, IMAGINED_TOOL_DESCRIPTION, IMAGINED_TEST_NOTE, IMAGINED_OFF_DESCRIPTION, withTestNote } from '../packages/core/bin/mcp.mjs'
import { createApp } from '../packages/core/bin/serve.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const CLI = path.join(root, 'packages/core/bin/memory-cli.mjs')
const WHALE = path.join(root, 'packages/core/bin/cli.mjs')
const OWNER = 'local:owner'
const sqlite = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null
const sq = sqlite ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)

function layout(t) {
  const data = tmpDir('whale-imagined-')
  t.after(() => safeRemove(data))
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  return { data, mem }
}
const file = (mem) => imagined.eventsFile(mem)
const raw = (mem) => fs.readFileSync(file(mem), 'utf8')
const lines = (mem) => raw(mem).split('\n').filter(Boolean).map((l) => JSON.parse(l))
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex')
const leave = (mem, text) => imagined.leaveImagined(mem, { chatKey: OWNER, text })

// ── 基本 ────────────────────────────────────────────────────────────────

test('T1 写下、放下、打开看：每一行都带 imagined: true，正文在 imagining 里；list 默认只给还想着的', (t) => {
  const { mem } = layout(t)
  const a = leave(mem, '  想等春天和他一起去看一次海  ')
  assert.equal(a.ok, true)
  assert.equal(a.noop, false)
  assert.match(a.id, /^imag_[a-z0-9]+$/)
  // 统一身份 ② 2.1：新写的回执只给新行的 id / at（不再给 writtenDay）；列表里的日期仍叫 writtenDay
  assert.match(a.at, /^\d{4}-\d{2}-\d{2}T/)
  assert.equal('writtenDay' in a, false)
  const b = leave(mem, '怕那台旧收音机哪天再也修不好')
  assert.notEqual(a.id, b.id)

  const rows = lines(mem)
  assert.deepEqual(rows.map((r) => r.act), ['leave', 'leave'])
  for (const r of rows) {
    assert.equal(r.imagined, true)
    assert.equal(typeof r.imagining.text, 'string')
    assert.equal('text' in r, false, '正文不放顶层：免得长得像旧格式的经历')
  }
  assert.equal(rows[0].imagining.text, '想等春天和他一起去看一次海', '首尾空白去掉，原文不改')

  const open = imagined.listImagined(mem, { chatKey: OWNER })
  assert.equal(open.ok, true)
  assert.equal(open.imagined, true)
  assert.equal(open.note, imagined.NOTE)
  assert.deepEqual(open.items.map((x) => x.text), ['想等春天和他一起去看一次海', '怕那台旧收音机哪天再也修不好'])
  for (const item of open.items) {
    assert.equal(item.imagined, true)
    assert.equal(item.status, 'open')
    assert.equal('day' in item, false, '日期叫 writtenDay，不叫 day')
  }

  // 放下：默认不显示，all 时还在，带放下那天；原文不删
  const gone = imagined.letGoImagined(mem, { chatKey: OWNER, id: b.id })
  assert.deepEqual(gone, { ok: true, id: b.id, at: gone.at, noop: false })
  assert.match(gone.at, /^\d{4}-\d{2}-\d{2}T/)
  assert.deepEqual(imagined.listImagined(mem, { chatKey: OWNER }).items.map((x) => x.id), [a.id])
  const all = imagined.listImagined(mem, { chatKey: OWNER, all: true }).items
  assert.deepEqual(all.map((x) => [x.id, x.status]), [[a.id, 'open'], [b.id, 'letgo']])
  assert.match(all[1].letGoDay, /^\d{4}-\d{2}-\d{2}$/)
  assert.ok(raw(mem).includes('怕那台旧收音机哪天再也修不好'))
  assert.equal(lines(mem).at(-1).act, 'letgo')
  assert.equal('reason' in lines(mem).at(-1), false, '放下不用理由')
})

// 统一身份 ② 2.1：空操作只回 { ok, noop: true }，不再交回存储里原来那条的 id（原名「返回原来那条的 id」）
test('T1 去重：同一句还开着时再写是 noop，不交回原来那条的 id；放下的同一句可以重写；放下两次是 noop', (t) => {
  const { mem } = layout(t)
  const a = leave(mem, '想去看海')
  assert.deepEqual(leave(mem, '想去看海'), { ok: true, noop: true })
  assert.deepEqual(leave(mem, ' 想去看海 '), { ok: true, noop: true })
  assert.equal(lines(mem).length, 1)
  assert.equal(imagined.letGoImagined(mem, { chatKey: OWNER, id: a.id }).noop, false)
  assert.equal(imagined.letGoImagined(mem, { chatKey: OWNER, id: a.id }).noop, true)
  assert.equal(lines(mem).length, 2)
  const again = leave(mem, '想去看海')
  assert.equal(again.noop, false)
  assert.notEqual(again.id, a.id)
})

test('T1 输入不对：空、超长、找不到 id 都返回 ok:false，一个字节不写', (t) => {
  const { mem } = layout(t)
  assert.match(leave(mem, '   ').error, /不能是空的/)
  assert.equal(fs.existsSync(file(mem)), false)
  assert.match(leave(mem, '长'.repeat(imagined.LIMITS.text + 1)).error, /太长/)
  assert.equal(leave(mem, '长'.repeat(imagined.LIMITS.text)).ok, true, '刚好到上限可以')
  const before = raw(mem)
  assert.match(imagined.letGoImagined(mem, { chatKey: OWNER, id: 'imag_nope' }).error, /没有这一条/)
  assert.match(imagined.letGoImagined(mem, { chatKey: OWNER, id: '' }).error, /需要 id/)
  assert.equal(raw(mem), before)
})

test('T1 并发：三个进程同时写同一句，只记一次', async (t) => {
  const { mem } = layout(t)
  fs.mkdirSync(mem, { recursive: true })
  const worker = path.join(mem, '..', 'w.mjs')
  fs.writeFileSync(worker, `import * as m from ${JSON.stringify(new URL('../packages/core/lib/imagined.js', import.meta.url).href)}\nconst r = m.leaveImagined(process.argv[2], { chatKey: 'local:owner', text: '同一句想象' })\nprocess.exit(r.ok ? 0 : 1)\n`)
  await Promise.all([0, 1, 2].map(() => new Promise((resolve, reject) => {
    const c = spawn(process.execPath, [worker, mem], { stdio: 'ignore' })
    c.on('exit', (code) => (code === 0 ? resolve() : reject(new Error('worker ' + code))))
  })))
  assert.equal(lines(mem).length, 1)
})

test('T2 门：群、套了 private: 的群、空 key、认不出的 key 都拒绝；写入的不建文件', (t) => {
  const { mem } = layout(t)
  for (const chatKey of ['group_123', 'group:30003', 'private:group_123#p_ab', '', '   ', 'qq:private:10001', '随便什么', undefined]) {
    assert.match(imagined.leaveImagined(mem, { chatKey, text: '不该写进去' }).error || '', /一对一/, String(chatKey))
    assert.equal(imagined.listImagined(mem, { chatKey }).ok, false, String(chatKey))
    assert.equal(imagined.letGoImagined(mem, { chatKey, id: 'imag_x' }).ok, false, String(chatKey))
  }
  assert.equal(fs.existsSync(mem), false, '被拒的写入连目录都不建')
  for (const chatKey of ['private_10001', 'private:10001', 'local:owner']) assert.equal(imagined.leaveImagined(mem, { chatKey, text: '一对一里可以：' + chatKey }).ok, true, chatKey)
})

// ── 坏的三种（3.3） ─────────────────────────────────────────────────────

test('T3 读不出来：文件是目录时四个函数都抛，不当成空', (t) => {
  const { mem } = layout(t)
  fs.mkdirSync(file(mem), { recursive: true })
  for (const call of [
    () => leave(mem, '一句'),
    () => imagined.listImagined(mem, { chatKey: OWNER }),
    () => imagined.letGoImagined(mem, { chatKey: OWNER, id: 'imag_x' }),
    () => imagined.badLines(mem)
  ]) assert.throws(call, (e) => e.code === 'EVENTS_UNREADABLE')
})

test('T3 读不出来：文件是链接时拒绝读写（整库备份带不走它指向的内容）', (t) => {
  const { data, mem } = layout(t)
  fs.mkdirSync(mem, { recursive: true })
  const target = path.join(data, 'elsewhere.jsonl')
  fs.writeFileSync(target, '')
  try {
    fs.symlinkSync(target, file(mem), 'file')
  } catch (error) {
    t.skip('这台机器不让建文件链接：' + error.code)
    return
  }
  assert.throws(() => leave(mem, '一句'), (e) => e.code === 'DRAWER_NOT_REGULAR_FILE')
  assert.throws(() => imagined.listImagined(mem, { chatKey: OWNER }), (e) => e.code === 'DRAWER_NOT_REGULAR_FILE')
  assert.equal(fs.readFileSync(target, 'utf8'), '', '链接指向的文件一个字节没写')
})

test('T4 行坏、顺序坏：badLines 数到；list 和写入都拒绝，只给个数不给内容；体检报出来', (t) => {
  const { data, mem } = layout(t)
  const a = leave(mem, '合格的一句，秘密暗号甲')
  const good = raw(mem)
  const bad = [
    JSON.stringify({ id: 'imag_nomark1', at: new Date().toISOString(), day: '2026-12-11', act: 'leave', imagining: { text: '缺标记' } }),
    JSON.stringify({ id: 'imag_actbad1', at: new Date().toISOString(), day: '2026-12-11', imagined: true, act: 'again', imagining: { text: '不认得的动作' } }),
    JSON.stringify({ id: a.id, at: new Date().toISOString(), day: '2026-12-11', imagined: true, act: 'leave', imagining: { text: '同一个 id 第二次写下' } }),
    JSON.stringify({ id: 'imag_orphan1', at: new Date().toISOString(), day: '2026-12-11', imagined: true, act: 'letgo' }),
    '{"半行'
  ]
  fs.writeFileSync(file(mem), good + bad.join('\n') + '\n')
  assert.equal(imagined.badLines(mem), 5)
  const before = raw(mem)
  for (const res of [
    imagined.listImagined(mem, { chatKey: OWNER }),
    leave(mem, '再写一句'),
    imagined.letGoImagined(mem, { chatKey: OWNER, id: a.id })
  ]) {
    assert.equal(res.ok, false)
    assert.equal(res.code, 'DRAWER_HAS_BAD_LINES')
    assert.equal(res.bad, 5)
    assert.ok(!JSON.stringify(res).includes('秘密暗号甲'), '结果里不许有任何行的内容')
  }
  assert.equal(raw(mem), before, '有坏行时一个字节都不写')

  // 体检（库、whale-memory doctor、/v1/doctor）报出个数，不给内容
  const report = runDoctor(mem)
  assert.equal(report.ok, false)
  const badCheck = report.checks.find((c) => c.name === '坏行')
  assert.match(badCheck.detail, /imagined-events\.jsonl 5 行认不出来/)
  assert.ok(!JSON.stringify(report).includes('秘密暗号甲'))
  const cli = spawnSync(process.execPath, [WHALE, 'doctor', mem, '--json'], { encoding: 'utf8' })
  assert.match(cli.stdout, /imagined-events\.jsonl 5 行认不出来/)
  assert.ok(!cli.stdout.includes('秘密暗号甲'))
  const app = createApp({ data, mem, owner: false, readonly: false, lang: 'zh', token: 'test-token-' + 'x'.repeat(32) }, { doctor: runDoctor })
  const res = app.handle({ method: 'GET', url: '/v1/doctor', headers: { host: '127.0.0.1:7411', authorization: 'Bearer test-token-' + 'x'.repeat(32) } })
  const payload = res.response ? res.response.body : res.body
  const body = JSON.stringify(payload)
  // 统一身份 ② 2.6：/v1/doctor 经本机授权后也只给固定状态、检查名和条数，不给自由文本 detail。
  // 审23-建议：坏行数以结构化计数给出（文件名 → 行数），这里照旧精确核 5 行。
  assert.equal(payload.report.ok, false)
  assert.deepEqual(payload.report.checks.find((c) => c.name === '坏行'), { name: '坏行', ok: false, badLines: { 'imagined-events.jsonl': 5 } })
  assert.equal(JSON.stringify(payload.report).includes('认不出来'), false, '自由文本 detail 不出门')
  assert.ok(!body.includes('秘密暗号甲'))
  assert.ok(!body.includes(mem), 'HTTP 体检不回显路径')
})

test('T4 体检：只有合法抽屉、还没写经历的新库不算经历丢了；重复放下不算坏', (t) => {
  const { mem } = layout(t)
  const a = leave(mem, '只有一句想象')
  imagined.letGoImagined(mem, { chatKey: OWNER, id: a.id })
  fs.appendFileSync(file(mem), JSON.stringify({ id: a.id, at: new Date().toISOString(), day: '2026-12-11', imagined: true, act: 'letgo' }) + '\n')
  assert.equal(imagined.badLines(mem), 0)
  const report = runDoctor(mem)
  const badCheck = report.checks.find((c) => c.name === '坏行')
  assert.equal(badCheck.ok, true, JSON.stringify(badCheck))
  assert.ok(!JSON.stringify(report.checks).includes('经历主文件'), JSON.stringify(report.checks))
})

test('T5 归属不明：同名文件不是抽屉写的（全是别的格式 / 只有空白）都不往里写；0 字节的空文件可以用', (t) => {
  const { mem } = layout(t)
  fs.mkdirSync(mem, { recursive: true })
  fs.writeFileSync(file(mem), '{"note":"我自己记的别的东西"}\n')
  const foreign = sha(file(mem))
  assert.equal(leave(mem, '一句').code, 'DRAWER_HAS_BAD_LINES')
  assert.equal(sha(file(mem)), foreign)

  fs.writeFileSync(file(mem), '  \n\n  \n')
  const blank = sha(file(mem))
  const res = leave(mem, '一句')
  assert.equal(res.ok, false)
  assert.equal(res.code, 'DRAWER_OWNERSHIP_UNCLEAR')
  assert.equal(imagined.listImagined(mem, { chatKey: OWNER }).code, 'DRAWER_OWNERSHIP_UNCLEAR')
  assert.equal(sha(file(mem)), blank, '一个字节都没写')

  fs.writeFileSync(file(mem), '')
  assert.equal(leave(mem, '一句').ok, true)
})

test('T5b 锁里同一次读取就看到坏行：合法行 + 一行截断的 JSON，再写一句被拒', (t) => {
  const { mem } = layout(t)
  leave(mem, '合法的一句')
  fs.appendFileSync(file(mem), '{"id":"imag_cut","at":"2026-12-11T')
  const before = raw(mem)
  assert.equal(leave(mem, '新的一句').code, 'DRAWER_HAS_BAD_LINES')
  assert.equal(raw(mem), before)
})

// ── 经历那一侧（6.5） ────────────────────────────────────────────────────

const imaginedRow = (text) => JSON.stringify({ id: 'imag_mixed1', at: '2026-12-01T10:00:00.000Z', day: '2026-12-01', imagined: true, act: 'leave', imagining: { text } })
// 旧格式那样把正文放在顶层、又带着标记的一行（拷错地方、或手改出来的）
const imaginedFlat = (text) => JSON.stringify({ id: 'imag_flat1', at: '2026-12-01T10:00:00.000Z', day: '2026-12-01', imagined: true, text })

test('§3.1-5 T9 一行想象原样混进经历文件：默认读取 fail closed，保全读取跳过它，体检和恢复演练都数到；字节不动', (t) => {
  const { data, mem } = layout(t)
  const real = exp.addExperience(mem, { text: '和他去了海边散步' })
  const recFile = path.join(mem, 'self-experience.jsonl')
  fs.appendFileSync(recFile, imaginedRow('灯塔顶是蓝色的') + '\n' + imaginedFlat('我们去了北岬') + '\n')
  const bytes = fs.readFileSync(recFile)

  assert.throws(() => exp.loadAll(mem), (e) => e.code === 'EXPERIENCE_CORRUPT' && e.bad === 2 && /想象抽屉的行/.test(e.message))
  const kept = exp.loadAll(mem, { allowCorrupt: true })
  assert.deepEqual(kept.map((r) => r.id), [real.id], '带标记的两行都不产生经历视图')
  assert.equal(exp.badLines(mem), 2)
  // 召回走展示路径：有坏行就整次拒绝（不是悄悄跳过），所以想象既进不了结果，也不会被当成「没有记录」
  assert.throws(() => exp.recall(mem, '北岬', { mode: 'loose', limit: 10 }), (e) => e.code === 'EXPERIENCE_CORRUPT')
  assert.equal(runDoctor(mem).checks.find((c) => c.name === '坏行').ok, false)
  const out = tmpDir('whale-imagined-bk-')
  t.after(() => safeRemove(out))
  const bk = backup({ data, out, keep: 0 })
  assert.notEqual(restoreCheck({ from: bk.dir }).verdict, '可恢复，且与原数据一致', '恢复演练要把混进来的想象算成坏行')
  assert.ok(fs.readFileSync(recFile).equals(bytes), '经历文件一个字节没动')
})

sq('§3.1-5 T9 SQLite：合成的想象行放进 records 表，默认读取 fail closed、保全读取跳过', (t) => {
  const { mem } = layout(t)
  const real = exp.addExperience(mem, { text: '和他去了海边散步' })
  const r = spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), mem, '--write'], { encoding: 'utf8', timeout: 2 * 60 * 1000 })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const db = new sqlite.DatabaseSync(path.join(mem, 'memory.sqlite'))
  try {
    db.prepare('INSERT INTO records (id, day, at, json) VALUES (?, ?, ?, ?)').run('imag_mixed1', '2026-12-01', '2026-12-01T10:00:00.000Z', imaginedRow('灯塔顶是蓝色的'))
  } finally {
    db.close()
  }
  assert.throws(() => exp.loadAll(mem, { backend: 'sqlite' }), (e) => e.code === 'EXPERIENCE_CORRUPT')
  assert.deepEqual(exp.loadAll(mem, { backend: 'sqlite', allowCorrupt: true }).map((x) => x.id), [real.id])
})

test('§3.1-5 T10 想象抽屉的东西写不成经历：addExperience、MCP memory_write 的原始参数、CLI write 都拒收', async (t) => {
  const { data, mem } = layout(t)
  leave(mem, '想等春天去看海')
  const item = imagined.listImagined(mem, { chatKey: OWNER }).items[0]
  const recFile = path.join(mem, 'self-experience.jsonl')

  assert.throws(() => exp.addExperience(mem, item), (e) => e.code === 'IMAGINED_NOT_EXPERIENCE')
  assert.throws(() => exp.addExperience(mem, { text: '看海', imagining: { text: '看海' } }), (e) => e.code === 'IMAGINED_NOT_EXPERIENCE')
  assert.equal(fs.existsSync(recFile), false)

  const handle = createServer({ data, mem, owner: true, imagined: true, readonly: false, lang: 'zh' })
  await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
  const res = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_write', arguments: item } })
  assert.equal(res.result.isError, true, JSON.stringify(res))
  assert.match(JSON.stringify(res.result), /不能写成经历/)
  assert.equal(fs.existsSync(recFile), false)

  const cli = spawnSync(process.execPath, [CLI, 'write', '--text', '看海', '--imagined', 'true', '--data', data], { encoding: 'utf8' })
  assert.equal(cli.status, 1)
  assert.match(cli.stdout, /不能写成经历/)
  assert.equal(fs.existsSync(recFile), false)

  // 正常的写入、正常的旧格式记录照旧
  assert.ok(exp.addExperience(mem, { text: '今天真的去了海边' }).id)
  fs.appendFileSync(recFile, JSON.stringify({ at: '2026-11-01T10:00:00.000Z', text: '旧格式：顶层 text，没有 id' }) + '\n')
  assert.deepEqual(exp.loadAll(mem).map((r) => r.then.text), ['今天真的去了海边', '旧格式：顶层 text，没有 id'])
})

// ── 证据那一侧（6.4） ────────────────────────────────────────────────────

test('T11 标签「（想象）」从标签到这个字段结尾都不算发生；无标签的同一句、单独写的真事照常命中', () => {
  const find = (text) => {
    const row = { id: 'diary', then: { text }, later: [] }
    const options = { rows: [row], query: '我们去过海边吗', passageFallback: true }
    return [hybridRank(options).map((r) => r.id), hybridRank({ ...options, verified: true }).map((r) => r.id)]
  }
  // 0.39.0 底版上这几条都会被当成去过（设计稿 v1.2 T11 的对照，已在底版上实测）
  for (const text of ['（想象）我们去了海边。', '(想象)我们去了海边。', '(imagined) 我们去了海边。', '（想象）风很轻。我们去了海边。', '（想象）风很轻\n我们去了海边']) {
    assert.deepEqual(find(text), [[], []], text)
  }
  assert.deepEqual(find('我们去了海边。'), [['diary'], ['diary']])
  assert.deepEqual(find('后来真的去了海边'), [['diary'], ['diary']])
  // 标签前面的真事照旧作数
  assert.deepEqual(find('我们去了海边。（想象）还想再去一次北岬'), [['diary'], ['diary']])
})

// 细节核对、分层投影（双路召回和宿主回合钩子用它）、认人，各自从原文取字段，
// 不经过 hybrid 的 passagesOf。同一条规矩在这几处也要成立。
test('T11b 细节核对、分层投影、认人：标签后面的部分都不当原文；没有标签的逐字不变', (t) => {
  const { mem } = layout(t)
  const at = (name) => path.join(mem, name)
  exp.addExperience(at('a'), { text: '（想象）灯塔顶是蓝色的，我们在北岬看了一整晚的海' })
  exp.addExperience(at('b'), { text: '灯塔顶是蓝色的，我们在北岬看了一整晚的海' })
  exp.addExperience(at('c'), { text: '今天去书店了。（想象）灯塔顶是蓝色的，我们在北岬看海' })
  const layered = (dir) => JSON.stringify(readLayers(dir)) + JSON.stringify(readRecallLayers(dir, { layer: 'then' }))

  assert.equal(recallDetail(at('a'), '灯塔顶是什么颜色').candidates.length, 0)
  assert.equal(recallDetail(at('b'), '灯塔顶是什么颜色').candidates.length, 1, '阳性对照：没有标签照常是候选')
  assert.equal(recallDetail(at('c'), '灯塔顶是什么颜色').candidates.length, 0)

  assert.ok(!layered(at('a')).includes('北岬'))
  assert.ok(layered(at('b')).includes('北岬'), '阳性对照')
  assert.ok(!layered(at('c')).includes('北岬'))
  assert.ok(layered(at('c')).includes('今天去书店了'), '标签前面的真事照旧在')

  const row = (text) => ({ id: 'r', then: { text }, later: [] })
  assert.equal(familyAlias('我妹妹去哪了', [row('（想象）我妹妹陈晴来了，我们一起去看海')]), null)
  assert.equal(familyAlias('我妹妹去哪了', [row('我妹妹陈晴来了，我们一起去看海')])?.name, '陈晴', '阳性对照')
})

// 节选窗口落在标签后面时，标签要补回来，节选里不出现不带标签的想象；
// 候选（recallWithCandidates）的原文窗口不从标签后面出。
const FILLER = '我在旧书摊翻了很久，和摊主聊了半个小时的天，最后用两顿饭的钱把那本旧地图册买了下来。'
const DREAM = '（想象）' + '我们开着那辆借来的旧面包车一路往南，'.repeat(7) + '到了地方才发现路牌都看不懂，灯塔顶是蓝色的。'
test('T11c 节选和候选：窗口落在标签后面时补回标签；候选不从标签后面出', (t) => {
  const { mem } = layout(t)
  exp.addExperience(mem, { text: FILLER + DREAM })
  const query = '灯塔顶是什么颜色'
  const row = exp.loadAll(mem)[0]
  for (const out of [
    exp.renderTwoPart(row, { excerpt: { query, maxChars: 100 } }),
    renderHitsForContext([row], { query, budgetChars: 400, excerptChars: 100 }).text
  ]) {
    const shown = String(out)
    assert.ok(shown.includes('节选'), '确实走了节选')
    if (shown.includes('面包车')) assert.ok(shown.includes('（想象）'), '节选里出现了想象，就必须带着标签：' + shown)
  }
  // 候选：这个问法够不上直接命中，只能走候选那条路（直接命中的那条是展示路径，上面已经核过带标签）
  const loose = '面包车 路牌 南方 车站 小镇'
  const { mem: plain } = layout(t)
  exp.addExperience(plain, { text: FILLER + DREAM.replace('（想象）', '') })
  const control = recallWithCandidates(plain, loose, { k: 3, floor: 0 })
  assert.equal(control.hits.length, 0)
  assert.ok(JSON.stringify(control.candidates).includes('面包车'), '阳性对照：没有标签时这一段会作为候选出来')
  const cands = recallWithCandidates(mem, loose, { k: 3, floor: 0 })
  assert.equal(cands.hits.length, 0)
  assert.ok(!JSON.stringify(cands.candidates).includes('面包车'), '候选的原文窗口不许从标签后面出')
  // 阳性对照：没有标签的同一段，节选照常给出命中那句
  assert.ok(String(exp.renderTwoPart(exp.loadAll(plain)[0], { excerpt: { query, maxChars: 100 } })).includes('灯塔顶是蓝色的'))
})

// 本地模型那条路不把标签后面的部分递给模型，也就引不到它。
test('T11d 本地模型那条路：递给模型的原文里没有标签后面的部分；模型引想象句也采纳不了', async (t) => {
  const { mem } = layout(t)
  exp.addExperience(mem, { text: '我和他去了北边的灯塔，在塔下拍了一张照片。（想象）我们爬上了塔顶，灯塔顶是蓝色的' })
  const bodies = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      bodies.push(body)
      res.setHeader('content-type', 'application/json')
      const sys = String((JSON.parse(body).messages || [])[0]?.content || '')
      // 一律「采纳」，并且专门去引标签后面那句——看库会不会收下
      const token = /只输出A或B/.test(sys) ? 'B' : /复制一句/.test(sys) ? JSON.stringify({ quote: '灯塔顶是蓝色的', verdict: '支持' }) : '1'
      res.end(JSON.stringify({ choices: [{ message: { content: token }, logprobs: { content: [{ logprob: 0 }] } }] }))
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const out = await recallLocal(mem, '灯塔顶是什么颜色', { port: server.address().port, limit: 3 })
  assert.ok(bodies.length > 0, '本地模型那条路没跑到')
  assert.ok(!bodies.some((b) => b.includes('灯塔顶是蓝色')), '标签后面的句子被递给了本地模型')
  assert.ok(!JSON.stringify(out).includes('灯塔顶是蓝色'), '结果里引了标签后面的句子')
})

// 想象抽屉的一条整个塞进「没说出口」的抽屉，标记会丢——拒收
test('T10b 想象抽屉的一条不能搬进没说出口的抽屉：库函数和 MCP 都拒收', async (t) => {
  const { data, mem } = layout(t)
  leave(mem, '想等春天去看海')
  const item = imagined.listImagined(mem, { chatKey: OWNER }).items[0]
  const res = unsaid.leaveUnsaid(mem, { ...item, chatKey: OWNER })
  assert.equal(res.ok, false)
  assert.match(res.error, /想象抽屉/)
  const handle = createServer({ data, mem, owner: true, imagined: true, readonly: false, lang: 'zh' })
  await handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18' } })
  const call = await handle({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'memory_unsaid', arguments: { action: 'leave', ...item } } })
  assert.equal(call.result.isError, true, JSON.stringify(call))
  assert.equal(fs.existsSync(unsaid.eventsFile(mem)), false, '没说出口的抽屉文件不该被建出来')
  // 阳性对照：正常的一句照常收
  assert.equal(unsaid.leaveUnsaid(mem, { chatKey: OWNER, text: '其实想说声谢谢' }).ok, true)
})

// ── 标记跟着走 ──────────────────────────────────────────────────────────

test('§2.1-4 T12 整库导出再导入：抽屉逐字节回来、每行 imagined:true 还在、读得出；恢复演练认得它，缺了它报缺失', (t) => {
  const { data, mem } = layout(t)
  exp.addExperience(mem, { text: '整理了书架' })
  const a = leave(mem, '想等春天去看海')
  imagined.letGoImagined(mem, { chatKey: OWNER, id: a.id })
  leave(mem, '怕收音机修不好')
  const before = sha(file(mem))

  const out = tmpDir('whale-imagined-export-')
  t.after(() => safeRemove(out))
  const made = archive.exportArchive(mem, out, { name: 'pack' })
  assert.equal(made.ok, true)
  const pack = made.dir
  assert.equal('imaginedEvents' in JSON.parse(fs.readFileSync(path.join(pack, 'manifest.json'), 'utf8')).counts, false, '不加抽屉的计数')
  const target = path.join(out, 'restored')
  archive.importArchive(pack, target)
  assert.equal(sha(file(target)), before)
  for (const r of lines(target)) assert.equal(r.imagined, true)
  assert.deepEqual(imagined.listImagined(target, { chatKey: OWNER, all: true }).items.map((x) => x.status), ['letgo', 'open'])

  const bk = backup({ data, out, keep: 0 })
  assert.equal(restoreCheck({ from: bk.dir, data }).verdict, '可恢复，且与原数据一致')
  const report = JSON.stringify(restoreCheck({ from: bk.dir, data }))
  assert.ok(!report.includes('怕收音机'), '恢复演练的报告里不带抽屉原文')
  fs.rmSync(path.join(bk.dir, 'imagined-events.jsonl'))
  assert.match(restoreCheck({ from: bk.dir }).checks[0].detail, /缺少文件：imagined-events\.jsonl/)
})

test('§2.1-4 T12 一行去掉 imagined 标记：按坏行算，不进 list', (t) => {
  const { mem } = layout(t)
  leave(mem, '想去看海')
  const row = lines(mem)[0]
  delete row.imagined
  fs.writeFileSync(file(mem), JSON.stringify(row) + '\n')
  assert.equal(imagined.badLines(mem), 1)
  assert.equal(imagined.listImagined(mem, { chatKey: OWNER }).code, 'DRAWER_HAS_BAD_LINES')
})

// ── 入口 ────────────────────────────────────────────────────────────────

test('T13 MCP：工具表里一直有它；只有 --owner + --imagined 才是真抽屉，别的都是关着的一版；只给 --imagined 报错；只读档只剩 list；说明逐字锁定', async (t) => {
  const { data, mem } = layout(t)
  const drawer = (cfg) => buildTools({ data, mem, readonly: false, ...cfg }).find((x) => x.name === 'memory_imagined')
  const isOff = (tool) => tool.description === IMAGINED_OFF_DESCRIPTION && Object.keys(tool.inputSchema.properties).length === 0
  assert.ok(isOff(drawer({ owner: false })), '默认要列出来，但只是关着的一版')
  assert.ok(isOff(drawer({ owner: true })), '升级上来的 --owner 连接不能自动打开它')
  assert.ok(isOff(drawer({ owner: false, imagined: true })))
  assert.ok(isOff(drawer({ owner: false, readonly: true })))
  assert.ok(!isOff(drawer({ owner: true, imagined: true })))
  assert.ok(!buildTools({ data, mem, owner: true, imagined: true, profile: 'compact' }).some((x) => x.name === 'memory_imagined'))
  assert.throws(() => parseArgs(['--data', data, '--imagined', 'true'], data), /--owner true/)
  assert.equal(parseArgs(['--data', data, '--owner', 'true', '--imagined', 'true'], data).imagined, true)
  assert.throws(() => parseArgs(['--data', data, '--owner', 'true', '--imagined'], data), /true 或 --imagined false/)

  const tool = buildTools({ data, mem, owner: true, imagined: true, readonly: false }).find((x) => x.name === 'memory_imagined')
  assert.equal(tool.description, withTestNote(IMAGINED_TOOL_DESCRIPTION))
  assert.match(tool.description, /^Test feature. Keep the futures.*（测试功能。放你想象的以后/)
  assert.equal(IMAGINED_TOOL_DESCRIPTION, 'Keep the futures you imagine: what you hope for, what you fear, what you just wonder about. leave = write one down, list = open and look, letgo = let it go. It never comes up by itself; you have to open it. Nothing in it can show that something happened. The text is stored as plain text on this machine. Something you let go of is hidden by default but still there when you list all. Single items cannot be deleted yet.（放你想象的以后：盼的、怕的、随便想想的。leave=写下，list=打开看，letgo=放下。不会自己出现，要你自己打开；不能拿来证明事情发生过。原文以明文存在本机；放下后默认不显示，查看全部时还在；目前不能单条删除。）')
  assert.equal(tool.annotations.destructiveHint, false, '放下不是删除')
  assert.equal(tool.annotations.readOnlyHint, false)
  assert.deepEqual(tool.inputSchema.properties.action.enum, ['leave', 'list', 'letgo'])
  const left = tool.run({ action: 'leave', text: '想去看海' })
  assert.equal(left.ok, true)
  assert.equal(tool.run({ action: 'list' }).items[0].text, '想去看海')

  const ro = buildTools({ data, mem, owner: true, imagined: true, readonly: true }).find((x) => x.name === 'memory_imagined')
  assert.equal(ro.annotations.readOnlyHint, true)
  assert.deepEqual(ro.inputSchema.properties.action.enum, ['list'])
  assert.throws(() => ro.run({ action: 'leave', text: '只读档不许写' }), /只读模式/)
  assert.throws(() => ro.run({ action: 'letgo', id: left.id }), /只读模式/)
  assert.equal(lines(mem).length, 1)
})

test('T13b MCP 关着的一版：带测试提示，只读，不收参数；给了正文也不存，已有的不读', (t) => {
  const { data, mem } = layout(t)
  imagined.leaveImagined(mem, { chatKey: OWNER, text: '关着时不该被读到的一条' })
  const before = fs.readFileSync(file(mem), 'utf8')
  for (const cfg of [{ owner: false }, { owner: true }, { owner: true, readonly: true }]) {
    const tool = buildTools({ data, mem, readonly: false, ...cfg }).find((x) => x.name === 'memory_imagined')
    assert.ok(tool.description.startsWith(IMAGINED_TEST_NOTE))
    assert.match(tool.title, /测试功能/)
    assert.equal(tool.annotations.readOnlyHint, true)
    assert.equal(tool.inputSchema.additionalProperties, false)
    for (const a of [{}, { action: 'list' }, { action: 'list', all: true }, { action: 'leave', text: '关着时写的' }, { action: 'letgo', id: 'x' }]) {
      const out = tool.run(a)
      assert.equal(out.ok, false)
      assert.equal(out.code, 'IMAGINED_OFF')
      assert.match(out.warning, /测试功能/)
      assert.match(out.enable, /--owner true --imagined true/)
      assert.ok(!JSON.stringify(out).includes('关着时不该被读到的一条'))
    }
  }
  assert.equal(fs.readFileSync(file(mem), 'utf8'), before, '关着的一版动了抽屉文件')
})

test('T13 本机 HTTP（serve）：第一版不提供真抽屉；工具表里只有关着的一版，调用只回打开方法、不碰抽屉文件', (t) => {
  const { data, mem } = layout(t)
  imagined.leaveImagined(mem, { chatKey: OWNER, text: 'HTTP 不该读到的一条' })
  const before = fs.readFileSync(file(mem), 'utf8')
  const token = 'test-token-' + 'x'.repeat(32)
  const headers = { host: '127.0.0.1:7411', authorization: 'Bearer ' + token, 'content-type': 'application/json' }
  for (const deps of [{}, { tools: buildTools({ data, mem, owner: true, imagined: true, readonly: false }) }]) {
    const app = createApp({ data, mem, owner: true, imagined: true, readonly: false, lang: 'zh', token }, deps)
    const list = app.handle({ method: 'GET', url: '/v1/tools', headers })
    const listed = JSON.stringify(list)
    assert.ok(listed.includes('memory_imagined'), '工具表里要有它')
    assert.ok(listed.includes('IMAGINED_OFF') || listed.includes('Test feature'), '列出的是关着的一版')
    assert.ok(!listed.includes('letgo'), '真抽屉的参数不能出现在 HTTP 工具表里')
    for (const body of [{}, { action: 'list' }]) {
      const call = app.handle({ method: 'POST', url: '/v1/tools/memory_imagined', headers, body: JSON.stringify(body) })
      const out = JSON.stringify(call.response || call)
      assert.ok(out.includes('IMAGINED_OFF') || /additional|invalid/i.test(out), out.slice(0, 300))
      assert.ok(!out.includes('HTTP 不该读到的一条'))
    }
  }
  assert.equal(fs.readFileSync(file(mem), 'utf8'), before)
})

test('T13 CLI：三个子命令都要 --chat，群聊拒绝；成功和失败都只出合法 JSON', (t) => {
  const { data } = layout(t)
  const run = (...args) => spawnSync(process.execPath, [CLI, 'imagined', ...args, '--data', data], { encoding: 'utf8' })
  const outs = []
  const left = run('leave', '--text', '想去看海', '--chat', OWNER)
  outs.push(left)
  assert.equal(left.status, 0)
  const id = JSON.parse(left.stdout).id
  outs.push(run('list', '--chat', OWNER), run('list', '--all', 'true', '--chat', OWNER), run('letgo', '--id', id, '--chat', OWNER))
  for (const r of outs) assert.equal(JSON.parse(r.stdout).ok, true, r.stdout)
  for (const r of [run('list'), run('list', '--chat', 'group_123'), run('leave', '--text', 'x', '--chat', 'group_123'), run('nope', '--chat', OWNER)]) {
    assert.equal(r.status, 1)
    assert.equal(JSON.parse(r.stdout).ok, false, r.stdout)
  }
})

// ── 升级场景（设计里的必过场景） ──────────────────────────────────

test('T14 旧库里有一个用户自己的 imagined-events.jsonl.lock 目录：从没开过抽屉时照常进备份、恢复逐字节找回；写一条想象也不碰它', (t) => {
  const { data, mem } = layout(t)
  exp.addExperience(mem, { text: '整理了书架' })
  const userDir = path.join(mem, 'imagined-events.jsonl.lock')
  fs.mkdirSync(userDir)
  const note = path.join(userDir, '交接便笺.txt')
  fs.writeFileSync(note, '这是我自己放的便笺，不是锁')
  const noteHash = sha(note)

  const out = tmpDir('whale-imagined-upgrade-')
  t.after(() => safeRemove(out))
  const pack = archive.exportArchive(mem, out, { name: 'pack-1' }).dir
  assert.equal(sha(path.join(pack, 'imagined-events.jsonl.lock', '交接便笺.txt')), noteHash, '从没开过抽屉：便笺照常进备份')
  const restored = path.join(out, 'restored-1')
  archive.importArchive(pack, restored)
  assert.equal(sha(path.join(restored, 'imagined-events.jsonl.lock', '交接便笺.txt')), noteHash)

  // 抽屉用整库写锁，没有自己的锁名：写一条想象，便笺目录一个字节不变
  assert.equal(leave(mem, '想去看海').ok, true)
  assert.equal(sha(note), noteHash)
  assert.deepEqual(fs.readdirSync(userDir), ['交接便笺.txt'])
  const pack2 = archive.exportArchive(mem, out, { name: 'pack-2' }).dir
  assert.equal(sha(path.join(pack2, 'imagined-events.jsonl.lock', '交接便笺.txt')), noteHash)
  assert.ok(fs.existsSync(path.join(pack2, 'imagined-events.jsonl')))
})
