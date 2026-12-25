// 0.42 写前比相近（lib/similar-write.js、addExperienceChecked、MCP memory_write、HTTP 服务）
//
// 起因：模型在一轮里把同一件事换着说法连记十几次——每次措辞不同、每次都成功，
// 「同样参数连续失败」的循环保护碰不到。现在：最近 10 分钟里有相近的一条时先不写，把它摆出来，
// 带 confirm: true 再调才写。字面比较分不开「同一件事换说法」和「同一句式写的另一件事」，
// 所以只是请它确认，不替它判断。
//
// 全部用临时目录和虚构文字。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { tmpDir, safeRemove } from './_safety.mjs'
import { addExperience, addExperienceChecked, loadAll, setSealed } from '../packages/core/lib/self-experience.js'
import { textSimilarity, pickSimilar, SIMILAR_DEFAULTS } from '../packages/core/lib/similar-write.js'
import * as sealEvents from '../packages/core/lib/seal-events.js'
import { createServer } from '../packages/core/bin/mcp.mjs'
import { createApp } from '../packages/core/bin/serve.mjs'

const HAS_SQLITE = typeof process.getBuiltinModule === 'function' && Boolean(process.getBuiltinModule('node:sqlite'))
const sq = HAS_SQLITE ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)
const MIGRATE = path.resolve(import.meta.dirname, '..', 'tools/migrate-storage.mjs')

const NEW = (t) => {
  const dir = tmpDir('whale-similar-')
  t.after(() => safeRemove(dir))
  return dir
}
const count = (dir) => loadAll(dir).length

// 同一件事的十一种说法（虚构）
const TAROT = [
  '小林在群里发了 .抽塔罗，我给他抽到「倒吊人」，配了一张猫猫躺平的表情，正好应景。',
  '小林在群里发 .抽塔罗，我给他抽了一张，是「倒吊人」，顺手配了猫猫躺平表情。',
  '小林又发了 .抽塔罗，我替他抽牌：倒吊人。解读成先别急，等等再说，配了那个猫猫躺平的图。',
  '给小林抽了塔罗，结果是「倒吊人」——我配了猫猫躺平表情，意思是先躺一会儿。',
  '小林 .抽塔罗，我抽出倒吊人，告诉他这周别急着做决定，发了猫猫躺平的表情应景。',
  '我给小林抽到倒吊人牌，配上猫猫躺平表情包，他这周的事先放一放。',
  '小林发了 .抽塔罗 求一张牌，我抽了「倒吊人」，又配了只躺平的猫猫，正好。',
  '刚才小林在群里抽塔罗，我给的是倒吊人，解读：换个角度看事情，别硬来。配了猫猫躺平。',
  '小林在群里求塔罗，我抽到倒吊人。顺便发了躺平猫猫的表情，看来他得先等等。',
  '又给小林抽了一张塔罗：倒吊人。我配了猫猫躺平的表情，这件事好像已经写过了。',
  '小林 .抽塔罗：倒吊人。我解读为暂停一下、换个视角，配图是猫猫躺平。'
]
const READING = [
  '下午读了《海边的灯塔》第三章，守塔人每天给信鸽喂食，写得很安静，我很喜欢。',
  '今天下午看《海边的灯塔》第三章：守塔人喂信鸽那段很安静。',
  '读到《海边的灯塔》第三章，守塔人给信鸽撒米，整章都很静，看得很舒服。',
  '下午把《海边的灯塔》第三章读完了，喂信鸽的守塔人让我觉得安心。',
  '《海边的灯塔》第三章，守塔人一个人喂鸽子，安安静静的，我挺喜欢这种写法。',
  '刚读完《海边的灯塔》第三章。守塔人和信鸽那段，安静得刚好。'
]
const CABINET = [
  'I spent the afternoon fixing the squeaky cabinet door; it finally closes quietly.',
  'Fixed the cabinet door this afternoon, no more squeaking when it closes.',
  'This afternoon I finally fixed the squeaky door on the cabinet. It shuts quietly now.',
  'The cabinet door squeaked for weeks; I fixed it today and it closes softly.'
]

