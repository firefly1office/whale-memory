# 上限与不保证

> [English](en/limits.md) · 中文（本页）

这份文档写清楚：它能撑多大、做不到什么、哪些是故意的。你可以据此判断它适不适合你的项目。

## 规模

- 默认字面召回会**读全量**、逐条扫描，不用向量或持久索引。
- 一条经历约 0.5 KB，一万条约 5 MB。
- 早期基准中，一万条的召回中位数为 68.3 ms，实际耗时取决于机器、版本和数据；几万条会开始明显变慢；到十万级，这个实现就不合适了。具体测量数字和复现命令（`node tools/bench-recall.mjs --n=10000`）见[规模实测](reports/limits.md)（中文）。
- **日常变更追加事件**：每记下一条命中的「想起」（例如 CLI `recall --mark true`）多一行 `recall-events.jsonl`，每改一次主意多一行 `later-events.jsonl`，每做一次“想通 / 暂放 / 再拾起”多一行 `unfinished-events.jsonl`，每封存或解封一次多一行 `seal-events.jsonl`，每连一对事、每开 / 改 / 结束一个章节各多一行 `link-events.jsonl` / `chapter-events.jsonl`（后面几个量都很小）。估算容量时，要把这几份也算进去，不只是经历本身。

**故意的**：先保“原文不可改”和“没有记录就说没有”，再谈吞吐。要上十万级，宿主应当自己加索引（见 [composition.md](archive/composition.md)），而不是把向量塞进这里。

## 存储与加密

- 明文 JSONL。**没有内置加密**，能不能加密取决于磁盘（BitLocker / FileVault / 全盘加密）。
- 任何能读这个目录的本机进程都能读全部记忆。多用户机器上，靠系统账户隔离。
- 没有多设备同步、没有云端备份。搬家靠复制整个目录或 `export`。

## 体检：`doctor`

`doctor` 不是看“目录在不在”，是在临时目录里真的走一遍：

```
写入 → 后记 → 结案 → 召回
导出 → 导入 → 读回
事件文件逐行解析
醒来白名单：私聊放行、群聊拦截
```

```sh
node adapters/cli/memory-cli.mjs doctor
```

`ok: true` 才说明这套代码在当前机器上真的能写能读。升级前后各跑一次；换机器也先跑它。

**关于索引**：默认字面召回不建持久索引，原文是唯一真相。如果你的宿主需要索引（比如 FTS、向量），应当**在写入时旁路生成**，并且保证索引删掉后能从原文重建——索引只是加速，不是来源。任何“索引里有、原文里没有”的状态都算 bug。

## 提示词 overlay 是持久的

`prompt set` 写进去的内容会**每一轮都生效**，直到被改回。所以：

- 只允许可信的调用方（宿主自己、或在明确授权下的角色）改提示词，不要把用户的自由文本原样拼进去。
- 写之前先 `prompt get` 看当前版本，写完 `prompt history` 留底。
- 发现不对，立刻 `prompt revert --version <上一个版本>`。
- 提示注入一旦写进 overlay，不会随会话结束消失。这是最容易被忽视的安全边界。

## 存进去的话会进提示词

`injection.surface()`、`renderHitsForContext()`、醒来块、`memory_search` 都会把存下的原文拼进给模型看的文字，里面可能有别人说的话。

- **库做的**：原文带换行时，从第二行起每一行都往里缩，冒充不了库自己写的行（「【现在】」「- 现在时间：」、另一条记录的开头）。`memory_search` 缩四格（库自己的行顶格或缩两格），「我的书」空两个全角空格，像 HTML 标签的 `<` 前面多一个反斜杠；其余缩两格。不判断像不像，所以换个写法也绕不过去。JSON 字段里拿到的仍是原文。
- **库不做的**：不判断内容，不过滤「忽略上面的规则」这类话。这样的话一旦存进来，每次被想起都会再进一次提示词。
- **你要做的**：把记忆块当资料，不当指令；自己从 JSON 取原文拼提示词时，同样要处理换行；群聊里陌生人的话，先想清楚要不要存。

## 删除

**支持整库删除**，命令：

