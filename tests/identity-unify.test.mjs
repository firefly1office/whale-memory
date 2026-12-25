import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as laterEvents from '../packages/core/lib/later-events.js'
import * as factKey from '../packages/core/lib/fact-key.js'
import * as linkEvents from '../packages/core/lib/link-events.js'
import { eraseExperience, internals as eraseInternals } from '../packages/core/lib/erase.js'
import * as archive from '../packages/core/lib/archive.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const MIGRATE = path.join(root, 'tools', 'migrate-storage.mjs')
const FULL = { includeSealed: true, reason: 'identity-unify-test' }
const HAS_SQLITE = typeof process.getBuiltinModule === 'function' && Boolean(process.getBuiltinModule('node:sqlite'))
const sq = HAS_SQLITE ? test : (name, fn) => test(name, { skip: '没有 node:sqlite' }, fn)
const at = '2026-01-02T03:04:05.000Z'
const row = (id, text, formerId, extra = {}) => ({ id, at, day: at.slice(0, 10), then: { text, ...(extra.unfinished ? { unfinished: extra.unfinished } : {}) }, ...(formerId ? { formerId } : {}), ...extra })
const write = (dir, name, rows) => fs.writeFileSync(path.join(dir, name), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
const append = (dir, name, row) => fs.appendFileSync(path.join(dir, name), JSON.stringify(row) + '\n')
const seal = (dir, id, action = 'seal') => append(dir, 'seal-events.jsonl', { id, action, at, day: at.slice(0, 10), note: '' })
const dirOf = (t, label = 'identity-') => { const dir = tmpDir(label); t.after(() => safeRemove(dir)); return dir }
const later = (dir, id, thought = '旧 id 后记') => append(dir, 'later-events.jsonl', { id, at, day: at.slice(0, 10), thought })
// ② 起业务写不再接受弱旧 id。这些用例测的是既有事件怎样读取，造数走原始日志。
const legacyFact = (dir, expId, value, key = 'x.y') => append(dir, 'fact-events.jsonl', { v: 1, type: 'fact_set', id: 'fact_fixture', key, value, expId, at, day: at.slice(0, 10) })
const migrate = (dir) => execFileSync(process.execPath, [MIGRATE, dir, '--write'], { stdio: 'pipe' })
// 「零改动」逐文件比原始字节，文件、目录在不在也要比（brief-fix2：不能只比行）
const snap = (dir) => {
  const out = {}
  const walk = (rel) => {
    for (const name of fs.readdirSync(path.join(dir, rel)).sort()) {
      const r = rel ? rel + '/' + name : name
      const st = fs.statSync(path.join(dir, r))
      if (st.isDirectory()) { out[r + '/'] = 'dir'; walk(r) } else out[r] = fs.readFileSync(path.join(dir, r)).toString('base64')
    }
  }
  walk('')
  return out
}
const lineHash = (line) => createHash('sha256').update(line, 'utf8').digest('hex')
const tombOf = (id, line, extra = {}) => ({ v: 1, id, ids: [id], at, reason: '测试', actor: 'test', hash: lineHash(line), ...extra })
const refused = (fn, code) => assert.throws(fn, (e) => e.code === code, code)

// ================================================================ 旧版必败

test('旧版必败 B12：旧 id 撞上带 formerId 的当前 id，只挡被封的身份', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('F', '乙', 'G')])
  seal(dir, 'F')
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), ['A'])
  assert.deepEqual(exp.loadAll(dir, FULL).filter((r) => r.sealed).map((r) => r.id), ['F'])
})

test('旧版必败 B13-file：弱旧 id 最后的 seal 挡住全部候选', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  seal(dir, 'F')
  assert.deepEqual(exp.loadAll(dir), [])
})

sq('旧版必败 B13-sqlite：弱旧 id 最后的 seal 挡住全部候选', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  seal(dir, 'F')
  migrate(dir)
  assert.deepEqual(exp.loadAll(dir, { backend: 'sqlite' }), [])
})

test('旧版必败 B14：库这一层给弱旧 id 写入失败并带歧义 code', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  const revised = exp.reviseExperience(dir, { id: 'F', thought: '不该写入' })
  assert.equal(revised.ok, false)
  assert.equal(revised.code, 'EXPERIENCE_AMBIGUOUS')
  const linked = exp.linkExperiences(dir, { from: 'F', to: 'A', reason: '不该写入' })
  assert.equal(linked.code, 'EXPERIENCE_AMBIGUOUS')
})

test('旧版必败 B15：factsForExp 查当前 id 时包括强旧 id 上的事实', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F')])
  factKey.setFact(dir, { key: 'x.y', value: '旧 id 事实', expId: 'F' })
  assert.deepEqual(factKey.factsForExp(dir, 'A').map((r) => r.value), ['旧 id 事实'])
})

test('旧版必败 审1-B8：refs 数组元素不拆，含逗号元素整条拒绝', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲'), row('B', '乙')])
  assert.throws(() => exp.addExperience(dir, { text: '新经历', refs: ['A,B'] }), (e) => e.code === 'INVALID_EXPERIENCE_KEY')
})

test('旧版必败 审1-M3-unfinished：done(F) 后 reopen(A) 不是空操作', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F', { unfinished: '待办' })])
  append(dir, 'unfinished-events.jsonl', { id: 'F', at, day: at.slice(0, 10), choice: 'done', note: '' })
  const result = exp.setUnfinishedState(dir, { id: 'A', choice: 'reopen' })
  assert.equal(result.ok, true)
  assert.equal(result.noop, false)
})

test('旧版必败 审1-M3-link：link(F,B) 后 link(A,B) 是空操作', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙')])
  append(dir, 'link-events.jsonl', { from: 'F', to: 'B', at, day: at.slice(0, 10), reason: '第一' })
  assert.equal(exp.linkExperiences(dir, { from: 'A', to: 'B', reason: '第二' }).noop, true)
  assert.equal(linkEvents.readAll(dir, FULL).rows.length, 1)
})

test('旧版必败 审1-S1：新 id 撞上原始旧 id 时在锁内跳过', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'exp_collision')])
  const original = exp.internals.newExperienceId
  const ids = ['exp_collision', 'exp_fresh']
  exp.internals.newExperienceId = () => ids.shift()
  t.after(() => { exp.internals.newExperienceId = original })
  assert.equal(exp.addExperience(dir, { text: '新经历' }).id, 'exp_fresh')
})

test('旧版必败 审2-阻断1：A/F、F/G，seal(F) 再撤回 F，A 不变', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('F', '乙', 'G')])
  seal(dir, 'F')
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), ['A'])
  eraseExperience(dir, { id: 'F', reason: '测试', actor: 'test' })
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), ['A'])
})

test('旧版必败 审2-阻断2：有共用旧 id 的候选不撤（fix2 拒绝、零改动），弱旧 id 的后记和事实仍不出现', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  later(dir, 'F')
  legacyFact(dir, 'F', '共用旧 id 事实')
  exp.setSealed(dir, { id: 'A', sealed: true })
  const before = snap(dir)
  refused(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), 'ERASE_SHARED_ALIAS')
  assert.deepEqual(snap(dir), before)
  assert.deepEqual(laterEvents.list(dir), [])
  assert.deepEqual(factKey.readFacts(dir).all, [])
  assert.deepEqual(exp.pendingLegacyEvents(dir), [])
})

