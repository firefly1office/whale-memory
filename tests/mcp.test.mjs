import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { safeRemove, tmpDir } from './_safety.mjs'
import os from 'node:os'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const ENTRIES = ['packages/core/bin/mcp.mjs', 'adapters/mcp/mcp.mjs']

function tmp(t) {
  const dir = tmpDir('whale-mcp-test-')
  t.after(() => safeRemove(dir))
  return dir
}

// 一个最小的 MCP 客户端：真起子进程，一行一条 JSON-RPC
function client(t, entry, args, env = process.env) {
  const child = spawn(process.execPath, [path.join(root, entry), ...args], { stdio: ['pipe', 'pipe', 'pipe'], env })
  t.after(() => child.kill())
  const waiting = new Map(), stray = []
  let buf = '', nextId = 1
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, i); buf = buf.slice(i + 1)
      let msg
      try { msg = JSON.parse(line) } catch { stray.push(line); continue }
      const w = waiting.get(msg.id); if (w) { waiting.delete(msg.id); w(msg) } else stray.push(line)
    }
  })
  const raw = (line, id) => new Promise((resolve) => { waiting.set(id, resolve); child.stdin.write(line + '\n') })
  const request = (method, params) => { const id = nextId++; return raw(JSON.stringify({ jsonrpc: '2.0', id, method, params }), id) }
  const call = async (name, args = {}) => {
    const r = await request('tools/call', { name, arguments: args })
    return { ...r.result, data: JSON.parse(r.result.content[0].text) }
  }
  const notify = (method) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n')
  return { request, call, notify, raw, stray }
}

async function connect(t, entry, args, env) {
  const c = client(t, entry, args, env)
  const init = await c.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } })
  c.notify('notifications/initialized')
  return { ...c, init }
}

test('本地语义 MCP 工具由宿主启用，异步只读查询返回完整协议回复', async t => {
  const c = await connect(t, ENTRIES[0], ['--data', tmp(t), '--readonly', 'true'],
    { ...process.env, THEN_LATER_LOCAL_RECALL_PORT: '18473' })
  const found = await c.call('memory_recall_local', { query: '空库里的铜铃' })
  assert.deepEqual(found.data, { status: 'unmatched', items: [] })
  const bad = await c.call('memory_recall_local', { query: '铜铃', limit: -2 })
  assert.equal(bad.isError, true)
})

test('MCP compact exposes only daily tools and enforces read-only calls', async t => {
  const basic = ['memory_detail', 'memory_recall', 'memory_read']
  for (const readonly of [false, true]) {
    const c = await connect(t, ENTRIES[0], ['--data', tmp(t), '--profile', 'compact', '--owner', 'true', '--readonly', String(readonly)])
    const names = (await c.request('tools/list')).result.tools.map(tool => tool.name)
    assert.deepEqual(names, readonly ? basic : [...basic, 'memory_write', 'memory_revise'])
    for (const name of ['memory_unsaid', 'memory_seal', ...(readonly ? ['memory_write'] : [])]) {
      assert.equal((await c.request('tools/call', { name, arguments: {} })).error.code, -32602)
    }
  }
  const invalid = spawnSync(process.execPath, [path.join(root, ENTRIES[0]), '--data', tmp(t), '--profile', 'other'], { encoding: 'utf8', input: '' })
  assert.notEqual(invalid.status, 0)
  assert.match(invalid.stderr, /profile/)
})

for (const entry of ENTRIES) {
  test('MCP：握手、工具列表、默认不开抽屉（' + entry + '）', async (t) => {
    const data = tmp(t)
    const c = await connect(t, entry, ['--data', data])
    assert.equal(c.init.result.protocolVersion, '2025-06-18')
    assert.equal(c.init.result.serverInfo.name, 'then-later')
    assert.match(c.init.result.instructions, /不要编/)
    assert.match(c.init.result.instructions, /do not make anything up/)
    for (const tool of (await c.request('tools/list')).result.tools) assert.match(tool.description, /^[A-Za-z][^\p{Script=Han}]*（.*\p{Script=Han}/u,tool.name + '：description 英文在前、中文在后')
    const names = (await c.request('tools/list')).result.tools.map((x) => x.name)
    for (const n of ['memory_recall', 'memory_read', 'memory_write', 'memory_revise', 'memory_unfinished', 'memory_seal', 'memory_link', 'memory_chapter', 'memory_recap', 'memory_book', 'memory_waking', 'memory_chapters', 'memory_search']) assert.ok(names.includes(n), n)
    assert.equal(names.at(-1), 'memory_search', '主动查询档放在工具表最末')
    assert.ok(!names.includes('memory_unsaid'), '没给 --owner 时抽屉不出现')
    for (const bad of ['export', 'import', 'purge', 'prompt', 'settings']) assert.ok(!names.some((n) => n.includes(bad)), '不提供 ' + bad)
    assert.deepEqual(c.stray, [], 'stdout 只有协议消息')
  })
}

