// 一个记得昨天的 AI，就这一个文件。MIT 许可：可以拿走，可以改，可以放进你自己的项目。
// 从空文件夹开始的教程：https://github.com/firefly1office/whale-memory/blob/main/docs/tutorial.md
import { createRequire } from 'node:module'
import path from 'node:path'
import readline from 'node:readline'
import { fileURLToPath, pathToFileURL } from 'node:url'

// 一、它是谁。名字和脾气换成你自己的。
const NAME = '阿灯'
const PERSONA = '你叫阿灯，住在海边的灯塔里，喜欢捡石头。说话短，像朋友聊天。'

// 二、模型。只有 think 这一处碰模型：收到一串消息，交回一句话。想换成别的，重写它就行。
const { MY_AI_URL, MY_AI_MODEL, MY_AI_KEY } = process.env
const MODEL = MY_AI_URL ? `${MY_AI_MODEL || '没写 MY_AI_MODEL'}，在 ${MY_AI_URL}` : '假模型，不联网'

async function think(messages, best) {
  if (!MY_AI_URL) return fakeModel(messages, best)
  const res = await fetch(MY_AI_URL.replace(/\/+$/, '') + '/chat/completions', {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(MY_AI_KEY && { authorization: 'Bearer ' + MY_AI_KEY }) },
    body: JSON.stringify({ model: MY_AI_MODEL, messages })
  })
  const body = await res.text()
  if (!res.ok) throw new Error(res.status + ' ' + body.slice(0, 200))
  return JSON.parse(body).choices[0].message.content.replace(/<think>[^]*?<\/think>/, '').trim()
}

// 假模型：不会思考。你问（句尾有问号），它把翻到的那件事 best 念出来；你说，它答一声记下了。
function fakeModel(messages, best) {
  if (!isQuestion(messages.at(-1).content)) return '好，我记下了。'
  if (best) return `我记得。${when(best.at)}，你说：「${best.then.text}」` + best.later.map((note) => `后来我想：「${note.thought}」`).join('')
  const last = events().filter((event) => !isQuestion(event.then.text)).at(-1)
  return last ? `没翻到对得上的。你最近告诉我的是 ${when(last.at)} 那句：「${last.then.text}」` : '这件事我没记过。'
}

// 三、记忆。存在这个文件旁边的 data 文件夹里，是能直接打开看的文字。
const stop = (why) => { console.error(why); process.exit(1) }
if (parseInt(process.versions.node) < 20) stop(`你的 Node 是 ${process.version}，太旧了，要 20 或更新的。去 nodejs.org 装 LTS 版，再开一个新窗口。`)
const { selfExperience: memory, searchMemory } = await import('whale-memory-core')
  .catch((e) => stop('记忆库没装好。在这个文件夹里跑 npm install --prefix . whale-memory-core（Windows 上 npm 写成 npm.cmd）\n' + e.message))

const DATA = process.env.WHALE_DATA_DIR || path.join(path.dirname(fileURLToPath(import.meta.url)), 'data')
const MEMORY = path.join(DATA, 'plugin-data', 'biomimetic-memory')
const events = () => { // 记下的全部，按时间排
  try { return memory.loadAll(MEMORY) } catch (e) { stop('记忆读不出来，多半是搬家时拷到一半断了。回旧文件夹重新搬一次。\n' + e.message) }
}
const isQuestion = (text) => /[?？吗]$/.test(text)
const when = (time) => new Date(time).toLocaleString('sv-SE').slice(0, 16) // 2026-12-24 20:30
const now = () => new Date().toLocaleString('sv-SE', { timeZoneName: 'longOffset' }) // 带时区：2026-12-24T20:30:00+08:00
  .replace(' GMT', '').replace(' ', 'T').replace('−', '-')
const turns = [] // 这次打开以后的对话
let recalled // 刚想起的那件事，/later 添在它后面