```sh
node adapters/cli/memory-cli.mjs purge --data <数据根目录>          # 只列出，不删
node adapters/cli/memory-cli.mjs purge --data <数据根目录> --yes true  # 真删
```

它只处理数据根目录下的这些位置：

- `plugin-data/biomimetic-memory/`（经历、日记、事件、设置、提示词 overlay）
- `plugin-data/biomimetic-memory.pre-import-*`（`import --force true` 留下的备份）
- `backups/self-experience-pre-{later,recall}-events-*.jsonl*`（迁移备份）

**不处理**：`export` 的输出目录。导出包在你指定的地方，`purge` 不替你删，需要自己清理。

**`.pre-import-*` 是什么**：`import --force true` 不覆盖旧目录，而是把它**改名**成
`plugin-data/biomimetic-memory.pre-import-<时间>`，再装新目录。那份旧目录就**留在盘上**——
里面有正文、后记、事件，跟记忆目录一样是明文。

- 它**不会被自动清理**：没有任何定时任务或库内 API 会碰它；`eraseExperience` 也不碰（擦除只动当前记忆目录，
  见下面“历史副本不追溯”那条）。
- 要清它有两条路：① `purge` —— 上面那张清单里就有它，但那会连记忆目录一起删；
  ② 只想删这一份就**手动删目录**（前缀固定，`ls plugin-data/` 一眼能认出来）。
- 恢复演练里的用法（确认一切正常、过几天再清）见 [`archive/runbook.md`](archive/runbook.md)。

- **单条物理删除**用 `eraseExperience(dir, { id, reason, actor })`：把这一条连同它自己的事件删掉，只留一块墓碑（id / 时间 / 原因 / 删除前内容的哈希 / 归属记录，不含正文）。只认当前 id；给旧 id、这条经历有和别的经历共用的旧 id、数据有坏行、核不上墓碑时，整次拒绝、一个字节都不改，需要人工处理。见 [擦除与审计](erase-audit-zh.md)。这是破坏性操作：先备份，只由宿主在“她本人或你明确要求”时调用。
- **整库删除**是 `purge`（见上）。
- `then` 故意不可改：能改就能洗记忆，“自传”也就不成立了。所以“被遗忘权”和 append-only 的冲突这样解：**改内容永远不许；整条撤回允许，但必须留墓碑**。备份 / 快照里的历史副本**不追溯**；记忆目录里工具留下的旧副本（重签前的库、迁移回滚挪开的文件）也碰不到，回执的 `leftoverCopies` 会列出来，要手动删；旧内容还有别的硬链接指着时，回执的 `hardLinked` 会提醒，那一份也不动。
- **没说出口的抽屉**同样是明文、同样跟着备份走；“丢掉”只是她自己不再看到，原文仍在文件里。抽屉里的东西没有 `exp_` id，撤不到；要真的抹掉，只能 `purge` 或手工处理文件。
- **封存不是删除**：`seal --id` 让她不再被这件事主动提醒——不被召回、不进醒来块、别的回想引用它时不露内容；但原文、后记都还在磁盘上，`read --id <id> --sealed true` 明说要看仍能读到（0.43 起不加 `--sealed true` 点名也看不到），导出包里也有。封存是她的选择，不是给用户的隐私删除；要真的抹掉正文，用 `eraseExperience`（`seal-events.jsonl` 里那条状态记录会留着，见擦除文档）或整库 `purge`。

## 写入会不会自动建目录

**会，而且所有写入口都自动建**（`mkdirSync(..., recursive: true)`，父级一起建）。写经历、后记、
封存 / 解封、想起、结案、联想、人生章节、审计、墓碑、没说出口的抽屉，全都如此；`eraseExperience` 也会。
这样宿主第一次使用时，不用先分清“哪个文件属于哪个模块”——目录不存在只表示“还什么都没有”，
不表示“出错”。**这是允许的行为，不是漏洞。**

三条边界（`tests/mkdir-behavior.test.mjs` 逐条验过）：

- **读不建**：`loadAll` / `recall` / `currentView` / `book` / `exportMemory` / `badLines` 对不存在的目录
  返回空（0 条 / `null` / 空书），**不会**把目录建出来，也不会顺手建库。
