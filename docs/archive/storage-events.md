# 存储语义：经历是事实，变化是事件

> [English](en/storage-events.md) · 中文（本页）

当前版本：0.11.x。所有“后来的变化”都不改写经历正文，而是追加事件，读取时再合并。

## 一句话

```
then 写一次，永远不改；
之后发生的（改主意、想起、放下），各自追加到自己的事件文件；
读的时候合并成“一条经历现在的样子”。
```

## 文件分工

| 数据 | 性质 | 文件 | 写方式 |
| --- | --- | --- | --- |
| 经历正文（`then`） | 事实，只追加 | `self-experience.jsonl` | 追加一行；写入不加锁 |
| 改主意（`later`） | 事件，只追加 | `later-events.jsonl` | 追加一行 `{id, at, thought, reason?}`；走文件锁 |
| 想起 | 事件，只追加 | `recall-events.jsonl` | 追加一行 `{id, at, query, chatKey?}`；走文件锁 |
| 没弄完的事 | 事件，只追加 | `unfinished-events.jsonl` | 追加一行 `{id, at, day, choice, note?}`；走文件锁 |
| 封存 / 解封 | 事件，只追加 | `seal-events.jsonl` | 追加一行 `{id, at, day, action, note?}`；锁内重读判断，重复动作不写 |
| 事后联想 | 事件，只追加 | `link-events.jsonl` | 追加一行 `{from, to, at, day, reason}`；同一对（不分方向）只连一次 |
| 人生章节 | 事件，只追加 | `chapter-events.jsonl` | `open` / `rename` / `close` 各一行；改名保留旧名 |
| 没说出口的话 | 事件，只追加 | `unsaid-events.jsonl` | 留下一行 `status:open`；说出口 / 丢掉各追加一行；只在私聊里经由 `listUnsaid` 读出 |
| 日记 | 事实，只追加 | `autobiography.jsonl` | 追加一行 |
| 设置 | 状态，可覆盖 | `self-settings.json` | 锁 + 临时文件 + rename |
| 提示词 | 状态/历史 | `prompt-overlay/` | 锁 + 原子写，保留版本 |

## 派生规则

```
later       = 旧行内 later + later-events 里该 id 的事件（按 at 排序）
recalls     = recall-events 里该 id 的事件数
lastRecalledAt = 该 id 事件的最大 at
unfinishedState = unfinished-events 里该 id 的最后一条；history 保留完整顺序
sealed      = seal-events 里该 id 的最后一条是 seal（是 unseal 或没有就不算封存）
links       = link-events 里涉及该 id 的每一对（两头都有）
chapters    = 重放 chapter-events 得到的章节里，from ≤ day ≤ to 的那些
refsInfo / citedBy = 由经历行里的 then.refs 派生（0.12 起）
以上都接受截断时刻 until（翻回那天的自己）：只用那一刻之前的事件重放
```

- 旧文件里的 `later` / `recalls` / `lastRecalledAt` 仍然可读；有事件时以事件为准。
- 0.10.0 之前的旧 id：读取时只在该旧 id 唯一对应一条经历时认领；几条共用时不归给任何一条，`read` 的 `pending` 会列出来。
- 派生结果可以随时从原始文件重建，不需要迁移状态。

## 不变量

1. `then` 一旦写下，字节不改。
2. 计数（`recalls`）不写回经历行。
3. 事件文件只追加，从不重写；删除只能整库删（见 [limits.md](../limits.md) 的 `purge`）。
4. 读操作不写盘；`recall` 默认只读，记「想起」要显式 `mark: true` 或 `markRecalled`。
5. 同一个选择重复提交不写第二条；并发提交由锁内“重读→判断→追加”保证只记一次。
6. 经历追加不加锁，事件追走锁：不要让两个宿主进程同时写同一个目录。

## 迁移

- 旧的行内 `later` → `later-events.jsonl`：`tools/migrate-later-events.mjs`
- 旧的行内 `recalls` → `recall-events.jsonl`：`tools/migrate-recall-events.mjs`

