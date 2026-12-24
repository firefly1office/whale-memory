// 几个入口收东西的共用规矩（packages/core/lib/entry-input.js）：工具参数按工具表核对，命令行开关按名单核对。
// 类型给错、名字拼错，以前不报错，会做成别的事还回成功：想解封的封存了，想预览的真写了。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import { buildTools, createServer, IMAGINED_OFF_RESULT, KNOWN_FLAGS as MCP_FLAGS, parseArgs, USAGE as MCP_USAGE } from '../packages/core/bin/whale-memory-mcp.mjs'
import { parseServeArgs, KNOWN_FLAGS as SERVE_FLAGS, USAGE as SERVE_USAGE, validateArgs as servedValidateArgs } from '../packages/core/bin/whale-memory-serve.mjs'
import { CLI_FLAGS, CLI_GLOBAL_FLAGS, validateArgs } from '../packages/core/lib/entry-input.js'

const bin = (name) => fileURLToPath(new URL('../packages/core/bin/' + name, import.meta.url))
const ENV = { ...process.env, WHALE_LANG: 'zh' }
delete ENV.WHALE_DATA_DIR
const run = (file, args, cwd) => spawnSync(process.execPath, [bin(file), ...args], { cwd, env: ENV, encoding: 'utf8', input: '', timeout: 60000 })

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
  refused(call('memory_write', { text: '读完一封旧信', weight: '' }), /arguments.weight/)
  refused(call('memory_write', { text: '读完一封旧信', feeling: [null] }), /arguments\.feeling\[0\] must be a string/)
  refused(call('memory_write', '{"text":"读完一封旧信"}'), /arguments must be an object/)
  assert.deepEqual(items(), [])
  // 报错只说字段名，不带正文
  assert.doesNotMatch(JSON.stringify(call('memory_write', { text: '读完一封旧信', thought: ['有点想家'] })), /旧信|想家/)
})

test('MCP 读工具：字段名拼错、类型不对要报错；醒来那一次不会被写错的 peek 用掉', (t) => {
  const { call, seed } = mcp(t)
  seed()
  refused(call('memory_recall', { query: '灯塔', ranker: '' }), /arguments.ranker/)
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
  const off = call('memory_imagined', { action: 'list' }).structuredContent
  assert.equal(off.code, IMAGINED_OFF_RESULT.code)
  assert.equal(off.enable, IMAGINED_OFF_RESULT.enable)
  assert.equal(off.warning, IMAGINED_OFF_RESULT.warning)
  assert.equal(call('memory_search', { query: '灯塔', extra: 1 }).structuredContent.code, 'SEARCH_ARG_INVALID')
})

test('MCP 和本机服务用的是同一份核对；工具表里每个字段的类型它都认得', (t) => {
  assert.equal(servedValidateArgs, validateArgs)
  // 以后往工具表里加它不认识的类型，等于那个字段不核对。整数也走共用检查
  const known = new Set(['object', 'array', 'string', 'number', 'boolean', 'integer'])
  const walk = (s, where) => {
    assert.ok(known.has(s.type), where + '：' + s.type)
    for (const [k, v] of Object.entries(s.properties || {})) walk(v, where + '.' + k)
    if (s.items) walk(s.items, where + '[]')
  }
  for (const tool of buildTools({ ...mcp(t).cfg, owner: true, imagined: true })) walk(tool.inputSchema, tool.name)
})

// ── 命令行开关 ──────────────────────────────────────────────────────────
test('CLI：不认识的开关、别的命令的开关、单横线、少了横线、多出来的词，都报错，什么都不做', (t) => {
  const data = tmp(t)
  const cli = (...args) => { const r = run('memory-cli.mjs', [...args, '--data', data], data); return { code: r.status, json: JSON.parse(r.stdout) } }
  const { id } = cli('write', '--text', '在花园里种了月季').json
  const file = path.join(data, 'plugin-data', 'biomimetic-memory', 'self-experience.jsonl')
  const before = fs.readFileSync(file, 'utf8')
  for (const [args, pattern] of [
    [['seal', '--id', id, '--dryRun', 'true'], /Unknown option --dryRun for seal\..*--dry-run.*（seal 不认识 --dryRun；可用：--id --note --dry-run --data --lang）/],
    [['seal', '--id', id, '--dryRun=true'], /--dryRun/],
    // 认得，但不是这个命令的：以为在预览，其实真写了
    [['revise', '--id', id, '--thought', '想', '--dry-run', 'true'], /Unknown option --dry-run for revise/],
    [['read', '--asof', '2020-01-01'], /Unknown option --asof for read.*--as-of/],
    [['seal', '--id', id, '-dry-run', 'true'], /extra argument.*（多出/],
    [['seal', '--id', id, 'dry-run=true'], /extra argument/],
    [['chapter', 'list', 'extra'], /extra argument/],
    [['write', '--text', '今天', '下雨了'], /extra argument/],
    [['write', '--text', '今天', '--今天下雨了'], /Unknown option/]
  ]) {
    const r = cli(...args)
    assert.equal(r.code, 1, args.join(' '))
    assert.equal(r.json.ok, false)
    assert.match(r.json.error, pattern)
    assert.doesNotMatch(r.json.error, /下雨/, '多出来的那段可能就是正文，报错里不带')
  }
  assert.equal(fs.readFileSync(file, 'utf8'), before)
  assert.equal(cli('read').json.items.length, 1, '没有真封存')
  assert.deepEqual(cli('seal', '--id', id, '--dry-run', 'true').code, 0)
  assert.equal(cli('--lang', 'en', 'read', '--limit=1').json.items.length, 1, '认得的写法照旧')
})

