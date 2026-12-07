# 存储后端：JSONL 与 SQLite

记忆默认存在一组 JSONL 文件里（`file` 后端）。如果库很大，或者你需要事务，可以把同一份数据放进一个 `memory.sqlite`（`sqlite` 后端）。换后端不改变契约，记录长什么样、事件怎么合并都一样。

## 什么时候用

- 一般的陪伴应用：用默认的 `file` 就够了，可读、可手工修复、没有额外依赖。
- 你要十万条以上的写入速度、按 id 取、或者要事务：考虑 `sqlite`。
- **不要指望 sqlite 让读更快。** 现在全量读和 `loadAll` 在 file 上更快，sqlite 的好处在写入、事务和按 id 取。数字见 [报告](reports/storage-backend-zh.md)。

默认不用 sqlite。不迁移、不传 `backend`，行为就是原来的 file。

## 两个后端

| 后端 | 文件 | 依赖 | 适合 |
| --- | --- | --- | --- |
| `file` | `self-experience.jsonl` + 六个事件 JSONL | 无 | 默认；可读、手工修复 |
| `sqlite` | `memory.sqlite` | Node 内置 `node:sqlite`（需要 Node 22.5 以上，22.13 起默认可用），不装第三方包 | 大库、写入、事务 |

`memory.sqlite` 里有三张表：

| 表 | 列 | 说明 |
| --- | --- | --- |
| `records` | `id` 主键、`day`（索引）、`at`、`json` | 经历，一条一行；`json` 就是 JSONL 里那一行 |
| `events` | `seq` 自增主键、`kind`、`exp_id`、`at`、`json`；索引 `(kind, exp_id)` | 六类事件，`seq` 是追加顺序；`json` 是原来那一行，形状不变 |
| `sources` | `file` 主键、`size`、`migrated_at` | 迁移时每个源 JSONL 的字节数，读库时拿来判断过没过期 |

`kind` 与原文件一一对应：

| kind | 原文件 | `exp_id` 存的是 |
| --- | --- | --- |
| `later` | `later-events.jsonl` | 经历 id |
| `seal` | `seal-events.jsonl` | 经历 id |
| `recall` | `recall-events.jsonl` | 经历 id |
| `unfinished` | `unfinished-events.jsonl` | 经历 id |
| `link` | `link-events.jsonl` | `from` 那条经历的 id |
| `chapter` | `chapter-events.jsonl` | 章节 id（不是经历 id） |

`unsaid-events.jsonl`（抽屉）不在 sqlite 里。每个文件丢了会怎样、要不要备份，见[数据目录里的文件](storage-files-zh.md)。

## 迁移到 SQLite

```bash
node tools/migrate-storage.mjs <memory-dir>               # 演练：读、检查、报数，不写盘
node tools/migrate-storage.mjs <memory-dir> --write       # 建 memory.sqlite（记录 + 六类事件）
node tools/migrate-storage.mjs <memory-dir> --verify-only # 已有的库和源文件逐条对拍
```

迁移是叠加，不是替换：

1. 源文件一个字节都不改。
2. 记录与六类事件在同一个事务里写。
3. 写完重新打开库，用 `loadAll` 同一条读路径读回来，条数、顺序、每条 JSON 逐字节相同才算成功。
4. 任何一步失败（包括对拍不一致）都整体回滚，删掉半成品（连同 `-wal`、`-shm`）。库先建在临时文件 `.memory.sqlite.migrating-<随机后缀>` 上，提交、关库之后才改名成 `memory.sqlite`。进程中途被杀只会留下临时文件，不挡下一次迁移（下次运行会提示可以删）。
5. 目标已存在时拒绝覆盖；要重来请先手工移走。
6. 下面几类数据会被拒绝，并说明是哪一类，修好再来：经历或事件文件有坏行或不合格行；没有 id 的旧格式记录（0.10 之前写的）；重复 id；读的过程中源文件变了。