test('MCP：写下 → 想起 → 翻读；then 不改，改主意只追加', async (t) => {
  const data = tmp(t)
  const c = await connect(t, ENTRIES[0], ['--data', data])
  const w = await c.call('memory_write', { text: '今天读完了灯塔那一章', feeling: ['安静'], unfinished: '想知道船回来没有', quote: { text: '灯一直亮着', source: '灯塔' } })
  assert.equal(w.isError, false)
  assert.match(w.data.id, /\S/)
  const hit = await c.call('memory_recall', { query: '灯塔', limit: 3 })
  assert.equal(hit.data.items[0].id, w.data.id)
  const file = path.join(data, 'plugin-data', 'biomimetic-memory', 'self-experience.jsonl')
  const detail = await c.call('memory_detail', { query: '灯塔是什么颜色？' })
  assert.equal(detail.isError, false)
  assert.equal(detail.data.status, 'related')
  assert.equal(detail.data.value, null)
  assert.equal(detail.data.candidates[0].id, w.data.id)
  const before = fs.readFileSync(file)
  const rv = await c.call('memory_revise', { id: w.data.id, thought: '其实船早就回来了', feeling: ['释然'] })
  assert.equal(rv.data.ok, true)
  assert.ok(fs.readFileSync(file).equals(before), '改主意不碰当时写下的那一行')
  const one = await c.call('memory_read', { id: w.data.id })
  assert.equal(one.data.items[0].text, '今天读完了灯塔那一章')
  assert.deepEqual(one.data.items[0].later, ['其实船早就回来了'])
  assert.deepEqual(one.data.items[0].feelingNow, ['释然'])
  const none = await c.call('memory_recall', { query: '火星基地', limit: 3 })
  assert.deepEqual(none.data.items, [])
  assert.match(none.data.note, /没有找到/)
})

test('MCP：组合改写和追问使用可见经历', async (t) => {
  const c = await connect(t, ENTRIES[0], ['--data', tmp(t)])
  const written = await c.call('memory_write', { text: '宿舍食堂里有盏灯。' })
  const found = await c.call('memory_recall', { query: '寝室饭堂', ranker: 'hybrid' })
  assert.equal(found.data.items[0].id, written.data.id)
  const verified = await c.call('memory_recall', { query: '寝室饭堂', ranker: 'verified' })
  assert.equal(verified.data.items[0].id, written.data.id)
  assert.match(verified.data.items[0].evidence.text, /宿舍食堂/)
  const outcome = await c.call('memory_detail', { query: '后来怎么样了？', context: '宿舍食堂' })
  assert.equal(outcome.data.status, 'related')
  assert.equal(outcome.data.value, null)
  assert.equal(outcome.data.candidates[0].id, written.data.id)
  const follow = await c.call('memory_recall', { query: '后来呢？', context: '寝室饭堂' })
  assert.equal(follow.data.items[0].id, written.data.id)
  assert.deepEqual((await c.call('memory_recall', { query: '猫呢？', context: '宿舍食堂' })).data.items, [])
})

