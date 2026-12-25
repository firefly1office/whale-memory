import assert from 'node:assert/strict'
import test from 'node:test'
import http from 'node:http'
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { activeMemory, dualRecall, eraseExperience, memoryLayers, selfExperience as exp } from '../packages/core/index.js'
import { buildTools } from '../packages/core/bin/mcp.mjs'
import { recallLocal } from '../packages/core/lib/local-recall.js'
import { corpusEmbedder } from '../packages/core/lib/context-vectors.js'
import { tmpDir, safeRemove } from './_safety.mjs'

function memory(t) {
  const dir = tmpDir('whale-layers-test-')
  t.after(() => safeRemove(dir))
  return dir
}
async function server(t, handler) {
  const requests = []
  const srv = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const body = JSON.parse(raw)
    requests.push(body)
    const reply = handler(body, requests.length)
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify(reply))
  })
  await new Promise(resolve => srv.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => srv.close(resolve)))
  return { port: srv.address().port, requests }
}
function reply(body) {
  const schema = body.response_format?.json_schema.name
  let content = body.grammar?.includes('AB') ? 'B' : '1'
  if (schema === 'premise') content = JSON.stringify({ slot: '办法', claim: '要怎样做', actual: '原文记录办法', verdict: '成立', passage: 1 })
  if (schema === 'comparison') content = JSON.stringify({ actual: '原文有记载', unsupported: '', verdict: '一致' })
  return { choices: [{ message: { content }, logprobs: { content: [{ logprob: 0 }] } }] }
}

test('working, then and later keep source paths; sealing/missing sources close dependent views', t => {
  const dir = memory(t)
  const original = exp.addExperience(dir, { text: '买了灯罩', thought: '颜色很合适', unfinished: '量灯座' })
  exp.reviseExperience(dir, { id: original.id, thought: '现在觉得太暗' })
  const second = exp.addExperience(dir, { text: '因此换了灯罩', refs: [original.id] })
  exp.addExperience(dir, { text: '记下整修计划', refs: [second.id] })
  const read = options => memoryLayers.readLayers(dir, options)
  assert.deepEqual(read({ layer: 'reflective' })[0].fields.map(f => f.source), ['then.thought', 'later[0].thought'])
  assert.deepEqual(read({ layer: 'working' })[0].fields.map(f => f.text), ['量灯座'])
  assert.deepEqual(read({ allows: r => r.id !== original.id }), [])
  const restricted = memoryLayers.visibleEvents(dir, { allows: r => r.id === original.id })
  assert.ok(!JSON.stringify(restricted).includes('因此换了灯罩'))
  assert.equal(restricted[0].citedBy, undefined)
  exp.setUnfinishedState(dir, { id: original.id, choice: 'done' })
  assert.deepEqual(read({ layer: 'working' }), [])
  exp.setSealed(dir, { id: original.id, sealed: true })
  assert.deepEqual(read({}), [])
  exp.setSealed(dir, { id: original.id, sealed: false })
  assert.equal(read({}).length, 3)
  eraseExperience(dir, { id: original.id, actor: 'host', reason: '清理虚构的来源记录' })
  assert.deepEqual(read({}), [])
})

test('a withdrawn source stays closed after an old file returns or a legacy alias appears unique', t => {
  const dir = memory(t)
  const file = path.join(dir, 'self-experience.jsonl')
  const at = '2020-01-01T10:00:00.000Z'
  const formerId = 'exp_legacy_202001011000'
  const records = [
    { at, text: '甲记录的船期' }, { at, text: '乙记录的天气' },
    { id: 'note', at, then: { text: '旧船期的备忘', refs: [formerId] } }
  ]
  const original = records.map(r => JSON.stringify(r)).join('\n') + '\n'
  fs.writeFileSync(file, original)
  const [a, b] = exp.loadAll(dir)
  const ids = () => memoryLayers.readLayers(dir).map(r => r.id)
  assert.deepEqual(ids(), [a.id, b.id])
  // 统一身份 ① fix2 保守规则：甲和乙共用旧 id，库的撤回现在拒绝、零改动（ERASE_SHARED_ALIAS）。
  // 这条测的是分层读取在「撤回过之后」的行为，所以改成直接摆出旧版本撤回留下的状态：删掉甲那一行、写一条带 ambiguousIds 的旧墓碑。
  assert.throws(() => eraseExperience(dir, { id: a.id, reason: '撤回虚构的船期', actor: 'host' }), (e) => e.code === 'ERASE_SHARED_ALIAS')
  assert.equal(fs.readFileSync(file, 'utf8'), original, '拒绝时一个字节都不改')
  fs.writeFileSync(file, records.slice(1).map(r => JSON.stringify(r)).join('\n') + '\n')
  const hash = createHash('sha256').update(JSON.stringify(records[0]), 'utf8').digest('hex')
  fs.writeFileSync(path.join(dir, 'tombstones.jsonl'), JSON.stringify({ v: 1, id: a.id, ids: [a.id], ambiguousIds: [formerId], at, reason: '旧版本撤回', actor: 'host', hash }) + '\n')
  assert.deepEqual(ids(), [b.id])
  fs.writeFileSync(file, original)
  assert.deepEqual(ids(), [b.id])
  fs.appendFileSync(path.join(dir, 'tombstones.jsonl'), 'broken\n')
  assert.throws(ids, (e) => e.code === 'TOMBSTONES_CORRUPT')
})

