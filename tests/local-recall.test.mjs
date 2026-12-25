import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { eraseExperience, recallLocal, selfExperience as exp } from '../packages/core/index.js'
import { candidatesFor } from '../packages/core/lib/local-recall.js'
import { makeEventEvidenceCheck } from '../packages/core/lib/event-evidence.js'
import { tmpDir, safeRemove } from './_safety.mjs'

async function fixture(t, onRequest = () => {}, quote = '一个铜铃放在窗台上', premise = {}, unsupported = '') {
  const dir = tmpDir('whale-local-recall-')
  const open = exp.addExperience(dir, { text: '阿秋把一个铜铃放在窗台上。' })
  const hidden = exp.addExperience(dir, { text: '秘密花纹禁止公开。' })
  exp.setSealed(dir, { id: hidden.id, sealed: true })
  const requests = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    requests.push(raw)
    onRequest(requests.length, dir, open)
    const tokens = ['1', 'B', JSON.stringify({ quote, verdict: '支持' }),
      JSON.stringify({ actual: '阿秋把铜铃放在窗台', unsupported, verdict: unsupported ? '拒绝' : '一致' })]
    const schema = JSON.parse(raw).response_format?.json_schema.name
    let token = schema === 'premise' ? JSON.stringify({ slot: '动手的人', claim: '谁留下铜铃',
      actual: '阿秋把铜铃放在窗台', verdict: '成立', passage: 1, ...premise }) : tokens[requests.length - 1]
    if (schema === 'event_lookup') token = JSON.stringify({ answer: '模型回答', event: 1 })
    if (schema === 'event_witness') token = JSON.stringify({ written: '在窗台', comparison: '位置相符', verdict: '支持', passage: 1, ...premise })
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: token }, logprobs: { content: [{ logprob: 0 }] } }]
    }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { await new Promise(resolve => server.close(resolve)); safeRemove(dir) })
  return { dir, port: server.address().port, open, requests }
}

test('事件定位只返回可见的原文，并在模型返回后复核可见性', async t => {
  const f = await fixture(t)
  const run = () => recallLocal(f.dir, '窗台上的铜铃', { port: f.port, review: 'event' })
  const result = await run()
  assert.deepEqual(result.items, [{ id: f.open.id, method: 'local-model',
    passages: [{ source: 'then.text', text: f.open.then.text }] }])
  assert.doesNotMatch(f.requests.join(''), /秘密花纹/)
  const changing = await fixture(t, (n, dir, row) => {
    if (n === 2) exp.setSealed(dir, { id: row.id, sealed: true })
  })
  assert.equal((await recallLocal(changing.dir, '窗台上的铜铃', { port: changing.port, review: 'event' })).status, 'unmatched')
})

test('事件定位没有合法原文编号就返回空', async t => {
  const f = await fixture(t, undefined, undefined, { passage: 8 })
  const answer = await recallLocal(f.dir, '窗台上的铜铃', { port: f.port, review: 'event' })
  assert.deepEqual(answer.items, [])
})

test('事件定位有原文但模型指出前提缺失，仍然查空', async t => {
  const f = await fixture(t, undefined, undefined, { verdict: '缺少依据' })
  assert.deepEqual((await recallLocal(f.dir, '窗台上的铜铃', { port: f.port, review: 'event' })).items, [])
})

test('本地模型只看可见片段，查找保持只读，模型猜的 ID 无法创建经历', async t => {
  const { dir, open, port, requests } = await fixture(t)
  const before = exp.loadAll(dir)
  const answer = await recallLocal(dir, '窗台上的铜铃', { port })
  assert.equal(answer.status, 'related')
  assert.deepEqual(answer.items.map(r => r.id), [open.id])
  assert.ok(answer.items[0].passages.every(p => open.then.text.includes(p.text)))
  assert.equal(requests.length, 2)
  assert.doesNotMatch(requests.join(''), /秘密花纹/)
  assert.deepEqual(exp.loadAll(dir), before)
  assert.deepEqual((await recallLocal(dir, '铜铃', { port, asOf: '2001-01-01' })).items, [])
  assert.equal(requests.length, 2)
  await assert.rejects(recallLocal(dir, '铜铃', { port: -1 }))
})

const paraphrase = '那枚响起来的小东西是谁留在窗台上的？'
test('模型补位必须给出逐字原文，生成的引文不会进入结果', async t => {
  const first = await fixture(t)
  const result = await recallLocal(first.dir, paraphrase, { port: first.port })
  assert.deepEqual(result.items, [{ id: first.open.id, method: 'local-model',
    passages: [{ source: 'then.text', text: '一个铜铃放在窗台上' }] }])
  const wrong = await fixture(t, undefined, '铜铃是一份生日礼物')
  assert.deepEqual((await recallLocal(wrong.dir, paraphrase, {port: wrong.port})).items, [])
})

for (const phase of [1, 2, 3, 4]) test('推理期间封存，第 ' + phase + ' 次请求后再次核对可见性', async t => {
  const f = await fixture(t, (n, dir, row) => { if (n === phase) exp.setSealed(dir, { id: row.id, sealed: true }) })
  assert.deepEqual((await recallLocal(f.dir, paraphrase, { port: f.port, review: 'contrast' })).items, [])
  assert.equal(f.requests.length, phase)
})

test('短问的候选可以由同一条可见经历的两个低频字补足', () => {
  const row = (id, text) => ({ id, then: { text }, later: [] })
  const rows = [row('umbrella', '旧伞有根筋折了。修理摊的人拿竹篾补上。'),
    row('bell', '旧铃掉了。'), row('book', '翻开旧书。'), row('car', '换个轮子。'), row('rain', '下雨了。')]
  const ids = (review, query) => candidatesFor(rows, query, '', review).map(c => c.id)
  assert.ok(!ids('grounded', '伞骨是怎么修好的？').includes('umbrella'))
  assert.ok(ids('premise', '伞骨是怎么修好的？').includes('umbrella'))
  assert.ok(!ids('premise', '伞骨呢？').includes('umbrella'))
})

