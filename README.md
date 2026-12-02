# whale-memory

**给 AI 角色写她自己的过去。** 当时怎么想、后来怎么改——旧看法不会被覆盖，改主意只往后追加。

她昨天读了一章书，今天改变了看法。她还能翻回昨天的自己吗？这个项目就是为了让这个"能"字成立。

[中文](README.md) · [English](README.en.md) · [English docs](docs/en/README.md)

[![Public examples](https://github.com/firefly1office/whale-memory/actions/workflows/check.yml/badge.svg)](https://github.com/firefly1office/whale-memory/actions/workflows/check.yml)

## 30 秒

Node.js 20 或更新版本，不需要 clone、不需要密钥：

```sh
npx -p whale-memory-core whale-demo
```

它会当场写一条经历、过两天改主意，然后让「现在的她」和「翻回那天的她」各回答一次。演示只用一个临时目录，结束就删掉。

## 十分钟

Node.js 20 或更新版本。离线、不需要密钥，数据写在 `./data`：

```sh
git clone https://github.com/firefly1office/whale-memory.git
cd whale-memory
node adapters/cli/memory-cli.mjs write --text "读到开头，合上书的时候在想：守灯人一个人守着灯，是不是也怕黑。" --thought "我以为守灯人怕黑。"
node adapters/cli/memory-cli.mjs revise --id <上一步返回的 id> --thought "她在给晚归的船留灯。"
node adapters/cli/memory-cli.mjs read --id <id>
node adapters/cli/memory-cli.mjs read --id <id> --as-of 2026-11-14
```

最后一条是**翻回那天的自己**：只看那天之前写下的想法，之后的都看不见。

![同一条读书手记，鲸鲸后来改了主意](docs/assets/demo.gif)

`then` 写下就固定，`later` 只往后加。这就是全部的机制，其余都是围着它长出来的。

## 一条经历长什么样

```json
{ "day": "2026-11-14",
  "then": { "text": "读到社办门口那段", "thought": "再不说就真的没牵扯了" },
  "later": [{ "at": "2026-11-15T09:12:00Z", "thought": "现在觉得，他是在护着朋友" }] }
```

![当时的想法保留，后来的想法接在后面](docs/assets/then-later.png)

每段文字记着自己的来源和记录时间（`then.text` / `then.thought` / `later[0].thought` / `then.unfinished`……）。问「刚贴上时我觉得方便吗」只引当时的想法；问「后来怎么想」才引后来那条。封存沿出处生效：原经历被封存，引用它的后记和未完事项一起退出检索与主动提醒。设计见 [分层记忆与时间分层](docs/layered-recall-zh.md)。

## 数字

| | |
|---|---|
| 编造率 | **0** —— 问不存在的细节，答"没有记录"；开发集与留出集都是 0 |
| 基础召回（strict 首位，无模型） | 401 道正例，字面 282/401（70.3%），混合 352/401（87.8%，200 条经历每题 P50/P95 7.87/11.81 ms）。其中留出正例分别为 69/99 和 81/99。两种检索在 34 道反例上均返回空。混合检索有返回但首位不对的有 7/359。**独立出题的三套新盲测（v5–v7）上，混合检索首位 89/150、93/150、97/150，误召 24/100、41/100、38/100**（v7 第一次盲跑是 97/150、误召 45/100），多为没发生的事、把计划说成已发生、人对事错或阶段不同的近似事件，见 [评测记录](docs/eval-v2-zh.md)。 |
| 分层回想（本机 Qwen3-4B，虚构语料） | v3 136/150（90.7%，单线程每题 P50/P95 1.970/5.836 秒，误召 0/100）· 留出集 94/99 · 成对集 24/24 · 分层来源 4/4 · 时间对照 10/10（误召 1/6） |
| 封存与外露 | 1290 处检查（由 `whale-eval` 按当前语料与出口现算），外露 **0** 次 |
| 测试 | 1103 个，CI 跑 ubuntu / windows × node 20 / 22 |

评测语料是 200 条虚构经历 / 452 条用例（另有一条 33 条的快速回归集）——[它测不出的东西](docs/eval.md)也写在文档里，别把这张表当成通用准确率。

## 它不做什么

- **不做用户画像。** 记的是她的经历，不是你的档案。
- **不猜。** 查不到就说查不到，不确定就说不确定。
- **不主动提她封存的、没说出口的。** 那是"不提及"，不是"删除"。

## 装到别处

| 你想做什么 | 从哪里开始 |
| --- | --- |
| 让 DSH 通过命令读写经历 | [可独立复制的 DSH skill 和安装说明](examples/dsh-plugin/dsh-whale-memory/README.md) |
| 接到 Claude Desktop / Claude Code / Cursor | [MCP 适配器](adapters/mcp/README.md)：`npx -y -p whale-memory-core whale-memory-mcp --data <目录>` |
| 让 Python 或别的常驻进程通过本机 HTTP 调用 | [本机服务](adapters/http/README.md)：`node packages/core/bin/whale-memory-serve.mjs --data <目录> --token-file <令牌文件>`。只听回环、必须带令牌，工具表与 MCP 同一张，不提供导入、导出、删除；零依赖的 Python 客户端见 [whale_memory_http.py](adapters/python/whale_memory_http.py)；0.33.0 起 npm 包里也带着：`npx -y -p whale-memory-core whale-memory-serve --data <目录> --token-file <令牌文件>` |
| 先跑一个能用的宿主 | [80 行参考宿主](examples/reference-host/host.mjs)：`node examples/reference-host/host.mjs --data ./xiaozhou` |
| 在 JavaScript 里直接读写 | `npm install whale-memory-core`。注意包名带 `-core`：npm 上不带 `-core` 的 `whale-memory` 是别人的包，和本项目无关 |
| 让她自己写的那一页能改、能读回、能翻回过去 | [作品稿本](packages/drafts/README.md)（`whale-drafts`）：一行一版、旧基线拒写、幂等重试；设计记录见 [docs/drafts-zh.md](docs/drafts-zh.md) |
| 记录存在哪可以换 | [存储后端](docs/storage-backend-zh.md)：file（JSONL）与 sqlite 两个后端，同一份契约；记录与六类事件都能进 sqlite 且同事务写，`loadAll` / `recall` 可选 `backend`（默认 file，零行为变化）；2 万条实测写入差 600 倍，全量读 sqlite 反而慢 |
| 库变大之后还能不能读 | [规模与观测](docs/scale-zh.md)：`iterate` 逐条读、`page` 游标分页，与 `loadAll` 逐条相同；十万条实测 `loadAll` 要 128 MB 堆、`iterate` 80 MB |
| 一条记忆要真的拿掉 | [擦除与审计](docs/erase-audit-zh.md)：`eraseExperience` 整条撤回（记录 + 关联事件物理删除），只留墓碑（id/时间/原因/哈希）；`audit` 只记 id 与动作、不记正文；`exportMemory` 只读导出 |
| 出了事怎么知道 | `node tools/doctor.mjs <目录> --json`：六项检查、退出码 0/1、不记正文；运行时指标走 `metrics.snapshot()`（[说明](docs/scale-zh.md)） |
| 备份能不能真的恢复 | `node tools/backup.mjs --data <数据根> --out <备份目录>` 备份，`node tools/restore-check.mjs --from <备份包>` 做恢复演练；`node tools/ops-drill.mjs` 在临时目录里把「造数 → 备份 → 撤回 → 恢复 → 体检 → 擦除 → 按字节查残留 → 截断的备份必须被拒」整条链跑一遍。体检、备份、恢复演练也收进了统一入口 `whale-memory doctor / backup / restore-check`（0.33.0 起装了包就能用：`npx -y -p whale-memory-core whale-memory doctor <记忆目录>`；仓库里是 `node packages/core/bin/whale-memory.mjs`） |
| 几个进程同时写 | 契约仍是单写者；实现上 file 后端的读-算-写走同一把目录写锁，sqlite 用 `busy_timeout` 加有限重试，实测 4 进程 × 200 次写一条不丢（[说明](docs/storage-backend-zh.md)）。增长曲线 `node tools/bench-growth.mjs`（1k → 20 万，[说明](docs/scale-zh.md)） |
| 宿主能依赖什么、库不做什么 | [v1 契约（1.0 稳定面）](docs/contract-v1-zh.md)：记录不可变、封存是事件、兼容承诺与五条「不承诺」；配套 [schema](schemas/record.v1.json)、契约测试与覆盖矩阵 |
| 别用「主人」的身份对她说话 | [一次内部测试的复盘](docs/no-impersonation-zh.md)：本机注入入口要有闸，验证走夹具或真实回合，出了事不删不瞒 |
| 发出去的材料要先扫一遍 | [外发预检](docs/preflight-zh.md)：`node tools/preflight.mjs <文件...>`——扫路径、用户名、账号样式数字、长哈希；文档同时写明它查不到调用链 |
| 记录她做过什么、谁发起的（不存正文） | [自主行动日志](docs/self-actions-zh.md)：`whale-memory-core/self-actions`，只追加、到顶拒写、source/outcome 全由调用方声明 |
| 会变的事实按字段取代 | [事实键](docs/fact-key-zh.md)：同一个 `对象.方面` 只留最新，旧的标 `supersededBy`、能撤销（默认关） |
| 知道不等于说 | [分寸](docs/manners-zh.md)：场合 × 敏感度 × 来源 → say / paraphrase / withhold（默认关） |
| 答应了没做、越界、和解 | [四本账与信任分档](docs/ledger-zh.md)：承诺/边界/拒绝/和解 + 六个信任档（默认关） |
| 分清「当时怎么想」和「后来怎么想」 | [分层记忆与时间分层](docs/layered-recall-zh.md)：`recallDual` 双通道 + 按提问时点取出处；CLI `memory-layers` / `recall-dual`，显式调用才走 |
| 短问句别被功能词带偏 | [线索表](docs/cue-table-zh.md)：覆盖率门槛 + 频控（默认关） |
| 顺着联想找回旧事 | [图扩展](docs/graph-expand-zh.md)：`recall({ graphExpand: true })`，1 跳补位、不挤掉基础命中（默认关） |
| 看一眼记忆的形状 | `node tools/star-map.mjs <目录>` 出一张自包含星图；`node tools/admin.mjs <目录>` 起本地只读管理页 |

## 接之前先看这四篇

- [十分钟教程](docs/tutorial.md)：写下、想起、改主意、第二天醒来
- [已知坑与边界](docs/pitfalls.md)：字面检索的局限、单写者假设、封存不是删除、主人门要靠宿主
- [上限与不保证](docs/limits.md)：实测规模、明文存储、删除语义
- [先问再做](docs/consent-before-building-zh.md)：做会改变她处境的功能之前，先问，再做
- [评测](docs/eval.md)：它到底准不准、会不会编、会不会漏

历史文档（架构、schema、威胁模型、跨窗口、移植指南、技术报告等）移到了 [docs/archive/](docs/archive/)。

## 检查

```sh
npm test      # tests/ 下全部测试，两条 CLI 都跑
npm run check # 语法 + 副本一致性 + 测试 + 隐私金丝雀 + 召回评测 + eval-v2 与 whale-eval 的闸
npm run eval:v2 # 检索层评测（阶段 2）：200 条语料上字面检索 vs 混合检索
```

本仓库采用 [MIT 许可证](LICENSE)。参与贡献前请读 [CONTRIBUTING.md](CONTRIBUTING.md)；变更见 [CHANGELOG.md](CHANGELOG.md)；隐私与安全问题见 [SECURITY.md](SECURITY.md)。

## 更多文档

- [只记事实，不记自述](docs/facts-not-self-report-zh.md)：为什么“她说她做了”不能当证据
- [分层记忆与时间分层](docs/layered-recall-zh.md)：`recallDual` 双通道、按提问时点取想法、封存沿出处生效；含分批实测与已知漏召
- [情绪采集：把"她懂"和"她感到"分开](docs/emotion-intake-zh.md)
- [计划与后果：让她自己定的时间算数](docs/self-plan-zh.md)
- [接入指南：把"她"接到你自己的宿主](docs/integrate-zh.md)
- [检索层评测（阶段 2）](docs/eval-v2-zh.md)：200 条虚构经历上字面检索与混合检索（BM25 + 字符 n-gram + 小同义词表）的对比；混合检索用 `recall({ ranker: 'hybrid' })` 选，默认不变
