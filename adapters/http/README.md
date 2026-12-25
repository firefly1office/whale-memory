# 本机服务

**这对角色意味着什么**：常驻宿主不用每个动作冷启动一次 CLI，也不用把 MCP 的 stdio 接到非 Node 进程里。它可以对着本机 HTTP/JSON 探活、超时重试、重放写请求，拿到的还是同一套记忆和同一套边界。MCP 也可用 `--http`，走的是另一套协议。

它不是有 SLA 的服务：单进程、同步执行、一次一个请求。也不直接对外。

- **传输**：HTTP/JSON，只听回环地址，必须带令牌。
- **运行环境**：本机，Node 20+。
- **依赖**：不依赖任何第三方包。
- **边界**：与 MCP 相同。`then` 不可改；没有记录就说没有；封存不外露；抽屉默认不开；不提供导入、导出、删除、改提示词、改设置。

## 启动

```sh
# npm 包里带着它（0.33.0 起）
npx -y -p whale-memory-core whale-memory-serve --data /path/to/data --token-file /path/to/serve.token

# 或者在仓库里直接跑
node packages/core/bin/whale-memory-serve.mjs --data /path/to/data --token-file /path/to/serve.token
```

`--data` 是下面有 `plugin-data/` 的数据根目录，和 CLI 一样。不给就用 `WHALE_DATA_DIR`，再不给就用 `./data`。

