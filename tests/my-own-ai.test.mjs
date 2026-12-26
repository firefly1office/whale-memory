// 教程和它用的小客户端（packages/core/examples）：跟记忆库一起发出去，教程那行 cp 拷得到；中英是同一份代码；教程上写的「应该看到」真的看得到；
// 漏了问号、说错了，都有办法；断在半路、填错设置时说得清楚。装着的「npm 包」是指向 packages/core 的链接，用的是仓库里这一版。不联网，不调模型。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import http from 'node:http'
import path from 'node:path'
import { spawn, spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const core = path.join(root, 'packages', 'core')
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replace(/\r\n/g, '\n')
const LANGS = [
  {
    doc: 'docs/tutorial.md', you: '你：', all: '/全部', hide: '/收起', hideIt: '/收起来', unhide: '/放回', told: '好，我记下了。', mark: '？', vague: '那块石头的颜色',
    secret: '备用钥匙在红色的盒子里。', askSecret: '备用钥匙在哪？', hidden: '红色', odd: '不知道为什么，今天特别想吃橘子。', askOdd: '今天特别想吃的是橘子吗？',
    broken: '记忆读不出来', missing: '记忆库没装好', old: '太旧了', lost: '这句没记下'
  },
  {
    doc: 'docs/en/tutorial.md', you: 'You: ', all: '/all', hide: '/hide', hideIt: '/hide it', unhide: '/unhide', told: 'Got it. I wrote that down.', mark: '?', vague: 'the colour of that stone',
    secret: 'The spare key is in the red box.', askSecret: 'Where is the spare key?', hidden: 'red box', odd: 'Had a very good orange today.', askOdd: 'Was that a good orange?',
    broken: 'The memory cannot be read', missing: 'The memory library is missing or incomplete', old: 'That is too old', lost: 'was not written down'
  }
]

// 教程里的框：第几节、什么语言。左边带竖线的框也在里面
function boxes(doc, section, lang) {
  const part = read(doc).split(/^## /m).find((text) => text.startsWith(section + '. ')).replace(/^> ?/gm, '')
  return [...part.matchAll(/^```(\w+)\n([\s\S]*?)^```$/gm)].filter((m) => m[1] === lang).map((m) => m[2])
}
const commands = (doc, section) => boxes(doc, section, 'sh').join('').split('\n').filter(Boolean)

// 教程第 2 步那行 cp：从装好的记忆库里拷哪个文件，拷过来叫什么
function copyLine(doc) {
  const [, from, to] = commands(doc, 2).find((line) => line.startsWith('cp ')).split(' ')
  assert.ok(from.startsWith('node_modules/then-later/'), from)
  return { file: from.slice('node_modules/then-later/'.length), name: to === '.' ? path.basename(from) : to }
}

// 一个临时的「自己的文件夹」。用返回的函数在里面建文件夹：装好记忆库，照教程拷好程序
function home(t, { doc }) {
  const base = tmpDir('my own ai ')
  const links = []
  t.after(() => { for (const link of links) fs.unlinkSync(link); safeRemove(base) }) // 先摘链接再清目录，免得顺着它走进仓库
  return (name = 'my-ai', { installed = true } = {}) => {
    const dir = path.join(base, name)
    fs.mkdirSync(path.join(dir, 'node_modules'), { recursive: true })
    const link = path.join(dir, 'node_modules', 'then-later')
    if (installed) { fs.symlinkSync(core, link, 'junction'); links.push(link) }
    const { file, name: called } = copyLine(doc)
    fs.copyFileSync(path.join(core, file), path.join(dir, called))
    return dir
  }
}

function run(dir, args, { lines = [], env = {} } = {}) {
  return new Promise((resolve, reject) => {
    const clean = { ...process.env, THEN_LATER_DATA_DIR: '', WHALE_DATA_DIR: '', MY_AI_URL: '', MY_AI_MODEL: '', MY_AI_KEY: '', ...env }
    delete clean.NODE_TEST_CONTEXT
    const child = spawn(process.execPath, args, { cwd: dir, env: clean })
    let screen = '', out = ''
    for (const output of [child.stdout, child.stderr]) output.setEncoding('utf8').on('data', (text) => { screen += text; if (output === child.stdout) out += text })
    child.on('error', reject).on('close', (status) => resolve({ status, screen, out }))
    child.stdin.on('error', () => {})
    child.stdin.end(lines.map((line) => line + '\n').join(''))
  })
}

// 一句一句打进去，交回每一句的回应
async function talk(dir, { you }, lines, env) {
  const { status, screen } = await run(dir, ['my-ai.mjs'], { lines, env })
  assert.equal(status, 0, screen)
  return screen.split(you).slice(1, lines.length + 1).map((text) => text.trim())
}

// 照着教程的框聊：「你：」开头的是要打的字，别的都得在屏幕上看到；日期换成任意日期
async function follow(dir, { you }, box) {
  const typed = box.split('\n').filter((line) => line.startsWith(you)).map((line) => line.slice(you.length)).filter(Boolean)
  const { status, screen } = await run(dir, ['my-ai.mjs'], { lines: typed })
  assert.equal(status, 0, screen)
  for (const line of box.split('\n')) {
    if (!line.trim() || line.startsWith(you.trim())) continue
    const words = line.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\d{4}-\d\d-\d\d \d\d:\d\d/g, '\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d')
    assert.match(screen, new RegExp(words))
  }
}

// 本机的一个假模型：收到什么都留着，答什么由 reply 定
async function serve(t, reply) {
  const seen = []
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    seen.push(body)
    reply(res)
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const close = () => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() })
  t.after(() => server.listening && close())
  return { seen, close, address: 'http://127.0.0.1:' + server.address().port }
}

