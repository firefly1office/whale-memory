# 分层记忆与双通道回想

角色写下一件事时的想法，和很久以后回头看时的想法，往往不一样。分层记忆让两者分开保存、分开检索：你可以问「当时她怎么想」，也可以问「后来她又怎么看」。双通道回想则同时用词面和向量两路找原文，再交给本机模型核对来源。

这些功能按需启用。入口是：

- CLI：`memory-layers`、`recall-dual`
- MCP（完整档，`--owner true`，设置 `THEN_LATER_LOCAL_RECALL_PORT`）：`memory_recall_dual`、`memory_attention`
- 库：`import { memoryLayers, dualRecall, activeMemory } from 'then-later'`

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
then-later write --data ./demo --text "我在展馆收了那盏灯。" --unfinished "量一下底座"
then-later memory-layers --data ./demo --layer working
then-later recall-dual --data ./demo --port 8081 --query "展馆那盏灯还要做什么？" --layer working
then-later seal --data ./demo --id <上一步写入的事件 ID>
```

- `--port` 指向本机复核模型。要带令牌、指定模型名，设置 `THEN_LATER_LOCAL_RECALL_PORT`、`THEN_LATER_LOCAL_RECALL_MODEL`、`THEN_LATER_LOCAL_RECALL_TOKEN`，见[用本机模型核对召回](local-recall-zh.md)。
- `--layer` 取 `all`、`working`、`episodic`、`reflective`、`then`、`later`。不给就是 `all`。
- 想用预训练的向量模型，用 `--embed-port` 与 `--embed-model` 成对配置，或设置 `THEN_LATER_EMBED_PORT` 与 `THEN_LATER_EMBED_MODEL`。向量服务要兼容 `/v1/embeddings`，只访问 IPv4 回环地址，拒绝重定向、残缺批次和维度变化。每批最多八段，语料很大时重算向量会慢。0.48 起，这两个环境变量也会让 [`memory_search` 按意思找](../adapters/mcp/README.md#也按意思找)，记忆目录里多一个 `meaning-vectors.v1.jsonl`。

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
import { activeMemory } from 'then-later'

const onEvent = activeMemory.createActiveMemory(memoryDir, {
  chatKey: ownerChatKey,
  allows: row => hostCanRead(ownerChatKey, row),
  port: localJudgePort
})
const hint = await onEvent({ turn: turnNumber, trigger: 'message', text: incomingText })
if (hint.block) contextBlocks.push(hint.block)
```

`turn` 要递增；`trigger` 是 `'wake'` 或 `'message'`；可选 `context` 传上一轮话题。`hint.block` 为空表示这一轮保持安静，`hint.reason` 说明原因。

用 MCP 时，主人服务器绑定一个独立数据目录，设置 `THEN_LATER_LOCAL_RECALL_PORT` 并以 `--owner true` 启动。宿主在唤醒或入站时调用 `memory_attention`，传入递增的回合号，返回内容怎么投递由宿主决定。宿主需要把这两个事件接好，主动记忆才会自动运行。

先设置 `THEN_LATER_LOCAL_RECALL_PORT`。如果按上面的示例封存了唯一的未完事项，先用 `then-later unseal --data ./demo --id <写入时的 ID>` 解封。再运行参考宿主：`node examples/reference-host/host.mjs --active --data ./demo`。启动时触发唤醒，之后每条普通输入触发一个消息回合，已提醒过的事项在 24 小时内不会重复出现。输入 `/quit` 退出。

## 局限与注意

- 查空只说明这次没找到，不要据此编造。
- 默认向量不是预训练语义向量；换说法跨度很大的问题，可能需要接外部向量服务。
- 召回到的引文来自可见字段，不代表问题里的所有细节都被证实；回答具体细节前，对着引文核对。
- 查询和候选原文会发给你指定端口上的本机模型进程，见[用本机模型核对召回](local-recall-zh.md)里的「隐私」。

## 复跑评测

```sh
export THEN_LATER_LOCAL_RECALL_PORT=8081
node tools/eval-dual-recall.mjs v3
```

