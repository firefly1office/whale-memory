// MCP initialize 的 instructions：至少要包含「查空不编」和「别顺着前提补细节」。
import assert from 'node:assert/strict'
import test from 'node:test'
import { createServer } from '../packages/core/bin/mcp.mjs'

const cfg = { data: 'unused', owner: false, readonly: true }

test('initialize 返回 instructions，且包含前提纠正规则', () => {
  const handle = createServer(cfg)
  const res = handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } })
  const text = res.result.instructions
  assert.ok(typeof text === 'string' && text.length > 50)
  assert.ok(text.includes('do not make anything up'))
  assert.ok(text.includes('premise'))
  assert.ok(text.includes('没有记录'))
})

test('instructions 的条数对得上，第 4 条说的是对方（用户），不是她', () => {
  const handle = createServer(cfg)
  const text = handle({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2024-11-05' } }).result.instructions
  const rules = text.split('\n').filter((line) => /^\d+\. /.test(line))
  assert.equal(rules.length, 4)
  assert.ok(text.includes('Four rules:') && text.includes('四条规矩'))
  const fourth = rules[3]
  assert.ok(fourth.includes('let them correct it'))
  assert.ok(!/let her correct/.test(fourth))
  assert.ok(fourth.includes('让对方自己纠正') && fourth.includes('顺着对方的前提'))
})

test('tools/list 里 recall 的描述写明空结果不代表同意', () => {
  const handle = createServer(cfg)
  const res = handle({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  const recall = res.result.tools.find((x) => x.name === 'memory_recall')
  // 只说「这次」没找到；可以说不确定或请对方补充，但不要编（跟查空时的 note 同一个意思）
  assert.ok(recall.description.includes('this search found nothing'))
  assert.ok(recall.description.includes('do not invent details'))
  assert.ok(recall.description.includes('查空只说明这次没找到'))
})