test('semantic-only candidate survives fusion, reaches genuine HTTP interfaces and returns a source field', async t => {
  const dir = memory(t)
  const target = exp.addExperience(dir, { text: '阿绫沿梯井上到天台。' })
  exp.addExperience(dir, { text: '周日打了羽毛球。' })
  const embed = await server(t, body => ({ data: body.input.map((text, index) => ({
    index, embedding: text.includes('羽毛球') ? [0, 5] : [3, 0]
  })).reverse() }))
  const judge = await server(t, reply)
  const options = { layer: 'episodic', port: judge.port, model: 'judge-route', embed: dualRecall.localEmbedder(embed.port, 'test-model') }
  const result = await dualRecall.recallDual(dir, '从哪儿脱困？', options)
  assert.equal(result.items[0].id, target.id)
  assert.equal(result.items[0].passages[0].text, '阿绫沿梯井上到天台。')
  assert.equal(result.items[0].layer, 'episodic')
  assert.equal(embed.requests[0].model, 'test-model')
  assert.ok(judge.requests.length >= 3)
  assert.ok(judge.requests.every(body => body.model === 'judge-route'))
})

test('sealing a source while embedding or judging suppresses subsequent disclosure', async t => {
  for (const phase of ['embed', 'judge']) {
    const dir = memory(t)
    const parent = exp.addExperience(dir, { text: '保密的停靠点' })
    exp.addExperience(dir, { text: '记录支流的航向', refs: [parent.id] })
    const seal = () => exp.setSealed(dir, { id: parent.id, sealed: true })
    const judge = await server(t, (body, count) => { if (phase === 'judge' && count === 1) seal(); return reply(body) })
    const embed = async texts => {
      if (phase === 'embed' && texts.some(text => text.includes('支流'))) seal()
      return texts.map(() => [1])
    }
    assert.deepEqual((await dualRecall.recallDual(dir, '航行方向', { port: judge.port, embed, layer: 'episodic' })).items, [])
    assert.equal(judge.requests.length, phase === 'judge' ? 1 : 0)
  }
})

test('wake and message hooks share one budget, reject groups and retry after model failure', async t => {
  const dir = memory(t)
  const r = exp.addExperience(dir, { text: '订样本', unfinished: '联系印厂确认纸张' })
  const judge = await server(t, reply)
  const options = { chatKey: 'local:owner', port: judge.port, allows: () => true }
  const onEvent = activeMemory.createActiveMemory(dir, options)
  const first = await onEvent({ turn: 1, trigger: 'message', text: '联系印厂确认纸张' })
  assert.equal(first.id, r.id)
  assert.equal((await onEvent({ turn: 1, trigger: 'wake' })).block, '')
  assert.equal((await onEvent({ turn: 2, trigger: 'wake' })).block, '')
  const group = activeMemory.createActiveMemory(dir, { ...options, chatKey: 'group_12', allows: () => { throw Error('unexpected read') } })
  assert.equal((await group({ turn: 1, trigger: 'wake' })).reason, 'not-private')
  const deny = activeMemory.createActiveMemory(dir, { ...options, allows: () => false })
  assert.equal((await deny({ turn: 1, trigger: 'wake' })).block, '')
  exp.setUnfinishedState(dir, { id: r.id, choice: 'shelved' })
  assert.equal((await activeMemory.createActiveMemory(dir, options)({ turn: 1, trigger: 'wake' })).block, '')
  exp.setUnfinishedState(dir, { id: r.id, choice: 'reopen' })
  let fail = true
  const retry = activeMemory.createActiveMemory(dir, { ...options, embed: async texts => {
    if (fail) { fail = false; throw Error('unavailable') }
    return texts.map(() => [1])
  } })
  await assert.rejects(retry({ turn: 1, trigger: 'message', text: '确认纸张' }), /unavailable/)
  assert.equal((await retry({ turn: 1, trigger: 'wake' })).id, r.id)
})