test('旧版必败 自己指自己的别名：recall 不重复计数', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'A')])
  append(dir, 'recall-events.jsonl', { id: 'A', at, query: '一次' })
  assert.equal(exp.loadAll(dir)[0].recalls, 1)
})

test('旧版必败 审3-阻断1：共用旧 id 的两个候选都撤不了（fix2 拒绝、零改动），事件与 pending 不露出', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  later(dir, 'F', '始终不可见')
  legacyFact(dir, 'F', '始终不可见')
  exp.setSealed(dir, { id: 'A', sealed: true })
  const before = snap(dir)
  refused(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), 'ERASE_SHARED_ALIAS')
  refused(() => eraseExperience(dir, { id: 'B', reason: '测试', actor: 'test' }), 'ERASE_SHARED_ALIAS')
  assert.deepEqual(snap(dir), before)
  assert.deepEqual(laterEvents.list(dir), [])
  assert.deepEqual(factKey.readFacts(dir).all, [])
  assert.deepEqual(exp.pendingLegacyEvents(dir), [])
})

test('旧版必败 审3-阻断2：墓碑写完、删行之前，A 和 F 都看不见', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('F', '乙', 'G')])
  seal(dir, 'F')
  seal(dir, 'A')
  seal(dir, 'F', 'unseal')
  let middle = null
  const original = eraseInternals.beforeDelete
  eraseInternals.beforeDelete = () => { middle = exp.loadAll(dir).map((r) => r.id) }
  t.after(() => { eraseInternals.beforeDelete = original })
  eraseExperience(dir, { id: 'F', reason: '测试', actor: 'test' })
  assert.deepEqual(middle, [])
})

test('旧版必败 审3-阻断4：导入合并墓碑形成 HELD 时拒绝无声解封', (t) => {
  const target = dirOf(t, 'identity-target-')
  const source = dirOf(t, 'identity-source-')
  const out = dirOf(t, 'identity-export-')
  write(target, 'self-experience.jsonl', [row('A', '甲', 'F'), row('F', '乙', 'G')])
  eraseExperience(target, { id: 'F', reason: '测试', actor: 'test' })
  write(source, 'self-experience.jsonl', [row('A', '甲', 'F')])
  seal(source, 'F')
  const pkg = archive.exportArchive(source, out, { name: 'pkg' }).dir
  assert.throws(() => archive.importArchive(pkg, target, { force: true }), (e) => e.code === 'IMPORT_WOULD_UNSEAL' && e.count === 1 && !String(e.message).includes('A/F'))
})

test('旧版必败 审3-阻断5：seal(A)、unseal(F) 不能放出 A', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('A', '甲重复', 'G')])
  seal(dir, 'A')
  seal(dir, 'F', 'unseal')
  assert.equal(exp.setSealed(dir, { id: 'A', sealed: true }).noop, true)
  assert.deepEqual(exp.loadAll(dir), [])
})

// ================================================================ 语义保持

test('语义保持 审1-B1：seal(F)、unseal(F) 后甲乙都看得见', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  seal(dir, 'F')
  seal(dir, 'F', 'unseal')
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), ['A', 'B'])
})

test('语义保持 兼容例：then:false 走旧格式，旧格式 id:0 当没有 id', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [{ at, text: 'then false', then: false }, { at, text: 'id zero', id: 0 }])
  const rows = exp.loadAll(dir)
  assert.equal(rows.length, 2)
  assert.ok(rows.every((r) => r.legacy === true && r.then.text))
})

test('语义保持 坏封存日志：setSealed 追加，dryRun 回 noop:false', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲')])
  append(dir, 'seal-events.jsonl', { id: 'broken' })
  fs.appendFileSync(path.join(dir, 'seal-events.jsonl'), '{bad\n')
  const before = fs.readFileSync(path.join(dir, 'seal-events.jsonl'), 'utf8')
  assert.equal(exp.setSealed(dir, { id: 'A', sealed: true, dryRun: true }).noop, false)
  assert.equal(fs.readFileSync(path.join(dir, 'seal-events.jsonl'), 'utf8'), before)
  assert.equal(exp.setSealed(dir, { id: 'A', sealed: true }).noop, false)
  assert.ok(fs.readFileSync(path.join(dir, 'seal-events.jsonl'), 'utf8').length > before.length)
})

// ================================================================ 独立安全性质

test('独立安全 旧 id 只能挡不能放：只靠 F 挡住时 seal(A) 必须追加，unseal(F) 仍不放出', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F')])
  seal(dir, 'F')
  assert.equal(exp.setSealed(dir, { id: 'A', sealed: true }).noop, false)
  seal(dir, 'F', 'unseal')
  assert.deepEqual(exp.loadAll(dir), [])
})

test('独立安全 重复行共用旧 id：A/F、A/F 配 seal(A)、unseal(F)，A 看不见', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('A', '甲重复', 'F')])
  seal(dir, 'A')
  seal(dir, 'F', 'unseal')
  assert.deepEqual(exp.loadAll(dir), [])
})

test('独立安全 formerId 数组：配 seal(F) 也整库拒读', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [{ id: 'A', at, then: { text: '甲' }, formerId: ['F'] }])
  seal(dir, 'F')
  assert.throws(() => exp.loadAll(dir), (e) => e.code === 'EXPERIENCE_CORRUPT')
})

test('独立安全 混合历史：curHeldBy 未记录的乙仍被 seal(F) 挡住', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('B', '乙', 'F')])
  write(dir, 'tombstones.jsonl', [{ v: 1, id: 'F', ids: ['F'], at, reason: '', actor: 'old', hash: '0'.repeat(64), basis: { cur: 'F', curHeldBy: [], own: [], shared: [] } }])
  seal(dir, 'F')
  assert.deepEqual(exp.loadAll(dir), [])
})

