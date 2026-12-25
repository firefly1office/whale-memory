// 封存默认就挡（0.43）第 1 轮审稿的回归用例：每一条都对着审稿里的一个阻断 / 应改项（B1–B7、M2–M6、M10、S2、S4）。
// 全部用临时目录和虚构文字；SQLite 那几条在没有 node:sqlite 的 Node 上跳过。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as unfinishedEvents from '../packages/core/lib/unfinished-events.js'
import * as linkEvents from '../packages/core/lib/link-events.js'
import * as laterEvents from '../packages/core/lib/later-events.js'
import * as recallEvents from '../packages/core/lib/recall-events.js'
import * as factKey from '../packages/core/lib/fact-key.js'
import * as sealEvents from '../packages/core/lib/seal-events.js'
import * as waking from '../packages/core/lib/waking.js'
import * as book from '../packages/core/lib/book.js'
import { buildAdjacency, expandHits } from '../packages/core/lib/graph-expand.js'
import { hybridRank, topicFocus } from '../packages/core/lib/hybrid-recall.js'
import { latestRows } from '../packages/core/lib/unfinished-events.js'
import { linksRows } from '../packages/core/lib/link-events.js'
import { changedSince, renderChanged } from '../packages/core/lib/changed.js'
import { buildCueTable, createCueGate, lookupCues } from '../packages/core/lib/cue-table.js'
import { surface } from '../packages/core/lib/injection.js'
import { readIdentityTable } from '../packages/core/lib/record-identity.js'
import { isGroupScope, isPrivateScope } from '../packages/core/lib/scope-key.js'
import { pickPersonCard } from '../packages/core/lib/person-card.js'
import { createServer } from '../packages/core/bin/mcp.mjs'

import { generateStarMap } from '../tools/star-map.mjs'
import { recallLocal } from '../packages/core/lib/local-recall.js'
import { recallDual } from '../packages/core/lib/dual-recall.js'
import { dropMarked } from '../packages/core/lib/visibility.js'
const root = fileURLToPath(new URL('../', import.meta.url))
const CLI = path.join(root, 'adapters', 'cli', 'memory-cli.mjs')
const MIGRATE = path.join(root, 'tools', 'migrate-storage.mjs')
const HAS_SQLITE = typeof process.getBuiltinModule === 'function' && Boolean(process.getBuiltinModule('node:sqlite'))
const sq = HAS_SQLITE ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)
const FULL = { includeSealed: true, reason: 'test:review-r1' }

function dirOf(t) {
  const dir = tmpDir('whale-review-')
  t.after(() => safeRemove(dir))
  return dir
}
function dataOf(t) {
  const data = tmpDir('whale-review-data-')
  t.after(() => safeRemove(data))
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  return { data, mem }
}
const writeJsonl = (dir, name, rows) => fs.writeFileSync(path.join(dir, name), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
const appendJsonl = (dir, name, row) => fs.appendFileSync(path.join(dir, name), JSON.stringify(row) + '\n', 'utf8')
// ② 起隐藏经历不能再从业务入口写事实；读取既有事件的用例改用原始日志造数。
const appendFact = (dir, expId, key, value, at) => appendJsonl(dir, 'fact-events.jsonl', { v: 1, type: 'fact_set', id: 'fact_fixture_' + key, key, value, expId, at, day: at.slice(0, 10) })
const corruptSeal = (dir) => fs.appendFileSync(path.join(dir, 'seal-events.jsonl'), '{"id":"broken",\n', 'utf8')
const codeOf = (fn) => { try { fn(); return 'ok' } catch (e) { return e.code || String(e.message) } }
const lightIdentities = (dir) => {
  const table = readIdentityTable(dir)
  return table.rows.map((one) => ({ id: one.cur, formerId: one.raw && table.byCur.get(one.cur).S.has(one.raw) ? one.raw : '', sealed: one.inline }))
}
const rowAt = (id, at, text, extra = {}) => ({ id, at, day: at.slice(0, 10), author: 'self', source: 'own-time', kind: '其它', weight: 'normal', then: { text, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: { at } }, later: [], status: 'kept', ...extra })
const mcp = (data, mem) => {
  const handle = createServer({ data, mem, owner: false, readonly: false, lang: 'zh' })
  let next = 1
  return (name, args = {}) => handle({ jsonrpc: '2.0', id: next++, method: 'tools/call', params: { name, arguments: args } }).result
}
const cli = (data, args) => spawnSync(process.execPath, [CLI, ...args, '--data', data], { encoding: 'utf8' })

// ---------------------------------------------------------------- B1 写前查相近

const SIMILAR = '小林在群里发了抽塔罗，我给他抽到倒吊人，配了一张猫猫躺平的表情，正好应景。'
const SIMILAR2 = '小林在群里发抽塔罗，我给他抽了一张倒吊人，顺手配了猫猫躺平表情。'

test('B1 写前查相近：行内旧式 sealed 标记、旧 id 上的封存都不拿来比（文件后端 + MCP）', (t) => {
  for (const mode of ['inline', 'formerId']) {
    const { data, mem } = dataOf(t)
    const first = exp.addExperience(mem, { text: SIMILAR })
    const file = path.join(mem, 'self-experience.jsonl')
    const row = JSON.parse(fs.readFileSync(file, 'utf8').trim())
    if (mode === 'inline') row.sealed = true
    else {
      row.formerId = 'exp_legacy_202601011200'
      appendJsonl(mem, 'seal-events.jsonl', { id: row.formerId, action: 'seal', at: new Date().toISOString(), day: '2026-01-01', note: '' })
    }
    fs.writeFileSync(file, JSON.stringify(row) + '\n', 'utf8')
    assert.equal(exp.loadAll(mem).some((r) => r.id === first.id), false, mode + '：默认视图本来就挡着')
    const out = exp.addExperienceChecked(mem, { text: SIMILAR2 }, { now: new Date() })
    assert.equal(out.written, true, mode)
    assert.equal(JSON.stringify(out).includes(first.id), false, mode + '：回执里不该有封存那条的 id')
  }
})

test('B1 写前查相近（MCP，独立临时库）：库里只有那条封存的，回执里没有它', (t) => {
  for (const mode of ['inline', 'formerId', 'control']) {
    const { data, mem } = dataOf(t)
    const first = exp.addExperience(mem, { text: SIMILAR })
    const file = path.join(mem, 'self-experience.jsonl')
    const row = JSON.parse(fs.readFileSync(file, 'utf8').trim())
    if (mode === 'inline') row.sealed = true
    if (mode === 'formerId') {
      row.formerId = 'exp_legacy_202601011202'
      appendJsonl(mem, 'seal-events.jsonl', { id: row.formerId, action: 'seal', at: new Date().toISOString(), day: '2026-01-01', note: '' })
    }
    fs.writeFileSync(file, JSON.stringify(row) + '\n', 'utf8')
    const res = mcp(data, mem)('memory_write', { text: SIMILAR2 })
    assert.equal(res.isError, false)
    if (mode === 'control') {
      // 正对照：没封存时 MCP 确实会把它当相近的一条摆出来
      assert.equal(res.structuredContent.written, false)
      assert.equal(res.structuredContent.similar.id, first.id)
      continue
    }
    assert.equal(JSON.stringify(res).includes(first.id), false, mode + '：MCP 回执里不该有封存那条')
    assert.equal(JSON.stringify(res).includes('倒吊人，配了一张猫猫'), false, mode + '：MCP 回执里不该有封存那条的正文')
  }
})

sq('B1 写前查相近：SQLite 后端同样认行内旧式标记和旧 id 上的封存', (t) => {
  for (const mode of ['inline', 'formerId']) {
    const mem = dirOf(t)
    exp.addExperience(mem, { text: '先有一条，好迁移' })
    const first = exp.addExperience(mem, { text: SIMILAR })
    const file = path.join(mem, 'self-experience.jsonl')
    const lines = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    const target = lines.find((r) => r.id === first.id)
    if (mode === 'inline') target.sealed = true
    else {
      target.formerId = 'exp_legacy_202601011201'
      appendJsonl(mem, 'seal-events.jsonl', { id: target.formerId, action: 'seal', at: new Date().toISOString(), day: '2026-01-01', note: '' })
    }
    writeJsonl(mem, 'self-experience.jsonl', lines)
    execFileSync(process.execPath, [MIGRATE, mem, '--write'], { stdio: 'pipe' })
    const out = exp.addExperienceChecked(mem, { text: SIMILAR2 }, { backend: 'sqlite', now: new Date() })
    assert.equal(out.written, true, mode)
    assert.equal(JSON.stringify(out).includes(first.id), false, mode)
  }
})

// ---------------------------------------------------------------- B2 pending

test('B2 read 的 pending：涉及封存经历的歧义组默认不报（库和命令行都一样），--sealed true 才给', (t) => {
  const { data, mem } = dataOf(t)
  writeJsonl(mem, 'self-experience.jsonl', [
    { at: '2026-05-10T10:00:05Z', text: '同一分钟第一条' },
    { at: '2026-05-10T10:00:40Z', text: '同一分钟第二条' }
  ])
  appendJsonl(mem, 'later-events.jsonl', { id: 'exp_legacy_202605101000', at: '2026-05-11T10:00:00Z', day: '2026-05-11', thought: '挂在共用旧 id 上的后记' })
  const [a] = exp.loadAll(mem)
  assert.equal(exp.pendingLegacyEvents(mem).length, 1, '正对照：没封存时报出来')
  assert.equal(exp.setSealed(mem, { id: a.id, sealed: true }).ok, true)
  assert.deepEqual(exp.pendingLegacyEvents(mem), [])
  assert.equal(exp.pendingLegacyEvents(mem, FULL)[0].candidates.includes(a.id), true)
  for (const args of [['read'], ['read', '--limit', '0'], ['read', '--as-of', '2026-05-12']]) {
    const r = cli(data, args)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.includes(a.id), false, args.join(' ') + '：封存 id 不该出现在输出里')
  }
  assert.ok(JSON.parse(cli(data, ['read', '--sealed', 'true']).stdout).pending, '--sealed true 才给完整清单')
})

