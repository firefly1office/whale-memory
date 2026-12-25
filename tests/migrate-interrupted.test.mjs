// 迁移断在半路再重跑：每条后记、每次想起、每个链接都正好一份，不多不少。全部用临时目录和虚构数据。
//
// 断法：子进程每做完一步写盘就真的退出一次（锁、临时文件都留在原地），一步都不漏；步骤由预加载的钩子数，锁不算。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { spawn } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { readSnapshot } from '../packages/core/lib/sqlite-store.js'
import * as later from '../tools/migrate-later-events.mjs'
import * as recall from '../tools/migrate-recall-events.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const sqlite = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : null
const sq = sqlite ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)
const FULL = { includeSealed: true, reason: 'test:migrate-interrupted' }
const MAIN = 'self-experience.jsonl'
const RECEIPT = 'later-events-migration-receipt.json'

// 做完第 CUT 步写盘就退出 81；CUT=0 不退，跑完把步骤写进 CUT_LOG
const HOOKS = `
import fs from 'node:fs'
import path from 'node:path'
const cut = Number(process.env.CUT), log = [], fds = new Map()
const { exit } = process, { writeFileSync } = fs
const step = (what) => { log.push(what); if (log.length === cut) exit.call(process, 81) }
const note = (what, file) => { if (file !== undefined && !String(file).includes('.lock')) step(what + ' ' + path.basename(String(file)).replace(/[.]tmp-.+$/, '.tmp')) }
const after = (obj, name, fn) => { const real = obj[name]; obj[name] = function (...a) { const out = real.apply(this, a); fn.call(this, out, ...a); return out } }
after(fs, 'openSync', (fd, file, flag) => { fds.delete(fd); if (/^[wa]/.test(flag)) { fds.set(fd, file); note('打开', file) } })
for (const name of ['writeSync', 'fsyncSync']) after(fs, name, (_, fd) => note(name, fds.get(fd)))
for (const name of ['renameSync', 'linkSync', 'copyFileSync']) after(fs, name, (_, from, to) => note(name, to))
for (const name of ['writeFileSync', 'appendFileSync', 'rmSync']) after(fs, name, (_, file) => note(name, file))
after(fs, 'mkdirSync', (made, dir) => { if (made) note('mkdirSync', dir) })
const { DatabaseSync, StatementSync } = process.getBuiltinModule?.('node:sqlite') || {}
if (DatabaseSync) {
  after(DatabaseSync.prototype, 'exec', (_, sql) => { if (/^(BEGIN|COMMIT|PRAGMA journal_mode)/.test(sql)) step('SQL ' + sql) })
  after(StatementSync.prototype, 'run', function () { if (/^INSERT/.test(this.sourceSQL)) step('INSERT') })
}
process.on('exit', () => { if (process.env.CUT_LOG) writeFileSync(process.env.CUT_LOG, JSON.stringify(log)) })
`

function tmp(t) {
  const dir = tmpDir('whale-cut-')
  t.after(() => safeRemove(dir))
  return dir
}

const at = (n) => '2026-11-' + String(n).padStart(2, '0') + 'T03:00:00.000Z'
const day = (n) => at(n).slice(0, 10)
const note = (n, thought, extra = {}) => ({ at: at(n), day: day(n), thought, reason: '', ...extra })