test('MCP：不认识的开关、单横线、少了横线、写了两次，都不启动（退出码 2），不建目录', (t) => {
  const cwd = tmp(t)
  const data = path.join(cwd, 'data')
  for (const extra of [['--read-only', 'true'], ['-readonly', 'true'], ['readonly=true'], ['—readonly', 'true'], ['--readonly', 'false', '--readonly', 'true'], ['--port', '7411']]) {
    const r = run('whale-memory-mcp.mjs', ['--data', data, ...extra], cwd)
    assert.equal(r.status, 2, extra.join(' ') + '：' + r.stderr)
    assert.equal(r.stdout, '')
    assert.match(r.stderr, /^whale-memory-mcp: .*（/)
  }
  assert.throws(() => parseArgs(['--read-only', 'true']), /Unknown option --read-only（.*--readonly/)
  assert.equal(fs.existsSync(data), false)
})

test('--help：CLI、MCP 都打印帮助、退出码 0、不建目录，写在哪都行', (t) => {
  const cwd = tmp(t)
  for (const args of [['--help'], ['-h'], ['--data', path.join(cwd, 'data'), '--help']]) {
    const r = run('whale-memory-mcp.mjs', args, cwd)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout, MCP_USAGE + '\n')
  }
  for (const args of [['--help'], ['-h'], ['help'], ['write', '--text', '不该写下的一条', '--help']]) {
    const r = run('memory-cli.mjs', args, cwd)
    assert.equal(r.status, 0, args.join(' ') + r.stdout)
    assert.ok(Array.isArray(JSON.parse(r.stdout).usage))
  }
  assert.deepEqual(fs.readdirSync(cwd), [])
})

const flagsIn = (text) => [...new Set([...text.matchAll(/--([a-z][a-z-]*)/g)].map((m) => m[1]))].sort()

