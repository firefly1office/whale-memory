# 规模与观测

库变大之后怎么读、怎么知道它还健康：三种读法、运行时指标、可定时跑的体检，以及自己量一遍的基准命令。

## 什么时候用

- 你的库有几万条以上，`loadAll` 的内存或耗时开始让你在意。
- 你想知道写入、召回花了多久，或者想定期检查记忆目录有没有坏行。

小库（几千条以内）不用管这页，默认就够快。

## 三种读法

| 接口 | 是什么 | 什么时候用 |
| --- | --- | --- |
| `loadAll(dir, opts)` | 一次性拿到全部，返回数组 | 召回、单条读、书、导出：所有要一次拿全部的地方 |
| `iterate(dir, opts)` | 异步生成器，逐条给出结果，保留索引和事件数据 | 批量处理：导出、备份、体检、搬家 |
| `page(dir, { limit, after })` | 游标分页，建好索引后按页读取经历正文 | 你想「一页一页给用户看」 |

三条路径读出来的每一条逐字段相同：出处、反向引用、联想、章节、封存、想起次数、结案状态、`asOf` 都一样。

```js
import { loadAll, iterate, page } from 'whale-memory-core/self-experience'

const dir = './data/plugin-data/biomimetic-memory'
const all = loadAll(dir)                     // 数组

for await (const exp of iterate(dir)) {      // 一条一条
  // ...
}

let after = null
for (;;) {
  const p = await page(dir, { limit: 100, after })
  // p.rows / p.total / p.hasMore / p.next
  if (!p.hasMore) break
  after = p.next
}
```

`page` 返回 `{ rows, next, hasMore, total }`，`next` 就是下一页的游标 `{ id, n }`。`after` 也可以直接传上一页最后一个 id 字符串。

选哪个：

- 条数不多，或者要一次性快照：`loadAll`。
- 条数很多，只想处理一遍：`iterate`。不用保留所有经历的正文，索引和事件数据仍会占用内存。
- 要做分页界面：`page`。

### 行为细节

- **坏行 fail closed。** 经历文件里有解析不了的行，三条路都抛错，不当成「少了几条」。`allowCorrupt` 可以放行坏行，`allowSealCorrupt` 可以放行封存日志里的坏行。
- **`iterate` 要读两遍文件。** 跨行的字段（谁的出处指向谁、谁被引用）需要先知道别处有哪些 id，所以第一遍建索引、第二遍产出。耗时和峰值内存取决于库的规模和内容。
- **遍历期间追加经历**时，同一文件新增的行留到下次读取。默认视图在交出每行及结束前复核版本，检测到经历文件被替换、截短、同长度改写，或墓碑、封存日志变化时抛 `MEMORY_CHANGED`，请从头重试。见[一致读说明](storage-backend-zh.md)。
- **`iterate` 中途抛错时**，调用方已经拿到的行是有效的，但整批不算成功。要「全要或全不要」，用 `loadAll`。
- **`page` 第一次要建索引。** 之后连翻同一份文件只建一次（按经历文件版本、墓碑、`asOf` 和视图复用）；换目录或文件变了就重建。事件文件每次现读，封存状态不会停在建索引那一刻。
- **游标失效**时抛 `PAGE_CURSOR_UNKNOWN`，可用 `after: null` 从头翻页。遇到重复 id，`n` 是从这个 id 第一次出现到页尾的可见行数（含两端）。找不到 id 或第 `n` 行已对不上该 id，游标就失效。游标不带版本号，跨页时视图变化不一定都能检测到。
- **`backend: 'sqlite'` 时**，`iterate` 和 `page` 退回整库快照，结果与 `loadAll` 相同，但没有内存收益。

### 大概多大

早期版本的耗时、堆下限和增长曲线见[报告](reports/scale-zh.md)。换版本或数据后请重新测量，`iterate` 的峰值内存可能高于 `loadAll`，写入耗时也可能随库增长。

自己量一遍：

```bash
node tools/bench-scale.mjs                 # 十万条；第一次会造约 40 MB 的虚构数据，放在系统临时目录
node tools/bench-scale.mjs --cap           # 再加「最少要多少堆才跑得完」
node tools/bench-scale.mjs --text 1000     # 每条正文多 1000 字
node tools/bench-scale.mjs --rows 20000    # 换规模
node tools/bench-growth.mjs                # 1k 到 20 万的增长曲线，同一个目录一路长上去
node tools/bench-growth.mjs --steps=1000,5000   # 换阶梯
node tools/bench-growth.mjs --json         # 机器可读；--out=growth.json 另外落一份
```

两个基准都用虚构数据，不读你的真实记忆。

## 运行时指标

`metrics` 按子路径引入（实验层入口，见包里的 `api-tiers.json`，用的话请锁定版本）：

