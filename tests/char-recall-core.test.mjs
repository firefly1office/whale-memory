import assert from 'node:assert/strict'
import test from 'node:test'
import { activeMemory, dualRecall, recallDetail, selfExperience as exp } from '../packages/core/index.js'
import { memory, row } from './_char-self-experience.mjs'

test('recallDetail 相同答案也判歧义，按时间倒序取三条，同刻保留文件顺序', t => {
  const rows = ['01', '03', '02', '03', '04'].map((d, i) => row('lamp' + i, '鲸灯是蓝色。', '2024-03-' + d))
  const dir = memory(t, rows)
  const ask = opts => recallDetail(dir, '鲸灯是什么颜色？', opts)
  const candidate = ({ id, day, at }) => ({
    id, day, match: 'phrase', evidence: [{ field: 'then.text', at, text: '鲸灯是蓝色。' }]
  })
  const expected = {
    status: 'ambiguous', attribute: 'color', value: null, candidates: [rows[4], rows[1], rows[3]].map(candidate)
  }
  assert.deepEqual(ask(), expected)
  assert.deepEqual(ask(), expected)
  const asOf = rows[0].at
  assert.deepEqual(ask({ asOf }), { status: 'supported', attribute: 'color', value: '蓝色', candidates: [candidate(rows[0])] })
  assert.equal(exp.setSealed(dir, { id: 'lamp0' }).ok, true)
  assert.deepEqual(ask({ asOf }), { status: 'unmatched', attribute: 'color', value: null, candidates: [] })
})

test('recallDetail 引文保留来源，窗口留前 48 字共 144 字，后记只附最新一条', t => {
  const quote = { text: '雾'.repeat(70) + '星盘' + '海'.repeat(100), source: '浮岛图鉴' }
  const latest = { at: '2024-03-03T02:00:00.000Z', thought: '尚未称重' }
  const entry = row('map', '翻阅图鉴', undefined, { quote })
  entry.later = [{ at: '2024-03-02T02:00:00.000Z', thought: '翻到插图' }, latest]
  const dir = memory(t, [entry])
  const result = recallDetail(dir, '星盘的重量')
  assert.deepEqual(result, {
    status: 'related', value: null, attribute: 'detail',
    candidates: [{
      id: 'map', day: entry.day, match: 'phrase', evidence: [
        { field: 'then.quote', at: entry.at, source: '浮岛图鉴', text: '雾'.repeat(48) + '星盘' + '海'.repeat(94) },
        { field: 'later.thought', at: latest.at, text: '尚未称重' }
      ]
    }]
  })
})

test('recallDetail 不附带整条都是想象的最新后记', t => {
  const entry = row('bell', '月铃是银色。')
  const at = '2024-03-02T02:00:00.000Z'
  entry.later = [{ at, thought: '（想象）' + '雾'.repeat(60) + '月铃变成了飞鸟' }]
  const dir = memory(t, [entry])
  // 已修：附带后记也先排除想象，再取节选窗口。
  assert.equal(recallDetail(dir, '飞鸟是什么颜色').status, 'unmatched')
  const result = recallDetail(dir, '月铃是什么颜色')
  assert.equal(result.status, 'related')
  assert.deepEqual(result.candidates[0].evidence, [{ field: 'then.text', at: entry.at, text: entry.then.text }])
})

test('recallDetail 混合后记只附标签前的原文，直接命中时不重复附送', t => {
  const entry = row('bell', '月铃是银色。')
  const at = '2024-03-02T02:00:00.000Z'
  const text = '铃绳是蓝色。'
  entry.later = [{ at, thought: text + '(imagined)月铃飞走了' }]
  const dir = memory(t, [entry])
  const note = { field: 'later.thought', at, text }
  assert.deepEqual(recallDetail(dir, '月铃是什么颜色').candidates[0].evidence.slice(1), [note])
  assert.deepEqual(recallDetail(dir, '铃绳是什么颜色').candidates[0].evidence, [note])
})

test('recallDetail 用原始长度检查问题和上下文，空库也执行', t => {
  const dir = memory(t)
  const query = '鲸灯的价格'.padEnd(500)
  const context = '海'.repeat(500)
  assert.deepEqual(recallDetail(dir, query, { context }), { status: 'unmatched', attribute: 'price', value: null, candidates: [] })
  assert.throws(() => recallDetail(dir, query + ' '), /1 to 500/)
  assert.throws(() => recallDetail(dir, query, { context: context + ' ' }), /context must be/)
  assert.throws(() => recallDetail(dir, '  '), /1 to 500/)
})

