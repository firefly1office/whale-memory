import assert from 'node:assert/strict'
import test from 'node:test'
import { reviewCandidate } from '../packages/core/lib/local-recall.js'
import { hybridRank } from '../packages/core/lib/hybrid-recall.js'
import { explicitEvidenceAllows } from '../packages/core/lib/verified-recall.js'
import { rowOf } from '../tools/lib/eval-v2-corpus.mjs'

const rows = (...texts) => texts.map((text, i) => rowOf({ id: String(i), at: '2026-01-05T12:00:00Z', text }))
const verified = (query, texts) => hybridRank({ rows: rows(...texts), query, verified: true }).map(r => r.id)

test('动作顺序由同一段原文支持，两句只有先后字面重合也不能倒置', () => {
  const q = '值班员先关机再拔插头了吗？'
  const right = '值班员先关机，再拔插头。'
  const reverse = '值班员先拔插头，再关机。'
  assert.deepEqual(verified(q, [reverse, right]), ['1'])
  assert.equal(explicitEvidenceAllows(q, [reverse], '', 'semantic'), false)
  assert.equal(explicitEvidenceAllows(q, ['先关机', '再拔插头'], '', 'semantic'), false)
  assert.equal(explicitEvidenceAllows(q, [right], '', 'semantic'), true)
})

test('采用、暂停和继续须由记录里的实际结果支持', () => {
  for (const [q, contradicted, supported] of [
    ['比赛中仍跑完了全程吗？', '报了长跑，脚伤后换人，我在终点计时。', '脚伤很轻，她仍跑完了全程。'],
    ['小组仍把读数作为有效数据保留？', '那天的读数画了杠，附上故障说明。', '小组复查后把读数作为有效数据保留。'],
    ['教练让学员继续打完这一局再扣带？', '教练先喊停，等扣子系牢才让两边继续。', '教练让学员继续打完这一局再扣带。']
  ]) {
    assert.equal(explicitEvidenceAllows(q, [contradicted], '', 'semantic'), false, q)
    assert.equal(explicitEvidenceAllows(q, [supported], '', 'semantic'), true, q)
  }
})

test('工具和动作要在同一段绑定；应能找回真正用扫帚的事', () => {
  const q = '樊桐用长柄扫帚挑开白鹭脚上的线了吗？'
  const good = '樊桐用长柄扫帚挑开白鹭脚上的线。'
  const scissors = '樊桐看见白鹭的脚缠着细线，用小剪刀剪开后退到了芦苇后。'
  assert.deepEqual(verified(q, [scissors, good]), ['1'])
  assert.equal(explicitEvidenceAllows(q, [scissors, '长柄扫帚放在门口。'], '', 'semantic'), false)
  assert.equal(explicitEvidenceAllows('樊桐用什么剪开白鹭脚上的线？', [scissors], '', 'semantic'), true)
})

test('全程与暂停后重来不能互证，完成另一段也不能代替完成全程', () => {
  const allows = (q, body) => explicitEvidenceAllows(q, [body], '', 'semantic')
  assert.equal(allows('那次测试全程没有中断吗？', '测试跑到一半暂停了，修好之后继续。'), false)
  assert.equal(allows('那次测试全程没有中断吗？', '那次测试全程没有中断。'), true)
  assert.equal(allows('受伤后她仍跑完了全程吗？', '她跑完了热身，后来受伤退赛。'), false)
})

test('询问哪一天不预设持续一天，同句的三公里仍要核实', () => {
  const q = '哪一天走了三公里？'
  assert.equal(explicitEvidenceAllows(q, ['周二走了三公里。'], '', 'semantic'), true)
  assert.equal(explicitEvidenceAllows(q, ['周二走了五公里。'], '', 'semantic'), false)
})

test('修法须有动作证据，焊枪与裂缝这些名词不足以证明焊接或缝补', () => {
  const q = '谁把支架焊好了？'
  assert.equal(explicitEvidenceAllows(q, ['她把焊枪放回箱子，用绳索固定了支架。'], '', 'semantic'), false)
  assert.equal(explicitEvidenceAllows(q, ['她把支架焊好了。'], '', 'semantic'), true)
  assert.equal(explicitEvidenceAllows('谁把裂缝缝好了？', ['看见一条裂缝。'], '', 'semantic'), false)
  assert.equal(explicitEvidenceAllows('先关机再拔插头了吗？', ['先关机，再把插头拔掉。'], '', 'semantic'), true)
})

test('问句、计划和未执行动作不能作为已经执行的顺序证据', () => {
  const q = '值班员先关机再拔插头了吗？'
  for (const text of ['记录员问：值班员先关机再拔插头了吗？', '原计划先关机再拔插头。', '先不关机，再拔插头。']) {
    assert.equal(explicitEvidenceAllows(q, [text], '', 'semantic'), false, text)
    assert.deepEqual(verified(q, [text]), [], text)
  }
})