test('开关名单、帮助文字、代码里真读的开关，三处一致', (t) => {
  // CLI：每个命令的帮助行。seal 和 unseal 写在同一行
  const usage = JSON.parse(run('memory-cli.mjs', ['--help'], tmp(t)).stdout).usage
  assert.deepEqual(flagsIn(usage.find((line) => line.startsWith('Global: '))).filter((x) => x !== 'help'), [...CLI_GLOBAL_FLAGS].sort())
  for (const [cmd, flags] of Object.entries(CLI_FLAGS)) {
    const line = usage.find((x) => x.split(' ')[0] === cmd || x.includes(' / ' + cmd + ' '))
    assert.ok(line, '帮助里没有 ' + cmd)
    assert.deepEqual(flagsIn(line), [...flags].sort(), cmd + ' 的帮助和名单对不上')
  }
  // CLI：分支里 arg('x')、limitArg('x') 读到的
  const source = fs.readFileSync(bin('memory-cli.mjs'), 'utf8')
  const seen = new Set()
  for (const part of source.slice(source.indexOf("if (cmd === 'write') {")).split(/(?:else )?if \((?=cmd === ')/).slice(1)) {
    const head = part.slice(0, part.indexOf('{'))
    const read = [...part.matchAll(/\b(?:arg|limitArg)\('([a-z-]+)'/g)].map((m) => m[1]).concat(part.includes('weightArg()') ? ['weight'] : [])
    for (const [, cmd] of head.matchAll(/cmd === '([a-z-]+)'/g)) {
      seen.add(cmd)
      assert.deepEqual([...new Set(read)].sort(), [...CLI_FLAGS[cmd]].sort(), cmd + ' 读的开关和名单对不上')
    }
  }
  assert.deepEqual([...seen].sort(), Object.keys(CLI_FLAGS).sort())
  // MCP、本机服务
  assert.deepEqual(flagsIn(MCP_USAGE).filter((x) => x !== 'help'), [...MCP_FLAGS].sort())
  assert.deepEqual(flagsIn(SERVE_USAGE).filter((x) => x !== 'name'), [...SERVE_FLAGS].sort())
})

test('CLI：写入和改主意按同样的标点拆分感觉', t => {
  const data = tmp(t)
  const cli = (...args) => JSON.parse(run('memory-cli.mjs', [...args, '--data', data], data).stdout)
  const feeling = '闷，有点酸、期待'
  const { id } = cli('write', '--text', '读到门口那一段', '--feeling', feeling)
  cli('revise', '--id', id, '--thought', '再看一遍', '--feeling', feeling)
  const item = cli('read').items[0]
  assert.deepEqual(item.feeling, ['闷', '有点酸', '期待'])
  assert.deepEqual(item.feelingNow, item.feeling)
})

test('MCP：感觉数组中的逗号属于词本身，字符串中的标点才分隔词', t => {
  for (const [feeling, expected] of [[['又甜,又苦'], ['又甜,又苦']], ['闷，酸、甜', ['闷', '酸', '甜']]]) {
    const { call, items } = mcp(t)
    const { id } = call('memory_write', { text: '回味', feeling }).structuredContent
    assert.equal(call('memory_revise', { id, thought: '再尝一次', feeling }).isError, false)
    const [item] = items()
    assert.deepEqual(item.feeling, expected)
    assert.deepEqual(item.feelingNow, expected)
  }
})

test('CLI：没给命令、拼错命令和提示词操作失败都以非零退出', t => {
  const data = tmp(t)
  for (const args of [[], ['wrte'], ['prompt', 'revert', '--version', '99'], ['prompt', 'set', '--text', ' ']]) {
    const r = run('memory-cli.mjs', [...args, '--data', data], data)
    assert.equal(JSON.parse(r.stdout).ok, false)
    assert.equal(r.status, 1, args.join(' '))
  }
})

test('CLI：开关冲突、布尔值写错时不删、不封、不写；相同值和裸开关能用', (t) => {
  const data = tmp(t)
  const cli = (...args) => run('memory-cli.mjs', ['--data=' + data, ...args], data)
  const { id } = JSON.parse(cli('write', '--text', '灯塔').stdout)
  for (const args of [
    ['purge', '--yes=true', '--yes', 'false'],
    ['purge', '--data', path.join(data, 'other'), '--yes=true'],
    ['seal', '--id', id, '--dry-run', 'true', '--dry-run=false'],
    ['write', '--text', '灯塔', '--text=隐私正文'],
    ['purge', '--yes='], ['purge', '--yes', '1'], ['purge', '--yes'], ['--yes', 'purge'], ['waking', '--peek=False']
  ]) {
    const r = cli(...args)
    assert.equal(r.status, 1, args[0])
    assert.match(JSON.parse(r.stdout).error, /（/)
    assert.doesNotMatch(r.stdout, /隐私正文/)
  }
  assert.equal(cli('seal', '--id', id, '--dry-run', '--dry-run=true').status, 0)
  assert.equal(cli('--dry-run', 'seal', '--id', id).status, 0)
  assert.equal(cli('purge', '--yes', 'false', '--yes=false').status, 0)
  assert.deepEqual(JSON.parse(cli('read').stdout).items.map((x) => x.id), [id])
  assert.equal(JSON.parse(cli('purge', '--yes=true').stdout).removed, 1, '清库要写明 true')
})

for (const [name, parse] of [['MCP', parseArgs], ['HTTP', (argv) => parseServeArgs(argv, { WHALE_SERVE_TOKEN: 'x'.repeat(40) })]]) {
  test(name + '：语言或路径不能吞掉写错的只读开关', (t) => {
    const data = tmp(t)
    for (const flag of ['readonly=true', '-readonly', '—readonly=true', '－－readonly', 'owner=true']) {
      assert.throws(() => parse(['--data', data, '--lang', flag]), /（/)
    }
    assert.throws(() => parse(['--data', data, '--lang', '--readonly=true']), /--lang/)
    assert.equal(parse(['--data', data, '--readonly=true']).readonly, true)
  })

  test(name + '：单横线起头的普通目录照旧当值', () => {
    assert.equal(parse(['--data', '-notes']).data, path.resolve('-notes'))
    assert.equal(parse(['--data=-readonly']).data, path.resolve('-readonly'))
  })
}

test('MCP：想象标记不能绕过抽屉校验，额外字段即使为 null 也不能丢弃', (t) => {
  const { call } = mcp(t, { owner: true, imagined: true })
  const { id } = call('memory_unsaid', { action: 'leave', text: '草稿' }).structuredContent
  for (const extra of [{ dryRun: true, imagining: null }, { imagined: true }, { imagining: null }]) {
    refused(call('memory_unsaid', { action: 'discard', id, ...extra }), /Unknown field/)
  }
  assert.equal(call('memory_unsaid', { action: 'list' }).structuredContent.items.length, 1)
})

test('MCP：空值、假值和数组都不是参数对象，不消耗醒来次数', (t) => {
  const { call, seed } = mcp(t)
  seed()
  for (const value of [false, 0, '', []]) refused(call('memory_waking', value), /must be an object/)
  assert.deepEqual(call('memory_chapters', null).structuredContent, call('memory_chapters', {}).structuredContent)   // 有的客户端没有参数时发 null
  assert.match(call('memory_waking', { peek: true }).structuredContent.block, /灯是谁点的/)
})

test('MCP：整数给成字符串或小数，抽屉不写', (t) => {
  const { call } = mcp(t, { owner: true, imagined: true })
  for (const limit of ['5', 1.5]) {
    refused(call('memory_imagined', { action: 'leave', text: '草稿', limit }), /integer/)
  }
  assert.deepEqual(call('memory_imagined', { action: 'list' }).structuredContent.items, [])
})