// 老格式的经历：后记、想起次数写在行里；另有两个链接。had：迁移以前就有事件文件
function legacy(t, { had }) {
  const data = tmp(t)
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  const put = (name, rows) => fs.writeFileSync(path.join(mem, name), rows.map((r) => JSON.stringify(r) + '\n').join(''))
  put(MAIN, [
    { id: 'exp_a', at: at(1), day: day(1), then: { text: '灯塔' }, recalls: 2, lastRecalledAt: at(9), later: [note(2, '那天风很大', { feeling: ['平静'] }), note(5, '其实忘了带伞', { reason: '翻到照片' })] },
    { id: 'exp_b', at: at(2), day: day(2), then: { text: '折纸' }, recalls: 1, later: [note(6, '一模一样的两条'), note(6, '一模一样的两条')] },
    { id: 'exp_c', at: at(3), day: day(3), then: { text: '码头' }, later: [note(7, '事件里本来就有一条一样的')] },
    { id: 'exp_d', formerId: 'old_d', at: at(4), day: day(4), then: { text: '有旧 id 的' }, later: [note(8, '写在行里的')] },
    { id: 'exp_e', day: day(5), then: { text: '没有时间的' }, recalls: 3 },
    { id: 'exp_f', at: at(6), day: day(6), then: { text: '后记缺时间，整行留着' }, later: [{ thought: '不知道哪天' }] }
  ])
  put('link-events.jsonl', [{ from: 'exp_a', to: 'exp_b', at: at(10), day: day(10), reason: '同一天' }, { from: 'exp_c', to: 'exp_a', at: at(11), day: day(11), reason: '都在海边' }])
  if (had) {
    put('later-events.jsonl', [{ id: 'exp_c', ...note(7, '事件里本来就有一条一样的') }, { id: 'old_d', ...note(3, '早先写在旧 id 上') }, { id: 'exp_a', ...note(12, '迁移以前就写下的') }])
    put('recall-events.jsonl', [{ id: 'exp_c', at: at(12), query: '海', chatKey: '' }])
  }
  return { data, mem }
}

// 读取端看到的：每条经历的后记、想起几次、连着谁
const view = (mem) => exp.loadAll(mem, FULL).map((r) => ({ text: r.then.text, later: (r.later || []).map((l) => l.thought), recalls: r.recalls || 0, links: (r.links || []).map((l) => l.id).sort() }))
const textOf = (mem, name) => (fs.existsSync(path.join(mem, name)) ? fs.readFileSync(path.join(mem, name), 'utf8') : '')
const TOOLS = {
  后记: { script: 'migrate-later-events.mjs', migrate: later.migrate, file: 'later-events.jsonl', inline: /"later":\[\{"at"/ },
  想起: { script: 'migrate-recall-events.mjs', migrate: recall.migrate, file: 'recall-events.jsonl', inline: /"recalls"/ }
}

function run(t, script, args, env) {
  const hooks = path.join(tmp(t), 'hooks.mjs')
  fs.writeFileSync(hooks, HOOKS)
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ['--import', pathToFileURL(hooks).href, path.join(root, 'tools', script), ...args], { env: { ...process.env, ...env }, timeout: 60000 })
    let out = ''
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d })
    child.on('close', (code) => resolve({ code, out }))
  })
}
// 不断，跑完，数一共几步
async function steps(t, script, args) {
  const file = path.join(tmp(t), 'log.json')
  const r = await run(t, script, args, { CUT: '0', CUT_LOG: file })
  assert.equal(r.code, 0, r.out)
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}
// 几个几个一起跑
async function each(list, fn, width = 4) {
  const rest = [...list.entries()]
  await Promise.all(Array.from({ length: width }, async () => { while (rest.length) await fn(...rest.shift().reverse()) }))
}