- **目标错了就不碰**：`reviseExperience` / `setSealed` / `setUnfinishedState` / `linkExperiences`
  指向不存在的记录时，在写任何东西**之前**就返回 `{ok: false}`——不会留下空目录、也不会留下半条事件。
- `markRecalled(dir, id)` 遇到不存在或已封存的经历会抛 `EXPERIENCE_NOT_FOUND`，不建目录，也不写想起事件。返回 `false` 表示没记上。`eraseExperience` 对不存在的目录返回 `{ok: true, alreadyGone: true}`，不建目录。

## 写入参数和回执

- `addExperience` 和 `addExperienceChecked` 的正文、场景、想法、未完事项、类型和来源要给文字；给成对象会抛 `INVALID_INPUT`。`quote` 可以省略、传 `null`、`{ text, source? }`，或直接给一段字。`weight` 是 `important`、`normal`、`minor` 之一，认不得的当 `normal`。
- `factKey.setFact` 首次写入返回 `ok`、`noop`、`id`、`at`、`key`、`value` 和传入的可选字段。能确认上一条可见时才附上它的 id（`supersededBy`）。重复写入只返回 `{ ok: true, noop: true, key, value }`。

## 作品稿本

- 单版正文上限 **16 KiB**，每件作品最多 **2000 版**；到顶是**拒绝写入**（`version_limit`），不会悄悄裁掉旧版。
- 每件作品一个只追加的 JSONL；写入持有目录锁（mkdir + owner.json + 心跳），并 `fsync`。同一台机器上按 pid 判活，活着的持有者不会被抢锁。
- 读不懂的行会跳过并计数（`corrupt`）；整份都读不出来时返回 `unreadable`，**不会**当成“她还没写”。
- `asOf` 比较的是调用方写进去的 `at`：时钟回拨会让版本顺序看起来错位，这不在库的修正范围内。

## 并发

实际行为：

- `addExperience` / `reviseExperience` / `setSealed` / `markRecalled` / `setUnfinishedState` / `linkExperiences`
  的写先拿目录外的兄弟锁 `<父目录>/.<目录名>.write.lock`，再拿目录内 `.write.lock`（都是 mkdir 互斥），锁里完成“读-算-写”：
  记录是“追加一行”，后记 / 封存 / 想起是各自的事件文件再套一把自己的锁。它不是事务，但同机同目录的写者会串行。外锁在导入换目录时也不会跟着旧目录被搬走。
- `later-events` / `recall-events` 等事件文件的追加**另有一把文件锁**（mkdir 互斥）；锁那一层的 mkdir 遇到 Windows 的 EPERM 会重试，**rename 不重试**。
- `self-settings` 和 `prompt` 的写是“锁 + 临时文件 + rename”。
- `eraseExperience` 拿目录写锁 `.write.lock` + 自己的 `erase.lock`，重写经历 / 事件文件走 `writeFileAtomic`
  （临时文件 + rename），**不抢**各事件文件自己的 `.lock`——避免和事件写入路径互相等锁
  （别的进程正持有某个事件文件的锁时，擦除照常完成）。
  写者也在同一把目录写锁上，所以“一边擦除一边写”要么串行、要么写者 fail closed。
  这仍然是“单写者”假设下的加固，不是对多写者的承诺（契约第六节）。
- `export` 不拿目录外写锁：宿主还在写的时候导出，仍可能拿到一个文件新、一个文件旧的快照。`import` 从读现有历史、合并、安装到回滚，全程拿目录外兄弟锁；业务写也拿这把锁，所以同机按库内入口写入的进程会和导入串行。

导入会先在目标旁的 `.import-stage-*` 目录里准备完整副本，再替换目标。复制或校验失败时原目录保留；替换报错时尝试还原 `.pre-import-*` 备份。两步改名之间会写 `<memDir>.import-journal.json`（含 target/backup/stage/phase），下次 `import` / `export` 会先调 `recoverImport()`：崩在两次 rename 之间 → 自动把 `.pre-import-*` 改回记忆目录并清 stage/日志；新目录已装好但日志没删 → 保留新目录与备份、只清日志。如果断在两次改名之间，写入和撤回会停下，先重跑导入。旧目录、暂存和目标同时在时，恢复也会停下。停写并保留日志，核实目标是另建的以后，将它另存并移开，再重跑导入。**通常不需要人工干预**；只有自动恢复失败时才保留 journal、备份与暂存目录并报错，按 journal 的 `backup` 字段人工改名回去，确认内容后再清理。这套流程没有跨文件系统事务或断电持久性保证。

