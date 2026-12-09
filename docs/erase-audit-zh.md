# 擦除与审计

一条经历能不能真的从库里拿掉？拿掉之后还剩下什么可核的痕迹？

做法是「整条撤回 + 墓碑」：正文物理删除，墓碑只留 id、时间、原因和哈希。契约里对应的条款见 [`contract-v1-zh.md`](contract-v1-zh.md) 第一节与第六节。

## 什么时候用

- 她（或你）明确要求「把这条忘掉」，你需要真的删，而不是封存。
- 你想让宿主在读、召回、撤回时留下可查的痕迹，但不想把正文再抄一份。

封存只是「别再主动提起」，数据还在；撤回是删除，不可恢复。库不会自动擦除，也没有定时清理，什么时候调、理由是真是假，由宿主决定。

## 能做什么

| 能力 | 入口 | 说明 |
| --- | --- | --- |
| 单条物理删除 | `eraseExperience(dir, { id, reason, actor })` | 经历正文和关联事件一起删，`seal` 事件保留 |
| 墓碑 | 同一次调用自动追加 | `tombstones.jsonl`，只含 id、时间、原因、哈希，不含正文 |
| 审计 | `audit.*` | `audit.jsonl` 只追加；只记 id 与动作，不记正文；库内 API 删不掉 |
| 导出 | `exportMemory(dir, {...})` | 只读；封存内容默认导出并标 `sealed: true` |

擦除之后，`loadAll`、`recall`、`page`、`doctor` 和导出都查不到被撤回的那条。

## 擦除 `eraseExperience`

```js
import { eraseExperience } from 'whale-memory-core/erase'

eraseExperience('/path/to/memory-dir', {
  id: 'exp_xxx',          // 也收 0.10 之前那个唯一对应的旧 id
  reason: '她本人要求撤回',  // 必填：写进墓碑（不写进审计）
  actor: 'self'            // 必填：谁要求的（self / owner / host……）
})
// → { ok: true, id, alreadyGone: false, at, hash, tombstone: true, removed: { records: 1, later: 1, recall: 1, ... } }
```

### 删什么，留什么

删：

- `self-experience.jsonl` 里那一行（同一 id 的重复行一起删，数量记在 `removed.duplicates`）；
- `later-events.jsonl`、`recall-events.jsonl`、`unfinished-events.jsonl`、`link-events.jsonl` 里指向它的行；
- `fact-events.jsonl` 里 `expId` 指向它的事实键；
- 挂在 0.10 之前旧 id 上的事件（那时文件里没有 `id`，后记和想起挂在 12 位旧 id 上）也一起删；
- 目录里有 `memory.sqlite` 时，在同一个事务里删 `records` 和 `events` 里的后记、想起、没弄完（联想两头都看；章节的索引存的是章节 id，不碰）。库里的记录只按这条经历自己的当前 id 删，旧 id 只用来删挂在上面的事件。库里有事件的索引和内容指向的经历对不上、有记录的主键和内容里的 id 对不上、或者这条经历的旧 id 恰好被库里另一条记录当主键用着，又牵涉到这条经历时，分不清归属，整次撤回不做，库和文件都不改。

不动：

- `seal-events.jsonl`：封存是「别再主动提起」的状态记录，不是正文；删了反而让「曾经封存过」断掉。
- `chapter-events.jsonl`：章节按日子命名一段时间，不指向某一条经历。
- 别的记录的正文，一个字节都不动。包括它们 `then.refs` 里引用了被撤回这条：那是她当时写下的原文，不替她删改；读的时候那段引用显示成「找不到了」，只留 id。

### 重复调用与异常情形