// ---------------------------------------------------------------- B3 不许透传内部封存表

test('B3 公开读取不吃调用方传进来的 sealed 表：空 Map、旧 Map、坏日志配空 Map 都绕不过去', (t) => {
  const dir = dirOf(t)
  const a = exp.addExperience(dir, { text: '会被封存的一件', unfinished: '没弄完' })
  const b = exp.addExperience(dir, { text: '另一件' })
  exp.setUnfinishedState(dir, { id: a.id, choice: 'shelved' })
  exp.linkExperiences(dir, { from: a.id, to: b.id, reason: '同一天' })
  const stale = sealEvents.sealedByExp(dir)
  exp.setSealed(dir, { id: a.id, sealed: true })
  for (const sealed of [new Map(), stale]) {
    assert.equal(JSON.stringify(unfinishedEvents.readAll(dir, { sealed }).rows).includes(a.id), false)
    assert.equal(JSON.stringify(linkEvents.readAll(dir, { sealed }).rows).includes(a.id), false)
    assert.equal(unfinishedEvents.countByExp(dir, { sealed }).has(a.id), false)
    assert.equal(JSON.stringify(exp.loadAll(dir, { sealed })).includes(a.id), false)
  }
  corruptSeal(dir)
  for (const read of [() => unfinishedEvents.readAll(dir, { sealed: new Map() }), () => linkEvents.readAll(dir, { sealed: new Map() }), () => unfinishedEvents.countByExp(dir, { sealed: new Map() })]) {
    assert.equal(codeOf(read), 'SEAL_EVENTS_CORRUPT')
  }
})

// ---------------------------------------------------------------- B4 旧线索表

test('B4 注入用建表之后才封存的线索表：cue.bestId / hintKey 不带封存 id', (t) => {
  const dir = dirOf(t)
  const a = exp.addExperience(dir, { text: '夜里翻完灯塔那一章，守灯人整晚没睡', thought: '他是在等人' })
  const b = exp.addExperience(dir, { text: '在海边捡到一只贝壳，壳上有一道裂纹', thought: '像没说完的话' })
  const c = exp.addExperience(dir, { text: '守灯人在灯塔里点灯，整晚守着', thought: '灯塔要一直亮' })
  const table = buildCueTable(exp.loadAll(dir))
  assert.ok(table.records.some((r) => r.id === a.id), '正对照：建表时它在表里')
  // A 命中 4/6、C 命中 3/6：A 严格领先。不能用平局——同分按 id 排，两条在同一毫秒建出来时
  // id 只差随机后缀，先后是随机的（CI 上偶发过一次，12-19）
  const query = '守灯人整晚没睡'
  const ranked = lookupCues(table, query).hits
  assert.deepEqual(ranked.map((h) => h.id), [a.id, c.id], JSON.stringify(ranked))
  assert.ok(ranked[0].matched > ranked[1].matched, JSON.stringify(ranked))
  // 查询正对照：封存之前这次查询的最佳线索就是 A
  const before = surface(dir, { chatKey: 'private:owner', text: query, cueTable: table, now: Date.now() })
  assert.equal(before.cue.bestId, a.id, JSON.stringify(before.cue))
  exp.setSealed(dir, { id: a.id, sealed: true })
  const gate = createCueGate()
  const out = surface(dir, { chatKey: 'private:owner', text: query, cueTable: table, cueGate: gate, cueMinCover: 0.01, now: Date.now() })
  assert.equal(JSON.stringify(out).includes(a.id), false, JSON.stringify(out))
  assert.notEqual(out.cue && out.cue.bestId, a.id)
  // 混合命中：还有一条看得见的 C 也沾边，最佳线索、提醒键、频控状态都只认 C
  assert.equal(out.cue.bestId, c.id, JSON.stringify(out.cue))
  assert.equal(String(out.cue.hintKey || '').includes(a.id), false)
  assert.equal(JSON.stringify(gate.toJSON()).includes(a.id), false)
  assert.ok(b.id)
})