test('同一件事换着说法连写：中文两组、英文一组，都只写进第一条，其余都指回它', (t) => {
  for (const list of [TAROT, READING, CABINET]) {
    const dir = NEW(t)
    const first = addExperienceChecked(dir, { text: list[0] })
    assert.equal(first.written, true)
    for (const text of list.slice(1)) {
      const res = addExperienceChecked(dir, { text })
      assert.equal(res.written, false, '没拦住：' + text)
      assert.equal(res.similar.id, first.row.id)
      assert.ok(res.similar.score >= SIMILAR_DEFAULTS.threshold)
      assert.ok(res.similar.secondsAgo >= 0 && res.similar.secondsAgo < 60)
    }
    assert.equal(count(dir), 1)
  }
})

test('不相干的事照常写，不用确认', (t) => {
  const dir = NEW(t)
  addExperienceChecked(dir, { text: TAROT[0] })
  for (const text of [
    '群里在聊晚饭吃什么，小林说想吃火锅，我推荐了楼下那家，顺便发了个流口水的猫猫。',
    '下午去楼下买了一袋橘子，老板多送了两个。',
    '阿青也抽到了「倒吊人」，我这次配了一张打哈欠的猫，告诉她别熬夜。',
    'Watered the mint on the windowsill; it has grown taller again.'
  ]) assert.equal(addExperienceChecked(dir, { text }).written, true, '误拦：' + text)
  assert.equal(count(dir), 5)
  assert.ok(textSimilarity(CABINET[0], 'Watered the mint on the windowsill; it has grown taller again.') < 0.1, '英文按词比，不相干的两句不该因为 th/he 这类字母组合显得像')
})

test('字面分不开的另一件事（给别人抽了同一种）：请它确认，confirm 后写进去，不问理由', (t) => {
  const dir = NEW(t)
  addExperienceChecked(dir, { text: TAROT[0] })
  const other = '阿青在群里发了 .抽塔罗，我给她抽到「战车」，配了一张小猫冲刺的表情。'
  const asked = addExperienceChecked(dir, { text: other })
  assert.equal(asked.written, false)
  assert.ok(asked.similar.excerpt.length > 0)
  const done = addExperienceChecked(dir, { text: other }, { confirm: true })
  assert.equal(done.written, true)
  assert.equal(done.row.then.text, other)
  assert.equal(count(dir), 2)
})

test('超过窗口的不比；similar:false 关掉；摆出来的原文只给开头一段', (t) => {
  const dir = NEW(t)
  const long = TAROT[0] + '后来群里又聊了很久，'.repeat(20)
  addExperienceChecked(dir, { text: long })
  const later = new Date(Date.now() + SIMILAR_DEFAULTS.windowMs + 60_000)
  assert.equal(addExperienceChecked(dir, { text: TAROT[1] }, { now: later }).written, true, '窗口外的不算')
  const dir2 = NEW(t)
  addExperienceChecked(dir2, { text: long })
  assert.equal(addExperienceChecked(dir2, { text: TAROT[1] }, { similar: false }).written, true)
  const dir3 = NEW(t)
  addExperienceChecked(dir3, { text: long })
  const asked = addExperienceChecked(dir3, { text: long })
  assert.equal(Array.from(asked.similar.excerpt).length, SIMILAR_DEFAULTS.excerptChars + 1, '80 字加省略号')
  assert.ok(asked.similar.excerpt.endsWith('…'))
  assert.throws(() => addExperienceChecked(dir3, { text: 'x' }, { similar: { threshold: 0 } }), /threshold/)
})

test('输入本身有错照旧抛错，不会被「有相近的」盖住；想象写不成经历', (t) => {
  const dir = NEW(t)
  addExperienceChecked(dir, { text: TAROT[0] })
  assert.throws(() => addExperienceChecked(dir, { text: '   ' }), /text cannot be empty/)
  assert.throws(() => addExperienceChecked(dir, { text: TAROT[1], feeling: Array.from({ length: 9 }, (_, i) => 'f' + i) }), /at most 8/)
  assert.throws(() => addExperienceChecked(dir, { text: TAROT[1], refs: 'exp_nope' }), /does not exist/)
  assert.throws(() => addExperienceChecked(dir, { text: TAROT[1], imagined: true }), (e) => e.code === 'IMAGINED_NOT_EXPERIENCE')
  assert.equal(count(dir), 1)
})