- **幂等。** 第二次调用返回 `{ ok: true, alreadyGone: true, tombstone: true }`，不写第二块墓碑。id 抄错（本来就没有这条）也是 `alreadyGone: true`，但 `tombstone: false`，宿主能分清「已撤回」和「根本没有」。
- **记录已经不在、事件还在**（例如上次撤回中途进程被杀）：返回 `alreadyGone: true, tombstone: false`，顺手清掉残留事件。这时写不出墓碑，因为没见过那条记录就拿不到它的哈希。如果这次确实清掉了东西，审计会记一条 `note: "already-gone-cleanup"`；这条审计写失败时返回里带 `auditFailed: true`，让你知道「删了但没留痕」。
- **已经撤回过、记录又被带回来**（比如手工恢复了备份）：再撤一次会真的删掉，返回 `resurrected: true`，不写第二块墓碑，审计记 `erase-resurrected`。认「是同一条」只看墓碑里的当前 id 或删除前那一行的哈希；只有旧 id 对得上的，当成另一条，照常写自己的墓碑。
- **共用旧 id**：如果同一个旧 id 被几条旧经历共用，按旧 id 撤回会被拒绝（`ERASE_AMBIGUOUS_ID`），请先用 `read` 查当前 id，再按当前 id 撤回。撤回其中一条之后，剩下那条会「独占」这个旧 id，原本指向旧 id 的后记可能被算到它名下，旧数据里没有区分手段。墓碑会记下这个旧 id（`ambiguousIds`），`doctor` 会提示「N 个共用旧 id 仍有别的记录在用」。要彻底干净，先迁移到带当前 id 的版本再撤回。用 `sqlite` 后端时，只写进库的经历也算在内：库里有只写进库的经历也拿这个旧 id 当旧 id，按旧 id 撤回同样会被拒绝，报错里给出它的当前 id；库里有经历拿这个 id 当主键时，说的就是那一条（主键优先）。

### 失败时会怎样

- **整次拒绝，一个字节都不改：**
  - 经历文件或要重写的事件文件里有坏行（坏行说不清是不是那条，不假装删干净）；
  - 墓碑文件有坏行（确认不了这条是不是已经撤回过）；
  - 目录里有 `memory.sqlite` 但打不开或缺表；撤回前查库里的归属时库被锁着或查不了（`ERASE_STORE_UNREADABLE`）；
  - 旧 id 被几条旧经历共用。
- **原子替换。** 每个文件都是「读全量、过滤、写 `.tmp`、`rename()`」，不会出现写了一半的经历文件。写墓碑之前任何一步失败，已经改过的文件会按原样放回去。
- **先删事件，再删经历。** 进程在中间被杀时，记录还在，重跑还能把墓碑补出来。唯一补不出墓碑的窗口是「记录已删、墓碑还没写」时被杀。
- **墓碑写失败**会回滚文件并抛 `ERASE_TOMBSTONE_FAILED`。**墓碑写完后审计追加失败**会抛 `ERASE_AUDIT_FAILED`，重跑返回 `alreadyGone`，不会再补这一条审计；要补齐只能人拿编辑器核对。
- **锁。** 擦除持有两把锁：目录写锁 `.write.lock`（记录、后记、封存、想起的写者共用同一把）和 `erase.lock`（同一目录的撤回串行化）。它不去拿各事件文件自己的 `.lock`，避免互等。同机同目录里「一边擦除一边写」要么串行，要么写者明确失败，不会静默丢行。

### SQLite

- 删除和 `sources` 更新在同一个事务里，要么都成，要么都不成。
- 擦除前库和 JSONL 对得上，事务里会把 `sources` 刷成当前 JSONL 的字节数，库继续可读；本来就过期，则照删，但把 `sources` 全写成 `-1`，库保持过期（读路径 fail closed）。
- 墓碑在 SQLite 删除之后才写。万一 SQLite 的删除已经提交而墓碑失败，库会因 `sources` 对不上而判为过期，重新迁移即可。
- 擦除会先开 `secure_delete`，删完后按原始字节搜整个目录搜不到正文。前提是没有别的连接正开着：WAL 模式下如果还有读者，旧页可能留到下次检查点。这时留着的是物理字节，接口层读不到。不做 `VACUUM`。

## 墓碑 `tombstones.jsonl`

一行一个 JSON：

```json
{ "v": 1, "id": "exp_xxx", "ids": ["exp_xxx"], "at": "2026-11-26T10:00:00.000Z", "reason": "她本人要求撤回", "actor": "self", "hash": "<64 位十六进制>" }
```

- `hash`：删除前那一行原样字节的 sha256（不含行尾换行，Windows 的 `\r` 也不算）。拿一份备份就能对：那一行的哈希必须和墓碑对上。
- `ids`（可选）：这条经历用过的所有 id，包括当前 id 和 0.10 之前的旧 id。按旧 id 撤回时墓碑的 `id` 是旧 id，封存事件却挂在当前 id 上，体检靠这个字段把两边对上。没有这个字段的墓碑照样能读。
- 墓碑不含正文，**不能用来恢复**。它只说「有过这一条、什么时候、为什么没的」。
- 只追加。库内没有删除或清空墓碑的 API；要动只能人拿编辑器。
- `doctor` 会核对：封存事件指向的 id 在墓碑里也算存在；已撤回的 id 不许又出现在经历文件里；墓碑或审计有坏行时「坏行」项变红。

