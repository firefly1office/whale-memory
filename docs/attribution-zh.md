# 借鉴与致谢

whale-memory 参考过下面几个同类项目。按来源列出：我们借鉴了什么、落在哪里、许可证是什么。

原则：只借鉴**思路与接口设计**。除 [THIRD_PARTY_NOTICES.md](../THIRD_PARTY_NOTICES.md) 登记的移植外，都是自己写的。移植来的代码在那里写明来源、附上许可全文；装进 npm 包的两个文件，文件头也带着同样的声明。

| 来源 | 许可证 | 借鉴方式 |
| --- | --- | --- |
| QiuYeDx/dsh-rugu（如故） | MIT | 学设计，实现自写 |
| zxl176463834/dsh-emotion-state | MIT | 学设计，实现自写 |
| abrahamadams2436-glitch/dsh-xiaoyu-wake | MIT | 学设计与写法，实现自写 |
| Yuuyuko-uu/dsh-fish-memory | 自定义（NOASSERTION，衍生作品须沿用同许可） | 只学设计，不抄代码 |
| Yuuyuko-uu/dsh-xingxi（星晞） | 自定义（同上） | 只学设计，不抄代码 |
| Lingximo/Lysmor | AGPL-3.0 | 只学设计，不抄代码 |

## [QiuYeDx/dsh-rugu](https://github.com/QiuYeDx/dsh-rugu)（如故）

- 借鉴：**"知道不等于说"的分寸模型**：同一件事按场合、敏感度、来源决定能说、说个大概还是不提；以及"公开、收不回的渠道要额外审视"的思路。
- 落点：`packages/core/lib/manners.js`、[分寸](manners-zh.md)（默认关）。

## [zxl176463834/dsh-emotion-state](https://github.com/zxl176463834/dsh-emotion-state)

- 借鉴：四本账（承诺 / 边界 / 拒绝 / 和解）、信任六档、"组合情绪不给名字"等设计。
- 落点：`packages/core/lib/ledger.js`、`packages/core/lib/trust.js`、[四本账与信任分档](ledger-zh.md)（默认关）。

## [abrahamadams2436-glitch/dsh-xiaoyu-wake](https://github.com/abrahamadams2436-glitch/dsh-xiaoyu-wake)

- 借鉴：开局短卡（认人 + 档案位置 + "读不到别编"）、线索表 + 覆盖率门槛 + 频控、落笔欠账，以及 `DISCIPLINE.md` 里"可数 / 半可数 / 不可数"的三档写法。
- 落点：`packages/core/lib/session-card.js`（默认关）、[线索表](cue-table-zh.md)、[纪律](discipline-zh.md)（用三档写法重写了"机制管不到的事"）。
- 落笔欠账这一项目前只是设计方向，还没有实现。

## [Yuuyuko-uu/dsh-fish-memory](https://github.com/Yuuyuko-uu/dsh-fish-memory)

- 许可证是自定义条款，所以只学设计，一行代码都没有拷进来。
- 借鉴：**事实键（对象.方面）**：同一个键只留最新，旧的标成已被取代、不再被想起，但东西留着，能撤销。粒度比"整条封存"细。
- 落点：`packages/core/lib/fact-key.js`、[事实键](fact-key-zh.md)（默认关，只做数据层，不进召回）。

## [Yuuyuko-uu/dsh-xingxi](https://github.com/Yuuyuko-uu/dsh-xingxi)（星晞）

- 许可证是自定义条款，所以只学设计，一行代码都没有拷进来。
- 借鉴：**把整理好的记忆档案连成一张看得见的星图**：经历是节点，关系是连线，被想起越多越醒目；以及"记忆的形状本身值得被看一眼"这个产品判断。
- 落点：`tools/star-map.mjs`（只读工具，不进读写路径）。
- 数据来自本仓库自己的 `loadAll`、`then.refs`、`link-events`、`recall-events`；聚类、摆位、渲染都是自写的，生成的 HTML 不带任何外链。

## [Lingximo/Lysmor](https://github.com/Lingximo/Lysmor)

- 许可证是 AGPL-3.0，具传染性：抄代码会要求整个项目改用 AGPL。所以只采用不受版权保护的设计思路。
- 借鉴：重要度衰减（被访问过衰减更慢、高重要度受保护）、钉住（pinned）、图扩展召回、**记忆星图**（把经历与联想摊成一张图看关系）、灾后复活（整包备份 + 换机恢复）的概念。
- 落点：图扩展召回在 [图扩展](graph-expand-zh.md)；记忆星图在 `tools/star-map.mjs`；整包备份与恢复对应 `archive.importArchive`；夜间整理见 [夜间整理](nightly-consolidate-zh.md)。衰减与钉住还没有合入。
- 未复制任何源代码。

## 关于"借鉴"的边界

- 只借鉴思路与接口设计，实现自写，并跑本项目的契约测试与评测闸门；
- 每个落点都在 `CHANGELOG` 里写明来源与许可证；
- 没有第三方代码或设计引入的功能，不在这里凑名单。