test('MCP：想通了醒来就不再提；封存后想起、翻读、书里都没有，点名还在', async (t) => {
  const data = tmp(t)
  const c = await connect(t, ENTRIES[0], ['--data', data])
  const a = (await c.call('memory_write', { text: '没写完的那封信', unfinished: '信还没寄出去' })).data
  const b = (await c.call('memory_write', { text: '下雨天在窗边发呆' })).data
  assert.match((await c.call('memory_waking', { peek: true })).data.block, /信还没寄出去/)
  assert.equal((await c.call('memory_unfinished', { id: a.id, state: 'done' })).data.ok, true)
  assert.doesNotMatch((await c.call('memory_waking', { peek: true })).data.block, /信还没寄出去/)
  assert.equal((await c.call('memory_seal', { id: b.id, sealed: true, dryRun: 'true' })).data.ok, false)
  assert.deepEqual((await c.call('memory_seal', { id: b.id, sealed: true, dryRun: true })).data,
    { ok: true, dryRun: true, id: b.id, sealed: true, noop: false })
  assert.equal((await c.call('memory_seal', { id: b.id, sealed: true })).data.noop, false)
  assert.equal((await c.call('memory_seal', { id: b.id, sealed: true, dryRun: true })).data.noop, true)
  assert.deepEqual((await c.call('memory_recall', { query: '下雨天 窗边 发呆', limit: 5, mode: 'loose' })).data.items.filter((x) => x.id === b.id), [])
  const list = (await c.call('memory_read', {})).data
  assert.ok(list.items.every((x) => x.id !== b.id))
  assert.equal('sealedHidden' in list, false, '默认不报封存了几条')
  assert.doesNotMatch((await c.call('memory_book', {})).data.markdown, /窗边发呆/)
  const named = (await c.call('memory_read', { id: b.id })).data
  assert.deepEqual(named.items, [], '0.43 起封存默认就挡：点名也不给')
  assert.equal((await c.call('memory_seal', { id: b.id, sealed: false })).data.ok, true)
  assert.ok((await c.call('memory_read', {})).data.items.some((x) => x.id === b.id))
})

test('MCP：翻回那天也不给现在封存着的，也不报封存了几条', async (t) => {
  const data = tmp(t)
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  const day = new Date(Date.now() - 86400000).toLocaleDateString('sv-SE')
  const at = new Date(day + 'T12:00:00').toISOString()
  fs.writeFileSync(path.join(mem, 'self-experience.jsonl'), JSON.stringify({ id: 'exp_old', at, day, weight: 'normal', then: { text: '那天写下的，还没想封存', thought: '', feeling: [] }, later: [] }) + '\n', 'utf8')

  const c = await connect(t, ENTRIES[0], ['--data', data])
  assert.equal((await c.call('memory_seal', { id: 'exp_old', sealed: true })).data.ok, true)

  const now = (await c.call('memory_read', {})).data
  assert.deepEqual(now.items.filter((r) => r.id === 'exp_old'), [], '现在封存了：默认不列')
  assert.equal('sealedHidden' in now, false, '默认不报封存了几条')

  // 0.43 起封存按现在算：翻回那天也不给现在封存着的，也不报件数
  const then = (await c.call('memory_read', { asOf: day })).data
  assert.equal(then.items.some((r) => r.id === 'exp_old'), false, '现在封存着，翻回那天也不给')
  assert.equal('sealedHidden' in then, false)
})

test('MCP：联想、章节、回顾', async (t) => {
  const data = tmp(t)
  const c = await connect(t, ENTRIES[0], ['--data', data])
  const a = (await c.call('memory_write', { text: '读了一首关于海的诗' })).data
  const b = (await c.call('memory_write', { text: '梦见自己在海边' })).data
  const l = await c.call('memory_link', { from: a.id, to: b.id, reason: '都是海' })
  assert.equal(l.data.ok, true)
  assert.equal((await c.call('memory_link', { from: a.id, to: b.id, reason: '' })).isError, true, '不说为什么就不连')
  const ch = await c.call('memory_chapter', { action: 'open', name: '海边的日子' })
  assert.equal(ch.data.ok, true)
  const chs = (await c.call('memory_chapters', {})).data.chapters
  assert.equal(chs[0].name, '海边的日子')
  assert.equal(chs[0].experiences, 2)
  assert.match((await c.call('memory_recap', { days: 7 })).data.text, /海/)
})

