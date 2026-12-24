# 事实键（`factKey`）

把某件事的「某一面」记成一条可以被取代的事实：同一个键再记一次，新的取代旧的；旧的不会被改或删，只是读的时候标成「已被取代」。

**默认关闭。** 它是一个独立的数据层：只在你显式调用 `factKey.setFact` 时才会产生文件，不接召回、不进注入、不参与封存判定。不调用它，记忆目录里就不会出现它的文件。

## 什么时候用

经历记录是整条不可变的：`then` 一个字都不改，改主意是追加 `later`，别再提起是封存。但有些事比「整条」更细。她上个月说爱喝拿铁，这个月说戒了：把整条经历封掉太重，改 `then` 又违背不可变。

事实键按 **`对象.方面`** 把这类事切开，只追加：

- 想知道「现在这一面是什么」，读现行事实；
- 想知道「以前怎么说过」，读这个键的家谱；
- 想退回旧说法，把旧值再写一次。

## 最小例子

```js
import { factKey } from 'whale-memory-core'

const dir = './memory'   // 你的记忆目录（首次写入时创建）

factKey.setFact(dir, { key: '她.咖啡', value: '喜欢拿铁', about: '阿秋' })
// → { ok: true, noop: false, id, at, key, value, about }，首次写入没有 supersededBy

const r = factKey.setFact(dir, { key: '她.咖啡', value: '戒了，改喝无糖茶', about: '阿秋', note: '她自己说的' })
// → r.supersededBy 是被取代的那条的 id。无法确认旧记录可见时省略这个字段。

factKey.currentFacts(dir)                // 每个键只剩最新一条：[{ key: '她.咖啡', value: '戒了，改喝无糖茶', ... }]
factKey.historyOf(dir, '她.咖啡')         // 完整家谱（旧到新），旧的那条带 supersededBy
```

其他读取方法：

```js
const { rows } = factKey.readAll(dir)
const until = Date.now()
const expId = 'exp_example'               // 换成你要查的经历 id
factKey.readFacts(dir)                    // { all, current, byKey, bad }；all 里旧的一代带 supersededBy
factKey.factsForExp(dir, expId)           // 某条经历带出来的事实，每条带 isCurrent（0.43 起默认视图：经历封存着就是空清单）
factKey.factsForExp(dir, expId, { includeSealed: true, reason: 'erase-check' }) // 撤回前核对用全量视图
factKey.derive(rows, { until })           // 纯函数：事件行 → 现行
```

- **noop**：同键、同值、同 `about`、同 `expId` 再写一次，不产生新事件，只返回 `{ ok: true, noop: true, key, value }`。`note` 不参与这个判断。
- **按某一刻回看**：`readFacts` / `currentFacts` / `historyOf` 收 `{ until }`，可以传毫秒时间戳或 `'2026-11-15'` 这样的日期，按那一刻重放，之后写的事件看不见。看不懂的 `until` 抛 `FACT_BAD_UNTIL`。
- **撤销**：想退回旧说法，再 `setFact` 一次旧值就行，家谱不会丢。

## 文件：`fact-events.jsonl`

在记忆目录下，一行一条，只追加，不回写：

```json
{"v":1,"type":"fact_set","id":"fact_mhx7k2a9","key":"她.咖啡","value":"戒了，改喝无糖茶","about":"阿秋","expId":"exp_mhx7k2a9","note":"她自己说的","at":"2026-11-27T00:41:02.113Z","day":"2026-11-27"}
```

| 字段 | 口径 |
| --- | --- |
| `v` / `type` | 恒为 `1` / `fact_set`（认不出的当坏行） |
| `id` | `fact_` 前缀，不透明，永不复用，不要解析 |
| `key` | `对象.方面`：中间至少一个点，两边都不为空；最多 120 字。`她.喜欢.咖啡` 这种更细的方面也行 |
| `value` | 这一面现在是什么；必填，最多 500 字，原样保存（不 trim） |
| `about` | 可选，最多 120 字：这件事是关于谁的（人或物），只用于展示和排查，不参与键的同一性判断 |
| `expId` | 可选，最多 120 字：写这条事实时依据的经历 id，须指向可见经历。`erase` 撤回那条经历时，这条事实一起清 |
| `note` | 可选：一句说明，最多 200 字 |
| `at` / `day` | 写入时刻（ISO 8601）与本地日 |

