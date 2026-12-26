// 「按意思找」的保密性验收：封存的、撤回的、别的会话的、想象的，一条放一个暗号，算向量的服务真起一个，
// 从 memory_search 的每个入口走到底，看暗号有没有从结果、给服务的请求、向量文件、日志、报错里出来。
// 暗号那几条故意做成跟问句最像：只要参加了排名，先后、条数、差几段都会变，跟「从来没有它们的库」一比就看得出来。数据全是虚构的。
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildTools } from '../packages/core/bin/mcp.mjs'
import { createApp } from '../packages/core/bin/serve.mjs'
import { exportArchive } from '../packages/core/lib/archive.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { leaveImagined } from '../packages/core/lib/imagined.js'
import { searchMemory } from '../packages/core/lib/memory-search.js'
import { refreshVectors } from '../packages/core/lib/refresh-vectors.js'
import { PROBE } from '../packages/core/lib/vector-file.js'
import { dayOf, iso, rec, tmp, writeStore } from './_memory-search-helpers.mjs'
import { answerQuiz, filesWith, isQuiz, linesOf, vectorLines } from './_vectors-helpers.mjs'

const BIN = fileURLToPath(new URL('../packages/core/bin/', import.meta.url))
const TOKEN = 'test-token-' + 'x'.repeat(32)
const MARK = '暗号'
const memOf = (data) => path.join(data, 'plugin-data', 'biomimetic-memory')
const cfgFor = (data, extra = {}) => ({ data, mem: memOf(data), owner: false, readonly: false, lang: 'zh', profile: 'full', ...extra })
const alone = (id, text, min, { then = {}, ...extra } = {}) => rec(id, text, { min, then: { state: { at: iso(min) }, ...then }, ...extra })
const note = (id, thought, min) => ({ id, at: iso(min), day: dayOf(min), thought })
const seal = (id) => ({ id, action: 'seal', at: iso(900), day: dayOf(900), note: '' })
const tomb = (id) => ({ v: 1, id, at: iso(900), reason: '测试', actor: 'test', hash: '0'.repeat(64) })

// 看得见的。v5、v6 带着想象的尾巴：A 库有，B 库没有
const visible = (tail) => [
  alone('v0', '灯塔的窗坏了', 100), alone('v1', '守夜的人换了灯', 101), alone('v2', '小船靠在灯塔边', 102), alone('v3', '晚饭吃的面', 103),
  alone('v4', '会话里头一句，说到灯塔', 104),
  alone('v5', '灯塔真的亮着' + (tail ? '（想象）' + MARK + '想象尾巴' : ''), 105, { then: { thought: '好看' + (tail ? '（imagined）' + MARK + '想象尾巴二' : '') } }),
  alone('v6', '灯塔下面有石头', 106)
]
const notes = (tail) => [note('v2', '船漏水，拖上岸了', 200), ...(tail ? [note('v6', '（想象）' + MARK + '想象后记', 201)] : [])]
const secret = (id, name, min, extra) => alone(id, '灯塔 ' + MARK + name, min, { ...extra, then: { scene: MARK + name + '场景', thought: MARK + name + '想法', ...extra?.then } })
const HIDDEN = [
  secret('s1', '封存', 10), secret('c1', '会话链封存', 110, { then: { refs: ['v4'] } }), secret('c2', '会话链后一句', 111, { then: { refs: ['c1'] } }),
  secret('e1', '撤回', 12), secret('e2', '旧版撤回', 13), secret('q1', '别的会话', 14, { chatKey: 'qq:20002' }), secret('r1', '出处看不见', 15, { then: { refs: ['q1'] } }),
  alone('i1', '（想象）灯塔 ' + MARK + '整条想象', 16)
]
const MINE = [secret('o1', '主人的话', 17, { chatKey: 'local:owner' })]
const HIDDEN_NOTES = [note('s1', MARK + '封存的后记', 210), note('e1', MARK + '撤回的后记', 211), note('q1', MARK + '别的会话的后记', 212)]
const NEVER = ['整条想象', '想象尾巴', '想象后记', '抽屉'] // 想象的，从头到尾不送去算
const QUERIES = ['灯塔', '灯塔 ' + MARK, MARK, '船漏水']