async function answer(line) {
  // 按字面翻记忆，allows 管哪些能翻。你说过的事和以前的问话分开翻：同一个问题问多少遍，也挤不掉正事。
  const look = (question, limit) => searchMemory(MEMORY, line.slice(0, 500),
    { allows: (row) => Boolean(row.state?.question) === question, limit, maxChars: 2000, lang: 'zh' })
  const told = look(false, 5)
  const asked = look(true, 2)
  const found = [told, asked].filter((part) => part.items.length).map((part) => part.text).join('\n\n') || told.text
  const [top] = told.items.toSorted((a, b) => a.rank - b.rank)
  const best = top && memory.currentView(MEMORY, top.records[0].id) // 最对得上的一件：then 是当时，later 是后来
  const recent = events().slice(-8).map((event) => `${when(event.at)} 对方说：${event.then.text}`).join('\n') || '（还没有）'
  const reply = await think([
    { role: 'system', content: `${PERSONA}\n现在是 ${when(Date.now())}。下面是你的记忆，用得上就用；没写到的就说不记得，别编。\n\n${found}\n\n最近的几句：\n${recent}` },
    ...turns.slice(-16),
    { role: 'user', content: line }
  ], best)
  if (!reply) throw new Error('模型交回来的是空的')
  memory.addExperience(MEMORY, { text: line, thought: reply.slice(0, 1000), state: { speaker: 'user', at: now(), question: isQuestion(line) } })
  turns.push({ role: 'user', content: line }, { role: 'assistant', content: reply })
  if (best) recalled = best
  return reply
}

function addLater(thought) {
  if (!recalled) return '（先问我一件以前的事。等我想起来了，再添今天的看法。）'
  if (!thought) return '（在 /later 后面空一格，写上今天的看法。）'
  const { ok, error } = memory.reviseExperience(MEMORY, { id: recalled.id, thought })
  return ok ? `（添好了，跟在「${recalled.then.text}」后面。当时那句没动。）` : `（没添上：${error}）`
}

const showAll = () => events().flatMap((event) => [
  `${when(event.at)}　你说：${event.then.text}`,
  `　　当时答：${event.then.thought}`,
  ...event.later.map((note) => `　　后来想：${note.thought}（${when(note.at)}）`)
]).join('\n') || '（还什么都没记。）'

async function chat() {
  const HELP = '打字就能聊，问话带上问号。/later 一句话：给刚想起的事添上今天的看法。/all：看记下的全部。/quit：离开。'
  console.log(`${NAME}在。记着你说过的 ${events().length} 句话。模型：${MODEL}\n${HELP}`)
  const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '你：' })
  rl.prompt()
  for await (const typed of rl) {
    const line = typed.trim().replace(/^[、／]/, '/') // 中文输入法会把 / 打成 、
    if (line === '/quit') break
    try {
      if (line.startsWith('/later')) console.log(addLater(line.slice(6).trim()))
      else if (line === '/all') console.log(showAll())
      else if (line.startsWith('/')) console.log(HELP)
      else if (line) {
        process.stdout.write(NAME + '：')
        console.log(await answer(line))
      }
    } catch (e) {
      console.log(`（出错了，这句没记下：${e.cause?.code || e.cause?.message || e.message}）`)
      if (MY_AI_URL) console.log(`（模型：${MODEL}。看三样：模型的程序开着吗？地址是 http 开头、/v1 结尾吗？名字对吗？）`)
    }
    if (!rl.closed) rl.prompt()
  }
  rl.close()
}

// 后面带了别的字，比如 backup、import，就交给记忆库自带的命令。
if (process.argv.length > 2) {
  process.env.WHALE_DATA_DIR = DATA
  const library = pathToFileURL(createRequire(import.meta.url).resolve('whale-memory-core'))
  await (await import(new URL('bin/whale-memory.mjs', library))).main(process.argv.slice(2))
} else await chat()