**取代关系不存在文件里**，由「同一 `key` 的下一条事件」在读时推出来（标 `supersededBy` / `supersededAt`）。所以写路径永远只有追加，不会出现「改了一半」的文件。

## 坏行与擦除

- **坏行 fail closed。** 读现行事实时有坏行，抛 `FACT_EVENTS_CORRUPT`，不把看不清的东西当成「没有」。`setFact` 也拒绝在坏行上继续叠。`allowCorrupt: true` 只给备份、计数这类不对外展示的用途，不要用它做展示。`factsForExp` 同样默认 fail closed。0.43 起这些默认读取还要读封存状态：封存日志有坏行时抛 `SEAL_EVENTS_CORRUPT`；带 `expId` 且经历封存着的事实默认不出现（`readAll` 也一样，原始事件日志要 `includeSealed: true` + `reason`）。
- **与 `erase` 配合。** `fact-events.jsonl` 已登记进 `erase` 的事件文件清单：撤回一条经历时，`expId` 指向它的事实事件一起清，返回的 `removed` 里多一个 `fact` 计数。被撤回的经历带出来的事实不会孤零零留着；上一代自然重新成为现行。
- 事实文件里有坏行时，擦除整次拒绝（`ERASE_EVENTS_CORRUPT`，`file: 'fact-events.jsonl'`），不假装删干净了。

## 局限与注意

- **不接召回。** 事实键不影响 `recall` 排序，不进注入，不进 `waking` / `book` / `recap`。要让角色用上现行事实，由你读出来放进提示词。
- **不进 SQLite。** `backend: 'sqlite'` 时事实事件仍只在 JSONL 里。
- **不检测冲突。** 同一个键写两个互相矛盾的值，后写的赢，库不判断哪个更可信。
- **不自动抽取。** 事实由你的应用（或角色自己）显式写，库不从对话里猜。
- **与 `fact-cards.jsonl` 并存。** 那是另一套「关于他的稳定事实」（`fact-store.js`），口径不同：它带置信度，单值类（项目、地点、名字、关系）的旧值标 `supersededBy`，预算和喜好类可以同时保留多条。
- **没有 undo API。** 撤销就是再写一次旧值。
- **`value` 里抄的原话不会跟着清。** 如果你把记录原句写进 `value`，又让 `expId` 指另一条，撤回后按字节扫目录仍能搜到那句话。撤回前先用 `factsForExp(dir, id, { includeSealed: true, reason: 'erase-check' })` 看有哪些事实指向它（经历封存着时默认视图给的是空清单）。
- **判坏的口径一样。** `erase` 和 `fact-key` 都按 `isValid` 判：事实文件里有一行不合格，`currentFacts` 会抛 `FACT_EVENTS_CORRUPT`，撤回也整次拒绝（`ERASE_EVENTS_CORRUPT`）。导入要剔行时事实文件有坏行，也拒绝导入（`IMPORT_FACTS_CORRUPT`）。
- **坏行检查。** `whale-memory doctor <记忆目录>` 不检查 `fact-events.jsonl` 的坏行。用 `whale-memory selftest --data <数据根>` 检查。
- **并发。** `setFact` 和 `erase` 共用记忆目录的写锁，同一目录的写入会串行执行。
- `value` 不做 trim：`'拿铁'` 和 `'  拿铁  '` 算两代。

## 致谢

「对象.方面」的事实键思路借自 [dsh-fish-memory](https://github.com/Yuuyuko-uu/dsh-fish-memory)（自定义许可，只学思路，未复制代码）。详见 [借鉴与致谢](attribution-zh.md)。开发记录见 [reports/fact-key-zh.md](reports/fact-key-zh.md)。