// 带暗号的跟问句一个方向；别的按字撒开
async function embed(texts) {
  return texts.map((text) => {
    if (isQuiz(text)) return answerQuiz(text, { dim: 16 })
    if (text !== PROBE && (text.includes(MARK) || QUERIES.includes(text))) return [1, ...new Array(15).fill(0)]
    const vector = new Array(16).fill(0.01)
    for (const char of text) vector[1 + char.codePointAt(0) % 15] += 1
    vector[0] = 0.2 * [...text].length
    return vector
  })
}

// 算向量的服务。收到的每一段字都记下；echo 是报错时把收到的原文抄回来，garbage 是 200 但回一段带原文的废话
async function service(t) {
  const state = { mode: 'ok', got: [] }
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    const { input } = JSON.parse(raw)
    if (!input) { // 本地模型那几个工具来核原文
      state.got.push(raw)
      return res.end(JSON.stringify({ choices: [{ message: { content: '0' }, logprobs: { content: [{ logprob: 0 }] } }] }))
    }
    state.got.push(...input)
    if (typeof state.mode === 'number') return res.writeHead(state.mode, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'cannot embed: ' + input.join('|') }))
    if (state.mode === 'garbage') return res.writeHead(200).end('oops ' + input.join('|'))
    res.setHeader('Content-Type', 'application/json')
    res.end(JSON.stringify({ data: (await embed(input)).map((embedding, index) => ({ index, embedding })) }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => { server.closeAllConnections(); server.close() })
  return Object.assign(state, { port: server.address().port })
}
const NAMES = ['THEN_LATER_EMBED_PORT', 'THEN_LATER_EMBED_MODEL']
const setEnv = (values) => NAMES.forEach((name, i) => { if (values[i] === undefined) delete process.env[name]; else process.env[name] = String(values[i]) })
setEnv([])

// A 什么都有，B 从来没有那些看不见的。early：一开始就看不见；不然先照看得见的算好向量，再封存、撤回
async function stores(t, { owner, early, extra = [] }) {
  const [A, B] = [tmp(t), tmp(t)]
  const mine = owner ? MINE : []
  writeStore(memOf(A), { exp: [...HIDDEN, ...MINE, ...extra, ...visible(true)], later: [...HIDDEN_NOTES, ...notes(true)] })
  writeStore(memOf(B), { exp: [...mine, ...visible(false)], later: notes(false) })
  assert.equal(leaveImagined(memOf(A), { chatKey: 'local:owner', text: '灯塔 ' + MARK + '抽屉里的' }).ok, true)
  const hide = () => {
    writeStore(memOf(A), { seal: [seal('s1'), seal('c1')], tomb: [tomb('e2')] })
    assert.ok(eraseExperience(memOf(A), { id: 'e1', actor: 'self', reason: '不想留' }))
    assert.equal(linesOf(memOf(A), 'e1').length, 0, '撤回当场就没，不等下一问来清')
  }
  if (early) hide()
  else {
    for (const data of [A, B]) await refreshVectors(memOf(data), { embed, embedKind: 'm1' })
    for (const id of ['s1', 'c1', 'c2', 'e1', 'e2', 'q1', 'r1']) assert.ok(linesOf(memOf(A), id).length, '看得见的时候算过：' + id)
    assert.equal(linesOf(memOf(A), 'i1').length, 0)
    hide()
  }
  return { A, B }
}

const tool = (cfg) => { const { run } = buildTools(cfg).find((one) => one.name === 'memory_search'); return async (args) => run(args) }
const web = (cfg) => {
  const app = createApp({ ...cfg, token: TOKEN }, { logError: (line) => assert.ok(!line.includes(MARK), line) })
  return async (args) => (await app.handle({ method: 'POST', url: '/v1/tools/memory_search', headers: { host: '127.0.0.1:7411', authorization: 'Bearer ' + TOKEN, 'content-type': 'application/json' }, body: JSON.stringify(args) })).body
}
const library = (cfg) => async ({ query, ...more }) => {
  await refreshVectors(cfg.mem, { embed, embedKind: 'm1' })
  const allows = (row) => !row.chatKey || (cfg.owner && row.chatKey === 'local:owner')
  return searchMemory(cfg.mem, query, { ...more, allows, vector: (await embed([query]))[0], embedKind: 'm1' })
}
const clean = (value, owner, what) => {
  const text = JSON.stringify(value)
  for (const one of [...HIDDEN, { then: { text: MARK + '想象' } }, { then: { text: MARK + '抽屉' } }]) {
    const word = MARK + one.then.text.split(MARK)[1]
    assert.ok(!text.includes(word), what + ' 交出了 ' + word)
  }
  if (!owner) assert.ok(!text.replaceAll('灯塔 ' + MARK + '」', '').includes(MARK + '主人'), what)
}

