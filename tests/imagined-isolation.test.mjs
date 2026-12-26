// 想象的抽屉（0.40）：「展示和抽取」那一类读路径一律不打开抽屉文件，抽屉里的话也不出现在它们的输出里。
//
// 三种证明一起用（设计稿 v1.2 第十节 T6–T8）：
//   · 监视实际打开：每个被测进程都用 --import 装上 fixtures/imagined-open-monitor.mjs，打开抽屉文件就记一笔。
//     先在同一类进程里让 owner 打开一次抽屉（阳性对照），监视记到了，才信它说的「没打开」。
//   · 金丝雀：抽屉里放一句带独特记号的话；各入口的输出、送进本地模型桩和向量的输入里都不许出现这个记号。
//   · 静态扫描：库代码、命令行、适配器、工具脚本里，提到抽屉文件或引用抽屉模块的只许是允许名单里的文件。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import http from 'node:http'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import * as exp from '../packages/core/lib/self-experience.js'
import * as imagined from '../packages/core/lib/imagined.js'
import { safeRemove, tmpDir } from './_safety.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
// --import 要的是 URL：Windows 上的绝对路径会被当成协议「d:」
const MONITOR = pathToFileURL(path.join(root, 'tests/fixtures/imagined-open-monitor.mjs')).href
const BATTERY = path.join(root, 'tests/fixtures/imagined-battery.mjs')
const CLI = path.join(root, 'packages/core/bin/memory-cli.mjs')
const MCP = path.join(root, 'packages/core/bin/mcp.mjs')
const OWNER = 'local:owner'
const TOKEN = '金丝雀七号'
const CANARY = '想象金丝雀七号：等春天和他坐船去北岬看海'

function seed(t) {
  const data = tmpDir('whale-imagined-iso-')
  t.after(() => safeRemove(data))
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  for (const text of ['和他去了海边散步，风很大', '整理了书架，把旧船票夹进书里', '晚上吃了面条，看了会儿书']) exp.addExperience(mem, { text })
  // 先垫一批想象（超过 indexBytes），写下金丝雀那次读了整份抽屉，就存下了索引：
  // 后面各入口跑的时候，抽屉文件和索引文件都在，两个都要盯着
  const filler = Array.from({ length: 1200 }, (_, i) => JSON.stringify({ id: 'imag_fill' + i.toString(36), at: '2026-12-01T10:00:00.000Z', day: '2026-12-01', imagined: true, act: 'leave', imagining: { text: '垫底的想象 ' + i + ' ' + 'z'.repeat(900) } }))
  fs.writeFileSync(imagined.eventsFile(mem), filler.join('\n') + '\n')
  const left = imagined.leaveImagined(mem, { chatKey: OWNER, text: CANARY })
  assert.equal(left.ok, true)
  assert.ok(fs.existsSync(imagined.indexFile(mem)), '夹具要带着索引')
  return { data, mem, log: path.join(data, 'open.log') }
}

// 监视日志里每个阶段记了几次；「阶段:events」「阶段:index」分开再数一遍
function phases(log) {
  const counts = {}
  if (!fs.existsSync(log)) return counts
  for (const line of fs.readFileSync(log, 'utf8').split('\n')) {
    if (!line.trim()) continue
    const [phase, , , kind] = line.split('\t')
    counts[phase] = (counts[phase] || 0) + 1
    if (kind) counts[phase + ':' + kind] = (counts[phase + ':' + kind] || 0) + 1
  }
  return counts
}
// 阳性对照：抽屉本身和索引都要记到，才信后面说的「没打开」
function bothSeen(seen, phase) {
  assert.ok((seen[phase + ':events'] || 0) >= 1, '监视没记到阳性对照（抽屉文件），这次测试作废：' + JSON.stringify(seen))
  assert.ok((seen[phase + ':index'] || 0) >= 1, '监视没记到阳性对照（索引文件），这次测试作废：' + JSON.stringify(seen))
}

