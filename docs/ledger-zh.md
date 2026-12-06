# 四本账与信任六档（ledger + trust）

给「关系里的欠账」和「信任的积累」各一套纯数据模型：承诺、边界、拒绝、和解四本账，加上陌路到交心的六档信任。

**默认关闭，也没有开关。** 这两个模块不会被任何其他模块调用，不读盘、不写盘、不生成提示词；你不 import 它们，它们就不存在。它们没有登记进 `whale-memory-core` 的包入口和 `exports`，要用就从源码仓库里按相对路径引用：

```js
import * as ledger from './packages/core/lib/ledger.js'
import * as trust from './packages/core/lib/trust.js'
```

## 什么时候用

- 你的角色需要「记得自己欠了什么」：答应的事没做到、被越过的界线、拒绝过的事、事后的弥补。
- 你想把这几类情况分开记，而不是揉成一个「好感分」。「他越过我的线」和「他答应的事没做到」不是同一件事，各自该有自己的口径和权重，也可以单独不用。
- 你想要一个「升得慢、掉得快」的信任档位，而不是随分数抖动的数字。

如果你只想让角色记住发生过的事，不需要这两个模块，用经历记录（`selfExperience`）就够了。

## 最小例子

```js
import * as ledger from './packages/core/lib/ledger.js'

let events = []
events = ledger.record(events, 'promise', 'made', {
  id: 'p1', text: '周末帮他看简历', dueAt: '2026-12-01T00:00:00Z', at: '2026-11-25T10:00:00Z'
})
events = ledger.record(events, 'promise', 'overdue', { id: 'p1', at: '2026-12-02T10:00:00Z' })
events = ledger.record(events, 'promise', 'overdue', { id: 'p1', at: '2026-12-05T10:00:00Z' })
events = ledger.record(events, 'repair', 'attempted', {
  id: 'r1', target: { book: 'promise', id: 'p1' }, scope: 'partial', at: '2026-12-06T00:00:00Z'
})

const snap = ledger.foldLedger(events)
snap.promise.get('p1')   // { status: 'overdue', overdueCount: 2, weight: 2, totalWeight: 3, ... }
snap.repair.get('r1')    // { level: 'partial', attempts: 1, ... }

ledger.overduePromises(snap, { now: Date.parse('2026-12-06T00:00:00Z') })
// [{ id: 'p1', daysLate: 5, overdueCount: 2, weight: 2, totalWeight: 3, ... }]
ledger.summarize(snap)   // 四本账各自的计数；summarize().promise.weight 只算没了结的承诺
```

`record` 返回新数组，旧数组和旧事件都不动。`at` 不传就取当下时间。

信任档位：

```js
import * as trust from './packages/core/lib/trust.js'

let state = trust.createTrustState()           // { level: 1, upStreak: 0, milestones: [] }
for (const score of [40, 40, 40]) {
  const r = trust.advanceTrust(state, score)   // 不修改传入的 state
  state = r.state
  console.log(r.decision.direction, r.decision.to, r.decision.reason)
}
// hold 1 awaiting-evidence
// hold 1 awaiting-evidence
// up 2 confirmed

trust.foldTrust([40, 40, 40, 10]).state          // { level: 1, upStreak: 0, milestones: ['known'] }
```

分数（0 到 100）由你给：来自你自己的评估、人工打分或别的模块。`trust.js` 不生成分数，也不读系统时间。

## 为什么分开记

| 账 | 记什么 | 怎么算 |
| --- | --- | --- |
| 承诺 | 答应了却没做到 | 拖得越久欠得越重：每逾期一次权重翻倍，封顶 |
| 边界 | 说好了不越的线被越了 | 记次数，不记情绪 |
| 拒绝 | 拒绝过什么，后来立场变没变 | 拒绝不是错误，改口也不是背叛 |
| 和解 | 为上面某一处欠账做过的弥补 | 补到哪一步了 |

## 事件格式

每条事件是一个 JSON 对象（要落盘的话，一行一条）。四个信封字段：

| 字段 | 必填 | 说明 |
| --- | --- | --- |
| `book` | 是 | `promise` / `boundary` / `refusal` / `repair` |
| `action` | 是 | 见下表；不认识的 book / action 直接报错 |
| `id` | 是 | 这条账的 id，不透明，库不解析它的格式 |
| `at` | 是 | ISO 8601；用 `record` / `ledgerEvent` 构造时不传就取当下 |