for (const [kind, tool] of Object.entries(TOOLS)) {
  for (const had of [false, true]) {
    test(kind + '迁移（' + (had ? '原来就有' : '还没有') + '事件文件）：每一步都停一次再重跑，后记、想起、链接都正好一份', async (t) => {
      const whole = legacy(t, { had })
      const log = await steps(t, tool.script, ['--data', whole.data, '--apply'])
      const want = view(whole.mem)
      // 夹具自己先对一遍：一模一样的两条都在；事件里原来就有的那条，来历不明，和行里那条各算各的
      assert.deepEqual(want.map((r) => [r.later.length, r.recalls, r.links.length]), [[had ? 3 : 2, 2, 2], [2, 1, 1], [had ? 2 : 1, had ? 1 : 0, 1], [had ? 2 : 1, 0, 0], [0, 3, 0], [1, 0, 0]])
      assert.ok(log.length > 9, log.join('、'))
      await each(log, async (what, i) => {
        const { data, mem } = legacy(t, { had })
        const where = '停在第 ' + (i + 1) + ' 步（' + what + '）'
        const cut = await run(t, tool.script, ['--data', data, '--apply'], { CUT: String(i + 1) })
        assert.equal(cut.code, 81, where + cut.out)
        // 断着的时候：一条都没少，想起次数也没变多
        view(mem).forEach((r, n) => {
          for (const thought of want[n].later) assert.ok(r.later.includes(thought), where + '：少了「' + thought + '」')
          assert.equal(r.recalls, want[n].recalls, where)
        })
        const again = tool.migrate({ dataDir: data, apply: true })
        assert.equal(again.ok, true, where + JSON.stringify(again))
        assert.deepEqual(view(mem), want, where)
        assert.equal(tool.inline.test(textOf(mem, MAIN)), false, where + '：行里的已经搬走')
        assert.equal(textOf(mem, MAIN), textOf(whole.mem, MAIN), where)
        if (kind === '后记') assert.equal(textOf(mem, tool.file), textOf(whole.mem, tool.file), where)
        // 再跑一次也不变
        assert.equal(tool.migrate({ dataDir: data, apply: true }).ok, true)
        assert.deepEqual(view(mem), want, where)
      })
    })
  }
}

// 停在「事件文件装好、主文件没换」中间
async function halfway(t, kind, dirs) {
  const { script } = TOOLS[kind]
  const probe = legacy(t, { had: true })
  const log = await steps(t, script, ['--data', probe.data, '--apply'])
  const cut = log.findIndex((s) => s.includes(MAIN + '.tmp'))
  assert.ok(cut > 0 && log[cut - 1].includes(TOOLS[kind].file), log.join('、'))
  assert.equal((await run(t, script, ['--data', dirs.data, '--apply'], { CUT: String(cut) })).code, 81)
  return dirs
}
// 别的进程刚硬链接过的文件，Windows 上偶尔要占一会儿：撤回会失败、放回原样，再撤一次就好
function erase(mem, id) {
  for (let i = 0; ; i += 1) {
    try { return eraseExperience(mem, { id, actor: 'owner', reason: '不想留' }) } catch (error) {
      if (i > 60 || !/EPERM|EBUSY|EACCES/.test(error.message)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 50)
    }
  }
}

for (const kind of ['后记', '想起']) {
  test(kind + '迁移断在半路，重跑之前宿主又写了、撤回了一条、另一个迁移也跑了：照样正好一份', async (t) => {
    const { data, mem } = await halfway(t, kind, legacy(t, { had: true }))
    exp.addExperience(mem, { text: '断了以后写下的' })
    assert.equal(exp.reviseExperience(mem, { id: 'exp_a', thought: '断了以后又想' }).ok, true)
    exp.markRecalled(mem, 'exp_c')
    assert.equal(erase(mem, 'exp_b').ok, true)
    for (const one of [kind === '后记' ? '想起' : '后记', kind]) {
      const r = TOOLS[one].migrate({ dataDir: data, apply: true })
      assert.equal(r.ok, true, one + JSON.stringify(r))
    }
    assert.deepEqual(view(mem).map((r) => [r.text, r.later.sort(), r.recalls]), [
      ['灯塔', ['其实忘了带伞', '断了以后又想', '迁移以前就写下的', '那天风很大'].sort(), 2],
      ['码头', ['事件里本来就有一条一样的', '事件里本来就有一条一样的'], 2],
      ['有旧 id 的', ['写在行里的', '早先写在旧 id 上'].sort(), 0],
      ['没有时间的', [], 3],
      ['后记缺时间，整行留着', ['不知道哪天'], 0],
      ['断了以后写下的', [], 0]
    ])
  })
}