// ---------------------------------------------------------------- B5 事件与事实继承完整身份

test('B5 事件和事实按完整身份认：旧 id 上的事件、旧 id 上的封存、行内旧式标记', (t) => {
  const at = new Date(Date.now() - 3600000).toISOString()
  // ① 封存挂当前 id A，事件 / 事实挂唯一旧 id F
  let dir = dirOf(t)
  writeJsonl(dir, 'self-experience.jsonl', [rowAt('exp_cur_a', at, '有旧 id 的一件', { formerId: 'exp_legacy_202501011200', then: { text: '有旧 id 的一件', unfinished: '没弄完', state: { at } } }), rowAt('exp_other', at, '另一件')])
  writeJsonl(dir, 'unfinished-events.jsonl', [{ id: 'exp_legacy_202501011200', at, day: at.slice(0, 10), choice: 'shelved', note: '旧 id 上的备注' }])
  writeJsonl(dir, 'link-events.jsonl', [{ from: 'exp_legacy_202501011200', to: 'exp_other', at, day: at.slice(0, 10), reason: '旧 id 上的联想理由' }])
  factKey.setFact(dir, { key: '旧.事实', value: '挂在旧 id 上', expId: 'exp_legacy_202501011200' })
  exp.setSealed(dir, { id: 'exp_cur_a', sealed: true })
  assert.equal(exp.loadAll(dir).some((r) => r.id === 'exp_cur_a'), false)
  assert.equal(unfinishedEvents.readAll(dir).rows.length, 0)
  assert.equal(unfinishedEvents.latestByExp(dir).size, 0)
  assert.equal(linkEvents.readAll(dir).rows.length, 0)
  assert.equal(linkEvents.linksByExp(dir).size, 0)
  assert.equal(factKey.readFacts(dir).all.length, 0)
  assert.equal(factKey.readFacts(dir, FULL).all.length, 1, '正对照：全量视图里还在')
  // ② 封存挂旧 id F，事实挂当前 id A
  dir = dirOf(t)
  writeJsonl(dir, 'self-experience.jsonl', [rowAt('exp_cur_b', at, '另一条有旧 id 的', { formerId: 'exp_legacy_202501011300' })])
  factKey.setFact(dir, { key: '当前.事实', value: '挂在当前 id 上', expId: 'exp_cur_b' })
  appendJsonl(dir, 'seal-events.jsonl', { id: 'exp_legacy_202501011300', action: 'seal', at, day: at.slice(0, 10), note: '' })
  assert.equal(exp.loadAll(dir).length, 0)
  assert.equal(factKey.currentFacts(dir).length, 0)
  // ③ 行内旧式布尔标记，不写封存事件
  dir = dirOf(t)
  writeJsonl(dir, 'self-experience.jsonl', [rowAt('exp_inline', at, '行内旧式封存', { sealed: true, then: { text: '行内旧式封存', unfinished: '没弄完', state: { at } } })])
  writeJsonl(dir, 'unfinished-events.jsonl', [{ id: 'exp_inline', at, day: at.slice(0, 10), choice: 'shelved', note: '备注' }])
  appendFact(dir, 'exp_inline', '行内.事实', '值', at)
  assert.equal(exp.loadAll(dir).length, 0)
  assert.equal(unfinishedEvents.readAll(dir).rows.length, 0)
  assert.equal(factKey.factsForExp(dir, 'exp_inline').length, 0)
  assert.equal(laterEvents.list(dir).length, 0)
})

test('B5 身份认领与读经历同一套规则：record-identity 与 loadAll 的旧 id 认领逐条相同', (t) => {
  const dir = dirOf(t)
  writeJsonl(dir, 'self-experience.jsonl', [
    { at: '2026-05-10T10:00:05Z', text: '同一分钟第一条' },
    { at: '2026-05-10T10:00:40Z', text: '同一分钟第二条' },
    { at: '2026-05-11T09:00:00Z', text: '唯一一条旧格式' },
    rowAt('exp_explicit', '2026-05-12T09:00:00.000Z', '显式 id'),
    rowAt('exp_with_former', '2026-05-12T10:00:00.000Z', '带旧 id 的新格式', { formerId: 'exp_legacy_202605120959' })
  ])
  const fromLoad = exp.loadAll(dir).map((r) => ({ id: r.id, formerId: r.formerId || '', sealed: false }))
  assert.deepEqual(lightIdentities(dir), fromLoad)
  assert.deepEqual(readIdentityTable(dirOf(t)).identities, [])
})

// ---------------------------------------------------------------- B6 时间切片外的封存目标

test('B6 按时间回看：切片外的封存目标不以「找不到」的形式漏出 id；普通撤回的照旧报找不到', (t) => {
  const dir = dirOf(t)
  writeJsonl(dir, 'self-experience.jsonl', [
    { id: 'exp_a_noat', day: '2026-01-01', then: { text: '没有时间的那条' }, later: [] },
    rowAt('exp_b', '2026-01-02T10:00:00.000Z', '引用它的那条', { then: { text: '引用它的那条', refs: ['exp_a_noat', 'exp_gone'], state: { at: '2026-01-02T10:00:00.000Z' } } })
  ])
  appendJsonl(dir, 'seal-events.jsonl', { id: 'exp_a_noat', action: 'seal', at: '2026-01-03T10:00:00.000Z', day: '2026-01-03', note: '' })
  const asOf = '2026-01-02T23:00:00.000Z'
  const [b] = exp.loadAll(dir, { asOf })
  assert.equal(b.id, 'exp_b')
  assert.equal(JSON.stringify(b).includes('exp_a_noat'), false, JSON.stringify(b))
  assert.deepEqual(b.refsInfo, [{ id: 'exp_gone', missing: true }], '真找不到的照旧报找不到')
  assert.equal(exp.renderTwoPart(b).includes('exp_a_noat'), false)
  assert.equal(book.renderBook(dir, { asOf }).includes('exp_a_noat'), false)
  const rows = []
  return (async () => {
    for await (const row of exp.iterate(dir, { asOf })) rows.push(row)
    assert.equal(JSON.stringify(rows).includes('exp_a_noat'), false)
    assert.equal(JSON.stringify((await exp.page(dir, { asOf, limit: 5 })).rows).includes('exp_a_noat'), false)
  })()
})

