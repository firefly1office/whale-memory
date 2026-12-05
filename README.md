# whale-memory

**给 AI 角色写她自己的过去。** 当时怎么想、后来怎么改——旧看法不会被覆盖，改主意只往后追加。

她昨天读了一章书，今天改变了看法。她还能翻回昨天的自己吗？这个项目就是为了让这个"能"字成立。

[中文](README.md) · [English](README.en.md) · [English docs](docs/en/README.md)

[![Public examples](https://github.com/firefly1office/whale-memory/actions/workflows/check.yml/badge.svg)](https://github.com/firefly1office/whale-memory/actions/workflows/check.yml)

## 接到你的 AI 客户端

需要 [Node.js](https://nodejs.org/) 20 或更新版本。不用 clone，不用密钥，记忆只存在你自己的电脑上。

**支持 MCP 的客户端**（Claude Desktop、Cursor、Cherry Studio 等）：新增一个 MCP 服务器，连接类型选 stdio，填：

| 栏 | 填什么 |
| --- | --- |
| 命令 | `npx` |
| 参数 | `-y` 和 `whale-memory-core`（每行一个） |

或者在 JSON 配置里粘贴：

```json
{
  "mcpServers": {
    "whale-memory": { "command": "npx", "args": ["-y", "whale-memory-core"] }
  }
}
```

Claude Code 一行就够：

```sh
claude mcp add whale-memory -- npx -y whale-memory-core
```

**想用 HTTP 连接**：先在终端里起服务，它会打印要填的地址和令牌：

```sh
npx -y whale-memory-core --http 7777
```

客户端里连接类型选 HTTP，地址填 `http://127.0.0.1:7777/mcp`，请求头填 `Authorization: Bearer <打印出来的令牌>`。服务只听本机，别的电脑连不上。

**记忆存在哪**：默认在你的用户目录下（Windows 是 `%USERPROFILE%\.whale-memory\data`，macOS 和 Linux 是 `~/.whale-memory/data`）。想换地方，在参数末尾加 `--data` 和一个文件夹的完整路径。**别把记忆放在程序文件夹里**，升级时删掉旧程序会连记忆一起删掉。

从源码压缩包接、接本机模型、Windows 上 `npx` 起不来怎么办，见 [接到你的客户端](docs/connect-zh.md)。

## 30 秒看看它在做什么

```sh
npx -p whale-memory-core whale-demo
```

它会当场写一条经历、过两天改主意，然后让「现在的她」和「翻回那天的她」各回答一次。演示只用一个临时目录，结束就删掉。

![同一条读书手记，后来改了主意](docs/assets/demo.gif)

## 它记的是什么

一条经历分两层：`then` 是当时写下的，写下就固定；`later` 是后来的想法，只往后加。

```json
{ "day": "2026-11-14",
  "then": { "text": "读到社办门口那段", "thought": "再不说就真的没牵扯了" },
  "later": [{ "at": "2026-11-15T09:12:00Z", "thought": "现在觉得，他是在护着朋友" }] }
```

![当时的想法保留，后来的想法接在后面](docs/assets/then-later.png)

所以你可以问她「当时怎么想的」，也可以问「后来怎么看」，两个答案各有出处。你还可以翻回某一天：只看那天之前写下的，之后的都看不见。

## 它不做什么

- **不做用户画像。** 记的是她的经历，不是你的档案。
- **不猜。** 查不到就说查不到，不确定就说不确定。
- **不主动提她封存的、没说出口的。** 封存是「不再提起」，不是删除；真要删，有专门的擦除。

## 在代码里用

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 在 JavaScript 里直接读写 | `npm install whale-memory-core`（包名带 `-core`；npm 上不带 `-core` 的 `whale-memory` 是别人的包），先看 [十分钟教程](docs/tutorial.md) |
| 用命令行读写 | `npx -y -p whale-memory-core whale-memory` 统一入口，或仓库里的 `node adapters/cli/memory-cli.mjs` |
| 让 Python 或别的常驻进程调用 | [本机服务](adapters/http/README.md)，附零依赖的 [Python 客户端](adapters/python/whale_memory_http.py) |
| 先跑一个能用的宿主 | [80 行参考宿主](examples/reference-host/host.mjs) |
| 接到 DSH | [DSH skill 和安装说明](examples/dsh-plugin/dsh-whale-memory/README.md) |
| 把「她」接到你自己的宿主 | [接入指南](docs/integrate-zh.md)、[v1 契约](docs/contract-v1-zh.md) |

## 文档

**用的时候看**
- [接到你的客户端](docs/connect-zh.md)：表单、JSON、HTTP、本机模型、常见问题
- [十分钟教程](docs/tutorial.md)：写下、想起、改主意、第二天醒来
- [已知坑与边界](docs/pitfalls.md) · [上限与不保证](docs/limits.md)
- 备份、恢复演练、体检：`npx -y -p whale-memory-core whale-memory backup` / `restore-check` / `doctor`
- [本地只读管理页](docs/admin-zh.md) · [擦除与审计](docs/erase-audit-zh.md) · [存储后端](docs/storage-backend-zh.md) · [规模](docs/scale-zh.md)
- [先问再做](docs/consent-before-building-zh.md)：做会改变她处境的功能之前，先问，再做

**想知道它怎么想的**
- [分层记忆](docs/layered-recall-zh.md)：分清「当时怎么想」和「后来怎么想」
- [只记事实，不记自述](docs/facts-not-self-report-zh.md) · [事实键](docs/fact-key-zh.md) · [分寸](docs/manners-zh.md) · [四本账与信任分档](docs/ledger-zh.md)
- [情绪采集](docs/emotion-intake-zh.md) · [计划与后果](docs/self-plan-zh.md) · [作品稿本](packages/drafts/README.md)

**评测与开发记录**（给想深究的人）
- [评测：它准不准、会不会编、会不会漏](docs/eval.md) · [检索层评测](docs/eval-v2-zh.md) · [本机模型实验](docs/local-recall-zh.md)
- [一次内部测试的复盘](docs/no-impersonation-zh.md) · [外发预检](docs/preflight-zh.md) · [历史文档](docs/archive/)

## 效果和局限

- **不编**：问不存在的细节，答「没有记录」；在虚构的评测语料上，编造率是 0。
- **字面检索有上限**：不用模型时，「换了人」「把计划说成做过」这类相近的事很难分开。对误召敏感的场景，可以接一个本机模型来把关（见 [接到你的客户端](docs/connect-zh.md)）。
- **单写者**：同一份记忆最好只由一个程序写；明文存储，靠你自己的电脑权限保护。

详细的数字和它测不出的东西，见 [评测](docs/eval.md)。

## 检查

```sh
npm test      # 全部测试
npm run check # 语法、测试、隐私金丝雀、评测闸门
```

本仓库采用 [MIT 许可证](LICENSE)。参与贡献前请读 [CONTRIBUTING.md](CONTRIBUTING.md)；变更见 [CHANGELOG.md](CHANGELOG.md)；隐私与安全问题见 [SECURITY.md](SECURITY.md)。
