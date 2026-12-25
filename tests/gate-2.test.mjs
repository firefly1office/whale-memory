import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as facts from '../packages/core/lib/fact-key.js'
import * as unfinished from '../packages/core/lib/unfinished-events.js'
import * as links from '../packages/core/lib/link-events.js'
import * as seals from '../packages/core/lib/seal-events.js'
import { createServer } from '../packages/core/bin/mcp.mjs'
import { createApp } from '../packages/core/bin/serve.mjs'
import { dropMarked } from '../packages/core/lib/visibility.js'
import { expandHits } from '../packages/core/lib/graph-expand.js'
import { buildCueTable } from '../packages/core/lib/cue-table.js'
import { factsFromExperiences } from '../packages/core/lib/evidence-from-experience.js'
import { renderHitsForContext } from '../packages/core/lib/context-budget.js'

const NEW = (t, name = 'whale-gate2-') => {
  const dir = tmpDir(name)
  t.after(() => safeRemove(dir))
  return dir
}
const lines = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : ''
const coded = (fn, code) => {
  try {
    const result = fn()
    if (result?.ok === false) {
      assert.equal(result.code, code)
      return Object.assign(new Error(result.error), { code: result.code })
    }
    assert.fail('应当失败')
  } catch (error) {
    assert.equal(error.code, code)
    return error
  }
}
const sameExceptToken = (hidden, missing, hiddenToken, missingToken) => {
  assert.equal(hidden.message.split(hiddenToken).join('<token>'), missing.message.split(missingToken).join('<token>'))
}
const receiptError = (result) => {
  assert.equal(result.ok, false)
  assert.equal(result.code, 'EXPERIENCE_NOT_FOUND')
  return result.error
}

function sealedWorld(t) {
  const dir = NEW(t)
  const target = exp.addExperience(dir, { text: '只有封存正文才知道的标记', thought: '旧想法', unfinished: '未完的事' })
  const other = exp.addExperience(dir, { text: '另一件看得见的事' })
  assert.equal(exp.setSealed(dir, { id: target.id, sealed: true }).ok, true)
  return { dir, target, other }
}

for (const [name, invoke, file] of [
  ['refs', (dir, id) => exp.addExperience(dir, { text: '新回想', refs: [id] }), 'self-experience.jsonl'],
  ['改主意', (dir, id) => exp.reviseExperience(dir, { id, thought: '新想法' }), 'later-events.jsonl'],
  ['未完', (dir, id) => exp.setUnfinishedState(dir, { id, choice: 'done' }), 'unfinished-events.jsonl'],
  ['想起', (dir, id) => exp.markRecalled(dir, id), 'recall-events.jsonl'],
  ['事实', (dir, id) => facts.setFact(dir, { key: '测试.事实', value: '新值', expId: id }), 'fact-events.jsonl']
]) {
  test('②-2.1 当前 id 写隐藏经历与不存在逐字相同且不写：' + name, (t) => {
    const { dir, target } = sealedWorld(t)
    const fileName = path.join(dir, file)
    const before = lines(fileName)
    const hidden = coded(() => invoke(dir, target.id), 'EXPERIENCE_NOT_FOUND')
    const missing = coded(() => invoke(dir, 'exp_definitely_missing'), 'EXPERIENCE_NOT_FOUND')
    sameExceptToken(hidden, missing, target.id, 'exp_definitely_missing')
    assert.equal(lines(fileName), before)
  })
}

test('②-2.1 联想两端都挡隐藏当前 id，错误与不存在相同', (t) => {
  const { dir, target, other } = sealedWorld(t)
  for (const args of [{ from: target.id, to: other.id }, { from: other.id, to: target.id }]) {
    const hidden = exp.linkExperiences(dir, { ...args, reason: '理由' })
    const missing = exp.linkExperiences(dir, { ...args, from: args.from === target.id ? 'exp_missing' : args.from, to: args.to === target.id ? 'exp_missing' : args.to, reason: '理由' })
    sameExceptToken({ message: receiptError(hidden) }, { message: receiptError(missing) }, target.id, 'exp_missing')
  }
  assert.equal(fs.existsSync(path.join(dir, 'link-events.jsonl')), false)
})