// ---------------------------------------------------------------- B7 只认布尔 true

test('B7 includeSealed 只认布尔值 true：字符串 "false"、1、{}、null 在读取函数和纯函数里都抛错', (t) => {
  const dir = dirOf(t)
  const a = exp.addExperience(dir, { text: '会被封存' })
  exp.setSealed(dir, { id: a.id, sealed: true })
  const rows = exp.loadAll(dir, FULL)
  for (const bad of ['false', 'true', 1, 0, {}, null]) {
    const opts = { includeSealed: bad, reason: '读取历史' }
    for (const read of [
      () => exp.loadAll(dir, opts), () => exp.readTimeline(dir, opts), () => exp.currentView(dir, a.id, opts),
      () => exp.recall(dir, '封存', opts), () => unfinishedEvents.readAll(dir, opts), () => linkEvents.readAll(dir, opts),
      () => factKey.readFacts(dir, opts), () => book.renderBook(dir, opts), () => changedSince(dir, opts),
      () => buildAdjacency(rows, { includeSealed: bad }), () => expandHits({ rows, hits: rows, limit: 3, includeSealed: bad }),
      () => hybridRank({ rows, query: '封存', includeSealed: bad }), () => topicFocus(rows, '那件', '封存', undefined, { includeSealed: bad }),
      () => latestRows([], { includeSealed: bad }), () => linksRows([], { includeSealed: bad }),
      () => exp.renderTwoPart(rows[0], { includeSealed: bad }), () => renderChanged([], { includeSealed: bad })
    ]) {
      assert.throws(read, (e) => e.code === 'SEALED_FLAG_INVALID', JSON.stringify(bad) + ' ' + read.toString().slice(0, 60))
    }
  }
  assert.equal(exp.loadAll(dir, { includeSealed: false }).length, 0)
})

// ---------------------------------------------------------------- M2 空结果也要先确认封存状态

test('M2 空库、回看到第一条之前：坏封存日志照样报错；factsForExp 空 id 也先校验', async (t) => {
  for (const nonEmpty of [false, true]) {
    const dir = dirOf(t)
    if (nonEmpty) exp.addExperience(dir, { text: '今天的一条' })
    corruptSeal(dir)
    const asOf = nonEmpty ? '2000-01-01' : null
    for (const read of [() => exp.loadAll(dir, { asOf }), () => exp.readTimeline(dir, { asOf }), () => exp.currentView(dir, 'x', { asOf }), () => book.renderBook(dir, { asOf }), () => exp.recall(dir, '一条', { asOf })]) {
      assert.equal(codeOf(read), 'SEAL_EVENTS_CORRUPT', String(nonEmpty) + ' ' + read.toString())
    }
    await assert.rejects(async () => { for await (const _ of exp.iterate(dir, { asOf })) { } }, (e) => e.code === 'SEAL_EVENTS_CORRUPT')
    await assert.rejects(exp.page(dir, { asOf, limit: 3 }), (e) => e.code === 'SEAL_EVENTS_CORRUPT')
    assert.equal(codeOf(() => factKey.factsForExp(dir, '')), 'SEAL_EVENTS_CORRUPT')
  }
  assert.equal(codeOf(() => factKey.factsForExp(dirOf(t), '', { includeSealed: true })), 'SEALED_REASON_REQUIRED')
})

// ---------------------------------------------------------------- M3 显式读取把坏行报出来

test('M3 醒来块：自动的保持空白但通过 onError 交出原因；strict 时抛；MCP / 命令行显式读取报错（含 limit 0）', (t) => {
  const { data, mem } = dataOf(t)
  exp.addExperience(mem, { text: '昨天的一件', unfinished: '没弄完' })
  corruptSeal(mem)
  const seen = []
  assert.equal(waking.buildWakingBlock(data, 'local:owner', { onError: (e) => seen.push(e.code) }), '')
  assert.deepEqual(seen, ['SEAL_EVENTS_CORRUPT'], '上层看得出空白是因为坏行')
  assert.equal(codeOf(() => waking.buildWakingBlock(data, 'local:owner', { strict: true })), 'SEAL_EVENTS_CORRUPT')
  const call = mcp(data, mem)
  for (const [name, args] of [['memory_waking', { peek: true }], ['memory_recall', { query: '一件', limit: 0 }], ['memory_read', { limit: 0 }]]) {
    const res = call(name, args)
    assert.equal(res.isError, true, name + ' 不该报成功：' + JSON.stringify(res))
    assert.equal(res.structuredContent.code, 'SEAL_EVENTS_CORRUPT')
    assert.match(JSON.stringify(res), /SEAL_EVENTS_CORRUPT/)
  }
  for (const args of [['recall', '--query', '一件', '--limit', '0'], ['memory', '--limit', '0'], ['waking', '--peek', 'true'], ['read', '--limit', '0']]) {
    const r = cli(data, args)
    assert.notEqual(r.status, 0, args.join(' ') + ' 不该成功退出')
  }
})

// ---------------------------------------------------------------- M4 封存事件的 id 类型

test('M4 封存事件 id 是数组、数字、带空白：算坏行，默认读取 fail closed', (t) => {
  for (const id of [['exp_a'], 7, ' exp_a', '']) {
    const dir = dirOf(t)
    writeJsonl(dir, 'self-experience.jsonl', [rowAt('exp_a', '2026-01-01T10:00:00.000Z', '正文不该露出来')])
    writeJsonl(dir, 'seal-events.jsonl', [{ id, action: 'seal', at: '2026-01-02T00:00:00Z', day: '2026-01-02' }])
    assert.equal(sealEvents.readAll(dir).bad, 1, JSON.stringify(id))
    assert.equal(codeOf(() => exp.loadAll(dir)), 'SEAL_EVENTS_CORRUPT', JSON.stringify(id))
  }
})

// ---------------------------------------------------------------- M5 纯函数保险的三个缺口