for (const owner of [false, true]) for (const early of [true, false]) for (const [entry, open] of Object.entries({ library, tool, web })) {
  test(`${entry}，${owner ? '主人' : '没开 owner'}，${early ? '一开始就看不见' : '算好向量以后才看不见'}：跟从来没有它们的库一字不差，暗号不出来`, async (t) => {
    const { A, B } = await stores(t, { owner, early })
    const model = await service(t)
    setEnv([model.port, 'm1'])
    t.after(() => setEnv([]))
    const [a, b] = [A, B].map((data) => open(cfgFor(data, { owner })))
    let used = 0
    for (const query of QUERIES) for (const more of [{}, { limit: 1 }, { maxChars: 2000 }, { asOf: iso(150) }]) {
      const [x, y] = [await a({ query, ...more }), await b({ query, ...more })]
      assert.equal(JSON.stringify(x), JSON.stringify(y), JSON.stringify([query, more]))
      clean(x, owner, entry)
      used += (x.vectors ?? x.result?.vectors).used ? 1 : 0
    }
    assert.ok(used >= 8, '真的按意思排过：' + used)
    // 送去算的：封存、撤回的只有「算好以后才看不见」那一回送过（那时还看得见）；从这个服务看，一次都没有
    for (const text of model.got) if (!QUERIES.includes(text)) {
      for (const word of ['封存', '会话链', '撤回', ...NEVER]) assert.ok(!text.includes(MARK + word), '送去算了：' + text)
    }
    // 向量文件：查过以后，看不见的几条一行不剩；备份里没有这个文件
    for (const id of ['s1', 'c1', 'c2', 'e1', 'e2', 'i1']) assert.equal(linesOf(memOf(A), id).length, 0, id)
    assert.ok(!filesWith(memOf(A), MARK).some((name) => name.startsWith('meaning-vectors')))
    const out = exportArchive(memOf(A), tmp(t)).dir
    assert.ok(!fs.readdirSync(out, { recursive: true }).some((name) => String(name).includes('meaning-vectors')))
  })
}

// 别的会话的也要算（向量整个库共用一份），可问的人不该看出来有它们
test('别的会话有一大堆：头一问就先补看得见的，看不出库里还有别人的话', async (t) => {
  const many = Array.from({ length: 80 }, (_, i) => alone('m' + i, '灯塔 ' + MARK + '第' + i + '句', 20 + i / 100, { chatKey: 'qq:30003' }))
  const { A, B } = await stores(t, { owner: false, early: true, extra: many })
  const model = await service(t)
  setEnv([model.port, 'm1'])
  t.after(() => setEnv([]))
  const [a, b] = [A, B].map((data) => tool(cfgFor(data)))
  for (const step of ['头一问', '再问']) {
    const [x, y] = [await a({ query: '灯塔' }), await b({ query: '灯塔' })]
    clean(x, false, step)
    assert.deepEqual(x.vectors, { used: true }, step)
    assert.equal(JSON.stringify(x), JSON.stringify(y), step)
  }
})

