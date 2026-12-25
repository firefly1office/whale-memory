# 用本机模型核对召回

默认的召回不用模型：它按字面和近义词找经历，快，也不需要装任何东西。如果你想让一个本机模型再看一眼候选原文，确认「这条真的能回答这个问题」，就可以接上这个功能。

它是**可选的、默认关闭的**，也是实验性的：只读，不写记忆，不会记「想起」次数。

## 什么时候值得接

- 角色常被问到换了说法的问题（「那个声音是哪儿来的？」），字面检索接不住。
- 你更怕「把相似的另一件事当成这一件事」，愿意用多一次模型调用换更严的核对。
- 你的机器能跑一个 4B 左右的本地模型，而且你能接受查询和候选原文发给本机进程（见下面的「隐私」）。

不值得接的情况：只想要快、没有显卡、记忆库很小。这时默认召回已经够用。

## 起一个 llama-server

任何兼容 OpenAI `/v1/chat/completions` 的本机服务都行，这里以 llama.cpp 的 `llama-server` 为例。下面的模型只是配置示例，换成你自己的：

```sh
llama-server -m Qwen3-4B-Q4_K_M.gguf --alias recall-judge \
  --host 127.0.0.1 --port 8081 --no-webui --reasoning off \
  -ngl 99 -c 8192 -np 4 --flash-attn on
```

注意：

- 只监听 `127.0.0.1`。then-later 只会连 IPv4 回环地址，不跟随重定向。
- 每个推理槽（`-np`）要装得下整个请求。输入超过上下文窗口时，服务会报错，调用方收到 HTTP 状态码，不含模型服务的错误正文。
- 如果一个端口后面挂了多个模型（llama-swap，或 `llama-server` 自带的路由模式），路由必须把 chat 请求里的 `grammar`、`logprobs` / `top_logprobs` 和 JSON 结构输出（`response_format`）原样转给 `llama-server`。丢掉其中任何一个，核对结果都会不可靠。

## 配置

| 环境变量 | 含义 |
| --- | --- |
| `THEN_LATER_LOCAL_RECALL_PORT` | 模型服务的端口。设置后，MCP 完整档会多出 `memory_recall_local` 工具；CLI 的 `--port` 默认取它 |
| `THEN_LATER_LOCAL_RECALL_MODEL` | 请求里带的模型名（路由配置里的名称或别名）。单模型服务可以留空 |
| `THEN_LATER_LOCAL_RECALL_TOKEN` | 服务要求的 Bearer 令牌，只填令牌本身 |

令牌**只会发给 `THEN_LATER_LOCAL_RECALL_PORT` 指定的那个端口**。如果你在命令行用 `--port` 指向别的端口，请求里不会带令牌，这样令牌不会误发给另一个服务。

## 命令行

```sh
export THEN_LATER_LOCAL_RECALL_PORT=8081
then-later recall-local --data ./demo --query "阿秋把叮当作响的小玩意留在了哪里？"
```

常用参数：

| 参数 | 含义 |
| --- | --- |
| `--query` | 要查找的事（最多 500 字） |
| `--context` | 同一会话上一轮的话题，帮助理解「那个」「后来呢」（最多 500 字） |
| `--review` | 核对档位，见下表。默认 `grounded` |
| `--limit` | 最多返回几条，0 到 10，默认 3 |
| `--as-of YYYY-MM-DD` | 只看那一天已经写下的内容 |
| `--port` / `--model` | 覆盖环境变量 |

返回里 `status` 是 `related`（找到了相关经历）或 `unmatched`（没找到）。`items` 里每条有 `id`、`method`（`verified` 是规则命中，`local-model` 是模型补入）和 `passages`（`source` 字段路径加上原文里逐字存在的片段）。

`related` 只说明「找到了相关的经历」，**不等于问题里的每个细节都被确认**。回答具体细节前，对着 `passages` 里的原文核对。查空只说明这次没找到，不要编。

### review 各档

除 `event` 单独定位事件外，其余档位保留规则检索能核对的命中，模型至多再补一条。

| 档位 | 做什么 |
| --- | --- |
| `grounded`（默认） | 模型从最多五条候选里选一件事，再独立核对前提。补入的结果必须带一段能在原文里逐字找到的引文 |
| `contrast` | 在 `grounded` 之外，让模型写出原文里实际发生了什么，再检查问句里有没有原文不支持的部分。更严，更容易返回空 |
| `premise` | 候选里还有空位时，用问句里至少两个低频汉字补位；模型先列出问句留下的空格、已指定的动作和记录里的实际经过，再选支持判断的字段。对换说法的问句更宽容，对「谁」「是否发生」一类问句会多做一次事件对照 |
| `event` | 把候选记录的日期和节选交给模型区分相似事件，再单独核对选中的那一条能否支持问句。**最多返回一条**，即使 `--limit` 更大 |

