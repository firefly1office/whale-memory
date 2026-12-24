# 适配层

目标是让非 QQ Agent 的宿主也能用这套记忆。可用以下方式接入。

## 1. CLI（推荐，任何宿主都能用）

```
adapters/cli/memory-cli.mjs
```

任何能执行命令的 agent（DSH、自建、别的框架）都能调用，输出 JSON。
示例与命令表见 [`dsh/SKILL.md`](dsh/SKILL.md)。

在仓库根目录运行。把 `exp_xxx` 换成第一条写入返回的 `id`，把 `<at>` 换成同一次返回的 `at`。

```bash
export WHALE_DATA_DIR=./demo
node adapters/cli/memory-cli.mjs write --text "读到那本书里的守灯人" --feeling "轻松" --weight important --unfinished "想知道他在等谁"
node adapters/cli/memory-cli.mjs recall --query "守灯人" --limit 2
node adapters/cli/memory-cli.mjs waking --chat "local:owner"
node adapters/cli/memory-cli.mjs unfinished --id exp_xxx --state done
node adapters/cli/memory-cli.mjs revise --id exp_xxx --thought "现在想起来没那么难过了" --feeling "释然"
node adapters/cli/memory-cli.mjs write --text "我好像总在等别人先开口" --kind 回想 --refs exp_xxx
node adapters/cli/memory-cli.mjs read --id exp_xxx --as-of "<at>"
node adapters/cli/memory-cli.mjs export --out ./exports
```

也可以每条命令带 `--data /path/to/data`，优先于环境变量。`/path/to/data` 是下面有 `plugin-data/` 的数据根目录。

输出是 UTF-8 的 JSON。宿主用 Node / Python 调用时按 UTF-8 解码即可；在 **Windows PowerShell 5.1** 里把输出接到 `ConvertFrom-Json` 之前，先执行一次 `[Console]::OutputEncoding = [System.Text.Encoding]::UTF8`，否则中文会被当成本地代码页解码，JSON 解析失败（数据本身没坏）。

## 2. MCP（支持 MCP 的客户端：Claude Desktop、Claude Code、Cursor…）

```
npx -y -p whale-memory-core whale-memory-mcp --data /path/to/data
```

默认用 stdio，也可以加 `--http 7777` 启用本机 Streamable HTTP。抽屉默认不开（`--owner true` 才开），`--readonly true` 只给读的工具；导入、导出、删除、改提示词这些留在 CLI。配置写法和工具表见 [`mcp/README.md`](mcp/README.md)。

## 2b. 本机服务（HTTP/JSON：常驻宿主、非 Node 宿主）

```
npx -y -p whale-memory-core whale-memory-serve --data /path/to/data --token-file /path/to/serve.token
```

只听回环地址、必须带令牌、零依赖。工具基于 MCP 完整档，守的边界一条不少（不提供导入、导出、删除、改提示词、改设置）；
多出来的是传输层该管的事：探活、参数校验（拼错的字段直接 400）、写入幂等键、不含正文的日志与指标。
路由、错误码、安全模型见 [`http/README.md`](http/README.md)。

## 3. 直接 import（有 JS 运行时的宿主）

```js
import * as exp from './packages/core/lib/self-experience.js'
```

适合你在自己的 agent 里已经有工具注册与提示词拼接，只缺记忆内核。
完整契约见 [数据与行为契约](../docs/contract-v1-zh.md)。

## 4. Python（零第三方依赖的单文件封装）

```
adapters/python/whale_memory.py
adapters/python/smoke.py
```

`whale_memory.WhaleMemory(数据根)` 把每个动作转成一次 `node adapters/cli/memory-cli.mjs ...` 子进程，
结果解析成 dict；只用 CPython 标准库。自查：`python adapters/python/smoke.py`。
想看一个完整的小故事，跑 [`examples/python-lighthouse/`](../examples/python-lighthouse/README.md)：写下当时的想法，添一条后记，再翻回写下那一刻。

```python
from whale_memory import WhaleMemory
mem = WhaleMemory('/path/to/data')          # 库在 <数据根>/plugin-data/biomimetic-memory
made = mem.write('今天把柜子修好了', weight='important')
hits = mem.recall('柜子', limit=3)
mem.seal(made['id'], note='先不提这件事')
```

走 HTTP 的版本在 `adapters/python/whale_memory_http.py`（同样零依赖，用 `urllib`）：不起子进程，对着本机服务说话；
自查：先不用起服务，`python adapters/python/smoke_http.py` 会自己起一个临时的。
它总是直接连你给的地址：不走系统或环境变量里的代理，也不跟重定向，令牌和正文不会交给别人。

```python
from uuid import uuid4
from whale_memory_http import WhaleMemoryHTTP
mem = WhaleMemoryHTTP('http://127.0.0.1:7411', token_file='/path/to/serve.token')
key = uuid4().hex  # 每笔写入生成一次，超时重试时只重跑下一行，参数不变
made = mem.write('今天把柜子修好了', idempotency_key=key)
hits = mem.recall('柜子', limit=3)
```

每次新写入选一个唯一的字符串键。超时重试时，复用原键和原参数。服务重启、键过期或被淘汰后就不能再去重，详见[幂等键](http/README.md#幂等键)。
传 `idempotency_key=True` 会在每次调用时生成新键，重试可能多写一条。

## 还没有的适配

- LangChain / LlamaIndex 的 Memory 接口
- OpenAI Assistants 的 memory tool

需要哪个，提 issue。做适配时不需要改内核，CLI 的命令表就是接口。
