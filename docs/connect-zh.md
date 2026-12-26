# 接到你的客户端

你可以让客户端用 **stdio** 自动启动记忆服务。如果客户端只能填写服务地址，你可以自己启动 **Streamable HTTP** 服务。两种方式都需要 Node.js 20 或更高版本。

只需日常记忆工具时，你可以在启动参数里加 `--profile compact`。精简档提供查询细节、召回、翻读、写入和补记；配合 `--readonly true` 时只提供前三项。省略档位或指定 `--profile full` 使用完整工具集。

完整档中的 `memory_seal` 支持 `dryRun: true`。你可以先预览封存或解封；`sealed` 是目标状态，`noop` 表示按当前状态执行是否会省略追加。命令行可用 `then-later seal --id <id> --dry-run true`，解封时把 `seal` 换成 `unseal`。正式执行会再次核对当前状态。

使用 MCP 2025-03-26 时，stdio 在协商该版本后接受批量请求。无状态 HTTP 要在每个批量请求里带上 `MCP-Protocol-Version: 2025-03-26`。通知没有回复。

## 用 stdio 连接

在客户端新增一个 MCP 服务器，按下面的表填写，再保存并连接。

| 表单项 | 填什么 |
| --- | --- |
| 名称 | `then-later` |
| 连接类型 | `Stdio` |
| 启动命令 | `npx` |
| 启动参数 | 第一行填 `-y`，第二行填 `then-later-mcp` |
| 工作目录、环境变量 | 初次使用可以留空 |

客户端如果提供 JSON 配置，你可以把下面的条目加到 `mcpServers`。在终端运行同一个服务的命令是 `npx -y then-later-mcp`。

`then-later-mcp` 就是 `then-later` 里的 MCP 服务，两个包版本号相同。这个库以前叫 whale-memory，那时写好的配置照样能用，不用改，见[改名说明](renamed-zh.md)。

```json
{
  "mcpServers": {
    "then-later": {
      "command": "npx",
      "args": ["-y", "then-later-mcp"]
    }
  }
}
```

这段 JSON 写进哪个文件，看你用的客户端（2026 年 12 月按各家自己的说明核对）。文件里已经有别的服务时，只把 `then-later` 那一项加进去，别整个覆盖。

| 客户端 | 写进哪个文件 | 要留意的 |
| --- | --- | --- |
| Claude Desktop | 设置 → Developer → Edit Config 会打开它。Windows：`%APPDATA%\Claude\claude_desktop_config.json`；macOS：`~/Library/Application Support/Claude/claude_desktop_config.json` | 存好以后完全退出，再打开 |
| Cursor | 所有项目都用：`~/.cursor/mcp.json`；只给一个项目用：项目里的 `.cursor/mcp.json` | 它的说明把 `type` 列为必填。连不上时，在 `"command"` 上面加一行 `"type": "stdio",` |
| VS Code（Copilot） | 所有项目都用：`~/.copilot/mcp-config.json`；只给一个项目用：项目根目录的 `.mcp.json` | 加上 `"type": "stdio",` 和 `"tools": ["*"],` 两行。旧的 `.vscode/mcp.json` 最外层用的是 `servers`，这段 JSON 不能直接贴进去 |

`~` 是你的用户文件夹，Windows 上是 `%USERPROFILE%`。

Windows 客户端如果启动不了 `npx`，可以把启动命令改为 `cmd`，参数依次填 `/c`、`npx`、`-y`、`then-later-mcp`，每行一个。连接后打开客户端的工具列表，找到 `memory_read` 就可以试着翻读记忆了。

工具参数按工具表里写的类型核对。类型不对或字段名拼错时，调用会报错并说出认得的名字，不会当成别的意思去做。MCP 的 `memory_read` 把 `null` 和 `{"limit":null}` 都当没给。本机 HTTP 的同名接口两种都回 400。MCP 的 `memory_search` 传 `{"query":"甲","limit":null}` 仍报 `SEARCH_ARG_INVALID`。

同一工具用相同参数连续失败时，从第三次起，回执中的 `repeatFailures` 会给出连续失败次数。你可以按错误信息调整参数，或停止重试。

### 已经下载了源码压缩包

解压后，你可以在同一张 Stdio 表单里把启动命令填为 `node`，启动参数只填一行，把 `packages/core/bin/mcp.mjs` 的**完整路径**贴进去。例如，你把源码解压到了 `D:\apps\then-later`，就填：