test('封存了的不拿来比，原文也不露；封存日志有坏行时按展示读取拒绝且不写', (t) => {
  const dir = NEW(t)
  const a = addExperienceChecked(dir, { text: TAROT[0] })
  assert.equal(setSealed(dir, { id: a.row.id, sealed: true }).ok, true)
  const res = addExperienceChecked(dir, { text: TAROT[1] })
  assert.equal(res.written, true, '封存的那条不该挡住新的一条')
  assert.equal(JSON.stringify(res).includes('倒吊人」，配了一张'), false, '回执里不能带出封存那条的原文')

  const dir2 = NEW(t)
  addExperienceChecked(dir2, { text: TAROT[0] })
  fs.appendFileSync(sealEvents.eventsFile(dir2), '{坏行\n')
  assert.throws(() => addExperienceChecked(dir2, { text: TAROT[1] }), (error) => error.code === 'SEAL_EVENTS_CORRUPT')
  assert.equal(loadAll(dir2, { allowCorrupt: true, allowSealCorrupt: true, includeSealed: true, reason: 'test:similar-corrupt-count' }).length, 1, '展示门禁失败不能写成一次成功新增')
})

test('addExperience 本身不变：契约 §3.1-3 不幂等，每次调用都是一条新记录', (t) => {
  const dir = NEW(t)
  addExperience(dir, { text: TAROT[0] })
  addExperience(dir, { text: TAROT[0] })
  assert.equal(count(dir), 2)
})

test('pickSimilar：一样像时取更近的那条；未来时间的行（钟被调过）不算', () => {
  const now = new Date('2026-12-16T12:00:00Z')
  const c = (id, secAgo, text) => ({ id, day: '2026-12-16', at: new Date(now.getTime() - secAgo * 1000).toISOString(), text })
  const hit = pickSimilar(TAROT[0], [c('exp_old', 300, TAROT[0]), c('exp_new', 30, TAROT[0])], { now })
  assert.equal(hit.id, 'exp_new')
  assert.equal(hit.secondsAgo, 30)
  assert.equal(pickSimilar(TAROT[0], [c('exp_future', -3600, TAROT[0])], { now }), null)
})

sq('sqlite 后端：同样只写进第一条；封存的同样不比', (t) => {
  const dir = NEW(t)
  addExperience(dir, { text: '先有一条，好迁移' })
  execFileSync(process.execPath, [MIGRATE, dir, '--write'], { stdio: 'pipe' })
  const first = addExperienceChecked(dir, { text: TAROT[0] }, { backend: 'sqlite' })
  assert.equal(first.written, true)
  const res = addExperienceChecked(dir, { text: TAROT[2] }, { backend: 'sqlite' })
  assert.equal(res.written, false)
  assert.equal(res.similar.id, first.row.id)
  assert.equal(setSealed(dir, { id: first.row.id, sealed: true }, { backend: 'sqlite' }).ok, true)
  assert.equal(addExperienceChecked(dir, { text: TAROT[2] }, { backend: 'sqlite' }).written, true)
  assert.equal(loadAll(dir, { backend: 'sqlite', includeSealed: true, reason: 'test:count-all' }).length, 3)
})

// ── MCP ────────────────────────────────────────────────────────────────
function mcp(t, extra = {}) {
  const data = NEW(t)
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  const handle = createServer({ data, mem, owner: false, readonly: false, lang: 'zh', ...extra })
  let next = 1
  const call = (name, args) => handle({ jsonrpc: '2.0', id: next++, method: 'tools/call', params: { name, arguments: args } }).result
  return { call, mem }
}