test('MCP：--owner 才打开抽屉；抽屉里的话想起、翻读、书、醒来都看不到', async (t) => {
  const data = tmp(t)
  const c = await connect(t, ENTRIES[0], ['--data', data, '--owner', 'true'])
  assert.ok((await c.request('tools/list')).result.tools.some((x) => x.name === 'memory_unsaid'))
  await c.call('memory_write', { text: '今天和他聊得很开心' })
  const left = await c.call('memory_unsaid', { action: 'leave', kind: 'held', text: '其实那句话让我有点难过' })
  assert.equal(left.data.ok, true)
  const seen = JSON.stringify([
    (await c.call('memory_recall', { query: '难过', limit: 5, mode: 'loose' })).data,
    (await c.call('memory_read', {})).data,
    (await c.call('memory_book', {})).data,
    (await c.call('memory_recap', {})).data,
    (await c.call('memory_waking', { peek: true })).data
  ])
  assert.ok(!seen.includes('其实那句话让我有点难过'))
  const open = (await c.call('memory_unsaid', { action: 'list' })).data
  assert.equal(open.items.length, 1)
  assert.equal((await c.call('memory_unsaid', { action: 'spoken', id: left.data.id })).data.ok, true)
  assert.equal((await c.call('memory_unsaid', { action: 'list' })).data.items.length, 0)
})

test('MCP：--readonly 只给读的工具，醒来只看不占用', async (t) => {
  const data = tmp(t)
  const w = await connect(t, ENTRIES[0], ['--data', data])
  await w.call('memory_write', { text: '一件事', unfinished: '还没弄完的' })
  const c = await connect(t, ENTRIES[0], ['--data', data, '--readonly', 'true'])
  const names = (await c.request('tools/list')).result.tools.map((x) => x.name)
  assert.ok(!names.some((n) => ['memory_write', 'memory_revise', 'memory_seal', 'memory_unfinished', 'memory_link', 'memory_chapter'].includes(n)))
  assert.match((await c.call('memory_waking', {})).data.block, /还没弄完的/)
  assert.match((await c.call('memory_waking', {})).data.block, /还没弄完的/, '只读模式不算今天已经醒来')
  const t2 = await c.request('tools/call', { name: 'memory_write', arguments: { text: 'x' } })
  assert.equal(t2.error.code, -32602)
  assert.match(t2.error.message, /^No such tool: memory_write（没有这个工具：memory_write）$/)
})

test('MCP：--readonly 裸写是显式错误，不会静默放开写工具', async (t) => {
  const data = tmp(t)
  const run = (args) => spawnSync(process.execPath, [path.join(root, ENTRIES[0]), '--data', data, ...args], { encoding: 'utf8', timeout: 30000 })
  // 裸写：以前这里会静默变成 false 档，等于给了写权限
  const bare = run(['--readonly'])
  assert.notEqual(bare.status, 0, '裸写 --readonly 必须直接报错')
  assert.match(bare.stderr + bare.stdout, /--readonly true/, '要告诉人正确写法是 --readonly true')
  // 写错值也一样拒绝，不猜
  const typo = run(['--readonly=maybe'])
  assert.notEqual(typo.status, 0)
  assert.match(typo.stderr + typo.stdout, /only accepts true or false/)
  // 仓库里的入口也走同一个 parseArgs，不能从另一条路悄悄绕过去
  const wrapped = spawnSync(process.execPath, [path.join(root, ENTRIES[1]), '--data', data, '--readonly'], { encoding: 'utf8', timeout: 30000 })
  assert.notEqual(wrapped.status, 0, 'adapters 入口同样拒绝裸写')
  assert.match(wrapped.stderr + wrapped.stdout, /--readonly true/)

  // 显式 false 照旧可用，没误伤
  const c = await connect(t, ENTRIES[0], ['--data', data, '--readonly=false'])
  const names = (await c.request('tools/list')).result.tools.map((x) => x.name)
  assert.ok(names.includes('memory_write'), '--readonly=false 还是有写工具')
})

test('MCP：坏输入都有明确答复，进程不崩', async (t) => {
  const data = tmp(t)
  const c = await connect(t, ENTRIES[0], ['--data', data])
  assert.equal((await c.call('memory_write', { text: '   ' })).isError, true)
  assert.equal((await c.call('memory_write', { text: 'x', weight: 'huge' })).isError, true)
  assert.equal((await c.call('memory_recall', { query: 'x', limit: -1 })).isError, true)
  assert.equal((await c.call('memory_unfinished', { id: 'exp_nope', state: 'done' })).isError, true)
  assert.equal((await c.request('nope/method', {})).error.code, -32601)
  assert.equal((await c.raw('{这不是json', null)).error.code, -32700)
  assert.equal((await c.request('ping', {})).result && true, true)
  const unknown = await c.request('initialize', { protocolVersion: '1999-01-01' })
  assert.equal(unknown.result.protocolVersion, '2025-06-18', '不认识的版本就回最新的')
  assert.deepEqual(c.stray, [])
})