test('closed or unreadable seal log fails before sending content; vector channel learns shared contexts', async t => {
  const dir = memory(t)
  exp.addExperience(dir, { text: '春汛时水位上涨' })
  fs.writeFileSync(path.join(dir, 'seal-events.jsonl'), 'bad\n')
  let calls = 0
  await assert.rejects(dualRecall.recallDual(dir, '春汛', { port: 1, embed: async () => { calls++; return [] } }))
  assert.equal(calls, 0)
  const encode = corpusEmbedder(['paddle river stream bank', 'oar river stream bank', 'thread needle stitch cloth'])
  const [paddle, oar, thread] = await encode(['paddle', 'oar', 'thread'])
  const dot = (a,b) => a.reduce((v,x,i) => v + x*b[i], 0)
  assert.ok(dot(paddle, oar) > dot(paddle, thread))
})

test('a newer turn wins over a delayed reply; cooldown expires and completed work stays quiet', async t => {
  const dir = memory(t)
  const row = exp.addExperience(dir, { text: '修理相片夹', unfinished: '量夹子的宽度' })
  const judge = await server(t, reply)
  let start, release
  const started = new Promise(resolve => { start = resolve })
  const gate = new Promise(resolve => { release = resolve })
  let clock = 1000
  const handle = activeMemory.createActiveMemory(dir, { chatKey: 'local:owner', allows: () => true,
    port: judge.port, now: () => clock, embed: async texts => { start(); await gate; return texts.map(() => [1]) } })
  const pending = handle({ turn: 1, trigger: 'message', text: '量夹子的宽度' })
  await started
  assert.equal((await handle({ turn: 2, trigger: 'wake' })).id, row.id)
  release()
  assert.equal((await pending).reason, 'superseded')
  assert.equal((await handle({ turn: 3, trigger: 'wake' })).block, '')
  clock += 86400000
  assert.equal((await handle({ turn: 4, trigger: 'wake' })).id, row.id)
  exp.setUnfinishedState(dir, { id: row.id, choice: 'done' })
  clock += 86400000
  assert.equal((await handle({ turn: 5, trigger: 'wake' })).block, '')
})

test('deep second chance rechecks visibility after coarse choice and before and after final confirmation', async t => {
  for (const phase of ['coarse', 'premise', 'confirm']) {
    const dir = memory(t)
    const row = exp.addExperience(dir, { text: '檐下的方盒里放着银铃。' })
    const steps = []
    const judge = await server(t, body => {
      const step = body.max_tokens === 6 ? 'coarse' : body.response_format ? 'premise'
        : body.grammar?.includes('AB') ? 'confirm' : 'first'
      steps.push(step)
      if (step === phase) exp.setSealed(dir, { id: row.id, sealed: true })
      if (step === 'coarse' || step === 'first') {
        return { choices: [{ message: { content: step === 'coarse' ? '1' : '0' }, logprobs: { content: [{ logprob: 0 }] } }] }
      }
      return reply(body)
    })
    const out = await recallLocal(dir, '叮当作响的小饰物放在何处？', { port: judge.port, review: 'premise', deep: true })
    assert.deepEqual(out.items, [])
    assert.equal(steps.at(-1), phase)
  }
})

test('historical reflection and legacy audience keys stay isolated', t => {
  const dir = memory(t)
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl'), [
    { id: 'old', at: '2025-01-01T10:00:00Z', text: '去换瓦片', chatKey: 'private_other' },
    { id: 'view', at: '2025-01-02T10:00:00Z', then: { text: '画了灰色的门', thought: '当时喜欢灰色' },
      later: [{ at: '2025-02-02T10:00:00Z', thought: '后来喜欢靛蓝' }] }
  ].map(r => JSON.stringify(r)).join('\n'))
  const allows = r => !r.chatKey
  const rows = memoryLayers.readLayers(dir, { allows, asOf: '2025-01-05', layer: 'reflective' })
  assert.deepEqual(rows.map(r => r.id), ['view'])
  assert.deepEqual(rows[0].fields.map(f => f.text), ['当时喜欢灰色'])
  assert.deepEqual(memoryLayers.readLayers(dir, { allows }).map(r => r.id), ['view'])
})

test('incomplete external vectors fail explicitly and cannot become evidence', async t => {
  const endpoint = await server(t, () => ({ data: [{ index: 0, embedding: [1] }, { index: 0, embedding: [1] }] }))
  await assert.rejects(dualRecall.localEmbedder(endpoint.port, 'mock')(['x','y']), /index/)
  const dir = memory(t)
  exp.addExperience(dir, { text: '虚构记录' })
  let first = true
  await assert.rejects(dualRecall.recallDual(dir, '记录', { layer: 'episodic', port: 1, embed: async texts => {
    const vec = first ? [1, 2] : [1]
    first = false
    return texts.map(() => vec)
  } }), /dimensions/)
})