```js
import * as metrics from 'whale-memory-core/metrics'

metrics.snapshot()   // 纯对象，可以直接 JSON.stringify 落盘
metrics.reset()      // 换会话时清零
```

`snapshot()` 里有：版本、起算和当前时刻；写入（次数、总耗时、最大、最近、平均）；召回（次数、命中条数、耗时、后端类型 file / sqlite / other）；坏行（最近一次、最大、观测次数）。

库内已经接好：`recall` 记一条召回，`addExperience` 记一条写入，`loadAll`、`iterate`、`page` 每次观测一次坏行数。要不要定期落盘、落到哪，由你决定。

运行 `whale-memory serve` 时，你可以带令牌读取 `GET /v1/metrics`，查看 `http.lastMemoryWriteAt`。它记录本服务实例最近一次成功新增经历的 UTC 时间。启动后尚未观察到新增时为 `null`。补记、失败请求、幂等重放，以及来自其他进程的写入都不会刷新它。排查接线时，可以在隔离目录通过实际客户端写入一条测试经历，再核对这个时间。

**隐私**：指标里没有任何正文、查询串或经历 id，后端也只是几个固定枚举。

注意：

- 只记成功返回的召回；抛错的那次不会混进「0 命中」。
- 指标是进程内单例，fork 出去的进程各算各的，不跨进程汇总。
- 开销可以忽略：一次记录是纳秒到亚微秒级。

## 体检：`doctor`

```bash
npx -y -p whale-memory-core whale-memory doctor <记忆目录>          # 中文人读版本
npx -y -p whale-memory-core whale-memory doctor <记忆目录> --json   # 机器可读，给定时任务或监控用
node tools/doctor.mjs <记忆目录> [--json]                           # 在仓库里等价
```

`<记忆目录>` 是记忆目录本身（`self-experience.jsonl` 所在那一层，通常是 `<数据根>/plugin-data/biomimetic-memory`），必须写出来。不针对某个目录的能力自检是 `whale-memory selftest --data <数据根>`。

「坏行」也校验审计哈希链。上链行被改动或接不上时，会指出首个校验失败的位置。

八项：数据目录、文件存在、行数、坏行、封存一致性、身份诊断、迁移状态、文件分类。「封存一致性」按经历的完整身份核对封存事件：撤回过的、墓碑里出现过的、几条共用的旧 id 上的动作，判断不了就不报「没封先解」。「身份诊断」只报条数：经历坏行、坏墓碑、撤回过又回来的（retired）经历。退出码：`0` 全部通过，`1` 有一项没通过，`2` 用法错误。读不出来（权限、是目录、盘没挂上）一律算失败，不会静默当成没问题。

事件文件（`later`、`seal`、`recall`、`unfinished`、`link`、`chapter` 的 `-events.jsonl`）是按需创建的：她从来没封存过、没想起过，磁盘上就只有 `self-experience.jsonl`。所以：

- 事件文件不存在：这类事件一次都没发生过，算通过，详情里写「还没出现」。
- 一条经历都没有（主文件不见了或是空的）、却有事件指着没撤回过的经历：真丢了，退出 1。
- 一个文件都没有：全新目录，算通过。

「文件分类」把目录里每个文件归到记忆本身、记录、设置、运行中的临时文件四类，并列出大小。认不出的文件单独列出，不算失败，也不会被动。每一类丢了会怎样，见[数据目录里的文件](storage-files-zh.md)。