// 所有可能访问模型的调用都使用进程内替身，不监听端口，也不发出请求。
const offline = { port: 1, model: 'fixture', layer: 'episodic', deep: false }
const unmatched = { status: 'unmatched', items: [] }
function fakeJudge(t, respond) {
  return t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const body = JSON.parse(options.body)
    const { content, score = 1 } = respond(body)
    const choice = { message: { content }, logprobs: { content: [{ logprob: Math.log(score) }] } }
    return { ok: true, text: async () => JSON.stringify({ choices: [choice] }) }
  })
}

test('recallDual 在选中和确认两步都达到 0.9 时返回原文字段，低于门槛不复核', async t => {
  const entry = row('dock', '云港升起了青旗。')
  const dir = memory(t, [entry])
  let select = 0.9
  let confirm = 0.9
  let reviews = 0
  fakeJudge(t, body => {
    if (body.grammar) return body.grammar.includes('AB') ? { content: 'B', score: confirm } : { content: '1', score: select }
    reviews++
    return { content: JSON.stringify({ slot: '旗帜', claim: '云港升起的旗帜', actual: '模拟回答', verdict: '成立', passage: 1 }) }
  })
  const ask = () => dualRecall.recallDual(dir, '云港升起的旗帜', { ...offline, embed: async texts => texts.map(() => [2, 0]) })
  const expected = { status: 'related', route: 'fusion', items: [{
    id: 'dock', layer: 'episodic', passages: [{ source: 'then.text', text: entry.then.text, at: entry.at }]
  }] }
  assert.deepEqual(await ask(), expected)
  assert.deepEqual(await ask(), expected)
  select = 0.899
  assert.deepEqual(await ask(), unmatched)
  select = 1
  confirm = 0.899
  assert.deepEqual(await ask(), unmatched)
  assert.equal(reviews, 2)
})

test('recallDual 长文每 160 码点切一段，重叠 24，每批最多八段，候选按事件去重', async t => {
  const text = '鲸'.repeat(136) + '🐋'.repeat(24) + '帆'.repeat(140)
  const others = Array.from({ length: 7 }, (_, i) => row('dock' + i, '码头' + i))
  const dir = memory(t, [row('long', text), ...others])
  const batches = []
  const embed = async texts => {
    batches.push(texts)
    return texts.map(() => [1])
  }
  let records
  fakeJudge(t, body => {
    records = JSON.parse(body.messages[1].content).记录
    return { content: '0' }
  })
  const result = await dualRecall.recallDual(dir, '月色', { ...offline, context: '岛屿', embed })
  assert.deepEqual(result, unmatched)
  const chunks = ['鲸'.repeat(136) + '🐋'.repeat(24), '🐋'.repeat(24) + '帆'.repeat(136), '帆'.repeat(28)]
  assert.deepEqual(batches, [['岛屿\n月色'], [...chunks, '码头0', '码头1', '码头2', '码头3', '码头4'], ['码头5', '码头6']])
  assert.deepEqual(records.map(r => r.原文), [chunks, ['码头0'], ['码头1'], ['码头2'], ['码头3']])
})

test('recallDual 空查询不做向量计算，向量缺失、零范数、变维在判断前报错', async t => {
  const dir = memory(t, [row('moon', '月台')])
  const judge = fakeJudge(t, () => assert.fail('不应进入判断'))
  const ask = (embed, query = '月台') => dualRecall.recallDual(dir, query, { ...offline, embed })
  assert.deepEqual(await ask(async () => assert.fail('不应计算向量'), ' '), unmatched)
  await assert.rejects(ask(async () => []), /missing query embedding/)
  await assert.rejects(ask(async () => [[0, 0]]), /invalid embedding norm/)
  const withDocumentVectors = vectors => {
    let first = true
    return ask(async () => {
      if (!first) return vectors
      first = false
      return [[1]]
    })
  }
  await assert.rejects(withDocumentVectors([]), /incomplete embedding batch/)
  await assert.rejects(withDocumentVectors([[1, 2]]), /embedding dimensions changed/)
  assert.equal(judge.mock.callCount(), 0)
})

