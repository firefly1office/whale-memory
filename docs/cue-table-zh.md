# 线索表（`cueTable`）

一个便宜的旁路：在递记忆之前，先看用户这条消息里有没有「角色可能被问到的词」。它不做召回、不给内容，只回答两件事：

1. 要不要在记忆前面带一句迟疑，比如「我好像有点印象，但不一定对得上」；
2. （可选）一个线索都对不上时，要不要跳过这次全库检索。

**默认关闭。** `injection.surface()` 不传 `cueTable` 就走原来的路径，注入的 block 一个字都不会多。

## 什么时候用

- 你用 `injection.surface()` 在每条用户消息前做记忆注入，希望角色在「只有一点印象」的时候说话更有分寸，而不是要么全想起、要么全不提。
- （进阶）你的库很大，想对短问句跳过无谓的全库检索。注意这会漏掉一部分本该递的记忆，见「局限」。

## 怎么打开

建一张表，传给 `surface`：

```js
import { cueTable, selfExperience, injection } from 'whale-memory-core'

const dir = './memory'
const userText = '你还记得灯塔那个守灯人吗'
const n = 1
const table = cueTable.buildCueTable(selfExperience.loadAll(dir))   // 每次 loadAll 之后重建；纯函数，不读盘
const gate = cueTable.createCueGate()                               // 频控；由你的宿主保存状态

const r = injection.surface(dir, {
  chatKey: 'local:owner',
  text: userText,
  cueTable: table,      // 不传就是老路径
  cueGate: gate,
  turn: n               // 当前是第几轮，频控用
})
// r.block 前面可能多一行 CUE_HINT_LINE
// r.cue = { cover, bestId, hint, hintReason, hintKey }（只在传了 cueTable 时出现）
```

只用线索表查一下消息：

```js
const look = cueTable.lookupCues(table, '你还记得灯塔那个守灯人吗')
// 空库返回 { units: 4, cover: 0, bestId: '', hits: [] }。命中时 hits 每项含 id、matched、cover。
```

## 线索怎么抽、覆盖怎么算

- 切词沿用召回那一套：英文整词（至少 2 个字符）加中文两字组。
- 每条经历一张线索表：从**没封存**的经历的 `then.text` / `then.thought` / `then.quote.text` 里取词，按稀有度排序（超过一半的记录都有的词不算线索），每条最多 8 个（`CUE_PER_RECORD`）。
- 查表时，看消息里的词能盖住某条经历线索的多大比例（`cover`）。例：消息切出 4 个词，某条经历的线索里有 3 个，`cover` 就是 0.75。
- 覆盖率达到 `CUE_HINT_COVER`（0.6）才插迟疑提醒。
- 封存的经历不进表：连「提不提」都不该由这张表决定。

## `surface` 的相关参数

| 参数 | 默认 | 说明 |
| --- | --- | --- |
| `cueTable` | `null` | `buildCueTable` 的结果。不传 = 老路径 |
| `cueGate` | `null` | `createCueGate` 的结果。不传就不限次 |
| `turn` | `0` | 当前轮次，频控用 |
| `cueHint` | `true` | 传了线索表后，要不要插迟疑提醒。`false` = 只用旁路 |
| `cueMinCover` | `0.6` | 覆盖率门槛 |
| `cuePrefilter` | `false` | 要不要用线索表**跳过**全库检索：`false` 不跳过；`'short'` 只对短问句（不超过 6 个词）跳过；`'any'` 一律跳过。跳过时返回 `reason: 'no-cue'` |

`surface` 没有出 block 时，`reason` 会告诉你原因：`vetoed` / `not-private` / `no-cue` / `no-hit` / `recently-shown`。

## 频控

`createCueGate({ maxStreak: 3, minGapTurns: 2 })`：

- 同一个标题（默认 `cue:<经历id>`）最多连着贴 3 次，第 4 次起不再贴；
- 同一个键两次之间至少隔 2 轮；
- 状态用 `gate.toJSON()` 存、`gate.load(state)` 恢复，跨轮保存由你的宿主负责；
- `cueHintFor()` 只判断、不记状态。自己用它的话，真贴了提醒再调 `gate.note(key, turn)`；`surface` 内部已经替你做了。

## 局限与注意

- **迟疑提醒只有一句话**（`CUE_HINT_LINE`），措辞是固定的。如果你需要不同的语气，用 `cueHint: false` 取线索信息，自己写提醒。
- **线索表不会新增召回。** 它只在 block 前加一行字，不会多递或换掉任何一条记忆。
- **`cuePrefilter` 会漏。** 跳过全库检索意味着，消息里一个线索词都对不上时，即使全库检索本来能命中，这次也不递。所以默认不跳过，只有显式设置才开；开之前，用你自己的对话数据对比一下少递了多少。
- **线索是字面的。** 同义改写、换一种说法，线索可能对不上。
- 没有跨会话、跨人的线索隔离：一个记忆目录只服务一个人。
- 频控状态是内存对象，多进程各存各的。
- 要在自己的语料上评估，仓库里有 `node tools/eval-cue.mjs`（`--json` 出机器可读结果）。项目自带语料上的对照数字见 [reports/cue-table-zh.md](reports/cue-table-zh.md)。

## 致谢

线索表、覆盖率门槛与频控的设计借自 [dsh-xiaoyu-wake](https://github.com/abrahamadams2436-glitch/dsh-xiaoyu-wake)（MIT）；只学设计，未复制代码。详见 [借鉴与致谢](attribution-zh.md)。