test('独立安全 随机原始历史：弱旧 id 上的动作放不出任何身份（代码审2：替换升级对比的基线）', async (t) => {
  const { buildIdentityTable, sealState } = await import('../packages/core/lib/identity.js')
  let seed = 0x2468ace1
  const random = () => { seed = (seed * 1664525 + 1013904223) >>> 0; return seed / 2 ** 32 }
  const pick = (list) => list[Math.floor(random() * list.length)]
  // 固定的危险世界：A 有强旧 id F 和弱旧 id G（和 B 共用）；seal(F) 之后在弱旧 id 上 unseal(G)，A 仍然看不见
  {
    const table = buildIdentityTable([row('A', '甲', 'F'), row('A', '甲2', 'G'), row('B', '乙', 'G')])
    assert.deepEqual([...table.byCur.get('A').W], ['G'])
    const state = sealState(table, [{ id: 'F', action: 'seal', at }, { id: 'G', action: 'unseal', at }])
    assert.equal(state.byCur.get('A').isHidden, true)
  }
  const curs = ['C0', 'C1', 'C2']
  const olds = ['F0', 'F1', 'F2', 'F3']
  let compared = 0
  let withWeak = 0
  let releasingTried = 0
  for (let world = 0; world < 800; world += 1) {
    // 原始历史世界：重复行、共用旧 id、撞上别人当前 id 的旧 id、行内封存、新旧墓碑都可能有
    const records = []
    const n = 1 + Math.floor(random() * 6)
    for (let i = 0; i < n; i += 1) {
      const cur = pick(curs)
      const roll = random()
      const raw = roll < 0.6 ? pick(olds) : roll < 0.7 ? pick(curs) : ''
      records.push(row(cur, '正文' + i, raw === cur ? '' : raw, random() < 0.15 ? { sealed: { at, day: at.slice(0, 10), note: '' } } : {}))
    }
    const tombs = []
    if (random() < 0.4) {
      const k = pick([...curs, ...olds])
      tombs.push(random() < 0.5
        ? { v: 1, id: k, ids: [k], at, reason: '', actor: 't', hash: '0'.repeat(64), basis: { cur: k, curHeldBy: random() < 0.5 ? [pick(curs)] : [], own: random() < 0.5 ? [pick(olds)] : [], shared: [] } }
        : { v: 1, id: k, ids: [k, pick(olds)], at, reason: '', actor: 't', hash: '0'.repeat(64) })
    }
    const events = []
    const m = Math.floor(random() * 9)
    for (let i = 0; i < m; i += 1) events.push({ id: pick([...curs, ...olds]), action: random() < 0.55 ? 'seal' : 'unseal', at })
    const table = buildIdentityTable(records, tombs)
    const weak = [...table.W_all]
    if (!weak.length) continue
    withWeak += 1
    // 不看弱旧 id 上的任何动作时就看不见的身份，再往弱旧 id 上追加任意动作，也必须仍然看不见
    const core = sealState(table, events.filter((e) => !table.W_all.has(e.id)))
    const extra = []
    const k = 1 + Math.floor(random() * 4)
    for (let i = 0; i < k; i += 1) extra.push({ id: pick(weak), action: random() < 0.5 ? 'seal' : 'unseal', at })
    if (extra.some((e) => e.action === 'unseal')) releasingTried += 1
    const after = sealState(table, [...events, ...extra])
    for (const identity of table.identities) {
      if (!core.byCur.get(identity.cur).isHidden) continue
      assert.equal(after.byCur.get(identity.cur).isHidden, true, 'world ' + world + ' / ' + identity.cur + ' / ' + JSON.stringify({ records, tombs, events, extra }))
      compared += 1
    }
  }
  assert.ok(compared > 50, 'compared=' + compared)
  assert.ok(withWeak > 100 && releasingTried > 50, withWeak + '/' + releasingTried)
})

// ================================================================ 差分抓到的（Claude 12-19）：坏数据下的写入解析

test('差分-1 经历文件有坏行：用有歧义的旧 id 写入回找不到，不回歧义（① 1.9）', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  fs.appendFileSync(path.join(dir, 'self-experience.jsonl'), '{"broken":\n')
  const revised = exp.reviseExperience(dir, { id: 'F', thought: '不该写入' })
  assert.equal(revised.ok, false)
  assert.equal(revised.code, 'EXPERIENCE_NOT_FOUND')
  assert.equal(exp.reviseExperience(dir, { id: 'A', thought: '当前 id 照常' }).ok, true)
})

test('差分-2 封存日志有坏行：业务写用旧 id 回找不到，回执不交出当前 id；封存工具照常解析旧 id', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F')])
  seal(dir, 'A')
  fs.appendFileSync(path.join(dir, 'seal-events.jsonl'), '{"id":"broken",\n')
  let out
  try { out = exp.addExperience(dir, { text: '引用旧 id', refs: ['F'] }) } catch (e) { out = { error: String(e && e.message) } }
  assert.ok(out.error, '旧 id 引用必须被拒')
  assert.equal(JSON.stringify(out).includes('"A"'), false)
  const revised = exp.reviseExperience(dir, { id: 'F', thought: '不该写入' })
  assert.equal(revised.code, 'EXPERIENCE_NOT_FOUND')
  const sealed = exp.setSealed(dir, { id: 'F', sealed: true })
  assert.equal(sealed.ok, true, '封存是她的管理操作，旧 id 照常解析')
})

test('差分-3 墓碑有坏行：写入时也算坏数据，旧 id 回找不到', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F')])
  fs.appendFileSync(path.join(dir, 'tombstones.jsonl'), '{"v":1,\n')
  const revised = exp.reviseExperience(dir, { id: 'F', thought: '不该写入' })
  assert.equal(revised.code, 'EXPERIENCE_NOT_FOUND')
  const sealed = exp.setSealed(dir, { id: 'F', sealed: true })
  assert.equal(sealed.ok, false, '身份认不准时，封存也只认当前 id')
  assert.equal(exp.setSealed(dir, { id: 'A', sealed: true }).ok, true)
})

// ================================================================ 代码审第 1 轮

test('代码审1-阻断1：分页预热后写下撤回墓碑，缓存不得放出正文', async (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '不能从缓存漏出的正文', 'F')])
  const warmed = await exp.page(dir, { limit: 1 })
  assert.equal(warmed.rows[0].then.text, '不能从缓存漏出的正文')
  const original = eraseInternals.beforeDelete
  eraseInternals.beforeDelete = () => { throw new Error('模拟删行失败') }
  t.after(() => { eraseInternals.beforeDelete = original })
  assert.throws(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }))
  assert.deepEqual(exp.loadAll(dir), [])
  const page = await exp.page(dir, { limit: 1 })
  assert.deepEqual(page.rows, [])
  assert.equal(page.total, 0)
})

test('代码审1-阻断2：原始行伪造分类字段也不能丢掉 formerId', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '伪装成内部对象的正文', 'F', { ok: true, cur: 'A', v1: true })])
  seal(dir, 'F')
  assert.deepEqual(exp.loadAll(dir), [])
  assert.deepEqual(laterEvents.list(dir), [])
})

test('代码审1-阻断3：用弱旧键撤回（fix2：只认当前 id）回 ERASE_NEEDS_CURRENT_ID，零改动、不删事件', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  later(dir, 'F', '不能误删的后记')
  legacyFact(dir, 'F', '不能误删的事实')
  seal(dir, 'A')
  const before = snap(dir)
  assert.throws(() => eraseExperience(dir, { id: 'F', reason: '测试', actor: 'test' }), (e) => e.code === 'ERASE_NEEDS_CURRENT_ID' && !String(e.message).includes('"A"') && !/\bB\b/.test(e.message))
  assert.deepEqual(snap(dir), before)
})

