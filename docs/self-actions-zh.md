# 自主行动日志：她做过什么，谁发起的

> 实验层入口（见包里的 `api-tiers.json`）：`/self-actions` 可能在小版本里改名或改参数，用的话请锁定版本。

`whale-memory-core/self-actions` 是一份只追加的行动日志：每条记录"做了什么、谁发起的、结果如何"。它是"她有没有主动性"唯一可核对的来源。

原则只有一条：**这里只存事实，不存判断。**"是不是她自己发起的"由你声明，库不推断、不打分。

## 什么时候用

你想在事后回答"这一周她自己动手了几次"，而不靠回忆或模型自述。三件事分开存：

- 做了什么（`action`）：存了一版稿、读回来、登记了一个计划……
- 谁发起的（`source`）：`asked`（用户要求）/ `self`（她自己）/ `unknown`（说不清）；
- 结果如何（`outcome`）：成功、冲突、没发出去……

## 最小例子

```js
import { createSelfActionLog } from 'whale-memory-core/self-actions'

const dir = './data'
const since = Date.now()
const log = createSelfActionLog({ dir, actions: ['draft_save', 'draft_read', 'project_start'] })

log.record({ action: 'draft_save', source: 'self', outcome: 'ok', itemRef: 'it_1' })
// { ok: true }

log.read({ since, source: 'self' })
// { ok: true, total, rows: [...], corrupt: 0 }

log.summarize({ days: 7 })
// { ok: true, windowDays: 7, total, bySource: { self, asked, unknown }, byOutcome, byAction, daily: [...], corrupt }
```

`source` 怎么判，可以配合 [发起来源判据](action-source-zh.md)。

## 存什么

文件是 `<dir>/self-actions.jsonl`，一行一条：

```json
{"v":1,"at":1795433813075,"day":"2026-11-23","action":"draft_save","source":"self","outcome":"ok","itemRef":"it_9k79oqcn","triggerLen":3}
```

| 字段 | 谁决定 | 说明 |
| --- | --- | --- |
| `action` | 你 | 白名单在 `createSelfActionLog({ actions })` 时传入，库不内置词表；传空数组则不限制。最长 40 字符 |
| `source` | 你声明 | `asked` / `self` / `unknown`；传别的值一律记 `unknown`，不猜 |
| `outcome` | 你声明 | 小写短标识（`ok` / `conflict` / `disabled` …），以字母开头、最长 24 个字符；非法值记 `unknown`；默认 `ok` |
| `itemRef` | 你 | 指向被操作对象的 id，可选 |
| `triggerLen` | 你 | 触发文本长度，可选 |
| `triggerDigest` | 你 | 你自己算的摘要（建议 HMAC），可选 |
| `day` | 库 | 本地时区的日期，用来按天分组 |

`record` 返回 `{ ok: true }`，或 `{ ok: false, code }`；失败码只有四个：`invalid_input`、`limit`、`busy`、`storage_error`。`read` 支持 `since`、`until`、`action`、`source`、`outcome`、`limit` 过滤。

## 保证

- 只追加：`O_APPEND` + `fsync`，一行一次写；历史行永远不重写。
- 末尾停在半行（崩溃/掉电）时，下一次写入先补换行，旧半行留作坏行，新记录照常可读。
- 并发安全：用目录锁，多进程同时写不丢行。
- 容量：默认 5000 行（`maxLines`），到顶**拒绝写入**（`limit`），不裁剪历史、不悄悄丢最早的行。
- 坏行跳过并计数（`corrupt`）；整份读不出来返回 `storage_error`，不假装空。
- `dir` 不存在时会自动创建。

## 隐私：不存触发文本

**不存触发文本，也不存它的裸哈希。** 短句（"第三章""继续""好"）对字典枚举几乎不设防，存 sha256 等于存明文。要留痕就用你自己持有的密钥算 HMAC，作为 `triggerDigest` 传进来；或者只存 `triggerLen`。

## 局限与留给你的四件事

库不判断 `source`：它只是个产品口径，不是能从日志里算出来的事实。下面这些由你决定：

1. **asked / self 的判定口径**：看触发句里的祈使词，还是看有没有人在场，你自己定（推荐用 [发起来源判据](action-source-zh.md) 的结构化方式）；
2. **outcome 的语义**：`conflict` 在你的产品里是什么，库不知道；
3. **日志进不进提示词**：一旦角色能读到自己的计数，"观测"就变成了"目标"；
4. **要不要算"自主率"**：算的话，分母是什么必须写清楚，否则"三个零"解释不了任何事。

`unknown` 多是正常的：宁可少记一次"自主"，也不要把"被叫去做"写成"她自己想做"。更多原则见 [只记事实，不记自述](facts-not-self-report-zh.md)。

设计来历与测试清单见 [报告](reports/self-actions-zh.md)。
