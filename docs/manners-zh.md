# 知道不等于说（manners）

> 实验层入口（见包里的 `api-tiers.json`）：`/manners` 可能在小版本里改名或改参数，用的话请锁定版本。

角色记得的事，不一定都能说。`manners` 只管出口：在这个场合，这件事能原话说、只说个大概，还是这次不提。

**默认关闭。** 不显式传 `enabled: true`，`decideManners` 恒返回「可以说」，`renderMannersHint` 返回空串，你的接入代码不需要多写分支。

它不在包入口里，按子路径引入：

```js
import { decideManners, renderMannersHint } from 'whale-memory-core/manners'
```

## 什么时候用

- 别人在私聊里讲的事，不该被拿到群里复述；
- 主人私聊里说的话，不该被带到别人面前；
- 私事不该在任何场合都直说。

这套机制不改记忆、不改召回，只在出口给一句话。它只做判断，不做识别：**场合、敏感度、来源都由你传**，库不猜。

## 最小例子

```js
import { decideManners, renderMannersHint } from 'whale-memory-core/manners'

const d = decideManners({
  enabled: true,              // 不传就是关
  place: 'owner-private',     // owner-private | other-private | group | public
  sensitivity: 'private',     // normal | private | secret
  source: 'other-said',       // owner-said | other-said | herself | unknown
})
// d = { mode: 'paraphrase', reason: 'third-party-private-in-owner-dm' }

renderMannersHint(d)               // '这次只说个大概：不引原话、不点具体细节。'
renderMannersHint(d, { lang: 'en' })

// 关闭时
const off = decideManners()        // { mode: 'say', reason: 'disabled', off: true }
renderMannersHint(off)             // ''
```

把 `renderMannersHint` 返回的一行放进提示词里这条记忆的旁边即可；空串就什么都不加。

## 三种出口

| 出口 | 意思 | 提示行 |
| --- | --- | --- |
| `say` | 原话可以说 | 这次可以说，不用绕。 |
| `paraphrase` | 说个大概：不引原话、不点具体细节 | 这次只说个大概：不引原话、不点具体细节。 |
| `withhold` | 这次不提 | 这次不提这件事。不是忘了，是这次不说。 |

`withhold` 不能被写成「我不记得」「没有这回事」：那是把「选择不说」说成「不知道」，等于用假话保护隐私。提示行里明确写了「不是忘了，是这次不说」。

## 判断表

按顺序，命中第一条就返回：

| # | 条件 | 出口 | 理由 id |
| --- | --- | --- | --- |
| 1 | 没打开（默认） | `say` | `disabled` |
| 2 | 敏感度 `secret` | `withhold` | `secret` |
| 3 | `private` 且不在主人一对一（群、公开、别人私聊） | `withhold` | `private-outside-owner` |
| 4 | 来源是主人，且不在主人一对一 | `withhold` | `owner-topic-outside-owner` |
| 5 | `private`、别人说的、在主人一对一 | `paraphrase` | `third-party-private-in-owner-dm` |
| 6 | `private`、来源不明 | `withhold` | `unknown-source-private` |
| 7 | 其余 | `say` | `normal` |

## 参数

| 参数 | 取值 | 默认 | 认不出时 |
| --- | --- | --- | --- |
| `enabled` | `true` 才打开 | `false` | 视为关 |
| `place` | `owner-private` / `other-private` / `group` / `public` | `owner-private` | 当 `group` |
| `sensitivity` | `normal` / `private` / `secret` | `normal` | 当 `secret` |
| `source` | `owner-said` / `other-said` / `herself` / `unknown` | `herself` | 当 `unknown` |

认不出的取值一律按最严处理。返回值是 `{ mode, reason, off? }`，`off: true` 表示因为没打开而放行。

## 局限与注意

1. 库不判断哪句话敏感，也不自动识别敏感词；标签由你的宿主给。加一层自动识别只会变成另一套会出错的判断。
2. 同一条记忆在不同场合可能有不同敏感度，要按**当前场合**传值，不要缓存第一次的判断。
3. 「说个大概」不是脱敏器：它只约束模型不要引原话、不点细节。数字、密钥这类要真正脱敏的内容，用 `conversation-privacy` 那一层。
4. 出口只有三种。没有「礼貌模式」，`withhold` 也不等于编一个理由。
5. 打开它会改变角色的表达。如果你的角色有自己的设定或承诺，上线前先对一遍。

## 致谢

「知道不等于说」的分寸模型借自 [dsh-rugu（如故）](https://github.com/QiuYeDx/dsh-rugu)（MIT）；实现为自写，未复制其代码。详见 [借鉴与致谢](attribution-zh.md)。开发记录见 [reports/manners-zh.md](reports/manners-zh.md)。