for (const token of ['A', 'F']) {
  test('代码审1-阻断4：A/F 删行失败后按 ' + token + ' 重撤（fix2：墓碑让 F 变弱、或不是当前 id）拒绝、零改动', (t) => {
    const dir = dirOf(t)
    write(dir, 'self-experience.jsonl', [row('A', '甲', 'F')])
    later(dir, 'F', '重试不该被别的规则带走的后记')
    const original = eraseInternals.beforeDelete
    eraseInternals.beforeDelete = () => { throw new Error('模拟第一次删行失败') }
    t.after(() => { eraseInternals.beforeDelete = original })
    assert.throws(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }))
    eraseInternals.beforeDelete = original
    assert.deepEqual(exp.loadAll(dir), [], '墓碑留着，A 是 retired')
    const before = snap(dir)
    refused(() => eraseExperience(dir, { id: token, reason: '测试', actor: 'test' }), token === 'A' ? 'ERASE_SHARED_ALIAS' : 'ERASE_NEEDS_CURRENT_ID')
    assert.deepEqual(snap(dir), before)
  })
}

test('代码审1-阻断4：没有旧 id 的经历删行失败后，按当前 id 重撤能删干净（哈希核对过）', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲'), row('B', '乙')])
  later(dir, 'A', '重试必须删掉的后记')
  const original = eraseInternals.beforeDelete
  eraseInternals.beforeDelete = () => { throw new Error('模拟第一次删行失败') }
  t.after(() => { eraseInternals.beforeDelete = original })
  assert.throws(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }))
  eraseInternals.beforeDelete = original
  const again = eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' })
  assert.equal(again.resurrected, true)
  assert.deepEqual(exp.loadAll(dir, FULL).map((r) => r.id), ['B'])
  assert.deepEqual(laterEvents.readAll(dir, FULL).rows, [])
  assert.equal(fs.readFileSync(path.join(dir, 'tombstones.jsonl'), 'utf8').trim().split('\n').length, 1, '重撤不写第二条墓碑')
})

test('代码审1-阻断5：撤回、想起、事实和 MCP refs 都先验证原始键', async (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲')])
  for (const id of [' A ', ['A']]) {
    assert.throws(() => eraseExperience(dir, { id, reason: '测试', actor: 'test' }), (e) => e.code === 'INVALID_EXPERIENCE_KEY')
    assert.equal(exp.markRecalled(dir, id), false)
    assert.throws(() => factKey.setFact(dir, { key: 'x.y', value: '不该写入', expId: id }), (e) => e.code === 'INVALID_EXPERIENCE_KEY')
  }
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), ['A'])
  const { buildTools } = await import('../packages/core/bin/whale-memory-mcp.mjs')
  const tools = buildTools({ mem: dir, data: dir, lang: 'zh', owner: false, imagined: false, similarCheck: false })
  const memoryWrite = tools.find((tool) => tool.name === 'memory_write')
  assert.throws(() => memoryWrite.run({ text: '不该写入', refs: [['A']] }), (e) => e.code === 'INVALID_EXPERIENCE_KEY')
})

test('代码审1-阻断3：共用弱键的两头（fix2）：撤回 A 回 ERASE_SHARED_ALIAS，撤回 F 回 ERASE_NEEDS_CURRENT_ID，都零改动', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  later(dir, 'F', '共用弱键上的后记')
  exp.setSealed(dir, { id: 'B', sealed: true })
  const before = snap(dir)
  refused(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), 'ERASE_SHARED_ALIAS')
  refused(() => eraseExperience(dir, { id: 'F', reason: '测试', actor: 'test' }), 'ERASE_NEEDS_CURRENT_ID')
  assert.deepEqual(snap(dir), before)
})

test('代码审1-阻断5：MCP 给合法数组 refs 和字符串 refs 都照常写入', async (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲'), row('B', '乙')])
  const { buildTools } = await import('../packages/core/bin/whale-memory-mcp.mjs')
  const tools = buildTools({ mem: dir, data: dir, lang: 'zh', owner: false, imagined: false, similarCheck: false })
  const memoryWrite = tools.find((tool) => tool.name === 'memory_write')
  const byArray = memoryWrite.run({ text: '从甲想到的', refs: ['A'] })
  assert.equal(byArray.ok, true, JSON.stringify(byArray))
  assert.deepEqual(byArray.refs, ['A'])
  const byString = memoryWrite.run({ text: '从甲乙想到的', refs: 'A,B' })
  assert.deepEqual(byString.refs, ['A', 'B'])
  assert.throws(() => memoryWrite.run({ text: '不该写入', refs: [' A'] }), (e) => e.code === 'INVALID_EXPERIENCE_KEY')
})

// 应改 6：正常的同源备份恢复不许误拒
for (const withStore of [false, true]) {
  const name = '代码审1-应改6：A 独占 F、F 有后记，备份后撤回 A 再恢复，按 basis 和哈希认领，不误拒' + (withStore ? '（JSONL + 库）' : '（只有 JSONL）')
  const run = withStore ? sq : test
  run(name, async (t) => {
    const mem = dirOf(t, 'identity-mem-')
    const out = dirOf(t, 'identity-export-')
    write(mem, 'self-experience.jsonl', [row('A', '甲正文', 'F'), row('B', '乙正文')])
    later(mem, 'F', '挂在 F 上的后记')
    if (withStore) migrate(mem)
    const pkg = archive.exportArchive(mem, out, { name: 'pkg' }).dir
    const erased = eraseExperience(mem, { id: 'A', reason: '测试', actor: 'test' })
    assert.equal(erased.removed.later, 1)
    const tomb = JSON.parse(fs.readFileSync(path.join(mem, 'tombstones.jsonl'), 'utf8').trim())
    assert.deepEqual(tomb.basis.own, ['F'])
    archive.importArchive(pkg, mem, { force: true })
    assert.deepEqual(exp.loadAll(mem, FULL).map((r) => r.id), ['B'])
    assert.deepEqual(laterEvents.readAll(mem, FULL).rows, [])
    assert.equal(fs.readFileSync(path.join(mem, 'self-experience.jsonl'), 'utf8').includes('甲正文'), false)
    if (withStore) {
      // 统一身份 ③ 3.2：恢复备份后文件身份（版本键）变了，库按过期拒读，要先跑无损重签。
      // 重签逐行比对 JSONL 和库，库里还剩 A 就会拒签，所以下面这条断言照样有效。
      const { resignStorage } = await import('../packages/core/lib/ops/resign-storage.js')
      await resignStorage(mem, { write: true })
      assert.deepEqual(exp.loadAll(mem, { ...FULL, backend: 'sqlite' }).map((r) => r.id), ['B'])
    }
  })
}

sq('代码审1-应改7：库里已提交删除后审计失败，不把 JSONL 放回去，错误保留 erased:true', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '要撤回的甲'), row('B', '乙')])
  migrate(dir)
  const original = eraseInternals.auditRecord
  eraseInternals.auditRecord = () => { throw new Error('模拟审计写失败') }
  t.after(() => { eraseInternals.auditRecord = original })
  assert.throws(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), (e) => e.code === 'ERASE_AUDIT_FAILED' && e.erased === true)
  assert.equal(fs.readFileSync(path.join(dir, 'self-experience.jsonl'), 'utf8').includes('要撤回的甲'), false, 'JSONL 不能被放回去')
  assert.deepEqual(exp.loadAll(dir, FULL).map((r) => r.id), ['B'])
  assert.deepEqual(exp.loadAll(dir, { ...FULL, backend: 'sqlite' }).map((r) => r.id), ['B'], '两端一致')
})