test('小客户端随 npm 包发出去，教程那行 cp 拷得到；中英两份只有文字不同', () => {
  const { files } = JSON.parse(read('packages/core/package.json'))
  const found = LANGS.map(({ doc }) => copyLine(doc))
  for (const { file, name } of found) {
    assert.ok(files.includes(file.split('/')[0]) && fs.existsSync(path.join(core, file)), file)
    assert.equal(name, 'my-ai.mjs')
  }
  const bones = ({ file }) => read('packages/core/' + file)
    .replace(/(^|[ \t]+)\/\/ .*$/gm, '')
    .replace(/\/\S.*\/i?(?=\.test\()/g, '/ /') // 分辨问话的那几条，两种语言本来就不同
    .replace(/'(?:[^'\\\n]|\\.)*'/g, "''")
    .replace(/`(?:[^`\\]|\\.)*`/g, (text) => '`' + (text.match(/\$\{[^}]*\}/g) || []).join('') + '`')
  assert.equal(bones(found[1]), bones(found[0]))
})

const readme = (lang) => [...read('examples/my-own-ai/README.md').matchAll(new RegExp('^```' + lang + '\\n([\\s\\S]*?)^```$', 'gm'))].map((m) => m[1])

test('例子说明里直接用记忆库的写法，照抄就能跑，写下的找得到', async (t) => {
  for (const [i, lang] of LANGS.entries()) {
    const dir = home(t, lang)()
    fs.writeFileSync(path.join(dir, 'agent.mjs'), readme('js')[i * 2 + 1] + '\nconsole.log(found.status, morning.length > 0)\n')
    const { status, screen } = await run(dir, ['agent.mjs'])
    assert.equal(status, 0, screen)
    assert.equal(screen.trim(), 'ok true')
  }
})

// 在另一个 node 里找 Python：Windows 上从商店装的 py，被 Node 20 起过一次，同一个进程再起别的程序就崩
const PYTHON = [process.env.PYTHON, ...(process.platform === 'win32' ? ['py', 'python'] : ['python3', 'python'])].filter(Boolean)
  .find((exe) => spawnSync(process.execPath, ['-e', `process.exit(require('child_process').spawnSync(${JSON.stringify(exe)}, ['-c', 'import sys; sys.exit(sys.version_info < (3, 8))']).status ?? 1)`]).status === 0)

const swapThink = (dir, think) => {
  const program = path.join(dir, 'my-ai.mjs')
  const code = fs.readFileSync(program, 'utf8').replace(/\r\n/g, '\n')
  const swapped = code.replace(/async function think\([\s\S]*?\n}\n/, () => think)
  assert.notEqual(swapped, code)
  fs.writeFileSync(program, swapped)
}

test('例子说明里接 Python 程序的写法，照抄就能跑', { skip: PYTHON ? false : '本机没有 Python 3.8 以上' }, async (t) => {
  for (const [i, lang] of LANGS.entries()) {
    const dir = home(t, lang)()
    swapThink(dir, readme('js')[i * 2].replace("Sync('python'", 'Sync(' + JSON.stringify(PYTHON))) // 本机的 Python 叫什么就用什么
    fs.writeFileSync(path.join(dir, 'my_model.py'), readme('python')[i])
    const [answer] = await talk(dir, lang, ['灯塔亮了 lighthouse'])
    assert.match(answer, /(你刚说：|You said: )灯塔亮了 lighthouse/)
  }
})

test('例子自己的测试：两种语言、两个假模型都记得，收起来的都翻不到；英文那份改了名也认得', async (t) => {
  const both = home(t, LANGS[0])()
  for (const file of ['my-ai.en.mjs', 'my-ai.test.mjs']) fs.copyFileSync(path.join(core, 'examples', file), path.join(both, file))
  const english = home(t, LANGS[1])()
  fs.copyFileSync(path.join(core, 'examples', 'my-ai.test.mjs'), path.join(english, 'my-ai.test.mjs'))
  for (const [dir, passed] of [[both, /pass 4/], [english, /pass 2/]]) {
    const earlier = path.join(dir, '以前设的文件夹')
    const { status, screen } = await run(dir, ['my-ai.test.mjs'], { env: { WHALE_DATA_DIR: earlier } })
    assert.equal(status, 0, screen)
    assert.match(screen, passed)
    assert.ok(!fs.existsSync(earlier), '例子自己的测试写到别的文件夹里去了')
  }
})

for (const lang of LANGS) {
  const { doc, you, all, hide, hideIt, unhide, told, mark, vague, secret, askSecret, hidden, odd, askOdd, broken, missing, old, lost } = lang
  const typed = (section, line) => boxes(doc, section, 'text').join('').split('\n').filter((text) => text.startsWith(you))[line].slice(you.length)
  const tell = typed(3, 0), ask = typed(4, 0)

  test(doc + '：没装记忆库时，只提示程序旁边实际存在的离线安装包', async (t) => {
    const dir = home(t, lang)('bare', { installed: false })
    const start = () => run(path.dirname(dir), [path.join(dir, 'my-ai.mjs')])
    fs.mkdirSync(path.join(dir, 'then-later-1.2.3.tgz'))
    fs.writeFileSync(path.join(dir, 'then-later-mcp-1.2.3.tgz'), '')
    const before = await start()
    assert.equal(before.status, 1)
    assert.ok(before.screen.startsWith(missing))
    assert.doesNotMatch(before.screen, /--offline/)
    const file = 'then-later-1.23.4.tgz'
    fs.writeFileSync(path.join(dir, file), '')
    const after = await start()
    assert.equal(after.status, 1)
    assert.ok(after.screen.startsWith(missing))
    const command = process.platform === 'win32' ? 'npm.cmd install --offline --prefix . .\\' : 'npm install --offline --prefix . ./'
    assert.ok(after.screen.split(/\r?\n/).includes(command + file), after.screen)
    assert.doesNotMatch(after.screen, /1\.2\.3\.tgz/)
  })

  test(doc + '：收起原话后仍有复述，成功提示教人用关键词继续收起', async (t) => {
    const dir = home(t, lang)()
    const again = `${hide} ${hidden}`
    const [, reply, first, left, second, done, last] = await talk(dir, lang,
      [secret, askSecret, `${hide} ${secret}`, all, again, again, all])
    assert.ok(reply.includes(secret) && left.includes(secret) && left.includes(askSecret), left)
    const warning = hide === '/收起'
      ? /只收起了这一条[\s\S]*回答[\s\S]*仍可能发给模型[\s\S]*\/收起 关键词[\s\S]*没有这样一句/
      : /only this line[\s\S]*replies[\s\S]*may still be sent to the model[\s\S]*\/hide keyword[\s\S]*No line like that/i
    for (const message of [first, second]) {
      assert.match(message, warning)
      assert.ok(message.includes(unhide), message)
    }
    assert.ok(first.includes(secret) && second.includes(askSecret))
    assert.match(done, /没有这样一句|No line like that/)
    assert.ok(!last.includes(hidden), last)
  })

  test(doc + '：第 2 到第 5 步，屏幕上看到的跟教程写的一样；搬了家，当时、后来、收起来的都还在', async (t) => {
    const add = home(t, lang)
    const dir = add()
    for (const section of [2, 3, 4]) await follow(dir, lang, boxes(doc, section, 'text').join(''))
    await talk(dir, lang, [secret, hide])

    const [backup, restore] = commands(doc, 5).filter((line) => line.startsWith('node my-ai.mjs ')).map((line) => line.split(' ').slice(1))
    const good = ({ status, screen, out }) => { assert.equal(status, 0, screen); assert.match(out.split('\n')[1], /"ok": true/) } // 教程说「第二行」
    good(await run(dir, backup))
    const backups = path.join(dir, '..', 'backups')
    const [name] = fs.readdirSync(backups)
    assert.ok(name.startsWith('memory-backup-'), name)

    const there = add('my-ai-2')
    const from = (place) => run(there, [...restore.slice(0, -1), place])
    const refused = async (place, why) => {
      const { status, screen } = await from(place)
      assert.equal(status, 1, screen)
      assert.match(screen, why)
    }
    await refused(restore.at(-1), /Not a then-later export directory/) // 没按 Tab 就回车
    copyTree(path.join(backups, name), path.join(there, 'half'))
    fs.unlinkSync(path.join(there, 'half', 'later-events.jsonl'))
    await refused('half', /WRITE_FAILED[\s\S]*File missing from export/)
    assert.ok(!fs.existsSync(path.join(there, 'data')), '没拷全的备份不该留下半份记忆')
    good(await from(restore.at(-1) + name))
    await refused(restore.at(-1) + name, /Target already has data/)

    // 真的换电脑：备份跟程序放在一起，只写它的名字
    const moved = add('new computer')
    copyTree(path.join(backups, name), path.join(moved, name))
    const [, short] = read(doc).match(/`node (my-ai\.mjs import --from memory-backup-)`/)
    good(await run(moved, (short + name.slice('memory-backup-'.length)).split(' ')))

    const [before] = await talk(dir, lang, [all])
    assert.ok(before.split('\n').length >= 5 && !before.includes(secret), before)
    for (const place of [there, moved]) {
      assert.equal((await talk(place, lang, [all.replace('/', '、')]))[0], before) // 中文输入法会把 / 打成 、，也得认
      assert.match((await talk(place, lang, [unhide]))[0], new RegExp(hidden))
    }
  })

  test(doc + '：漏了问号、没听出是问话、说错了、打错了地方，都有办法', async (t) => {
    const dir = home(t, lang)()
    const answers = await talk(dir, lang, [tell, ask.slice(0, -mark.length), ask, vague, vague + mark, `${hide} ${vague}`, ask, odd, askOdd, 'node my-ai.mjs backup', hide])
    assert.ok(answers[1].includes(tell), '漏了问号，也答得上：' + answers[1])
    assert.ok(answers[2].includes(tell), '漏了问号的那句，不该盖过说过的事：' + answers[2])
    assert.ok(answers[3].endsWith(told) && answers[4].includes(vague) && !answers[4].includes(tell), '没听出来的，照教程说的那样：' + answers[4])
    assert.ok(answers[6].includes(tell), '照教程收起来，再问就对了：' + answers.slice(5, 7).join('\n'))
    assert.ok(answers[8].includes(odd), '说的事被当成了问话，也翻得到：' + answers[8])
    assert.ok(answers[10].includes('node my-ai.mjs backup'), answers[10])

    const [, , asked, saved] = await talk(dir, lang, [secret, askSecret, hideIt, hide])
    assert.ok(asked.includes(askSecret) && saved.includes(secret), '打成「收起来」，也是刚说的那句：' + asked + saved)
    const { seen, address } = await serve(t, (res) => res.end('{"choices":[{"message":{"content":"ok"}}]}'))
    const real = { MY_AI_URL: address + '/v1', MY_AI_MODEL: 'pretend' }
    await talk(dir, lang, [askSecret, hide], real)
    assert.ok(seen[0].includes(tell) && !seen[0].includes(hidden), '收起来的不该再给模型看：' + seen[0])
    const back = await talk(dir, lang, [unhide, unhide, askSecret], real) // 后收起的先放回
    assert.ok(back[1].includes(secret) && seen[1].includes(secret), back.join('\n'))
  })

  test(doc + '：照文末把 think 整个换掉，看得到模型收到的，记下的只有那一小句', async (t) => {
    const dir = home(t, lang)()
    await talk(dir, lang, [tell])
    const [box] = read(doc).split(/^### /m).at(-1).match(/^async function think[\s\S]*?\n}\n/m)
    swapThink(dir, box)
    const reply = box.match(/return '(.+)'/)[1]
    const [shown, list] = await talk(dir, lang, [ask, all])
    assert.ok(shown.includes(tell) && shown.endsWith(reply), shown)
    assert.ok(list.split('\n').at(-1).endsWith(reply), list)
  })

  test(doc + '：长句、答空了、把想的过程也交回来、把钥匙念回来，都不出岔子；从别的文件夹打开，记忆还在程序旁边', async (t) => {
    const dir = home(t, lang)()
    const outside = path.dirname(dir)
    const rows = () => fs.readFileSync(path.join(dir, 'data', 'plugin-data', 'biomimetic-memory', 'self-experience.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
    const long = tell.repeat(Math.ceil(700 / tell.length))
    const { status, screen } = await run(outside, [path.join(dir, 'my-ai.mjs')], { lines: [long, long + mark], env: { TZ: 'Asia/Shanghai' } })
    assert.equal(status, 0, screen)
    assert.deepEqual(rows().map((row) => row.then.text), [long, long + mark], screen)
    assert.match(rows()[0].then.state.at, /T\d\d:\d\d:\d\d\+08:00$/)
    assert.ok(!fs.existsSync(path.join(outside, 'data')), '记忆要放在程序旁边')

    const replies = ['', '<think>\nhm\n</think>\n\nok']
    const { address } = await serve(t, (res) => res.end(JSON.stringify({ choices: [{ message: { content: replies.shift() } }] })))
    const real = { MY_AI_URL: address, MY_AI_MODEL: 'pretend', MY_AI_KEY: 'sk-made-up-key' }
    const [empty] = await talk(dir, lang, ['1'], real)
    assert.ok(empty.includes(lost), empty)
    const [good] = await talk(dir, lang, ['2'], real)
    assert.match(good, /[:：] ?ok$/)
    assert.deepEqual(rows().slice(2).map((row) => [row.then.text, row.then.thought]), [['2', 'ok']])
    const { seen, address: patient } = await serve(t, (res) => res.end('{"choices":[{"message":{"content":"ok"}}]}'))
    const [over, fits] = await talk(dir, lang, ['长'.repeat(2001), '长'.repeat(2000)], { ...real, MY_AI_URL: patient })
    assert.ok(over.includes(lost) && over.includes('2001') && over.includes('2000'), over)
    assert.match(fits, /[:：] ?ok$/)
    assert.equal(seen.length, 1, '太长的不该先去问模型')
    assert.equal(rows().length, 4)
    const strict = await serve(t, (res) => res.writeHead(401).end('Incorrect API key provided: ' + real.MY_AI_KEY))
    const [refused] = await talk(dir, lang, ['3'], { ...real, MY_AI_URL: strict.address })
    assert.ok(refused.includes('401') && refused.includes('***') && !refused.includes(real.MY_AI_KEY), refused)
  })

  test(doc + '：填错、没开、没装好、太旧、断在半行，都说得清楚', async (t) => {
    const add = home(t, lang)
    const dir = add()
    const { address, close } = await serve(t, (res) => res.writeHead(404).end('404 page not found'))
    const [wrong] = await talk(dir, lang, ['1'], { MY_AI_URL: address, MY_AI_MODEL: 'pretend' })
    await close()
    assert.ok(wrong.includes('404') && wrong.includes(lost) && wrong.includes('/v1'), wrong)
    const [closed] = await talk(dir, lang, ['1'], { MY_AI_URL: address + '/v1', MY_AI_MODEL: 'pretend' })
    assert.ok(closed.includes('ECONNREFUSED') && closed.includes(lost), closed)
    const [typo] = await talk(dir, lang, ['1'], { MY_AI_URL: 'localhost:11434/v1', MY_AI_MODEL: 'pretend' })
    assert.ok(typo.includes('http') && typo.includes(lost), typo)
    assert.ok(!fs.existsSync(path.join(dir, 'data')), '出错的那句不该记下')

    const ancient = await run(dir, ['--import', "data:text/javascript,Object.defineProperty(process.versions,'node',{value:'18.0.0'})", 'my-ai.mjs'])
    assert.ok(ancient.status === 1 && ancient.screen.includes(old), ancient.screen)

    await talk(dir, lang, [tell])
    await run(dir, ['my-ai.mjs', 'backup', '--out', '../backups'])
    const main = path.join(dir, 'data', 'plugin-data', 'biomimetic-memory', 'self-experience.jsonl')
    const whole = fs.readFileSync(main, 'utf8')
    fs.appendFileSync(main, whole.slice(0, 60)) // 断电：最后一句只写了一半。照它说的删掉那半行，就打得开
    const torn = await run(dir, ['my-ai.mjs'], { lines: ['1'] })
    assert.ok(torn.status === 1 && torn.screen.startsWith(broken) && torn.screen.includes('self-experience.jsonl'), torn.screen)
    fs.writeFileSync(main, whole.trimEnd())
    assert.ok((await talk(dir, lang, [all]))[0].includes(tell))
    fs.truncateSync(main, 60)
    const cut = await run(dir, ['my-ai.mjs'], { lines: ['1'] })
    assert.ok(cut.status === 1 && cut.screen.startsWith(broken), cut.screen)
    fs.renameSync(path.join(dir, 'data'), path.join(dir, 'data-old')) // 照它说的：坏的改名留着，把备份装回来
    const [name] = fs.readdirSync(path.join(dir, '..', 'backups'))
    await run(dir, ['my-ai.mjs', 'import', '--from', '../backups/' + name])
    assert.ok((await talk(dir, lang, [all]))[0].includes(tell))

    const bare = await run(add('bare', { installed: false }), ['my-ai.mjs'])
    assert.ok(bare.status === 1 && bare.screen.startsWith(missing), bare.screen)
  })
}