各本账的动作与额外字段：

| 账 | action | 额外字段 | 意思 |
| --- | --- | --- | --- |
| 承诺 | `made` | `text`（必填，最多 500 字）、`dueAt?`（ISO 或 null） | 许下一件事；没定什么时候还就不填 `dueAt`，不算逾期 |
| 承诺 | `kept` | `note?`（最多 200 字） | 做到了 |
| 承诺 | `overdue` | `note?` | 又逾期了一次 |
| 承诺 | `released` | `reason?` | 这个承诺算了、撤了（不是失信） |
| 边界 | `set` | `text`（必填） | 立一条边界，或重新立起来 |
| 边界 | `crossed` | `note?` | 这条线被越了一次 |
| 边界 | `lifted` | `reason?` | 这条边界撤了 |
| 拒绝 | `declined` | `text`（必填）、`reason?` | 拒了一件事 |
| 拒绝 | `repeated` | `note?` | 同一件事又拒了一次，立场没变 |
| 拒绝 | `withdrew` | `reason?` | 改口了 |
| 和解 | `attempted` | `target`（必填：`{ book, id }`，只能指向前三本账）、`scope`（`partial` / `full`）、`note?` | 为某一处欠账做了一次弥补 |

字段原样保留，不裁剪、不改写。超长、空 id、认不出的取值、缺必填字段，在构造时就抛 `LEDGER_EVENT_INVALID`，不会把坏事件留到折叠那一步。多出来的未知字段不报错，但不会带出去。

## 折叠后的状态

`foldLedger(events)` 按顺序重放，返回四个 `Map<id, state>`：

| 账 | 状态字段 |
| --- | --- |
| `promise` | `text`、`dueAt`、`status`（`open` / `kept` / `overdue` / `released`）、`overdueCount`、`weight`、`totalWeight`、`lastAt` |
| `boundary` | `text`、`status`（`active` / `lifted`）、`crossings`、`firstCrossedAt`、`lastCrossedAt`、`lastAt` |
| `refusal` | `text`、`reason`、`status`（`held` / `withdrew`）、`repeats`、`lastAt` |
| `repair` | `target`、`level`（`open` / `partial` / `repaired`）、`attempts`、`lastAt` |

几条口径：

- 只追加，没有「删掉一条」的事件。`lifted` / `withdrew` / `released` 也只是新事件。
- 同一 id 再记一次 `made`，只更新文案与期限，不清历史欠账（`overdueCount` 留着）。
- 边界撤了，越界次数照样留着：撤了不等于没越过。
- 遇到坏事件，`foldLedger` 直接抛错（带第几条和错误码），不会返回一个「看起来正常」的快照。
- 一条和解记录只能对着一处欠账；同一 id 的 `target` 前后不一致就报错。

### 逾期权重

第 n 次逾期的权重是 2 的 n-1 次方，**封顶 8**（`OVERDUE_WEIGHT_CAP`）：

| 第几次逾期 | 1 | 2 | 3 | 4 | 5 | 6 |
| --- | --- | --- | --- | --- | --- | --- |
| 单次权重 | 1 | 2 | 4 | 8 | 8 | 8 |
| 累计 `totalWeight` | 1 | 3 | 7 | 15 | 23 | 31 |

- `weight` 是最近一次逾期的权重（当前档位），适合写进提示词说「这次多重」；`totalWeight` 是历次之和，适合管理页看总账。
- `overduePromises(snapshot, { now })` 只列到期且没了结（`open` / `overdue`）的承诺，按累计权重降序、逾期天数降序、id 排序，同样的数据永远同样的输出。
- 补上（`kept`）或撤掉（`released`）的承诺不再计入 `summarize().promise.weight`，但它的逾期历史仍留在状态里。

### 和解三档

| 档 | 名字 | 什么时候到这一档 |
| --- | --- | --- |
| `open` | 未和解 | 一次尝试都没有 |
| `partial` | 部分和解 | 有一次 `scope: 'partial'` 的尝试 |
| `repaired` | 已和解 | 有一次 `scope: 'full'` 的尝试 |

只升不降：`repaired` 之后再记一次 `partial`，仍是 `repaired`。想「反悔」，就追加一条新的欠账（比如新的 `overdue`），而不是把旧的和解改成没发生过。