test('代码审1-应改8：经历有坏行时撤回整次拒绝（fix2 回到第 3 轮做法），当前 id 和旧 id 都零改动', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙')])
  fs.appendFileSync(path.join(dir, 'self-experience.jsonl'), '{"broken":\n')
  later(dir, 'F', '强旧键上的后记')
  const before = snap(dir)
  refused(() => eraseExperience(dir, { id: 'F', reason: '测试', actor: 'test' }), 'ERASE_RECORDS_CORRUPT')
  refused(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), 'ERASE_RECORDS_CORRUPT')
  assert.deepEqual(snap(dir), before)
})

test('代码审1-应改8：墓碑有坏行时撤回整次拒绝（fix2），零改动', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲'), row('B', '乙')])
  fs.appendFileSync(path.join(dir, 'tombstones.jsonl'), '{"v":1,\n')
  const before = snap(dir)
  refused(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), 'ERASE_TOMBSTONES_CORRUPT')
  assert.deepEqual(snap(dir), before)
})

test('代码审1-应改8：墓碑有坏行时默认读取拒读，抢救开关下 iterate / page 照常读', async (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲'), row('B', '乙')])
  fs.appendFileSync(path.join(dir, 'tombstones.jsonl'), '{"v":1,\n')
  assert.throws(() => exp.loadAll(dir), (e) => e.code === 'TOMBSTONES_CORRUPT')
  await assert.rejects(exp.page(dir, { limit: 5 }), (e) => e.code === 'TOMBSTONES_CORRUPT')
  const iterated = []
  for await (const one of exp.iterate(dir, { allowCorrupt: true })) iterated.push(one.id)
  assert.deepEqual(iterated, ['A', 'B'])
  const paged = await exp.page(dir, { limit: 5, allowCorrupt: true })
  assert.deepEqual(paged.rows.map((r) => r.id), ['A', 'B'])
})

for (const backend of ['file', 'sqlite']) {
  const run = backend === 'sqlite' ? sq : test
  run('代码审1-应改8（② 改判）：身份认不准时写前查相近走展示门禁、不写入（' + backend + '）', (t) => {
    const dir = dirOf(t)
    const text = '今天傍晚去码头看了灯塔，风很大'
    exp.addExperience(dir, { text })
    if (backend === 'sqlite') migrate(dir)
    const opts = backend === 'sqlite' ? { backend: 'sqlite' } : {}
    const control = exp.addExperienceChecked(dir, { text }, opts)
    assert.equal(control.written, false, '对照：数据好的时候能查到相近')
    fs.appendFileSync(path.join(dir, 'tombstones.jsonl'), '{"v":1,\n')
    const file = path.join(dir, 'self-experience.jsonl')
    const before = fs.readFileSync(file)
    assert.throws(() => exp.addExperienceChecked(dir, { text }, opts), (e) => e.code === 'TOMBSTONES_CORRUPT')
    assert.ok(fs.readFileSync(file).equals(before))
  })
}

test('代码审1-应改9：旧格式行内的想起次数在没有事件时照常读出', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [{ at, text: '旧格式那条', recalls: 2, lastRecalledAt: '2026-01-03T00:00:00.000Z' }])
  const [one] = exp.loadAll(dir)
  assert.equal(one.recalls, 2)
  assert.equal(one.lastRecalledAt, '2026-01-03T00:00:00.000Z')
})

test('代码审1-应改9：想起迁移按身份回填；无 id 旧格式行不生成空键，S 上已有事件时不重复回填', async (t) => {
  const { migrate: migrateRecall } = await import('../tools/migrate-recall-events.mjs')
  const dataDir = dirOf(t, 'identity-data-')
  const mem = path.join(dataDir, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  write(mem, 'self-experience.jsonl', [{ at, text: '旧格式那条', recalls: 2 }, row('A', '甲', 'F', { recalls: 3 })])
  append(mem, 'recall-events.jsonl', { id: 'F', at, query: '一次' })
  const readCounts = () => Object.fromEntries(exp.loadAll(mem, FULL).map((r) => [r.id, r.recalls || 0]))
  const before = readCounts()
  assert.equal(before.A, 1, '读取端：S 上有事件时不看行内')
  const dry = migrateRecall({ dataDir, apply: false })
  assert.deepEqual(dry.conflicts, ['F'])
  assert.equal(dry.eventsToCreate, 2)
  const out = migrateRecall({ dataDir, apply: true, force: true })
  assert.equal(out.ok, true, JSON.stringify(out))
  const events = fs.readFileSync(path.join(mem, 'recall-events.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.ok(events.every((e) => typeof e.id === 'string' && e.id.length > 0), '不生成空键')
  assert.equal(events.filter((e) => e.id === 'A').length, 0, 'A 不回填')
  assert.deepEqual(readCounts(), before)
})

test('代码审1-应改9：后记迁移按真实行序校验，同刻 F 先 A 后的合法文件不误判', async (t) => {
  const { migrate: migrateLater } = await import('../tools/migrate-later-events.mjs')
  const dataDir = dirOf(t, 'identity-data-')
  const mem = path.join(dataDir, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  write(mem, 'self-experience.jsonl', [row('A', '甲', 'F', { later: [{ at: '2026-01-01T00:00:00.000Z', thought: '行内' }] })])
  later(mem, 'F', '先写在 F 上')
  later(mem, 'A', '后写在 A 上')
  const want = ['行内', '先写在 F 上', '后写在 A 上']
  assert.deepEqual(exp.loadAll(mem)[0].later.map((l) => l.thought), want)
  const out = migrateLater({ dataDir, apply: true })
  assert.equal(out.ok, true, JSON.stringify(out))
  assert.deepEqual(exp.loadAll(mem)[0].later.map((l) => l.thought), want)
})

test('代码审1-应改10：doctor 不再做升级前后对比（fix2 第 11 条）；seal(F)、unseal(B) 不报没封先解', async (t) => {
  const { runDoctor } = await import('../packages/core/lib/ops/doctor.js')
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('F', '乙', 'G'), row('B', '丙', 'H')])
  seal(dir, 'F')
  seal(dir, 'H')
  seal(dir, 'B', 'unseal')
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), ['A', 'B'])
  const report = runDoctor(dir)
  const upgrade = report.checks.find((c) => c.name === '身份与升级诊断')
  assert.equal(upgrade.ok, true)
  assert.doesNotMatch(upgrade.detail, /恢复可见|新挡住|归属变化/)
  const sealCheck = report.checks.find((c) => c.name === '封存一致性')
  assert.equal(sealCheck.ok, true, sealCheck.detail)
})

test('代码审1-应改10：doctor 的身份诊断只报坏行、坏墓碑、retired 的条数', async (t) => {
  const { runDoctor } = await import('../packages/core/lib/ops/doctor.js')
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲'), row('C', '丙')])
  write(dir, 'tombstones.jsonl', [{ v: 1, id: 'C', ids: ['C'], at, reason: '', actor: 'old', hash: '0'.repeat(64) }])
  const upgrade = runDoctor(dir).checks.find((c) => c.name === '身份与升级诊断')
  assert.equal(upgrade.detail, '经历坏行 0 / 坏墓碑 0 / retired 1')
})