test('MCP memory_write：相近的先不写，回执 ok:true、written:false、摆出那条；confirm 后写进去', (t) => {
  const { call, mem } = mcp(t)
  const first = call('memory_write', { text: TAROT[0], feeling: ['开心'] })
  assert.equal(first.structuredContent.ok, true)
  assert.equal(first.structuredContent.written, undefined, '写进去时回执形状和以前一样')
  const firstId = first.structuredContent.id
  for (const text of TAROT.slice(1)) {
    const r = call('memory_write', { text })
    assert.equal(r.isError, false)
    assert.equal(r.structuredContent.ok, true)
    assert.equal(r.structuredContent.written, false)
    assert.equal(r.structuredContent.similar.id, firstId)
    assert.match(r.structuredContent.note, /confirm: true/)
    assert.equal(JSON.parse(r.content[0].text).written, false, '文本回执和结构化回执是同一份')
    assert.equal(r.structuredContent.repeatFailures, undefined, '这不是失败，不进失败计数')
  }
  assert.equal(loadAll(mem).length, 1)
  const ok = call('memory_write', { text: TAROT[1], confirm: true })
  assert.ok(ok.structuredContent.id)
  assert.equal(loadAll(mem).length, 2)
  assert.equal(call('memory_write', { text: TAROT[2], confirm: 'yes' }).isError, true)
})

test('MCP：--similar-check false 回到每次直接写；工具表里有 confirm 参数', (t) => {
  const { call, mem } = mcp(t, { similarCheck: false })
  call('memory_write', { text: TAROT[0] })
  call('memory_write', { text: TAROT[0] })
  assert.equal(loadAll(mem).length, 2)
  const data = NEW(t)
  const handle = createServer({ data, mem: path.join(data, 'm'), owner: false, readonly: false, lang: 'en' })
  const list = handle({ jsonrpc: '2.0', id: 1, method: 'tools/list' }).result.tools
  const write = list.find((x) => x.name === 'memory_write')
  assert.equal(write.inputSchema.properties.confirm.type, 'boolean')
  assert.match(write.description, /One thing is written once/)
})

// ── HTTP ────────────────────────────────────────────────────────────────
const TOKEN = 'similar-write-test-token-' + 'x'.repeat(32)
function http(t, extra = {}) {
  const data = NEW(t)
  const app = createApp({ data, mem: path.join(data, 'plugin-data', 'biomimetic-memory'), owner: false, readonly: false, lang: 'zh', token: TOKEN, ...extra })
  const call = (name, args, extra = {}) => app.handle({ method: 'POST', url: '/v1/tools/' + name, headers: { host: '127.0.0.1:7411', authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json', ...extra }, body: JSON.stringify(args || {}) })
  return { app, call }
}

test('HTTP 服务默认不比（调用方常是只看 ok 的程序）；--similar-check true 才比，没写的那次不占幂等键', (t) => {
  const off = http(t)
  off.call('memory_write', { text: TAROT[0] })
  off.call('memory_write', { text: TAROT[0] })
  assert.equal(off.call('memory_read', {}).body.result.items.length, 2)

  const on = http(t, { similarCheck: true })
  on.call('memory_write', { text: TAROT[0] })
  const before = on.app.metrics().lastMemoryWriteAt
  assert.ok(before)
  const key = { 'idempotency-key': 'turn-7-write' }
  const asked = on.call('memory_write', { text: TAROT[1] }, key)
  assert.equal(asked.status, 200)
  assert.equal(asked.body.result.written, false)
  assert.equal(on.app.metrics().lastMemoryWriteAt, before, '没写的那次不算最近一次写入')
  const confirmed = on.call('memory_write', { text: TAROT[1], confirm: true }, key)
  assert.equal(confirmed.status, 200, '同一轮的键带 confirm 再调，不能撞 409')
  assert.ok(confirmed.body.result.id)
  assert.equal(on.call('memory_read', {}).body.result.items.length, 2)
})

test('HTTP 命令行：--similar-check 认得，不给就是关', async () => {
  const { parseServeArgs } = await import('../packages/core/bin/serve.mjs')
  const env = { THEN_LATER_SERVE_TOKEN: TOKEN }
  const dir = path.resolve('不存在的数据根-只解析参数')
  assert.equal(parseServeArgs(['--data', dir], env).similarCheck, false)
  assert.equal(parseServeArgs(['--data', dir, '--similar-check', 'true'], env).similarCheck, true)
  assert.throws(() => parseServeArgs(['--data', dir, '--similar-check'], env), /explicit value/)
})
