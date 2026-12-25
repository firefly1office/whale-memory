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

## 这里有什么

| 文件 | 是什么 |
|---|---|
| `my-ai.mjs` | 中文的客户端 |
| `my-ai.en.mjs` | 同一份代码，文字是英文 |
| `my-ai.test.mjs` | 告诉它一件事，关掉，再打开，看它记不记得。两个假模型各走一遍。改过程序，跑一下 `node my-ai.test.mjs` |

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

After changing the program, run `node my-ai.test.mjs`. It tells the AI something, closes it, opens it again and checks that it remembers, once with each of two pretend models.

Everyone and everything in the example is made up. MIT licensed: take it, change it, put it in your own project.
