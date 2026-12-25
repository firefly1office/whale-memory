// examples/my-own-ai 和两种语言的教程：代码是同一份，教程上写的「应该看到」真的看得到，断在半路、填错设置时说得清楚。
// 装在临时文件夹里的「npm 包」是指向 packages/core 的链接，用的是仓库里这一版。不联网，不调模型。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n')
const LANGS = [
  { file: 'my-ai.mjs', doc: 'docs/tutorial.md', you: '你：', broken: '记忆读不出来', missing: '记忆库没装好', old: '太旧了', lost: '这句没记下' },
  { file: 'my-ai.en.mjs', doc: 'docs/en/tutorial.md', you: 'You: ', broken: 'The memory cannot be read', missing: 'The memory library is missing or incomplete', old: 'That is too old', lost: 'was not written down' }
]

// 教程里的代码框：第几节、什么语言
function boxes(doc, section, lang) {
  const part = read(doc).split(/^## /m).find((text) => text.startsWith(section + '. '))
  return [...part.matchAll(/^```(\w+)\n([\s\S]*?)^```$/gm)].filter((m) => m[1] === lang).map((m) => m[2])
}

// 一个装好了的文件夹：程序，加上 node_modules 里的记忆库
function folder(t, files, { installed = true } = {}) {
  const base = tmpDir('my own ai ')
  const link = path.join(base, 'node_modules', 'whale-memory-core')
  t.after(() => { if (installed) fs.unlinkSync(link); safeRemove(base) }) // 先摘链接再清目录，免得顺着它走进仓库
  if (installed) {
    fs.mkdirSync(path.dirname(link))
    fs.symlinkSync(path.join(root, 'packages', 'core'), link, 'junction')
  }
  for (const file of files) fs.copyFileSync(path.join(root, 'examples', 'my-own-ai', file), path.join(base, file))
  return base
}

function run(dir, args, { lines = [], env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const clean = { ...process.env, WHALE_DATA_DIR: '', MY_AI_URL: '', MY_AI_MODEL: '', MY_AI_KEY: '', ...env }
    delete clean.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, args, { cwd: dir, env: clean })
    let screen = '', out = ''
    for (const output of [child.stdout, child.stderr]) output.setEncoding('utf8').on('data', (text) => { screen += text; if (output === child.stdout) out += text })
    child.on('error', reject).on('close', (status) => resolve({ status, screen, out }))
    child.stdin.on('error', () => {})
    child.stdin.end(lines.map((line) => line + '\n').join(''))
  })
}

// 「你：」开头的是要打的字，别的都得在屏幕上看到；日期换成任意日期
async function follow(dir, { file, you }, box) {
  const typed = box.split('\n').filter((line) => line.startsWith(you)).map((line) => line.slice(you.length)).filter(Boolean)
  const { status, screen } = await run(dir, [file], { lines: typed })
  assert.equal(status, 0, screen)
  for (const line of box.split('\n')) {
    if (!line.trim() || line.startsWith(you.trim())) continue
    const words = line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\d{4}-\d\d-\d\d \d\d:\d\d/g, '\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d')
    assert.match(screen, new RegExp(words))
  }
  return screen
}

