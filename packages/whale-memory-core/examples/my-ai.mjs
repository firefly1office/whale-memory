// 一个记得昨天的聊天程序，就这一个文件。MIT 许可：可以拿走，可以改，可以放进你自己的项目。
// 从空文件夹开始的教程：https://github.com/firefly1office/then-later/blob/main/docs/tutorial.md
import { readdirSync, statSync } from 'node:fs'
import http from 'node:http'
import https from 'node:https'
import { createRequire } from 'node:module'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 一、它是谁。名字和脾气换成你自己的，以前的记忆都还在。
const NAME = '阿灯'
const PERSONA = '你叫阿灯，住在海边的灯塔里，喜欢捡石头。说话短，像朋友聊天。'

// 二、模型。只有 think 这一处碰模型：收到一串消息，交回一句话。想换成别的，重写它就行。
const { MY_AI_URL, MY_AI_MODEL, MY_AI_KEY } = process.env
const MODEL = MY_AI_URL ? `${MY_AI_MODEL || '没写 MY_AI_MODEL'}，在 ${MY_AI_URL}` : '假模型，不联网'

async function think(messages, best) {
  if (!MY_AI_URL) return fakeModel(messages, best)
  const url = MY_AI_URL.replace(/\/+$/, '') + '/chat/completions'
  const headers = { 'content-type': 'application/json', ...(MY_AI_KEY && { authorization: 'Bearer ' + MY_AI_KEY }) }
  // 不用 fetch：它等满五分钟就断，慢的电脑头一句可能还没想完
  const res = await new Promise((resolve, reject) => (url.startsWith('https') ? https : http)
    .request(url, { method: 'POST', headers }, resolve).on('error', reject).end(JSON.stringify({ model: MY_AI_MODEL, messages })))
  let body = ''
  for await (const part of res.setEncoding('utf8')) body += part
  if (res.statusCode !== 200) throw new Error(res.statusCode + ' ' + body.slice(0, 200))
  return JSON.parse(body).choices[0].message.content.replace(/<think>[^]*?<\/think>/, '').trim()
}

// 假模型：不会思考。你在问，它把翻到的那件事 best 念出来；你在说，它答一声记下了。
function fakeModel(messages, best) {
  const kind = kindOf(messages.at(-1).content)
  if (kind === 'told') return '好，我记下了。'
  const noted = kind === 'maybe' ? '（这句也记下了。）' : ''
  if (best) return (kindOf(best.then.text) === 'told' ? '我记得。' : '只翻到这句。') + `${when(best.at)}，你说：「${best.then.text}」` + best.later.map((note) => `后来你又说：「${note.thought}」`).join('') + noted
  const last = events().findLast((event) => kindOf(event.then.text) === 'told')
  return (last ? `没翻到对得上的。你最近告诉我的是 ${when(last.at)} 那句：「${last.then.text}」` : '这件事我还没记过。') + noted
}

// 你在说一件事（told）、在问（asked），还是像在问（maybe）。认错了不要紧：三种都记下，都翻得到。
const kindOf = (line) => /[?？吗][。.！!～~…]*$/.test(line) ? 'asked'
  : /[呢么][。.！!～~…]*$|什么|谁|哪|几|多少|怎么|记得|告诉我/.test(line) ? 'maybe' : 'told'

// 三、记忆。存在这个文件旁边的 data 文件夹里，是能直接打开看的文字。
const stop = (why) => { console.error(why); process.exit(1) }
if (parseInt(process.versions.node) < 20) stop(`你的 Node 是 ${process.version}，太旧了，要 20 或更新的。去 nodejs.org 装 LTS 版，再开一个新窗口。`)
const folder = path.dirname(fileURLToPath(import.meta.url))
const { selfExperience: memory, searchMemory } = await import('whale-memory-core')
  .catch((e) => {
    const npm = process.platform === 'win32' ? 'npm.cmd' : 'npm'
    let archive
    try {
      archive = readdirSync(folder, { withFileTypes: true })
        .find((file) => file.isFile() && /^then-later-\d+\.\d+\.\d+(?:-[\w.-]+)?\.tgz$/.test(file.name))
    } catch {} // 读不了文件夹时，仍能提示怎么联网安装。
    const legacy = archive?.name.replace('then-later-', 'whale-memory-core-')
    const offline = legacy && statSync(path.join(folder, legacy), { throwIfNoEntry: false })?.isFile() ? `断网时打这一行\n${npm} install --offline --prefix . .${path.sep}${archive.name} .${path.sep}${legacy}\n` : ''
    stop(`记忆库没装好。先打开这个文件夹\n${folder}\n${offline}联网时打这一行\n${npm} install --prefix . whale-memory-core\n${e.message}`)
  })