test('②-2.1 setFact noop 不吐旧事件；新写只有白名单字段与调用值', (t) => {
  const dir = NEW(t)
  const first = facts.setFact(dir, { key: '她.咖啡', value: '绝密旧值', note: '旧备注', now: '2026-01-01T00:00:00Z' })
  assert.equal(first.ok, true)
  assert.ok(first.id && first.at)
  assert.equal(first.event, undefined)
  assert.equal(first.value, '绝密旧值')
  const again = facts.setFact(dir, { key: '她.咖啡', value: '绝密旧值', note: '这次的新备注' })
  assert.deepEqual(again, { ok: true, noop: true, key: '她.咖啡', value: '绝密旧值' })
  assert.equal(JSON.stringify(again).includes('旧备注'), false)
  const second = facts.setFact(dir, { key: '她.咖啡', value: '新值' })
  assert.equal(second.supersededBy, first.id)
  assert.equal(second.event, undefined)
})

test('②-2.1 隐藏经历上的旧事实不进入 supersededBy 回执', (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '会被封存的依据' })
  const b = exp.addExperience(dir, { text: '看得见的依据' })
  const first = facts.setFact(dir, { key: '她.咖啡', value: '旧', expId: a.id })
  exp.setSealed(dir, { id: a.id, sealed: true })
  const second = facts.setFact(dir, { key: '她.咖啡', value: '新', expId: b.id })
  assert.equal(second.id && second.at !== '', true)
  assert.equal(second.supersededBy, undefined)
  assert.equal(JSON.stringify(second).includes(first.id), false)
})

test('②-2.1 公开 decide / link 与业务 noop 不吐旧行、旧 id、旧 at', (t) => {
  const dir = NEW(t)
  assert.deepEqual(unfinished.decide(dir, { id: 'exp_a', choice: 'reopen' }), { ok: true, noop: true, choice: 'reopen' })
  const u1 = unfinished.decide(dir, { id: 'exp_a', choice: 'done', note: '第一次' })
  const u2 = unfinished.decide(dir, { id: 'exp_a', choice: 'done', note: '第二次' })
  assert.deepEqual(u2, { ok: true, noop: true, choice: 'done' })
  assert.ok(u1.id && u1.at)
  assert.equal(u1.note, '第一次')

  const l1 = links.link(dir, { from: 'exp_a', to: 'exp_b', reason: '有关' })
  const l2 = links.link(dir, { from: 'exp_b', to: 'exp_a', reason: '另一个理由' })
  assert.deepEqual(l2, { ok: true, noop: true })
  assert.ok(l1.at)
  assert.equal(l1.reason, undefined)

  const s1 = seals.decide(dir, { id: 'exp_a', action: 'seal', note: '第一次' })
  const s2 = seals.decide(dir, { id: 'exp_a', action: 'seal', note: '第二次' })
  assert.deepEqual(s2, { ok: true, noop: true, action: 'seal' })
  assert.ok(s1.id && s1.at)
})

test('②-2.1 self 写 noop 只给本单允许的字段', (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '一', unfinished: '待办' })
  const b = exp.addExperience(dir, { text: '二' })
  assert.deepEqual(exp.setUnfinishedState(dir, { id: a.id, choice: 'reopen' }), { ok: true, noop: true, choice: 'reopen' })
  exp.setUnfinishedState(dir, { id: a.id, choice: 'done' })
  assert.deepEqual(exp.setUnfinishedState(dir, { id: a.id, choice: 'done' }), { ok: true, noop: true, choice: 'done' })
  exp.linkExperiences(dir, { from: a.id, to: b.id, reason: '有关' })
  assert.deepEqual(exp.linkExperiences(dir, { from: b.id, to: a.id, reason: '另一个理由' }), { ok: true, noop: true })
  exp.setSealed(dir, { id: a.id, sealed: true })
  const noop = exp.setSealed(dir, { id: a.id, sealed: true })
  assert.equal(noop.ok && noop.noop && noop.id === a.id, true)
  assert.equal(noop.at, undefined)
})

