// 这个库以前叫 whale-memory。以前设过的环境变量、存过的目录、写在配置里的文件路径，升级以后都要照样能用。
// 新名字怎么用，别的测试管；这里只管旧名字，和新旧碰到一起的时候。
// 只用临时目录；子进程的主目录也指到临时目录，碰不到这台机器真的 ~/.then-later 和 ~/.whale-memory。
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { envName, readEnv } from '../packages/core/lib/env.js'
import { buildIndex } from '../packages/core/lib/hybrid-recall.js'
import { buildIndex as buildSearchIndex } from '../packages/core/lib/search-tokens.js'
import { recallLocal } from '../packages/core/lib/local-recall.js'
import { modelHeaders } from '../packages/core/lib/model-auth.js'
import { addExperience } from '../packages/core/lib/self-experience.js'
import { meaningNote, parseArgs } from '../packages/core/bin/mcp.mjs'
import { resolveToken } from '../packages/core/bin/mcp-http.mjs'
import { loadToken, parseServeArgs } from '../packages/core/bin/serve.mjs'
import { main as evalE2e } from '../tools/eval-e2e.mjs'
import { safeRemove, tmpDir } from './_safety.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const bin = (name) => path.join(root, 'packages', 'core', 'bin', name)
const tool = (name) => path.join(root, 'tools', name)
const OURS = /^(?:THEN_LATER|WHALE)_/i
const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !OURS.test(name)))

function tmp(t) {
  const dir = fs.realpathSync.native(tmpDir('old-names-')) // Windows 上临时目录可能是短名，先换成全名，后面好比
  t.after(() => safeRemove(dir))
  return dir
}

// 起一个子进程：不带外面设过的新旧变量，主目录在 base/home，工作目录在 base/cwd
function run(base, args, { env = {}, input = '' } = {}) {
  const [home, cwd] = [path.join(base, 'home'), path.join(base, 'cwd')]
  for (const dir of [home, cwd]) fs.mkdirSync(dir, { recursive: true })
  const r = spawnSync(process.execPath, args, { cwd, input, encoding: 'utf8', timeout: 60000, env: { ...clean, HOME: home, USERPROFILE: home, THEN_LATER_LANG: 'zh', ...env } })
  return { status: r.status, out: r.stdout, err: r.stderr, said: r.stdout + r.stderr }
}

// 一个目录里每个文件的指纹，空文件夹也记上
function snapshot(dir) {
  const seen = {}
  const walk = (at) => {
    for (const entry of fs.readdirSync(at, { withFileTypes: true })) {
      const full = path.join(at, entry.name), name = path.relative(dir, full).replaceAll('\\', '/')
      if (entry.isDirectory()) { seen[name + '/'] = 'dir'; walk(full) } else seen[name] = crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex')
    }
  }
  if (fs.existsSync(dir)) walk(dir)
  return seen
}

// 这个进程里的变量换成 env，用完还原
function withEnv(env, read) {
  const saved = Object.fromEntries(Object.entries(process.env).filter(([name]) => OURS.test(name)))
  const clear = () => { for (const name of Object.keys(process.env)) if (OURS.test(name)) delete process.env[name] }
  const restore = () => { clear(); Object.assign(process.env, saved) }
  clear(); Object.assign(process.env, env)
  let out
  try { out = read() } catch (e) { restore(); throw e }
  if (typeof out?.then === 'function') return out.finally(restore)
  restore()
  return out
}

test('读一个环境变量：新名字设了、不是空的就用它，不然用旧的', () => {
  assert.equal(readEnv('X', {}), undefined)
  assert.equal(readEnv('X', { WHALE_X: '旧' }), '旧')
  assert.equal(readEnv('X', { THEN_LATER_X: '新' }), '新')
  assert.equal(readEnv('X', { THEN_LATER_X: '新', WHALE_X: '旧' }), '新')
  for (const empty of ['', '  ']) assert.equal(readEnv('X', { THEN_LATER_X: empty, WHALE_X: '旧' }), '旧')
  assert.equal(readEnv('X', { THEN_LATER_X: '0', WHALE_X: '9' }), '0', '0 不是空的')
  // 报错的时候说的是真起作用的那个名字
  assert.deepEqual([{}, { WHALE_X: '旧' }, { THEN_LATER_X: '新', WHALE_X: '旧' }].map((env) => envName('X', env)), ['THEN_LATER_X', 'WHALE_X', 'THEN_LATER_X'])
})

