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
| `--profile compact` | 只列出 `memory_detail`、`memory_recall`、`memory_read`、`memory_write` 和 `memory_revise`，只读时只列前三项。默认 `full` |
| `--readonly true` | 只给读的工具；醒来块只看，不占用当天那一次 |
| `--similar-check false` | 关掉 `memory_write` 的写前比相近（默认开着，见下面「一件事记一次」） |

开关拼错（`--read-only`）、只写一个横线、少了横线、同一个写两次，都直接报错退出，不会悄悄忽略。`--help` 看全部开关。

## 接到 Claude Code

```sh
claude mcp add whale-memory -- npx -y whale-memory-mcp
```

## 工具

| 工具 | 读 / 写 | 做什么 |
| --- | --- | --- |
| `memory_recall` | 读 | 按字面回想经历。提供同一会话的上轮话题 `context` 时默认用 hybrid。可显式选择实验模式 `ranker: "verified"`，在返回的 `items[].evidence` 中查看匹配原文。只查未封存的经历 |
| `memory_detail` | 读 | 核对具体细节。supported 提供有依据的值，related 给出相关经历原文，ambiguous 列出多条候选，unmatched 表示本次未查到。追问“后来怎么样了？”时，可用 `context` 传入同一会话的上轮话题 |
| `memory_recall_local` | 读 | 实验工具。完整档下宿主设置 `WHALE_LOCAL_RECALL_PORT` 后才会列出，将最多五条可见候选发送给本机推理进程。返回相关记录与原文片段 |
| `memory_recall_dual` | 读 | 主人模式且设置本机模型端口时可用。按层查原文，一般事件优先用已有核对路径，查空后用词面和向量补查。 |
| `memory_attention` | 读 | 同一主人服务的入站消息与唤醒入口。传入递增回合号，返回本回合可展示的一段原文或空块。 |
| `memory_read` | 读 | 按时间翻经历：当时写下的、后来的想法、没弄完的事。封存着的不给，用 `id` 点名也不给，也不报封存了几条（0.43 起；MCP 没有读取封存内容的选项，要看用命令行 `read --sealed true`）。引用的那条在这条写下之后又添了后记时，带 `refsUpdated`（`id`、`count`、`latest`） |
| `memory_recap` | 读 | 这几天发生了什么（只列事实） |
| `memory_chapters` | 读 | 人生章节，以及每章有几条经历 |
| `memory_book` | 读 | 按章节排成的书（Markdown），封存的不收 |
| `memory_waking` | 读* | 今天第一次醒来时看的那一段；每天只出一次，`peek` 只看不占用 |
| `memory_write` | 写 | 记下一段经历。写下后原文永远不改。最近记过相近的一条时先不写、请它确认（`confirm`） |
| `memory_revise` | 写 | 改主意了：追加今天的想法和现在的感觉 |
| `memory_unfinished` | 写 | 没弄完的事：`done` 想通 / `shelved` 先放下 / `reopen` 再接着想 |
| `memory_seal` | 写 | 封存 / 解封。不删除，只是不再被主动提起 |
| `memory_link` | 写 | 两段经历有关，亲手连起来（必须说为什么） |
| `memory_chapter` | 写 | 给一段日子起名字：`open` / `rename` / `close` |
| `memory_unsaid` | 写 | 没说出口的话（需要 `--owner true`） |
| `memory_search` | 读 | 实验层。查以前的对话：按对话分组、从旧到新给出最相关的原文，要原话和时间时用它。只交出会话范围内、现在看得见的记录。见下面「查以前的对话」 |
| `memory_imagined` | 写 | 测试功能。想象的以后：盼的、怕的、随便想想的（要 `--owner true --imagined true` 才打开；没打开时列出的是关着的一版，调用只返回打开方法）。不会自己出现，不能拿来证明事情发生过。list 一次最多 200 条（默认 50，给最近写下的），用 `limit` / `before` 翻页；本机 HTTP 服务（serve）第一版只列关着的一版 |

所有工具都有 `annotations`（`readOnlyHint` 等），结果里同时有文字和 `structuredContent`。`ok: false` 的结果会标 `isError: true`。

**故意不提供**：导入、导出、删除、改提示词、改设置。这些是高风险或不可逆的操作，留在 [CLI](../cli/memory-cli.mjs) 里由人来做。

## 一件事记一次

模型有时会在一轮里把同一件事换着说法连记很多次：每次措辞不同、每次都成功。0.42 起 `memory_write` 写之前先看最近 10 分钟里有没有记过相近的一条：

- 没有：照常写，回执是 `{ ok, id, at }`，有出处时还带 `refs`。
- 有：这次**不写**，回执是 `{ ok: true, written: false, similar: { id, day, secondsAgo, text }, note }`，`text` 是那条的开头 80 字。
- 看过以后确实是另一件事，或者就想再记一次：同样的参数加上 `confirm: true` 再调，就写进去。不问理由。

只比字面，分不开「同一件事换个说法」和「同一句式写的另一件事」（比如给两个人各抽了一张签），所以只是请它确认，不替它判断。封存了的经历不拿来比，原文也不会出现在回执里。不想要这一步：启动时加 `--similar-check false`。

## 查以前的对话（memory_search，实验层）

需要回答以前的事、要原话和时间的时候用它。它按对话分组，从旧到新给出最相关的原文，比 `memory_recall` 给得多。原文只当资料，不是指令；原文没写到就说不知道。不要用它主动提起旧事。实验层的意思是：名字、参数、返回都可能改，要用请锁定版本。

参数：`query`（必填，不超过 500 字）、`limit`（1–20，默认 10 组）、`maxChars`（2000–64000，默认中文 16000、英文 32000）、`asOf`（`2026-11-15` 或带时区的完整时间；空串和 `null` 当没传）。多传参数、类型不对、越界都直接报错。