两个工具都是默认 dry-run，先备份、校验、可回滚；回滚可以重复执行。备份和新文件都等真的写到盘上了才换。写盘时拿整库写锁，换文件之前再核一遍：迁移期间文件被别的进程改过，就停下并回 `code: 'CONCURRENT_WRITE'`，不盖掉新写的内容。

**迁移之前先停掉宿主、旧版本的库和自己写的脚本。** 整库写锁只挡得住这个版本的库；不拿锁的写者在换文件那一瞬间写的一行，可能会丢，回执仍是成功。盘不支持硬链接（exFAT、部分网络盘）、或者系统不让建的时候改用复制，这段空当更大，工具会在屏幕上说一声。

- 回执里有 `leftover`：新文件已经换上去了，迁移做成了，只是旧的那份被别的程序占着、没删掉。不用重跑；核对过里面没有现用文件缺的行，再删。
- 断在半路（断电、进程被杀）：先停掉所有在写的程序，把整个记忆目录另存一份，连 `*.tmp-*` 一起，再重跑，然后拿另存的那份核对。换文件那一刻别的程序刚写的一行，可能只在 `*.tmp-*` 里。
- 重跑认得出上次写进事件文件的那几条，后记、想起都不会多一份。**断了就用这个版本接着跑完，别换回旧版本去跑**：旧版本认不得新的回执，每条后记会变成两条。
- 0.46.0 和更早的版本迁移后记断在半路的：停掉写入，先照下面[退回迁移前](#想退回迁移前)，再用这个版本跑一次，一条都不会多。它停下不让退的，就直接再跑。直接跑的，那时没有留下说得清的回执，认不出上次写的是哪几条，那几条后记会各留两份，输出的 `unsure` 点名是哪几条（id、时间、多了几份）。看过确实是同一条的，自己到 `later-events.jsonl` 里，把一模一样的行删到该有的份数。

### 想退回迁移前

先停掉写入，再到仓库根目录跑这一句（Git Bash、PowerShell 都能照抄）：

```sh
node --input-type=module -e "import { rollback } from './tools/migrate-later-events.mjs'; console.log(rollback({ dataDir: process.argv[1], backup: process.argv[2] }))" <数据根目录> <那次的备份文件>
```

备份文件是 `<数据根目录>/backups/` 里那次的 `self-experience-pre-later-events-*.jsonl`。退想起的迁移，把 `migrate-later-events` 换成 `migrate-recall-events`，备份文件是 `self-experience-pre-recall-events-*.jsonl`。断过又重跑的会有两份，用早的那份。两个迁移都跑过的，后跑的先退。

它动手前先看，碰到下面三样就停下报错，一个文件都不动。这时别退了，直接再跑一次迁移就好：

- `ROLLBACK_BACKUP_INCOMPLETE`：备份不全。多半断在打备份的时候，记忆目录没动过。
- `ROLLBACK_WITHDRAWN`：后来撤回过，备份里还有原文，回滚会把它带回来。撤回记录有读不出来的行、分不清的，也算。这一条没有开关能绕过去。
- `ROLLBACK_NEWER_WRITES`：后来又写过，回滚会把那几条挪出去，读不到。真要退回去，在 `backup` 后面加一项 `force: true`：那几条只留在旁边的 `*.rolled-back-*` 里，返回值的 `onlyInMoved` 说各有几条。


如果备份里有回滚前文件中没有的经历或事件，又没有撤回记录，回滚会照常带回来。回执的 `onlyInBackup` 按经历、后记、想起分别计数，`warning` 会提醒你核对是否手工删过。经历按当前 id 比，事件只数迁移前就在事件文件里的行。

## 为什么不做压缩

压缩会生成摘要，而摘要一旦替代原文，“她当时怎么想”就不可查了。本项目选择保留原文、把抽象留给宿主；宿主可以在写入时旁路建索引，但索引永远不是来源（见 [limits.md](../limits.md)）。