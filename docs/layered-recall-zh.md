# 分层记忆与双通道回想

角色写下一件事时的想法，和很久以后回头看时的想法，往往不一样。分层记忆让两者分开保存、分开检索：你可以问「当时她怎么想」，也可以问「后来她又怎么看」。双通道回想则同时用词面和向量两路找原文，再交给本机模型核对来源。

这些功能按需启用。入口是：

- CLI：`memory-layers`、`recall-dual`
- MCP（以主人身份启动）：`memory_recall_dual`、`memory_attention`
- 库：`import { memoryLayers, dualRecall, activeMemory } from 'whale-memory-core'`

`recall-dual` 需要一个本机模型服务来核对来源，怎么起见[用本机模型核对召回](local-recall-zh.md)。

## 记忆分几层

| 层 | 内容 | 何时可见 |
| --- | --- | --- |
| 工作记忆 `working` | 自己写下的未完事项 | 未处理或重新打开。办完、搁置会退出这一层 |
| 经历 `episodic` | 当时写的经过、场景、引文和出处 | 按经历的时间和权限读取 |
| 反思 `reflective` | 当时的想法和感受，以及后来追加的想法和感受 | 每个字段保留自己的来源路径和记录时间 |
| 当时的想法和感受 `then` | 写下经历时的 `then.thought` 与 `then.feeling[i]` | 同该经历的时间、权限和封存状态 |
| 后来的想法和感受 `later` | 后记中的 `later[i].thought` 与 `later[i].feeling[j]` | 后记已经写下且整条来源链可见 |

例如，阿秋写下「当时喜欢灰色」，次月又写「现在喜欢靛蓝」。检索结果可以分别指向 `then.thought` 与 `later[0].thought`。按一月的时间切片查询，只能看见当时已经写下的部分。

这些视图在读取时从同一条经历生成，不需要迁移数据。

### 封存和权限

封存使用已有的 `seal` / `unseal`。进入双通道前，先判定记录可见性，再沿 `then.refs` 检查被引用的经历。任一来源被封存、被撤回或超出当前权限，依赖它的记录也退出本次视图。没有明确记录的来源关系，系统不会去猜。模型调用返回后，会再核对一次来源字段和当前可见性。

## 怎么用

在独立的虚构数据目录里试一试：

```sh
whale-memory write --data ./demo --text "我在展馆收了那盏灯。" --unfinished "量一下底座"
whale-memory memory-layers --data ./demo --layer working
whale-memory recall-dual --data ./demo --port 8081 --query "展馆那盏灯还要做什么？" --layer working
whale-memory seal --data ./demo --id <上一步写入的事件 ID>
```

- `--port` 指向本机复核模型。要带令牌、指定模型名，设置 `WHALE_LOCAL_RECALL_PORT`、`WHALE_LOCAL_RECALL_MODEL`、`WHALE_LOCAL_RECALL_TOKEN`，见[用本机模型核对召回](local-recall-zh.md)。
- `--layer` 取 `all`、`working`、`episodic`、`reflective`、`then`、`later`。不给就是 `all`。
- 想用预训练的向量模型，用 `--embed-port` 与 `--embed-model` 成对配置，或设置 `WHALE_EMBED_PORT` 与 `WHALE_EMBED_MODEL`。向量服务要兼容 `/v1/embeddings`，只访问 IPv4 回环地址，拒绝重定向、残缺批次和维度变化。每批最多八段，语料很大时重算向量会慢。

返回 `status`（`related` 或 `unmatched`）和 `items`。每条带来源字段、逐字引文和 `layer`；`route` 说明是哪条路径找到的（`event` 或 `fusion`）。

## 它怎么判断问的是哪一层

「刚贴上时，我觉得方便吗？」会去找当时的想法字段；「后来我有什么新看法？」会去找后记。明确询问地点、人物、做法的句子仍按事件检索，例如「当时我觉得方便的那张表贴在哪里？」。需要直接指定时点时，用 `--layer then` 或 `--layer later`。

问题限定了想法的时点时，同一事件的正文和场景各取最多 160 个字符，帮助理解「它」「这样」等指代。选事件和选引文分两步：即使这个事件没有那个时点的想法，也可以被选中，此时直接返回空。可引用的编号只分配给所问时点的想法和感受，模型生成的解释不会写进记忆。

## 两路检索怎么合

一般事件查询先走事件核对：本机模型对候选做前提核对，只有能在最新可见字段里逐字定位的引文才会返回。找不到时，再进入下面的融合检索。指定某一层、或由主动记忆触发时，直接走融合检索。

1. 把可见的原文字段切成有重叠的片段。词面通道按 BM25 检索，用项目已有的中文分词和同义词变体。
2. 向量通道独立检索片段。默认用本次可见语料的词共现统计生成向量，按余弦相似度排序；也可以换成上面说的外部向量服务。默认方案依赖语料里可观察的上下文，罕见词、很小的库和全新措辞可能没有向量信号。
3. 两边分别按事件去重，最多各取 20 个事件，用倒数排名融合。最多五个候选交给本机模型选一个，再核对问题里已有的前提和能支持判断的原文。返回一条来源可定位的引文，或者空。

## 主动记忆

新的私聊消息或唤醒事件，可以让角色「想起」相关的经历、反思或未完事项。它和上面共用同一套候选与核对逻辑：

- 唤醒事件只挑仍然开放的工作事项。
- 同一会话实例每个回合最多递一条，同一事件 24 小时内只递一次。
- 新回合抵达后，较早回合迟到的结果自动丢弃。
- 重建宿主实例会重置这个展示预算。
- 只在私聊里触发。

宿主在自己的入站消息和唤醒事件上调用同一个回合函数。每个主人会话创建一个实例，`allows` 应复用宿主的身份与人格可见性判断。返回的 `block` 只供这一回合的上下文使用：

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

`turn` 要递增；`trigger` 是 `'wake'` 或 `'message'`；可选 `context` 传上一轮话题。`hint.block` 为空表示这一轮保持安静，`hint.reason` 说明原因。

用 MCP 时，主人服务器绑定一个独立数据目录，设置 `WHALE_LOCAL_RECALL_PORT` 并以 `--owner true` 启动。宿主在唤醒或入站时调用 `memory_attention`，传入递增的回合号，返回内容怎么投递由宿主决定。宿主需要把这两个事件接好，主动记忆才会自动运行。

想看效果，可以运行参考宿主：`node examples/reference-host/host.mjs --active --data ./demo`。启动时触发唤醒，之后每条普通输入触发一个消息回合，你可以在同一进程里依次看到提醒、去重和安静三种结果。

## 局限与注意

- 查空只说明这次没找到，不要据此编造。
- 默认向量不是预训练语义向量；换说法跨度很大的问题，可能需要接外部向量服务。
- 召回到的引文来自可见字段，不代表问题里的所有细节都被证实；回答具体细节前，对着引文核对。
- 查询和候选原文会发给你指定端口上的本机模型进程，见[用本机模型核对召回](local-recall-zh.md)里的「隐私」。

## 复跑评测

```sh
export WHALE_LOCAL_RECALL_PORT=8081
node tools/eval-dual-recall.mjs v3
```

末尾的题集名可以换成 `v4`、`smoke`、`layers` 或 `temporal`。脚本会核对题集摘要，逐题输出期望事件和实得事件；`WHALE_EVAL_WORKERS`（1 到 4）控制并发，应不超过你的服务的推理槽数。验收数字、逐题对照和设计来源见[开发记录](reports/layered-recall-zh.md)。