test('后记迁移：回执在换文件之前就写好，只有 id、指纹和条数，没有原话', async (t) => {
  const { mem } = await halfway(t, '后记', legacy(t, { had: true }))
  const text = textOf(mem, RECEIPT)
  assert.doesNotMatch(text, /[\u4e00-\u9fff]/, text)
  const receipt = JSON.parse(text)
  for (const e of receipt.events) assert.deepEqual(Object.keys(e), ['id', 'hash', 'count', 'others'])
  assert.deepEqual(receipt.events.map((e) => [e.id, e.count, e.others]).sort(), [['exp_a', 1, 0], ['exp_a', 1, 0], ['exp_b', 2, 0], ['exp_c', 1, 1], ['exp_d', 1, 0]])
})

test('后记迁移：接着旧版本的回执迁，断在半路也不重复', async (t) => {
  const { data, mem } = legacy(t, { had: false })
  const [[first, second], twins] = textOf(mem, MAIN).split('\n').slice(0, 2).map((line) => JSON.parse(line).later)
  // 旧版本迁过 exp_a 的第一条和 exp_b 一模一样的两条，写了回执；主文件后来被人拿迁移以前的备份盖了回来
  const wrote = [{ id: 'exp_a', ...first }, ...twins.map((one) => ({ id: 'exp_b', ...one }))]
  fs.writeFileSync(path.join(mem, 'later-events.jsonl'), wrote.map((row) => JSON.stringify(row) + '\n').join(''))
  const sha = (name) => createHash('sha256').update(fs.readFileSync(path.join(mem, name))).digest('hex')
  fs.writeFileSync(path.join(mem, RECEIPT), JSON.stringify({ version: 2, sourceHash: sha(MAIN), eventsHash: sha('later-events.jsonl'), events: wrote }) + '\n')
  await halfway(t, '后记', { data, mem })
  assert.doesNotMatch(textOf(mem, RECEIPT), /那天风很大/, '旧回执里的原话也换成指纹')
  const again = later.migrate({ dataDir: data, apply: true })
  assert.equal(again.ok, true, JSON.stringify(again))
  assert.deepEqual(view(mem).slice(0, 2).map((r) => r.later), [[first.thought, second.thought], twins.map((one) => one.thought)])
})

test('后记迁移没做成、事件文件又撤不下来：回执留着，下次重跑认得出，不重复', (t) => {
  const { data, mem } = legacy(t, { had: false })
  const want = legacy(t, { had: false })
  assert.equal(later.migrate({ dataDir: want.data, apply: true }).ok, true)
  // 事件换好以后、换经历之前：不拿锁的进程把事件文件整份重写了一遍（多一个空行），又往经历文件里追加了一条
  const events = path.join(mem, 'later-events.jsonl')
  const { linkSync } = fs
  fs.linkSync = (from, to) => {
    linkSync(from, to)
    if (to !== events) return
    fs.writeFileSync(events, '\n' + fs.readFileSync(events, 'utf8'))
    fs.appendFileSync(path.join(mem, MAIN), JSON.stringify({ id: 'exp_g', at: at(20), day: day(20), then: { text: '正好这时写下的' } }) + '\n')
  }
  let got
  try { got = later.migrate({ dataDir: data, apply: true }) } finally { fs.linkSync = linkSync }
  assert.equal(got.ok, false)
  assert.deepEqual([got.restored.events, got.restored.receipt], [false, false], JSON.stringify(got))
  assert.ok(fs.existsSync(path.join(mem, RECEIPT)))
  assert.equal(later.migrate({ dataDir: data, apply: true }).ok, true)
  assert.deepEqual(view(mem).slice(0, 6), view(want.mem))
  assert.equal(view(mem)[6].text, '正好这时写下的')
})