for (const entry of ENTRIES) {
  test('MCP 数据目录优先级与启动日志 ' + entry, t => {
    const cwd = tmp(t)
    const home = path.join(cwd, 'home')
    const env = { ...process.env, HOME: home, USERPROFILE: home, THEN_LATER_DATA_DIR: '', WHALE_DATA_DIR: '' }
    const start = (expected, args = []) => {
      const result = spawnSync(process.execPath, [path.join(root, entry), ...args], { cwd, env, input: '', encoding: 'utf8' })
      assert.equal(result.status, 0, result.stderr)
      assert.equal(result.stdout, '')
      assert.ok(result.stderr.includes(expected), result.stderr)
      assert.ok(fs.statSync(expected).isDirectory())
    }
    fs.mkdirSync(path.join(cwd, 'data'))
    start(path.join(home, '.then-later', 'data'))
    fs.mkdirSync(path.join(cwd, 'data', 'plugin-data'))
    start(path.join(cwd, 'data'))
    env.THEN_LATER_DATA_DIR = path.join(cwd, 'from-env')
    start(env.THEN_LATER_DATA_DIR)
    start(path.join(cwd, 'explicit'), ['--data', 'explicit'])
  })
}

test('tool annotations describe owner, read-only and model-enabled tools', async t => {
  const data = tmp(t)
  for (const readonly of [false, true]) {
    const c = await connect(t, ENTRIES[0], ['--data', data, '--owner', 'true', '--readonly', String(readonly)],
      { ...process.env, THEN_LATER_LOCAL_RECALL_PORT: '1' })
    const { tools } = (await c.request('tools/list')).result
    const writes = new Set(['memory_write', 'memory_revise', 'memory_unfinished', 'memory_seal', 'memory_link', 'memory_chapter', 'memory_unsaid', 'memory_waking'])
    const repeatableWrites = new Set(['memory_unfinished', 'memory_seal', 'memory_link', 'memory_waking'])
    for (const { name, annotations } of tools) {
      const read = readonly || !writes.has(name)
      assert.deepEqual(annotations, {
        readOnlyHint: read, destructiveHint: !read && name === 'memory_unsaid',
        idempotentHint: read || repeatableWrites.has(name), openWorldHint: false
      }, name)
    }
    if (readonly) {
      assert.deepEqual(tools.find(t => t.name === 'memory_unsaid').inputSchema.properties.action.enum, ['list'])
      assert.equal((await c.call('memory_unsaid', { action: 'discard', id: 'test' })).isError, true)
    }
  }
})

// 直接喂字节给 stdio 服务器：raw 是整段 stdin，回来的是每一行原文
function pipe(data, raw, args = []) {
  const r = spawnSync(process.execPath, [path.join(root, ENTRIES[0]), '--data', data, ...args], { input: raw, encoding: 'utf8', env: { ...process.env, THEN_LATER_LANG: 'zh' } })
  return r.stdout.split('\n').filter(Boolean)
}
const toolCall = (id, name, args = {}) => JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } })

test('MCP stdio：一行不是 UTF-8 时报错、不写，后面的消息照常', (t) => {
  // 「今天去看海」的 GBK 字节
  const gbk = Buffer.from([0xBD, 0xF1, 0xCC, 0xEC, 0xC8, 0xA5, 0xBF, 0xB4, 0xBA, 0xA3])
  const [head, tail] = toolCall(1, 'memory_write', { text: '|' }).split('|')
  const replies = pipe(tmp(t), Buffer.concat([Buffer.from(head), gbk, Buffer.from(tail + '\n' + toolCall(2, 'memory_read') + '\n')])).map((x) => JSON.parse(x))
  assert.deepEqual(replies.find((x) => x.id === 2).result.structuredContent.items, [], '乱码不能写进记忆')
  assert.equal(replies[0].id, null)
  assert.equal(replies[0].error.code, -32700)
  assert.match(replies[0].error.message, /UTF-8/)
})

