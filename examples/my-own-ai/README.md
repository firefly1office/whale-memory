# 一个记得昨天的聊天程序，就一个文件

中文 · [English](#english)

在终端里聊天。你说的话，它记在自己旁边的 `data` 文件夹里；关掉再打开，它还记得。你改了主意，就在那件事后面添一句；说错了，就把那句收起来。先用自带的假模型，不联网，不用账号。

打 `/收起` 只收起刚说的这一条。以前的回答要是复述过它，那几条还在，仍可能发给模型。用 `/收起 关键词` 再查，比如 `/收起 石头`。每次会收起一条。重复打，直到看到「没有这样一句」。打 `/放回` 能放回最后收起的那条。

刚学编程的，照[教程](../../docs/tutorial.md)从一个空文件夹走一遍。已经会用 npm 的，新建一个文件夹，在里面跑：

```sh
npm install --prefix . then-later    # Windows 的 PowerShell 里写 npm.cmd
cp node_modules/then-later/examples/my-ai.mjs .
node my-ai.mjs
```

程序跟记忆库是一起装的，源文件在 [packages/core/examples](../../packages/core/examples)，这里只放说明：

| 文件 | 是什么 |
|---|---|
| `my-ai.mjs` | 中文的客户端 |
| `my-ai.en.mjs` | 同一份代码，文字是英文 |
| `my-ai.test.mjs` | 告诉它一件事，关掉，再打开，看它记不记得。再收起一句没被复述过的话，看它还翻不翻得到。两个假模型各走一遍。改过程序，把它拷到旁边，跑一下 `node my-ai.test.mjs`。把 `think` 整个换掉以后就试不了了，它靠的是那两个假模型 |

## 换成你自己的模型

- 兼容 OpenAI 接口的（比如 Ollama），设三个环境变量就行：`MY_AI_URL`（地址，写到 `/v1` 为止）、`MY_AI_MODEL`（名字）、`MY_AI_KEY`（钥匙，模型在自己电脑上就不用填）。
- 别的接口，把 `think(messages)` 整个重写：它收到一串消息，交回一句话。别的地方不用动。

比如你的模型是一个 Python 程序，就把 `think` 换成这样：

```js
import { execFileSync } from 'node:child_process'

async function think(messages) {
  // 'python' 写成你平时打的那个：Windows 上也可能是 'py'，macOS、Linux 上多半是 'python3'
  return execFileSync('python', ['-X', 'utf8', 'my_model.py'], { input: JSON.stringify(messages), encoding: 'utf8' }).trim()
}
```

旁边放一个 `my_model.py`，它打印出来的就是回答：

```python
import json, sys

messages = json.load(sys.stdin)  # 第一条是性格和找到的记忆，最后一条是你刚打的那句
print("你刚说：" + messages[-1]["content"])  # 这一行换成你的模型
```

## 直接用记忆库

想把记忆接进自己的程序，不用经过这个小客户端：

```js
import { selfExperience as memory, searchMemory, waking } from 'then-later'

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

`searchMemory` 还是实验接口，以后可能改名、改参数，接的时候把包的版本写死。接下来看[接入指南](../../docs/integrate-zh.md)、[宿主责任边界](../../docs/host-boundary-zh.md)和[容易踩的坑](../../docs/pitfalls.md)。

例子里的人和事都是编的。MIT 许可：可以拿走，可以改，可以放进你自己的项目。

## English

A chat program that remembers yesterday, in one file. You chat in the terminal. It writes down what you say in the `data` folder next to it and still remembers after you close it. When you change your mind, you add a later thought under the old one; when you say something wrong, you hide that line. It starts with a pretend model, so there is no network and no account.

Type `/hide` to hide only the last line. Earlier replies that repeated it are still there. They may still be sent to the model. Try `/hide keyword` with a word from that line, like `/hide stone`. Each try hides one match. Repeat until you see `No line like that`. Type `/unhide` to bring back the last line you hid.

New to programming? Follow the [tutorial](../../docs/en/tutorial.md) from an empty folder. If you already know npm, make a new folder and run this there:

```sh
npm install --prefix . then-later    # in PowerShell on Windows, write npm.cmd
cp node_modules/then-later/examples/my-ai.en.mjs my-ai.mjs
node my-ai.mjs
```

The program is installed together with the memory library. Its source is in [packages/core/examples](../../packages/core/examples): `my-ai.en.mjs` in English, `my-ai.mjs` in Chinese (the same code), and `my-ai.test.mjs`.

To use your own model:

- If it offers the OpenAI-compatible API (Ollama does), set three environment variables: `MY_AI_URL` (the address, up to `/v1`), `MY_AI_MODEL` (the name) and `MY_AI_KEY` (not needed for a model on your own computer).
- For anything else, rewrite `think(messages)`. A list of messages goes in and one reply comes out. Leave the rest as it is.

Say your model is a Python program. Replace `think` with this:

```js
import { execFileSync } from 'node:child_process'

async function think(messages) {
  // write 'python' the way you type it: it may be 'py' on Windows, and is usually 'python3' on macOS and Linux
  return execFileSync('python', ['-X', 'utf8', 'my_model.py'], { input: JSON.stringify(messages), encoding: 'utf8' }).trim()
}
```

Put a file called `my_model.py` next to it. Whatever it prints is the reply:

```python
import json, sys

messages = json.load(sys.stdin)  # the first one is the character and the memories found, the last one is the line you typed
print("You said: " + messages[-1]["content"])  # put your model here
```

After changing the program, copy `my-ai.test.mjs` next to it and run `node my-ai.test.mjs`. It checks that the program remembers after you close and reopen it. Then it hides a line that no reply has repeated and checks that it stays hidden. It tries both pretend models. It needs the original `think`, so it cannot check a version where you replaced that function.

To put the memory into your own program, you do not need this client. Import the library directly:

```js
import { selfExperience as memory, searchMemory, waking } from 'then-later'

const root = './xiaozhou'                                   // data root
const dir = './xiaozhou/plugin-data/biomimetic-memory'      // memory directory
const { id } = memory.addExperience(dir, { text: 'Read the lighthouse chapter today', thought: 'Is it cold, living there alone?' })
memory.reviseExperience(dir, { id, thought: 'Now I know: he was afraid the ships could not see the light' })
const found = searchMemory(dir, 'What was in the lighthouse chapter?', { allows: () => true, lang: 'en' }) // give found.text to the model as it is
const morning = waking.buildWakingBlock(root, 'local:owner', { lang: 'en' }) // a short block for the first conversation of the day: yesterday's entries, what is unfinished
```

Hold to three rules:

1. **Know whose conversation it is.** Use different session keys for one-to-one conversations and group chats, and decide in `allows` what may be read. The waking block is for one-to-one conversations only.
2. **Give it fewer writing tools in group chats.** Other people may talk it into writing things down.
3. **If nothing is found, it says it does not remember.** Put that in the prompt; do not let the model make things up.

`searchMemory` is still experimental: its name and options may change, so pin the version of the package. Next: [pitfalls](../../docs/en/pitfalls.md), [limits](../../docs/en/limits.md), and the [integration guide](../../docs/integrate-zh.md) (Chinese).

Everyone and everything in the example is made up. MIT licensed: take it, change it, put it in your own project.