test('M5 纯函数：只喂引用者也不漏 id；扩展种子要过滤；封存行不影响主题打分', (t) => {
  const dir = dirOf(t)
  const a = exp.addExperience(dir, { text: '灯塔守灯人的那件事' })
  const b = exp.addExperience(dir, { text: '回想守灯人', refs: [a.id] })
  const c = exp.addExperience(dir, { text: '另一件守灯人的事' })
  exp.linkExperiences(dir, { from: b.id, to: c.id, reason: '同一个人' })
  exp.setSealed(dir, { id: a.id, sealed: true })
  const full = exp.loadAll(dir, FULL)
  const onlyB = full.filter((r) => r.id === b.id)
  const graph = buildAdjacency(onlyB)
  const seen = JSON.stringify([...graph.byId.values(), [...graph.byId.keys()], [...graph.edges].map(([k, m]) => [k, [...m.keys()]]), [...graph.chapters], [...graph.rowChapters]])
  assert.ok(graph.byId.has(b.id), '正对照：B 进了邻接表')
  assert.equal(seen.includes(a.id), false, seen)
  assert.equal(JSON.stringify(hybridRank({ rows: onlyB, query: '回想守灯人' })).includes(a.id), false)
  const sealedSeed = full.find((r) => r.id === a.id)
  const extra = expandHits({ rows: full, hits: [sealedSeed, full.find((r) => r.id === b.id)], limit: 5 })
  assert.equal(JSON.stringify(extra).includes(a.id), false, JSON.stringify(extra))
  // 主题：封存那条打分最高时，结果要和事先剔掉它一样
  const rows = [
    { id: 's', sealed: { day: '2026-01-01' }, then: { text: '灯塔 灯塔 灯塔 守灯人 守灯人 船' }, later: [] },
    { id: 'v', then: { text: '灯塔边的小路' }, later: [] }
  ]
  const visibleOnly = topicFocus([rows[1]], '那件', '灯塔 守灯人')
  assert.deepEqual(topicFocus(rows, '那件', '灯塔 守灯人'), visibleOnly)
})

// ---------------------------------------------------------------- M6 renderChanged

test('M6 全量 changedSince 的结果交给 renderChanged：封存的那条默认不渲染', (t) => {
  const dir = dirOf(t)
  const a = exp.addExperience(dir, { text: '会封存的', thought: '当时的想法-SEALED' })
  exp.reviseExperience(dir, { id: a.id, thought: '后来的想法-SEALED' })
  exp.setSealed(dir, { id: a.id, sealed: true })
  const items = changedSince(dir, FULL)
  assert.equal(items.length, 1)
  assert.equal(items[0].sealed, true)
  assert.equal(renderChanged(items), '')
  assert.match(renderChanged(items, { includeSealed: true }), /SEALED/)
})

// ---------------------------------------------------------------- M10 CLI read --as-of 的封存理由

test('M10 CLI read --sealed true --as-of 封存之后的日子：也不带封存理由', (t) => {
  const { data } = dataOf(t)
  const id = JSON.parse(cli(data, ['write', '--text', '一件事']).stdout).id
  JSON.parse(cli(data, ['seal', '--id', id, '--note', '理由里有原话-Q9']).stdout)
  const later = new Date(Date.now() + 86400000).toISOString()
  const out = cli(data, ['read', '--sealed', 'true', '--as-of', later])
  assert.equal(out.status, 0, out.stderr)
  const row = JSON.parse(out.stdout).items.find((r) => r.id === id)
  assert.ok(row && row.sealed, '正对照：全量视图里有它')
  assert.equal('note' in row.sealed, false)
  assert.equal(out.stdout.includes('理由里有原话-Q9'), false)
})

// ---------------------------------------------------------------- S2 公开的原始事件接口

test('S2 laterEvents.list、recallEvents.list、factKey.readAll 默认视图；原始读取要明说用途', (t) => {
  const dir = dirOf(t)
  const a = exp.addExperience(dir, { text: '会封存的一件' })
  exp.reviseExperience(dir, { id: a.id, thought: '后记正文-S2' })
  exp.markRecalled(dir, a.id, { query: '当时的查询-S2' })
  factKey.setFact(dir, { key: '封存.事实', value: '事实正文-S2', expId: a.id })
  exp.setSealed(dir, { id: a.id, sealed: true })
  assert.deepEqual(laterEvents.list(dir), [])
  assert.deepEqual(recallEvents.list(dir), [])
  assert.deepEqual(factKey.readAll(dir).rows, [])
  assert.equal(laterEvents.list(dir, FULL).length, 1)
  assert.equal(recallEvents.list(dir, FULL).length, 1)
  assert.equal(factKey.readAll(dir, FULL).rows.length, 1)
  assert.throws(() => laterEvents.list(dir, { includeSealed: true }), (e) => e.code === 'SEALED_REASON_REQUIRED')
})

// ---------------------------------------------------------------- S4 人物卡与群聊写法

test('S4 群聊分隔写法统一认成群；local: 会话不扩大回退；正常账号名不误判', () => {
  for (const key of ['private:group/123', 'private: group_123', 'private:group=123', 'private:group_123', 'private_group_123']) {
    assert.equal(isGroupScope(key), true, key)
    assert.equal(isPrivateScope(key), false, key)
    assert.equal(pickPersonCard([{ personId: 'p1', chatKey: 'private_9', 名字: '私聊卡' }], { personId: 'p1', chatKey: key }), null, key)
  }
  assert.equal(isGroupScope('private_groupie_42'), false)
  assert.equal(pickPersonCard([{ personId: 'p1', chatKey: 'private_9', 名字: '私聊卡' }], { personId: 'p1', chatKey: 'private_groupie_42' }).名字, '私聊卡')
  for (const key of ['local:owner', 'local_owner']) {
    assert.equal(pickPersonCard([{ personId: 'p1', chatKey: 'private_9', 名字: '私聊卡' }], { personId: 'p1', chatKey: key }), null, key + ' 不退回（和 0.42 一样）')
  }
  assert.equal(pickPersonCard([{ personId: 'p1', chatKey: 'private_9', 名字: '私聊卡' }], { personId: 'p1', chatKey: 'private_10001' }).名字, '私聊卡')
})

// ================================================================ 第 2 轮审稿（B8–B11、M11–M17、S6、S8）


// ---------------------------------------------------------------- B8 顶层 text 的旧格式记录