末尾的题集名可以换成 `v4`、`smoke`、`layers` 或 `temporal`。脚本会核对题集摘要，逐题输出期望事件和实得事件；`THEN_LATER_EVAL_WORKERS`（1 到 4）控制并发，应不超过你的服务的推理槽数。验收数字、逐题对照和设计来源见[开发记录](reports/layered-recall-zh.md)。

## 排查漏召回与控制上下文字数

你可以用 `then-later recall --query "海上灯塔" --explain true` 查看命中和轨迹。`visible` 是参与比较的可见记录数。字面检索会区分没有词重合、重合但未过门槛、通过后被条数限制截掉。混合检索和 `verified` 的命中来自各自的排序器，落选条目上的词和覆盖率来自单独的字面对照。轨迹只读，CLI 和库可用。

在 MCP 的 `memory_recall` 或库的 `surface` 里传 `excerptChars`（至少 80），可以只摘录长原文里的相关片段。词只落在后记里时，长原文会显示开头。节选保留时间、当时的想法和后记，末行提示可按 id 翻全文。默认展示完整原文。

自己拼上下文时，可以从 `then-later` 导入 `renderHitsForContext`，传入命中和 `{ query, budgetChars, excerptChars, lang }`。预算按 JavaScript 字符串长度计，包括标题和分隔符。超出时先缩短节选，整条仍放不下时，可以在 `omitted` 找到它的 id。把最近几轮消息传给 `surface` 的 `history`，它会跳过原文已完整出现的命中，返回 `in-history`。

## 查找待核对的记录

当问题可能记错了前提，或问到了未记下的细节，你可以在 `memory_recall` 中传 `candidates: true`。正常命中在 `items`，待查记录在 `candidates`。每个候选附字面重合词、证据窗口和 `unconfirmed` 标记。先用 `memory_read` 按 id 查原文，再判断它有没有写到所问的事。问到从未发生的事也可能找到用词相似的记录，所以候选默认关闭，自动递回只用正常命中。

库调用可以用 `explainRecall(dir, query, opts)` 或 `recallWithCandidates(dir, query, opts)`。两者都支持 `asOf`，保留普通召回的命中和顺序，只读，不记想起。

## 事实卡的来源

你可以在 `factStore.saveFacts` 的每张卡上设置 `provenance`。从强到弱依次为 `user-confirmed`（本人确认）、`tool-observation`（工具观察）、`self-report`（本人自述）、`reported`（转述）、`bot-inference`（推测）、`roleplay`（扮演）。省略时按自述处理。同一事实重复出现会保留较强来源。`relevantFacts` 默认隐藏扮演和推测；传 `includeInferred: true` 可查看推测。`renderFactsLine` 会标注推测和转述。

## 按日翻经历

你可以给 CLI `read` 传 `--from 2024-02-01 --to 2024-02-29`，或给 MCP `memory_read`、库函数 `selfExperience.readTimeline` 传 `from` 和 `to`。两端按记录的 `day` 计入，也可以只给一端。范围可与 `id`、`asOf`（CLI 为 `--as-of`）一起使用；`limit` 在筛选后生效。默认不返回封存计数。库的全量视图在不指定 `id` 时返回 `sealedHidden`，按整个可读时点统计。

## 限制群发言跨房间流转

宿主可以给 `conversationPrivacy.createAudience` 设置 `groupToPrivate: 'owner-only'`。群消息要离开本群时，用可信的作者信息向 `permits(source, dest, { ownerStatement: true })` 标明是主人本人的话。缺少作者信息时留在本群；同房间的槽位限制和私聊不进群的规则继续生效。默认策略为 `'all'`。

## 分词缓存

混合检索会在进程内复用相同文本的分词结果。你可以用 `THEN_LATER_TOKEN_CACHE_MAX` 调整最多保留的文本条数，默认 `20000`，设为 `0` 即关闭。改写文本或追加后记后，新内容会重新分词。退出进程即释放缓存。