test('后记迁移一开始就没换成：回执放回原样，不留一份没发生过的', (t) => {
  for (const before of [null, '{"version":2,"events":[]}\n']) {
    const { data, mem } = legacy(t, { had: true })
    if (before) fs.writeFileSync(path.join(mem, RECEIPT), before)
    const events = path.join(mem, 'later-events.jsonl')
    const { renameSync } = fs
    fs.renameSync = (from, to) => { if (to === events) throw Object.assign(new Error('EIO'), { code: 'EIO' }); return renameSync(from, to) }
    let got
    try { got = later.migrate({ dataDir: data, apply: true }) } finally { fs.renameSync = renameSync }
    assert.equal(got.ok, false, JSON.stringify(got))
    assert.equal(textOf(mem, RECEIPT), before || '')
  }
})

test('后记迁移：回执不作数的时候当没有，宁可留两条，也不吞掉一条', (t) => {
  const one = note(5, '同一条')
  const hash = createHash('sha256').update(JSON.stringify({ at: one.at, day: one.day, thought: one.thought, reason: '', feeling: [] })).digest('hex')
  const good = { id: 'exp_a', hash, count: 1, others: 0 }
  const total = (receipt) => {
    const { data, mem } = legacy(t, { had: false })
    fs.writeFileSync(path.join(mem, MAIN), JSON.stringify({ id: 'exp_a', at: at(1), day: day(1), then: { text: '灯塔' }, later: [one] }) + '\n')
    fs.writeFileSync(path.join(mem, 'later-events.jsonl'), JSON.stringify({ id: 'exp_a', ...one }) + '\n')
    const sha = (name) => createHash('sha256').update(fs.readFileSync(path.join(mem, name))).digest('hex')
    const text = typeof receipt === 'function' ? receipt({ version: 2, sourceHash: sha(MAIN), eventsHash: sha('later-events.jsonl'), events: [{ id: 'exp_a', ...one }] }) : receipt
    fs.writeFileSync(path.join(mem, RECEIPT), typeof text === 'string' ? text : JSON.stringify(text) + '\n')
    assert.equal(later.migrate({ dataDir: data, apply: true }).ok, true)
    return view(mem)[0].later.length
  }
  const v3 = (...events) => ({ version: 3, events })
  // 对照：作数的回执，抵得掉
  assert.equal(total(v3(good)), 1)
  assert.equal(total((old) => old), 1)
  for (const bad of [
    '', '{"version":3,"events":[{"id":"exp_a"', 'null', v3(), v3(null), { version: 3, events: {} }, { version: 4, events: [good] },
    v3({ ...good, others: 1 }), v3({ ...good, others: undefined }), v3({ ...good, others: -1 }), v3({ ...good, count: 0 }), v3({ ...good, count: '1' }), v3({ ...good, count: 1.5 }),
    v3({ ...good, id: 'exp_z' }), v3({ ...good, id: '' }), v3({ ...good, hash: 'f'.repeat(64) }), v3({ ...good, hash: undefined }),
    (old) => ({ ...old, sourceHash: 'f'.repeat(64) }), (old) => ({ ...old, eventsHash: 'f'.repeat(64) }), (old) => ({ ...old, eventsHash: undefined })
  ]) assert.equal(total(bad), 2, typeof bad === 'function' ? String(bad) : JSON.stringify(bad))
})

