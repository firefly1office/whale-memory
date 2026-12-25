// 统一入口 whale-memory（packages/core/bin/whale-memory.mjs）与仓库里的薄包装。
// 只在系统临时目录里造数据；子进程不继承 WHALE_DATA_DIR，工作目录也放在临时目录里，
// 这样哪条命令漏写了 --data 也只会落到临时目录，碰不到任何真实数据。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const BIN = path.join(root, 'packages/core/bin/whale-memory.mjs')
const IMPL_CLI = path.join(root, 'packages/core/bin/memory-cli.mjs')
const WRAP_CLI = path.join(root, 'adapters/cli/memory-cli.mjs')
const PKG_VERSION = JSON.parse(fs.readFileSync(path.join(root, 'packages/core/package.json'), 'utf8')).version

const { WHALE_DATA_DIR: _drop, ...baseEnv } = process.env
const ENV = { ...baseEnv, WHALE_LANG: 'zh' }

function tmp(t, prefix = 'whale-entry-') {
  const dir = tmpDir(prefix)
  t.after(() => safeRemove(dir))
  return dir
}

const run = (file, args, cwd) => spawnSync(process.execPath, [file, ...args], { cwd, env: ENV, encoding: 'utf8', timeout: 60000 })
const wm = (args, cwd) => run(BIN, args, cwd)
const json = (r) => JSON.parse(r.stdout)
const memDirOf = (data) => path.join(data, 'plugin-data', 'biomimetic-memory')

test('whale-memory --version / -v：打印包版本', (t) => {
  const cwd = tmp(t)
  for (const flag of ['--version', '-v']) {
    const r = wm([flag], cwd)
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.trim(), PKG_VERSION)
  }
})

test('whale-memory --help / 无参数：一页用法，写明两个 doctor 怎么分', (t) => {
  const cwd = tmp(t)
  const help = wm(['--help'], cwd)
  assert.equal(help.status, 0, help.stderr)
  for (const s of ['doctor <记忆目录>', '八项体检', 'selftest', 'backup', 'restore-check', 'resign-storage <记忆目录> [--write]', 'mcp', 'serve', 'cli <参数…>', '两个 doctor', '--version']) {
    assert.ok(help.stdout.includes(s), '用法里要有：' + s)
  }
  for (const args of [[], ['-h'], ['help']]) {
    const r = wm(args, cwd)
    assert.equal(r.status, 0)
    assert.equal(r.stdout, help.stdout, JSON.stringify(args) + ' 应当和 --help 一样')
  }
})

test('whale-memory write → recall → read：记忆命令原样交给记忆 CLI', (t) => {
  const data = tmp(t)
  const w = wm(['write', '--data', data, '--text', '读完灯塔那一章', '--feeling', '闷'], data)
  assert.equal(w.status, 0, w.stderr)
  const { ok, id } = json(w)
  assert.equal(ok, true)
  assert.match(id, /^exp_/)

  const recall = wm(['recall', '--data', data, '--query', '灯塔'], data)
  assert.equal(recall.status, 0, recall.stderr)
  assert.deepEqual(json(recall).items.map((x) => x.id), [id])

  // 位置无关照旧：--data 写在命令前面也行
  const read = wm(['--data', data, 'read'], data)
  assert.equal(read.status, 0, read.stderr)
  const items = json(read).items
  assert.equal(items.length, 1)
  assert.equal(items[0].text, '读完灯塔那一章')
  assert.deepEqual(items[0].feeling, ['闷'])
})

test('whale-memory doctor <记忆目录> --json：对那个目录做八项体检，和 tools/doctor.mjs 同一份报告', (t) => {
  const data = tmp(t)
  assert.equal(wm(['write', '--data', data, '--text', '体检前写一条'], data).status, 0)
  const mem = memDirOf(data)
  const r = wm(['doctor', mem, '--json'], data)
  assert.equal(r.status, 0, r.stderr)
  const report = json(r)
  assert.equal(report.version, 1)
  assert.equal(report.dir, path.resolve(mem))
  assert.equal(report.ok, true)
  assert.deepEqual(report.checks.map((c) => c.name), ['数据目录', '文件存在', '行数', '坏行', '封存一致性', '身份与升级诊断', '迁移状态', '文件分类'])

  const viaTool = run(path.join(root, 'tools/doctor.mjs'), [mem, '--json'], data)
  assert.equal(viaTool.status, 0, viaTool.stderr)
  const { at: _a, ...a } = report
  const { at: _b, ...b } = json(viaTool)
  assert.deepEqual(a, b, 'whale-memory doctor 与 node tools/doctor.mjs 的报告应当一致（at 除外）')

  // --data=<记忆目录> 的写法也认；人读版本带 ✓
  const human = wm(['doctor', '--data=' + mem], data)
  assert.equal(human.status, 0, human.stderr)
  assert.match(human.stdout, /^体检：/)
  assert.match(human.stdout, /全部通过/)
})