不确定时用默认的 `grounded`。

要处理换说法的问题，可以试 `premise`，但要知道两件事：它是照本项目自己的虚构题集调出来的，没有经过独立验收；它找回得更多，也可能把一件相近、但不是被问的那件事当成答案（例如把「深海潜水艇」认成「海洋博物馆的深海展区」）。在你的场景里，拿错比漏掉更伤的话，先用自己的数据试过再换；要更严，用 `contrast`（它更容易返回空）。与 `grounded` 的对比数字见[开发记录](reports/local-recall-zh.md)。

## 双通道回想：`recall-dual`

`recall-dual` 在这之上再加一路：同一批原文既按词面（BM25）检索，也按向量检索，两路融合后交给本机模型核对。它还能按「当时怎么想 / 后来怎么想」分层查找，见[分层记忆与双通道回想](layered-recall-zh.md)。

```sh
then-later recall-dual --data ./demo --query "展馆那盏灯还要做什么？" --layer working
```

与 `recall-local` 共用 `--port`、`--model`、`--query`、`--context` 和 `--as-of`，不接受 `--review`、`--limit`。另有 `--layer`（`all`、`working`、`episodic`、`reflective`、`then`、`later`）、`--embed-port` 和 `--embed-model`。后两个指向你自己的 `/v1/embeddings` 服务；不配向量服务就用记忆库自己的词共现统计生成向量。核对候选仍会请求本机模型。

## 在 MCP 里用

设置了 `THEN_LATER_LOCAL_RECALL_PORT` 之后，MCP 完整档会出现只读工具 `memory_recall_local`，参数是 `query`、`context`、`limit`、`review`（`grounded`、`contrast`、`premise`、`event`）和 `asOf`。以主人身份启动（`--owner true`）时，还会出现 `memory_recall_dual` 和 `memory_attention`，说明见[分层记忆与双通道回想](layered-recall-zh.md)。

stdio 方式在客户端的环境变量表单里填这些变量；HTTP 方式在启动记忆服务的终端里设置。完整的接入步骤见[接到你的客户端](connect-zh.md)。

## 用在代码里

```js
import { recallLocal } from 'then-later'

const memoryDir = './demo/plugin-data/biomimetic-memory'
const result = await recallLocal(memoryDir, '阿秋把小玩意留在了哪里？', {
  port: 8081,
  context: '上轮在聊搬家',
  review: 'grounded',
  limit: 3
})
// result.status: 'related' | 'unmatched'
// result.items[i]: { id, method, passages: [{ source, text }] }
```

它是异步只读调用。`port` 必须显式给出；`query` 和 `context` 各不超过 500 字。

## 它不做什么

- 不碰封存的和已撤回的经历：模型请求前后各检查一次可见性，推理途中被封存的内容会被丢掉。
- 不写记忆，不记「想起」次数。
- 一般的 `recall` 和宿主的自动注入不受影响，仍用你原来的配置。

## 局限与注意

- 模型每次最多看五条候选，每条取前八个非空字段、每个字段前 400 个字符。很长的正文或排在后面的后记可能不在这次输入里，所以「查空」只说明这次没找到。
- 模型给出的分数是阈值，不是「这事为真」的概率。真实的引文也可能来自相似的另一件事：引文存在，只证明那句话在记录里，不证明它回答了你的问题。
- 规则能识别一部分明确的动作先后、持续结果和工具搭配，证据不足时可能漏掉用另一种说法记下的真事。
- 耗时取决于你的硬件、模型和排队情况；单次模型请求最长等 2 分钟。
- 模型服务出错会作为错误返回，不会悄悄退回成「没找到」。

## 隐私

**查询、你传入的上轮话题，以及候选经历的原文片段，都会发给你指定端口上的本机进程。**请只指向你信任的本机服务。令牌只发给 `THEN_LATER_LOCAL_RECALL_PORT` 指定的端口。项目不打包任何模型权重。

## 复跑评测

仓库里有一套固定的虚构题集，可以用你自己的模型复跑，看你的配置够不够用：

```sh
node tools/eval-local-recall.mjs --port=8081 --split=v3 --review=grounded --check
```

`--split` 可选 `dev`、`holdout`、`v3`、`pairs`、`smoke`；`--review` 可选 `grounded`、`contrast`、`premise`；`--check` 在未过线时返回退出码 1；`--trace=<新文件路径>` 保存逐题诊断。基线数字、迭代过程和已观察到的误召见[开发记录](reports/local-recall-zh.md)。