test('②-2.1 写前查相近走完整展示门禁，坏日志不报成功也不写入', (t) => {
  const dir = NEW(t)
  exp.addExperience(dir, { text: '相近的原文' })
  fs.writeFileSync(path.join(dir, 'seal-events.jsonl'), '{bad\n')
  coded(() => exp.addExperienceChecked(dir, { text: '相近的原文' }), 'SEAL_EVENTS_CORRUPT')
  assert.equal(exp.internals && true, true)
  assert.equal(lines(path.join(dir, 'self-experience.jsonl')).trim().split('\n').length, 1)
})

test('②-2.2 MCP 失败有 code，存储路径和行号不回显', (t) => {
  const dir = NEW(t)
  const mem = path.join(dir, 'plugin-data', 'biomimetic-memory')
  const handle = createServer({ data: dir, mem, owner: false, readonly: false, lang: 'zh' })
  exp.addExperience(mem, { text: '正常' })
  fs.writeFileSync(path.join(mem, 'seal-events.jsonl'), '{bad\n')
  const reply = handle({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'memory_recall', arguments: { query: '正常' } } })
  const result = reply.result.structuredContent
  assert.equal(result.code, 'SEAL_EVENTS_CORRUPT')
  assert.equal(result.ok, false)
  assert.equal(JSON.stringify(result).includes(dir), false)
  assert.doesNotMatch(result.error, /line \d+|第 \d+ 行/)
})