test('两个 doctor：doctor 必须给目录；能力自检是 selftest（= cli doctor = 记忆 CLI 的 doctor）', (t) => {
  const data = tmp(t)
  assert.equal(wm(['write', '--data', data, '--text', '自检前写一条'], data).status, 0)

  // 不给目录：不退回当前目录 / WHALE_DATA_DIR，直接说清楚、退出码 2，stdout 什么都不打
  const bare = wm(['doctor'], data)
  assert.equal(bare.status, 2)
  assert.equal(bare.stdout, '')
  assert.match(bare.stderr, /selftest/)
  const onlyJson = wm(['doctor', '--json'], data)
  assert.equal(onlyJson.status, 2)

  // 子命令写在后面不去猜（否则 --data x doctor 到底是哪一个 doctor 说不清）
  const misplaced = wm(['--data', data, 'doctor'], data)
  assert.equal(misplaced.status, 2)
  assert.equal(misplaced.stdout, '')
  assert.match(misplaced.stderr, /selftest/)

  // 能力自检：三种写法输出逐字一致
  const direct = run(WRAP_CLI, ['doctor', '--data', data], data)
  assert.equal(direct.status, 0, direct.stderr)
  const selftest = wm(['selftest', '--data', data], data)
  const viaCli = wm(['cli', 'doctor', '--data', data], data)
  assert.equal(selftest.status, 0, selftest.stderr)
  assert.equal(viaCli.status, 0, viaCli.stderr)
  assert.equal(selftest.stdout, direct.stdout)
  assert.equal(viaCli.stdout, direct.stdout)
  const names = json(selftest).checks.map((c) => c.name)
  assert.ok(names.includes('写入→读回（临时目录）') && names.includes('抽屉不外露（临时目录）'), names.join(' / '))
  assert.equal(json(selftest).ok, true)

  // doctor --help 走体检的用法，用法里写的是 whale-memory doctor；tools/doctor.mjs 的用法原样不变
  const help = wm(['doctor', '--help'], data)
  assert.equal(help.status, 0)
  assert.match(help.stdout, /whale-memory doctor <memory-dir>/)
  const toolHelp = run(path.join(root, 'tools/doctor.mjs'), ['--help'], data)
  assert.equal(toolHelp.status, 0)
  assert.match(toolHelp.stdout, /^用法：node tools\/doctor\.mjs <memory-dir> \[--json\]/)
})

test('未知情况：不认识的子命令、没给子命令、自己的用法错误都是退出码 2；记忆命令自己的错误码原样', (t) => {
  const data = tmp(t)
  for (const args of [['nope'], ['--data', data], ['wirte', '--text', 'x']]) {
    const r = wm(args, data)
    assert.equal(r.status, 2, JSON.stringify(args) + '：' + r.stdout + r.stderr)
    assert.equal(r.stdout, '', '用法错误只写 stderr')
    assert.match(r.stderr, /^whale-memory: /)
  }
  // 记忆 CLI 自己的错误：退出码 1，stdout 和直接跑记忆 CLI 一模一样
  const missing = wm(['write', '--data', data], data)
  const direct = run(WRAP_CLI, ['write', '--data', data], data)
  assert.equal(missing.status, 1)
  assert.equal(direct.status, 1)
  assert.equal(missing.stdout, direct.stdout)
  assert.equal(json(missing).ok, false)
  // cli 是逃生口：什么都不判断，原样交给记忆 CLI（记忆 CLI 对不认识的命令打 usage、退出码 0）
  const raw = wm(['cli', 'nope', '--data', data], data)
  const rawDirect = run(WRAP_CLI, ['nope', '--data', data], data)
  assert.equal(raw.status, rawDirect.status)
  assert.equal(raw.stdout, rawDirect.stdout)
  assert.ok(Array.isArray(json(raw).usage))
})

