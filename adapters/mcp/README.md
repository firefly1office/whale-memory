# MCP 适配器

**这对角色意味着什么**：任何支持 MCP 的客户端（Claude Desktop、Claude Code、Cursor 等）都能直接用上这套记忆，不用再自己写命令行调用。规矩也一起带过去：写下的原文不改，想不起来就说想不起来，封存的事不被主动提起，没说出口的抽屉默认关着。

你可以用 Node.js 20 或更高版本启动服务。默认使用 stdio，只在本机运行。客户端使用 HTTP 地址时，你可以启用带令牌的 Streamable HTTP。两种传输共用同一组工具。表单、JSON 和源码压缩包的填法见[接到你的客户端](../../docs/connect-zh.md)。

## 启动

```sh
npx -y whale-memory-mcp
```

用 HTTP 时运行 `npx -y whale-memory-mcp --http 7777`，地址填 `http://127.0.0.1:7777/mcp`，并从启动日志复制 `Authorization` 请求头。

数据别放在程序文件夹里。新用户的数据默认保存在 `~/.whale-memory/data`；工作目录已有 `./data/plugin-data` 时沿用 `./data`。你可以用 `--data` 或 `WHALE_DATA_DIR` 指定包含 `plugin-data` 的目录。

| 开关 | 作用 |
| --- | --- |
| `--owner true` | 打开**没说出口的抽屉**（`memory_unsaid`），按 `local:owner` 处理。只在你自己的机器上、给角色自己用时才打开 |
| `--imagined true` | 再打开**想象的抽屉**（`memory_imagined`，0.40 起，测试功能），要和 `--owner true` 一起用。默认关闭：工具表里有它，但只是关着的一版（不收参数、不存东西，调用只返回测试提示和打开方法）；已经开着 `--owner` 的连接升级后也不会自动打开。打开之前，先按 [宿主边界](../../docs/host-boundary-zh.md) 第四节做到「整次调用不进会话下游」 |
| `--readonly true` | 只给读的工具；醒来块只看，不占用当天那一次 |

## 接到 Claude Code

```sh
claude mcp add whale-memory -- npx -y whale-memory-mcp
```

## 工具

| 工具 | 读 / 写 | 做什么 |
| --- | --- | --- |
| `memory_recall` | 读 | 按字面回想经历。提供同一会话的上轮话题 `context` 时默认用 hybrid。可显式选择实验模式 `ranker: "verified"`，在返回的 `items[].evidence` 中查看匹配原文。只查未封存的经历 |
| `memory_detail` | 读 | 核对具体细节。supported 提供有依据的值，related 给出相关经历原文，ambiguous 列出多条候选，unmatched 表示本次未查到。追问“后来怎么样了？”时，可用 `context` 传入同一会话的上轮话题 |
| `memory_recall_local` | 读 | 实验工具。宿主设置 `WHALE_LOCAL_RECALL_PORT` 后才会列出，将最多五条可见候选发送给本机推理进程。返回相关记录与原文片段 |
| `memory_recall_dual` | 读 | 主人模式且设置本机模型端口时可用。按层查原文，一般事件优先用已有核对路径，查空后用词面和向量补查。 |
| `memory_attention` | 读 | 同一主人服务的入站消息与唤醒入口。传入递增回合号，返回本回合可展示的一段原文或空块。 |
| `memory_read` | 读 | 按时间翻经历：当时写下的、后来的想法、没弄完的事。封存的默认不列，用 `id` 点名照给 |
| `memory_recap` | 读 | 这几天发生了什么（只列事实） |
| `memory_chapters` | 读 | 人生章节，以及每章有几条经历 |
| `memory_book` | 读 | 按章节排成的书（Markdown），封存的不收 |
| `memory_waking` | 读* | 今天第一次醒来时看的那一段；每天只出一次，`peek` 只看不占用 |
| `memory_write` | 写 | 记下一段经历。写下后原文永远不改 |
| `memory_revise` | 写 | 改主意了：追加今天的想法和现在的感觉 |
| `memory_unfinished` | 写 | 没弄完的事：`done` 想通 / `shelved` 先放下 / `reopen` 再接着想 |
| `memory_seal` | 写 | 封存 / 解封。不删除，只是不再被主动提起 |
| `memory_link` | 写 | 两段经历有关，亲手连起来（必须说为什么） |
| `memory_chapter` | 写 | 给一段日子起名字：`open` / `rename` / `close` |
| `memory_unsaid` | 写 | 没说出口的话（需要 `--owner true`） |
| `memory_imagined` | 写 | 测试功能。想象的以后：盼的、怕的、随便想想的（要 `--owner true --imagined true` 才打开；没打开时列出的是关着的一版，调用只返回打开方法）。不会自己出现，不能拿来证明事情发生过。list 一次最多 200 条（默认 50，给最近写下的），用 `limit` / `before` 翻页；本机 HTTP 服务（serve）第一版只列关着的一版 |

所有工具都有 `annotations`（`readOnlyHint` 等），结果里同时有文字和 `structuredContent`。`ok: false` 的结果会标 `isError: true`。

**故意不提供**：导入、导出、删除、改提示词、改设置。这些是高风险或不可逆的操作，留在 [CLI](../cli/memory-cli.mjs) 里由人来做。

## 安全边界

- **谁连上谁就能读写全部记忆**。MCP 客户端就是"受信的本机进程"，和 CLI 一样。不要把它接到别人能发消息的地方（比如群聊机器人），除非宿主自己先校验调用者。
- **抽屉默认不开**。`--owner true` 的意思是：这台机器、这个客户端就是角色和她最亲近的人。
- **stdout 只写协议消息**，启动信息写 stderr。启动时会创建数据目录。