test('②-2.2 CLI / HTTP 的错误出口带 code 且不泄露存储路径', (t) => {
  const dir = NEW(t)
  const cli = path.resolve(import.meta.dirname, '../packages/core/bin/memory-cli.mjs')
  const run = spawnSync(process.execPath, [cli, 'recall', '--data', dir, '--query', 'x'], { encoding: 'utf8' })
  // 先造一个真实目录和坏封存日志，再跑失败出口。
  const mem = path.join(dir, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  fs.writeFileSync(path.join(mem, 'seal-events.jsonl'), '{bad\n')
  const failed = spawnSync(process.execPath, [cli, 'recall', '--data', dir, '--query', 'x'], { encoding: 'utf8' })
  assert.equal(failed.status, 1)
  const body = JSON.parse(failed.stdout)
  assert.equal(body.code, 'SEAL_EVENTS_CORRUPT')
  assert.equal(failed.stdout.includes(dir), false)
  assert.equal(run.status, 0)

  const app = createApp({ data: dir, mem, owner: false, readonly: false, lang: 'zh', token: 'gate2-token-' + 'x'.repeat(32) }, { logError: () => {} })
  const http = app.handle({ method: 'POST', url: '/v1/tools/memory_recall', headers: { host: '127.0.0.1', authorization: 'Bearer gate2-token-' + 'x'.repeat(32), 'content-type': 'application/json' }, body: '{"query":"x"}' })
  assert.equal(http.body.error.detail, 'SEAL_EVENTS_CORRUPT')
  assert.equal(JSON.stringify(http.body).includes(dir), false)
})


test('②-2.5 dropMarked 两遍收键，打乱 rows、在 rows/also 间挪动结果集合不变', () => {
  const visible = () => ({ id: 'A', then: { text: '可见', refs: ['H'] }, refsInfo: [{ id: 'H', sealed: true }], via: { seeds: ['H', 'A'], seedCount: 2, kind: 'refs' } })
  const hidden = () => ({ id: 'H', formerId: 'OLD_H', sealed: true, then: { text: '隐藏正文' } })
  const snapshot = (rows, also = []) => dropMarked(rows, { also }).map((r) => ({ id: r.id, refs: r.then.refs, refsInfo: r.refsInfo, via: r.via }))
  const expected = [{ id: 'A', refs: undefined, refsInfo: undefined, via: { seeds: ['A'], seedCount: 1, kind: 'refs' } }]
  assert.deepEqual(snapshot([visible(), hidden()]), expected)
  assert.deepEqual(snapshot([hidden(), visible()]), expected)
  assert.deepEqual(snapshot([visible()], [hidden()]), expected)
  assert.deepEqual(dropMarked([{ id: 'A', via: { view: 'full', seeds: ['A'], seedCount: 1 } }])[0].via, undefined)
  assert.deepEqual(dropMarked([{ id: 'A', via: { seeds: ['A'], seedCount: 9 } }])[0].via, undefined)
})

test('②-2.5 via.seeds 不截断，全量 via 带 view 且进纯函数后整段删除', () => {
  const target = { id: 'target', at: '2026-01-01', then: { text: '目标' }, refsInfo: [], links: [], chapters: [] }
  const seeds = Array.from({ length: 7 }, (_, i) => ({ id: 's' + i, at: '2026-01-02', then: { text: '种子' + i }, refsInfo: [{ id: 'target' }], links: [], chapters: [] }))
  const out = expandHits({ rows: [...seeds, target], hits: seeds, limit: 20 })
  assert.equal(out.length, 1)
  assert.equal(out[0].via.seedCount, 7)
  assert.deepEqual(out[0].via.seeds, seeds.map((r) => r.id))
  const full = expandHits({ rows: [...seeds, target], hits: seeds, limit: 20, includeSealed: true })
  assert.equal(full[0].via.view, 'full')
  assert.deepEqual(full[0].via.seeds, seeds.map((r) => r.id))
  assert.equal(dropMarked(full)[0].via, undefined)
})

test('②-2.5 全量指路覆盖无主封存键和弱旧 id，只给 id/sealed 不给摘要', (t) => {
  const dir = NEW(t)
  const row = (id, text, formerId, refs) => ({ id, at: '2026-01-01T00:00:00Z', day: '2026-01-01', then: { text, ...(refs ? { refs } : {}) }, ...(formerId ? { formerId } : {}) })
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl'), [
    row('R', '引用者', '', ['ORPHAN', 'F']),
    row('H', '隐藏者的唯一正文', 'F'),
    row('V', '共用旧 id 的可见者', 'F')
  ].map(JSON.stringify).join('\n') + '\n')
  fs.writeFileSync(path.join(dir, 'seal-events.jsonl'), [
    { id: 'H', action: 'seal', at: '2026-01-02T00:00:00Z', day: '2026-01-02' },
    { id: 'ORPHAN', action: 'seal', at: '2026-01-02T00:00:00Z', day: '2026-01-02' }
  ].map(JSON.stringify).join('\n') + '\n')
  const full = exp.loadAll(dir, { includeSealed: true, reason: 'test:gate2-pointers' })
  const refs = full.find((r) => r.id === 'R').refsInfo
  assert.deepEqual(refs, [{ id: 'ORPHAN', sealed: true }, { id: 'F', sealed: true }])
  assert.equal(JSON.stringify(refs).includes('隐藏者的唯一正文'), false)
  const normal = exp.loadAll(dir)
  assert.equal(normal.find((r) => r.id === 'R').refsInfo, undefined)
})

test('②-2.5 context-budget / cue-table / evidence 都先走 dropMarked', () => {
  const hidden = { id: 'H', sealed: true, at: '2026-01-01', then: { text: '绝不展示', feeling: ['秘密'], state: { at: '2026-01-01', mood: '秘密心情' }, quote: null }, later: [] }
  const visible = { id: 'V', at: '2026-01-01', day: '2026-01-01', then: { text: '正常可见正文', feeling: [], thought: '', unfinished: '', quote: null }, later: [] }
  assert.equal(buildCueTable([hidden, visible]).records.some((r) => r.id === 'H'), false)
  assert.equal(JSON.stringify(factsFromExperiences([hidden, visible])).includes('秘密'), false)
  const rendered = renderHitsForContext([hidden, visible], { budgetChars: 2000, now: null })
  assert.equal(rendered.text.includes('绝不展示'), false)
  assert.deepEqual(rendered.included, ['V'])
})