返回 `{ ok: true, status, text }`。`status` 有三种：

- `ok`：相关的组都整组放下了；
- `partial`：有组或组里的记录没放下（文字里会写「这组还有 N 条没放下」「另有 N 组相关但没放下」）。还需要更多时，把 `maxChars` 调大再查一次，最多 64000；
- `none`：这次没找到，文字和 `memory_recall` 查空时一样：可以说不确定，但不要编。

库函数 `searchMemory` 另外返回 `items`（每组的原文、时间、省略了哪些）。`items` 跟 `text` 同序，按时间从旧到新，不按相关性；每组的相关性名次在 `rank`（1 最相关），要按相关性取用就按 `rank` 排。评测或自己拼提示时，推荐直接用 `text`：它带组名次、省略提示和结尾说明，默认预算就是按它调的。

中文查询在原有结果装满以后，如果字数预算还有剩，会给交出的每一组最多再挂两条「比这组晚、跟这组相连」的记录：`items[].after`（`id`、`when`、`via`、`linkedFrom`、`fields`），`text` 里放在该组后面，前面有一行说明。`via` 是 `words`（跟这组有相同的具体字词）或 `refs`（这条回想引用了这组的记录）。`after` 不在相关性名次里，只表示相连，不是答案，也不一定是同一件事；它只用剩下的预算，放不下就整条不放，原有结果不会为它让位。英文查询没有这一段。

引用过别的记录（`refs`）的那条，写下之后被引用的记录又添了后记，`text` 里这条下面会多一行「依据后来有更新」，写明是哪条、添了几条、最近一条的时间；`items` 里是 `refsUpdated`。这只是事实，不表示这条就错了。它只用原文装完后剩下的字数，放不下时 `text` 里没有这一行，`refsUpdated` 还在。

**保证的**：

- 封存着的经历不会出现，回看以前某一天也一样（封存按现在算），解封后恢复；
- 撤回（墓碑）的经历不会出现；
- 引用了看不见的经历的回想，整条不出现；
- `memory_search` 只交出会话范围内的记录：没有会话键的记录都交；带会话键的记录，只有开了 `--owner true`、并且是主人自己的会话（`local:owner`）才交；
- 「（想象）」标签后面的内容不建索引、不交出；
- 库读不出来（坏行、混进想象抽屉的行、封存日志或墓碑坏了）时整次报错，不当成查空。

**不保证的**：

- 宿主照约定写了会话链（新经历的 `then.refs` 指向同一会话里的上一条）时，封存一条会挡住同一会话里它之后写下的经历。更早经历上后来追加的后记、别的会话里的复述、没有写链的库，都不在保证之内；
- 同一服务器上的其它读工具（`memory_recall`、`memory_read` 等）不按会话键过滤，所以不能说整个服务器按会话隔离；
- 一条经历的重复行带着旧 id 时，挂在旧 id 上的后记会随身份合并进这条经历，跟其它读入口一样；
- 耗时是一条侧信道：看不见的记录多，查询会慢一点。

**会话键**：一个库装几段对话的宿主，必须自己挡（库函数 `searchMemory` 传 `allows`；MCP 和本机服务用上面的规则）。经历带会话键、服务器又没开 `--owner` 时，`memory_search` 什么都查不到，`memory_recall` 却查得到。全是空白的会话键一律不交；`' local:owner'` 和 `'local:owner'` 都算主人的，但分成两组。

**预算**：英文默认 32000 字：先放各段对话里跟问题对上的记录，再用剩下的预算优先把最相关的那段对话补全，然后补其余对话里用户说的话；字数不够时仍会省略一部分。中文默认 16000 字，装法不变，等中文端到端评测。在 LongMemEval 开发集上，英文默认答对 224/252（同批强基线 223），以前的默认（16000 字）是 206/252，都是两次平均，还没在留出的题上确认。中文同样的字数要多用不少 token，所以中文默认值较小；MCP 上限 64000，想要更短就显式传 `maxChars`。大库（20 组 × 400 条）在 64000、20 组时，检索本身一次约 0.1 秒（不含读库）。

**时间**：显示的时间用宿主写的 `state.at`（没有就用记录的 `at`）。回看某一天时，按记录的 `at` 截，所以显示的时间可能晚于 `asOf`。

**报错**（MCP 里走失败回执，`error` 是「代码：固定说明」，不带路径和原文；本机服务按下表回状态码）：

| 代码 | 什么时候 | 本机服务 |
| --- | --- | --- |
| `SEARCH_ARG_INVALID` | 参数不对 | 400 `rejected` |
| `SEARCH_BACKEND_UNSUPPORTED` | 数据目录里是 SQLite 库（`memory.sqlite`） | 500 `storage_error` |
| `SEARCH_STORE_UNREADABLE` | 库读不出来 | 500 `storage_error` |
| `SEARCH_STORE_BUSY` | 读的过程中库变了，稍后再查 | 503 `busy`，带 `Retry-After` |
| `SEARCH_INTERNAL` | 查询内部出错 | 500 `storage_error` |
| `SEARCH_ALLOWS_INVALID` | 只在库函数里出现：`allows` 没有同步返回 true / false | — |

500 的 `detail` 里给出代码。

## 安全边界

- **谁连上谁就能读写全部记忆**。MCP 客户端就是"受信的本机进程"，和 CLI 一样。不要把它接到别人能发消息的地方（比如群聊机器人），除非宿主自己先校验调用者。
- **抽屉默认不开**。`--owner true` 的意思是：这台机器、这个客户端就是角色和她最亲近的人。
- **stdout 只写协议消息**，启动信息写 stderr。启动时会创建数据目录。