const { THEN_LATER_DATA_DIR: newDir, WHALE_DATA_DIR: oldDir } = process.env // 想换个地方存才设。后一个是以前的名字，还认
if (newDir && oldDir && path.resolve(newDir) !== path.resolve(oldDir)) stop('THEN_LATER_DATA_DIR 和以前的 WHALE_DATA_DIR 指的不是同一个文件夹。去掉一个，再打开。')
const DATA = newDir || oldDir || path.join(folder, 'data')
const MEMORY = path.join(DATA, 'plugin-data', 'biomimetic-memory')
const UNREADABLE = `记忆读不出来。先把 data 文件夹整个拷一份留着。
刚断过电的，多半是最后一句只写了一半：用记事本打开 data/plugin-data/biomimetic-memory 里的 self-experience.jsonl，看最后一行，末尾没有 } 的，把那半行删掉，存上，再打开程序。还不行，seal-events.jsonl 也这样看一眼。
不是这样的，把 data 改个名字，再把最近一份备份装回来（教程第 5 步）。
`
const events = (all) => { // 记下的每一句，按时间排。收起来的不在里面；all 是连它们一起
  try { return memory.loadAll(MEMORY, all && { includeSealed: true, reason: 'put back' }) } catch (e) { stop(UNREADABLE + e.message) }
}
const when = (time) => new Date(time).toLocaleString('sv-SE').slice(0, 16) // 2026-12-24 20:30
const now = () => new Date().toLocaleString('sv-SE', { timeZoneName: 'longOffset' }) // 带时区：2026-12-24T20:30:00+08:00
  .replace(' GMT', '').replace(' ', 'T').replace('−', '-')
const opened = new Date().toISOString() // 这次是什么时候打开的
let recalled // 刚想起的那件事，/后来 添在它后面

async function answer(line) {
  // 按字面翻记忆，allows 管哪些能翻。三种分开翻：同一个问题问多少遍，也挤不掉你说过的事。
  const look = (kind, limit) => searchMemory(MEMORY, line.slice(0, 500),
    { allows: (row) => (row.state?.kind ?? 'told') === kind, limit, maxChars: 2000, lang: 'zh' })
  const [told, maybe, asked] = [look('told', 5), look('maybe', 2), look('asked', 2)]
  const found = [told, maybe, asked].filter((part) => part.items.length).map((part) => part.text).join('\n\n') || told.text
  const [top] = (told.items.length ? told : maybe).items.toSorted((a, b) => a.rank - b.rank)
  const best = top && memory.currentView(MEMORY, top.records[0].id) // 最对得上的一件：then 是当时，later 是后来
  const before = events().filter((event) => event.at < opened).slice(-8) // 上次聊的最后几句
    .map((event) => `${when(event.at)} 对方说：${event.then.text}`).join('\n') || '（没有）'
  const today = events().filter((event) => event.at >= opened).slice(-8) // 这次打开以后聊的
  const reply = await think([
    { role: 'system', content: `${PERSONA}\n现在是 ${when(Date.now())}。下面是你的记忆，用得上就用；没写到的就说不记得，别编。「后来想的」是对方后来添的话。\n\n${found}\n\n上次聊的最后几句：\n${before}` },
    ...today.flatMap((event) => [{ role: 'user', content: event.then.text }, { role: 'assistant', content: event.then.thought }]),
    { role: 'user', content: line }
  ], best)
  if (!reply) throw new Error('模型交回来的是空的')
  memory.addExperience(MEMORY, { text: line, thought: reply.slice(0, 1000), state: { speaker: 'user', at: now(), kind: kindOf(line) } })
  if (best) recalled = best
  return reply
}

function addLater(thought) {
  if (!recalled) return '（先问我一件以前的事。等我想起来了，再添今天的看法。）'
  if (!thought) return '（在 /后来 后面写上今天的看法。）'
  const { ok, error } = memory.reviseExperience(MEMORY, { id: recalled.id, thought })
  return ok ? `（添好了，跟在「${recalled.then.text}」后面。当时那句没动。）` : `（没添上：${error}）`
}

