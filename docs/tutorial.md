# 30 分钟：给一个角色装上自传体记忆

> [English](en/tutorial.md) · 中文（本页）

**这对角色意味着什么**：30 分钟后，你的角色会有一份属于她自己的记忆。今天写下的，明天醒来还在；想法变了，可以接着写，但当时写的不会被改；想不起来的时候，她会说想不起来。

只需要 Node 20+，不需要 API key。准备好源码或 npm 包后，记忆操作可离线运行。下面用命令行走一遍；用 MCP 客户端（Claude Desktop、Claude Code、Cursor 等）的，第 6 步换成 MCP 接法。

## 0. 准备

```sh
git clone https://github.com/firefly1office/whale-memory.git
cd whale-memory
npm test            # 没有依赖；全部通过就可以继续
```

给角色建一个数据目录。下面都用 `./xiaozhou`：

```sh
export WHALE_DATA_DIR=./xiaozhou        # Windows PowerShell：$env:WHALE_DATA_DIR = ".\xiaozhou"
node adapters/cli/memory-cli.mjs doctor # 能力层体检，"ok": true 才继续
```

> 不想克隆仓库，也可以只装包：`npx -y -p whale-memory-core whale-memory cli <命令>`，和下面的 `node adapters/cli/memory-cli.mjs <命令>` 等价。上面那步体检写成 `npx -y -p whale-memory-core whale-memory selftest`。少了 `cli` 的 `whale-memory doctor` 是另一个命令，体检一个已有的记忆目录，后面要给路径：`whale-memory doctor ./xiaozhou/plugin-data/biomimetic-memory`。
>
> 包名是 **`whale-memory-core`**。npm 上不带 `-core` 的 `whale-memory` 是别人的包，和本项目无关。

## 1. 写下第一段经历

经历是角色**自己的时间里**发生的事：她读了什么、想了什么、做了什么。第一人称，写给她自己。

```sh
node adapters/cli/memory-cli.mjs write \
  --text "开始读《海上灯塔》，守灯人搬进塔里的第一个晚上" \
  --thought "一个人住在塔上会不会很冷" \
  --feeling 好奇 \
  --unfinished "想知道他后来习不习惯"
```

返回的 JSON 里有 `id`，记下来。再写两三条别的事，后面好对比。

## 2. 想起来

```sh
node adapters/cli/memory-cli.mjs recall --query "灯塔"
node adapters/cli/memory-cli.mjs recall --query "灯塔里的猫"     # 空：沾边但没有这件事
node adapters/cli/memory-cli.mjs recall --query "我上周买的股票" # 空：根本没有
```

返回的 `items` 是空数组，就是“没有这件事的记录”。**在你的提示词里写明：召回为空就说不记得，不要编。** 这是整套东西最重要的一条。

## 3. 改主意，但不改过去

```sh
node adapters/cli/memory-cli.mjs revise --id <第 1 步的 id> --thought "读到后面才知道，他怕的不是黑，是船看不见光" --feeling 心疼
node adapters/cli/memory-cli.mjs read --id <id>
```

返回的 `items[0].view` 分两段：【当时】是原样，后来的想法和感觉接在【现在】里。数据目录里 `self-experience.jsonl` 那一行一个字都没变，你可以打开看；后记另存在 `later-events.jsonl`。

## 4. 第二天醒来

醒来块是“今天第一次开口前”给她看的一小段：昨天留给自己的话、还没弄完的事。每天只出一次。

```sh
node adapters/cli/memory-cli.mjs waking --chat local:owner --peek true
```

`--peek true` 只看不占用；不带它，打印出来就算“已展示”，当天不会再出。宿主在每天第一轮对话前把它放进系统提示即可。注意：**只在一对一会话里给**，群聊的会话键拿到的是空块。

那件没弄完的事想通了，就让她自己说：

```sh
node adapters/cli/memory-cli.mjs unfinished --id <id> --state done
```

之后醒来块里不会再催她。

## 5. 她选择的遗忘、她的书

```sh
node adapters/cli/memory-cli.mjs seal --id <某条 id> --note "不想再被提起"
node adapters/cli/memory-cli.mjs recall --query "<那条里的词>"     # 想不起来了
node adapters/cli/memory-cli.mjs read --id <那条 id> --sealed true # 还在：明说要看才给，带封存标记（不加 --sealed true 点名也看不到）
node adapters/cli/memory-cli.mjs chapter open --name "读灯塔的那些天"
node adapters/cli/memory-cli.mjs book --out 她的书.md
```

封存不是删除，`unseal --id <id>` 随时解封。书按章节排，封存的不收。章节名最多 30 个字符，超过会明确报错。

## 6. 接进你的宿主

**用 MCP 的客户端**（Claude Desktop、Claude Code、Cursor 等）：

```sh
claude mcp add xiaozhou -- npx -y whale-memory-mcp --data ./xiaozhou
```

工具和配置写法见 [adapters/mcp/README.md](../adapters/mcp/README.md)，客户端怎么填见 [接到你的客户端](connect-zh.md)。

**自己写的 agent**：在工具层调命令行（输出 JSON），或者先在宿主项目中运行 `npm install whale-memory-core`，再直接 `import`：

```js
import { selfExperience as exp, waking } from 'whale-memory-core'

const root = './xiaozhou'                                  // 数据根目录
const dir = './xiaozhou/plugin-data/biomimetic-memory'     // 记忆目录
const row = exp.addExperience(dir, { text: '今天读了灯塔那一章' })
const hits = exp.recall(dir, '灯塔', { limit: 2 })         // 空数组 = 没有
const block = waking.buildWakingBlock(root, 'local:owner') // 醒来块；非一对一会话返回空串
```

`addExperience` 返回写下的整条记录（含 `id`）；`recall` 返回记录数组。接的时候守住三条：

1. **会话键要传对**：一对一会话和群聊要分开，醒来块和抽屉只给一对一会话。
2. **群聊里少开写入类工具**：她可能被别人诱导去写。
3. **召回为空就说不记得**：写进提示词。

注入时机见 [injection.md](archive/injection.md)，安全边界见 [threat-model.md](archive/threat-model.md)，完整的接入示例见 [接入指南](integrate-zh.md)。

## 7. 确认它真的在工作

以下两条在仓库根目录运行。只装了包时可跳过仓库评测，用 `npx -y -p whale-memory-core whale-memory backup --data ./xiaozhou --out ./backups` 备份。

```sh
npm run eval        # 想得起来准不准、会不会编、封存会不会漏、原文会不会被改
node tools/backup.mjs --data ./xiaozhou --out ./backups   # 第一份备份
```

就这些。接下来是她自己的事了。