for (const kind of ['fact', 'unfinished', 'link']) {
  test('代码审1-应改11：弱键 F 上只有 ' + kind + ' 事件时，pendingLegacyEvents 也要报这一组', (t) => {
    const dir = dirOf(t)
    write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
    if (kind === 'fact') legacyFact(dir, 'F', '只有事实')
    if (kind === 'unfinished') append(dir, 'unfinished-events.jsonl', { id: 'F', at, day: at.slice(0, 10), choice: 'done', note: '' })
    if (kind === 'link') append(dir, 'link-events.jsonl', { from: 'F', to: 'A', at, day: at.slice(0, 10), reason: '只有联想' })
    assert.deepEqual(exp.pendingLegacyEvents(dir).map((g) => [g.id, g.candidates]), [['F', ['A', 'B']]])
  })
}

// ================================================================ 代码审第 2 轮（brief-fix2-conservative：拿不准就拒绝、零改动）

test('代码审2-阻断1：A/F、B/F，F 有后记，依次撤回 A、B、F 都拒绝、零改动，共用后记留着', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  later(dir, 'F', '共用的后记')
  const before = snap(dir)
  refused(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), 'ERASE_SHARED_ALIAS')
  refused(() => eraseExperience(dir, { id: 'B', reason: '测试', actor: 'test' }), 'ERASE_SHARED_ALIAS')
  refused(() => eraseExperience(dir, { id: 'F', reason: '测试', actor: 'test' }), 'ERASE_NEEDS_CURRENT_ID')
  assert.deepEqual(snap(dir), before)
})

test('代码审2-阻断1：A/F 本身是坏行时按 F 撤回，整次拒绝、零改动，不当孤儿清理', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [{ id: 'A', at, then: { text: '甲', refs: 'B' }, formerId: 'F' }, row('B', '乙')])
  later(dir, 'F', '坏行旧键上的后记')
  const before = snap(dir)
  refused(() => eraseExperience(dir, { id: 'F', reason: '测试', actor: 'test' }), 'ERASE_RECORDS_CORRUPT')
  assert.deepEqual(snap(dir), before)
})

test('代码审2-阻断1：表里谁也没有、墓碑也没记的键，回「没有这条」且零改动，不清孤儿事件', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('B', '乙')])
  later(dir, 'Z', '孤儿后记')
  const before = snap(dir)
  const result = eraseExperience(dir, { id: 'Z', reason: '测试', actor: 'test' })
  assert.equal(result.alreadyGone, true)
  assert.equal(result.tombstone, false)
  assert.deepEqual(snap(dir), before)
})

test('代码审2-阻断2：旧墓碑记 A 独占 F，现有 A/F、B/F（A 首行哈希吻合）：撤回 F、A 都拒绝、零改动', (t) => {
  const dir = dirOf(t)
  const aLine = JSON.stringify(row('A', '甲', 'F'))
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  later(dir, 'F', '现在共用的后记')
  write(dir, 'tombstones.jsonl', [tombOf('A', aLine, { ids: ['A', 'F'], basis: { cur: 'A', curHeldBy: [], own: ['F'], shared: [] } })])
  const before = snap(dir)
  refused(() => eraseExperience(dir, { id: 'F', reason: '测试', actor: 'test' }), 'ERASE_NEEDS_CURRENT_ID')
  refused(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), 'ERASE_SHARED_ALIAS')
  assert.deepEqual(snap(dir), before)
})

test('代码审2-阻断2：墓碑只记 A/F，复活时多了一行 A/G：重撤 A 拒绝、零改动，G 的后记仍看不见', (t) => {
  const dir = dirOf(t)
  const aLine = JSON.stringify(row('A', '甲', 'F'))
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('A', '甲复活的另一行', 'G')])
  later(dir, 'G', 'G 上的后记')
  write(dir, 'tombstones.jsonl', [tombOf('A', aLine, { ids: ['A', 'F'], basis: { cur: 'A', curHeldBy: [], own: ['F'], shared: [] } })])
  assert.deepEqual(laterEvents.list(dir), [])
  const before = snap(dir)
  refused(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), 'ERASE_SHARED_ALIAS')
  assert.deepEqual(snap(dir), before)
  assert.deepEqual(laterEvents.list(dir), [], 'G 的后记不能从看不见变成看得见')
})

test('代码审2-阻断2：重撤只删现在的 S——墓碑只记 A，复活行 A、A/G（G 强）：重撤后 G 的后记也删掉，不会露出来', (t) => {
  const dir = dirOf(t)
  const aLine = JSON.stringify(row('A', '甲'))
  write(dir, 'self-experience.jsonl', [row('A', '甲'), row('A', '甲的重复行', 'G'), row('B', '乙')])
  later(dir, 'G', 'G 上的后记')
  write(dir, 'tombstones.jsonl', [tombOf('A', aLine, { basis: { cur: 'A', curHeldBy: [], own: [], shared: [] } })])
  const result = eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' })
  assert.equal(result.resurrected, true)
  assert.equal(result.removed.records, 2)
  assert.deepEqual(exp.loadAll(dir, FULL).map((r) => r.id), ['B'])
  assert.deepEqual(laterEvents.readAll(dir, FULL).rows, [])
  assert.equal(fs.readFileSync(path.join(dir, 'tombstones.jsonl'), 'utf8').trim().split('\n').length, 1)
})

test('代码审2-阻断2：重撤时首行哈希和墓碑对不上，拒绝、零改动', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '复活时内容变了'), row('B', '乙')])
  write(dir, 'tombstones.jsonl', [tombOf('A', JSON.stringify(row('A', '当初撤回的那行')), { basis: { cur: 'A', curHeldBy: [], own: [], shared: [] } })])
  const before = snap(dir)
  refused(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), 'ERASE_RETIRED_UNVERIFIED')
  assert.deepEqual(snap(dir), before)
})

// 导入：target 是现有目录（带墓碑），pkg 是备份；拒绝时 target 和它所在的上一级目录都不许有任何变化
const importCase = (t, sourceRows, sourceLater, targetTombs) => {
  const parent = dirOf(t, 'identity-import-')
  const source = path.join(parent, 'source')
  const target = path.join(parent, 'target')
  const out = path.join(parent, 'out')
  for (const d of [source, target, out]) fs.mkdirSync(d)
  write(source, 'self-experience.jsonl', sourceRows)
  for (const [id, text] of sourceLater) later(source, id, text)
  const pkg = archive.exportArchive(source, out, { name: 'pkg' }).dir
  for (const name of fs.readdirSync(source)) fs.copyFileSync(path.join(source, name), path.join(target, name))
  write(target, 'tombstones.jsonl', targetTombs)
  return { parent, target, pkg, before: snap(parent) }
}