test('程序里没有绕过 readEnv 直接读的地方', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
  const files = [...walk(path.join(root, 'packages/core')), ...walk(path.join(root, 'packages/mcp')), ...walk(path.join(root, 'tools')), ...walk(path.join(root, 'examples/reference-host'))]
    .filter((file) => /\.m?js$/.test(file) && !file.endsWith(path.join('lib', 'env.js')) && !file.includes('node_modules'))
  assert.ok(files.length > 150, '没扫到文件，这条就是白测')
  const found = files.flatMap((file) => fs.readFileSync(file, 'utf8').split('\n').map((line, i) => [path.relative(root, file).replaceAll('\\', '/') + ':' + (i + 1), line]))
    .filter(([, line]) => /env(?:\.|\?\.|\[['"`])(?:THEN_LATER|WHALE)_/.test(line) && !/^\s*(?:process\.)?env\.\w+ = /.test(line)) // 自己设一个，不是读
    .filter(([, line]) => !line.includes('WHALE_CANARY_LOG')) // 自查脚本传给自己的子进程，不是给人设的
  assert.deepEqual(found, [])
})

test('以前的环境变量，一个个都还认：只设旧的、只设新的、都设、新的是空的', async (t) => {
  const dir = path.join(tmp(t), 'mem')
  addExperience(dir, { text: '下雨天把伞借给了楼下的面包师' })
  // 问一次本机模型，看它带的模型名。请求在这里拦下，不出这个进程
  const askedModel = async () => {
    let asked
    const real = globalThis.fetch
    globalThis.fetch = async (_, options) => { asked = JSON.parse(options.body).model; throw new Error('到这儿就够了') }
    try { await recallLocal(dir, '伞借给了楼下的谁', { port: 9 }).catch(() => {}) } finally { globalThis.fetch = real }
    return asked
  }
  // 同一段话切两遍词，看切了几次：2 = 没留着（设成 0），1 = 留着了
  const cuts = (build, text) => {
    const lower = String.prototype.toLowerCase
    let n = 0
    String.prototype.toLowerCase = function () { if (String(this).startsWith(text)) n += 1; return lower.call(this) }
    try { build([]); build([text]); const first = n; build([text]); return n === first ? '20' : '0' } finally { String.prototype.toLowerCase = lower }
  }
  let probe = 0
  const port = { WHALE_LOCAL_RECALL_PORT: '7001' }
  const A = 'a'.repeat(32), B = 'b'.repeat(32)
  const table = { // 名字: [甲, 乙, 读出来的是什么, 还要另外设的]
    DATA_DIR: [path.resolve('甲'), null, () => parseArgs([]).data],
    LANG: ['en', 'zh', () => parseArgs(['--data', 'x']).lang],
    MCP_TOKEN: ['token-a', 'token-b', () => resolveToken(path.join(dir, 'data'), '').token],
    SERVE_TOKEN: [A, B, () => (parseServeArgs(['--data', 'x']), loadToken().token)],
    LOCAL_RECALL_PORT: ['7001', '7002', () => String([7001, 7002].find((p) => modelHeaders(p).Authorization)), { WHALE_LOCAL_RECALL_TOKEN: A }],
    LOCAL_RECALL_TOKEN: [A, B, () => modelHeaders(7001).Authorization?.slice('Bearer '.length), port],
    LOCAL_RECALL_MODEL: ['model-a', 'model-b', askedModel],
    EMBED_PORT: ['7003', '7004', () => /127\.0\.0\.1:(\d+)/.exec(meaningNote())?.[1], { WHALE_EMBED_MODEL: 'm' }],
    EMBED_MODEL: ['embed-a', 'embed-b', () => /，(embed-\w+)）/.exec(meaningNote())?.[1], { WHALE_EMBED_PORT: '7003' }],
    TOKEN_CACHE_MAX: ['0', '20', () => cuts(buildIndex, 'cutprobe' + (probe += 1))],
    'TOKEN_CACHE_MAX（主动查询）': ['0', '20', () => cuts(buildSearchIndex, 'cutprobe' + (probe += 1))]
  }
  for (const [label, [a, b, read, also = {}]] of Object.entries(table)) {
    const name = label.replace(/（.*/, ''), NOW = 'THEN_LATER_' + name, BEFORE = 'WHALE_' + name
    assert.notEqual(await withEnv(also, () => { try { return read() } catch { return undefined } }), a, label + '：什么都没设就已经是这个值，等于没测')
    assert.equal(await withEnv({ ...also, [BEFORE]: a }, read), a, BEFORE)
    assert.equal(await withEnv({ ...also, [NOW]: a }, read), a, NOW)
    for (const empty of ['', '  ']) assert.equal(await withEnv({ ...also, [NOW]: empty, [BEFORE]: a }, read), a, NOW + ' 是空的')
    if (b) assert.equal(await withEnv({ ...also, [NOW]: a, [BEFORE]: b }, read), a, '两个都设了')
  }
})

test('以前的环境变量，端到端评测那几个也还认', async (t) => {
  const args = ['run', '--dataset=longmemeval', '--data=没有这个文件', '--materials=没有这个文件', '--out=x', '--name=x', '--repeat=1']
  const refused = async (env) => { try { await evalE2e(args, env, { log: () => {} }) } catch (e) { return e.message } }
  const key = { WHALE_E2E_API_KEY: 'k' }, price = { WHALE_E2E_PRICE_INPUT: '1', WHALE_E2E_PRICE_OUTPUT: '1' }
  assert.match(await refused({}), /没有密钥/)
  assert.match(await refused(key), /真跑要给单价/)
  assert.match(await refused({ ...key, WHALE_E2E_PRICE_INPUT: '1' }), /单价要同时给/)
  assert.match(await refused({ ...key, ...price, WHALE_E2E_PRICE_CACHED_INPUT: '贵' }), /price-cached-input/)
  assert.match(await refused({ ...key, ...price, WHALE_E2E_THINKING: '想' }), /--thinking 只能是/)
  // 发给谁、用哪两个模型、带什么密钥：真跑一题，请求在这里拦下
  const dir = tmp(t), file = (name) => path.join(dir, name), at = ['--dataset=longmemeval', '--data=' + file('q.jsonl')]
  fs.writeFileSync(file('q.jsonl'), JSON.stringify({ question_id: 'lamp', question_type: 'single-session-user', question: 'What color is the lamp?', answer: 'green', question_date: '2024/03/10 (Sun) 09:00',
    haystack_session_ids: ['answer_1'], haystack_dates: ['2024/03/01 (Fri) 10:00'], haystack_sessions: [[{ role: 'user', content: 'I painted the lamp green.' }]], answer_session_ids: ['answer_1'] }) + '\n')
  await evalE2e(['materials', ...at, '--arm=bm25', '--out=' + file('m.jsonl')], {}, { log: () => {} })
  const asked = []
  const fetchImpl = async (url, { headers, body }) => {
    const { model } = JSON.parse(body)
    asked.push([String(url), model, new Headers(headers).get('authorization')])
    return new Response(JSON.stringify({ model, choices: [{ message: { content: 'yes' }, finish_reason: 'stop' }], usage: { prompt_tokens: 1, completion_tokens: 1 } }))
  }
  const env = { ...key, ...price, WHALE_E2E_BASE_URL: 'http://127.0.0.1:9/v1', WHALE_E2E_ANSWER_MODEL: 'answers', WHALE_E2E_JUDGE_MODEL: 'judges' }
  assert.equal(await evalE2e(['run', ...at, '--materials=' + file('m.jsonl'), '--out=' + file('out'), '--name=x', '--repeat=1'], env, { log: () => {}, fetchImpl }), 0)
  assert.deepEqual(asked, ['answers', 'judges'].map((model) => ['http://127.0.0.1:9/v1/chat/completions', model, 'Bearer k']))
  const r = spawnSync(process.execPath, [tool('eval-dual-recall.mjs')], { encoding: 'utf8', env: { ...clean, WHALE_EVAL_WORKERS: '9' } })
  assert.match(r.stderr, /choose 1 to 4 evaluation workers/)
})

// 读得到「数据目录」这个变量的每一个程序
const PROGRAMS = {
  'then-later read': [bin('cli.mjs'), 'read'],
  'then-later backup': [bin('cli.mjs'), 'backup', '--out', '../包'],
  'then-later-mcp': [bin('mcp.mjs')],
  'then-later-serve': [bin('serve.mjs'), '--token-file', '../token'],
  'tools/doctor.mjs': [tool('doctor.mjs')],
  'tools/metrics.mjs': [tool('metrics.mjs')],
  'tools/star-map.mjs': [tool('star-map.mjs')],
  'tools/migrate-later-events.mjs': [tool('migrate-later-events.mjs')],
  'tools/migrate-recall-events.mjs': [tool('migrate-recall-events.mjs')]
}

test('新旧两个名字指着两个目录：每个程序都停下来说清楚，两边一个字节不动', (t) => {
  const base = tmp(t)
  const [a, b] = ['甲', '乙'].map((name) => path.join(base, name))
  for (const dir of [a, b]) addExperience(path.join(dir, 'plugin-data', 'biomimetic-memory'), { text: '在' + path.basename(dir) + '写下的' })
  const env = { THEN_LATER_DATA_DIR: a, WHALE_DATA_DIR: b }
  run(base, ['-e', '0'])
  const before = snapshot(base)
  for (const [name, args] of Object.entries(PROGRAMS)) {
    const r = run(base, args, { env })
    assert.notEqual(r.status, 0, name + ' 没有停下来\n' + r.said)
    assert.match(r.said, /THEN_LATER_DATA_DIR/, name); assert.match(r.said, /WHALE_DATA_DIR/, name)
    for (const dir of [a, b]) assert.ok(r.said.includes(dir) || r.said.includes(JSON.stringify(dir).slice(1, -1)), name + ' 要说出两个目录各是哪里\n' + r.said)
    assert.doesNotMatch(r.said, /\n\s+at .*:\d+:\d+/, name + ' 给人看的是一句话，不是报错堆栈')
    assert.deepEqual(snapshot(base), before, name + ' 动了文件')
  }
  // 明写了目录的照写的来，不问变量
  for (const [dir, text] of [[a, '在甲写下的'], [b, '在乙写下的']]) assert.equal(JSON.parse(run(base, [bin('cli.mjs'), 'read', '--data', dir], { env }).out).items[0].text, text)
  const mcp = run(base, [bin('mcp.mjs'), '--data', b], { env })
  assert.equal(mcp.status, 0, mcp.said); assert.ok(mcp.err.includes(b), mcp.err)
  assert.equal(run(base, [tool('doctor.mjs'), '--help'], { env }).status, 0, '只是看用法，不用停')
})

test('新旧两个名字写的是同一个目录，写法不一样也算同一个', (t) => {
  const base = tmp(t), dir = path.join(base, 'Data')
  addExperience(path.join(dir, 'plugin-data', 'biomimetic-memory'), { text: '只有一份' })
  const link = path.join(base, 'link')
  fs.symlinkSync(dir, link, 'junction')
  const same = [dir, dir + path.sep, path.join(base, 'x', '..', 'Data'), path.relative(path.join(base, 'cwd'), dir), link, ...(process.platform === 'win32' ? [dir.toUpperCase()] : [])]
  for (const other of same) {
    const r = run(base, [bin('cli.mjs'), 'read'], { env: { THEN_LATER_DATA_DIR: dir, WHALE_DATA_DIR: other } })
    assert.equal(r.status, 0, other + '\n' + r.said)
    assert.equal(JSON.parse(r.out).items[0].text, '只有一份')
  }
  fs.unlinkSync(link) // 先拆链接，收尾时才不会顺着它删到别处
  // 两个都还没有：比写的路径
  const none = path.join(base, '还没有')
  assert.equal(run(base, [bin('cli.mjs'), 'read'], { env: { THEN_LATER_DATA_DIR: none, WHALE_DATA_DIR: none + path.sep } }).status, 0)
  assert.notEqual(run(base, [bin('cli.mjs'), 'read'], { env: { THEN_LATER_DATA_DIR: none, WHALE_DATA_DIR: none + '2' } }).status, 0)
  assert.notEqual(run(base, [bin('cli.mjs'), 'read'], { env: { THEN_LATER_DATA_DIR: none, WHALE_DATA_DIR: dir } }).status, 0, '一个有、一个还没有，不是同一个')
})

// 不写 --data 也不设变量，MCP 用哪个目录。记忆从 stdio 真写一条，看落在哪儿
const HOME_NOW = 'home/.then-later/data', HOME_BEFORE = 'home/.whale-memory/data'
const LIBRARY = '/plugin-data/biomimetic-memory/self-experience.jsonl'
for (const [name, { has = [], empty = [], expect }] of Object.entries({
  '只有旧的，接着用旧的': { has: [HOME_BEFORE], expect: HOME_BEFORE },
  '只有新的，用新的': { has: [HOME_NOW], expect: HOME_NOW },
  '两个都有记忆，用新的': { has: [HOME_NOW, HOME_BEFORE], expect: HOME_NOW },
  '两个都没有，新建新的': { expect: HOME_NOW },
  '新的还是空文件夹、旧的里有记忆，用旧的': { empty: [HOME_NOW], has: [HOME_BEFORE], expect: HOME_BEFORE },
  '旧的在、还没写过东西，也接着用': { empty: [HOME_BEFORE], expect: HOME_BEFORE },
  '工作目录里有 data/plugin-data，先用它': { has: ['cwd/data', HOME_NOW, HOME_BEFORE], expect: 'cwd/data' }
})) test('默认目录：' + name, (t) => {
  const base = tmp(t)
  run(base, ['-e', '0'])
  for (const dir of empty) fs.mkdirSync(path.join(base, dir), { recursive: true })
  for (const dir of has) addExperience(path.join(base, dir, 'plugin-data', 'biomimetic-memory'), { text: '以前写在 ' + dir + ' 的' })
  const before = snapshot(base), old = has.includes(expect) ? fs.readFileSync(path.join(base, expect + LIBRARY), 'utf8') : ''
  const say = (id, method, params) => JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
  const r = run(base, [bin('mcp.mjs')], { input: say(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } }) + say(2, 'tools/call', { name: 'memory_write', arguments: { text: '今天新写的一条' } }) })
  assert.equal(r.status, 0, r.said)
  assert.ok(r.err.includes('：数据 ' + path.join(base, expect)), '启动时要说出用的是哪个目录\n' + r.err)
  const library = fs.readFileSync(path.join(base, expect + LIBRARY), 'utf8')
  assert.ok(library.startsWith(old) && library.slice(old.length).includes('今天新写的一条'), '写在这个库的末尾，原来的一字不动')
  // 除了要写的那个库，别处逐字节不变，也没有多出来的文件
  const others = (all) => Object.fromEntries(Object.entries(all).filter(([file]) => !(file + '/').startsWith(expect + '/')))
  const parents = expect.split('/').map((_, i, parts) => parts.slice(0, i).join('/') + '/')
  const after = others(snapshot(base))
  for (const dir of parents) if (!(dir in before)) delete after[dir]
  assert.deepEqual(after, others(before))
})