## 审计 `audit.jsonl`

```js
import * as audit from 'whale-memory-core/audit'

audit.noteRead(dir, { actor: 'self', ids: ['exp_a'] })                   // 读
audit.noteRecall(dir, { actor: 'self', query: '灯塔', ids: ['exp_a'] })  // 召回：只留查询的 sha256
audit.readRecord(dir, id, { actor: 'self' })                             // 读一条并留痕（找不到也留）
audit.recall(dir, '灯塔', { actor: 'self', limit: 3 })                   // 召回并留痕
audit.read(dir, { since, until, action, actor })                         // 只读查询
```

- 行形状：`{ at, actor, action, ids, note }`。`action` 至少有三类：`read`、`recall`、`erase`。
- **不记正文**：不记原话、后记、摘要。召回只写 `note: "qsha256:<hex>"`（查询的 sha256）和命中 id；擦除时 `reason` 也不进审计（它可能有人写的话），只写 `note: "tombstone"`。
- **库只校验形状**：`note` 限 500 字。「ids、actor、note 里不含正文」要由宿主保证，库挡不住一个故意把原话塞进来的宿主。
- **库内 API 删不掉**：只导出追加和只读查询，没有删除、清空或改写。擦除不会碰审计文件。
- **读路径不会自动写审计。** `loadAll`、`recall` 是纯读（备份、体检、评测都靠它们），悄悄写文件会让只读盘上的库直接报错。要留痕，请在你的边界上调 `noteRead`、`noteRecall`、`readRecord` 或 `audit.recall`。`eraseExperience` 自己会写 `erase` 那一条。
- 审计文件有坏行时，`audit.read` 抛 `AUDIT_CORRUPT`，`doctor` 的「坏行」项也会变红。

### 核验审计链

新行的 `prev` 指向上一条上链行的 `hash`。你可以运行 `whale-memory doctor`，在「坏行」项查看首次校验失败的位置（跳过空行）。旧行照常读取，校验只检查其格式。

没有封印的行，链核不了。第一条上链行之后如果又出现这种行，可能是旧版本混写进来的，也可能是有人后插的伪造行，比如冒充某人写一条 `erase`。链分不出这两种情况，所以不判失败：`verifyChain` 的 `unchainedAfterChain` 会报出行数，`doctor` 也会在「坏行」项里写出来。如果你确定所有写者都已经升级，这个数应该是 0。

把另一个库的备份导进一个已有审计的目录时，`importArchive` 会把备份的审计放在前面、现有的接在后面，现有那条链从起点重新开始。每一段各自都能核，所以这不算断：`verifyChain` 的 `restarts` 报出另起了几段，`doctor` 也会写出来。把同一个库的旧备份恢复回来不会另起一段。

如果还要检查文件末尾，可以在创建快照时把 `audit.chainHead(dir)` 的结果单独保存到可信位置。核对同一快照时，调用 `audit.verifyChain(dir, { expectHead })`，把留存值作为 `expectHead` 传入。返回的 `ok` 表示是否通过，`reason` 说明失败原因。正常追加也会改变链尾，所以请用对应快照的留存值核对。

## 导出 `exportMemory`

```js
import { exportMemory } from 'whale-memory-core/export-memory'

exportMemory(dir)                                           // 整份：封存内容也在，标 sealed: true
exportMemory(dir, { includeSealed: false })                 // 完全排除封存内容
exportMemory(dir, { from: '2026-11-01', to: '2026-11-30' }) // 按本地日截，含端点
exportMemory(dir, { personId: 'p_2' })                      // 只导这个人的
```

- 每一行就是 `loadAll` 在同条件下返回的那一条，区别只是封存状态记成 `true`（不导出封存理由）。
- `personId`：v1 记录本身没有 person 字段，只有宿主把 `personId` 写进 `then.state` 时这个过滤才有意义；没有这个字段的记录不算这个人。
- 只读：不写任何数据文件，不建目录，不追加审计或墓碑。
- 整份导出会把全部记录读进内存。条数很多时，用 `self-experience.iterate` 一条条自己写文件，见 [规模与观测](scale-zh.md)。