`doctor` 不改 JSONL，也不改数据的内容，适合放进定时任务。目录里有 `memory.sqlite` 时，SQLite 打开和关闭库时可能新建 `-shm`、按回滚日志恢复库、把 `-wal` 合并进主文件。内容不变，但文件的大小和修改时间会变，详见[数据目录里的文件](storage-files-zh.md#体检会不会改动文件)。

### 备份与恢复演练

先停掉所有在写这个目录的进程（MCP 服务、HTTP 服务、宿主；用 `sqlite` 后端时也关掉打开库的连接），再：

```bash
npx -y -p whale-memory-core whale-memory backup --data <数据根> --out <备份目录> [--keep 7]
npx -y -p whale-memory-core whale-memory restore-check --from <备份包目录> [--data <原数据根>]
npx -y -p whale-memory-core whale-memory resign-storage <记忆目录> [--write]   # 用 sqlite 后端的才用得上
```

- `backup` 把整个记忆目录打成带 manifest 和 SHA-256 的备份包，打完立刻自检。`<数据根>` 是下面有 `plugin-data/` 的那一层；备份目录不能放在数据根里面。`--keep N` 只保留最近 N 份（刚打的这一份永远算在里面），只会清理名字一个字不差是 `memory-backup-<时间>` 格式、而且整包校验通过（包里没有清单外的文件）的目录——手工起成同样格式名字的会被一起轮换，自己的归档别放进这个目录；`--keep 0` 一份都不删，磁盘会一直涨。
- 一条经历都没有、却有事件指着没撤回过的经历（体检判红的那种情况）时，`backup` 照样打包，回执多一个 `warning`，而且**这一轮不删任何旧备份**：最后一份有经历的可能就在里面。对这样的包跑 `restore-check`，「恢复后能读」不通过，退出 1。主文件丢了以后宿主又写了新的，里面又有了经历，体检和恢复演练就看不出来了。轮换还会逐条核对经历和封存，缺经历又没有撤回记录，或者封存对不上，就留着对应的旧包并提醒。打完还会逐行看一遍，有打包之前就坏了的地方、文件末尾断了半行，也是照样打好、提醒一句、这一轮不删旧的，弄好以后才接着轮换。所以体检要勤跑，经历条数突然变少要当回事。
- 拷的过程中有文件变了或不见了，`backup` 会整个重来，试三次还在变就报错退出。这是尽力检测，不是锁，所以还是要先停掉写入。`memory.sqlite` 一般用 `VACUUM INTO` 打成一份一致的单文件。只跳过库自己产生的锁和临时文件，你自己放进去的文件都会打包；记忆目录里有你自己的 `manifest.json` 时，它原样打进包里，包的清单改叫 `whale-memory-export.json`。详见[数据目录里的文件](storage-files-zh.md#我要备份)。
- `restore-check` 校验整包（清单自己也核），逐行看有没有打包之前就坏了的字节、说得出哪个文件第几行，再导入到临时目录，按 JSONL 读一遍、查事件文件有没有坏行（原数据里本来就有的不算备份坏了，只提醒）。备份里有 `memory.sqlite` 时再按 `sqlite` 后端、和正常读取一样严格地读一遍。给了 `--data` 时再逐条比对原数据与恢复后的内容，有库的话也按顺序比对库里的记录和事件；导入时按墓碑剔掉的部分单独列在 `expected`，不算差异。有些情况判「可恢复，但要注意」（退出码 2）而不是「不可恢复」：只有清单动过、列着的文件都没坏、文件末尾断了半行、这台机器核不了库、库和 JSONL 对不上、库缺 `sources` 表、坏行或坏字节原目录里也有、审计和设置这类文件里有坏的地方、原库本来就读不了而备份逐字节原样带上了。库和 JSONL 对不上时别直接重新迁移，恢复以后先用下面的 `resign-storage`；它拒签的，再把库另存一份、核对只写进库的东西。输出只有 id、字段名和数字，不打印原文。不改原数据的内容（有库时 SQLite 会打开原库读一遍，关库可能合并 `-wal`）。详见[数据目录里的文件](storage-files-zh.md#我要备份)。
- `resign-storage` 给搬过家、恢复过备份的 `memory.sqlite` 重签：内容没变、只是文件身份变了，读库也会报 `STORAGE_STALE`。它把库和 JSONL 逐行核对，一致时加 `--write` 就签好，不必重新迁移，经历和事件不改；对不上就拒绝，退出 1。不加 `--write` 只核对，目录里不多一个文件。指到备份包会停下、退出 1，包里一个字节都不动：先 `import` 到新目录，再对新目录重签。用法不对退出 2，什么都不做。详见[我要搬家](storage-files-zh.md#我要搬家)。

这几条命令的安装方式和其它用法见 [仓库 README](../README.md)。

## 局限

- 基准数据是脚本生成的虚构数据，分布像真的（长短、中文为主、事件密度），但不是真实对话；你的库第一次到十万条时值得自己再量一次。
- 数字在一台 Windows、Node 24 的机器上取得，没跨平台。增长曲线只实测到 20 万条，再往上是外推；曲线只覆盖 file 后端。
- `page` 的索引缓存靠 size 和 mtime 认库。JSONL 是只追加的，追加一定会变 size，所以够用；但如果有人原地改写成同样字节数、且系统 mtime 精度不够，理论上会拿到旧索引。
- 磁盘写满没有真的造出来过，只用「路径被换成目录」「目录读不出来」模拟了写失败和读失败。
- `iterate` 比 `loadAll` 慢约一倍，`page` 首页要付一次建索引的代价（十万条时约半秒）；翻完整个库仍是 O(n)。

## 自己跑相关测试

```bash
node --test tests/scale-read.test.mjs        # 三条读路径逐条相同
node --test tests/jsonl-fuzz.test.mjs        # 随机坏数据下三条路一致 fail closed
node --test tests/crash-recovery.test.mjs    # 杀进程演练（没有 node:sqlite 时跳过）
node --test tests/concurrent-write.test.mjs  # 多进程并发写
```

开发过程、数字和演练中发现的问题见 [报告](reports/scale-zh.md)。