test('whale-memory backup / restore-check：走包里的实现，输出与退出码和 tools/ 下的一样', (t) => {
  const data = tmp(t)
  const out = tmp(t, 'whale-entry-bk-')
  assert.equal(wm(['write', '--data', data, '--text', '备份前写一条'], data).status, 0)
  const bk = wm(['backup', '--data', data, '--out', out, '--keep', '0'], data)
  assert.equal(bk.status, 0, bk.stderr)
  const made = json(bk)
  assert.equal(made.ok, true)
  assert.ok(fs.existsSync(path.join(made.dir, 'manifest.json')))

  const rc = wm(['restore-check', '--from', made.dir, '--data', data], data)
  assert.equal(rc.status, 0, rc.stdout)
  assert.equal(json(rc).verdict, '可恢复，且与原数据一致')
  const rcTool = run(path.join(root, 'tools/restore-check.mjs'), ['--from', made.dir, '--data', data], data)
  assert.equal(rcTool.status, 0)
  assert.equal(rc.stdout, rcTool.stdout)

  // 参数不对：和 tools/backup.mjs 一样打 { ok: false } 并退出码 1
  const bad = wm(['backup', '--data', data], data)
  const badTool = run(path.join(root, 'tools/backup.mjs'), ['--data', data], data)
  assert.equal(bad.status, 1)
  assert.equal(badTool.status, 1)
  assert.equal(bad.stdout, badTool.stdout)
  const noFrom = wm(['restore-check'], data)
  assert.equal(noFrom.status, 1)
  assert.equal(json(noFrom).verdict, '不可恢复')
})

test('whale-memory mcp：同 whale-memory-mcp（参数错退出码 2；握手能通）', async (t) => {
  const data = tmp(t)
  const bad = wm(['mcp', '--data', data, '--readonly'], data)
  const badDirect = run(path.join(root, 'packages/core/bin/whale-memory-mcp.mjs'), ['--data', data, '--readonly'], data)
  assert.equal(bad.status, 2)
  assert.equal(badDirect.status, 2)
  assert.equal(bad.stderr, badDirect.stderr)

  const child = spawn(process.execPath, [BIN, 'mcp', '--data', data], { cwd: data, env: ENV, stdio: ['pipe', 'pipe', 'pipe'] })
  const exited = new Promise((resolve) => child.once('exit', resolve))
  try {
    const reply = await new Promise((resolve, reject) => {
      let buf = ''
      const timer = setTimeout(() => reject(new Error('MCP 没有回应')), 30000)
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', (d) => {
        buf += d
        const i = buf.indexOf('\n')
        if (i >= 0) { clearTimeout(timer); resolve(JSON.parse(buf.slice(0, i))) }
      })
      child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '0' } } }) + '\n')
    })
    assert.equal(reply.id, 1)
    assert.equal(reply.result.serverInfo.name, 'whale-memory')
  } finally {
    // 先让子进程退出再清临时目录：Windows 上删不掉别的进程正当作工作目录的目录
    child.kill()
    await exited
  }
})

test('统一入口认的记忆命令和 memory-cli.mjs 的分支一一对应（doctor 除外，它叫 selftest）', async () => {
  const { MEMORY_COMMANDS, COMMANDS } = await import(pathToFileURL(BIN).href)
  const src = fs.readFileSync(IMPL_CLI, 'utf8')
  const branches = [...new Set([...src.matchAll(/cmd === '([a-z-]+)'/g)].map((m) => m[1]))].filter((c) => c !== 'doctor').sort()
  assert.deepEqual([...MEMORY_COMMANDS].sort(), branches)
  for (const own of ['doctor', 'selftest', 'backup', 'restore-check', 'resign-storage', 'mcp', 'serve', 'cli']) assert.equal(typeof COMMANDS[own], 'function', own)
  // 自己的子命令和记忆命令不能重名，否则就有一个永远走不到
  assert.deepEqual(MEMORY_COMMANDS.filter((c) => Object.hasOwn(COMMANDS, c)), [])
})

// ---------------------------------------------------------------- 薄包装

test('薄包装：adapters/cli/memory-cli.mjs 与 packages/core/bin/memory-cli.mjs 同参数输出、退出码一致', (t) => {
  const data = tmp(t)
  const w = run(IMPL_CLI, ['write', '--data', data, '--text', '一起读灯塔', '--thought', '他怕黑'], data)
  assert.equal(w.status, 0, w.stderr)
  const cases = [
    [],
    ['write', '--data', data],
    ['read', '--data', data],
    ['--data', data, 'read', '--limit', '0'],
    ['recall', '--data', data, '--query', '灯塔', '--limit', '0'],
    ['chapter', 'list', '--data', data],
    ['unsaid', 'list', '--data', data],
    ['unsaid', 'list', '--data', data, '--chat', 'group:1'],
    ['read', '--data', data, '--limit', '-1']
  ]
  for (const args of cases) {
    const a = run(WRAP_CLI, args, data)
    const b = run(IMPL_CLI, args, data)
    assert.equal(a.status, b.status, JSON.stringify(args))
    assert.equal(a.stdout, b.stdout, JSON.stringify(args))
    assert.equal(a.stderr, b.stderr, JSON.stringify(args))
    // 统一入口转交的也一样（无参数那条在统一入口是 --help，用 cli 对照）
    const c = wm(args.length ? args : ['cli'], data)
    assert.equal(c.status, b.status, 'whale-memory ' + JSON.stringify(args))
    assert.equal(c.stdout, b.stdout, 'whale-memory ' + JSON.stringify(args))
  }
})

