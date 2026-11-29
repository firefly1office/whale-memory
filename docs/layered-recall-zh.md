# 鲸鲸的分层记忆与双通道回想

这个开发分支合入了 DeepSeek 的事件核对版本 `8dcadc4`。入口为 CLI 的 `memory-layers`、`recall-dual`，以及主人 MCP 会话的 `memory_recall_dual` 和 `memory_attention`。宿主也可以直接从 `whale-memory-core` 导入 `memoryLayers`、`dualRecall`、`activeMemory`。这些入口按需启用。

## 一件事，三个可核对的视图

| 层 | 内容 | 何时可见 |
| --- | --- | --- |
| 工作记忆 `working` | 自己写下的未完事项 | 未处理或重新打开。办完、搁置会退出这一层 |
| 经历 `episodic` | 当时写的经过、场景、引文和出处 | 按经历的时间和权限读取 |
| 反思 `reflective` | 当时的想法和感受，以及后来追加的想法和感受 | 每个字段保留自己的来源路径和记录时间 |

例如，鲸鲸写下“当时喜欢灰色”，次月又写“现在喜欢靛蓝”。检索结果可以分别指向 `then.thought` 与 `later[0].thought`。按一月的时间切片查询，只能看见当时已经写下的部分。

三个视图在读取时从同一条经历生成，无需迁库。封存使用已有的 `seal` / `unseal` 事件。进入双通道前，先判定记录可见性，再沿 `then.refs` 检查被引用的经历。任一来源被封存、被撤回或超出当前权限，依赖它的记录也退出本次视图。没有明确记录的来源关系无法自动推断。模型调用返回后重新核对来源字段与当前可见性。

## 检索如何作出判断

一般事件查询先运行已有的 premise 核对与二次粗筛，只有能在最新可见字段中逐字定位的引文可以返回。二次粗筛最多给本机复核模型看 60 条可见经历各自的前 20 个字符。它查空时，再进入下面的词面与向量融合检索。指定某一层以及主动想起时，直接运行融合检索。结果的 `route` 字段记录是哪条路径找到了引文。

1. 将当前可见的原文字段切成有重叠的片段。词面通道按 BM25 检索，使用项目已有的中文分词与同义词变体。
2. 向量通道独立检索片段。默认从本次可见语料的词共现统计生成正点互信息向量，用余弦相似度排序。可以通过本机兼容 `/v1/embeddings` 的服务换成预训练模型。默认方案依赖语料中可观察的上下文，罕见词、极小的库和全新措辞可能缺少向量信号。
3. 两边分别按事件去重，最多各取 20 个事件，用倒数排名融合。最多五个候选进入本机语言模型。模型选择一个事件后，再核对问题中已有的前提和能支持判断的原文。返回一条来源可定位的引文或空结果。
4. 主动记忆共用同一候选和核对逻辑。新私聊消息可以唤起相关的经历、反思或工作记忆。唤醒事件只挑仍开放的工作事项。同一会话实例每回合最多递一条，同一事件 24 小时内只递一次。新回合抵达后，较早回合迟到的结果自动丢弃。重建宿主实例会重置这个展示预算。

## 使用

在独立的虚构数据根目录中演练。

```powershell
node adapters/cli/memory-cli.mjs write --data .\demo --text "我在展馆收了那盏灯。" --unfinished "量一下底座"
node adapters/cli/memory-cli.mjs memory-layers --data .\demo --layer working
node adapters/cli/memory-cli.mjs recall-dual --data .\demo --port 18473 --query "展馆那盏灯还要做什么？" --layer working
node adapters/cli/memory-cli.mjs seal --data .\demo --id <上一步的事件ID>
```

`--port` 指向本机复核模型。带鉴权的服务可由宿主设置匹配的 `WHALE_LOCAL_RECALL_PORT` 和 `WHALE_LOCAL_RECALL_TOKEN`。预训练向量服务用 `--embed-port` 与 `--embed-model` 成对配置，或设置 `WHALE_EMBED_PORT` 与 `WHALE_EMBED_MODEL`。外部向量适配器只访问 IPv4 回环端口，拒绝重定向、残缺批次和维度变化。它目前使用每批最多八段的请求；语料较大时，重算向量的延迟需另测。

宿主在自己的入站消息和唤醒事件上调用同一个回合函数。每个主人会话创建一个实例，`allows` 应复用宿主的身份与人格可见性判断。返回的 `block` 只供这一回合上下文使用。