test('代码审2-阻断3：备份 A/F、B/F，F 有后记，墓碑只记 A 且哈希吻合：剔掉 A 后 F 会归 B 露出来，拒绝导入、零改动', (t) => {
  const c = importCase(t, [row('A', '甲', 'F'), row('B', '乙', 'F')], [['F', '共用的后记']], [tombOf('A', JSON.stringify(row('A', '甲', 'F')))])
  assert.throws(() => archive.importArchive(c.pkg, c.target, { force: true }), (e) => e.code === 'IMPORT_WOULD_UNSEAL' && e.count >= 1)
  assert.deepEqual(snap(c.parent), c.before)
})

test('代码审2-阻断4：旧墓碑 ids:[A,F]、哈希属于 A，备份只有当前 id 为 F 的另一条：证明不了，拒绝导入、零改动', (t) => {
  const c = importCase(t, [row('F', '另一条经历')], [['F', '另一条的后记']], [tombOf('A', JSON.stringify(row('A', '甲', 'F')), { ids: ['A', 'F'] })])
  assert.throws(() => archive.importArchive(c.pkg, c.target, { force: true }), (e) => e.code === 'IMPORT_TOMBSTONE_UNCERTAIN' && e.count === 1)
  assert.deepEqual(snap(c.parent), c.before)
})

test('代码审2-应改5：同源恢复，A/F、A/G 两个物理行、G 有后记：按身份核首行哈希，剔掉 A 和 G 的后记，导入通过', (t) => {
  const mem = dirOf(t, 'identity-mem-')
  const out = dirOf(t, 'identity-export-')
  write(mem, 'self-experience.jsonl', [row('A', '甲', 'F'), row('A', '甲的第二行', 'G'), row('B', '乙')])
  later(mem, 'G', 'G 上的后记')
  later(mem, 'B', '乙的后记')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' }).dir
  const erased = eraseExperience(mem, { id: 'A', reason: '测试', actor: 'test' })
  assert.equal(erased.removed.records, 2)
  archive.importArchive(pkg, mem, { force: true })
  assert.deepEqual(exp.loadAll(mem, FULL).map((r) => r.id), ['B'])
  assert.deepEqual(laterEvents.readAll(mem, FULL).rows.map((r) => r.id), ['B'])
})

test('代码审2-应改5：A/F、F/G 撤回 F 后恢复：A 的旧 id F 在墓碑里、又证明不了，按保守规则拒绝导入、零改动', (t) => {
  const mem = dirOf(t, 'identity-mem-')
  const out = dirOf(t, 'identity-export-')
  write(mem, 'self-experience.jsonl', [row('A', '甲', 'F'), row('F', '乙', 'G')])
  later(mem, 'F', 'F 自己的后记')
  const pkg = archive.exportArchive(mem, out, { name: 'pkg' }).dir
  eraseExperience(mem, { id: 'F', reason: '测试', actor: 'test' })
  const before = snap(mem)
  assert.throws(() => archive.importArchive(pkg, mem, { force: true }), (e) => e.code === 'IMPORT_TOMBSTONE_UNCERTAIN' && e.count === 1)
  assert.deepEqual(snap(mem), before)
})

test('代码审2-应改6：seal(F) → unseal(A) → 撤回 A 之后，doctor 不报 A 没封先解；也不再报升级对比', async (t) => {
  const { runDoctor } = await import('../packages/core/lib/ops/doctor.js')
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'H'), row('C', '丙', 'H')])
  seal(dir, 'F')
  seal(dir, 'A', 'unseal')
  seal(dir, 'H')
  eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' })
  const report = runDoctor(dir)
  const sealCheck = report.checks.find((c) => c.name === '封存一致性')
  assert.equal(sealCheck.ok, true, sealCheck.detail)
  const upgrade = report.checks.find((c) => c.name === '身份与升级诊断')
  assert.doesNotMatch(upgrade.detail, /新挡住|恢复可见/)
})

test('代码审2-应改7：弱键上只有一条不合法的未完事件，pendingLegacyEvents 不报假组', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  append(dir, 'unfinished-events.jsonl', { id: 'F', at, day: at.slice(0, 10), choice: 'invalid', note: '' })
  append(dir, 'link-events.jsonl', { from: 'F', to: 'A', at, day: at.slice(0, 10) })
  assert.deepEqual(exp.pendingLegacyEvents(dir), [])
})

test('代码审2-应改7：事实文件有坏行时，pendingLegacyEvents 照事实的规则报 FACT_EVENTS_CORRUPT', (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙', 'F')])
  legacyFact(dir, 'F', '合法事实')
  fs.appendFileSync(path.join(dir, 'fact-events.jsonl'), '{"bad":\n')
  assert.throws(() => exp.pendingLegacyEvents(dir), (e) => e.code === 'FACT_EVENTS_CORRUPT')
})

// ================================================================ 代码审第 3 轮

// 五类事件，各写一行挂在 F 上的合法事件；sealed: true 时带行内封存标记
const eventOnF = (dir, kind, { sealed = false } = {}) => {
  const mark = sealed ? { sealed: true } : {}
  if (kind === 'later') append(dir, 'later-events.jsonl', { id: 'F', at, day: at.slice(0, 10), thought: 'F 上的后记', ...mark })
  if (kind === 'recall') append(dir, 'recall-events.jsonl', { id: 'F', at, query: 'F 上的想起', ...mark })
  if (kind === 'unfinished') append(dir, 'unfinished-events.jsonl', { id: 'F', at, day: at.slice(0, 10), choice: 'done', note: '', ...mark })
  if (kind === 'link') append(dir, 'link-events.jsonl', { from: 'F', to: 'C', at, day: at.slice(0, 10), reason: 'F 上的联想', ...mark })
  if (kind === 'fact') {
    // ② 之后 setFact 会解析键、拒绝写到弱旧 id 上，所以这里直接写一行合法的原始事实事件来布置场景
    append(dir, 'fact-events.jsonl', { v: 1, type: 'fact_set', id: 'fact_on_F', key: 'x.y', value: 'F 上的事实', at, day: at.slice(0, 10), expId: 'F', ...mark })
  }
}
const EVENT_KINDS = ['later', 'recall', 'unfinished', 'link', 'fact']

// 导入用例的通用布置：source 导出成 pkg，target 是 source 的副本再加墓碑；拒绝时 parent 整棵树逐字节不变
const importCase3 = (t, rows, addEvents, targetTombs) => {
  const parent = dirOf(t, 'identity-import3-')
  const source = path.join(parent, 'source')
  const target = path.join(parent, 'target')
  const out = path.join(parent, 'out')
  for (const d of [source, target, out]) fs.mkdirSync(d)
  write(source, 'self-experience.jsonl', rows)
  addEvents(source)
  const pkg = archive.exportArchive(source, out, { name: 'pkg' }).dir
  for (const name of fs.readdirSync(source)) fs.copyFileSync(path.join(source, name), path.join(target, name))
  write(target, 'tombstones.jsonl', targetTombs)
  return { parent, target, pkg, before: snap(parent) }
}