test('模型选中正确经历却引用了相反顺序时，三种复核入口都拒绝', async t => {
  const query = '值班员先关机再拔插头了吗？'
  const right = '昨天先关机再拔插头。'
  const reversed = '今天先拔插头再关机。'
  const candidate = { fields: [{ source: 'then.text', text: right }, { source: 'later[0].thought', text: reversed }] }
  assert.equal(explicitEvidenceAllows(query, [right, reversed], '', 'semantic'), true)
  t.mock.method(globalThis, 'fetch', async (_url, options) => {
    const schema = JSON.parse(options.body).response_format.json_schema.name
    const answer = schema === 'premise'
      ? { slot: '经过', claim: '先关机再拔插头', actual: '先关机再拔插头', verdict: '成立', passage: 2 }
      : { quote: reversed, verdict: '支持' }
    return Response.json({ choices: [{ message: { content: JSON.stringify(answer) } }] })
  })
  for (const review of ['grounded', 'contrast', 'premise']) {
    assert.equal(await reviewCandidate(candidate, query, '', 18473, review), null, review)
  }
})

test('裁掉问号或计划前缀不能把询问或打算变成事实', async t => {
  const query = '先关机再拔插头了吗？', quote = '先关机再拔插头'
  t.mock.method(globalThis, 'fetch', async () => Response.json({ choices: [{ message: { content: JSON.stringify({ quote, verdict: '支持' }) } }] }))
  for (const text of ['记录员问：先关机再拔插头？', '原计划先关机再拔插头。']) {
    const fields = [{ source: 'then.text', text }]
    assert.equal(await reviewCandidate({ fields }, query, '', 18473, 'grounded'), null)
  }
  const text = '原计划先关机再拔插头。后来现场核实，确实先关机再拔插头。'
  assert.deepEqual(await reviewCandidate({ fields: [{ source: 'then.text', text }] }, query, '', 18473, 'grounded'), { source: 'then.text', text: quote })
})

test('引文不能跨数组元素，也不能用截断范围外的同文冒充来源', async t => {
  const quote = '期待 紧张', query = '当时有什么感受？'
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    choices: [{ message: { content: JSON.stringify({ quote, verdict: '支持' }) } }]
  }))
  const parts = ['期待', '紧张', '平静'.repeat(220), quote]
  const candidate = { fields: [{ source: 'then.feeling', parts, text: parts.join(' ').slice(0, 400) }] }
  assert.equal(await reviewCandidate(candidate, query, '', 18473, 'grounded'), null)
  const shown = { fields: [{ source: 'then.feeling', parts: ['平静', quote], text: '平静 期待 紧张' }] }
  assert.deepEqual(await reviewCandidate(shown, query, '', 18473, 'grounded'),
    { source: 'then.feeling[1]', text: quote })
})

test('愿望与梦境不能证明动作顺序或全程连续', () => {
  const allows = (query, text) => explicitEvidenceAllows(query, [text], '', 'semantic')
  const order = '先关机再拔插头了吗？'
  assert.equal(allows(order, '梦到值班员先关机再拔插头。'), false)
  assert.equal(allows(order, '梦到停电。值班员先关机再拔插头。'), true)
  const nonstop = '那次测试全程没有中断吗？'
  assert.equal(allows(nonstop, '但愿那次测试全程没有中断。'), false)
  assert.equal(allows(nonstop, '那次测试全程没有中断。'), true)
})

test('问句中的梦见仍保留原有动作顺序核验', () => {
  const query = '梦见值班员先关机再拔插头了吗？'
  assert.equal(explicitEvidenceAllows(query, ['值班员先拔插头再关机。'], '', 'semantic'), false)
})

test('一般过去事件只能由与问句有关的实情作证', () => {
  const cases = [
    ['我们去看海了吗', '盼着下周和他去看海', false],
    ['我们去过海边吗', '昨晚梦见我们去了海边', false],
    ['他来了吗', '希望他明天能来', false],
    ['一起过生日了吗', '要是能一起过生日就好了', false],
    ['我们去看海了吗', '今天我们去看海了', true],
    ['我们去过海边吗', '我想起来上次去过海边', true],
    ['我们去过海边吗', '梦想成真，我们真的去了海边', true],
    ['我们去过海边吗', '昨晚我梦见，我们去了海边。', false],
    ['我们去过海边吗', '我一直幻想着，我们能一起去海边。', false],
    ['我们去过海边吗', '今天我们去了充满希望的海边。', true],
    ['我们去过海边吗', '怀着对未来的憧憬我们去了海边。', true],
    ['我们去过海边吗', '昨晚梦见我们去了海边，今天我们在家做饭。', false],
    ['我们去过海边吗', '昨晚梦见我们去了海边，今天我们真的去了海边。', true]
  ]
  const mismatches = cases.filter(([query, text, expected]) =>
    explicitEvidenceAllows(query, [text], '', 'semantic') !== expected)
  assert.deepEqual(mismatches, [])
})

test('只有梦境涉及海边时，无关字段不能作为实情', () => {
  const query = '我们去过海边吗'
  const dream = '昨晚梦见我们去了海边。'
  assert.equal(explicitEvidenceAllows(query, ['昨天在家做饭。', dream], '', 'semantic'), false)
  assert.equal(explicitEvidenceAllows(query, [dream, '今天我们真的去了海边。'], '', 'semantic'), true)
})