test('B8 旧格式（正文在顶层 text）带行内 sealed：有无显式 id 都挡住，正文、事件、事实、三个读取入口都不露', async (t) => {
  for (const withId of [true, false]) {
    const { data, mem } = dataOf(t)
    const at = new Date(Date.now() - 3600000).toISOString()
    const old = { at, text: '封存正文-Q8', sealed: true, ...(withId ? { id: 'exp_old' } : {}) }
    writeJsonl(mem, 'self-experience.jsonl', [old, rowAt('exp_vis', at, '看得见的一条')])
    const id = withId ? 'exp_old' : exp.loadAll(mem, FULL).find((r) => r.then.text === '封存正文-Q8').id
    appendJsonl(mem, 'later-events.jsonl', { id, at, day: at.slice(0, 10), thought: '后记正文-Q8' })
    appendFact(mem, id, '旧格式.事实', '事实正文-Q8', at)
    const leak = (v) => JSON.stringify(v).includes('Q8')
    assert.equal(leak(exp.loadAll(mem)), false, String(withId))
    const it = []
    for await (const r of exp.iterate(mem)) it.push(r)
    assert.equal(leak(it), false)
    assert.equal(leak((await exp.page(mem, { limit: 5 })).rows), false)
    assert.equal(leak(laterEvents.list(mem)), false)
    assert.equal(leak(factKey.readFacts(mem)), false)
    assert.equal(leak(exp.recall(mem, '封存正文', { mode: 'loose' })), false)
    assert.equal(leak(book.renderBook(mem)), false)
    assert.equal(cli(data, ['read']).stdout.includes('Q8'), false)
    assert.equal(leak(mcp(data, mem)('memory_read', {})), false)
    assert.ok(leak(exp.loadAll(mem, FULL)), '正对照：全量视图里还在')
    assert.deepEqual(lightIdentities(mem).find((r) => r.id === id), { id, formerId: withId ? '' : lightIdentities(mem).find((r) => r.id === id).formerId, sealed: true })
  }
})

// ---------------------------------------------------------------- B9 身份读不全就拒绝

test('B9 经历文件有坏行：事件、事实、后记的默认读取拒绝（不拿不完整的身份放行）', (t) => {
  const dir = dirOf(t)
  const at = new Date(Date.now() - 3600000).toISOString()
  const a = rowAt('exp_cur_a', at, '有旧 id 的一件', { formerId: 'exp_legacy_202501021200' })
  writeJsonl(dir, 'self-experience.jsonl', [a, rowAt('exp_other', at, '另一件')])
  factKey.setFact(dir, { key: '坏行.事实', value: '事实正文-B9', expId: 'exp_cur_a' })
  appendJsonl(dir, 'seal-events.jsonl', { id: 'exp_legacy_202501021200', action: 'seal', at, day: at.slice(0, 10), note: '' })
  appendJsonl(dir, 'later-events.jsonl', { id: 'exp_cur_a', at, day: at.slice(0, 10), thought: '后记正文-B9' })
  assert.equal(factKey.currentFacts(dir).length, 0, '正对照：行完整时挡得住')
  // 把 A 那一行截断（其他文件不动）
  const file = path.join(dir, 'self-experience.jsonl')
  const lines = fs.readFileSync(file, 'utf8').split('\n')
  lines[0] = lines[0].slice(0, 30)
  fs.writeFileSync(file, lines.join('\n'), 'utf8')
  assert.equal(codeOf(() => exp.loadAll(dir)), 'EXPERIENCE_CORRUPT')
  for (const read of [() => factKey.currentFacts(dir), () => laterEvents.list(dir), () => unfinishedEvents.readAll(dir), () => linkEvents.readAll(dir), () => recallEvents.list(dir)]) {
    assert.equal(codeOf(read), 'EXPERIENCE_CORRUPT', read.toString())
  }
  // ②：写前查相近属于展示读取，身份不确定就报错且不写入。
  const beforeCheckedWrite = fs.readFileSync(file)
  assert.throws(() => exp.addExperienceChecked(dir, { text: '有旧 id 的一件' }, { now: new Date() }), (e) => e.code === 'EXPERIENCE_CORRUPT')
  assert.ok(fs.readFileSync(file).equals(beforeCheckedWrite))
})

// ---------------------------------------------------------------- B10 新旧快照混用的图扩展

test('B10 图扩展：rows 是封存之前的旧快照、hits 来自封存之后的全量视图，封存那条不会被当补位整条补回来', (t) => {
  const dir = dirOf(t)
  const a = exp.addExperience(dir, { text: '灯塔守灯人的那件事-B10' })
  const b = exp.addExperience(dir, { text: '回想守灯人', refs: [a.id] })
  const oldRows = exp.loadAll(dir)
  // 正对照：封存之前，A 会被当成 B 的邻居补进来
  assert.ok(expandHits({ rows: oldRows, hits: [oldRows.find((r) => r.id === b.id)], limit: 5 }).some((r) => r.id === a.id))
  exp.setSealed(dir, { id: a.id, sealed: true })
  const full = exp.loadAll(dir, FULL)
  const extra = expandHits({ rows: oldRows, hits: [full.find((r) => r.id === a.id), full.find((r) => r.id === b.id)], limit: 5 })
  assert.equal(JSON.stringify(extra).includes(a.id), false, JSON.stringify(extra))
  assert.equal(JSON.stringify(extra).includes('B10'), false, '正文不该被补回来')
})

// ---------------------------------------------------------------- B11 写入回执不交出封存经历的当前 id

test('B11 用旧 id 指向封存经历：MCP / 命令行的写、改主意、联想都按「找不到」回，回执里没有当前 id', (t) => {
  const { data, mem } = dataOf(t)
  const at = new Date(Date.now() - 3600000).toISOString()
  writeJsonl(mem, 'self-experience.jsonl', [rowAt('exp_cur_hidden', at, '有旧 id 的一件', { formerId: 'exp_legacy_202501031200' }), rowAt('exp_other2', at, '另一件')])
  const call = mcp(data, mem)
  // 正对照：没封存时，旧 id 会被解析成当前 id 交回来
  const control = call('memory_write', { text: '正对照的一条', refs: ['exp_legacy_202501031200'], confirm: true })
  assert.ok(JSON.stringify(control).includes('exp_cur_hidden'), JSON.stringify(control))
  exp.setSealed(mem, { id: 'exp_cur_hidden', sealed: true })
  const results = [
    call('memory_write', { text: '另一条新经历', refs: ['exp_legacy_202501031200'], confirm: true }),
    call('memory_revise', { id: 'exp_legacy_202501031200', thought: '改主意' }),
    call('memory_link', { from: 'exp_legacy_202501031200', to: 'exp_other2', reason: '有关' })
  ]
  for (const res of results) {
    assert.equal(JSON.stringify(res).includes('exp_cur_hidden'), false, JSON.stringify(res))
    assert.match(JSON.stringify(res), /找不到/)
  }
  for (const args of [['write', '--text', '命令行新的一条', '--refs', 'exp_legacy_202501031200'], ['revise', '--id', 'exp_legacy_202501031200', '--thought', '改'], ['link', '--from', 'exp_legacy_202501031200', '--to', 'exp_other2', '--reason', '有关']]) {
    const r = cli(data, args)
    assert.notEqual(r.status, 0, args[0])
    assert.equal((r.stdout + r.stderr).includes('exp_cur_hidden'), false, args[0])
  }
})

// ---------------------------------------------------------------- M11 旧 id 封存、行内封存都能解封