// 监视器自检：阳性对照原来只走了 readFileSync 一种读法。这里用每种读法各读一次，
// 每种都必须记到，才说明这些钩子真的装上了——后面「没打开」的结论才站得住。
test('T6 监视器自检：每一种读法、换大小写、拷走，都记得到', (t) => {
  const { mem, log } = seed(t)
  const scratch = path.join(path.dirname(log), '临时 副本 🚲 e\u0301')
  fs.mkdirSync(scratch)
  const r = spawnSync(process.execPath, ['--import', MONITOR, path.join(root, 'tests/fixtures/imagined-monitor-selftest.mjs'), imagined.eventsFile(mem), scratch],
    { encoding: 'utf8', env: { ...process.env, WHALE_OPEN_LOG: log } })
  assert.equal(r.status, 0, r.stderr)
  assert.deepEqual(fs.readFileSync(path.join(scratch, 'copy-3.bin')), fs.readFileSync(imagined.eventsFile(mem)))
  const seen = phases(log)
  const expected = ['readFileSync', 'openSync', 'upperCase', 'promises.readFile', 'promises.open', 'createReadStream', 'copyFileSync', 'promises.copyFile', 'cpSync']
  if (JSON.parse(r.stdout).openAsBlob) expected.push('openAsBlob')
  for (const how of expected) assert.ok((seen['self:' + how] || 0) >= 1, '监视器没记到这种读法：' + how + ' ' + JSON.stringify(seen))
})

// 本地模型桩：聊天补全回「都不相关」，向量回同一个向量；记下每个请求体
async function stub(t) {
  const bodies = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', (d) => { body += d })
    req.on('end', () => {
      bodies.push(body)
      res.setHeader('content-type', 'application/json')
      if (req.url.endsWith('/v1/embeddings')) {
        const input = JSON.parse(body || '{}').input || []
        res.end(JSON.stringify({ data: input.map((_, index) => ({ index, embedding: [1] })) }))
      } else {
        res.end(JSON.stringify({ choices: [{ message: { content: '0' }, logprobs: { content: [{ logprob: 0 }] } }] }))
      }
    })
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  return { port: server.address().port, bodies }
}

test('T6/T7 库内入口：读路径一次都不打开抽屉，输出和送给模型的输入里没有金丝雀；阳性对照记得到', (t) => {
  const { mem, log } = seed(t)
  const r = spawnSync(process.execPath, ['--import', MONITOR, BATTERY, mem], { encoding: 'utf8', env: { ...process.env, WHALE_OPEN_LOG: log } })
  assert.equal(r.status, 0, r.stderr)
  const out = JSON.parse(r.stdout)
  // 先确认每个入口真的跑到了
  for (const [name, ok] of Object.entries(out.ran)) assert.equal(ok, true, name + '：' + ok)
  assert.ok(Object.keys(out.ran).length >= 20, '入口数不对：' + Object.keys(out.ran).length)
  assert.ok(out.judge.length > 0, '本地模型桩一次都没被调用：模型那条路没跑到')
  assert.ok(out.embedded.length > 0, '向量一次都没算：向量那条路没跑到')
  // 阳性对照：同一个进程里 owner 打开抽屉，监视必须记到，打开的结果里必须有金丝雀
  const seen = phases(log)
  bothSeen(seen, 'control')
  assert.ok(out.control.includes(TOKEN))
  // 再信它说的「没打开」
  assert.equal(seen.battery || 0, 0, '读路径打开了抽屉文件：' + JSON.stringify(seen))
  assert.ok(!out.output.includes(TOKEN), '读路径的输出里出现了抽屉里的话')
  assert.ok(!out.judge.some((b) => b.includes(TOKEN)), '抽屉里的话被送进了本地模型')
  assert.ok(!out.embedded.some((s) => s.includes(TOKEN)), '抽屉里的话被拿去算了向量')
})