test('教程里要复制的程序，跟例子文件一字不差；中英两份只有文字不同', () => {
  for (const { file, doc } of LANGS) assert.equal(boxes(doc, 2, 'js')[0].trimEnd(), read('examples/my-own-ai/' + file).trimEnd(), doc)
  const bones = (file) => read('examples/my-own-ai/' + file).split('\n').map((line) => line
    .replace(/'(?:[^'\\]|\\.)*'/g, "''")
    .replace(/`(?:[^`\\]|\\.)*`/g, (text) => '`' + (text.match(/\$\{[^}]*\}/g) || []).join('') + '`')
    .replace(/\s*\/\/.*$/, ''))
  assert.deepEqual(bones('my-ai.en.mjs'), bones('my-ai.mjs'))
})

test('教程末尾给写程序的人那一段，照抄就能跑，写下的找得到', async (t) => {
  for (const { doc } of LANGS) {
    const dir = folder(t, [])
    const code = read(doc).split(/^## /m).at(-1).match(/^```js\n([\s\S]*?)^```$/m)[1]
    fs.writeFileSync(path.join(dir, 'agent.mjs'), code + '\nconsole.log(found.status, morning.length > 0)\n')
    const { status, screen } = await run(dir, ['agent.mjs'])
    assert.equal(status, 0, screen)
    assert.equal(screen.trim(), 'ok true', doc)
  }
})

// 在另一个 node 里找 Python：Windows 上从商店装的 py，被 Node 20 起过一次，同一个进程再起别的程序就崩
const PYTHON = [process.env.PYTHON, ...(process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python'])].filter(Boolean)
  .find((exe) => spawnSync(process.execPath, ['-e', `process.exit(require('child_process').spawnSync(${JSON.stringify(exe)}, ['-c', 'import sys; sys.exit(sys.version_info < (3, 8))']).status ?? 1)`]).status === 0)

test('例子说明里接 Python 程序的写法，照抄就能跑', { skip: PYTHON ? false : '本机没有 Python 3.8 以上' }, async (t) => {
  const page = read('examples/my-own-ai/README.md')
  const box = (lang) => [...page.matchAll(new RegExp('^```' + lang + '\\n([\\s\\S]*?)^```$', 'gm'))].map((m) => m[1])
  for (const [i, { file }] of LANGS.entries()) {
    const dir = folder(t, [])
    const think = box('js')[i].replace("Sync('python'", 'Sync(' + JSON.stringify(PYTHON)) // 本机的 Python 叫什么就用什么
    fs.writeFileSync(path.join(dir, file), read('examples/my-own-ai/' + file).replace(/async function think\([\s\S]*?\n}\n/, () => think))
    fs.writeFileSync(path.join(dir, 'my_model.py'), box('python')[i])
    const { screen } = await run(dir, [file], { lines: ['灯塔亮了 lighthouse'] })
    assert.match(screen, /(你刚说：|You said: )灯塔亮了 lighthouse/)
  }
})

test('例子自己的测试：两种语言、两个假模型都记得', async (t) => {
  const dir = folder(t, ['my-ai.mjs', 'my-ai.en.mjs', 'my-ai.test.mjs'])
  const { status, screen } = await run(dir, ['my-ai.test.mjs'])
  assert.equal(status, 0, screen)
  assert.match(screen, /pass 4/)
})

for (const lang of LANGS) {
  const { file, doc, you, broken, missing, old, lost } = lang

  test(doc + '：第 2 到第 5 步，屏幕上看到的跟教程写的一样，搬了家当时和后来都在', async (t) => {
    const dir = folder(t, [file])
    await follow(dir, lang, boxes(doc, 2, 'text')[0])
    await follow(dir, lang, boxes(doc, 3, 'text')[0])
    const talk = boxes(doc, 4, 'text').join('')
    const before = await follow(dir, lang, talk)

    const packed = await run(dir, [file, 'backup', '--out', 'moving'])
    assert.equal(packed.status, 0, packed.screen)
    const pack = JSON.parse(packed.out).dir
    const there = folder(t, [file])
    const half = path.join(there, 'half')
    fs.mkdirSync(half)
    for (const name of fs.readdirSync(pack)) if (name !== 'later-events.jsonl') fs.copyFileSync(path.join(pack, name), path.join(half, name))
    const refused = await run(there, [file, 'import', '--from', half])
    assert.equal(refused.status, 1, refused.screen)
    assert.match(refused.screen, /File missing from export/)
    assert.ok(!fs.existsSync(path.join(there, 'data')), '没拷全的包不该留下半份记忆')

    const put = await run(there, [file, 'import', '--from', pack])
    assert.equal(put.status, 0, put.screen)
    // /all 打出来的那一段：从第一行「日期　你说」起。行尾那个「你：」有没有，看输入关得早还是晚，去掉再比
    const all = (screen) => screen.replaceAll(you, '').replace(/^[\s\S]*?^(?=\d{4}-\d\d-\d\d \d\d:\d\d)/m, '').trimEnd()
    const after = all((await run(there, [file], { lines: ['、all'] })).screen) // 中文输入法会把 / 打成 、，也得认
    assert.ok(after.split('\n').length >= 5, after)
    assert.equal(after, all(before))
  })

  test(doc + '：照第 6 步把 think 整个换掉，记忆还在', async (t) => {
    const dir = folder(t, [file])
    const [tell] = boxes(doc, 3, 'text')[0].split('\n').map((line) => line.replace(you, ''))
    const [ask] = boxes(doc, 4, 'text')[0].split('\n').map((line) => line.replace(you, ''))
    await run(dir, [file], { lines: [tell] })
    const code = read('examples/my-own-ai/' + file)
    const swapped = code.replace(/async function think\([\s\S]*?\n}\n/, () => boxes(doc, 6, 'js')[0])
    assert.notEqual(swapped, code)
    fs.writeFileSync(path.join(dir, file), swapped)
    const { screen } = await run(dir, [file], { lines: [ask] })
    assert.ok(screen.includes(ask) && screen.includes(tell), screen)
  })

  test(doc + '：填错、没开、没装好、太旧、断在半行，都说得清楚', async (t) => {
    const dir = folder(t, [file])
    const server = http.createServer((req, res) => res.writeHead(404).end('404 page not found'))
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const address = 'http://127.0.0.1:' + server.address().port
    const wrong = await run(dir, [file], { lines: ['1'], env: { MY_AI_URL: address, MY_AI_MODEL: 'pretend' } })
    await new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
    assert.ok(wrong.screen.includes('404') && wrong.screen.includes(lost) && wrong.screen.includes('/v1'), wrong.screen)
    const closed = await run(dir, [file], { lines: ['1'], env: { MY_AI_URL: address + '/v1', MY_AI_MODEL: 'pretend' } })
    assert.ok(closed.screen.includes('ECONNREFUSED') && closed.screen.includes(lost), closed.screen)
    assert.ok(!fs.existsSync(path.join(dir, 'data')), '出错的那句不该记下')

    const ancient = await run(dir, ['--import', "data:text/javascript,Object.defineProperty(process.versions,'node',{value:'18.0.0'})", file])
    assert.ok(ancient.status === 1 && ancient.screen.includes(old), ancient.screen)

    await run(dir, [file], { lines: ['1'] })
    const written = path.join(dir, 'data', 'plugin-data', 'biomimetic-memory', 'self-experience.jsonl')
    fs.truncateSync(written, 60)
    const cut = await run(dir, [file], { lines: ['1'] })
    assert.ok(cut.status === 1 && cut.screen.startsWith(broken), cut.screen)

    const bare = await run(folder(t, [file], { installed: false }), [file])
    assert.ok(bare.status === 1 && bare.screen.startsWith(missing), bare.screen)
  })
}