**回滚**：删掉 `memory.sqlite`（及 `-wal`、`-shm`）。源文件没动，file 后端照常。

退出码：`0` 成功；`1` 失败（已回滚或对拍不一致）；`2` 用法错或前提不满足；`3` 目标已存在。

## 读：`backend` 选项

```js
import { loadAll, recall } from 'whale-memory-core/self-experience'

loadAll(dir)                          // 默认 file
loadAll(dir, { backend: 'sqlite' })   // 读 memory.sqlite
recall(dir, '海边', { backend: 'sqlite', limit: 3 })
```

两个后端走同一套合并逻辑（后记、封存与 as-of、想起次数、出处与反向引用、联想、章节），同一份数据上读出来的结果逐条相等。API 仍是同步的，宿主不用改。只 import 模块不会碰 `node:sqlite`，Node 20 照常能加载。

读 sqlite 时出问题一律**抛错**，不当成空，也不悄悄退回 file：

| 情况 | `error.code` |
| --- | --- |
| 拿不到 `node:sqlite` | `SQLITE_UNAVAILABLE` |
| 没有 `memory.sqlite`，但目录里有 JSONL 数据（没迁移过） | `STORAGE_NOT_MIGRATED` |
| 库里表不全（只有 `records` 表的老库） | `STORAGE_INCOMPLETE` |
| 迁移之后 JSONL 又被写过（任何一个源文件字节数对不上） | `STORAGE_STALE` |
| 库本身读不出来 | `STORAGE_UNREADABLE` |
| 封存事件有坏行（和 file 一样） | `SEAL_EVENTS_CORRUPT` |

目录里既没有库、也没有任何 JSONL 数据时，如实返回空数组。读路径不会顺手建库。

## 写：`backend` 选项

下面四个写动作也认 `backend`：

```js
addExperience(dir, { text: '海边' }, { backend: 'sqlite' })                     // 默认双写：JSONL + 库
addExperience(dir, { text: '海边' }, { backend: 'sqlite', dualWrite: false })   // 只写库，JSONL 不动
reviseExperience(dir, { id, thought }, { backend: 'sqlite' })
setSealed(dir, { id, sealed: true }, { backend: 'sqlite' })
markRecalled(dir, id, { backend: 'sqlite', query: '码头' })
recall(dir, '码头', { backend: 'sqlite', mark: true })                          // sqlite 下也可以 mark
```

- **默认双写。** 先造出一行，JSONL 和库各存这同一行，所以两边读出来逐字段相同。
- **一次写入一个事务。** 记录、事件、JSONL 追加、`sources` 刷新在同一个事务里，任何一步失败整组回滚。
- **先对账再写。** 库没迁移、表不全、JSONL 迁移后又变过，都直接拒绝（`STORAGE_NOT_MIGRATED`、`STORAGE_INCOMPLETE`、`STORAGE_STALE`）。
- **封存的重复动作**（已封存又封存、没封存却解封）仍返回 `noop: true`，不写第二条。
- **`markRecalled` 返回 `false` 就是没记上。** 它吞掉所有错误，库过期（`STORAGE_STALE`）、锁住（`STORE_BUSY`）都返回 `false`，不会让召回中断。
- **库被别的写者锁住时**，会等 5 秒（`busy_timeout`），再重试 3 次，仍然锁不上就报 `STORE_BUSY`。

### 只写库（`dualWrite: false`）要小心

这份记忆就只剩库里有，JSONL 里没有。**不要按「删库重迁」来恢复**：迁移只从 JSONL 重建，独写进去的行会一起消失。遇到 `STORAGE_STALE` 时，先把库里的东西导出来（`loadAll(dir, { backend: 'sqlite' })` 或 `exportMemory`），再决定删库重迁还是补一次迁移。备份也要对库做，不能只备份 JSONL。独写的行被撤回时仍会写墓碑（哈希取库里那一行 JSON）。