test('修法是空格时可以找原文，明确连接手段时核对该动作', () => {
  const bamboo = ['他削了一片细竹篾嵌进铁槽。']
  assert.equal(bamboo.some(makeEventEvidenceCheck('伞骨是怎么修好的？')), true)
  assert.equal(bamboo.some(makeEventEvidenceCheck('谁把伞骨焊好了？')), false)
  assert.equal(['师傅把接头熔接在一起。'].some(makeEventEvidenceCheck('谁把支架焊回原处了？')), true)
  assert.equal(bamboo.some(makeEventEvidenceCheck('她把裂口缝上了吗？')), false)
  assert.equal(bamboo.some(makeEventEvidenceCheck('把裂口缝上还是粘住了？')), true)
})

test('前提核对只返回所选原字段，拒绝越界编号和矛盾', async t => {
  for (const [reply, accepted] of [[{}, true], [{ passage: 9 }, false], [{ verdict: '冲突' }, false]]) {
    const f = await fixture(t, undefined, undefined, reply)
    const answer = await recallLocal(f.dir, paraphrase, { port: f.port, review: 'premise' })
    assert.deepEqual(answer.items.map(item => item.passages), accepted ? [[{ source: 'then.text', text: f.open.then.text }]] : [])
  }
})

for (const change of ['revise', 'erase', 'seal']) test('前提核对时可见记录改变：' + change, async t => {
  const f = await fixture(t, (n, dir, row) => {
    if (n !== 3) return
    if (change === 'revise') exp.reviseExperience(dir, { id: row.id, thought: '又想起铜铃的来历' })
    if (change === 'erase') eraseExperience(dir, { id: row.id, reason: '撤回', actor: 'self' })
    if (change === 'seal') exp.setSealed(dir, { id: row.id, sealed: true })
  })
  assert.deepEqual((await recallLocal(f.dir, paraphrase, { port: f.port, review: 'premise' })).items, [])
  assert.equal(f.requests.length, 3)
})

test('能答出人名也须单独核对这个动作', async t => {
  const f = await fixture(t, undefined, undefined, {}, '原文没有这个动作')
  const answer = await recallLocal(f.dir, paraphrase, { port: f.port, review: 'premise' })
  assert.deepEqual(answer.items, [])
  assert.deepEqual(f.requests.slice(2).map(raw => JSON.parse(raw).response_format.json_schema.name),
    ['premise', 'comparison'])
})

test('前提模式在独立动作核对期间也响应撤回', async t => {
  const f = await fixture(t, (n, dir, row) => {
    if (n === 4) eraseExperience(dir, { id: row.id, reason: '撤回', actor: 'self' })
  })
  assert.deepEqual((await recallLocal(f.dir, paraphrase, { port: f.port, review: 'premise' })).items, [])
  assert.equal(f.requests.length, 4)
})

test('事件定位能引用还开着的待办；做完以后不再当证据', async t => {
  const dir = tmpDir('whale-local-todo-')
  const row = exp.addExperience(dir, { text: '我把潮汐表贴在了工具柜的内侧。', unfinished: '明早要量一下工具柜的门宽。' })
  const bodies = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    bodies.push(raw)
    const schema = JSON.parse(raw).response_format?.json_schema.name
    const token = schema === 'event_lookup' ? JSON.stringify({ answer: '门宽', event: 1 })
      : JSON.stringify({ written: '量门宽', comparison: '待办相符', verdict: '支持', passage: 2 })
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ choices: [{ message: { content: token } }] }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { await new Promise(resolve => server.close(resolve)); safeRemove(dir) })
  const port = server.address().port
  const open = await recallLocal(dir, '明早还要量什么？', { port, review: 'event' })
  assert.deepEqual(open.items, [{ id: row.id, method: 'local-model',
    passages: [{ source: 'then.unfinished', text: '明早要量一下工具柜的门宽。' }] }])
  assert.ok(bodies.some(b => b.includes('门宽')), '待办要出现在给模型看的候选里')
  exp.setUnfinishedState(dir, { id: row.id, choice: 'done' })
  const before = bodies.length
  const closed = await recallLocal(dir, '明早还要量什么？', { port, review: 'event' })
  assert.deepEqual(closed.items, [])
  assert.ok(bodies.slice(before).every(b => !b.includes('门宽')), '做完的待办不再交给模型')
})

test('every chat request uses the per-call model, configured default, or no model field', async t => {
  const previous = process.env.THEN_LATER_LOCAL_RECALL_MODEL
  t.after(() => {
    if (previous === undefined) delete process.env.THEN_LATER_LOCAL_RECALL_MODEL
    else process.env.THEN_LATER_LOCAL_RECALL_MODEL = previous
  })
  for (const [configured, override, expected] of [['', undefined, undefined], ['route-a', undefined, 'route-a'], ['route-a', 'route-b', 'route-b']]) {
    process.env.THEN_LATER_LOCAL_RECALL_MODEL = configured
    const f = await fixture(t)
    await recallLocal(f.dir, paraphrase, { port: f.port, model: override, review: 'contrast' })
    assert.equal(f.requests.length, 4)
    for (const raw of f.requests) {
      const body = JSON.parse(raw)
      assert.equal(Object.hasOwn(body, 'model'), expected !== undefined)
      assert.equal(body.model, expected)
    }
  }
})