test('temporal recall uses event context to identify a thought but can only cite a live answer field', async t => {
  for (const mode of ['valid', 'bad-index', 'seal', 'edit-background']) {
    const dir = memory(t)
    const row = exp.addExperience(dir, { text: '木夹卡在舷窗右侧。', thought: '我当时觉得这样通风。' })
    exp.reviseExperience(dir, { id: row.id, thought: '复查后才知道气流被堵住。' })
    const judge = await server(t, (body, count) => {
      if (count === 1) return reply(body)
      if (mode === 'seal') exp.setSealed(dir, { id: row.id, sealed: true })
      if (mode === 'edit-background') {
        const file = path.join(dir, 'self-experience.jsonl')
        fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('舷窗右侧', '画框背后'))
      }
      const verdict = { answer: '觉得通风', passage: mode === 'bad-index' ? 2 : 1 }
      return { choices: [{ message: { content: JSON.stringify(verdict) } }] }
    })
    const out = await dualRecall.recallDual(dir, '卡上木夹时，我当时觉得通风吗？', { port: judge.port })
    assert.equal(judge.requests.length, 2)
    for (const request of judge.requests) {
      assert.ok(request.messages[1].content.includes('木夹卡在舷窗右侧'))
      assert.ok(!request.messages[1].content.includes('复查后'))
    }
    assert.equal(judge.requests[1].response_format.json_schema.name, 'reflection_source')
    assert.equal(JSON.parse(judge.requests[1].messages[1].content).可引用字段.length, 1)
    if (mode === 'valid') {
      assert.equal(out.items[0].passages[0].source, 'then.thought')
      assert.equal(out.items[0].passages[0].text, '我当时觉得这样通风。')
    } else assert.deepEqual(out.items, [])
  }
})

test('malformed model output does not echo a sealed passage through the error channel', async t => {
  const dir = memory(t)
  const row = exp.addExperience(dir, { text: '原文中的隐私标记' })
  const judge = await server(t, body => {
    if (!body.response_format) return reply(body)
    exp.setSealed(dir, { id: row.id, sealed: true })
    return { choices: [{ message: { content: '原文中的隐私标记' } }] }
  })
  await assert.rejects(dualRecall.recallDual(dir, '想起那件事', {
    layer: 'episodic', port: judge.port, embed: async list => list.map(() => [1])
  }), e => e.message === 'Malformed local judge response')
})

test('selecting the named event with an empty time layer stops without borrowing another event’s note', async t => {
  const dir = memory(t)
  exp.addExperience(dir, { text: '我把彩色布条挂在码头。' })
  const other = exp.addExperience(dir, { text: '我把彩色布条挂在窗口。' })
  exp.reviseExperience(dir, { id: other.id, thought: '外面的人很容易看见。' })
  const judge = await server(t, body => {
    const records = JSON.parse(body.messages[1].content).经历 || []
    const target = records.find(r => r.经历背景.some(text => text.includes('码头')))
    return { choices: [{ message: { content: String(target?.编号 || 0) }, logprobs: { content: [{ logprob: 0 }] } }] }
  })
  const out = await dualRecall.recallDual(dir, '后来我对码头挂的布条有什么看法？', { port: judge.port })
  assert.equal(judge.requests.length, 1)
  const records = JSON.parse(judge.requests[0].messages[1].content).经历
  assert.deepEqual(records.find(r => r.经历背景.some(text => text.includes('码头'))).可引用字段, [])
  assert.ok(records.some(r => r.可引用字段.length))
  assert.deepEqual(out.items, [])
})

test('MCP exposes dual search and on-turn hooks only on a configured owner server', t => {
  const dir = memory(t)
  const previous = process.env.THEN_LATER_LOCAL_RECALL_PORT
  process.env.THEN_LATER_LOCAL_RECALL_PORT = '18473'
  try {
    const names = owner => buildTools({ mem: dir, data: dir, owner, readonly: true }).map(x => x.name)
    for (const name of ['memory_recall_dual', 'memory_attention']) {
      assert.ok(names(true).includes(name))
      assert.ok(!names(false).includes(name))
    }
  } finally {
    if (previous === undefined) delete process.env.THEN_LATER_LOCAL_RECALL_PORT
    else process.env.THEN_LATER_LOCAL_RECALL_PORT = previous
  }
})