test('MCP stdio：一行一条只认 \\n；正文里的 U+2028、U+2029、U+0085 照样写进去，按原 id 回，回来的行里都转义', (t) => {
  const data = tmp(t)
  const text = '抄了一段网页上的话\u2028第二行\u2029第三行\u0085第四行'
  // 混用 \r\n、空行，最后一行不带换行
  const lines = pipe(data, toolCall(1, 'memory_write', { text }) + '\r\n\n' + toolCall(2, 'memory_read') + '\n' + toolCall(3, 'memory_recall', { query: '网页' }))
  for (const line of lines) assert.doesNotMatch(line, /[\u0085\u2028\u2029]/, 'structuredContent 里也要转义')
  const replies = lines.map((x) => JSON.parse(x))
  assert.deepEqual(replies.map((x) => x.id), [1, 2, 3])
  assert.equal(replies[0].result.structuredContent.ok, true)
  assert.equal(replies[1].result.structuredContent.items[0].text, text, '解析出来和写的一样')
  assert.deepEqual(JSON.parse(replies[1].result.content[0].text), replies[1].result.structuredContent)
})

test('MCP stdio：一条消息分几段到、段落断在一个汉字中间，也拼得回来', async (t) => {
  const child = spawn(process.execPath, [path.join(root, ENTRIES[0]), '--data', tmp(t)], { stdio: ['pipe', 'pipe', 'ignore'] })
  t.after(() => child.kill())
  const bytes = Buffer.from(toolCall(1, 'memory_write', { text: '海边' }) + '\n' + toolCall(2, 'memory_read') + '\n')
  const cut = bytes.indexOf(Buffer.from('海')) + 1
  child.stdin.write(bytes.subarray(0, cut))
  await new Promise((r) => setTimeout(r, 150))
  child.stdin.end(bytes.subarray(cut))
  let out = ''
  for await (const d of child.stdout.setEncoding('utf8')) out += d
  assert.equal(JSON.parse(out.trim().split('\n')[1]).result.structuredContent.items[0].text, '海边')
})

test('想象抽屉关闭时 MCP 保留测试提示和打开方法', t => {
  const { result } = JSON.parse(pipe(tmp(t), toolCall(1, 'memory_imagined'))[0])
  assert.equal(result.isError, true)
  assert.match(result.structuredContent.warning, /测试功能/)
  assert.match(result.structuredContent.enable, /--owner true --imagined true/)
})

test('英文存储错误有双语说明和体检建议，代码只出现一次，不带路径或正文', async t => {
  const data = tmp(t)
  const c = await connect(t, ENTRIES[0], ['--data', data], { ...process.env, THEN_LATER_LANG: 'en' })
  await c.call('memory_write', { text: '海边的灯塔' })
  const file = path.join(data, 'plugin-data', 'biomimetic-memory', 'seal-events.jsonl')
  fs.appendFileSync(file, '{不应回显的坏行')
  const { data: failure } = await c.call('memory_read', {})
  assert.equal(failure.code, 'SEAL_EVENTS_CORRUPT')
  assert.match(failure.error, /1/)
  const { writeFailure } = await import('../packages/core/lib/write-receipt.js')
  for (const { code, error } of [failure, writeFailure(Object.assign(new Error(file), { code: 'EISDIR' }))]) {
    assert.match(error, /^[A-Za-z].*then-later doctor.*[一-龥]/)
    assert.equal(error.split(code).length, 2)
    assert.ok(!error.includes(data))
    assert.doesNotMatch(error, /不应回显|海边的灯塔/)
  }
})

test('只有协商了 2025-03-26 的连接按批回复，通知不占回复', t => {
  const init = protocolVersion => ({ jsonrpc: '2.0', method: 'initialize', id: 0, params: { protocolVersion } })
  const ping = { jsonrpc: '2.0', method: 'ping', id: 'a' }
  const note = { jsonrpc: '2.0', method: 'notifications/initialized' }
  const batch = [ping, note, { ...ping, id: 'b' }, [ping]]
  const input = [init('2025-03-26'), [note], batch, [], init('2025-06-18'), batch]
  const replies = pipe(tmp(t), input.map(x => JSON.stringify(x)).join('\n')).map(x => JSON.parse(x))
  assert.equal(replies[0].result.protocolVersion, '2025-03-26')
  assert.deepEqual(replies[1].map(x => x.id), ['a', 'b', null])
  assert.equal(replies[1][2].error.code, -32600)
  assert.equal(replies[2].error.code, -32600)
  assert.equal(replies[4].error.code, -32600)
})