test('薄包装：tools/doctor.mjs、backup.mjs、restore-check.mjs、resign-storage.mjs 的导出就是包里那一份', async () => {
  const pairs = [
    ['tools/doctor.mjs', 'packages/core/lib/ops/doctor.js', ['VERSION', 'RECORDS_FILE', 'FILES', 'runDoctor', 'renderReport', 'main', 'CATEGORIES', 'CATEGORY_LABELS', 'KNOWN_FILES', 'classifyName', 'classifyEntry', 'inventory']],
    ['tools/backup.mjs', 'packages/core/lib/ops/backup.js', ['backup', 'main']],
    ['tools/restore-check.mjs', 'packages/core/lib/ops/restore-check.js', ['restoreCheck', 'main']],
    ['tools/resign-storage.mjs', 'packages/core/lib/ops/resign-storage.js', ['resignStorage', 'main']]
  ]
  for (const [wrapper, impl, names] of pairs) {
    const w = await import(pathToFileURL(path.join(root, wrapper)).href)
    const m = await import(pathToFileURL(path.join(root, impl)).href)
    assert.deepEqual(Object.keys(w).sort(), [...names].sort(), wrapper + ' 的导出')
    assert.deepEqual(Object.keys(m).sort(), [...names].sort(), impl + ' 的导出')
    for (const n of names) assert.equal(w[n], m[n], wrapper + ' 的 ' + n + ' 应当就是 ' + impl + ' 的')
  }
  const { VERSION, RECORDS_FILE, FILES } = await import(pathToFileURL(path.join(root, 'tools/doctor.mjs')).href)
  assert.equal(VERSION, 1)
  assert.equal(RECORDS_FILE, 'self-experience.jsonl')
  assert.equal(FILES.length, 7)
})

test('--data 写了却是空的：各个入口都报错，不悄悄换成默认目录里的库', async (t) => {
  // 工作目录里放一个默认位置的库：以前空值就落到它身上
  const cwd = tmp(t)
  assert.equal(wm(['write', '--data', path.join(cwd, 'data'), '--text', '默认库里原有的一条'], cwd).status, 0)
  const lines = () => fs.readFileSync(path.join(memDirOf(path.join(cwd, 'data')), 'self-experience.jsonl'), 'utf8').trim().split('\n').length
  for (const blank of [['--data', ''], ['--data='], ['--data', '  ']]) {
    // purge 只跑默认的「只列不删」
    for (const args of [['write', ...blank, '--text', '本该进另一个库的一条'], ['purge', ...blank], ['read', ...blank]]) {
      const r = wm(args, cwd)
      assert.equal(r.status, 1, JSON.stringify(args) + '：' + r.stdout)
      assert.equal(json(r).ok, false)
      assert.match(json(r).error, /--data is empty.*（--data 是空的/)
      assert.equal(json(r).targets, undefined, '不能把默认库列成要删的目标')
    }
    assert.equal(lines(), 1, '没有写进默认库')
  }
  const { parseArgs } = await import('../packages/core/bin/whale-memory-mcp.mjs')
  const { parseServeArgs } = await import('../packages/core/bin/whale-memory-serve.mjs')
  // 漏了值（--data 后面直接是下一个开关）和空值一样
  for (const argv of [['--data', ''], ['--data='], ['--data', '--readonly', 'true']]) {
    assert.throws(() => parseArgs(argv, path.join(cwd, 'data')), /--data is empty/)
    assert.throws(() => parseServeArgs(argv, { WHALE_SERVE_TOKEN: 'x'.repeat(32) }), /--data is empty/)
  }
  // 整个不写 --data，照旧用默认位置
  assert.equal(json(wm(['read'], cwd)).items.length, 1)
  assert.equal(parseArgs([], path.join(cwd, 'data')).data, path.join(cwd, 'data'))
})
