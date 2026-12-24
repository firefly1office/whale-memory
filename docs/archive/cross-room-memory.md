# 跨窗口记忆：别人的话，什么时候能带到另一个房间

> [English](en/cross-room-memory.md) · 中文（本页）

一个角色同时活在群聊、主人的私聊、朋友的私聊里。她该记得多少，是产品问题；她**能不能把 A 窗口的话带到 B 窗口**，是安全和分寸问题。

这个仓库里通用的是判定和脱敏，不是某个宿主的实现。

## 一、可见性不是「全共享」或「全隔离」

真实需求通常是：

| 来源 → 目标 | 期望 |
| --- | --- |
| 主人私聊 → 群 | **拒绝**（未经公开的私事不能进群） |
| 本机主人会话 → 群 | 拒绝 |
| 主人私聊 → 朋友的私聊 | 由产品决定（本项目默认放行） |
| 朋友的私聊 → 群 | 由产品决定（默认放行，但我们建议谨慎） |
| 群 A → 群 B | 放行 |
| 同一个房间 | 只有同一套人设槽位才认 |

`createAudience` 把这套判断做成纯函数：

```js
import { createAudience } from 'whale-memory-core/conversation-privacy'

const aud = createAudience({ ownerId: '10001' })
aud.permits('private_10001', 'group_40101')   // false：主人私聊不进群
aud.permits('private_10001', 'private_20002') // true：换成朋友私聊可以接上
aud.permits('group_40101', 'group_40102')     // true
aud.permits('group_1#p_aa', 'group_1#p_bb')   // false：换人设不串
```

**默认值不藏在实现里**：`isActive` 交给宿主（比如人设槽位是否有效、是否已被遗忘），
本项目只提供"主人私聊不流向群"这条硬边界和同房间规则。

## 二、脱敏要在进提示词之前

模型可以决定"要不要提"，但"长什么样能被复述"不该交给模型：

```js
import { redactSensitive } from 'whale-memory-core/conversation-privacy'

redactSensitive('验证码 938475')        // '（密钥略）'
redactSensitive('https://a.example.com/x') // '（链接略）'
redactSensitive('昨天吃了黄焖鸡')          // 原样返回
```

数字（≥6 位）、链接、邮箱、密钥串、24 位以上长串，在内容进入提示词之前就被抹掉。
模型看到的是"（数字略）"——它没法说漏自己没看到的东西。

## 三、事实和事件分开存

她记得"那天聊了什么"（事件），但不一定记得"他爱吃什么"（事实）。这两类东西的更新节奏不一样：
事件只追加，事实会被覆盖。所以事实单独存一个 JSONL：

```js
import { loadFacts, saveFacts, relevantFacts, renderFactsLine } from 'whale-memory-core/fact-store'

const dir = './facts'
saveFacts(dir, [{ kind: 'like', value: '黄焖鸡' }])
const top = relevantFacts(loadFacts(dir), '晚上吃黄焖鸡吗', { limit: 2 })
renderFactsLine(top)   // '（你还记得：你喜欢黄焖鸡。）'
```

`relevantFacts` 只在被问到时挑相关的那几条；没有相关的就返回空——**宁可不说，也不乱说**。

事实从哪里来？两条路：

- `fact-card`：规则兜底，抓"项目叫 X / 我住在 Y / 我不吃 Z"。快、免费，但抓不到隐性说法。
- `fact-judge`：把一批消息交给模型，要求它给出可以在原文中找到的引文；对不上就丢弃。

事实关于谁写在 `subject` 里，由调用方填：`fact-card` 只认得出「我的朋友叫 X」这类关系里的 `subject`，别的都留空。
`subject` 空着时，`saveFacts` 按 `personId` 分人，两个人各自的「我住在 X」不会互相顶掉；但 `renderFactsLine` 会把空的写成「你」。库里有几个人的事实，就要自己填 `subject`。
### 脱敏覆盖到哪、漏掉什么

| 内容 | 处理 |
|---|---|
| 6 位以上数字、手机号 | （数字略） |
| 链接、邮箱 | （链接略）/（邮箱略） |
| 密码、验证码、token | （密钥略） |
| 门牌（3 号楼 502 室、中山路 88 号） | （门牌略） |
| 不带关键词的短数字（「1234」） | **不脱** |
| 金额、年份、页码（3000 块、2026 年、第 88 页） | **不脱** |

短数字不脱是取舍：宁可漏一个「1234」，也别把金额、日期、页码全吃掉。门牌能脱是因为它跟着「号/弄/栋/室」这类单位，误伤面小。

还有一条不属于脱敏、但同样重要：**召回为空时，宿主要求模型不要顺着对方的错前提补细节**。对方把没发生的事当事实说出来（"上次我们去的那个海边"），空结果不是同意的理由。MCP 适配器把这条写进了 `initialize` 的 instructions。


## 四、这条路的代价

跨窗口共享解决了"换个对话就像失忆"，代价是**别人的隐私可能被无意公开**。
本仓库只提供判定与脱敏，剩下的取舍必须由每个宿主自己写清楚：哪些窗口开放、哪些永久隔离、
哪些内容即使开放也只能模糊转述。

本仓库也**不提供**「该不该召回」的检索实现。我们试过用字面匹配做这件事，实测不可用——
15 轮真实样本 0 条有用，过程与数字写在 `docs/pitfalls.md` 第 10 条。

如果不确定，按私密处理。