和解账只记「补到哪一步了」，不记谁道的歉、对方接不接受：那是对话内容，属于经历记录。

如果你手上只有一串尝试、没有完整事件流，可以用 `repairLevelForAttempts(scopes)`。

## 信任六档

分数 0 到 100，每档有一个最低分（`enter`）：

| 档 | key | 名字 | 进这一档的最低分 |
| --- | --- | --- | --- |
| 1 | `stranger` | 陌路 | 0 |
| 2 | `acquaintance` | 相识 | 12 |
| 3 | `familiar` | 相熟 | 30 |
| 4 | `trusted` | 信赖 | 50 |
| 5 | `entrusted` | 托付 | 70 |
| 6 | `confidant` | 交心 | 88 |

`levelForScore(score)` 只看分数落在哪一段，用来解释「这个分数对应哪一档」；**当前档位**由 `advanceTrust` 一步步走出来，两者可以不一样。

### 升得慢，掉得快

- **升档**：要连续 3 次（`UP_CONFIRMATIONS`）观测都停在下一档或更高，并且每次只升一档。从第 1 档直接打 100 分，三次也只到第 2 档。中途落回同档或掉档，攒的证据清零。
- **掉档**：分数跌破本档的最低分，一次观测就掉，可以一次掉多档。

所以跨同一个分界、同样大小的变化，往上是先「攒着」，往下是立刻生效。例：69 分在第 4 档，71 分在第 5 档。第 4 档 +2 分只算攒了一次，档位不动；第 5 档 -2 分，一次就掉回第 4 档。

这样定的原因：信任要靠证据攒，失去只要一次。升档太容易，一次偶然的好表现就会顶掉长期观察；掉档有缓冲，事实已经变了，角色还挂着「交心」的牌子。

### 里程碑

| id | 名字 | 到第几档时拿 |
| --- | --- | --- |
| `known` | 认下这个人 | 2 |
| `trusted` | 敢把一件事托给她 | 4 |
| `confidant` | 交过心 | 6 |

- 里程碑只在第一次升到该档时记；重升不重复记。
- 掉档不收回：「到过」是经历，不改写。状态里的 `milestones` 保留全部，当前档位是另一回事。想知道「现在还够得上哪几条」，用 `level` 与 `milestonesForLevel(level)` 比。
- `createTrustState({ level, upStreak, milestones })` 可以从存档恢复；未知的里程碑 id 直接报错。

`foldTrust(scores, { initial })` 回放一串分数，返回最终状态和每一步的判定（`direction`、`reason`、`missing` 等），排错时能看到是哪一次观测把档位推上去的。

## 接进你的应用

这两个模块只管数据，下面几件事要你自己做：

- **落盘。** 事件已经是可以直接 `JSON.stringify` 成一行的形状。可以复用 `event-log.js` 的 `createLog('ledger-events.jsonl')`（只追加、坏行计数、加锁），也可以自己建事件文件。
- **擦除。** 撤回一条经历时，`erase` 不会清账本文件（它只认自己登记过的事件文件）。如果你落盘了，要自己处理，否则撤回经历后，它带来的欠账还在。
- **提示词。** `overduePromises` 和 `summarize` 只给数字和短文案。怎么说成一句话由你决定。建议做成「默认返回空串」的渲染函数，不要让账本自己开口。
- **信任分数。** 谁来打分，是你的设计决定。

## 局限

- 信任档位的阈值（12 / 30 / 50 / 70 / 88）和「连续 3 次」是一个可测的起点，不是校准过的参数。用在真实对话前，建议用你自己的数据回放一遍。
- 没有长期演化的验证：很多次升降档之后，`upStreak` 和里程碑的表现取决于你怎么给分。
- `overduePromises` 用时间戳差值除以一天来算「逾期几天」，跨时区或夏令时可能与本地日历差一天；计数与排序不受影响。
- `packages/emotion` 里已有 `trust` / `closeness` 的投影，与这里的六档没有对齐，也没有互相引用。
- 类型声明随源码提供：`packages/core/lib/ledger.d.ts`、`packages/core/lib/trust.d.ts`。

## 致谢

四本账与信任六档的设计借自 dsh-emotion-state（MIT）；实现为自写，未复制其代码。详见 [借鉴与致谢](attribution-zh.md)。开发记录与原始说明见 [reports/ledger-zh.md](reports/ledger-zh.md)。