```text
D:\apps\then-later\packages\core\bin\mcp.mjs
```

在 JSON 字符串里，每个反斜杠写成 `\\`。使用完整路径时可以把工作目录留空。

## 记忆存在哪里

**数据别放在程序文件夹里。** 你可以单独备份数据目录，升级时直接替换程序文件夹。

| 系统 | 新用户的默认数据目录 |
| --- | --- |
| Windows | `%USERPROFILE%\.then-later\data` |
| macOS / Linux | `~/.then-later/data` |

服务会自动创建目录，并把实际使用的完整路径写到启动日志（stderr）。如果服务的工作目录下已经有 `data/plugin-data/`，它会继续使用那里的 `data`，旧记忆仍然能读到。改名以前就在用默认目录的，也接着用原来那个。

你可以在启动参数末尾追加 `--data`，下一行填数据根目录的完整路径，例如 `D:\ThenLaterData`。数据根目录就是包含 `plugin-data` 的那一层。也可以在客户端的环境变量中设置 `THEN_LATER_DATA_DIR`。同时配置时优先用 `--data`。想搬走已有记忆时，先停止服务，把整个数据根目录复制到新位置，再改配置并重新连接。

## 用 HTTP 地址连接

在客户端所在的电脑打开终端，运行下面的命令，连接期间保持终端开启。

```sh
npx -y then-later-mcp --http 7777
```

在客户端选择 **Streamable HTTP**（有些表单写作 **HTTP**）。地址填 `http://127.0.0.1:7777/mcp`。添加一个名为 `Authorization` 的请求头，值填启动日志中 `Bearer` 开头的整段内容，保留中间的空格。你可以用 `--http 127.0.0.1:7777` 显式指定本机回环地址。

首次启动会在数据目录的上一级生成 `mcp-token`，以后启动会复用它。使用默认目录时，Windows 上的文件是 `%USERPROFILE%\.then-later\mcp-token`，macOS / Linux 上是 `~/.then-later/mcp-token`。你也可以用 `--token-file <文件路径>` 指定令牌文件，或者设置 `THEN_LATER_MCP_TOKEN`。服务先用指定文件，再用环境变量，最后才使用默认文件。

只有客户端不能设置请求头时，才选用 `http://127.0.0.1:7777/mcp?token=<令牌>`。将占位符替换成 URL 编码后的令牌。带令牌的地址可能出现在历史记录和日志里，请把它当作密码保管。

## 用本机模型核对召回

你可以启动 llama.cpp 的 `llama-server`，让角色通过 `memory_recall_local` 查找相关原文。如果一个端口挂了多个模型，可以使用 llama-swap 或 `llama-server` 自带的路由模式。路由要把 chat 请求中的 `grammar`、`logprobs` 和 JSON 结构输出设置原样转给 `llama-server`。

| 环境变量 | 你可以填什么 |
| --- | --- |
| `THEN_LATER_LOCAL_RECALL_PORT` | 本机模型或路由监听的端口。设置后完整档会出现 `memory_recall_local` |
| `THEN_LATER_LOCAL_RECALL_MODEL` | 路由配置里的模型名称或别名。每次 chat 请求都会带上这个名称；单模型入口可以留空 |
| `THEN_LATER_LOCAL_RECALL_TOKEN` | 本机模型入口需要的 Bearer 令牌，只填令牌本身 |

用 stdio 时，在客户端的环境变量表单里填写这些值并重启连接。用 HTTP 时，在启动记忆服务的终端里设置后再启动。模型令牌只发往指定的推理端口，`THEN_LATER_MCP_TOKEN` 用来连接记忆服务。

## 让 memory_search 也按意思找

本机开着 Ollama、llama-server 这类能算向量的服务时，可以再设两个环境变量（0.48 起），填的地方跟上面一样：

| 环境变量 | 你可以填什么 |
| --- | --- |
| `THEN_LATER_EMBED_PORT` | 服务监听的端口，Ollama 默认是 `11434` |
| `THEN_LATER_EMBED_MODEL` | 模型的名字，比如 `bge-m3` |

设了以后，库里没封存的原文会发给这个本机服务去算，记忆目录里多一个 `meaning-vectors.v1.jsonl`（一万条短记录约 17 MB）。不想要就别设。细节见 [MCP 说明](../adapters/mcp/README.md#也按意思找)。