test('②-2.6 默认事实视图剥掉指向隐藏后继的 supersededBy / supersededAt', (t) => {
  const dir = NEW(t)
  const a = exp.addExperience(dir, { text: '旧事实的可见依据' })
  const b = exp.addExperience(dir, { text: '新事实会被隐藏的依据' })
  const first = facts.setFact(dir, { key: '她.咖啡', value: '旧值', expId: a.id, now: '2026-01-01T00:00:00Z' })
  const second = facts.setFact(dir, { key: '她.咖啡', value: '隐藏新值', expId: b.id, now: '2026-01-02T00:00:00Z' })
  exp.setSealed(dir, { id: b.id, sealed: true })
  const normal = facts.readFacts(dir)
  assert.equal(normal.current.length, 0)
  assert.equal(normal.all.length, 1)
  assert.equal(normal.all[0].id, first.id)
  assert.equal(normal.all[0].supersededBy, undefined)
  assert.equal(normal.all[0].supersededAt, undefined)
  assert.equal(JSON.stringify(normal).includes(second.id), false)
  const full = facts.readFacts(dir, { includeSealed: true, reason: 'test:fact-successor' })
  assert.equal(full.all[0].supersededBy, second.id)
})


const TOKEN2 = 'gate2-replay-token-' + 'x'.repeat(32)
function http2(t, mem) {
  const app = createApp({ data: path.dirname(mem), mem, owner: false, readonly: false, lang: 'zh', token: TOKEN2 }, { logError: () => {} })
  return {
    app,
    call: (name, args, key) => app.handle({ method: 'POST', url: '/v1/tools/' + name, headers: {
      host: '127.0.0.1', authorization: 'Bearer ' + TOKEN2, 'content-type': 'application/json', ...(key ? { 'idempotency-key': key } : {})
    }, body: JSON.stringify(args) })
  }
}

test('②-2.4 重放先开读取门：坏日志报错、不重写、不交缓存成功', (t) => {
  const mem = NEW(t)
  const { app, call } = http2(t, mem)
  const first = call('memory_write', { text: '只写一次' }, 'replay-gate')
  assert.equal(first.body.ok, true)
  const file = path.join(mem, 'self-experience.jsonl')
  const before = lines(file)
  fs.writeFileSync(path.join(mem, 'seal-events.jsonl'), '{bad\n')
  const failed = call('memory_write', { text: '只写一次' }, 'replay-gate')
  assert.equal(failed.status, 500)
  assert.equal(failed.body.error.detail, 'SEAL_EVENTS_CORRUPT')
  assert.equal(failed.headers, undefined)
  assert.equal(lines(file), before)
  assert.equal(app.metrics().idempotentReplays, 0)
  fs.rmSync(path.join(mem, 'seal-events.jsonl'))
  const replay = call('memory_write', { text: '只写一次' }, 'replay-gate')
  assert.equal(replay.headers['Idempotent-Replay'], 'true')
  assert.equal(replay.body.result.replayed, true)
  assert.equal(replay.body.result.id, first.body.result.id)
  assert.equal(lines(file), before)
})

test('②-2.4 重放按当前身份再过滤；原请求逐字给过的 id 例外', (t) => {
  const mem = NEW(t)
  const row = exp.addExperience(mem, { text: '先写下' })
  const raw = JSON.parse(lines(path.join(mem, 'self-experience.jsonl')).trim())
  raw.formerId = 'FORMER_REPLAY'
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), JSON.stringify(raw) + '\n')
  const { call } = http2(t, mem)
  const first = call('memory_revise', { id: 'FORMER_REPLAY', thought: '后来的想法' }, 'alias-replay')
  assert.equal(first.body.result.id, row.id)
  assert.equal(call('memory_seal', { id: row.id, sealed: true }).body.ok, true)
  const replay = call('memory_revise', { id: 'FORMER_REPLAY', thought: '后来的想法' }, 'alias-replay')
  assert.equal(replay.body.result.replayed, true)
  assert.equal(replay.body.result.id, undefined)
  assert.equal(replay.body.result.at, first.body.result.at)
  assert.equal(lines(path.join(mem, 'later-events.jsonl')).trim().split('\n').length, 1)

  const direct = call('memory_revise', { id: row.id, thought: '另一个想法' }, 'direct-replay')
  // 已隐藏时不能产生这个新成功；另用解封后写入，再封存后重放来验证 token 例外。
  assert.equal(direct.body.ok, false)
  call('memory_seal', { id: row.id, sealed: false })
  const wrote = call('memory_revise', { id: row.id, thought: '另一个想法' }, 'direct-replay')
  assert.equal(wrote.body.ok, true)
  call('memory_seal', { id: row.id, sealed: true })
  const directReplay = call('memory_revise', { id: row.id, thought: '另一个想法' }, 'direct-replay')
  assert.equal(directReplay.body.result.id, row.id)
  assert.equal(directReplay.body.result.replayed, true)
})