## 磁盘上会多出什么

| 文件 | 什么时候出现 | 谁写 |
| --- | --- | --- |
| `tombstones.jsonl` | 第一次撤回成功后 | `eraseExperience` |
| `audit.jsonl` | 第一次调 `audit.*` 或第一次撤回 | `audit` / `eraseExperience` |
| `erase.lock` | 撤回进行中（结束自动删） | `eraseExperience` |

两个 JSONL 都会随备份包走（`archive.exportArchive` 收目录里的全部文件）。

## 局限

- **不加密。** 数据是明文（JSONL、SQLite 都是）。磁盘加密和文件系统权限由宿主负责。
- **不保证多写者。** 契约不承诺并发写。同机同目录的写都走 `.write.lock`（包括擦除），所以一边擦除一边写是串行的，但跨机、共享盘不在承诺里。
- **备份和快照里的副本不追溯。** 擦除只动当前数据目录。之前打过的备份包、系统快照、别的机器上的副本里，那一行还在，要抹掉得自己处理。`import --force true` 留在 `plugin-data/` 下的 `biomimetic-memory.pre-import-*` 目录也是这类副本（含明文正文）：擦除不碰它；`purge` 会把它列进清单（加 `--yes true` 才真的删）；只想清它就手动删目录。详见 [`limits.md`](limits.md) 的删除一节。
- **用库自己的恢复，已撤回的经历不会复活，前提是有墓碑。** `archive.importArchive` 导入时把目标目录现有的墓碑和审计并进新目录，再按和撤回时同一套归属规则剔掉撤回过的经历，连同它们的后记、想起、结案、联想事件和依据它们的事实键；`memory.sqlite` 里的同一批也剔掉，剔完从库里复读确认。封存事件和撤回时一样保留。返回值里 `skippedTombstoned`、`skippedOrphanEvents` 是 JSONL 里剔掉的经历和事件行数，`purged` 按文件列出，库里剔掉的在 `purged.sqliteRecords`、`purged.sqliteEvents`。墓碑有坏行、旧格式墓碑分不清是哪一条、库里有要核对的但拿不到 `node:sqlite` 或库读不了时，拒绝导入。没有墓碑的地方（比如拿撤回前的备份导进新电脑上的空目录）保护不了；迁移工具留下的回执和 `*.rolled-back-*` 原样拷过去，不剔。别的工具手工覆盖目录则记录会回来，再撤一次可以真的删掉（`resurrected: true`）。详见[数据目录里的文件](storage-files-zh.md#撤回和恢复备份)。
- **别处可能还留着相关的话。** 擦除只按这条经历自己的 id 删，扫不到别人的文本：`seal-events.jsonl` 里那条封存的 `note`（最多 200 字自由文本，可能提到原话）、别的记录的 `recall-events.query`（查询原文）、别的记录的后记里转述的话。宿主如果在同一目录用 `fact-store` 存事实卡，`fact-cards.jsonl` 里的 `quote`（最多 80 字原话）也不会被擦除碰到：事实卡只记会话来源，不记来自哪条经历，库对不上号。记录不可变，也不替别人改。
- **引用会悬空。** 别的记录 `then.refs` 里指向被撤回那条的 id 会留着，读的时候显示「找不到了」。
- **封存事件保留。** `seal-events.jsonl` 里那条 id 还在，只有 id、动作和封存理由，没有正文。
- **整目录导入会整体替换。** `archive.importArchive(..., { force: true })` 按导入包替换整个记忆目录；墓碑和审计例外，现有目录里的会并进新目录（旧目录会留在 `*.pre-import-*`，可以人工救回）。「库内 API 删不掉墓碑和审计」说的是本模块没有删除接口，不是说任何库内操作都动不了它们。
- **整库删除**是 CLI 的 `purge`（连目录一起），不在这个 API 里。
- **规模。** 擦除要整读一遍经历文件和要重写的事件文件，条数很大时会慢。

这里只有上面这些能力，能不能满足你所在地区的合规要求，请自行判断。

开发过程中的验证记录和复审结论见 [报告](reports/erase-audit-zh.md)。