test('M11 旧 id 上的封存、行内旧式封存：用当前 id 解封后，经历和事件一起恢复', (t) => {
  const at = new Date(Date.now() - 3600000).toISOString()
  const dir = dirOf(t)
  writeJsonl(dir, 'self-experience.jsonl', [
    rowAt('exp_m11', at, '旧 id 封存的一件', { formerId: 'exp_legacy_202501041200', then: { text: '旧 id 封存的一件', unfinished: '没弄完', state: { at } } }),
    rowAt('exp_inline_m11', at, '行内封存的一件', { sealed: true })
  ])
  appendJsonl(dir, 'seal-events.jsonl', { id: 'exp_legacy_202501041200', action: 'seal', at, day: at.slice(0, 10), note: '' })
  writeJsonl(dir, 'unfinished-events.jsonl', [{ id: 'exp_m11', at, day: at.slice(0, 10), choice: 'shelved', note: '备注' }])
  assert.equal(exp.loadAll(dir).length, 0)
  for (const id of ['exp_m11', 'exp_legacy_202501041200']) {
    const preview = exp.setSealed(dir, { id, sealed: false, dryRun: true })
    assert.equal(preview.noop, false, id + '：预览要看出它现在是封存着的')
  }
  const res = exp.setSealed(dir, { id: 'exp_m11', sealed: false })
  assert.equal(res.ok, true)
  assert.equal(res.noop, false)
  assert.ok(exp.loadAll(dir).some((r) => r.id === 'exp_m11'), '经历恢复')
  assert.equal(unfinishedEvents.readAll(dir).rows.length, 1, '事件一起恢复')
  assert.equal(exp.setSealed(dir, { id: 'exp_m11', sealed: false }).noop, true, '再解封就是空操作')
  assert.equal(exp.setSealed(dir, { id: 'exp_inline_m11', sealed: false }).noop, false)
  assert.ok(exp.loadAll(dir).some((r) => r.id === 'exp_inline_m11'), '行内旧式封存也能解封')
  assert.equal(exp.loadAll(dir).find((r) => r.id === 'exp_inline_m11').sealed, undefined)
  assert.equal(exp.setSealed(dir, { id: 'exp_inline_m11', sealed: true }).noop, false)
  assert.equal(exp.loadAll(dir).some((r) => r.id === 'exp_inline_m11'), false, '再封存照常')
})

sq('M11 SQLite 后端：旧 id 上的封存用当前 id 解封，库里读出来也恢复', (t) => {
  const at = new Date(Date.now() - 3600000).toISOString()
  const dir = dirOf(t)
  writeJsonl(dir, 'self-experience.jsonl', [rowAt('exp_m11s', at, '旧 id 封存的一件', { formerId: 'exp_legacy_202501051200' })])
  appendJsonl(dir, 'seal-events.jsonl', { id: 'exp_legacy_202501051200', action: 'seal', at, day: at.slice(0, 10), note: '' })
  execFileSync(process.execPath, [MIGRATE, dir, '--write'], { stdio: 'pipe' })
  assert.equal(exp.loadAll(dir, { backend: 'sqlite' }).length, 0)
  const res = exp.setSealed(dir, { id: 'exp_m11s', sealed: false }, { backend: 'sqlite' })
  assert.equal(res.ok, true, JSON.stringify(res))
  assert.equal(res.noop, false)
  assert.ok(exp.loadAll(dir, { backend: 'sqlite' }).some((r) => r.id === 'exp_m11s'))
  assert.ok(exp.loadAll(dir).some((r) => r.id === 'exp_m11s'), '双写：文件后端也恢复')
})

// ---------------------------------------------------------------- M12 显式读取的提前返回

test('M12 显式读取在业务性提前返回之前先确认封存状态：已醒来过、零条数、空查询、线索旁路', async (t) => {
  const { data, mem } = dataOf(t)
  exp.addExperience(mem, { text: '昨天的一件', unfinished: '没弄完' })
  waking.consumeWaking(data, 'local:owner')
  corruptSeal(mem)
  assert.equal(waking.buildWakingBlock(data, 'local:owner'), '', '自动醒来照旧静默')
  assert.equal(codeOf(() => waking.buildWakingBlock(data, 'local:owner', { strict: true })), 'SEAL_EVENTS_CORRUPT')
  const res = mcp(data, mem)('memory_waking', { peek: true })
  assert.equal(res.isError, true, JSON.stringify(res))
  assert.equal(res.structuredContent.code, 'SEAL_EVENTS_CORRUPT')
  assert.match(JSON.stringify(res), /SEAL_EVENTS_CORRUPT/)
  await assert.rejects(recallLocal(mem, '一件', { port: 1, limit: 0 }), (e) => e.code === 'SEAL_EVENTS_CORRUPT')
  await assert.rejects(recallDual(mem, '   ', { port: 1, embed: async (l) => l.map(() => [1]) }), (e) => e.code === 'SEAL_EVENTS_CORRUPT')
  const table = buildCueTable([])
  assert.equal(codeOf(() => surface(mem, { chatKey: 'private:owner', text: '毫不相干的一句话', cueTable: table, cuePrefilter: 'any' })), 'SEAL_EVENTS_CORRUPT')
  for (const args of [['recall', '--query', '一件', '--limit', '0'], ['memory', '--limit', '0'], ['waking', '--peek', 'true'], ['read', '--limit', '0']]) {
    const r = cli(data, args)
    assert.notEqual(r.status, 0, args.join(' '))
    assert.match(r.stdout + r.stderr, /SEAL_EVENTS_CORRUPT/, args.join(' ') + ' 要给出错误码')
  }
})

// ---------------------------------------------------------------- M13 星图的 inventory

test('M13 星图 inventory：空对象、错误类型、空白用途都拒绝；写明用途才给件数', (t) => {
  const dir = dirOf(t)
  const a = exp.addExperience(dir, { text: '会封存' })
  exp.addExperience(dir, { text: '看得见' })
  exp.setSealed(dir, { id: a.id, sealed: true })
  for (const inventory of [{}, 'false', true, 1, [], { reason: '   ' }, { reason: 3 }]) {
    assert.throws(() => generateStarMap(dir, { inventory }), (e) => e.code === 'SEALED_REASON_REQUIRED', JSON.stringify(inventory))
  }
  assert.deepEqual(generateStarMap(dir, { inventory: { reason: 'test:ops' } }).stats.inventory, { experiences: 2, sealed: 1 })
  assert.equal('inventory' in generateStarMap(dir).stats, false)
})

// ---------------------------------------------------------------- M14 导出对象里拿不到挡掉的件数