test('②-2.4 管理操作重放保留原回执并加 replayed', (t) => {
  const mem = NEW(t)
  const row = exp.addExperience(mem, { text: '管理目标' })
  const { call } = http2(t, mem)
  const first = call('memory_seal', { id: row.id, sealed: true, note: '调用方说明' }, 'seal-replay')
  const replay = call('memory_seal', { id: row.id, sealed: true, note: '调用方说明' }, 'seal-replay')
  assert.deepEqual(replay.body.result, { ...first.body.result, replayed: true })
  assert.equal(replay.body.result.id, row.id)
  assert.equal(lines(path.join(mem, 'seal-events.jsonl')).trim().split('\n').length, 1)
})


test('②-2.6 api-tiers 按函数覆盖，原始日志 / openBackend / doctor 都是 ops', async () => {
  const core = path.resolve(import.meta.dirname, '../packages/core')
  const tiers = JSON.parse(fs.readFileSync(path.join(core, 'api-tiers.json'), 'utf8'))
  const pkg = JSON.parse(fs.readFileSync(path.join(core, 'package.json'), 'utf8'))
  for (const [sub, entries] of Object.entries(tiers.functions)) {
    if (sub.startsWith('$')) continue
    const target = pkg.exports[sub]
    const mod = await import(new URL(target.default || target, new URL('../packages/core/', import.meta.url)))
    for (const [name, tier] of Object.entries(entries)) {
      assert.equal(typeof mod[name], 'function', sub + '.' + name)
      assert.equal(tier, 'ops', sub + '.' + name)
    }
  }
  assert.equal(tiers.functions['./storage/backend'].openBackend, 'ops')
  assert.equal(tiers.functions['./ops/doctor'].runDoctor, 'ops')
  for (const sub of ['./recall-events', './later-events', './unfinished-events', './seal-events', './link-events', './chapter-events']) {
    assert.equal(tiers.functions[sub].readAll, 'ops')
  }
  assert.match(fs.readFileSync(path.join(core, 'README.md'), 'utf8'), /不得拿去展示，也不得拼进提示词/)
})

test('②-2.6 /v1/doctor 经本机授权后也只给固定状态与条数', (t) => {
  const mem = NEW(t)
  const marker = 'exp_SECRET_DOCTOR'
  const app = createApp({ data: path.dirname(mem), mem, owner: false, readonly: false, token: TOKEN2 }, {
    doctor: () => ({ ok: false, dir: mem, checks: [
      { name: '目录', ok: true, detail: mem },
      { name: '封存', ok: false, detail: marker + ' 隐藏说明' }
    ], inventory: { files: [{ id: marker }] } })
  })
  const denied = app.handle({ method: 'GET', url: '/v1/doctor', headers: { host: '127.0.0.1' } })
  assert.equal(denied.status, 401)
  const out = app.handle({ method: 'GET', url: '/v1/doctor', headers: { host: '127.0.0.1', authorization: 'Bearer ' + TOKEN2 } })
  assert.equal(out.status, 200)
  assert.deepEqual(out.body.report, {
    ok: false,
    checks: [{ name: '目录', ok: true }, { name: '封存', ok: false }],
    counts: { checks: 2, passed: 1, failed: 1 }
  })
  assert.equal(JSON.stringify(out.body).includes(marker), false)
  assert.equal(JSON.stringify(out.body).includes(mem), false)
})