```js
import { activeMemory } from 'whale-memory-core'

const onEvent = activeMemory.createActiveMemory(memoryDir, {
  chatKey: ownerChatKey,
  allows: row => hostCanRead(ownerChatKey, row),
  port: localJudgePort
})
const hint = await onEvent({ turn: turnNumber, trigger: 'message', text: incomingText })
if (hint.block) contextBlocks.push(hint.block)
```

使用 MCP 时，主人服务器绑定独立数据目录，设置 `WHALE_LOCAL_RECALL_PORT` 并以 `--owner true` 启动。宿主在唤醒或入站时调用 `memory_attention`，传入递增的回合号；返回内容的投递由宿主控制。QQ Agent 需要接好这两个事件才会自动运行此版本。

参考宿主可以直接运行 `node examples/reference-host/host.mjs --active --data ./demo`。启动时触发唤醒，以后的每条普通输入触发消息回合。在同一进程里可以连续观察提醒、去重和安静三种结果。

## 设计来源

MemNexus 的分层蒸馏、按回合召回与来源追踪提供了设计参考。鲸鲸的实现复用自己的经历、后记和封存账本，并以来源是否仍可见来决定衍生记录能否参与检索。外部项目的代码未移入本分支。[MemNexus](https://github.com/SMPcosy/dsh-memnexus/tree/7aa25e761af740c55de7d195a46f161f50ffb2e0) · [来源追踪实现](https://github.com/SMPcosy/dsh-memnexus/blob/7aa25e761af740c55de7d195a46f161f50ffb2e0/lib/lineage.js)

## 本机验收（2026-11-29）

下表使用虚构经历和本机 Qwen3-4B。v3 保持原来的 250 道题和答案，按返回的首个事件 ID 计分。分层小集还要求引文来自指定字段，且含有回答问题的原文。

| 测试与版本 | 正例找对 | 正例找错事件 | 正例返回空 | 反例误召 |
| --- | ---: | ---: | ---: | ---: |
| v3，DeepSeek 的 `8dcadc4`，此前第二次实测 | 136/150 | 4 | 10 | 0/100 |
| v3，本分支合入后的通用查询 | 138/150（92%） | 4 | 8 | 0/100 |
| v4，原有的 12 对易混事件 | 24/24 | 0 | 0 | 0/24 |
| 固定前提小集 | 6/6 | 0 | 0 | 0/4 |
| 新增的分层来源小集 | 3/4 | 0 | 1 | 0/4 |

v3 的改写题为 50/50，组合线索 44/50，多轮追问 44/50。对照前次逐题记录，本次多找回 `b01-combo` 和 `b04-combo`，前次正确的题全部保留。138 次正确返回都来自事件核对路径。两次运行的并发条件不同，这组结果无法把两题的差异归因于向量检索。四次找错事件均为多轮追问，两版选错的是相同的四条。此次使用三个评测工作线程，逐题记录完整。通用查询跑分时的内核为 `ffe8217`，随后加固了损坏响应的报错和撤回旧编号的处理。[v3 逐题对照](./layered-recall-v3-results.jsonl)

分层小集命中的三题分别找到了经历正文、后来补记和未完事项。漏掉的一题是“刚贴上那张表时，我觉得看起来方便吗？”当时写的是“起初觉得这样一抬眼就能看见。”模型返回空。反例覆盖了搁置事项、封存经历、引用封存来源的经历，以及问题里记错的动作。这组题由本轮编写，样本数很小。[分层题目与原文](../eval/recall-layer-sources.json)

v4 使用代码提交 `353478d`。题目把人物、修理对象和操作交叉互换，其中 12 道反例带有上轮对话。24 道正例均由事件核对路径找回，24 道反例均返回空。该套题同样属于项目内部虚构题集。[v4 逐题明细](./layered-recall-v4-results.jsonl)

代码提交 `353478d` 通过了 1006 项自动化测试。回归测试覆盖了检索中途封存、撤回后复制回旧记录、旧编号一度由两条记录共用、封存或撤回账本损坏等情况。在这些路径上，主动提醒和双通道查询会抑制相关内容，或在无法核对账本时报告错误。

从仓库根目录复跑，设置 `WHALE_LOCAL_RECALL_PORT`，然后运行 `node tools/eval-dual-recall.mjs v3`。`WHALE_EVAL_WORKERS=3` 对应 v3 和 v4 本次并发数。末尾的题集名称也可以换成 `v4`、`smoke` 或 `layers`。脚本核对题集摘要，逐题输出期望事件和实得事件。本轮融合路径使用可见语料的共现向量。预训练向量端点仅做了协议测试。
