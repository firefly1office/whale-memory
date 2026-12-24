// 事实判断（模型层）：规范化、引文校验、失败处理。
import assert from 'node:assert/strict'
import test from 'node:test'
import { judgeFacts } from '../packages/core/lib/fact-judge.js'

const messages = [
  { ref: 'M1', sender: '阿甲', text: '我最爱吃黄焖鸡', ts: 1000 },
  { ref: 'M2', sender: '阿乙', text: '我住在城西', ts: 2000 }
]

const reply = (facts) => async () => ({
  choices: [{ message: { content: JSON.stringify({ facts }) } }]
})

test('正常抽取：规范成 kind/value/subject/quote', async () => {
  const facts = await judgeFacts({
    messages,
    chatCompletion: reply([
      { kind: 'like', value: '黄焖鸡', subject: '阿甲', quote: '我最爱吃黄焖鸡', ref: 'M1' }
    ])
  })
  assert.equal(facts.length, 1)
  assert.equal(facts[0].kind, 'like')
  assert.equal(facts[0].value, '黄焖鸡')
  assert.equal(facts[0].ts, 1000)
})

test('引文和原文对不上：这条不采信', async () => {
  const facts = await judgeFacts({
    messages,
    chatCompletion: reply([
      { kind: 'project', value: '鲸舟', subject: '阿甲', quote: '完全没出现过的话', ref: 'M1' }
    ])
  })
  assert.deepEqual(facts, [])
})

test('kind 不在白名单：丢弃', async () => {
  const facts = await judgeFacts({
    messages,
    chatCompletion: reply([{ kind: '胡编', value: 'x', ref: 'M1' }])
  })
  assert.deepEqual(facts, [])
})

test('值为空：丢弃', async () => {
  const facts = await judgeFacts({
    messages,
    chatCompletion: reply([{ kind: 'like', value: '   ', ref: 'M1' }])
  })
  assert.deepEqual(facts, [])
})

test('模型返回非 JSON：抛错（由调用方决定重试）', async () => {
  await assert.rejects(
    () => judgeFacts({ messages, chatCompletion: async () => ({ choices: [{ message: { content: '不是 JSON' } }] }) }),
    /未返回有效 JSON/
  )
})

test('没有消息：直接返回空，不调用模型', async () => {
  let called = false
  const facts = await judgeFacts({ messages: [], chatCompletion: async () => { called = true; return {} } })
  assert.deepEqual(facts, [])
  assert.equal(called, false)
})

const one = (fact, rows = messages) => judgeFacts({ messages: rows, chatCompletion: reply([fact]) })

test('编号对不上、引文原文里也没有：不采信', async () => {
  for (const ref of ['M9', 'm1', '', undefined]) {
    assert.deepEqual(await one({ kind: 'project', value: '鲸舟', subject: '阿甲', quote: '我的项目叫鲸舟', ref }), [], String(ref))
    assert.deepEqual(await one({ kind: 'project', value: '鲸舟', subject: '阿甲', ref }), [], '没有引文，编号又对不上：' + ref)
  }
})

test('编号写错、引文是真的：认引文所在的那条消息', async () => {
  for (const ref of ['M9', 'm2', '']) {
    const [fact] = await one({ kind: 'place', value: '城西', quote: '我住在城西', ref })
    assert.deepEqual(fact, { kind: 'place', value: '城西', subject: '阿乙', quote: '我住在城西', ts: 2000, ref: 'M2' })
  }
})

test('编号写错、同一句话两个人都说过：认 subject 那位；没写 subject 就不猜', async () => {
  const both = [{ ref: 'M1', sender: '阿甲', text: '我住在城西', ts: 1 }, { ref: 'M2', sender: '阿乙', text: '我住在城西', ts: 2 }]
  const said = { kind: 'place', value: '城西', quote: '我住在城西', ref: 'M9' }
  assert.equal((await one({ ...said, subject: '阿乙' }, both))[0].ref, 'M2')
  assert.deepEqual(await one(said, both), [])
})

test('引文整句核：前半句是真的、后半句是编的，不采信', async () => {
  const rows = [{ ref: 'M1', sender: '阿甲', text: '我最近在看房子，想找离公司近一点的地方', ts: 1 }]
  const place = { kind: 'place', value: '城东', subject: '阿甲', ref: 'M1' }
  assert.deepEqual(await one({ ...place, quote: '我最近在看房子，想找离公司，已经定了城东' }, rows), [])
  // 存进去的引文只留 80 字，但核对不能只核这 80 字
  const long = [{ ref: 'M1', sender: '阿甲', text: '我最近在看房子' + '啊'.repeat(100), ts: 1 }]
  assert.deepEqual(await one({ ...place, quote: long[0].text + '，已经定了城东' }, long), [])
})

test('引文只差省略号、收尾标点、空白、全半角、引号、大小写：照样采信', async () => {
  const rows = [{ ref: 'M1', sender: '阿甲', text: '我最近在看房子，想找 Kindle“旗舰店”\n旁边、离公司近一点的地方', ts: 1 }]
  for (const quote of [
    '我最近在看房子，想找 Kindle“旗舰店” 旁边、离公司近……',
    '我最近在看房子，想找 Kindle“旗舰店” 旁边、离公司近...',
    '我最近在看房子，想找 Kindle“旗舰店” 旁边、离公司近一点的地方。',
    '我最近在看房子,想找kindle"旗舰店"\n旁边、离公司近一点的地方'
  ]) assert.equal((await one({ kind: 'goal', value: '看房子', subject: '阿甲', quote, ref: 'M1' }, rows)).length, 1, quote)
  // 前后有空格的短横是停顿，紧贴字母的才是字的一部分；短横两边的空格抄漏了不算差别
  for (const [text, quote] of [['最近在听 rock - 每天都听', '最近在听 rock'], ['最近在听 rock - 每天都听', '最近在听 rock -'], ['最近在听 rock - 每天都听', '最近在听rock-每天'], ['外面气温 -5 度', '外面气温-5度'], ['我这次的评级是A-', '我这次的评级是 A-。']]) {
    assert.equal((await one({ kind: 'goal', value: '摇滚', quote, ref: 'M1' }, [{ ref: 'M1', sender: '阿甲', text, ts: 1 }])).length, 1, quote)
  }
  // 标点在数字中间就不是写法差别
  assert.deepEqual(await one({ kind: 'budget', value: '35万', quote: '我这次的预算一共是35万', ref: 'M1' }, [{ ref: 'M1', sender: '阿甲', text: '我这次的预算一共是3.5万', ts: 1 }]), [])
  assert.deepEqual(await one({ kind: 'goal', value: '看房子', quote: '……', ref: 'M1' }, rows), [])
  // 有意思的收尾符号不是停顿：原文没有，就是对不上
  for (const [text, quote] of [['我的项目用C', '我的项目用C#'], ['我的项目用C#', '我的项目用C'], ['我这次的评级是A+', '我这次的评级是A-'], ['我这次的评级是A-', '我这次的评级是A'], ['我的项目用C', '我的项目用C--'], ['这个月涨了5', '这个月涨了5%'], ['我住在城西', '我住在城西？']]) {
    assert.deepEqual(await one({ kind: 'project', value: 'C', quote, ref: 'M1' }, [{ ref: 'M1', sender: '阿甲', text, ts: 1 }]), [], quote)
    assert.equal((await one({ kind: 'project', value: 'C', quote, ref: 'M1' }, [{ ref: 'M1', sender: '阿甲', text: quote, ts: 1 }])).length, 1, quote)
  }
})