### 进程中途被杀

事务提交前被杀，留下的是「JSONL 多一行、库没这一行、`sources` 没刷新」。之后读库会报 `STORAGE_STALE`；移走 `memory.sqlite` 重新迁移即可，file 后端一直读得到那一行。

### 还没切到 sqlite 的写

`setUnfinishedState`（结案）、`linkExperiences`（联想）、章节事件、抽屉、提示词和设置，仍然只写 JSONL。迁移之后如果用了它们，库会过期（`STORAGE_STALE`），读路径会报错，不会悄悄少读。目前如果你要用这些功能，要么继续用 file 后端，要么每次用完重新迁移。

## 后端对象（低层 API）

如果你要直接操作后端，用 `openBackend`：

```js
import { openBackend } from 'whale-memory-core/storage/backend'
const db = await openBackend({ kind: 'sqlite', dir: memoryDir })
await db.append(record)
const rows = await db.all()
await db.close()
```

`node:sqlite` 拿不到时，`openBackend` 就报 `SQLITE_UNAVAILABLE`，不静默降级。需要降级就显式写：

```js
try { db = await openBackend({ kind: 'sqlite', dir }) }
catch { db = await openBackend({ kind: 'file', dir }) }
```

| 方法 | 说明 |
| --- | --- |
| `append(record)` | 追加一条。sqlite 遇到重复 id 抛错（id 永不复用） |
| `appendEvent(kind, row, { mustExist })` | 追加一条事件，原样存这一行。`mustExist` 会先确认指向的经历都在（联想两头都查，章节不查）；sqlite 里查和写在同一个事务。不做「重复封存算 noop」这类业务判断 |
| `appendWithEvents(record, events)` | 仅 sqlite：一条经历加若干 `{ kind, row }`，同一个事务，任何一条失败整组都不落盘 |
| `all()` | 全部记录，按写入顺序。坏数据整体失败，不当空 |
| `events(kind)` | 某一类事件，按追加顺序。坏行、不合格行整体失败 |
| `byId(id)` | 取一条，没有返回 `null` |
| `byDay(day)` | 按本地日取（sqlite 有索引；file 全量过滤） |
| `count()` | 条数 |
| `transaction(fn)` | 仅 sqlite：`fn` 里的写入在一个事务里，失败自动回滚；嵌套调用是一层 SAVEPOINT。file 后端没有（`capabilities.transactions === false`） |
| `close()` | 释放连接 |

不认识的 `kind` 两个后端都拒绝。

sqlite 后端的事务规则（一个后端对象只有一条连接）：

- 同一时刻只有一个事务。不在这个事务调用链里的读写会排队，等它结束。
- 事务内不要并发跑两个嵌套分组（比如 `Promise.all` 两个嵌套 `transaction`），SAVEPOINT 是栈，交错会乱。
- 事务里不能 `close()`，会直接被拒绝。

低层这套后端是异步的，上面「读」「写」两节的 `loadAll`、`addExperience` 等是同步的，两者各自独立。

## 局限

- **sqlite 读不比 file 快。** 全量读和 `loadAll` 在 file 上更快（sqlite 要逐行 `JSON.parse`），召回基本持平。
- **没有 id 的旧格式记录**不能进 sqlite，这样的目录先留在 file 后端。
- **过期判断只比字节数。** 只追加的文件，追加一定变长；同长度的手工改写查不出来。
- **不承诺多写者。** sqlite 有事务，但契约里「单写者」的承诺没改。同机同目录里 file 后端的写走同一把目录写锁 `.write.lock`，这是加固，不是承诺；跨机、共享盘不在内。
- **Node 版本。** 没有 `node:sqlite` 的 Node（20、22.5 以下）上只能用 file 后端；22.5 到 22.12 需要加 `--experimental-sqlite`。

规模与耗时见 [规模与观测](scale-zh.md)，对应的实测数字见 [报告](reports/storage-backend-zh.md)。