const showAll = () => events().flatMap((event) => [
  `${when(event.at)}　你说：${event.then.text}`,
  `　　当时答：${event.then.thought}`,
  ...event.later.map((note) => `　　后来你又说：${note.thought}（${when(note.at)}）`)
]).join('\n') || '（还什么都没记。）'

// 一次收起一条。没写关键词就收起刚说的那句。先看你说的（一字不差的优先），再看它答的和后来的看法。
function putAway(words) {
  const latest = events().reverse()
  const event = /^(来|这句|那句)?$/.test(words) ? latest[0]
    : latest.find(({ then }) => then.text === words) || latest.find(({ then }) => then.text.includes(words))
    || latest.find(({ then, later }) => [then.thought, ...later.map((note) => note.thought)].join('\n').includes(words))
  if (!event) return '（没有这样一句。）'
  const { ok, error } = memory.setSealed(MEMORY, { id: event.id })
  if (recalled?.id === event.id) recalled = null
  return ok ? `（只收起了这一条：「${event.then.text}」
打 /放回 就回来。
以前的回答要是复述过这句话，那几条还在，仍可能发给模型。
用 /收起 关键词 再查，比如 /收起 石头。每次会收起一条。重复打，直到看到「没有这样一句」。）` : `（没收成：${error}）`
}

function putBack() {
  const [event] = events('all').filter((event) => event.sealed).sort((a, b) => a.sealed.at < b.sealed.at ? 1 : -1) // 最后收起的那句
  if (!event) return '（现在没有收起来的句子。）'
  const { ok, error } = memory.setSealed(MEMORY, { id: event.id, sealed: false })
  return ok ? `（放回来了：「${event.then.text}」）` : `（没放成：${error}）`
}

const COMMANDS = { '/收起': putAway, '/放回': putBack, '/后来': addLater, '/全部': showAll }

async function chat() {
  const HELP = `打字就能聊，问话最好带上问号。斜杠开头的是命令：
  /收起　刚说的那句不要了，收起来（/放回 就回来）
  /后来　后面写一句话，给刚想起的事添上今天的看法
  /全部　看记下的全部
  /退出　离开`
  console.log(`${NAME}在。记着你说过的 ${events().length} 句话。模型：${MODEL}\n${HELP}`)
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '你：' })
  rl.prompt()
  for await (const typed of rl) {
    const line = typed.trim().replace(/^[、／]/, '/') // 中文输入法会把 / 打成 、
    const command = Object.keys(COMMANDS).find((name) => line.startsWith(name))
    if (line.startsWith('/退出')) break
    try {
      if (command) console.log(COMMANDS[command](line.slice(command.length).trim()))
      else if (line.startsWith('/')) console.log(HELP)
      else if (line.length > memory.LIMITS.text) console.log(`（太长了，这句没记下：有 ${line.length} 个字，一次最多 ${memory.LIMITS.text} 个，分几次说吧。）`) // 先看长短，别让人白等模型
      else if (line) {
        process.stdout.write(NAME + '：')
        const dots = setInterval(() => process.stdout.write('.'), 5000) // 模型慢的时候，看得出它还在想
        try { console.log(await answer(line)) } finally { clearInterval(dots) }
      }
    } catch (e) {
      const why = String(e.cause?.code || e.message || e.code)
      console.log(`（出错了，这句没记下：${MY_AI_KEY ? why.replaceAll(MY_AI_KEY, '***') : why}）`) // 有的服务会把钥匙念回来，别印在屏幕上
      if (MY_AI_URL) console.log(`（模型：${MODEL}。看三样：模型的程序开着吗？地址对吗（http 开头，多半是 /v1 结尾）？名字对吗？）`)
    }
    if (!rl.closed) rl.prompt()
  }
  rl.close()
}

// 后面带了别的字，比如 backup、import，就交给记忆库自带的命令。
if (process.argv.length > 2) {
  process.env.THEN_LATER_DATA_DIR = DATA
  const library = pathToFileURL(createRequire(import.meta.url).resolve('whale-memory-core'))
  await (await import(new URL('bin/whale-memory.mjs', library))).main(process.argv.slice(2))
} else await chat()
