# 从一个空文件夹开始：做一个记得昨天的 AI

> [English](en/tutorial.md) · 中文（本页）

照着做完，你的电脑上会有一个能聊天的小程序。你跟它说的话，它记下来；关掉，明天再打开，它还记得。你改了主意，就在那件事后面添一句，昨天的原话不会动。

你只要有一台电脑。不用注册，不花钱，刚学编程也行。**只有第 1 步要联网**，后面断着网也能做完，你说的话不会传出这台电脑。（第 6 步可以换成网上的模型，那是例外，到那里会再说。）

要打的命令都在灰框里。先把输入法切到英文，一次打一行，每打完一行按回车。复制了粘进去也行：Windows 按 Ctrl+V 粘贴，macOS 按 Command+V，Linux 按 Ctrl+Shift+V。

## 0. 看看 Node 装好没有

Node 是跑这个程序用的，免费。先打开「终端」，就是打命令的那个窗口：

- **Windows**：按一下键盘上的 Windows 键，打 `powershell`，回车。行首有 `PS` 就对了。
- **macOS**：按 Command+空格，打 `terminal`，回车。
- **Linux**：在应用列表里找「终端」。

打这一行：

```sh
node -v
```

**应该看到** `v20` 或更大的号，比如 `v24.21.0`。

**不对怎么办**