for (const kind of EVENT_KINDS) {
  test('代码审3-阻断1：F 上的 ' + kind + ' 事件带 sealed:true，剔掉 A 后会归 B，导入复核照样拒绝、零改动', (t) => {
    const c = importCase3(t, [row('A', '甲', 'F'), row('B', '乙', 'F'), row('C', '丙')], (dir) => eventOnF(dir, kind, { sealed: true }),
      [tombOf('A', JSON.stringify(row('A', '甲', 'F')))])
    assert.throws(() => archive.importArchive(c.pkg, c.target, { force: true }), (e) => e.code === 'IMPORT_WOULD_UNSEAL' && e.count >= 1)
    assert.deepEqual(snap(c.parent), c.before)
  })
}

const badLine = {
  later: { id: 'A', at, day: at.slice(0, 10) },
  recall: { id: 'A B', at, query: '键不合法' },
  unfinished: { id: 'A', at, day: at.slice(0, 10), choice: 'invalid', note: '' },
  link: { from: 'A', to: 'B', at, day: at.slice(0, 10) },
  fact: { expId: 'A' }
}
for (const kind of EVENT_KINDS) {
  test('代码审3-阻断2：' + kind + ' 文件里有解析得了、但模块判不合格的行，撤回整次拒绝、零改动', (t) => {
    const dir = dirOf(t)
    write(dir, 'self-experience.jsonl', [row('A', '甲'), row('B', '乙')])
    if (kind === 'fact') factKey.setFact(dir, { key: 'x.y', value: '乙的事实', expId: 'B' })
    append(dir, kind + '-events.jsonl', badLine[kind])
    const before = snap(dir)
    refused(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), 'ERASE_EVENTS_CORRUPT')
    assert.deepEqual(snap(dir), before)
  })
}

test('代码审3-阻断2：导入要剔行时，事实文件里的坏行归属确认不了，拒绝导入、零改动', (t) => {
  const c = importCase3(t, [row('A', '甲'), row('B', '乙')], (dir) => {
    factKey.setFact(dir, { key: 'x.y', value: '乙的事实', expId: 'B' })
    append(dir, 'fact-events.jsonl', { expId: 'A' })
  }, [tombOf('A', JSON.stringify(row('A', '甲')), { basis: { cur: 'A', curHeldBy: [], own: [], shared: [] } })])
  assert.throws(() => archive.importArchive(c.pkg, c.target, { force: true }), (e) => e.code === 'IMPORT_FACTS_CORRUPT' && e.count === 1)
  assert.deepEqual(snap(c.parent), c.before)
})

test('代码审3-应改1：两条墓碑都记 A，一条哈希吻合、一条不吻合：证明不了，拒绝导入、零改动', (t) => {
  const aLine = JSON.stringify(row('A', '甲'))
  const c = importCase3(t, [row('A', '甲'), row('B', '乙')], (dir) => later(dir, 'A', 'A 的后记'), [
    tombOf('A', aLine, { basis: { cur: 'A', curHeldBy: [], own: [], shared: [] } }),
    tombOf('A', JSON.stringify(row('A', '别的内容')))
  ])
  assert.throws(() => archive.importArchive(c.pkg, c.target, { force: true }), (e) => e.code === 'IMPORT_TOMBSTONE_UNCERTAIN' && e.count === 1)
  assert.deepEqual(snap(c.parent), c.before)
})

test('代码审3-应改1：对照——只有一条墓碑、哈希吻合时照常剔掉 A、导入通过', (t) => {
  const c = importCase3(t, [row('A', '甲'), row('B', '乙')], (dir) => later(dir, 'A', 'A 的后记'),
    [tombOf('A', JSON.stringify(row('A', '甲')), { basis: { cur: 'A', curHeldBy: [], own: [], shared: [] } })])
  archive.importArchive(c.pkg, c.target, { force: true })
  assert.deepEqual(exp.loadAll(c.target, FULL).map((r) => r.id), ['B'])
  assert.deepEqual(laterEvents.readAll(c.target, FULL).rows, [])
})

test('代码审3-应改2：对不存在的目录撤回，回「没有这条」，不建目录', (t) => {
  const parent = dirOf(t, 'identity-nodir-')
  const before = snap(parent)
  const result = eraseExperience(path.join(parent, 'a', 'b'), { id: 'A', reason: '测试', actor: 'test' })
  assert.equal(result.alreadyGone, true)
  assert.equal(result.tombstone, false)
  assert.deepEqual(snap(parent), before)
})

test('代码审3-应改2：导入到还不存在的多层目录、被拒绝时，不留下新建的父目录', (t) => {
  const parent = dirOf(t, 'identity-import-parents-')
  const source = path.join(parent, 'source')
  const out = path.join(parent, 'out')
  fs.mkdirSync(source)
  fs.mkdirSync(out)
  write(source, 'self-experience.jsonl', [row('F', '另一条经历')])
  write(source, 'tombstones.jsonl', [tombOf('A', JSON.stringify(row('A', '甲', 'F')), { ids: ['A', 'F'] })])
  const pkg = archive.exportArchive(source, out, { name: 'pkg' }).dir
  const before = snap(parent)
  assert.throws(() => archive.importArchive(pkg, path.join(parent, 'new1', 'new2', 'mem'), { force: true }), (e) => e.code === 'IMPORT_TOMBSTONE_UNCERTAIN')
  assert.deepEqual(snap(parent), before)
})

sq('代码审3-应改2：库里能事先看出的归属冲突（旧 id 被另一条记录当主键）在写墓碑之前就拒绝，不留墓碑', async (t) => {
  const dir = dirOf(t)
  write(dir, 'self-experience.jsonl', [row('A', '甲', 'F'), row('B', '乙')])
  migrate(dir)
  const { openBackend } = await import('../packages/core/lib/storage/backend.js')
  const be = await openBackend({ kind: 'sqlite', dir })
  await be.append(row('F', '只在库里、主键恰好是 F 的另一条'))
  await be.close()
  // 库文件打开时 SQLite 可能动 -wal / -shm 和文件头：库按内容核，其余文件逐字节比
  const files = () => Object.fromEntries(Object.entries(snap(dir)).filter(([name]) => !name.startsWith('memory.sqlite')))
  const before = files()
  // 统一身份 ③ 3.1：原始库写入（be.append）在同一事务里作废 sources，sqlite 默认读取从此拒读（STORAGE_STALE）。
  // 所以库里的内容改用原始后端读来核：撤回被拒前后，库里的记录一条不少、一条不多。
  const rawIds = async () => { const raw = await openBackend({ kind: 'sqlite', dir }); try { return (await raw.all()).map((r) => r.id).sort() } finally { await raw.close() } }
  const storeBefore = await rawIds()
  assert.ok(storeBefore.includes('F') && storeBefore.includes('A'), '夹具：库里有 A 和主键为 F 的另一条')
  refused(() => eraseExperience(dir, { id: 'A', reason: '测试', actor: 'test' }), 'ERASE_STORE_RECORD_CONFLICT')
  assert.deepEqual(files(), before)
  assert.equal(fs.existsSync(path.join(dir, 'tombstones.jsonl')), false, '没写墓碑')
  assert.deepEqual(await rawIds(), storeBefore)
  assert.deepEqual(exp.loadAll(dir).map((r) => r.id), ['A', 'B'], 'A 默认仍看得见（没有变成 retired）')
})
