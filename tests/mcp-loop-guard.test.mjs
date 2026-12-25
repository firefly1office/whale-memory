// MCP 的失败循环保护（bin/mcp.mjs）：
// 同一个工具、一模一样的参数连续失败，第 3 次起回执里提醒换个参数或停下。只提醒，不拦。
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { tmpDir, safeRemove } from './_safety.mjs'
import { createServer, createLoopGuard, LOOP_HINT_AFTER } from '../packages/core/bin/mcp.mjs'

function setup(t) {
  const data = tmpDir('whale-mcp-loop-')
  t.after(() => safeRemove(data))
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  const handle = createServer({ data, mem, owner: false, readonly: false, lang: 'zh' })
  let next = 1
  const call = (name, args) => {
    const reply = handle({ jsonrpc: '2.0', id: next++, method: 'tools/call', params: { name, arguments: args } })
    assert.ok(reply && reply.result, '回执里要有 result')
    return reply.result
  }
  return { call, mem }
}

test('工具抛错：前两次照旧，第 3 次起回执里提醒，并带 repeatFailures', (t) => {
  const { call } = setup(t)
  const one = call('memory_revise', { thought: '当时没想明白' })
  assert.equal(one.isError, true)
  // 统一身份 ② 2.2：写函数失败一律带 code；回执形状仍然只有 ok / code / error 三个字段
  assert.deepEqual(one.structuredContent, { ok: false, code: one.structuredContent.code, error: one.structuredContent.error })
  assert.match(one.structuredContent.code, /^[A-Z_]+$/)
  assert.match(one.structuredContent.error, /Missing id/)
  assert.equal(JSON.stringify(one.structuredContent).includes('连续失败'), false, '第 1 次不提醒')
  assert.equal(JSON.stringify(call('memory_revise', { thought: '当时没想明白' }).structuredContent).includes('连续失败'), false, '第 2 次不提醒')
  const third = call('memory_revise', { thought: '当时没想明白' })
  assert.equal(third.isError, true)
  assert.equal(third.structuredContent.ok, false)
  assert.equal(third.structuredContent.repeatFailures, LOOP_HINT_AFTER)
  assert.match(third.structuredContent.error, /Missing id.*已经连续失败 3 次/)
  assert.equal(JSON.parse(third.content[0].text).repeatFailures, LOOP_HINT_AFTER, '文本回执和结构化回执是同一份')
  assert.equal(call('memory_revise', { thought: '当时没想明白' }).structuredContent.repeatFailures, 4, '继续失败就接着数')
})

test('工具自己返回 ok: false 也算失败', (t) => {
  const { call } = setup(t)
  const args = { id: 'exp_nope', thought: '后来想明白了' }
  assert.equal(call('memory_revise', args).structuredContent.ok, false)
  assert.equal(call('memory_revise', args).structuredContent.repeatFailures, undefined)
  const third = call('memory_revise', args).structuredContent
  assert.equal(third.ok, false)
  assert.equal(third.repeatFailures, 3)
  assert.match(third.error, /^Experience not found: exp_nope.*已经连续失败 3 次/, '原来的说明还在，提醒接在后面')
})

test('换了参数就从头数；键的顺序不同算同一次调用', (t) => {
  const { call } = setup(t)
  call('memory_revise', { thought: 'a' })
  call('memory_revise', { thought: 'a' })
  assert.equal(call('memory_revise', { thought: 'b' }).structuredContent.repeatFailures, undefined, '换了参数，第 1 次不提醒')
  assert.equal(call('memory_revise', { thought: 'b' }).structuredContent.repeatFailures, undefined)
  call('memory_revise', { thought: 'c', reason: 'r' })
  call('memory_revise', { reason: 'r', thought: 'c' })
  assert.equal(call('memory_revise', { reason: 'r', thought: 'c' }).structuredContent.repeatFailures, 3, '键的顺序不同、内容一样，算同一次调用')
})

test('中间成功一次就清零', (t) => {
  const { call } = setup(t)
  call('memory_revise', { thought: 'a' })
  call('memory_revise', { thought: 'a' })
  assert.equal(call('memory_read', {}).isError, false)
  const again = call('memory_revise', { thought: 'a' }).structuredContent
  assert.equal(again.repeatFailures, undefined)
  assert.equal(JSON.stringify(again).includes('连续失败'), false)
})

test('成功的回执一个字都不变', (t) => {
  const { call, mem } = setup(t)
  const wrote = call('memory_write', { text: '今天把窗台上的书翻完了' })
  assert.equal(wrote.isError, false)
  assert.equal(wrote.structuredContent.ok, true)
  assert.equal(Object.prototype.hasOwnProperty.call(wrote.structuredContent, 'repeatFailures'), false)
  const read = call('memory_read', { id: wrote.structuredContent.id })
  assert.equal(read.structuredContent.ok, true)
  assert.equal(read.structuredContent.items.length, 1)
  assert.ok(mem)
})

test('createLoopGuard：数、清零、够不够得上提醒', () => {
  const g = createLoopGuard(3)
  assert.deepEqual([g.failed('k'), g.failed('k'), g.hint(2), g.hint(3)], [1, 2, false, true])
  assert.equal(g.failed('other'), 1, '换了调用从头数')
  g.reset()
  assert.equal(g.failed('other'), 1, '清零以后从头数')
  assert.equal(createLoopGuard(1).hint(1), true, '门槛可以改')
})