test('T6/T7 命令行：读命令都不打开抽屉、不吐金丝雀；owner 打开时监视记得到', (t) => {
  const { data, log } = seed(t)
  const run = (phase, args) => spawnSync(process.execPath, ['--import', MONITOR, CLI, ...args, '--data', data],
    { encoding: 'utf8', env: { ...process.env, WHALE_OPEN_LOG: log, WHALE_OPEN_PHASE: phase } })
  const battery = [
    ['read', '--limit', '50'], ['book'], ['recap', '--days', '366'], ['memory', '--query', '北岬 看海', '--limit', '10'],
    ['waking', '--peek', 'true'], ['recall', '--query', '北岬', '--mode', 'loose'], ['recall', '--query', '等春天坐船去北岬看海', '--mode', 'loose'],
    ['detail', '--query', '北岬'], ['changed'], ['unsaid', 'list', '--chat', OWNER]
  ]
  for (const args of battery) {
    const r = run('cli-battery', args)
    assert.equal(r.status, 0, args.join(' ') + '：' + r.stderr + r.stdout)
    assert.ok(!r.stdout.includes(TOKEN), args.join(' ') + ' 吐出了抽屉里的话')
  }
  const control = run('cli-control', ['imagined', 'list', '--chat', OWNER])
  assert.equal(control.status, 0, control.stderr)
  assert.ok(control.stdout.includes(TOKEN))
  const seen = phases(log)
  bothSeen(seen, 'cli-control')
  assert.equal(seen['cli-battery'] || 0, 0, '读命令打开了抽屉文件：' + JSON.stringify(seen))
})

// 起一个 MCP 子进程，按顺序发请求，收齐回复
async function mcpSession({ data, log, phase, port }, calls) {
  const env = { ...process.env, WHALE_OPEN_LOG: log, WHALE_OPEN_PHASE: phase, THEN_LATER_LOCAL_RECALL_PORT: String(port), THEN_LATER_EMBED_PORT: String(port), THEN_LATER_EMBED_MODEL: 'stub' }
  const child = spawn(process.execPath, ['--import', MONITOR, MCP, '--data', data, '--owner', 'true', '--imagined', 'true'], { env, stdio: ['pipe', 'pipe', 'pipe'] })
  let stderr = ''
  child.stderr.on('data', (d) => { stderr += d })
  const pending = new Map()
  let buf = ''
  let id = 0
  child.stdout.setEncoding('utf8')
  child.stdout.on('data', (d) => {
    buf += d
    let i
    while ((i = buf.indexOf('\n')) >= 0) {
      const msg = JSON.parse(buf.slice(0, i))
      buf = buf.slice(i + 1)
      pending.get(msg.id)?.(msg)
      pending.delete(msg.id)
    }
  })
  // 子进程退出（比如启动失败）时，还没回的请求一律失败，不能让测试挂住；每个请求另有超时
  let exited = null
  child.on('exit', (code) => {
    exited = code
    for (const [, settle] of pending) settle({ error: { message: 'MCP 子进程退出了：' + code } })
    pending.clear()
  })
  const req = (method, params) => new Promise((resolve) => {
    if (exited !== null) return resolve({ error: { message: 'MCP 子进程已经退出：' + exited } })
    const n = ++id
    const timer = setTimeout(() => { pending.delete(n); resolve({ error: { message: '请求超时：' + method } }) }, 60000)
    pending.set(n, (msg) => { clearTimeout(timer); resolve(msg) })
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: n, method, params }) + '\n')
  })
  try {
    const init = await req('initialize', { protocolVersion: '2025-06-18' })
    assert.ok(init.result, 'MCP 没起来：' + JSON.stringify(init.error) + '\n' + stderr)
    return await calls(req)
  } finally {
    child.kill()
  }
}

