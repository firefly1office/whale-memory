# 改名了：whale-memory → then-later

> [English](en/renamed.md) · 中文（本页）

这个库以前叫 whale-memory，现在叫 **then-later**：*then* 是当时的原话，*later* 是后来的看法。换的只有名字。

## 从 0.42 的 SQLite 升级

**先停掉所有旧进程。** 不要让 0.42 和新版同时写同一个 SQLite 库。停写后，保留整个记忆目录的副本，包括库、旁文件、撤回记录和审计。

如果用过 `dualWrite: false`，有些经历和事件只进了 SQLite。新版直接读文件会漏，封存历史不一致时还会拒读。先用 **0.42** 导出成文件。普通 `export` 只打包，不会补齐文件。`exportMemory` 只给经历视图，连封存备注也不带。

用 0.42.0 源码里的 `packages/core/lib/sqlite-store.js`，在副本上调用 `readSnapshot(记忆目录)`。这是内部函数。实测可按下面的方式导全该版的经历和六类事件。

1. 确认 `records.bad` 和每个 `events[kind].bad` 都为 0。读失败、有坏行或文件另有独立写入，先停下核对，别覆盖。
2. 在另一个空目录，按原顺序把 `records.rows` 写到 `self-experience.jsonl`。遍历 `KIND_NAMES`，把 `events[kind].rows` 写到 `EVENT_KINDS[kind].file`。每行一个 JSON 对象，用 UTF-8，行末换行。
3. 与库逐行核对。另从副本带上撤回记录、审计和其余未由快照导出的文件，别带旧库及其旁文件。用新版文件后端核实经历、后记和封存，再决定是否迁移回 SQLite。

## 已经在用的其它情况

照常升级就行。下面这些都还照样：

| 你在用的 | 升级以后 |
| --- | --- |
| 包 `whale-memory-core`、`whale-memory-mcp` | 每个新版本都接着发。里面只剩一层壳，干活的是 then-later |
| 代码里 `import … from 'whale-memory-core'` | 拿到的就是 then-later 里的同一个东西 |
| 命令 `whale-memory`、`whale-memory-mcp`、`whale-memory-serve`、`whale-demo` | 照样能跑。说明和报错里写着 `then-later` 的地方，照旧打 `whale-memory` |
| 客户端里的 MCP 配置，写包名的、写文件路径的 | 照样起得来 |
| `WHALE_` 开头的环境变量 | 照样认 |
| 存下的记忆，默认在 `~/.whale-memory/data` | 没动过，还在原来的地方，接着用 |
| 打过的备份 | 新版本装得回来；新版本打的，旧版本也装得回来 |
| 照教程做的 `my-ai.mjs`，Python 里的 `whale_memory` | 照样能用 |

仓库的旧网址会自己跳到新的。

## 想换成新名字

不急。除了环境变量，先换哪样都行。

### 代码

在你的项目文件夹里打：

```sh
npm uninstall whale-memory-core
npm install then-later
```

再把代码里的 `whale-memory-core` 都换成 `then-later`。后面跟着的不变，比如 `whale-memory-core/book` 换成 `then-later/book`。

照教程做过 `my-ai.mjs` 的，里面的 `bin/whale-memory.mjs` 也要换成 `bin/cli.mjs`，不然聊天照常，备份和导入打不开。

### 命令

| 以前 | 现在 | 没装也能跑 |
| --- | --- | --- |
| `whale-memory` | `then-later` | `npx -y then-later` |
| `whale-memory-mcp` | `then-later-mcp` | `npx -y then-later mcp` |
| `whale-memory-serve` | `then-later-serve` | `npx -y then-later serve` |
| `whale-demo` | `then-later-demo` | `npx -y then-later demo` |

### MCP 配置

把 `whale-memory-mcp` 换成 `then-later-mcp`。以前写的是 `whale-memory-core` 的，也换成 `then-later-mcp`：

```json
{
  "mcpServers": {
    "whale-memory": {
      "command": "npx",
      "args": ["-y", "then-later-mcp"]
    }
  }
}
```

- `"whale-memory"` 那一行是你自己起的名字，不用动。改了它，有的客户端会当成新接的服务，点过的「允许」要重新点。
- 别只写 `then-later`：它后面不跟 `mcp`，就只印一页说明。

### 环境变量

**旧名字一直认，拿不准就别换。** 要换，先把用着它的程序都升级了。没升级的只认旧名字，换了以后它会悄悄用回默认目录，看着像记忆没了。

开头的 `WHALE_` 换成 `THEN_LATER_`，后面不变，比如 `WHALE_LANG` 换成 `THEN_LATER_LANG`。两个都设着，认新的。

下面这些只认旧名字，别换：

- 以前拷出去的 `my-ai.mjs`、`whale_memory.py`、`whale_memory_http.py`：它们是你自己的文件，升级包不会改到。
- 留白书桌的 `WHALE_DESK_DATA`。

新版和这些文件一起用、读同一份记忆的，`WHALE_DATA_DIR` 和 `THEN_LATER_DATA_DIR` 都设上，写同一个地方。

数据目录要当心：`THEN_LATER_DATA_DIR` 和 `WHALE_DATA_DIR` 都设着，又不是同一个地方，程序会停下来请你去掉一个，免得写进别的库。

### 记忆放在哪儿

判断哪个目录有记忆时，按磁盘能否用标准文件名打开来认。比如在不区分大小写的盘上，旧库里的 `SELF-EXPERIENCE.JSONL` 也算。

不用搬。真想挪到新的默认位置 `~/.then-later/data`，照[我要搬家](storage-files-zh.md#我要搬家)做：先停掉用着它的程序，把整个 `data` 文件夹拷过去，再打开。两边都有记忆的时候，用新的那边，MCP 服务启动时会说一声旧的那边没用上。

搬之前，把用着它的程序都升级了：没升级的不认识新位置，会接着往旧的那边写。

搬完，确认新的那边都对，再把旧的 `~/.whale-memory/data` 挪走或删掉。留着它，哪天把新的那边清空了，下次启动又会用回旧的那份。

只动 `data` 这一层。`~/.whale-memory` 别整个删掉，留白书桌的东西也在里面。

### Python、Docker、克隆下来的仓库

- **Python**：`whale_memory.WhaleMemory` 换成 `then_later.ThenLater`，`whale_memory_http.WhaleMemoryHTTP` 换成 `then_later_http.ThenLaterHTTP`，两个报错类也一样，`WhaleMemoryError` 换成 `ThenLaterError`。
- **Docker**：镜像名随便换。`-v` 后面的卷名照旧写原来的：记忆在那个卷里，换个名字就是一个空的。
- **克隆的仓库**：打 `git remote set-url origin https://github.com/firefly1office/then-later.git`。不换也拉得到。

## 有些地方还写着 whale

是特意留的：

- 备份包和导入记录里的 `whale-memory-export`、`whale-memory-import-journal` 是文件格式的记号，不是名字。改了，旧版本就读不了新打的备份。
- 留白书桌 `whale-desk`、两个小包 `whale-drafts` 和 `whale-emotion-intake`、给 DeepSeek Harness 的插件 `dsh-whale-memory`，这次没有改名。
- 更新日志和评测报告是当时写的，照原样放着。
- 封面上的鲸鱼：这个库最初是为鲸鲸写的。

npm 上还有一个 `whale-memory`，后面不带 `-core`，那是别人的包，别装错。
