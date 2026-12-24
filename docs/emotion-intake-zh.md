# 情绪采集：把"她懂"和"她感到"分开

`whale-emotion-intake` 把一句对话拆成"情绪候选"：分句判断是谁的感受，评价与感受分账，并限制每回合、每天能写多少。纯函数，不碰存储、不碰模型、不联网。

## 什么时候用

角色说"好听""房间有点闷""有点冲"时，这些是**评价**，评价的对象是房间、声音、菜，不一定是她感到的。只有"我觉得心里闷""我有点难过"这类第一人称体验才是她的感受。如果不分开，夸两句心情就飘，说两句难听就沉：情绪通胀。

如果你的角色有情绪或心境状态，并且想用对话来推动它，可以用它判断"这一句能不能推动情绪"。它只给候选，是否采纳由你决定。

## 安装与试跑

```sh
npm i whale-emotion-intake
node node_modules/whale-emotion-intake/example.mjs
```

在仓库里：`node packages/emotion-intake/example.mjs`。

## 最小例子

```js
import { scoreTurn, allowWrite, recordWrite } from 'whale-emotion-intake'

const r = scoreTurn({
  otherText: '我有点难过',
  selfText: '我也有点闷',
  prevAskedSelf: false
})

r.selfEvidence   // ['闷']：她的表达证据
r.otherEvidence  // ['难过']：对方的表达证据
r.write          // { dim: 'v', value: -0.15, source: 'self_felt', a: 1 }
r.moment         // 是否够"值得记住的一刻"
r.sources        // ['other_evidence', 'self_felt']

// 配额：state 由你持有，建议显式传 now
let state = { intakeLog: [] }
const now = Date.now()
if (r.write && allowWrite(state, { turnIndex: 1, now })) {
  state = recordWrite(state, { turnIndex: 1, now, write: r.write }) ?? state
}
```

`scoreTurn` 的输入还有 `contagion`（`{ confidence, push }`，情绪传染来源，置信度 >= 0.4 且 |push| >= 0.12 才算）和 `tone`（默认 `true`，见下文语气）。

## 规则

| 分句 | 处理 |
| --- | --- |
| 第一人称 + 体感/情绪词 | 进情绪维度（强） |
| 省略主语，且上一句在问她感受 | 进情绪维度（弱） |
| 第二、三人称或假设 | 感受词可作证据，不算她的自感 |
| 转述 | 感受词记入 `transferEvidence` |
| 识别出的疑问或否定 | 不记普通证据。对方直接表达不喜欢时仍按偏好处理 |
| 评价 | 她说「这首歌好听」留下评价证据，对方只说这句话时不留证据 |

权重与配额：

- 他直接说喜欢/不喜欢：0.10（唯一带"不"也按极性算的情况）；
- 他的一般情绪词：0，只进证据，但可以作为 moment 的强证据源；
- 她第一人称感受：0.15；
- 每回合最多写一次，变化量不超过 0.15；
- 跨回合配额由 `allowWrite` 判断：两次写入的回合号至少相差 2（第 1 回合写入后最早第 3 回合再写），前 3 回合已写 2 次则跳过，按上海时间每天最多 6 次；
- moment：至少 2 个独立来源，且至少 1 个强来源（`self_felt` / `other_direct` / `other_evidence`，或 `self_weak` + `contagion` 这组弱源组合）；采纳后用 `recordMoment` 记下，同一组来源当天只触发一次，按上海时间每天一共最多 3 次（`MOMENT_DAY_CAP`）。

语气只做抑制：夸张标点、笑声、省略号会把已放行的值乘以 0.5 到 1.0 的系数，**绝不单独产生情绪**。例如 `好听！！！` 不产生情绪，`我有点闷！！！` 比 `我有点闷` 的力度小。

## 返回值与状态函数

`write` 与 `moment` 都只是**候选**。`source: 'self_felt'` 表示"候选来自她第一人称的自感句"，不是模型真的感觉到了什么。

| 字段 | 类型 | 空值 |
| --- | --- | --- |
| `otherEvidence` / `selfEvidence` | `string[]` | 该侧没有通过上述规则的证据时 `[]` |
| `transferEvidence` | `string[]` | 没有转述/引用时 `[]` |
| `write` | `{ dim: 'v' \| 'a', value, source, a? }` | 没有候选时 `null` |
| `sources` | `string[]` | 没有来源时 `[]` |
| `moment` | `boolean` | 不够时 `false` |

证据和 `write` 相互独立：「房间有点闷」会得到 `write: null`，但 `otherEvidence: ['闷']`。证据不会直接改情绪，但可以作为 moment 的来源，所以 `write` 为空时不要丢弃证据。

状态函数：

- `allowWrite(state, { turnIndex, now })`：只读，不修改 `state`。
- `recordWrite(state, { turnIndex, now, write })`：不修改入参，返回新 state（`intakeLog` 保留最近 100 条）；state 非法、缺 `now`、候选不完整时返回 `null`，不占配额。
- `momentDue` 只读；`recordMoment` / `mergeMomentWindow` **会原地更新**你传入的 `state`，请自备状态容器。
- 另有 `classifyClause`、`featureFlags`、`categoryOf`、`wordsInText`、`askedSelf`、`toneFactor` 等纯函数可单独使用。

## 局限与注意

- **时区。**`allowWrite` / `recordWrite` / `momentDue` 按 Asia/Shanghai 划分"当天"。省略 `now` 会读系统时钟，建议显式传入。
- **只有词表和规则**，不做句法分析。词表是手写的，方言、反讽、新词会漏；评价对象词表有限，新名词可能被当成她的体感。
- **已知会误判的几类：**
  - 条件句只按分句判断：「如果下雨，我会很难过」的后半句会被当作她当前的自感；
  - 「喜欢你的话」这类句子里，条件的「的话」会被当成名词「你的话」，条件句漏判；
  - 「和你在一起我很开心」「我告诉她我喜欢你」这类带听者/同伴人称的句子，当前不会产生候选；
  - 「让我」只看是否直接支配感受词，复杂句式可能漏判；
  - 否定、反讽可能漏。
- 把它当"候选"，不是"判定器"；保留采纳或拒绝的余地。
- **不推荐用模型再给一层候选标签。**在去标识化（不把原词发给模型）的前提下，质量达不到可用线，详见 [报告](reports/emotion-intake-zh.md)。
- 版本 0.1.x，接口不保证稳定，变化会写进 CHANGELOG。

设计过程与评测数字见 [报告](reports/emotion-intake-zh.md)。