test('T6/T7 MCP（--owner true --imagined true）：除抽屉工具外的每个工具都不打开抽屉、不吐金丝雀；本地模型桩收不到它', async (t) => {
  const { data, mem, log } = seed(t)
  const model = await stub(t)
  const ids = exp.loadAll(mem).map((r) => r.id)
  const args = {
    memory_detail: [{ query: '北岬' }],
    memory_recall: [{ query: '北岬', mode: 'loose' }, { query: '等春天坐船去北岬看海', ranker: 'hybrid' }, { query: '北岬', ranker: 'verified' }],
    memory_read: [{ limit: 50 }, { id: ids[0] }],
    memory_recap: [{ days: 366 }],
    memory_chapters: [{}],
    memory_book: [{}],
    memory_waking: [{ peek: true }],
    memory_write: [{ text: '下午去书店转了转' }],
    memory_revise: [{ id: ids[0], thought: '后来想想那天挺好' }],
    memory_unfinished: [{ id: ids[1], state: 'done' }],
    memory_seal: [{ id: ids[2], sealed: true, dryRun: true }],
    memory_link: [{ from: ids[0], to: ids[1], reason: '都和船有关' }],
    memory_chapter: [{ action: 'open', name: '冬天', from: '2026-12-01' }],
    memory_unsaid: [{ action: 'list' }],
    memory_recall_local: [{ query: '北岬' }],
    memory_recall_dual: [{ query: '北岬看海' }],
    memory_search: [{ query: '北岬' }, { query: '等春天坐船去北岬看海', limit: 20, maxChars: 32000 }],
    memory_attention: [{ turn: 1, trigger: 'message', text: '还记得北岬吗' }, { turn: 2, trigger: 'wake' }]
  }
  const results = await mcpSession({ data, log, phase: 'mcp-battery', port: model.port }, async (req) => {
    const names = (await req('tools/list')).result.tools.map((x) => x.name)
    assert.ok(names.includes('memory_imagined'), '抽屉工具没注册：阳性条件不成立')
    assert.ok(names.includes('memory_attention'), '宿主回合钩子没注册：这一路没测到')
    const out = []
    for (const name of names) {
      if (name === 'memory_imagined') continue
      assert.ok(args[name], '新工具没有测试参数，请补上：' + name)
      for (const a of args[name]) {
        const msg = await req('tools/call', { name, arguments: a })
        assert.ok(msg.result, name + ' 协议层报错：' + JSON.stringify(msg.error))
        out.push({ name, text: JSON.stringify(msg.result) })
      }
    }
    return out
  })
  for (const r of results) assert.ok(!r.text.includes(TOKEN), r.name + ' 吐出了抽屉里的话')
  assert.ok(model.bodies.length > 0, '本地模型桩一次都没被调用：模型那条路没跑到')
  assert.ok(!model.bodies.some((b) => b.includes(TOKEN)), '抽屉里的话被送进了本地模型')

  const control = await mcpSession({ data, log, phase: 'mcp-control', port: model.port }, async (req) =>
    JSON.stringify((await req('tools/call', { name: 'memory_imagined', arguments: { action: 'list' } })).result))
  assert.ok(control.includes(TOKEN))
  const seen = phases(log)
  bothSeen(seen, 'mcp-control')
  assert.equal(seen['mcp-battery'] || 0, 0, 'MCP 的其它工具打开了抽屉文件：' + JSON.stringify(seen))
})

// 允许提到抽屉文件或引用抽屉模块的文件。名单里的每一个都必须真的提到——引用删了，名单也要跟着删。
const ALLOWED = [
  'packages/core/lib/imagined.js', // 抽屉本身
  'packages/core/lib/storage-files.js', // 只登记名字和类别
  'packages/core/lib/ops/doctor.js', // 体检：坏行个数
  'packages/core/lib/ops/damage.js', // 恢复演练、备份打完那一眼：坏行个数、坏字节在第几行
  'packages/core/bin/mcp.mjs', // memory_imagined
  'packages/core/bin/memory-cli.mjs', // imagined 子命令、能力自检
  'packages/core/index.js',
  'packages/core/index.d.ts',
  'tools/whale-eval.mjs', // 泄漏面评测的金丝雀
  'tools/ops-drill.mjs' // 备份恢复演练
]
const MENTION = /imagined-events|imagined-index|['"/]imagined\.js['"]/

test('T8 静态：提到抽屉文件或引用抽屉模块的，只许是允许名单里的文件', () => {
  const scan = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
      const rel = dir + '/' + entry.name
      if (entry.isDirectory()) { if (entry.name !== 'node_modules') walk(rel) } else if (/\.(?:m?js|d\.ts|cjs|py)$/.test(entry.name)) scan.push(rel)
    }
  }
  for (const dir of ['packages/core/lib', 'packages/core/bin', 'adapters', 'tools']) walk(dir)
  scan.push('packages/core/index.js', 'packages/core/index.d.ts')
  const mentioning = scan.filter((rel) => MENTION.test(fs.readFileSync(path.join(root, rel), 'utf8')))
  assert.deepEqual(mentioning.filter((rel) => !ALLOWED.includes(rel)), [], '名单外的文件碰了抽屉')
  assert.deepEqual(ALLOWED.filter((rel) => !mentioning.includes(rel)), [], '名单里的文件已经不提抽屉了，名单也要删掉它')
})
