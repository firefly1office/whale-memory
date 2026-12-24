// 几个入口收东西的共用规矩（packages/core/lib/entry-input.js）：工具参数按工具表核对。
// 类型给错、字段名拼错，以前不报错，会做成别的事还回成功：想解封的封存了，想预览的真写了。
import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { safeRemove, tmpDir } from './_safety.mjs'
import { buildTools, createServer, IMAGINED_OFF_RESULT } from '../packages/core/bin/whale-memory-mcp.mjs'
import { validateArgs as servedValidateArgs } from '../packages/core/bin/whale-memory-serve.mjs'
import { validateArgs } from '../packages/core/lib/entry-input.js'

function tmp(t) {
  const dir = tmpDir('whale-entry-input-')
  t.after(() => safeRemove(dir))
  return dir
}

// 进程内的 MCP：不起子进程，走的是同一个外壳
function mcp(t, extra = {}) {
  const data = tmp(t)
  const cfg = { data, mem: path.join(data, 'plugin-data', 'biomimetic-memory'), owner: false, readonly: false, similarCheck: false, lang: 'zh', ...extra }
  const handle = createServer(cfg)
  let id = 0
  const call = (name, args) => handle({ jsonrpc: '2.0', id: ++id, method: 'tools/call', params: { name, arguments: args } }).result
  const seed = () => call('memory_write', { text: '去码头看了灯塔的灯', unfinished: '灯是谁点的' }).structuredContent.id
  return { cfg, call, seed, items: () => call('memory_read', {}).structuredContent.items }
}

function refused(result, pattern) {
  assert.equal(result.isError, true, JSON.stringify(result.structuredContent))
  assert.equal(result.structuredContent.code, 'INVALID_ARGUMENTS')
  assert.match(result.structuredContent.error, pattern)
}

test('MCP memory_seal：sealed 写成字符串或没给，都不能封存；dryRun 写成字符串不能变成真的做', (t) => {
  const { call, seed, items } = mcp(t)
  const id = seed()
  refused(call('memory_seal', { id, sealed: 'false' }), /arguments\.sealed must be a boolean（/)
  refused(call('memory_seal', { id, sealed: true, dryRun: 'true' }), /arguments\.dryRun must be a boolean/)
  refused(call('memory_seal', { id, sealed: true, dry_run: true }), /Unknown field arguments\.dry_run（.*可用：id \/ sealed \/ dryRun \/ note/)
  for (const args of [{ id }, { id, sealed: null }]) {
    const r = call('memory_seal', args)
    assert.equal(r.isError, true, JSON.stringify(r.structuredContent))
    assert.match(r.structuredContent.error, /Missing sealed.*（缺少 sealed/)
  }
  assert.equal(items().length, 1, '一次都没有封存')
  assert.equal(call('memory_seal', { id, sealed: true, dryRun: true }).isError, false)
  assert.equal(items().length, 1, '预览只看不做')
  assert.equal(call('memory_seal', { id, sealed: true }).structuredContent.sealed, true)
  assert.equal(items().length, 0)
  assert.equal(call('memory_seal', { id, sealed: false }).structuredContent.ok, true)
  assert.equal(items().length, 1)
})

test('MCP memory_write：想法给成对象、引文给成字符串或缺 text，都报错，什么都不写', (t) => {
  const { call, items } = mcp(t)
  refused(call('memory_write', { text: '读完一封旧信', thought: { a: '有点想家' } }), /arguments\.thought must be a string/)
  refused(call('memory_write', { text: '读完一封旧信', quote: '灯火可亲' }), /arguments\.quote must be an object/)
  refused(call('memory_write', { text: '读完一封旧信', quote: { source: '信' } }), /Missing arguments\.quote\.text/)
  refused(call('memory_write', { text: '读完一封旧信', feeling: [null] }), /arguments\.feeling\[0\] must be a string/)
  refused(call('memory_write', '{"text":"读完一封旧信"}'), /arguments must be an object/)
  assert.deepEqual(items(), [])
  // 报错只说字段名，不带正文
  assert.doesNotMatch(JSON.stringify(call('memory_write', { text: '读完一封旧信', thought: ['有点想家'] })), /旧信|想家/)
})

test('MCP 读工具：字段名拼错、类型不对要报错；醒来那一次不会被写错的 peek 用掉', (t) => {
  const { call, seed } = mcp(t)
  seed()
  refused(call('memory_read', { as_of: '2020-01-01' }), /Unknown field arguments\.as_of（.*可用：.*asOf/)
  refused(call('memory_recall', { query: '灯塔', limit: '' }), /arguments\.limit must be a number/)
  refused(call('memory_waking', { peek: 'true' }), /arguments\.peek must be a boolean/)
  refused(call('memory_waking', '{"peek":true}'), /arguments must be an object/)
  assert.match(call('memory_waking', { peek: true }).structuredContent.block, /灯是谁点的/, '今天的这一次还在')
})

test('MCP：没填的可选参数给成 null 当没传；感觉、出处写成一串字照旧收', (t) => {
  const { call, seed, items } = mcp(t)
  const id = seed()
  assert.equal(call('memory_recall', { query: '灯塔', limit: null, asOf: null, context: null }).structuredContent.items.length, 1)
  assert.equal(call('memory_recall', { query: '灯塔', mode: '', asOf: '' }).structuredContent.items.length, 1, '空串照旧当没填')
  assert.deepEqual(call('memory_read', { limit: null, id: null }), call('memory_read', {}))
  const wrote = call('memory_write', { text: '又去了一次码头', scene: null, feeling: '安静,踏实', refs: id, quote: { text: '灯一直亮着', source: null }, weight: null, confirm: null })
  assert.equal(wrote.isError, false, JSON.stringify(wrote.structuredContent))
  assert.deepEqual(items().at(-1).feeling, ['安静', '踏实'])
  assert.deepEqual(items().at(-1).refs, [id])
  // 必填的给成 null 还是缺
  assert.match(call('memory_write', { text: null }).structuredContent.error, /Missing text/)
})

test('MCP：原来就说得清的几处不变——缺必填、想象抽屉里的一条、关着的想象抽屉、memory_search 自己的错误码', (t) => {
  const { call } = mcp(t)
  assert.equal(call('memory_revise', { thought: '想' }).structuredContent.error, 'Missing id (it cannot be blank)（缺少 id（不能是空白））')
  assert.match(call('memory_write', { id: 'imag_a', imagined: true, text: '看海', writtenDay: '2026-12-11' }).structuredContent.error, /不能写成经历/)
  assert.equal(call('memory_imagined', { action: 'list' }).structuredContent.code, IMAGINED_OFF_RESULT.code)
  assert.equal(call('memory_search', { query: '灯塔', extra: 1 }).structuredContent.code, 'SEARCH_ARG_INVALID')
})

test('MCP 和本机服务用的是同一份核对；工具表里每个字段的类型它都认得', (t) => {
  assert.equal(servedValidateArgs, validateArgs)
  // 以后往工具表里加它不认识的类型，等于那个字段不核对。整数由各工具自己核（excerptChars、limit、maxChars）
  const known = new Set(['object', 'array', 'string', 'number', 'boolean', 'integer'])
  const walk = (s, where) => {
    assert.ok(known.has(s.type), where + '：' + s.type)
    for (const [k, v] of Object.entries(s.properties || {})) walk(v, where + '.' + k)
    if (s.items) walk(s.items, where + '[]')
  }
  for (const tool of buildTools({ ...mcp(t).cfg, owner: true, imagined: true })) walk(tool.inputSchema, tool.name)
})