test('localEmbedder 关闭、端口边界、乱序还原与损坏响应', async t => {
  assert.equal(dualRecall.localEmbedder(0), undefined)
  assert.equal(dualRecall.localEmbedder(NaN), undefined)
  for (const [port, model] of [[0, 'mock'], [65536, 'mock'], [1, '  ']]) {
    assert.throws(() => dualRecall.localEmbedder(port, model), /port and model/)
  }
  const embed = dualRecall.localEmbedder(65535, 'mock')
  const first = { index: 0, embedding: [1] }
  const second = { index: 1, embedding: [2] }
  const responses = [
    { ok: true, json: async () => ({ data: [second, first] }) },
    { ok: true, json: async () => ({ data: [second, second] }) },
    { ok: true, json: async () => { throw Error('模拟无效正文') } },
    { ok: true, json: async () => ({ data: [first, null] }) },
    { ok: false, status: 503 }
  ]
  t.mock.method(globalThis, 'fetch', async () => responses.shift())
  const ask = () => embed(['纸船', '云岛'])
  assert.deepEqual(await ask(), [[1], [2]])
  await assert.rejects(ask(), /invalid embedding index/)
  await assert.rejects(ask(), /malformed local embedding response/)
  await assert.rejects(ask(), { message: /incomplete embedding batch/, malformed: true })
  await assert.rejects(ask(), /HTTP 503/)
})

const privateChat = { chatKey: 'local:skipper', allows: () => true, port: 1 }
const quiet = reason => ({ block: '', reason })

test('createActiveMemory 消息命中原文后，同一经历的未完事项也要等满一天', async t => {
  const dir = memory(t, [row('port', '青屿港的潮水退了。', undefined, { unfinished: '整理渔网' })])
  fakeJudge(t, body => {
    if (body.grammar) return { content: body.grammar.includes('AB') ? 'B' : '1' }
    return { content: JSON.stringify({ slot: '潮水', claim: '青屿港潮水变化', actual: '退潮', verdict: '成立', passage: 1 }) }
  })
  let time = 0
  const onEvent = activeMemory.createActiveMemory(dir, {
    ...privateChat, now: () => time, embed: async texts => texts.map(s => s.includes('潮水') ? [1, 0] : [0, 1])
  })
  assert.deepEqual(await onEvent({ turn: 1, trigger: 'message', text: '青屿港的潮水' }), {
    id: 'port', layer: 'episodic', source: 'then.text', reason: 'related-passage', block: '相关经历的原文：青屿港的潮水退了。'
  })
  time = 86399999
  assert.deepEqual(await onEvent({ turn: 2, trigger: 'wake' }), quiet('nothing-due'))
  time++
  assert.deepEqual(await onEvent({ turn: 3, trigger: 'wake' }), {
    id: 'port', layer: 'working', source: 'then.unfinished', reason: 'open-item', block: '我先前记下的未完事项：整理渔网'
  })
})

test('createActiveMemory 逐条轮换，24 小时整恢复；空轮次也占用 turn', async t => {
  const dir = memory(t, ['甲', '乙', '丙'].map(id => row(id, '巡岛', undefined, { unfinished: '修船' + id })))
  let time = 0
  const onEvent = activeMemory.createActiveMemory(dir, { ...privateChat, now: () => time })
  const wake = turn => onEvent({ trigger: 'wake', turn })
  const open = id => ({ id, block: '我先前记下的未完事项：修船' + id, layer: 'working', source: 'then.unfinished', reason: 'open-item' })
  assert.deepEqual(await wake(0), open('甲'))
  assert.deepEqual(await wake(1), open('乙'))
  time = 86400000
  assert.deepEqual(await wake(2), open('丙'))
  assert.deepEqual(await wake(3), open('甲'))
  assert.deepEqual(await wake(4), open('乙'))
  time += 86399999
  assert.deepEqual(await wake(5), quiet('nothing-due'))
  time++
  assert.deepEqual(await wake(5), quiet('already-processed'))
  assert.deepEqual(await wake(6), open('丙'))
})

test('createActiveMemory 私聊校验顺序与同轮重试，非私聊先静默', async t => {
  const dir = memory(t)
  assert.throws(() => activeMemory.createActiveMemory(dir, { chatKey: 'local:skipper' }), /visibility predicate/)
  const group = activeMemory.createActiveMemory(dir, { ...privateChat, chatKey: 'group:ship' })
  assert.deepEqual(await group({ turn: -1, trigger: 'unknown' }), quiet('not-private'))
  const onEvent = activeMemory.createActiveMemory(dir, privateChat)
  await assert.rejects(onEvent({ turn: -1, trigger: 'unknown' }), /unknown memory trigger/)
  await assert.rejects(onEvent({ turn: 0.5, trigger: 'wake' }), /nonnegative integer/)
  assert.deepEqual(await onEvent({ turn: 0, trigger: 'wake' }), quiet('nothing-due'))
  assert.deepEqual(await onEvent({ turn: 0, trigger: 'wake' }), quiet('already-processed'))
})