test('想起迁移：不是自己补的不认，照旧停下来问', (t) => {
  const own = (n, extra = {}) => Array.from({ length: n }, () => ({ id: 'exp_a', at: at(9), query: '', chatKey: '', backfilled: true, ...extra }))
  const { data, mem } = legacy(t, { had: false })
  const put = (rows) => fs.writeFileSync(path.join(mem, 'recall-events.jsonl'), rows.map((r) => JSON.stringify(r) + '\n').join(''))
  for (const [name, rows] of [
    ['只有一条', own(1)], ['时间对不上', own(2, { at: at(8) })], ['没有补写的记号', own(2, { backfilled: undefined })],
    ['带着问句', own(2, { query: '灯塔' })], ['带着会话', own(2, { chatKey: 'c1' })], ['别人的 id', own(2, { id: 'exp_a2' }).concat({ id: 'exp_a', at: at(3), query: '海', chatKey: '' })]
  ]) {
    put(rows)
    const got = recall.migrate({ dataDir: data, apply: true })
    assert.equal(got.ok, false, name + JSON.stringify(got))
    assert.deepEqual(got.conflicts, ['exp_a'], name)
    assert.match(textOf(mem, MAIN), /"recalls":2/, name)
  }
  // 经历行里没有时间的那条：几行得是同一个时间，也得够数
  const e = (...times) => times.map((n) => ({ id: 'exp_e', at: at(n), query: '', chatKey: '', backfilled: true }))
  for (const rows of [e(9, 9), e(9, 9, 10)]) {
    put(rows)
    assert.deepEqual(recall.migrate({ dataDir: data }).conflicts, ['exp_e'], JSON.stringify(rows))
  }
  put(e(9, 10, 9, 9))
  assert.deepEqual(recall.migrate({ dataDir: data }).conflicts, [])
  // 自己补的，后来又想起过一次：认得出，次数不变
  put([...own(2), { id: 'exp_a', at: at(15), query: '灯塔', chatKey: '' }])
  const dry = recall.migrate({ dataDir: data })
  assert.deepEqual([dry.conflicts, dry.eventsMatched, dry.eventsToCreate], [[], 2, 4], '只看不写也说得对')
  const got = recall.migrate({ dataDir: data, apply: true })
  assert.deepEqual([got.ok, got.eventsMatched, got.eventsCreated], [true, 2, 4], JSON.stringify(got))
  assert.deepEqual(view(mem).map((r) => r.recalls), [3, 1, 0, 0, 3, 0])
})

sq('存储迁移：每一步都停一次再重跑，库里和源文件逐行一样；源文件一个字节不动', async (t) => {
  const KINDS = { later: 'later-events.jsonl', recall: 'recall-events.jsonl', link: 'link-events.jsonl' }
  const linesOf = (mem, name) => textOf(mem, name).split('\n').filter(Boolean)
  const log = await steps(t, 'migrate-storage.mjs', [legacy(t, { had: true }).mem, '--write'])
  // 一行一行插入的那些步都在同一个事务里，停一处就够；别的步每一处都停
  const cuts = log.map((what, i) => ({ what, cut: i + 1 })).filter(({ what }, i) => what !== 'INSERT' || log[i - 1] !== 'INSERT')
  assert.ok(cuts.some(({ what }) => what === 'renameSync memory.sqlite') && cuts.length > 8, log.join('、'))
  await each(cuts, async ({ what, cut }) => {
    const { mem } = legacy(t, { had: true })
    const before = [MAIN, ...Object.values(KINDS)].map((name) => textOf(mem, name))
    assert.equal((await run(t, 'migrate-storage.mjs', [mem, '--write'], { CUT: String(cut) })).code, 81, what)
    const again = await run(t, 'migrate-storage.mjs', [mem, '--write'], { CUT: '0' })
    // 库已经装上去了才断的：不覆盖，说已经有了；逐条对拍要对得上
    if (again.code === 3) assert.equal((await run(t, 'migrate-storage.mjs', [mem, '--verify-only'], { CUT: '0' })).code, 0, what)
    else assert.equal(again.code, 0, what + again.out)
    const snap = readSnapshot(mem)
    assert.deepEqual(snap.records.rows.map((r) => JSON.stringify(r)), linesOf(mem, MAIN), what)
    for (const [kind, name] of Object.entries(KINDS)) assert.deepEqual(snap.events[kind].rows.map((r) => JSON.stringify(r)), linesOf(mem, name), what + ' ' + kind)
    assert.deepEqual([MAIN, ...Object.values(KINDS)].map((name) => textOf(mem, name)), before, what)
  })
})
