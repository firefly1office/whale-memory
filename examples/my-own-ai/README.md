# 一个记得昨天的 AI，就一个文件

中文 · [English](#english)

在终端里聊天。你说的话，它记在自己旁边的 `data` 文件夹里；关掉再打开，它还记得；你改了主意，就在那件事后面添一句。先用自带的假模型，不联网，不用账号。

第一次用，照[教程](../../docs/tutorial.md)从一个空文件夹走一遍。已经会用 npm 的，把 `my-ai.mjs` 拷进一个新文件夹，在那里跑：

```sh
npm install --prefix . whale-memory-core    # Windows 的 PowerShell 里写 npm.cmd
node my-ai.mjs
```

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

## 这里有什么

| 文件 | 是什么 |
|---|---|
| `my-ai.mjs` | 中文的客户端 |
| `my-ai.en.mjs` | 同一份代码，文字是英文 |
| `my-ai.test.mjs` | 告诉它一件事，关掉，再打开，看它记不记得。两个假模型各走一遍。改过程序，跑一下 `node my-ai.test.mjs`；把 `think` 整个换掉以后就试不了了，它靠的是那两个假模型 |

例子里的人和事都是编的。MIT 许可：可以拿走，可以改，可以放进你自己的项目。

## English

An AI that remembers yesterday, in one file. You chat in the terminal. It writes down what you say in the `data` folder next to it, still remembers after you close it, and lets you add a later thought under an old one. It starts with a pretend model, so there is no network and no account.

New to this? Follow the [tutorial](../../docs/en/tutorial.md) from an empty folder. If you already know npm, copy `my-ai.en.mjs` into a new folder and run this there:

```sh
npm install --prefix . whale-memory-core    # in PowerShell on Windows, write npm.cmd
node my-ai.en.mjs
```

To use your own model:

- If it has an OpenAI-compatible interface (Ollama does), set three environment variables: `MY_AI_URL` (the address, up to `/v1`), `MY_AI_MODEL` (the name) and `MY_AI_KEY` (not needed for a model on your own computer).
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

After changing the program, run `node my-ai.test.mjs`. It tells the AI something, closes it, opens it again and checks that it remembers, once with each of two pretend models. It needs the original `think`, so it cannot check a version where you replaced that function.

Everyone and everything in the example is made up. MIT licensed: take it, change it, put it in your own project.