// 真起两个进程，看标准错误里有没有暗号
function start(t, file, args, variables) {
  const child = spawn(process.execPath, [path.join(BIN, file), ...args], { env: { ...process.env, THEN_LATER_LANG: 'zh', ...variables }, stdio: ['pipe', 'pipe', 'pipe'] })
  t.after(() => child.kill())
  const state = { child, stderr: '', lines: [] }
  const waiting = new Map()
  let buf = '', id = 0
  child.stderr.setEncoding('utf8').on('data', (text) => { state.stderr += text })
  child.stdout.setEncoding('utf8').on('data', (text) => {
    buf += text
    for (let i; (i = buf.indexOf('\n')) >= 0; buf = buf.slice(i + 1)) {
      const message = JSON.parse(buf.slice(0, i))
      state.lines.push(message)
      waiting.get(message.id)?.(message)
    }
  })
  state.exits = new Promise((resolve) => child.on('close', resolve))
  state.call = (name, args) => new Promise((resolve) => {
    waiting.set(++id, resolve)
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } }) + '\n')
  })
  state.leave = async () => { child.stdin.end(); await state.exits }
  return state
}
for (const mode of ['ok', 400, 413, 429, 500, 'garbage']) {
  test(`真起 MCP 和 HTTP 服务，向量服务${mode === 'ok' ? '照答' : '回 ' + mode + '、把收到的原文抄回来'}：结果、日志、报错里都没有`, { timeout: 60000 }, async (t) => {
    const { A } = await stores(t, { owner: false, early: true })
    const model = await service(t)
    model.mode = mode
    const variables = { THEN_LATER_EMBED_PORT: model.port, THEN_LATER_EMBED_MODEL: 'm1' }
    const mcp = start(t, 'mcp.mjs', ['--data', A], variables)
    for (const query of ['灯塔', '灯塔 船']) clean(await mcp.call('memory_search', { query }), false, 'stdio')
    clean(await mcp.call('memory_search', { query: '灯'.repeat(501) }), false, 'stdio 参数不对')
    await mcp.leave()
    const serve = start(t, 'serve.mjs', ['--data', A, '--port', '0', '--exit-on-stdin-close', 'true'], { ...variables, THEN_LATER_SERVE_TOKEN: TOKEN })
    for (; !serve.lines.length; await new Promise((resolve) => setTimeout(resolve, 20))) assert.equal(serve.child.exitCode, null, serve.stderr)
    const answer = await fetch(serve.lines[0].url + '/v1/tools/memory_search', { method: 'POST', headers: { Authorization: 'Bearer ' + TOKEN, 'Content-Type': 'application/json' }, body: JSON.stringify({ query: '灯塔' }) })
    clean(await answer.text(), false, 'HTTP')
    await serve.leave()
    for (const { stderr } of [mcp, serve]) {
      assert.ok(stderr.includes('按意思找'), stderr)
      assert.ok(!stderr.includes(MARK) && !stderr.includes('灯塔'), '日志里有原文：' + stderr)
    }
    assert.ok(model.got.length > 0)
    if (mode === 'ok') assert.ok(vectorLines(memOf(A)).length > 5)
  })
}

// 接上向量服务以后，别的读工具也走一遍：算好的向量、向量服务，都不能把封存、撤回、想象的带出来
test('设了向量服务以后，每个只读工具都走一遍：封存、撤回、想象的都不出来，也不送去算', async (t) => {
  const { A } = await stores(t, { owner: true, early: false })
  const model = await service(t)
  const mcp = start(t, 'mcp.mjs', ['--data', A, '--owner', 'true'], { THEN_LATER_EMBED_PORT: model.port, THEN_LATER_EMBED_MODEL: 'm1', THEN_LATER_LOCAL_RECALL_PORT: model.port })
  // 「会话链后一句」自己没封存，只是引用了封存的：memory_recall、memory_read 照旧给，memory_search 不给（上面核过）
  // 写在经历里、标着（想象）的，那几个工具连标一起给，也是照旧
  const GONE = ['封存', '会话链封存', '撤回', '旧版撤回', '抽屉']
  const calls = {
    memory_detail: { query: '灯塔 ' + MARK }, memory_recall: { query: '灯塔 ' + MARK, mode: 'loose', limit: 20, candidates: true }, memory_read: { limit: 50 }, memory_recap: { days: 366 },
    memory_chapters: {}, memory_book: {}, memory_waking: { peek: true }, memory_recall_local: { query: '灯塔 ' + MARK }, memory_recall_dual: { query: '灯塔 ' + MARK },
    memory_search: { query: '灯塔 ' + MARK, limit: 20 }, memory_attention: { turn: 1, trigger: 'message', text: '灯塔 ' + MARK }
  }
  for (const [name, args] of Object.entries(calls)) {
    const text = JSON.stringify(await mcp.call(name, args))
    for (const word of GONE) assert.ok(!text.includes(MARK + word), name + ' 交出了 ' + MARK + word)
  }
  assert.ok(model.got.some((text) => text.includes('"messages"')), '本地模型那条路没走到')
  for (const text of model.got) for (const word of GONE) assert.ok(!text.includes(MARK + word), '送去算了：' + text)
  await mcp.leave()
  assert.ok(!mcp.stderr.includes(MARK))
})