- 说找不到 `node`：还没装。到 [nodejs.org](https://nodejs.org/) 下载标着 LTS 的那个，装好以后关掉终端，重新开一个。
- 号比 20 小：太旧了，也是下载新的装上。

## 1. 建一个文件夹，装上记忆库

「记忆库」是一包现成的程序，管把话记下来、再找出来，名字叫 `whale-memory-core`。下载它用 `npm`，这个工具跟 Node 是一起装好的。

**Windows**

```powershell
mkdir my-ai
cd my-ai
npm.cmd install --prefix . whale-memory-core
```

**macOS、Linux**

```sh
mkdir my-ai
cd my-ai
npm install --prefix . whale-memory-core
```

前两行是建一个叫 `my-ai` 的文件夹、走进去。第三行里的 `--prefix .` 是说「就装在这个文件夹里」，那个点别漏。

**应该看到** 最后几行里有 `added 1 package`。文件夹里多了 `node_modules`、`package.json` 和 `package-lock.json`。

**不对怎么办**

- Windows 说「在此系统上禁止运行脚本」：你打的是 `npm`，要打 `npm.cmd`。
- 等了很久，报错里有 `ETIMEDOUT`、`ECONNRESET` 或 `ENOTFOUND`：网没通。换个网络，把第三行再打一遍就行。
- 报错里有 `EACCES` 或 `EPERM`：这个地方不让你写文件。打 `cd ~` 回到你自己的文件夹，再从第一行开始。
- 名字末尾的 `-core` 别漏。不带 `-core` 的那个是别人的，跟这里没关系。

装好了。从这里往后都不用联网，想试的话现在就可以把网断开。

## 2. 把程序放进去

新建一个文件，名字叫 `my-ai.mjs`。

**Windows**（问你要不要新建，点「是」）

```powershell
notepad my-ai.mjs
```

**macOS、Linux**（`-w` 别漏，不然有的电脑会把长行折断）

```sh
nano -w my-ai.mjs
```

把下面这一整框复制进去。在网页上，框的右上角有个复制按钮。

```js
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
```

存好，关掉。记事本按 Ctrl+S，再关窗口；`nano` 先按 Ctrl+O，回车，再按 Ctrl+X。

不用全看懂。以后想改，先看最上面两块：「它是谁」是名字和脾气，「模型」是它拿什么想。

现在打开它：

```sh
node my-ai.mjs
```

**应该看到**

```text
阿灯在。记着你说过的 0 句话。模型：假模型，不联网
打字就能聊，问话带上问号。/later 一句话：给刚想起的事添上今天的看法。/all：看记下的全部。/quit：离开。
你：
```

「模型」是负责想、负责说的那一头，也就是大家说的大模型。这里先用一个**假模型**：它不会思考，只会把找到的记忆念出来。好处是什么都不用下载，正好先把记忆这件事看明白。第 6 步再换真的。

**不对怎么办**

- `Cannot find module`，后面跟着 `my-ai.mjs`：终端不在那个文件夹里，或者文件名不对。打 `ls` 看看有什么。没有 `my-ai.mjs`，先打 `cd ~/my-ai` 走回去；看到的是 `my-ai.mjs.txt`，打 `mv my-ai.mjs.txt my-ai.mjs` 改回来。
- `SyntaxError`：没复制全。把文件清空，重新复制一遍。
- 中文全是乱码：在记事本里点「另存为」，编码选 UTF-8，盖掉原来的。
- 「记忆库没装好」：第 1 步没装成，或者 `my-ai.mjs` 没和 `node_modules` 放在一起。

## 3. 第一天：告诉它一件事

在 `你：` 后面打字，回车。下面 `你：` 那几行是你打的，`阿灯：` 那行是它答的。

```text
你：今天在海边捡到一块蓝色的石头，放在窗台上了。
阿灯：好，我记下了。
你：/quit
```

`/quit` 是离开，程序就关了（按 Ctrl+C 也行）。刚才那句话已经存在硬盘上，`my-ai` 里多出来的 `data` 文件夹就是。

行首是 `你：` 的时候，你打的字都是说给它听的。要打别的命令，先 `/quit` 出来。

## 4. 第二天：再打开，它还记得

等到明天再做更有意思，现在接着做也一样。要是关过终端，重新打开以后先打 `cd ~/my-ai`，走回那个文件夹。

```sh
node my-ai.mjs
```

问它昨天的事：

```text
你：那块石头是什么颜色的？
阿灯：我记得。2026-12-24 20:30，你说：「今天在海边捡到一块蓝色的石头，放在窗台上了。」
```

今天你换了个想法。打 `/later`，空一格，写上今天的看法：

```text
你：/later 现在觉得，那可能是一块磨圆的玻璃。
（添好了，跟在「今天在海边捡到一块蓝色的石头，放在窗台上了。」后面。当时那句没动。）
```

再打 `/all`，看它记下的全部：

```text
你：/all
2026-12-24 20:30　你说：今天在海边捡到一块蓝色的石头，放在窗台上了。
　　当时答：好，我记下了。
　　后来想：现在觉得，那可能是一块磨圆的玻璃。（2026-12-25 09:10）
2026-12-25 09:09　你说：那块石头是什么颜色的？
　　当时答：我记得。2026-12-24 20:30，你说：「今天在海边捡到一块蓝色的石头，放在窗台上了。」
```

（日期是你自己做这一步的时间。）昨天的原话一个字没改，今天的看法接在它后面。当时怎么想，后来又怎么想，两样都在。

看完打 `/quit`。

**不对怎么办**

- 你问它，它只说「好，我记下了。」：句子末尾要有问号。假模型靠问号分辨你是在问，还是在说。
- 它说「没翻到对得上的」：它照着字面找。问话里带上当时说过的词，比如「石头」。

## 5. 搬家：换个文件夹，或者换台电脑

先在旧文件夹里，把记忆打成一个包。直接拷 `data` 文件夹也行，只是拷漏了看不出来；打成包的，装回去时会一个文件一个文件地核对。

```sh
node my-ai.mjs backup --out ../moving
```

**应该看到** 第二行是 `"ok": true`，第三行的 `"dir"` 是包放在哪里。把 `"dir"` 后面那对引号里的字**整串复制下来**，等下要用：拿鼠标选中，Windows 按 Ctrl+C，macOS 按 Command+C，Linux 按 Ctrl+Shift+C。（Windows 上里面的斜杠是双的，照样复制，不用改。）

再建一个空文件夹，把程序拷过去。`data` 不用拷。

**Windows**

```powershell
mkdir ..\my-ai-2
Copy-Item my-ai.mjs, package.json, node_modules ..\my-ai-2 -Recurse
cd ..\my-ai-2
```

**macOS、Linux**

```sh
mkdir ../my-ai-2
cp -R my-ai.mjs package.json node_modules ../my-ai-2
cd ../my-ai-2
```

把记忆装回来，引号里换成刚才复制的那串：

```sh
node my-ai.mjs import --from "刚才复制的那串"
```

**应该看到** `"ok": true`。

核对一遍：打 `node my-ai.mjs` 打开它，再打 `/all`。当时的原话、后来的看法都在，就搬好了，打 `/quit` 出来。以后在新文件夹里聊；旧的先别删，用几天再说。

换一台电脑也是这样：那边装好 Node，把 `my-ai.mjs`、`package.json`、`node_modules` 和 `moving` 里的包用 U 盘拷过去，再 `import`，引号里写包在那台电脑上的位置。不用重新下载。

**不对怎么办**

- `File missing from export`（少文件）或 `Checksum mismatch`（内容对不上）：包没拷全，拷到一半断了。新文件夹里什么都没写进去，把包重新拷一遍，再打一次 `import`。
- `Not a whale-memory export directory`：路径不对，要一直写到 `memory-backup-` 开头的那个文件夹。
- `Target already has data`：这个文件夹里已经有记忆了。换一个空的。
- 「记忆库没装好」：`node_modules` 没拷全。删掉新文件夹，重新拷一遍。

## 6. 换成真的模型

很多模型认同一种问法，叫「兼容 OpenAI 接口」。只要它认这种问法，填三个「环境变量」就能接上。环境变量是在终端里先写好的几个设置，程序打开时会去看。

| 名字 | 填什么 |
|---|---|
| `MY_AI_URL` | 模型的地址，写到 `/v1` 为止 |
| `MY_AI_MODEL` | 模型的名字 |
| `MY_AI_KEY` | 钥匙（API key）。模型在自己电脑上，就不用填 |

拿 [Ollama](https://ollama.com/) 举例，它能让模型在你自己的电脑上跑，免费。先装好它，再打 `ollama pull qwen3:4b` 下载一个模型（要联网，有几个 GB；电脑内存只有 8 GB 的，别挑比这个大的）。下载完，断网也能用。

**Windows**

```powershell
$env:MY_AI_URL = "http://localhost:11434/v1"
$env:MY_AI_MODEL = "qwen3:4b"
node my-ai.mjs
```

**macOS、Linux**

```sh
export MY_AI_URL="http://localhost:11434/v1"
export MY_AI_MODEL="qwen3:4b"
node my-ai.mjs
```

**应该看到** 第一行末尾的「假模型，不联网」变成了 `qwen3:4b，在 http://localhost:11434/v1`。记着的话还是原来那些：换的是模型，记忆没动。第一句会慢一点，它要先把模型读进内存。

真的模型会自己组织话，也会说错。拿不准就打 `/all`：`你说：` 后面是你的原话，一个字不差。

**不对怎么办**

- 第一行写的还是「假模型」：`MY_AI_URL` 打错了，或者是在别的窗口里填的。这几个设置只在当时那个窗口里有效，关掉就没了。
- `ECONNREFUSED`：那个地址上没有程序在听。Ollama 没开，打开它再说一遍。
- `404`：地址少了 `/v1`，或者模型的名字不对。打 `ollama list`，看看你有哪些。
- `401`：钥匙不对。
- 出错的那句没有记下来，修好以后要再说一遍。
- 想换回假模型：关掉这个窗口，开一个新的，再走回这个文件夹。

**用网上的模型之前，先知道一件事**：你每说一句，这句话、找到的几条记忆、最近的几句对话，都会发到那个地址。不想发出去，就用装在自己电脑上的。

要填钥匙，就照上面的样子多打一行：Windows 是 `$env:MY_AI_KEY = "你的钥匙"`，macOS、Linux 是 `export MY_AI_KEY="你的钥匙"`。别把钥匙写进 `my-ai.mjs`，以后把程序送给别人，钥匙会跟着送出去。

### 接口不一样，就把那个函数整个换掉

`my-ai.mjs` 里只有 `think` 这一个函数碰模型：它收到一串消息，交回一句话。不管你的模型是什么、用什么写的，能做到这件事就行。模型是一个 Python 程序的，[例子的说明](../examples/my-own-ai/README.md#换成你自己的模型)里有现成的写法。

试一下，看看它手里有什么。先留一份原来的：

```sh
cp my-ai.mjs my-ai-old.mjs
```

像第 2 步那样打开 `my-ai.mjs`，从 `async function think` 那一行，到它下面第一个顶格的 `}`，整段删掉，换成这样（`nano` 里删一行是按 Ctrl+K）：

```js
async function think(messages) {
  const memories = messages[0].content // 第一条：它的性格，加上找到的记忆
  const line = messages.at(-1).content // 最后一条：你刚打的那句
  return `你刚说「${line}」。我手里的记忆是这些：${memories}`
}
```

存好，再打 `node my-ai.mjs`，问它石头的事：模型换掉了，蓝色的石头还在。想换回原来的，打 `cp my-ai-old.mjs my-ai.mjs`。

## 7. 哪天断了网，或者我们不做了

把网断开，照第 3、第 4 步再聊一遍，它照样记得。第 5 步也不用网，再做一次的话，新文件夹换个没用过的名字，比如 `my-ai-3`。要用的东西都在这一个文件夹里，程序不会上网去找别的。

所以把它整个拷一份，存在别的地方，再打开拷出来的那份看一眼 `/all`。Node 的安装文件也留一份，换电脑时用得上。哪天这个项目没人管了，下载的网站也关了，你照样能打开它，接着昨天的话往下说。

**能带走的**

- **记忆**：`data` 文件夹。里面是普通的文字，一件事一行，用记事本就能打开看。原话在 `data/plugin-data/biomimetic-memory/self-experience.jsonl`。
- **程序**：`my-ai.mjs`，怎么改都行。
- **记忆库**：`node_modules` 文件夹。也是普通的文字，不挑 Windows、macOS 还是 Linux。MIT 许可，可以留着用，可以改，可以放进你自己的东西里。
- **一本能直接读的书**：打 `node my-ai.mjs book --out 我的书.md --title 阿灯记下的事`，全部记忆会排成一篇文章，不用任何程序也能读。

**还不能的**

- 真的模型不在这个文件夹里。换电脑要另外装、另外下载。
- 两台电脑各聊各的，之后合不成一份。
- 别的聊天软件里的记录，还不能直接导进来。
- 文件没有加密，打出来的包也一样，拿到的人就能看到。把程序送给别人时，别把 `data` 一起送出去。
- 它照着字面找。你当时说「石头」，后来问「那颗宝贝」，可能就找不到。

## 还想往下走

`node my-ai.mjs` 后面可以跟记忆库自带的命令。下面的 `<id>` 是每件事的编号，打第一条命令就能看到。填的时候，连尖括号一起换掉。

| 想做什么 | 打什么 |
|---|---|
| 看最近记下的事，带编号 | `node my-ai.mjs read --limit 20` |
| 把一条封起来，它就翻不到了（不会删掉） | `node my-ai.mjs seal --id <id>` |
| 封起来的那条，你自己还能看 | `node my-ai.mjs read --id <id> --sealed true` |
| 解开，它又能翻到了 | `node my-ai.mjs unseal --id <id>` |
| 平时留备份（留最近 7 份） | `node my-ai.mjs backup --out ../backups` |
| 看全部命令 | `node my-ai.mjs --help` |

封起来只管那一条。别的话里提过这件事的，或者它答话时念过这件事的，要分别封。帮助页里写的 `whale-memory`，在这里都换成 `node my-ai.mjs`。

- 小客户端和它的测试：[examples/my-own-ai](../examples/my-own-ai/README.md)
- 已经在用 Claude Desktop、Cursor 这类软件，想给它们接上记忆：[接到你的客户端](connect-zh.md)
- 想帮忙改这个项目：[参与这个项目](../CONTRIBUTING.md)

### 给写程序的人

想把记忆接进自己的 agent，不用经过这个小客户端，直接引用就行：

```js
import { selfExperience as memory, searchMemory, waking } from 'whale-memory-core'

const root = './xiaozhou'                                   // 数据根目录
const dir = './xiaozhou/plugin-data/biomimetic-memory'      // 记忆目录
const { id } = memory.addExperience(dir, { text: '今天读了灯塔那一章', thought: '一个人住会不会冷' })
memory.reviseExperience(dir, { id, thought: '后来才知道，他怕的是船看不见光' })
const found = searchMemory(dir, '灯塔那一章讲了什么？', { allows: () => true }) // found.text 原样交给模型
const morning = waking.buildWakingBlock(root, 'local:owner') // 每天第一次开口前给它看的一小段：昨天写的、还没弄完的事
```

接的时候守住三条：

1. **分清是谁的会话**：一对一和群聊用不同的会话键，`allows` 里判断哪些能给。醒来那一段只给一对一。
2. **群聊里少给它写入的工具**：别人可能哄它乱记。
3. **没找到就说不记得**：写进提示词，别让模型编。

`searchMemory` 还是实验接口，以后可能改名、改参数，接的时候把包的版本写死。

接下来看[接入指南](integrate-zh.md)、[宿主责任边界](host-boundary-zh.md)和[容易踩的坑](pitfalls.md)。命令行的全部用法在 [adapters/README.md](../adapters/README.md)。