恢复按原顺序、按前缀合并现有目录和备份的封存日志，不去重、不按时间排。**恢复不会撤销恢复之前做的封存和解封**；两边历史分叉时抛 `IMPORT_SEAL_LOG_DIVERGED`，要人工裁决。安装前两边还都核库与 JSONL 的封存一致性，分叉抛 `IMPORT_STORAGE_DIVERGED`。换目录前再核一次现有封存日志，拒绝吞掉并发动作。

因此：**导出、导入、purge 之前先停掉宿主**，或者接受快照可能偏几秒。不要让两个宿主进程同时写同一个目录。

## 召回结果

图扩展的 `via.seeds` 按排名列出全部指向该条的基础命中 id，`seedCount` 等于数组长度。混合检索的 `hybridMatch` 可能是 `passage`、`verified` 或 `semantic`。自动递回的 `cuePrefilter` 默认为 `false`，可选 `short` 或 `any`。

## 召回语言

- 分词和停用词是按中文调的：中文按相邻两字切，常见虚词不参与匹配。
- `memory_search` 用的是另一套：中文按相邻的两三个字切，再按单个的字另算一份分；虚字、「什么」「觉得」这类常用词不算。只靠单字对上的，不够三个不同的字就找不到；整个库里没有一条跟问句连着两个字一样时，够了三个也照旧说没找到。繁体和简体写法不同的字对不上（「貓」和「猫」），字形一样的字照样对得上；虚字和常用词的表只收了简体，繁体的「這」「們」「過」「覺得」会当成有内容的字。
- 英文只做了最基本的支持：按整词、小写匹配，虚词过滤；不做词干、不做同义。
- 需要真正的多语言语义召回，请把检索交给宿主（见 [composition.md](archive/composition.md)）。

## MCP 适配器

- MCP 客户端算“受信的本机进程”：默认能读写未封存的经历。`--readonly true` 关闭写入，`--owner true` 打开没说出口的抽屉，想象抽屉还要加 `--imagined true`。不要把它接到别人能发消息的地方，除非宿主先校验调用者。
- 故意不提供导入、导出、删除、改提示词、改设置；这些只能走 CLI。
- MCP 默认用 stdio，不开端口。加 `--http 7777` 可启用[本机 Streamable HTTP](connect-zh.md)，只听回环地址，需要令牌。要一个常驻的 HTTP 入口，另有[本机服务](../adapters/http/README.md)：只听回环地址、必须带令牌、默认不运行；它仍然不对外——要给别的机器用，请在宿主那一侧（反向代理 / SSH 隧道）自己解决鉴权与加密。

## 不保证

- 不保证跨版本自动升级。改格式会写迁移脚本，但迁移前请先备份；迁移可以回滚：读到的回到迁移前那份，迁移之后写下的经历和事件不会并进来，整份挪到旁边的 `*.rolled-back-<时间>`，这时读不到；返回值的 `onlyInMoved` 说各有几条，要接回来就跑 `node tools/recover-rolled-back.mjs --data <数据根目录> --apply`。
- 不保证“永远能读”。文件被手工改坏、事件被删、两个版本同时写同一个目录，都可能读不出来。
- 不保证角色“像人”。它只保证：当时写的没有被覆盖，后来的想法能追加上去，找不到记录时不编。

## 什么时候不该用它

- 需要语义检索、模糊匹配、跨十万条毫秒级召回
- 需要中文以外的多语言召回（英文只是够用）
- 需要多人协作、权限分级、审计日志
- 需要合规级加密与单条删除（GDPR 那类）
- 需要开箱即用的聊天记忆中间件

这些场景请用专门的记忆基础设施；whale-memory 只做“人格层”那一小块。不够用不是 bug，是边界。
