# 接入指南：把角色接到你自己的宿主

> `whale-memory-core` 负责“经历过什么、后来怎么想”，`whale-emotion-intake` 负责“这句话是不是她的感受”。两者互相独立，也不绑定任何具体的聊天平台或宿主。
>
> 还没写过程序的，先走[从一个空文件夹开始的教程](tutorial.md)。

## 1. 安装

```sh
npm i whale-memory-core whale-emotion-intake
```

Node.js 20+。两个包都是 ESM，无原生依赖。只用记忆、不管情绪，只装 `whale-memory-core` 即可。

## 2. 最小可用：一条经历

```js
import { selfExperience } from 'whale-memory-core'

const dir = './data'
const text = '读到守灯人怕黑'
const { id, at } = selfExperience.addExperience(dir, {
  text,
  thought: '我以为他怕黑'
})
await new Promise((r) => setTimeout(r, 5)) // 让修订严格晚于写入
selfExperience.reviseExperience(dir, { id, thought: '他在给晚归的船留灯' })

selfExperience.currentView(dir, id, { asOf: at })  // 只有「当时」
selfExperience.currentView(dir, id, {})            // 「当时」+「后来」
```

`then` 写下后不可改，`later` 只追加；`asOf` 是“翻回过去”的关键，别用普通覆盖写。`asOf` 传写入时刻的时间戳，就能看到修订前的自己；传当天日期则包含当天所有修订。

`addExperience` 返回写下的整条记录（含 `id`、`at`）；`reviseExperience` 返回 `{ ok, id, at }`；`currentView` 返回带 `then` 和 `later` 的记录对象。

## 3. 情绪候选：一条消息

```js
import { scoreTurn } from 'whale-emotion-intake'

const r = scoreTurn({
  otherText: '房间有点闷',        // 评价对象是房间 → 只进证据
  selfText: '我觉得心里闷',       // 第一人称体验 → 她的感受
  prevAskedSelf: false
})
// r.write          → 可写候选 { dim, value, source, a }；没有就是 null
// r.moment         → 是否构成“时刻”候选（true / false）
// r.selfEvidence   → ['闷']，她自己说的体感词
// r.otherEvidence  → ['闷']，对方说的词，只做证据，不直接改情绪
```

**关键约定**：只有 `write` 才能改情绪；证据不直接改情绪，但可以参与时刻候选的判定。`recordWrite` 返回新状态，不修改入参。

## 4. 宿主接线的四个点

事件名和工具名由你的宿主决定，下表只说每个时机该做什么：

| 时机 | 做什么 |
| --- | --- |
| 上下文注入 | 到点的计划、后果回看、跨天陈述、相关旧经历 |
| 回合结束 | 采集：`scoreTurn` → 宿主决定是否采纳 `write` / `moment` |
| 工具注册 | 给她定时 / 跨天小事的工具——她主动用才算数 |
| 定时任务 | 巩固、封存、清理；不要替她决定做什么 |

回合结束时的采集，大致长这样（`on('after-turn')` 是示意，换成你的宿主的钩子）：

```js
import { allowWrite, recordWrite, scoreTurn } from 'whale-emotion-intake'

let state = {}            // 宿主自己持久化；缺省空对象即可
let prevAskedSelf = false
let turnIndex = 0

// 采纳策略由宿主定；这里示意“配额内的候选都采纳”
const adopt = (r) => true

on('after-turn', (turn) => {
  turnIndex += 1
  const r = scoreTurn({ otherText: turn.other, selfText: turn.self, prevAskedSelf })
  const now = Date.now()
  if (r.write && adopt(r) && allowWrite(state, { turnIndex, now })) {
    const next = recordWrite(state, { turnIndex, now, write: r.write })
    if (next) {                 // 可能返回 null（非法 state / 缺 now / 空候选）
      state = next
      applyToMood(r.write)      // 你的宿主怎么改情绪，自己定
    }
  }
  if (r.moment && adopt(r)) queueMoment(r)
})
```

注意：`allowWrite` 只管配额（冷却、每日上限），**不等于采纳**；示例里的 `adopt` 才是宿主的采纳决定。

## 5. 隐私

- 情绪模块只发候选，不向外发原句；如果要把候选送模型，只送脱敏后的“粗语义 + 句法标记”，不送原话。
- 只采集“主人私聊”是常见选择；群聊和他人的话默认不写她的情绪。
- 状态文件原子写；损坏时宁可不出声，也不当空记录。

## 6. 回滚

每个新能力都配一个独立开关（一个标记文件就够）。注意开关的作用范围：

- 删标记文件 → **只停这一个功能的注入和工具**，不一定会停后台的巩固、封存、清理；
- 要停掉全部后台写入：禁用整个插件，或取消宿主的定时任务；
- 重启 → 工具消失；历史数据保留，不删。

停用是否立即生效，取决于宿主：注入层若每轮读取开关，删标记后下一轮即停；工具是否消失取决于宿主何时重新注册。确认方法：停用后观察下一轮上下文是否仍有该段、工具列表是否还在、定时任务是否还产生注入记录。只看“没有新注入”不足以证明后台已停，要等一个定时周期再看后台任务是否仍在写入。

## 7. 不要做什么

- 别把“评价词”直接写成情绪（好听 ≠ 她开心）；
- 别用完成率、截止日、优先级去管理她的计划；
- 别让回看写成“你没做到”；
- 别让提醒变成催办。

## 8. 局限

- 情绪采集是规则实现，只认词表里的词和句式；想接模型做候选，先读 [情绪采集的开发记录](reports/emotion-intake-zh.md) 里的失败记录再决定。模型候选的效果没有达到可以默认打开的程度，原因也没有查清。
- 开发记录见 [情绪候选的开发记录](reports/integrate-zh.md)（中文）。