test('M14 internals.loadView 只给看得见的行，不带「挡掉了几条」', (t) => {
  const dir = dirOf(t)
  const a = exp.addExperience(dir, { text: '会封存' })
  exp.setSealed(dir, { id: a.id, sealed: true })
  const out = exp.internals.loadView(dir)
  assert.ok(Array.isArray(out))
  assert.equal(out.length, 0)
  assert.equal('hidden' in out, false)
  assert.equal(JSON.stringify(Object.keys(exp.internals)).includes('hidden'), false)
})

// ---------------------------------------------------------------- M15 写入口不制造坏封存日志

test('M15 封存事件的写入口拒绝不规范的 id（前后空白、空串、非字符串），日志一个字节都不变', (t) => {
  const dir = dirOf(t)
  const a = exp.addExperience(dir, { text: '一件' })
  exp.setSealed(dir, { id: a.id, sealed: true })
  const file = path.join(dir, 'seal-events.jsonl')
  const before = fs.readFileSync(file)
  for (const id of [' ' + a.id, a.id + ' ', '', ['x'], 7]) {
    assert.throws(() => sealEvents.decide(dir, { id, action: 'seal' }))
    assert.throws(() => sealEvents.buildRow({ id, action: 'seal' }))
    assert.throws(() => sealEvents.appendRow(dir, { id, action: 'seal', at: new Date().toISOString(), day: '2026-01-01' }))
  }
  assert.ok(fs.readFileSync(file).equals(before))
  assert.equal(exp.loadAll(dir).length, 0, '默认读取照常（没被坏行挡住）')
})

// ---------------------------------------------------------------- M16 逐条读、分页不再整读经历文件

test('M16 分页命中索引缓存、逐条读：不再为身份整读一遍经历文件（同步打开次数为 0）', async (t) => {
  const dir = dirOf(t)
  for (let i = 0; i < 12; i++) exp.addExperience(dir, { text: '第 ' + i + ' 条' })
  const sealedOne = exp.loadAll(dir)[3]
  exp.setSealed(dir, { id: sealedOne.id, sealed: true })
  const file = path.join(dir, 'self-experience.jsonl')
  const original = fs.openSync
  let opens = 0
  fs.openSync = function (p, ...rest) {
    if (path.resolve(String(p)) === path.resolve(file)) opens += 1
    return original.call(this, p, ...rest)
  }
  try {
    const first = await exp.page(dir, { limit: 4 })
    opens = 0
    const second = await exp.page(dir, { limit: 4, after: first.next })
    assert.equal(opens, 0, '第二页命中索引缓存，不该再同步整读经历文件')
    assert.equal(JSON.stringify([first, second]).includes(sealedOne.id), false)
    opens = 0
    const rows = []
    for await (const r of exp.iterate(dir)) rows.push(r)
    assert.equal(opens, 0, '逐条读的身份来自建索引那一遍，不再同步整读')
    assert.equal(rows.length, 11)
  } finally {
    fs.openSync = original
  }
})

// ---------------------------------------------------------------- M17 纯函数只收到引用者：旧 id 写的引用也剥掉

test('M17 引用者的 then.refs 写的是封存经历的旧 id：只喂引用者给纯函数也不留旧 id', (t) => {
  const B = { id: 'exp_b17', then: { text: '引用旧 id 的那条', refs: ['exp_legacy_202501061200'] }, refsInfo: [{ id: 'exp_a17', day: '2025-01-06', sealed: true }], later: [] }
  const [out] = dropMarked([B])
  assert.equal(JSON.stringify(out).includes('exp_legacy_202501061200'), false, JSON.stringify(out))
  assert.equal(JSON.stringify(out).includes('exp_a17'), false)
  // 经全量视图读出来的旧数据，走纯函数同样剥掉
  const dir = dirOf(t)
  const at = '2025-01-06T12:00:00.000Z'
  writeJsonl(dir, 'self-experience.jsonl', [
    rowAt('exp_a17', at, '有旧 id 的一件', { formerId: 'exp_legacy_202501061200' }),
    rowAt('exp_b17', '2025-01-07T12:00:00.000Z', '引用旧 id 的那条', { then: { text: '引用旧 id 的那条', refs: ['exp_legacy_202501061200'], state: { at } } })
  ])
  exp.setSealed(dir, { id: 'exp_a17', sealed: true })
  const onlyB = exp.loadAll(dir, FULL).filter((r) => r.id === 'exp_b17')
  assert.ok(JSON.stringify(onlyB).includes('exp_legacy_202501061200'), '正对照：全量视图里原样带着旧 id')
  const graph = buildAdjacency(onlyB)
  assert.equal(JSON.stringify(graph.byId.get('exp_b17')).includes('exp_legacy_202501061200'), false)
  assert.equal(JSON.stringify(exp.loadAll(dir)).includes('exp_legacy_202501061200'), false, '默认视图本来就剥掉')
})

// ---------------------------------------------------------------- S6 原始存储接口默认也挡

test('S6 laterEvents.readAll / groupByExp、recallEvents.readAll / countByExp 默认视图；原样读取要明说用途', (t) => {
  const dir = dirOf(t)
  const a = exp.addExperience(dir, { text: '会封存的一件' })
  exp.reviseExperience(dir, { id: a.id, thought: '后记正文-S6' })
  exp.markRecalled(dir, a.id, { query: '查询-S6' })
  exp.setSealed(dir, { id: a.id, sealed: true })
  assert.deepEqual(laterEvents.readAll(dir).rows, [])
  assert.equal(laterEvents.groupByExp(dir).size, 0)
  assert.deepEqual(recallEvents.readAll(dir).rows, [])
  assert.equal(recallEvents.countByExp(dir).size, 0)
  assert.equal(laterEvents.readAll(dir, FULL).rows.length, 1)
  assert.equal(laterEvents.groupByExp(dir, FULL).size, 1)
  assert.equal(recallEvents.readAll(dir, FULL).rows.length, 1)
  assert.equal(recallEvents.countByExp(dir, FULL).get(a.id).count, 1)
  assert.throws(() => recallEvents.countByExp(dir, { includeSealed: true }), (e) => e.code === 'SEALED_REASON_REQUIRED')
  corruptSeal(dir)
  assert.equal(codeOf(() => laterEvents.readAll(dir)), 'SEAL_EVENTS_CORRUPT')
})

// ---------------------------------------------------------------- S8 注入无条件拒绝 includeSealed: true

test('S8 injection.surface 只传 includeSealed: true 也拒绝', (t) => {
  const dir = dirOf(t)
  exp.addExperience(dir, { text: '灯塔故事' })
  assert.throws(() => surface(dir, { chatKey: 'private:owner', text: '灯塔故事', includeSealed: true }), /includeSealed/)
  assert.equal(surface(dir, { chatKey: 'private:owner', text: '灯塔故事', includeSealed: false }).reason, 'ok')
})
