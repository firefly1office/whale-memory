# 图扩展召回（`graphExpand`）

召回时，在字面命中的记录之外，再顺着它们**已经连着的**记录补几条：这一条引用过谁、事后连过谁、和谁在同一段日子里。

**默认关闭。** `recall` 不传 `graphExpand`（或传 `false`），结果与不存在这个功能时完全相同。

## 什么时候用

- 你的角色在写下记录时用了 `refs`，或事后用 `linkExperiences` 连过联想，或给日子起过章节名；你希望想起一件事时，顺带带出和它连着的几件。
- 你把补进来的条目当作「相关线索」，而不是「命中的答案」。

如果你的库里几乎没有 `refs`、`link`、章节，这个功能补不出什么。

## 怎么打开

```js
import { graphExpand, selfExperience } from 'whale-memory-core'

const dir = './memory'
const a = selfExperience.addExperience(dir, { text: '夜里翻完灯塔那一章，守灯人整晚没睡', thought: '他是在等人' })
const b = selfExperience.addExperience(dir, { text: '在海边捡到一只贝壳，壳上有一道裂纹', thought: '像没说完的话' })
selfExperience.linkExperiences(dir, { from: a.id, to: b.id, reason: '都是没说完的等待' })

const baseHits = selfExperience.recall(dir, '灯塔守灯人', { limit: 5 })
// → 只有 a

selfExperience.recall(dir, '灯塔守灯人', { limit: 5, graphExpand: true })
// → [a, b]；b 带 via: { seeds: [a.id], seedCount: 1, kind: 'link' }
```

`via` 说明「为什么想起这条」：

| 字段 | 含义 |
| --- | --- |
| `seeds` | 指到它的基础命中 id（最多留 5 条） |
| `seedCount` | 一共有几条基础命中指到它 |
| `kind` | 最强的那层关系：`refs` > `link` > `chapter` |

## 哪些算邻居

三种关系都来自**已经写下的结构**，不是按文本相似度猜的：

| 关系 | 来源 | 方向 | 说明 |
| --- | --- | --- | --- |
| `refs` | 记录的 `then.refs` | 无向 | 写下时就知道的依据；引用方与被引用方互为一跳 |
| `link` | `link-events.jsonl`（`{ from, to, reason }`） | 无向 | 事后亲手连的联想，两头都算 |
| `chapter` | `chapter-events.jsonl`（给一段日子起的名字） | 组内互通 | `from ≤ day ≤ to` 落在同一章节里的记录互为一跳；章节可以重叠 |

**只做 1 跳。** 两跳起就是「朋友的朋友」：几百条记忆里绕两步几乎人人相连，那不是想起，是把半个库倒回来。

## 补多少、补在哪

扩展只填基础命中**剩下的名额**，且永远排在基础命中后面：

```
基础命中 = [s1, s2]        （limit = 5，还剩 3 个空位）
扩展补入 = [c1, c2, c3]    （排在 s1、s2 后面，不会挤到它们前面）
```

所以打开它不会改变已有命中的内容和顺序；基础命中为空（没有「种子」）时，什么也不补；`limit` 已满时，也不补。

补入的候选按这个顺序排：

1. 被几条基础命中同时指到（越多越靠前）；
2. 指到它的最好那条基础命中的排名（第 1 名指的比第 9 名指的靠前）；
3. 时间（新的先补）。

**补进来的不算「想起」。** `mark: true` 时，只有基础命中会写 `recall-events`；扩展补的条目 `recalls` 不动：角色没被问起这件事，是顺着别的线索想到的。

## 边界

- **封存。** 封存的记录不进邻接表；指向封存记录的 `refs` / `link` 也不连。只有 `includeSealed: true`（角色自己要翻）时才放开。
- **`asOf`。** 邻接表是从 `loadAll({ asOf })` 的结果建的，那一天之后才写下的邻居进不来；翻回那天不会因为扩展把后来的事带出来。
- **`backend`。** `file` 和 `sqlite` 走同一份记录，扩展结果相同。
- **找不到的引用、重复 id** 不参与。
- **与 `ranker: 'verified'` 不兼容。** 同时传会抛错。
- 和 `hybrid` / `embed` 排序可以同用：先按各自的排序得到基础命中，再补邻居。

## 直接调用图扩展函数

`graph-expand.js` 是纯函数（不读盘、不写盘），也可以单独用，输入是 `loadAll` 形状的 rows：

```js
// 接上面的例子，使用同一个 dir、a 和 baseHits
const rows = selfExperience.loadAll(dir)
const graph = graphExpand.buildAdjacency(rows)          // { byId, edges, chapters, rowChapters }
graphExpand.neighboursOf(graph, a.id)                    // [{ id, kind }]，一跳邻居
graphExpand.expandHits({ rows, hits: baseHits, limit: 5 })   // 补位的条目，每条带 via
```

## 局限

- **补进来的不一定是你要的。** 邻居只和种子「连着」，不代表和问题相关。把它们当作线索展示，不要当作答案。库里连得越少，补得越少。
- **大章节会灌很多邻居。** 一段日子里有几百条时，扩展会往这一段里补很多；现在只有排序兜底，没有「每章最多补几条」的上限。如果你的章节很大，建议自己截断补入的条数。
- 邻接表每次召回现建；很大的库（万级）上的耗时没有测过。
- `includeSealed: true` 之下，扩展也会碰到封存的记录。

## 致谢

图扩展的设计借自 Lysmor 的图扩展（AGPL-3.0）；只学设计，没有复制代码。来源登记见 [借鉴与致谢](attribution-zh.md)。评测数字与变异验证见 [reports/graph-expand-zh.md](reports/graph-expand-zh.md)。