| 参数 | 作用 |
| --- | --- |
| `--data` | 数据根目录。下面有 `plugin-data/`。不给用 `WHALE_DATA_DIR`，再不给用 `./data` |
| `--token-file` | 令牌文件。不存在就生成一个随机的写进去；文件存在就以文件为准。和 `WHALE_SERVE_TOKEN` 同时给时，以文件为准。**必须在数据根之外**（放在里面拒绝启动：备份和导出会把它一起带走） |
| `WHALE_SERVE_TOKEN` | 令牌的另一种来源。和 `--token-file` 都没有就不启动 |
| `--port` | 端口，默认 `7411`。`0` = 让系统挑一个空闲端口；实际端口看 stdout 第一行 JSON |
| `--host` | 只接受 `127.0.0.1` / `::1` / `localhost`，默认 `127.0.0.1`。`localhost` 一律按 `127.0.0.1` 监听（不交给系统解析）；监听后再核对实际地址，不是回环就关掉、退出码 2 |
| `--readonly true` | 只给读的工具；写工具不会出现，调用会得到 `unknown_tool` |
| `--owner true` | 打开**没说出口的抽屉**（`memory_unsaid`）。只在你自己的机器上、给角色自己用时才打开 |
| `--quiet true` | 不打请求日志。日志本来也只有时间、方法、路由、状态、耗时。500 类错误的原始消息照样写 stderr |
| `--exit-on-stdin-close true` | stdin 读到结尾就优雅停止（见下面「停止」）。要求父进程用管道接 stdin，不是管道就不启动 |
| `--similar-check true` | 打开 `memory_write` 的写前比相近（0.42）：最近 10 分钟记过相近的一条时，这次不写，回 `ok: true, written: false` 和那一条；带 `confirm: true` 再调才写。**这里默认关**：调用方是程序、只看 `ok` 时，会把没写当成写了。由模型直接调本服务时再打开。详见 [MCP 说明](../mcp/README.md#一件事记一次) |

不认识的开关直接报错，不会悄悄忽略。开关只认两个半角减号开头（`--name value` 或 `--name=value`）：单横线（`-readonly`）、长破折号（`—readonly`）、全角减号（`－－readonly`）、少了横线（`readonly=true`）、多出来的参数、同一个开关写两次，都报错退出（退出码 2）。`whale-memory serve …` 转发时一样。布尔开关要写清楚 `true` 或 `false`。

启动后 stdout 第一行是给上级进程解析的 JSON。它永不含令牌。

| 字段 | 含义 |
| --- | --- |
| `ready` | 固定为 `true`，表示已经监听 |
| `url` | 实际地址。`--port 0` 时是系统挑的端口 |
| `port` | 实际端口 |
| `pid` | 进程号 |
| `version` | 服务版本 |
| `api` | API 版本，`v1` |
| `readonly` / `owner` | 启动时的开关状态 |

启动信息写在 stderr。令牌文件是新生成的时候，stderr 也会提示路径。

## 令牌

必须有令牌，没有就不启动。

- `--token-file` 指到一个文件；不存在会生成 32 字节随机数写进去，只建不覆盖。
- 也可以用环境变量 `WHALE_SERVE_TOKEN`。
- 令牌至少 24 个字符，不能有空白。
- 请求带 `Authorization: Bearer <令牌>`。
- 令牌文件必须在数据根之外，比如 `%APPDATA%\whale-memory\serve.token` 或 `~/.config/whale-memory/serve.token`。放在数据根里面拒绝启动。
- POSIX 上新建的令牌文件是 `0600`。读已有文件时，组或其他人有任何权限（`mode & 077` 不为 0）就拒绝启动，先 `chmod 600`。
- Windows 上 `0600` 不起作用，新文件会继承目录的权限（比如 `D:\` 下所有登录用户可改）。新建令牌文件时用 `icacls` 去掉继承、只给当前账户完全控制。以提权的管理员身份运行时，系统账户（SYSTEM）和 Administrators 组的显式权限会留下（它们本来就能接管任何文件，Windows 版 OpenSSH 对私钥也放行这两类），其他账户一条都没有；没收紧成（比如 `icacls` 跑不了）不阻止启动，但 stderr 会说明。**已有的令牌文件在 Windows 上不检查权限**（做不到可靠判断）：自己生成或拷进来的令牌文件，请放进只有你能读的目录。
- 别把令牌文件提交进仓库。

## 路由

除 `GET /healthz` 外，都要令牌。`GET /healthz` 不要令牌，但仍然要过 Host 和 Origin 检查。

| 路由 | 令牌 | 返回什么 |
| --- | --- | --- |
| `GET /healthz` | 不要 | `{"ok":true}` |
| `GET /v1/info` | 要 | 名称、版本、API 版本、契约版本、`readonly` / `owner` / `lang`、当前开着的工具名、限制（请求体大小、幂等键有效期、认幂等键的工具） |
| `GET /v1/tools` | 要 | 工具表：名字、说明、参数 schema、annotations，以本服务的启动配置为准 |
| `POST /v1/tools/<工具名>` | 要 | 调一个工具。请求体是参数的 JSON |
| `GET /v1/doctor` | 要 | 对记忆目录做一次只读体检，返回 `report`（`ok`、`checks` 和 `counts`，有提醒时带 `notices`）。每项只有 `name`、`ok` 和可选的坏行计数 `badLines`，不返回 `dir`、`detail` 或本机绝对路径。这个进程没接体检时回 `501 not_available` |
| `GET /v1/metrics` | 要 | HTTP 计数与工具耗时，不含正文、查询、id。`http.lastMemoryWriteAt` 是本实例最近一次 `memory_write` 成功新增经历的 UTC 时间，启动后还没新增时为 `null`。重放、失败、相近未写都不更新它 |

方法用错回 `405`，并带 `Allow` 头。路径不存在回 `404 not_found`。工具不存在，或者被 `--readonly` / `--owner` 关着，回 `404 unknown_tool`。

## 工具

工具说明见 [`../mcp/README.md`](../mcp/README.md)。默认工具：

`memory_detail`、`memory_recall`、`memory_search`、`memory_read`、`memory_recap`、`memory_chapters`、`memory_book`、`memory_waking`、`memory_write`、`memory_revise`、`memory_unfinished`、`memory_seal`、`memory_link`、`memory_chapter`、`memory_imagined`（未开启）。

`--owner true` 增加 `memory_unsaid`，只读时只允许 `list`。本机模型工具见下文，以 `GET /v1/tools` 为准。启动前设了 `WHALE_EMBED_PORT` 和 `WHALE_EMBED_MODEL` 的，`memory_search` [也按意思找](../mcp/README.md#也按意思找)。

## curl 例子

把下面的 `<result.id>` 和 `<result.at>` 换成第一条写入返回的 `result.id` 和 `result.at`。最后一次翻读应能看到原文，`later` 为空。

```sh
TOKEN=$(cat /path/to/serve.token)

# 写一条
curl -sS http://127.0.0.1:7411/v1/tools/memory_write \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"text":"今天把旧船修好了。","thought":"我以为修它只是为了出海。"}'

# 想起
curl -sS http://127.0.0.1:7411/v1/tools/memory_recall \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"query":"旧船"}'

# 改主意：追加后记，不改原文
curl -sS http://127.0.0.1:7411/v1/tools/memory_revise \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"id":"<result.id>","thought":"后来我又觉得，修好它不只是为了出海。"}'

# 翻回那天的自己：只看那天及以前写下的、想过的
curl -sS http://127.0.0.1:7411/v1/tools/memory_read \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"id":"<result.id>","asOf":"<result.at>"}'
```

这四条在测试里真的跑过（`tests/serve.test.mjs` 会把文档里的例子逐条发给服务）。

## 返回的信封

工具调用的响应是信封。

成功：

```json
{"ok":true,"result":{}}
```

失败：

```json
{"ok":false,"error":{"code":"...","message":"...","detail":"..."}}
```

`detail` 可选。

**「跑了，但库说不行」仍是 200，`ok` 为 `false`**：比如目标不存在、库拒绝了这次动作。调用方一律先看 `ok`，再看 HTTP 状态；不要把 200 当成业务成功。

其他成功路由也都有 `ok:true`，字段按上面的路由表。

## 状态码与错误码

| 状态码 | 错误码 | 什么时候会遇到、该怎么办 |
| --- | --- | --- |
| 400 | `invalid_json` | 请求体不是合法 JSON，或者不是 UTF-8 编码。改成 UTF-8 的合法 JSON；Windows 命令行里直接发中文，常常不是 UTF-8。 |
| 400 | `invalid_arguments` | 参数没过工具的 `inputSchema`：字段名拼错、缺必填、类型不对、多出字段；或者字符串超长、`asOf` 写法不对（见「参数校验」）。按 `GET /v1/tools` 改参数。 |
| 400 | `rejected` | 库拒绝这组参数，比如空正文、超长、找不到引用。按 `message` 改内容，别原样重试。 |
| 400 | `invalid_idempotency_key` | 写工具带了 `Idempotency-Key`，但不是 1–128 个 `A-Z a-z 0-9 _ . : -`。换合法键，或去掉。 |
| 401 | `unauthorized` | 没带令牌，或令牌不对。加 `Authorization: Bearer $TOKEN`。响应带 `WWW-Authenticate: Bearer`。 |
| 403 | `forbidden_host` | Host 不是 `127.0.0.1` / `::1` / `localhost`。改用回环地址访问。 |
| 403 | `forbidden_origin` | 请求带 `Origin`，也就是浏览器页面发来的。从服务端或命令行调；浏览器调不了是故意的。 |
| 404 | `not_found` | 路径不存在。核对路由表。 |
| 404 | `unknown_tool` | 工具名不存在，或者被 `--readonly` / `--owner` 关着。查 `GET /v1/tools` 和启动开关。 |
| 405 | `method_not_allowed` | 方法用错。按响应 `Allow` 头改 GET / POST。 |
| 409 | `idempotency_conflict` | 同一个 `Idempotency-Key` 已经配过另一组参数。换新键，或保持参数一致重放。 |
| 413 | `too_large` | 请求体超过 256 KiB。缩小请求体。 |
| 415 | `unsupported_media_type` | 有请求体，但 `Content-Type` 不是 `application/json`。补上。 |
| 500 | `storage_error` | 存储层报错，`detail` 是库的错误码。`message` 只是一句固定说明，原始消息（可能带本机路径）只写在服务的 stderr 里。查 stderr、数据目录、`/v1/doctor`；必要时用 CLI 检查。 |
| 500 | `internal_error` | 服务自身异常，`detail` 是错误类型（比如 `TypeError`）。原始消息只在 stderr。看日志，带复现信息报问题。 |
| 500 | `doctor_failed` | 体检函数抛错。原始消息只在 stderr，`detail` 是错误码。看 stderr 和数据目录。 |
| 501 | `not_available` | 这个进程没接 `/v1/doctor`。用 `/healthz` 探活，别把 doctor 当必需。 |
| 503 | `busy` | 等目录写锁超时（命令行启动的服务最多等 3 秒；库把锁超时吞成 `ok:false` 的那几个写工具也算在这里），或存储忙。按 `Retry-After` 等待后重试；这次失败不占幂等键，同键重试会真的再写一次。 |

## 参数校验

请求体先按工具表里的 `inputSchema` 校验。

多出来的字段不是忽略，是 `400 invalid_arguments`。比如把 `asOf` 写成 `as_of`：不会悄悄当成「现在」，而是直接报错。时间、引用、动作被拼错时，静默忽略会写进一条错误的记忆；宁可失败。

必填、类型、枚举也一样校验。

字符串有长度上限（按字数算）：`memory_recall` 和 `memory_detail` 的 `query` 最多 500 字，其余没写上限的字符串最多 2000 字（数组里的、嵌套对象里的也算）。上限只在 HTTP 这一层；`GET /v1/tools` 列的仍是 MCP 原表，上限写在 `GET /v1/info` 的 `limits.stringChars` / `limits.fieldChars` 里。

`asOf` 只认两种写法：`YYYY-MM-DD`（那天本地时间的最后一刻），或带时区的完整 ISO 8601 时间（`2026-11-15T21:30:00+08:00`、`2026-11-15T13:30:00Z`）。`1`、`Nov 27`、`2026/11/27`、`2026-11-5`、空串、不带时区的 `2026-11-27T00:00`、不存在的日子（`2026-02-30`）都是 `400 invalid_arguments`。库本身的解析更宽松，会把这些悄悄解析成别的日子、返回「没有找到」；CLI 和 MCP 的口径没变。

请求体开头的 UTF-8 BOM 会先去掉再解析。

## 幂等键

写入新经历时，`memory_write` 返回 `id` 和 UTC 时间 `at`。Python 客户端重试同一笔写入时，请在服务的幂等缓存有效期内复用原来的字符串键和参数。`idempotency_key=True` 每次调用都会生成新键。

写工具可带 `Idempotency-Key`。认键的工具：

`memory_write`、`memory_revise`、`memory_unfinished`、`memory_seal`、`memory_link`、`memory_chapter`、`memory_unsaid`。

`memory_unsaid` 的 `list` 动作不认。当前开着的工具和幂等键有效期可以在 `GET /v1/info` 的 `limits` 里看到。

- 有效期 10 分钟，最多留 1000 个键。
- 同一个键配同一组参数：重放上次的响应，带 `Idempotent-Replay: true`。
- 同一个键配不同参数：`409 idempotency_conflict`。
- 只有成功的回执占键。抛错的失败、`503 busy`、以及 200 但 `ok:false` 的业务回执都不占键：同键重试会真的再跑一次。
- 打开 `--similar-check true` 时，`memory_write` 的「相近、这次没写」（`written: false`）也不占键：同一个键带 `confirm: true` 再调会真的写，不会 409。
- 键要全局唯一（比如 UUID）：多个宿主共用一个令牌时，键在同一个空间里。
- 只在进程内记。重启就忘。
- 读工具和 `memory_waking` 不认。它们的返回里有正文，不值得为了重放在内存里多留一份。

## 守住的边界

与 MCP 相同：

- `then` 不可改。写下的只能追加后记（`memory_revise`），不能改原文。
- 没有记录就说没有。召回不到就返回空，不编。
- 封存不外露。
- 抽屉默认不开；`--owner true` 才有。
- 不提供导入、导出、删除、改提示词、改设置。这些高风险操作仍然只在 CLI 里由人来做。

## 安全模型

- 只绑回环地址。`--host` 只接受 `127.0.0.1` / `::1` / `localhost`。
- 带 `Origin` 的请求一律拒绝。浏览器页面调不了，这是故意的。
- Host 检查防 DNS 重绑定：整串匹配 `127.0.0.1` / `localhost` / `[::1]`，可带 `:端口`；别的一律 `403 forbidden_host`。
- 没带令牌（或 Host / 路径不对）却带着请求体的请求：回完就关连接（`Connection: close`），剩下的请求体不收。
- 同时最多 64 条连接；请求头 10 秒、整个请求 30 秒超时（每秒查一次）。
- 日志只有时间、方法、路由、状态、耗时；不写请求体、返回体、原始 URL。500 类错误另写一行原始错误消息到 stderr（不受 `--quiet` 影响），不回给调用方。
- 指标不含正文、查询、id。
- 要给别的机器用，请自己在反向代理或 SSH 隧道里解决鉴权与加密。本服务不直接对外。

## 与别的进程同时写

服务和直接用库 / CLI 的进程可以同时写同一个目录。库内有目录写锁，同机同目录的写者串行。等锁是同步忙等，等的时候整个服务不应答（`/healthz` 也不回），所以命令行启动的服务最多等 3 秒（库默认 30 秒），等不到回 `503 busy`，带 `Retry-After`。

## 停止

`SIGINT` / `SIGTERM`：不再接新连接，等在途请求回完再退出（5 秒还没回完就强制退出，退出码 1）。Windows 上只有控制台里按 Ctrl+C 才走这条路，宿主发的 SIGINT / SIGTERM 都是硬杀。

给 Windows 上的宿主：启动时加 `--exit-on-stdin-close true`，父进程用管道接 stdin，要停服务时关掉这根管道，效果和上面一样。父进程退出、管道的写端又没有别的进程拿着时，服务也会跟着停。

## 一个角色一个进程

多个角色就起多个进程，各用各的端口和令牌。隔离是进程级的。服务本身没有多用户和权限分级。

## 嵌进自己的 Node 宿主

`createApp(cfg, deps)` 是不碰 socket 的纯函数。`listen(cfg, deps)` 起监听。

```js
import { createApp } from 'whale-memory-core/serve'

const token = process.env.WHALE_SERVE_TOKEN
const app = createApp({ data: '/path/to/data', owner: false, readonly: false, token })   // 记忆目录按 <data>/plugin-data/biomimetic-memory 补上；也可以直接给 mem
const res = app.handle({
  method: 'GET', url: '/v1/info',
  headers: { host: '127.0.0.1:7411', authorization: `Bearer ${token}` }
})
console.log(res.status, res.body)
```

`handle()` 同步返回。例外是要等本机模型的 `memory_recall_local`、`memory_recall_dual`、`memory_attention`（需设置 `WHALE_LOCAL_RECALL_PORT`，后两项还需 `--owner true`），以及设了 `WHALE_EMBED_PORT`、`WHALE_EMBED_MODEL` 时的 `memory_search`，它们返回 Promise；统一写成 `await app.handle(…)` 也可以。`memory_search` 回话以后可能还在后台补向量，要叫停，就给 `createApp` 传一个 `signal`（`AbortSignal`），停的时候中止它。

```js
import { listen } from 'whale-memory-core/serve'

const running = await listen(
  { data: '/path/to/data', host: '127.0.0.1', port: 7411, token: process.env.WHALE_SERVE_TOKEN },
  { log: (line) => console.error(line) }
)
console.error(running.url)
await running.close()
```

`createApp` / `listen` 的 `deps` 可传 `doctor`。不传时 `/v1/doctor` 回 `501 not_available`。可传 `logError(line)` 接 500 类错误的原始消息，不传写 stderr。

嵌进来时不改进程级的等锁时长（库默认 30 秒）；要和命令行一样只等 3 秒，自己调 `setWriteLockTimeout(3000)`（`whale-memory-core/file-lock`）。

## 没做的

- 没有 TLS。
- 没有多用户与权限分级。
- 没有限流。
- 幂等键不落盘。
- 没有流式 / 订阅。
