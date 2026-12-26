# then-later

> 以前叫 whale-memory-core。已经在用的什么都不用做，想换成新名字，看[改名说明](https://github.com/firefly1office/then-later/blob/main/docs/renamed-zh.md)。
>
> Formerly whale-memory-core. If you already use it, there is nothing to do; see [what changed](https://github.com/firefly1office/then-later/blob/main/docs/en/renamed.md).

**自传层**内核：只管"她自己的经历"这一层，不是完整的记忆系统。纯 ESM、只用 Node 内置模块。

```js
import * as exp from 'then-later/self-experience'
```

npm 包版本见本包的 `package.json`。宿主可依赖的 API、字段、文件格式和错误形状列在[随包分发的 v1 契约 §0.1](./contract-v1-zh.md)。`exports` 列出可导入的路径，兼容承诺以契约点名的接口为准。

### 哪些入口可以放心依赖

每个导入路径、根入口的每个导出名都在随包分发的 `api-tiers.json` 里标了层：

| 层 | 入口 | 升级时会怎样 |
| --- | --- | --- |
| `stable` | 根入口的 `selfExperience`、`book`、`archive`、`eraseExperience`、`exportMemory`；子路径 `/self-experience`、`/book`、`/archive`、`/erase`、`/export-memory` | 契约点名的函数 1.x 内不破坏：`addExperience`、`loadAll`、`recall`、`setSealed`、`reviseExperience`（`currentView` 只承诺契约 §3.2-4 的 `backend` 参数和报错），`book.renderBook`，`archive.exportArchive`、`archive.importArchive`，`eraseExperience`、`exportMemory`。同一模块里的其它函数按实验层对待 |
| `ops` | `/ops/*`、`/storage/*`、`/serve`、`/tombstones`、`/audit`、`/file-lock` | 小版本里可能改，改了一定写进 CHANGELOG |
| `experimental` | 其余全部（如 `/manners`、`/ledger`、`/trust`、`/graph-expand`、`/metrics`） | 随时可能改名、改参数或移走。要用的话请锁定版本：`npm install --save-exact then-later` |

完整清单见包里的 `api-tiers.json`（装好后在 `node_modules/then-later/api-tiers.json`）。其中 `functions` 是函数级覆盖表：原始日志读写、`openBackend`、存储后端、doctor、admin 都是 `ops`。**`ops` 是原始存储与运维接口，不得拿去展示，也不得拼进提示词；需要展示时使用默认视图的展示读取。**

## 包含什么、不包含什么

包含：

- `then` / `later` 两层经历，改主意不覆盖旧想法
- 分层来源：每段文字带自己的来源字段与记录时间；封存沿出处生效（原经历封存，引用它的后记与未完事项一起退出）
- 双通道回想 `recallDual`（BM25 + 语料共现向量）与按提问时点取想法（「当时」引 `then.*`，「后来」才引 `later[*]`）
- 召回（相关度 × 重要度）、想起计数、两段式渲染
- 醒来块、她自己的提示词 overlay、她自己的设置

不包含（完整引擎与具体宿主部署耦合，不随本仓库分发）：

- vault 存储与索引、evidence-policy 取证、consolidator 合并、注入预算
- 跨会话可见性判断、宿主工具注册（分层读取可传 `allows(row)` 由宿主过滤）

如果你要的是"一个 agent 的自传记忆"，这个包够用；如果你要的是"完整记忆系统"，看 [`docs/archive/architecture.md`](https://github.com/firefly1office/then-later/blob/main/docs/archive/architecture.md) 与 [`docs/archive/porting.md`](https://github.com/firefly1office/then-later/blob/main/docs/archive/porting.md)。

包名 `then-later`，入口：`then-later`（命名导出），以及 `package.json` `exports` 里列出的子路径。哪些能放心依赖，见上面的分层表。

| 模块 | 作用 |
|---|---|
| `self-experience.js` | 经历两层（then / later）、重要度、两段式回想 |
| `self-memory.js` | 经历 + 日记的统一读取与渲染 |
| `waking.js` | 醒来块：每天第一次唤醒给昨天的时间线（是否注入由调用方决定） |
| `self-prompt.js` | 提示词 overlay：版本只追加、可回退 |
| `self-settings.js` | 她自己的设置（软限制归她），改动写进她的经历 |
| `memory-layers.js` | 分层读取与出处：`visibleEvents` / `readLayers`，封存沿出处，`allows` 由宿主传入 |
| `dual-recall.js` | 双通道回想：BM25 + 语料共现向量，事件级 RRF，层内引用 |
| `local-recall.js` | 本机模型核对：候选、前提核对、独立动作复核；`premise` 模式与 `deep` 第二机会 |
| `context-vectors.js` | 语料共现向量（零依赖，进程内） |

## 安装

```sh
npm install then-later
```

已发布在 npm：`then-later`（[npmjs.com](https://www.npmjs.com/package/then-later)，最新版本以 npm 为准）。也可以从仓库本地安装：`npm install ./packages/core`。

第一次用，打开包里的[中文教程](./docs/tutorial.md)。照着做一个记得昨天的聊天程序。程序也在包里，叫 `examples/my-ai.mjs`。

Open the [English tutorial](./docs/en/tutorial.md) to make a chat program that remembers yesterday. The program is in `examples/my-ai.en.mjs`. You can read both tutorials offline.

## 当 MCP 服务用

包里带一个 MCP 服务（默认 stdio，可用 `--http 7777` 开启本机 Streamable HTTP，零依赖），接到 Claude Desktop、Claude Code、Cursor 等客户端：

```sh
npx -y then-later mcp --data /path/to/data
```

没说出口的抽屉默认不开（`--owner true` 才开）；想象的抽屉（0.40 起，测试功能）还要再加 `--imagined true`；没加时工具表里列的是关着的一版，调用只返回打开方法。`--readonly true` 只给读的工具。工具表与配置写法见仓库里的 [adapters/mcp/README.md](https://github.com/firefly1office/then-later/blob/main/adapters/mcp/README.md)。

## 体检、备份和本机服务（0.33.0 起）

统一入口 `then-later` 把记忆命令和运维工具收在一起，装了包不用克隆仓库：

```sh
npx -y then-later doctor /path/to/data/plugin-data/biomimetic-memory --json   # 八项体检，不改数据
npx -y then-later backup --data /path/to/data --out /path/to/backups
npx -y then-later restore-check --from /path/to/backups/<备份包>
npx -y then-later resign-storage /path/to/data/plugin-data/biomimetic-memory   # 搬家、恢复备份后 memory.sqlite 报 STORAGE_STALE 时用；加 --write 才重签
```

常驻进程（比如 Python）可以走本机 HTTP 服务：只听回环、必须带令牌，工具基于 MCP 完整档，不提供导入、导出、删除。令牌文件要放在数据根之外：

```sh
npx -y then-later serve --data /path/to/data --token-file /path/outside/data/serve.token
```

参数与安全边界见仓库里的 [adapters/http/README.md](https://github.com/firefly1office/then-later/blob/main/adapters/http/README.md)。

## 运行示例

在安装了包的项目根目录运行（在源码仓库里用 `node packages/core/demo.mjs`）：

```bash
node node_modules/then-later/demo.mjs
```

不需要配置文件、不需要 API key、不联网。演示会在临时目录里建一份数据，结束时会输出目录位置，方便检查记录。

## 路径约定（容易踩）

不同模块接受的目录不一样：

| 传什么 | 模块 |
| --- | --- |
| **记忆目录** `<data>/plugin-data/biomimetic-memory` | `self-experience`（`addExperience` / `loadAll` / `recall`）、`self-memory`、`recall-events`、`later-events` |
| **数据根目录** `<data>` | `waking`、`self-prompt`、`self-settings` |

传错不会报错，只会写到另一个位置。CLI 已经替你处理好了：`exp.*` 收 `MEM_DIR`，其余收 `DATA`。

## 数据

一条经历一行 JSON，格式见 [`docs/archive/schema.md`](https://github.com/firefly1office/then-later/blob/main/docs/archive/schema.md)。三条虚构样本在 [`examples/samples/`](https://github.com/firefly1office/then-later/tree/main/examples/samples)。

移植说明见仓库根目录 [`docs/archive/porting.md`](https://github.com/firefly1office/then-later/blob/main/docs/archive/porting.md)。
| 模块 | 作用 |
|---|---|
| `self-experience.js` | 经历两层（then / later）、重要度、两段式回想 |
| `self-memory.js` | 经历 + 日记的统一读取与渲染 |
| `waking.js` | 醒来块：每天第一次唤醒给昨天的时间线 |
| `self-prompt.js` | 提示词 overlay：版本只追加、可回退 |
| `self-settings.js` | 她自己的设置（软限制归她） |
| `time-sense.js` | 人话时间：刚刚 / 昨天 20:30 / 上周三 / 2 个月前 |
| `relative-window.js` | 把「前几天 / 上周三 / 两周前」翻成时间窗口 |
| `person-card.js` | 把「这个人是谁」压成一行；匹配不到就不写 |
| `scope-key.js` | 会话作用域键：会话级与人设级的不对称规则 |
| `conversation-privacy.js` | 跨窗口可见性判定 + 确定性脱敏 |
| `fact-card.js` | 规则抽事实：项目、预算、喜恶、所在地、关系 |
| `fact-store.js` | 事实卡存储与相关性挑选（宁可不说，不乱说） |
| `fact-judge.js` | 模型抽事实的封装，引文必须能在原文找到 |
