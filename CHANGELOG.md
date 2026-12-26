# 变更记录

格式参考 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/)，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.49.0] - 2026-12-26

写完先落到磁盘再报成功，几个程序同时写更稳，大库头一次召回少扫几遍日志。照常升级，记忆库不用迁移。

English: writes reach the disk before they report success, several programs can write at once more safely, and the first recall in a large library scans its logs fewer times. Upgrade as usual; nothing has to be migrated.

### Changed — 存和找

- **写完先落盘，再报成功。**经历、后记、想起、关联、封存、撤回、未完事项、章节、没说出口的话和事实都这样。以前程序报了成功，紧接着断电，最后几条还可能丢。上次没落盘的，重试时也会等它落盘；落不了盘就报错，不说成功。撤回会先等撤回记录落盘，再删原文。
- 后记、未完事项和关联按经历一次归好组，大库头一次召回少扫几遍日志。一次召回记多条想起，只落盘一次。

### Fixed — 几个程序同时用

- **占着锁的程序死了以后，几个程序一起来回收，可能把别人刚拿到的锁搬走。**现在回收也要排队，动手前再核一遍是不是同一把。电脑校时不再把等锁的时间拉长。
- **别的程序正在写的时候备份，可能打进一份前后对不上的包。**比如撤回只做了一半，或者 JSONL 是新的、SQLite 还是旧的。现在会先等它写完，拷完再核一遍；新包落盘以后才轮换旧备份。导入也先让准备好的副本落盘，再替换原目录。
- 记忆库正被别的程序占着时，会先等一会儿；等不到就用中英文说清楚「稍后重试」，不再把底层报错原样丢出来。
- 体检碰到坏行，会提醒先存一份原件、核对备份，不要直接删。以前迁移留下的临时文件里可能还有撤回过的原文，体检和撤回回执会说出来。
- Windows 上用 Node 22，运维演练和增长基准碰到中文、表情符号的路径会崩溃，已修。

### Known limits — 还没解决

- 正在覆盖导入时去读，有一瞬间可能读成空库；记忆目录是联接时，从联接写入的不一定会等导入。**导入之前先停掉别的程序的读和写。**下一版重做这一块。

English, in short: all event logs are synced before success is reported, and a retry waits for a line an earlier attempt left unsynced. Reclaiming a dead program's lock is now serialized. Exports and backups wait for writers and check again afterwards. `doctor` tells you to keep the original before touching a damaged line. Still open: a read during an overwriting import can briefly see an empty library, and writes through a link may not wait for the import, so stop other programs before importing.

## [0.48.1] - 2026-12-26

主要是修毛病，照常升级，记忆库不用迁移，算好的向量也接着用。**恢复旧备份时多一道确认**：往默认目录导入，备份里有在另一个默认目录里撤回过、或者还封存着的经历，以前会悄悄变回看得见，现在先停下来问。

English: mostly fixes. Upgrade as usual; nothing has to be migrated, and vectors you already have stay in use. One thing now stops and asks: importing a backup into a default directory when it holds experiences that were withdrawn, or are still sealed, in the other default directory.

### Fixed — 恢复和升级

- **旧备份恢复到新的默认目录，撤回过、封存过的又看得见。**改名以后默认目录有两个（`~/.then-later/data`、`~/.whale-memory/data`），撤回和封存只记在原来那个里。现在动手之前先核对另一个：碰上了就停下，说有几条，一个文件都不动。优先恢复到原来的库；确认要让它们重新看得见，加 `--allow-restoring-withdrawn-or-sealed true`（库函数选项 `allowRestoringWithdrawnOrSealed: true`）。错误码 `IMPORT_OTHER_HOME`，`--force` 绕不过去。
- **搬家以后轮换备份，删掉唯一带着后记的那份旧备份。**现在旧备份里的后记、想起、关联和章节，新的里一条不少才删；少了就留着，回执的 `keptForEvents` 写明留了几份。撤回过的经历，它名下的这些本来就该没了，不算少。
- **Windows 上，旧库的文件名只有大小写不一样，升级后认不出来，悄悄换成一个空库。**现在按磁盘打不打得开来认。
- **记忆目录是联接或符号链接的，覆盖恢复会把联接拆掉，变成两份。**现在在它指向的真目录上恢复，联接留着。联接断了，或者指进备份包自己里面的，动手之前就拒绝。
- **SQLite 库恢复成功，却没说接着读会报过期。**现在回执带 `needsResign: true`，`warning` 写明跑哪条命令。
- English: importing into a default directory now checks the other default directory first and stops with `IMPORT_OTHER_HOME`, touching nothing, if the package holds experiences withdrawn or still sealed there; use `--allow-restoring-withdrawn-or-sealed true` to go ahead. Backup rotation keeps an older package when the new one lacks its later notes, recalls, links or chapter events (`keptForEvents`). On case-insensitive disks, a library whose file names differ only in case is found again after the upgrade. Restoring over a junction or symlink keeps the link. A restored SQLite library that needs re-signing says so (`needsResign: true`).

### Fixed — 坏字节

- **记忆文件里坏了几个字节、却还读得成 JSON 的**，正文里悄悄多出「�」，体检说一切正常。现在体检会报出文件和第几行，退出码 1；SQLite 库里的也查。写到一半断电留下的末尾半行，照旧按坏行报，不另说有坏字节。
- **导入时剔掉撤回过的行，会顺手把别的行里的坏字节改写成「�」**，以后再也修不回来。现在留下的行一个字节都不改。
- **回滚后记或想起的迁移时，会把手工删掉、没有撤回记录的行带回来。**照旧回滚，但回执的 `onlyInBackup` 和 `warning` 说清带回来几条。
- English: `doctor` now reports invalid UTF-8 that still parses as JSON, in files and in SQLite, and exits 1. Import no longer rewrites damaged bytes in the rows it keeps. Rolling back a later-note or recall migration reports rows it brings back that had been removed without a withdrawal record (`onlyInBackup`).

### Fixed — 按意思找

只影响接了向量服务的。没接的，结果跟 0.48.0 一样。

- **补到一半，服务底下换了模型**：以前两个模型算的会混在一个文件里。现在每一批都带着认模型的那句一起算，对不上，那一批不存，报 `SEARCH_EMBED_FAILED`，再跑一次就好。整批不收、只能一段一段问的服务，开头和结尾各核一次。
- **服务回的东西是坏的**（条数不对、空的、不是数、大得溢出）：以前会当成「这段太长」，把原文越切越短再发几遍。现在算服务出错，这一问照字面答。钥匙不对、忙不过来的（401、429 这类）也一样，哪怕报错里写着 `too many tokens per minute`。
- **考模型认不认得中文、英文时，赶上服务出错**：以前可能记成「不认得」，以后一直不用。现在差一句没答上来就不下结论，下次再考。0.48.0 已经记成「不认得」的（`vectors.reason` 一直是 `language`，模型明明认得），停掉服务，删掉记忆目录里的 `meaning-vectors.v1.jsonl`，下次会重算、重考。
- **一次最多收十段的服务**：以前一批送十六段，每批都被退回，只好一段一段重来。现在一批连认模型的那句一共十段。
- **刚接上、库还没算完的时候**：现在先补这次提问看得见的，补完就用上，别的会话的放到后台。以前要跟着排队，等得久；别的会话有二十几段没补时，`vectors` 里还会写差几段，看得出「库里还有别人的话」（看不到内容）。
- 说明里补了一条：开着 Node 的 `NODE_USE_ENV_PROXY` 又设了代理的，把 `127.0.0.1` 写进 `NO_PROXY`，不然原文会先从代理走一趟。
- English: only affects setups with an embedding service. Every batch now carries the sentence that identifies the model, so a model swapped in mid-fill is noticed and vectors of two models never mix. Malformed replies, bad keys and rate limits count as a service error instead of "text too long". A failed request no longer marks a model as unable to read a language. If 0.48.0 already saved a wrong verdict (`vectors.reason` stays `language` for a model that does read it), stop the service and delete `meaning-vectors.v1.jsonl` in the memory directory; it is rebuilt and checked again next time. Batches now hold ten texts at most, for services that accept no more. Records visible to the current question are filled in first and used right away; other conversations follow in the background, so the reported gap no longer hints at them. If `NODE_USE_ENV_PROXY` and a proxy are set, add `127.0.0.1` to `NO_PROXY`.

### Changed — 断网也能照着教程走

- **安装包里带上了中文、英文教程**，打开包里的 README 就能找到，断着网也能读。
- [教程](docs/tutorial.md)开头说清想以后断网也能用，要另存哪三样；补上用安装包断网安装、重装的命令。`my-ai.mjs` 找不到记忆库时，旁边要是放着安装包，会把那条命令印出来。
- 第一次提问之前就说：它照着字面找，换个说法可能找错，也可能找不到。
- **`/收起` 以后，屏幕上说清只收起了这一条**：以前的回答要是复述过，那几条还在，仍可能发给模型；用 `/收起 关键词` 再收，直到没有。以前只说「收起来了」，会让人以为都收干净了。
- English: the package now contains the tutorial in both languages. The tutorial says up front which three things to save for offline use and how to install from the saved package; `my-ai` prints that command when it finds the package next to it. After `/hide`, the program says that only that line was hidden and that earlier replies repeating it may still be sent to the model.

### Docs

- [接到你的客户端](docs/connect-zh.md)：写清 Claude Desktop、Cursor、VS Code 的配置各放在哪个文件、要多加哪几行。
- [改名说明](docs/renamed-zh.md)：0.42 只写过 SQLite 的库怎么导全再升级；升级之前先停掉旧进程。
- English: the connection guide lists where Claude Desktop, Cursor and VS Code keep their MCP configuration, and the rename page explains how to move a SQLite-only 0.42 library.

## [0.48.0] - 2026-12-26

### 升级前先看：哪些会变

已经在用的，照常升级就行：旧包名、旧命令、旧的环境变量、原来的默认目录都照用，记忆库不用迁移。下面这几种，看一眼：

- **以前为 `memory_recall_dual` 设过 `WHALE_EMBED_PORT`、`WHALE_EMBED_MODEL` 的**：升级以后 `memory_search` 也会用上，把库里没封存的原文都发给那个本机服务去算，记忆目录里多一个 `meaning-vectors.v1.jsonl`。不想要，就别设。
- **用 `createApp` 嵌进自己宿主、又设了这两个变量的**：`memory_search` 回的是 Promise，要等它。
- **拿说明、报错、启动日志，或者 MCP 服务自报的名字整句比对的**：名字换成 then-later 了，改成认错误码。
- **`THEN_LATER_DATA_DIR` 和 `WHALE_DATA_DIR` 都设了、又不是同一个地方的**：程序会停下，什么都不读、不写，去掉一个就好。
- English: upgrade as usual. The old package names, commands, environment variables and default directory all keep working, and nothing has to be migrated. Check four cases. If you set `WHALE_EMBED_PORT` and `WHALE_EMBED_MODEL` for `memory_recall_dual`, `memory_search` now uses them too: the text of every record that is not sealed goes to that local service, and `meaning-vectors.v1.jsonl` appears in the memory directory. If you also embed `createApp` in your own host, `memory_search` then returns a Promise. If you compare help, messages, startup logs or the reported server name word for word, they now say then-later; use error codes instead. If `THEN_LATER_DATA_DIR` and `WHALE_DATA_DIR` are both set and point to different places, programs stop without reading or writing anything until you remove one.

### Changed — 改名叫 then-later

这个库以前叫 whale-memory，0.47.0 和更早的各节是那时写的，名字照旧。*then* 是当时的原话，*later* 是后来的看法。**已经在用的什么都不用做，照常升级**；想换成新名字，看[改名说明](docs/renamed-zh.md)。

- **包**：`whale-memory-core` 改叫 `then-later`，`whale-memory-mcp` 改叫 `then-later-mcp`。两个旧包每个新版本都接着发，里面只剩一层壳：以前的每个入口、每个导出名都还在，拿到的就是 then-later 里的同一个东西。
- **命令**：`then-later`、`then-later-mcp`、`then-later-serve`、`then-later-demo`。以前的四个由旧包带着。主命令多收一个 `demo`，试一下只要 `npx -y then-later demo`。
- **环境变量**：开头的 `WHALE_` 改成 `THEN_LATER_`，旧的一直认；两个都设了，认新的。只有数据目录特别：两个都设了、又不是同一个地方，程序会停下来请人去掉一个，什么都不读、不写。
- **默认目录**：没说放哪儿的，新装的用 `~/.then-later/data`，已经有 `~/.whale-memory/data` 的接着用它。不搬、不拷、不删。
- **按路径用的**：仓库里 `packages/core/bin`、`adapters/mcp`、`adapters/python` 下以前的文件名都留着，转到新的；Python 的旧类名就是新类。
- **会看到不一样的**：说明、报错、启动日志里写的是新名字，MCP 服务自报的也是 `then-later`。拿这些字整句比对的程序要改，认错误码的不用。
- **没改的**：磁盘上的文件、备份包的格式。新版本打的备份以前的版本导得进，反过来也行。书桌 `whale-desk` 和 `whale-drafts`、`whale-emotion-intake` 两个小包这次不改名。
- English: whale-memory is now called then-later. If you already use it, there is nothing to do: `whale-memory-core` and `whale-memory-mcp` are still published with every version and hand everything to `then-later` and `then-later-mcp`, the old commands and file paths still run, `WHALE_*` variables still count, and an existing `~/.whale-memory/data` stays in use. New installs use `~/.then-later/data`. If `THEN_LATER_DATA_DIR` and `WHALE_DATA_DIR` are both set and point to different places, programs stop without reading or writing anything and ask you to remove one. Help, messages and the name the MCP server reports have changed, so do not compare them word for word; error codes are the same. Files on disk and backup packages keep their format, and versions before and after the rename can read each other's backups. To move to the new name, see [what changed](docs/en/renamed.md).

### Added — 查以前的对话，也可以按意思找（实验层，要自己开一个算向量的服务）

- 以前 `searchMemory` 只按字面找，换了说法、一个字都没对上的，找不到或者排不上来。现在本机开着一个算向量的服务（Ollama、llama-server 这类），就可以让字面、意思各占一半来排先后。**不接的，输出跟以前逐字节一样。**
- 先跑 `refreshVectors(dir, { embed, embedKind })`，把库里的算好；再把问句的向量一起交给 `searchMemory(dir, question, { allows, vector, embedKind })`。返回里多一个 `vectors`，说用没用上、为什么、差几段；用上了，每组多一个 `similarity`，是最像问句的那一段的余弦，结尾说明也改成「按字面和意思找到」。例子见 [README](README.md#查过去的对话)。
- **MCP 和本机 HTTP 服务不用写代码**：启动前设好 `THEN_LATER_EMBED_PORT`、`THEN_LATER_EMBED_MODEL` 两个环境变量（以前的 `WHALE_` 开头的也认），`memory_search` 就自己补、自己用。查之前最多补 32 段，剩下的在后台接着补；服务不通，这一问最多多等 2 秒，照字面答，一分钟以后再去问。结果里多一个 `vectors`，说用没用上。见[也按意思找](adapters/mcp/README.md#也按意思找)。
- **会变的地方**：以前为 `memory_recall_dual` 设过这两个变量的，升级以后 `memory_search` 也会用上：把库里没封存的原文都发给那个本机服务去算，记忆目录里多一个 `meaning-vectors.v1.jsonl`。不想要，就别设。用 `createApp` 嵌进自己宿主的，设了这两个变量，`memory_search` 回的就是 Promise。
- **会多写一个文件**：记忆目录里的 `meaning-vectors.v1.jsonl`。用 bge-m3 时一段约 1.5 KB，一万条短记录约 17 MB。没有原文，但能反推出大概的意思。备份不带，删了能重算；撤回一条经历时，它的那几行一起删。你自己放在记忆目录里的文件照旧不动、照旧进备份，叫 `vectors.jsonl` 的也一样。
- **`embed` 会拿到库里全部没封存的原文**，每个会话的都在内。接外面的服务，就等于把它们发出去。
- **头一回用一个模型，先考它认不认得中文、英文**：每种十对意思一样、用字不同的短句，二十次里中不到十次，就是不认得，那种话的问句照字面排。`vectors` 的原因写 `language`，`refreshVectors` 返回的 `languages` 也写着。起因是只懂英文的 all-MiniLM-L6-v2 接上中文的库，四批中文题全都更差，找齐的少 5.6～20.3 个百分点，却不报错。只拦得住完全不认得的；也只看问句是哪种话，库是中文、问句全是英文的，只懂英文的模型照样会用上。
- 实测（bge-m3，不调大模型）：
  - 一套新编的虚构题，中英各六个人、204 道有依据的，前 8 条找齐全部依据的从 60.8% 到 77.9%。这是轮流留一个人出来考的数，多 17.2 点，95% 区间 10.3～24.0。好处多在问句跟原话用字重得少的题上。
  - 同一套题没公开的那一半，[考法先公布](https://github.com/firefly1office/lookingback-bench/blob/main/sealed/used.md)、只考一遍：从 67.2% 到 78.6%，多 11.4 点（6.7～16.1），中文 79.4% → 85.9%，英文 55.1% → 71.3%。单用向量不看字面的是 77.7%，跟它分不出高下。
  - [流年](https://github.com/zyssnhai/qi-liunian) 800 道，前五场找齐的从 599 到 627 题。按四个世界算，区间含 0，还说不准。
  - 另外三批都没变坏：`eval:v2` 290 → 296 题（共 302），pa-mem-bench 的一半 154 → 164 题（共 212），LoCoMo 后五段（英文）614 → 617 题（共 773）。
  - 换成 multilingual-e5-small，同样各占一半：上面那套题 60.8% → 71.6%，`eval:v2` 297 题，pa-mem-bench 166 题；一场对话逐句存的没好处，LoCoMo 614 → 594 题，流年 599 → 594 题。
  - 一万条短记录的库，连着问，查一问从 0.44 秒到 0.57 秒；写一条再问，从约 0.5 秒到约 1 秒。三万条的，连着问差不多，都在 2.7 秒上下；写一条再问，从约 2.7 秒到约 4.5 秒。算向量的时间另算。
  - 头一回接上，照字面答，整个库在后台补：一万条的，头一问多等 2 秒左右；三万条的，多等 3 秒左右，补的时候别的请求偶尔也要等上一秒多；要是同时还有别的程序每秒都在写，量到过近五秒。
- **管不到的**：
  - 该说「没有」的问题，接了也不会更常说「没有」。上面那套题里另有 84 道没有依据的，接之前、接之后都没有一道答得出「没有找到」。
  - 看得见的记录差一段没算，这一次就整个照字面排。
  - 一段太长、服务收不下的，减半再试，最短到 200 字，只拿开头去算：后半截的意思没算进去，按字面找照旧整段都看。有几段是这样的，`refreshVectors` 写在返回的 `truncated` 里；换了收得更长的服务，会自己重算。200 字也不收的，按意思找就一直用不上。连不上、超时、服务自己出错（回 5xx，又没说是太长）的，不截短。
  - 问句里没有一个词对得上时，还是「没有找到」，不看意思。
  - 同一个服务底下换了模型，名字没改的，下一问就认得出来：那一问照字面答，再下一问重算。几个程序接同一个目录的，模型的名字要写得一字不差，不然互相清掉、来回重算。
  - 0.47 和更早的版本不认识这个文件，用它们撤回的，那几行要等新版本下次 `refreshVectors`，或者用同一个 id 再撤一次才清。
  - 在 bge-m3 上考过，推荐用它。multilingual-e5-small：一条记一件事的，中英都找得更全；一场对话逐句存的，接了没好处。只懂英文的模型别接中文的记忆。别的没试过。
- English: `searchMemory` can now rank by wording and meaning together, half each, if you run an embedding service. Fill the vectors with `refreshVectors(dir, { embed, embedKind })`, then pass the question's vector to `searchMemory` as `vector` with the same `embedKind`. Without them the output is byte-identical to before. With the MCP server or the local HTTP service, setting `THEN_LATER_EMBED_PORT` and `THEN_LATER_EMBED_MODEL` is enough (the old names starting with `WHALE_` still count); `memory_search` does the rest. If you already set them for `memory_recall_dual`, `memory_search` starts using them after the upgrade. This writes `meaning-vectors.v1.jsonl` to the memory directory (about 17 MB for 10,000 short records with bge-m3); backups leave it out, and withdrawing an entry deletes its lines. `embed` receives the text of every record that is not sealed, so an outside service means sending it out. If any visible passage has no vector, that search falls back to wording, and `vectors` in the result says why. A passage too long for the service is cut in half and tried again, down to 200 characters, so its vector covers only the beginning; it is computed again once the service accepts more. The first time a model is used it is tested on short sentence pairs; questions in a language it does not know (Chinese or English) also go by wording. Measured with bge-m3: on a new fictional set (204 questions, half English) complete evidence in the top 8 went from 60.8% to 77.9%, and on the unpublished half of that set, run once under [rules published beforehand](https://github.com/firefly1office/lookingback-bench/blob/main/sealed/used.md), from 67.2% to 78.6% (ranking by vectors alone: 77.7%, no clear difference); it does not make "not found" more likely when the records hold no answer. With 10,000 short records a search took 0.57 s instead of 0.44 s, and about 1 s instead of 0.5 s right after a write; with 30,000, about 4.5 s instead of 2.7 s right after a write (time spent computing vectors not included). If several programs share one memory directory, spell the model name exactly the same in each. See the [README](README.en.md#search-past-conversations) and [Searching by meaning](docs/en/connect.md#searching-by-meaning).

### Fixed — 教程里的 `my-ai.mjs`：话太长，当场就说没记下

- 一句超过 2000 字的，以前先去问模型，等它答完才发现存不进去。现在打完就告诉你太长、没记下，不去问模型。命令照旧。
- English: the tutorial's `my-ai.mjs` now tells you right away when a message is over 2,000 characters and was not saved, instead of asking the model first.

## [0.47.0] - 2026-12-25

### 升级前先看：哪些会变

旧的记忆库直接能读，不用迁移。下面这些是升级以后可能要动手的，细节在后面各节。

- **定时跑恢复演练的**：以前一直退出 0，现在可能变成 1 或 2。那是早就坏了、以前没说。先别删旧备份，照报告点的文件和行号，到更早的备份里找。
- **定时备份的**：有坏了的地方，备份照样打好、退出 0，但这一轮一份旧的都不删，`warning` 里说是哪里、怎么办。一直不弄，旧备份会越攒越多。
- **拿 `memory_search` 的分数当门槛的**：问句里有汉字时，分数和先后都会变，要重新定；交出来的字也会多一些。
- **拿 `memory_recall` 查空那句 `note` 整句比对的**：原来那句后面多了半句，改成只比开头。
- **自己写脚本调两个迁移的 `rollback()` 的**：碰到备份不全、后来撤回过、后来又写过，现在抛错停下，一个文件都不动；以前照做，还回 `ok`。
- **导入时一直带 `--force true` 的**：清单动过的包现在也会收，看一眼回执里有没有 `manifestMismatch`。
- **后记、想起的迁移断在半路的**：用这个版本接着跑完，别换回旧版本去跑。0.46.0 和更早断的，先退回迁移前再跑，一条都不会多。
- **用 `tools/resign-storage.mjs` 的**：不认识的开关、多给的目录，现在报错、退出 2；指到备份包也会停下。
- English: existing stores open as they are, with no migration. Scheduled restore drills may start to exit with 1 or 2, because damage that used to pass is now reported: keep the older backups and look there first. When something is damaged, `backup` still exits with 0 but removes no older backup in that run and says so in `warning`. Re-tune fixed thresholds on `memory_search` scores for Chinese questions, and compare only the beginning of the `note` that `memory_recall` returns when it finds nothing. `rollback()` of the two migrations now throws and changes nothing when the backup is incomplete or something was withdrawn or written since. Finish an interrupted migration with this version, not with an older one. Scripts that always pass `--force true` to `import` now also accept a package whose manifest was edited: check `manifestMismatch` in the receipt. `tools/resign-storage.mjs` rejects unknown switches and extra directories with exit code 2.

### Changed — `memory_recall` 说清自己常常什么都不给，要回答以前的事请用 `memory_search`

- 两个工具都能查以前的事。`memory_recall` 是聊天时顺着想起用的，门槛高，库里有也常常不给；以前它的说明没提这一点，试过的 Claude Haiku 4.5 常常先叫它，查空了就答「没记过」，不再找。现在说明的头一句写明了，查空那句后面也多半句：「要查以前的事，再用 memory_search 找一遍。」
- 召回本身没变，`items` 跟以前一样。**拿 `note` 整句比对的要改**：原来那句没动，现在成了开头的一段。`compact` 档和 SQLite 库用不了 `memory_search`，说明和查空那句照旧。
- 把工具说明、`note` 原样交给自己模型的宿主：请把 `memory_search` 也交给它，不然这半句指的是一个它没有的工具。
- 拿命令行版 Claude 试过，每题一遍：Claude Haiku 4.5 在记录里有答案的 25 题上，答对从 5 题变成 17 题；该说没有的、说过别再提的 16 题，前后都对 15 题；花费多 27%。它还有三分之一的题先叫 `memory_recall`；找到的多了也会看错，有一题把「最后一个夜班」当成已经辞职。Claude Sonnet 5.6 本来就先叫 `memory_search`。别的模型和客户端没试。
- English: `memory_recall` is strict and often returns nothing even when the experience is stored. Its description now says so and points to `memory_search` for questions about earlier events, and the note on an empty result suggests searching again with `memory_search`. Recall results are unchanged. The old note text is now a prefix of the new one, so update any exact string comparison. Nothing changes in the `compact` profile or with a SQLite store, where `memory_search` is unavailable. In a small test with Claude Code as the client, Claude Haiku 4.5 answered 17 of 25 answerable questions correctly instead of 5.

### Changed — 中文 `memory_search` 另按单个的字算一份分，换个说法也可能找得到

- 以前中文只认连着两三个字一样的地方。问「小猫生病那回去哪看的」，记的是「猫不吃饭，抱去看了医生，说是病毒」，一处都对不上，就找不到。现在每个汉字再按单字算一份分，加进每组的总分；「的」「了」「那」这类虚字不算，「什么」「觉得」「知道」这类常用词先从问句里拿掉，也不算。原来一个词都没对上的一组，对上至少三个不同的字才放进来。
- 问句里没有汉字的，输出逐字节不变。该说没有的照旧说没有：整个库里哪一组都没对上原来的词，还是 `none`。上面那个例子，库里只有那一条时也还是没找到；另有一条跟问句连着两个字一样（比如「小猫的新窝到了」），它才交得出来。
- **会变的地方**：问句里有汉字时，`items[].score` 变大，名次也会变。**拿固定分数当门槛的要重新定**；分数只在同一次查询里比大小，换问句、换版本都不能比。靠单字放进来的组 `cover` 是 0。放进来的组变多，`partial` 更常见，交出的文字也变长：按会话存的平均长 5%（流年 800 题），一条一条存的长 16%（另一套虚构的题，141 题）。`limit` 设成 1、`maxChars` 又小（2,000）、库里有快到 2,000 字的长日记时，可能只说「找到了相关的记录，但都放不下」，一条都不交；把 `maxChars` 或者 `limit` 调大些再查。
- 一场很长的对话，多半的话都能沾上一两个字。最初的写法把这些话都算命中，先把字数占满，别的组就被挤了出去：拿流年的对话每 20 场并成一场来量，证据交全的从 545 题掉到 525 题。所以靠单字放进来的一组只算一条命中，就是对上的字最多的那条，其余的等各组命中的放完再补；同一个量法现在是 553 题。
- 实测（[流年](https://github.com/zyssnhai/qi-liunian)，800 道有证据的中文题，不调模型）：前五场找齐全部证据的 528 → 599 题，多 79、少 8；默认 10 组、16,000 字时，证据原话全部交出的 614 → 682 题。这套题是公开的，改的时候看过它的结果，只能当开发集的数。
- **管不到的**：只靠单字对上的，不够三个不同的字就找不到。繁体和简体写法不同的字对不上（「貓」和「猫」），字形一样的字照样对得上；虚字和常用词的表只收了简体，繁体的「這」「們」「過」「覺得」会当成有内容的字。只有单字对得上的，偶尔会排到有词对得上的前面。靠单字放进来的一条太长、整条放不下时，不截一段交出来，只计入「另有 N 组相关但没放下」。每 40 场并成一场（一场约 400 句）时，证据交全的从 435 掉到 428 题，是先后变了，还没解决。
- 排序这一步的耗时：一万条短记录、或者每条都上万字时，约是原来的 1.1 倍；一万条短记录、问句长到 500 字时，约 1.2 倍。
- English: queries without Chinese characters return byte-identical results. For queries that contain them, `items[].score` is larger and the order can change, so re-tune any fixed score threshold.

### Fixed — 坏掉的备份，恢复演练不再说「可恢复」

- 记忆目录里先坏了一个字节（比如坏盘），再打备份，以前 `restore-check` 照样说「可恢复」：校验和是照着坏的样子算的，对得上。等旧备份轮换掉，就找不回来了。现在演练按原始字节逐行看，说出是哪个文件、第几行：
  - 坏在经历、事件、日记、留言、抽屉、墓碑或 `memory.sqlite` 里，判「不可恢复」，退出 1；
  - 坏在审计、设置、事实卡、提示词追加段里，或者给了 `--data`、原目录里也一样坏的，说「可恢复，但要注意」，退出 2。
- 备份包的清单也带上自己的校验值（最后一项 `manifestSha256`，`version` 变成 2），包里不管哪个文件坏一个字节都看得出来：
  - 清单列着的文件坏了，判「不可恢复」，`import` 也不收；
  - 只有清单动过（打包时间坏了一个字、用编辑器存过），列着的文件都没坏，演练提醒、退出 2。`import` 先拦下来，在同一条命令后面加 `--force true` 才导，回执里写 `manifestMismatch: true`；脚本里一直带着 `--force true` 的会直接收，看一眼回执。包里有文件清单没列的，会点名，不带进来；没列的是经历、墓碑或封存日志，加了也不收。见[只有清单动过的备份](docs/storage-files-zh.md#只有清单动过的备份)。
- 原目录里本来就有读不成的坏行，以前给了 `--data` 就说「可恢复，且与原数据一致」、退出 0；现在多一句「要注意：正常读取」、退出 2，因为读的时候那几行是跳过的。封存日志中间坏了一行的没改：给了 `--data` 还是说一致、退出 0，不过 `backup` 会提醒。
- 文件末尾断了半行的只提醒，退出 2：导入照样成功。以前不给 `--data`，经历和事件文件断了半行会说「不可恢复」；日记、留言断了，一声不吭。**别急着删那半行**：先看更早的备份里这个文件，那里更长，或者有这一行的整行，就是文件被截短了，从那一份找回来；都没有，才是写到一半断了电、没存成，删掉半行就好。墓碑断了半行，照旧判「不可恢复」。见[文件末尾断了半行](docs/storage-files-zh.md#文件末尾断了半行)。
- `backup` 打完也用同一套看一遍。以前日记坏了一个字节，每天的备份照常轮换，过了 `--keep` 那么多天，最后一份好的就没了，一声不吭。现在有坏的、或者末尾断了半行，备份照样打好、退出 0，回执的 `warning` 说是哪个文件、第几行、怎么办，这一轮一份旧的都不删。弄好以后接着轮换；**一直不弄，旧备份会越攒越多**，定时备份的留意一下 `warning`。
- 旧备份照样能用：0.46.0 和更早打的包能恢复、能导入，结论末尾多一句「清单本身没法核」，退出码不变。新版本打的包旧版本也能导入，拿 0.15.0、0.18.0、0.26.0、0.38.0、0.45.1 试过。
- 用 Node 22.5 以下打的包，以前换到 Node 24 上一演练、一导入，包里就多出 `memory.sqlite-shm`、`memory.sqlite-wal` 两个文件，从此再也导不进去。现在拷出来再核，不动备份包。已经成了这样的包没有坏：把这两个文件挪出去，就又能用了。
- **定时跑演练的**：以前一直退出 0，升级以后可能变成 1 或 2。那是早就坏了、以前没说。先别删旧备份，照 `checks` 里点的文件和行号，到更早的备份里找。
- **查不出的**：一个字节恰好变成了另一个合法的字；你自己放进记忆目录的文件。哪一份里都没有好的怎么办，见[打包之前就坏了的内容](docs/storage-files-zh.md#打包之前就坏了的内容)。
- English: `restore-check` now looks at the raw bytes of every line and names the file and the line. A backup of a memory directory that already contained damaged bytes used to pass; it is now reported as not restorable (exit code 1), or as restorable with something to note (exit code 2). See [Damage from before the backup](docs/en/storage-files.md#damage-from-before-the-backup). If a file ends with half a line, the drill only notes it with exit code 2, and the import still works. Do not delete that half line yet: first look at the same file in earlier backups. If it is longer there, or has the line in full, the file was cut short, so recover it from that backup; if neither, the line was never saved and can be deleted. See [A half-written last line](docs/en/storage-files.md#a-half-written-last-line). `backup` now does the same check after packing. If it finds something, the backup is still made with exit code 0, but `warning` says where and what to do, and no older backup is removed in that run; until you deal with it, older backups keep piling up. Older backups still restore, and older versions can import new packages. The package manifest now carries a checksum of its own. If only the manifest was changed and the files it lists are all intact, the drill says so with exit code 2; `import` stops, and accepts the package with `--force true`, unless the experiences, the tombstones or the seal log are missing from the manifest. A script that always passes `--force true` accepts it straight away: check `manifestMismatch` in the receipt. Checking a backup that holds a raw copy of `memory.sqlite` (made on Node older than 22.5) no longer leaves `memory.sqlite-shm` and `memory.sqlite-wal` inside the package, which used to make the package unusable; if that has already happened, move those two files out.

### Fixed — 后记、想起的迁移断在半路，再跑一次不多一份；回滚拿不准就停下

- `tools/migrate-later-events.mjs` 要先后换两个文件：先把后记写进 `later-events.jsonl`，再把经历行里的 `later` 去掉。以前正好断在两步中间（断电、进程被杀），再跑一次，同一条后记就成了两条。现在换文件之前先写好回执，再跑时认得出哪几条是自己写的。断了以后宿主接着写、撤回了别的经历、跑过另一个迁移，都不影响。
- `tools/migrate-recall-events.mjs` 断在同样的地方，以前再跑会停下来，要你自己判断该不该加 `--force`。现在认得出是上次自己补的，接着做完；输出多一项 `eventsMatched`，是上次已经补好的次数。别处来的想起记录，照旧停下来问。
- 两个迁移、连同 JSONL 迁 SQLite 的那个，都在每一步停过一次再跑：后记、想起、联想都正好一份。断了就用新版本接着跑完，别换回 0.46.0 去跑：它认不得新的回执，每条后记会变成两条。
- **0.46.0 和更早的版本迁移后记断在半路的**，先[退回迁移前](docs/archive/storage-events.md#想退回迁移前)，再用新版本跑一次，一条都不会多。它停下不让退的，就直接再跑：那时没有留下说得清的回执，认不出上次写的是哪几条，那几条会各留两份（宁可多一份，不吞掉一条）。输出里多了 `unsure`、`warning` 两项，点名是哪几条、多了几份，看过以后自己删。
- **两个迁移的 `rollback()` 动手前先看，碰到下面三样就停下报错，一个文件都不动**，这时直接再跑一次迁移就好，见[想退回迁移前](docs/archive/storage-events.md#想退回迁移前)：
  - 备份不全。以前会把好好的目录换成半截的。
  - 后来撤回过，或者撤回记录读不全。以前会把撤回过的原文带回来。这一条没有开关能绕过去。
  - 后来又写过。以前新写的那几条被挪开、读不到，它只回 `ok`。真要退回去，加 `force: true`，返回值的 `onlyInMoved` 和 `warning` 会说各有几条、在哪个文件里。
- 迁移和回滚现在等备份和新文件真的写到盘上了才换文件，改完名再等目录写到盘上。以前正好停电的话，换上去的可能是一个空文件，`backups/` 里那份也可能是空的。只核了先后，没有真断过电来试；Windows 不让单独等目录。为此 `whale-memory-core/file-lock` 多导出一个 `fsyncDir(dir)`。
- 后记迁移的回执 `later-events-migration-receipt.json` 不再抄后记原文，只有 id、指纹和条数。以前写的那份里有原文，撤回经历碰不到它：迁移早就做完的，自己删掉就行。
- English: if `migrate-later-events` or `migrate-recall-events` is interrupted between replacing the event file and replacing the experiences file, running it again now finishes the job. Later notes are no longer doubled, and the recall migration no longer stops and asks for `--force`. Finish an interrupted run with this version, not with an older one. For a later-notes migration interrupted under 0.46.0 or earlier, roll back first, then run it again with this version; nothing is doubled. If the rollback refuses, just run it again: the old run left no usable receipt, so those notes are kept twice, and the output names them in `unsure`. `rollback()` now checks first and stops with an error, changing no file, when the backup is incomplete, when something was withdrawn since (or the withdrawal record cannot be read in full), or when something was written since. Only the last one can be overridden, with `force: true`; `onlyInMoved` in the result then says how many rows are left only in the `*.rolled-back-*` files. See [Going back to before the migration](docs/archive/en/storage-events.md#going-back-to-before-the-migration). The later-notes receipt no longer contains note text; receipts written by 0.46.0 and earlier do, and can be deleted once that migration is done. Both migrations and `rollback()` now flush the backup and the new file to disk before replacing anything, and the directory afterwards; the order is tested, a real power cut is not.

### Fixed — 撤回一条经历时，不再清掉别的经历只剩那里有的一次想起

- 撤回会顺手清掉以前断在半路留下的临时文件（`*.jsonl.tmp-*`），清之前先核对里面每一行现用文件里都有。以前只看有没有，不数份数：同一毫秒想起两次，是两行一模一样的；现用文件里只剩一行时也算「有」，留着两行的那份旧文件就被清掉，另一次再也找不回来。
- 现在连份数一起比，后记、想起次数、别的事件和经历行都一样。份数不够就留着，回执的 `leftoverCopies` 点名；有写入记录或可信的备份能证明是漏写的，才把那一行补回去，再用同一个 id 撤一次就清；没有就别补，见[动手之前先停掉谁](docs/erase-audit-zh.md#动手之前先停掉谁)。撤回掉的那条不拦。
- 会碰到的情形很少：迁移时有不拿写锁的旧版本在写，又恰好没能把它写的接回来（比如盘满）。以前已经清掉的，找不回来了。
- English: withdrawing an experience also removes temporary files left by an interrupted rewrite, once every line in them is accounted for. Identical lines are now counted: two recalls in the same millisecond are two identical lines, and a file holding two while the live file holds one is kept and named in `leftoverCopies`. It used to be deleted, losing one recall of another experience. Put the missing row back only when a write log or a trusted backup confirms it, then withdraw again with the same id.

### Added — 搬家、恢复备份后报 `STORAGE_STALE`，装了包就能重签：`whale-memory resign-storage`

- 用 `sqlite` 后端的，`memory.sqlite` 复制或恢复到新地方以后，读库会报 `STORAGE_STALE`，要重签一次。以前这个脚本不在 npm 包里，得另外下载同版本的仓库才能跑。现在：`whale-memory resign-storage <记忆目录>` 只核对，加 `--write` 才重签。先停掉所有在用这个目录的程序。
- 怎么算对得上没变：库里和 JSONL 逐行一致才签，经历和事件不改；对不上就拒绝，退出 1，库原样。拒签了别急着重新迁移，只写进库里的东西会丢，见[重签被拒绝时](docs/storage-files-zh.md#重签被拒绝时)。拒签的原因后面多了一句英文。
- **指到备份包会停下**，退出 1，包里一个字节都不动。改了包里的库，整包就和清单对不上，再也导不进去；以前的 `tools/resign-storage.mjs --write` 照样签、照样回 `ok`，好好的包就废了。先 `import` 到新目录，再对新目录重签；恢复演练碰到 `STORAGE_STALE` 时的提示也改成这样说。
- 只核对的、拒签的，目录里不再多出 `memory.sqlite-shm`、`memory.sqlite-wal`：核的是拷到临时目录里的那份库，跑完就删。
- **开关写错会停下**：不认识的开关、`--write=true`、多给了一个目录，现在都报错、退出 2，什么都不做。以前悄悄略过：`--wirte` 只核对一遍就回 `ok`，看着像签好了；给两个目录只签头一个。
- 仓库里的 `node tools/resign-storage.mjs <记忆目录> [--write]` 照样能用，做成时的输出和退出码不变。写脚本的可以 `import { resignStorage } from 'whale-memory-core/ops/resign-storage'`；仓库里原来的 `tools/lib/resign-storage.mjs` 搬到了 `packages/core/lib/ops/resign-storage.js`。体检、恢复演练的提示和文档都换成了新命令。
- English: `whale-memory resign-storage <memory-dir> [--write]` is now part of the npm package. Use it when a copied or restored `memory.sqlite` reports `STORAGE_STALE`; until now this needed a checkout of the repository. Without `--write` it only compares the database with the JSONL files, using a temporary copy, so it leaves no `-shm` or `-wal` file behind. Pointed at a backup package it stops with exit code 1 and changes nothing: re-signing inside a package used to report `ok` and leave a package that could no longer be imported. Import the package into a new directory first, then re-sign that directory. An unknown switch, `--write=true` or a second directory now stops with exit code 2 before anything is done; they used to be ignored. `node tools/resign-storage.mjs` still works. See [Moving](docs/en/storage-files.md#moving).

### Docs — 许可写清楚：记忆库是 MIT，书桌是 AGPL-3.0-only

- 中英首页多一节「许可证」，照你用的部分查；第三方声明和致谢页里说得不准的几句改了。许可本身都没变。
- English: both READMEs now have a Licenses section that lists the license of each part. No license has changed.

### Added — 从一个空文件夹开始的教程，和随包带着的小客户端

- [教程](docs/tutorial.md)整页重写，英文版一起换了。以前要先用 git 下载整个仓库；Windows 的 PowerShell 不改设置，`npm`、`npx` 一打就报「禁止运行脚本」；只装包的那条路，断网时每条命令要干等一两分钟。现在从空文件夹开始，只要 Node：告诉它一件事，关掉，再打开，它还记得；添一句今天的看法；说错了就收起来；打个备份，演习一次搬家；换成自己的模型。装好以后不用联网，每一步都写了应该看到什么、不对怎么办。以前逐条讲的那些命令，用 `node my-ai.mjs --help` 看。
- `whale-memory-core` 的包里多了 `examples/`：一个文件的终端聊天程序，中文是 `my-ai.mjs`，英文是 `my-ai.en.mjs`，带一条谁都能跑的测试。拷出来就能用：`cp node_modules/whale-memory-core/examples/my-ai.mjs .`。默认用自带的假模型，不联网；设三个环境变量，就接上兼容 OpenAI 接口的模型；别的接口，重写一个函数。接 Python 程序、直接用记忆库的写法，见[例子说明](examples/my-own-ai/README.md)。库本身的代码没动。
- [CONTRIBUTING](CONTRIBUTING.md) 多了几行给第一次来的人：接口说明在哪，例子是什么许可，第一次提交怎么做。
- **没核过的**：接 Ollama 那一节是拿本机的假服务试的，没有接过真模型；macOS、Linux 的命令没有在真机上从头走过。
- English: the [tutorial](docs/en/tutorial.md) now starts from an empty folder and needs only Node. Tell a small chat program something, close it, and it still remembers the next day; add a later thought, hide a line you got wrong, make a backup, practise moving it to another folder, and put in your own model. After the install it works offline. The program now ships inside `whale-memory-core` as `examples/my-ai.en.mjs` (Chinese: `examples/my-ai.mjs`), one file with a test anyone can run; the library itself has not changed. [examples/my-own-ai](examples/my-own-ai/README.md#english) shows how to plug in a model written in Python and how to use the library directly. The Ollama section was tried against a local stand-in, not a real model, and the macOS and Linux commands have not been walked through on real machines.

## [0.46.0] - 2026-12-25

### 升级前先看：哪些用法会变

旧的记忆库直接能读，不用迁移。下面这些是升级以后可能要动手的，细节在后面各节。

- **定时备份、脚本里的命令**：不认识的开关、漏了值、同一个开关前后写得不一样，现在都报错、什么都不做。备份和恢复演练的 `--json`、后记和想起迁移的 `--dry-run` 都不带值，带值就停。升级后把定时任务手动跑一次，看退出码是不是 0。`ok: false` 的退出码要看命令。`restore-check` 报库过期（`STORAGE_STALE`）退出 2，判「不可恢复」退出 1。`whale-memory cli` 后面的命令名漏写或拼错、提示词保存或回退失败，现在退出 1，以前是 0。不带 `cli` 的外层命令没变：什么都不写打印帮助、退出 0，拼错退出 2。
- **是非开关**：记忆命令里（如 `seal`）`--dry-run`、`--sealed` 单写一个就算 `true`，值只收 `true`、`false`。清库例外：`purge --yes true` 要写全，单写 `--yes` 报错。MCP 和本机服务的开关要写明 `true` 或 `false`，不能重复。
- **调工具的客户端**：字段名、类型、必填项先核对再执行，多带了不认识的字段、把数字写成字符串会报错。MCP 的 `memory_read` 把 `null` 和 `{"limit":null}` 当没给，本机 HTTP 的同名接口两种都回 400。
- **Python 适配器**：数据目录给空串抛 `ValueError`，想用默认目录就别传。启动失败、超时、回执不对抛 `WhaleMemoryError`，异常里不带命令行和正文；业务上没做成的，照旧返回 `ok: false`。
- **撤回过经历的人**：要自己清的有三处：夜间整理的建议、SQLite 库里的旧字节、重签留下的库副本，各节都写了怎么清。撤回时断过电的，先停写、隔离整份目录，再用**同一个 id** 重撤，见[中断处理步骤](docs/erase-audit-zh.md#动手之前先停掉谁)。
- **每日备份脚本**：`tools/daily-backup.mjs` 现在按启动时的目录算路径，不许备份到数据根里面。以前可能在数据根下留过 `backups/daily/`，里面也许有配置和密钥，确认别处有好的备份以后再清。
- **用类型声明的**：撤回的回执按 `alreadyGone` 分成两种形状；`internals.EVENT_FILES` 是定义数组，文件名看 `EVENT_FILE_NAMES`；`MAX_VIA_SEEDS` 不再声明（代码里从来没有）。

### Added — 英文版「当时与后来」结构图

- `docs/assets/then-later.en.svg`，英文 README 改为链接这一张。来自 [@KartikTomary777](https://github.com/KartikTomary777)（[#16](https://github.com/firefly1office/whale-memory/pull/16)）。

### Docs — 中文长期对话评测集有了第一版

- [@zyssnhai](https://github.com/zyssnhai) 认领路线图 O3，做出了[栖 · 流年](https://github.com/zyssnhai/qi-liunian)：1,000 场虚构对话、1,000 道题，数据放在对方自己的仓库。路线图写进了它的进展、第一次对照的结果和局限；在这套题上，本库的排序比 BM25 略低。

### Added — 虚构排练与夜间整理

- [音乐会没有开，乐谱却改了](docs/continuity-zh.md)（[English](docs/en/continuity.md)）和[虚构样本](examples/samples/README.md)。用现有工具复现引文核对的边界。只增加文档与样本，未改运行逻辑。
- 续篇[再放一遍](docs/reappraisal-zh.md)（[English](docs/en/reappraisal.md)）讨论联想、白日梦与认知重评。[离线样本](examples/samples/replay/)演示引号外的一个「没」怎样改变整句话。

### Fixed — 夜间整理的建议不再把一句话截成半句

- `tools/nightly-consolidate.mjs` 的建议里，后记和原话只抄前 24 个字。「朋友想再听什么，我到今天还不知道」会变成「……我到…」，意思丢了；`--write` 写进 `consolidate-events.jsonl` 的只有这份摘要，没有别处可以补读。
- 现在放得下就一字不少（整段上限从 500 字放宽到 2000 字）；放不下只在句子之间断开，最后一句一定留着，写明略了多少字；一整句长到放不下就只报字数，不引半句。省略号不算一句说完：「我真的不……喜欢他」不会只剩「喜欢他」。中英文都照这个规矩。命令行打印的「看到的事实」一律给全文，`--json` 里引文核对的 `detail` 多了原文 `source`；原话、引文里带换行也冒充不了建议自己的行。
- 建议的 `id` 不变：以前写过的建议不会重写，文件里旧的半句还在。要换成整句，删掉 `consolidate-events.jsonl` 再跑一次 `--write`（撤销过的建议也会再提一次）。

### Fixed — 撤回一条经历时，夜间整理抄走的话也一起删

- 以前 `eraseExperience` 不管 `consolidate-events.jsonl`，撤回以后，建议里抄的原话还在盘上。现在涉及这条经历的建议整条删，回执多一个 `removed.consolidate`（没删到就不带）；导入备份时同样剔掉，撤回之前、之后打的都算。这个文件是算出来的，里面写坏的行不拦撤回，说不清抄了谁就一起删（`removed.consolidateBad`）；体检会报它有坏行。
- **谁受影响**：从 0.28.0（夜间整理第一次出现）到 0.45.1，在仓库里跑过 `tools/nightly-consolidate.mjs --write`，之后又撤回过经历的人。工具只在仓库里，不在 npm 包里；记不清跑没跑过，就看记忆目录（`self-experience.jsonl` 所在那一层）里有没有 `consolidate-events.jsonl`：没有，就没留下东西，不用管。旧版本每条最多抄 24 个字，引文最多 120 个字。
- **要自己清一次**：升级以后不会自动回头去清以前撤回的。撤回过经历的，把记忆目录里的 `consolidate-events.jsonl` 删掉，经历和后记不受影响，想要建议再跑一次 `--write`；或者用同一个 id 再撤一次（id 在 `tombstones.jsonl` 里），回执的 `cleaned` 是补清了几行。撤回前后打的备份包里也可能有这份文件，要不要留由你定；拿旧备份导回来时，新版本会按墓碑剔掉。
- 夜间整理在写盘、显示之前再核一遍：算完建议以后才被撤回或封存的经历，不会被抄进文件，也不会出现在屏幕上和 `--json` 里。撤回做到一半、删行没做完的，同样不提，另报 `retiredSkipped` 几条。看不看得见用的是平常读取的那一份规则，它读不了的时候（比如封存日志丢了）整理也停下。算的时候不占锁，不挡她写。
- 整理事件合不合格只剩一份判据：工具自己拒读的行，撤回、导入、体检也都当坏行处理。以前缺了时间、`ids` 是空的那种，撤回当成「跟这条无关」留下。
- 体检把 `consolidate-events.jsonl` 和它的锁归进「记录」和「运行中的临时文件」，不再列成认不出。

### Fixed — 用 `sqlite` 后端时，撤回的正文可能还留在库文件里

- 撤回回执是成功、接口也读不到了，可是用文本工具打开 `memory.sqlite`，有的还搜得到原文。原因：SQLite 平时写入会拆页、挪行，原地留下旧拷贝；撤回时才开的 `secure_delete` 只清这一次删掉的那份。实测 120 条普通长度的经历撤回 30 条，有 2 条留着。文档从 0.26.2 起写的「按原始字节搜不到」不成立。
- 现在撤回删完行会把整个库重写一遍（`VACUUM`）。一万条、10 MB 的库，撤回一条多花不到 0.1 秒。重写做不成（别的连接占着、磁盘满）时回执带 `storeResidue: true`，不装作清干净了。导入时从备份的库里剔除撤回过的经历，同样重写。
- **谁受影响**：0.45.1 及以前，记忆目录里有 `memory.sqlite`、又撤回过经历的人。只用默认的 `file` 后端（目录里没有这个文件）的不受影响。
- **要自己清一次**：升级以后随便撤回一条，或者拿撤回过的任何一个 id 再撤一次（id 在 `tombstones.jsonl` 里），整个库文件里撤回过的旧字节就清了，一次就够。撤回时断过电、进程被杀过的，看下一节，要用那一条的 id。以前打的备份包清不到。

### Fixed — 撤回中途被打断，留下的正文不再漏出来

- 撤回先写墓碑、再删行。中间断电或删除失败时，平常的读取已经看不到这条，可是默认的 `exportMemory(dir)` 仍把正文和后记导出来，只多一个 `retired: true`。现在和别的读取一样，不导。
- 撤回要整份重写经历文件，换名之前被杀掉，记忆目录里会留下 `self-experience.jsonl.tmp-*`，里面是当时的全部正文。以前没有人清它；现在下一次撤回会清掉（只清库自己起的名字，而且里面每一行都在现用文件里、或者是撤回过的才清）。有对不上的行、读不出来、被别的程序占着时不清，回执的 `leftoverCopies` 点它的名。列目录失败时撤回仍成功，`uncheckedDirectory` 指明没核清的目录，`warning` 提醒用同一个 id 再撤一次。 If listing fails, withdrawal still succeeds. The receipt names the unchecked directory and asks you to retry with the same id.
- 主文件删完、`memory.sqlite` 还没删的时候断了，再撤同一个 id，以前看见主文件里没有就回成功，库里的正文和后记都还在。现在重撤按墓碑记的 id 把事件文件和库里剩下的再删一遍，删了几行写在 `cleaned` 和 `removed` 里，审计多一条 `erase-resumed`。库里那一行和墓碑对不上时不删，报 `ERASE_RETIRED_UNVERIFIED`。测试在每一次改动磁盘之后各断一次，重撤以后整个目录都搜不到原文。
- 删行失败要放回原样的时候，以前先前那步读不出原文会当成「本来没有这个文件」，结果把别的经历的后记文件删掉。现在读不出来就停。放回去的是原来的字节，不经过转码。
- 撤回期间有不拿写锁的进程（旧版本）改了文件，报 `CONCURRENT_WRITE` 停下，不盖掉它写的。核对完到换上新文件之间还有一瞬间，这时它写的一行仍可能丢，所以撤回之前先停掉旧版本和自己写的脚本；断在半路的，先停写，整个目录连 `*.tmp-*` 一起隔离另存。临时文件可能仍含后来撤回的正文，只补核实过的漏写，见[中断处理步骤](docs/erase-audit-zh.md#动手之前先停掉谁)。 [Interrupted withdrawal](docs/en/storage-files.md#interrupted-withdrawal) — keep saved temporary files isolated and recover only confirmed missed writes.
- 恢复备份断在半路、记忆目录暂时不在的时候撤回，以前回「没有这条」，不留墓碑；目录接回来以后，这条又看得见了。现在写入和撤回都停下（`WRITE_IMPORT_INTERRUPTED`、`ERASE_IMPORT_INTERRUPTED`），重跑导入后再试。旧宿主已另建同名目录时，先另存并移开它，恢复不会再把它当作装好的库。 Writes and withdrawals stop during an interrupted swap. Save any recreated target separately and move it aside before retrying the import.
- 旧内容还有别的名字指着（硬链接，比如有的快照工具）时，撤回只换掉记忆目录里的这一个名字。回执多一个 `hardLinked`，说是哪个文件；那一份不去找，也不删。
- **谁受影响**：撤回的时候断过电、进程被杀过，或者撤回报过错的人。升级后按[中断处理步骤](docs/erase-audit-zh.md#动手之前先停掉谁)用同一个 id 重撤，体检通过再恢复写入。被拒绝时照[擦除与审计](docs/erase-audit-zh.md)里「失败时会怎样」处理。

### Fixed — 重签过的库，撤回以后正文不再留在隐藏的副本里

- `resign-storage --write` 动手前会在记忆目录里留一份整库副本 `.memory.sqlite.resign-backup-*`，以前做完不删，也不说。之后撤回一条经历，回执是成功，正文却还在这份副本里；再打备份、恢复到别处，它也跟着走。
- 现在重签成功、重新打开新库核过读得通，就把这次的副本删掉。没做成才留着，报错里写明文件名，并说明里面有完整正文。
- 撤回的回执：目录里有撤回管不到、又有完整正文的旧副本（`.memory.sqlite.resign-backup-*`、`*.rolled-back-*`）时，多一个 `leftoverCopies` 列出文件名；没有就不带。体检在结尾提醒一句，不算没通过。
- 体检的「文件分类」认得 `.memory.sqlite.resign-backup-*` 和补写封存日志留下的 `seal-events.jsonl.backup-*`，归进「记录」，不再列成认不出。
- **谁受影响**：用 `sqlite` 后端、在 0.43.0 到 0.45.1 之间跑过 `resign-storage --write` 的人（搬家、恢复备份以后按文档会跑它）。这个工具只在仓库里，不在 npm 包里。
- **要自己清一次**：旧版本留下的副本不会自动删。跑一次体检，看结尾的提醒；确认库读得通以后，把点名的文件手动删掉，撤回过经历的更要删。之前打的备份包里也可能有。
- **会变的地方**：重签成功的输出从 `{ ok, write, backup }` 变成 `{ ok, write }`，不再有副本路径；撤回回执、体检 `notices` 可能多一项；目录里有这两种副本的，体检「文件分类」从认不出变成记录。

### Fixed — 回滚迁移，不再弄丢迁移之后写下的东西

- 两个迁移工具（`migrate-later-events`、`migrate-recall-events`）的 `rollback()` 以前直接拿旧备份盖掉现在的经历文件；迁移前就有事件文件的，事件文件也一样盖掉。迁移之后新写的经历和后记，整个数据目录里一份都不剩，返回的还是 `ok: true`。
- 现在换上备份之前，现在的经历文件和事件文件都留在旁边，名字是 `*.rolled-back-<时间>`。哪一步做不成（比如磁盘满、文件被占着），已经换的那份也放回去，两份要么都换、要么都不换；连放回去都做不成时报错，写明现在的文件在旁边叫什么。回滚拿整库写锁。
- 返回值多了 `movedExperiencesTo`，`movedTo` 在「迁移前就有事件文件」时也会给，写明挪到了哪。现在的文件和备份一模一样时不用挪，是空串，所以重复回滚不会越攒越多。
- 回滚以后读到的内容和以前一样，是迁移前那份；新写的不会自动并回去，要不要补由你定。
- 挪开的经历文件里有完整正文，撤回碰不到：体检会提醒，撤回回执的 `leftoverCopies` 会点名，用不着了手动删。
- 回滚没有命令行入口，只有自己调 `rollback()` 的人会碰到。以前已经被盖掉的找不回来，只能看迁移之后打过的备份。
- **会变的地方**：`rollback()` 的返回值多字段；回滚以后记忆目录里多出 `self-experience.jsonl.rolled-back-*`；有别的进程在写时，回滚会等写锁，等不到就报错。

### Fixed — 迁移跑着的时候写下的经历，不再被旧快照盖掉

- `tools/migrate-recall-events.mjs` 以前先把经历文件整份读进来，过一会儿再整份写回去，中间不拿锁、不核对。这段时间里宿主写下的经历和想起记录会被盖掉，回执照样是 `ok: true`。
- 现在从读到写回都拿着整库写锁，库的写者要等它做完；换文件之前再核一遍，发现被别的进程改过（比如不拿锁的旧版本），就停下，回 `ok: false`、`code: 'CONCURRENT_WRITE'`，新写的不动，已经写了一半的事件文件放回原样。停掉写入再跑一次就行。
- `tools/migrate-later-events.mjs` 本来就会核对，但只拿事件文件的锁，核对和换文件之间还有一小段空当。现在也拿整库写锁。
- 核完到换上去还有一瞬间，不拿锁的旧版本这时追加的字，现在接到新文件后面。管不住的情形：它在这一瞬间把整个文件重写一遍；建不了硬链接（exFAT、部分网络盘，或者系统不让建），只能改用复制，工具会在屏幕上说一声；迁移校验失败要放回原样、或者回滚的时候它还在写。所以**迁移和回滚之前先停掉旧版本和自己写的脚本**。
- 新文件换上去以后，旧的那份被别的程序占着、删不掉（Windows 上杀毒软件扫一下就会这样），迁移算做成了，回执的 `leftover` 写明是哪个文件，不用重跑。
- 迁移断在半路（断电、进程被杀）：先停写，整个目录连 `*.tmp-*` 一起另存，再重跑、核对。换文件那一刻别的程序刚写的一行，可能只在 `*.tmp-*` 里。
- 文件里有不是 UTF-8 的字节时，两个迁移都停下报错，以前会把坏字节换成 `�` 写回去。
- 两个迁移工具认 `--data <目录>` 和 `--data=<目录>` 两种写法。以前只认等号，写成空格就悄悄改用当前目录，改到另一个库上。不认识、漏了值、两次写得不一样的开关一律报错，退出码 2，什么都不做；单写 `--dry-run` 和默认一样只看不写，`--dry-run true` 或 `--dry-run=true` 会报错退出 2。`--help` 打印用法。
- 经历文件读不出来（权限、坏盘）时，想起迁移以前当成空库，报「成功、0 条」；现在报错。文件真的不存在，照旧当空库。
- 正常的迁移，结果和以前一样。谁受影响：升级到 0.5.0 以后、没停宿主就跑过想起迁移的人；盖掉的那条在盘上多半已经没有了，可以翻一下 `backups/` 里同一时刻的备份。
- **会变的地方**：别的进程正在写时，迁移会等写锁，等不到就报错；遇到同时写会回 `ok: false`。

### Fixed — 备份命令看帮助、写错开关，不再真打一份、真删旧的

- 以前 `whale-memory backup --help`、`--dry-run` 都照常备份，超过 `--keep` 的旧包照删，退出码 0。现在 `--help` 只打印用法；不认识、漏了值、两次写得不一样的开关一律报错，退出码 1，什么都不做。`restore-check` 同样。
- 备份没有预览。`--keep` 拼错以前会按默认的 7 份轮换，现在报错。
- `backup` 和 `restore-check` 本来就输出 JSON。可以单写 `--json`，写成 `--json true` 或 `--json=true` 都会报错退出 1。
- **会变的地方**：定时任务里带着别的多余开关（比如 `--quiet`）的，升级后不会备份，报错会说去掉哪一个。升级后先手动跑一次，看退出码是不是 0。

### Fixed — 经历主文件丢了，备份和恢复演练不再说「好」

- `self-experience.jsonl` 不见了、后记、想起、封存这些指着经历的事件还在时，体检一直判红，`backup` 却照报 `ok: true`，`restore-check` 说「可恢复」、退出 0。每晚自动备份的人，几天以后最后一份还有经历的备份就被 `--keep` 轮换删掉了，一路没有一个提醒。
- 现在三样用同一条判断。`backup` 照样打包，回执多一个 `warning`，这一轮**不删任何旧备份**；`restore-check` 的「恢复后能读」不通过，结论「不可恢复」，退出 1。
- 怎么算丢：一条经历都没有（主文件不见了，或者是空的），却有事件指着没撤回过的经历。带 `expId` 的事实算，只建过章节的新目录不算，经历只写在 `memory.sqlite` 里的不算。
- 主文件丢了以后宿主又写了新的，里面又有了经历，体检和恢复演练就看不出来；备份的轮换看得出来：删一份旧备份之前逐条核对，旧包里每条没撤回的经历，新包里都得读得出、正文相同。追加后记不影响轮换。哪边的经历有坏编码或坏行都不删旧包。封存日志也要接得上，原先封着的仍要封着，后来解封或撤回的除外。缺失、分叉或核不清就留着旧包，回执带 `warning`。 Rotation keeps the older backup and warns if an experience row in either package is invalid, original content is lost without a withdrawal, seal history breaks or a sealed experience becomes visible without a later unseal.
- 轮换在包内只读核对 SQLite 快照，不再把可能含有已撤回正文的整库复制到临时目录。 Backup rotation checks SQLite snapshots in place, without leaving temporary copies of withdrawn text.
- 经历和封存都核得上的目录、还没写过经历的新目录，输出和以前一样。
- **会变的地方**：这种坏目录打出的包，`restore-check` 的退出码从 0 变成 1；`backup` 的回执多 `warning`，旧备份会越攒越多，直到主文件找回来。经历主文件是符号链接的（备份本来就不打包链接指向的内容），也会看到这个提醒。

### Fixed — 事实卡文件里改坏的一行，不再被下一次保存删掉

- `fact-cards.jsonl` 是给人手改的。以前里面有一行少了个逗号、键名打错，下一次 `saveFacts` 存任何别的事实，都会把那一行从文件里删掉，回执上看不出来。
- 现在看不懂的行（有坏字节、解不出 UTF-8 的也算）一个字节不变地留着，挪到文件开头；`saveFacts` 的回执多一个 `bad`，写明有几行（没有就不带）。改好以后，下次读就又算数。
- 以前已经被删掉的行找不回来，要从备份里拿。

### Fixed — MCP 的参数写错了，不再做成别的事

- 以前 MCP 只有 `memory_search` 自己核对参数。别的工具里，`sealed` 写成 `"false"`、或者漏了，本意解封结果封存；`peek` 写成 `"true"` 会用掉今天的醒来；`as_of` 拼错，查的是今天；想法给成对象，存成 `[object Object]`。回执都是成功。
- 现在和本机服务用同一份核对：类型不对、字段不认识、几选一写错，都回 `INVALID_ARGUMENTS`，说出是哪个字段、有哪些可用，什么都不做。只有 MCP 的 `memory_read` 这类调用把可选参数或整个参数对象的 `null` 当没给。`memory_search` 传 `{"query":"甲","limit":null}` 仍报 `SEARCH_ARG_INVALID`。`feeling`、`refs` 写成一串字照旧收。
- **会变的地方**：以前多带了不认识的字段、把数字写成字符串（`limit: "5"`）也能调通的客户端，现在会收到报错；`memory_seal` 不给 `sealed`，以前当封存，现在报错。

### Fixed — 开关拼错会报错，不再悄悄忽略

- 以前 `whale-memory-mcp --read-only true`、`-readonly true`、`readonly=true` 都照常启动，写工具还在。命令行里 `seal --dryRun true`、`revise --dry-run true` 看着像预览，其实真写了。现在不认识的开关一律报错，什么都不做，并列出认得的开关。
- 命令行按命令核对：开关得是这个命令自己的。`revise` 没有预览，给它 `--dry-run` 就报错。读命令和写命令一样。
- `--help` 现在打印帮助、退出码 0，不启动服务，也不建目录。命令行写成 `whale-memory cli --help` 或 `whale-memory write --help` 都行。帮助里补上了 `changed` 命令和几处漏写的开关。
- **会变的地方**：
  - 脚本里带着多余或拼错的开关，以前能跑，现在会报错：命令行退出码 1，MCP 退出码 2。照报错里列的名字改掉就好。
  - 命令行多出来的词也会报错，比如 `write --text 今天 下雨了` 没加引号（以前只存下「今天」），或者 `read exp_xxx` 少了 `--id`（以前 id 被忽略，列出的是最近几条）。
  - 开关后面漏了值，以前有的命令用不到它就不管，现在都报错。是非开关单写算 `true`，只有清库的 `--yes` 要写明 `true`。
  - 命令行同一个开关写两次，值一样照收，不一样就报错。MCP 和本机服务写两次一律报错，以前只认第一个。用 Docker 时注意：镜像已经带了 `--data /data`，后面别再写一次。

### Fixed — 不是 UTF-8 的请求，不再把乱码写成记忆

- Windows 命令行里直接发中文，常常是 GBK。以前本机服务和 MCP 按 UTF-8 硬解，坏字节变成「�」，JSON 仍然合法，乱码就当「当时」存下并回成功；当时写下的改不了，原话找不回来。
- 现在不是 UTF-8 就不收：HTTP 回 400，stdio 回解析错误，什么都不写。

### Fixed — `--data` 写了却是空的，不再悄悄换成默认目录

- 脚本里写 `--data "$DIR"` 而变量没设，以前会退回默认位置：`write` 写进当前目录下的另一个库还回成功，`purge` 把默认库列成要删的目标。现在 CLI、MCP、本机服务都报错退出。没写 `--data` 的照旧。

### Fixed — 正文里有 U+2028 时，MCP 写不进去、客户端一直等

- 从网页、PDF 复制来的文字里常有这种换行符，JSON 又不要求转义。以前 stdio 把它当成一行结束，一条 `memory_write` 被劈成两半：没写进去，那次调用的 id 也一直等不到回复。现在一行一条只认 `\n`；回复里这几个字符写成转义，解析出来不变。

### Fixed — 接了本机模型时，一次查询出错不再带走整个本机服务

- 设了 `WHALE_LOCAL_RECALL_PORT` 以后，`memory_recall_local`、`memory_recall_dual`、`memory_attention` 要等模型，本机服务以前没有等：对方收到空结果，模型没开或参数不对时，整个服务进程退出。现在等到结果再回，出错走和别的工具一样的错误回执。
- 自己调 `createApp().handle()` 的宿主：这三个工具返回 Promise，要 `await`；别的照旧同步返回。

### Fixed — Python HTTP 客户端不再把令牌和正文交给代理

- 电脑设了 `http_proxy` 之类的环境变量，或者在系统里开了代理，又没有把 `127.0.0.1` 排除掉时，`adapters/python/whale_memory_http.py` 会把发给本机服务的请求整个交给代理，里面有令牌和记忆正文。代理在别的机器上，内容就出了本机。现在总是直接连 `base_url`。
- 以前收到重定向会跟过去，把令牌原样带给下一个地址；写入还会变成一个没有正文的读请求，没写进去也不报错。服务本身从不重定向，现在收到 3xx 就抛 `WhaleMemoryHTTPError`，说明没有跟过去、请求没送到服务，`status` 是那个状态码。
- 设过代理的，建议换一个令牌：删掉令牌文件，重启服务会生成新的；用 `WHALE_SERVE_TOKEN` 的，换一个值。
- **会变的地方**：`base_url` 指着别的机器、要靠代理或重定向才连得上的，现在会报错。跨机器请走 SSH 隧道，或把 `base_url` 写成最终地址。

### Fixed — 仓库路径里有链接时，工具不再什么都不做就报成功

- 仓库经过符号链接或 Windows 目录联接进去时，`node tools/backup.mjs …` 一个字不输出、一份备份不打，退出码却是 0。恢复演练、体检、两个迁移工具、管理页、指标、星图、夜间整理和各个 `eval-*`、`render-*` 都一样。用计划任务每天跑备份的人，看到的是天天成功。
- 现在都会真的跑。判断「是不是直接运行」抽成一处 `tools/lib/is-main.mjs`，和 npm 包里三个命令的写法一致。`packages/core/prepack.mjs` 是同一种写法，一并改了。
- `tools/preflight.mjs` 原来按文件名结尾判断，经过换了名字的链接运行时同样什么都不扫就退出 0，也改了。
- 直接用真实路径运行的，输出和以前一样；npm 包里的 `whale-memory` 命令一直不受影响。
- **要不要做什么**：仓库路径里有链接的，去备份目录看一眼：里面要是空的，以前那些「成功」都没有打出备份。
- **会变的地方**：经过链接运行时，原来静默退出 0 的命令会开始真跑，该失败的会失败。

### Fixed — 模型抽事实时，编出来的引文不再被收下

- 以前 `judgeFacts` 有两处漏核：模型把消息编号写错（写成不存在的、大小写不对、没写），引文就完全不核；编号写对时也只核开头 12 个字，后半句可以是编的。
- 现在引文要整句能在原文里找到。编号写错时，拿引文去这批消息里找，找到就认那条（返回的 `ref`、`ts` 是那条的），找不到就丢；同一句话几个人都说过、模型又没写是谁，也丢。
- 空白、全角半角、引号写法、大小写、末尾的省略号和句号不算差别。紧贴字母的 `+`、`-`、`#` 是字的一部分：原文是 A+，引文写 A- 或者 A，都对不上。中间用省略号跳过一段、改了字的，算对不上。
- **会变的地方**：以前收下的事实，一部分现在会被丢掉。已经存进 `fact-cards.jsonl` 的不会回头再查。

### Fixed — 两个人各自的事实不再互相顶掉

- `extractFacts` 抽出来的事实，除了关系那类，`subject` 都是空的，只带 `personId`；`saveFacts` 以前不看 `personId`，于是乙说「我住在上海」，会把甲的「我住在成都」标成旧值，两个人的喜好也会并成一条。
- 现在 `subject` 空着而有 `personId` 时，按 `personId` 分人，这个字段也会写进 `fact-cards.jsonl`。写了 `subject` 的、两样都没有的，跟以前一样。
- 以前存下的卡没记是谁说的，分不出来：它们照旧让位给更新的同类事实，不管是谁说的。以前被错标成旧值的不会自己恢复，那个人再说一次就会有新的一条。
- **会变的地方**：只传 `personId` 的，同一件事几个人说过会存成几条，`renderFactsLine` 里一样的话只念一遍。渲染仍把空的 `subject` 写成「你」；库里有几个人的事实，`subject` 要自己填（文档补了这一句）。

### Fixed — 导出和清库，不再碰到不该碰的文件

- 自传、管理页、星图不能写到记忆目录里面，经过目录联接、或者那个文件其实是库文件的硬链接，也拦得住。以前后两种会把库文件盖掉。
- 记忆目录本身是个联接时，`purge` 以前只删掉联接，正文还在它指着的地方，回执却说删了。现在删的是目标里认得出的库文件，联接和你放在里面的别的文件留着；有不认识的形状就停下。删不掉、删完还有残留，都报错。以前这样清过库的，去原来的目标目录看一眼。

### Fixed — 日期、跨日和午夜

- 时间戳按本地日期显示，只写了日期的不挪动；按某一天回看，包含那天最后一毫秒。夏令时在午夜拨钟的地方，跨日醒来、「认识多少天」不再差一天。
- `daysAgo` 按本地日历数天数，不按 24 小时算；要算时长请用 `at`。
- 说不准的时间（比如「前阵子」）返回 `null`，这时别筛日期；「更早」截止到上个月初。

### Fixed — 写入和回看

- 文件末尾缺了换行，再写留言、提示词历史，不会接到上一行后面变成坏行。以前已经连坏的，补不回来。
- 章节改名以后，原来的名字和起点可以再用。
- 章节、引用找不到，本机服务回 400 `rejected`，说是哪一样没找到。
- 写经历时给了对象或数组这类写不成字的正文、想法、场景，报 `INVALID_INPUT`，不再存成 `[object Object]`。引文给一串字，等于 `{ text }`。
- 感觉词按半角逗号、全角逗号、顿号拆，写入和改主意一样；MCP 数组里的每一项原样留。
- 想象抽屉关着时，调它会说怎么打开，什么都不写。参数写错的调用不再用掉今天的醒来。

### Fixed — 召回和事实

- 带肤色、组合的表情不再搅乱关键词；渲染节选时不会从一个字中间截断。
- 金额、距离按完整的千分位和小数核对；人名后面不再多带一个「做」；「三十分钟」这类时长不当成金额。以前抽的预算卡建议看一眼，不会自动重算。
- 展示时遮号码：连续六位以上的数字，紧挨着字母、下划线或门牌也遮。
- 情绪记录按上海时间每天最多三次，换来源组合也算在内；采纳后仍要调 `recordMoment`。

### Fixed — 接入

- MCP 2025-03-26 版协议可以一次发一批请求；无状态 HTTP 每次发批都要带 `MCP-Protocol-Version: 2025-03-26`。
- Python：以减号开头的文字能原样传；令牌文件带 BOM 也能读。HTTP 写入要重试时，自己生成一个字符串当幂等键，重试用同一个键和同样的参数；给 `True` 每次都是新键。服务重启、键过期以后不保证去重。
- 稿本历史 `before: null` 从最新版翻起，收到 `nextBefore: null` 就到头了。
- 本机服务的体检回执多一个 `report.notices`（比如有撤回管不到的旧副本），不影响通过与否。

### Fixed — 离线工具

- `tools/check-seal-storage.mjs`：没有 SQLite 也核对封存日志；目录不对退出码 2，有坏行退出码 1。
- `tools/preflight.mjs` 认得带 BOM 的 UTF-16；解不出来、里面有空字符就退出码 1，以前当成没问题。没有 BOM 的先转成 UTF-8。
- 恢复到别处以后读库报 `STORAGE_STALE`，先从同版本的仓库根目录跑 `node tools/resign-storage.mjs <记忆目录的绝对路径> --write`（脚本不在 npm 包里，报错和文档现在写明了），逐行一样才会重签；拒签就停写保留原库，在[隔离副本上核对记录和六类事件](docs/storage-files-zh.md#重签被拒绝时)。`exportMemory` 读过期库仍会被拦，直接重迁又会丢掉只写进库的内容。

### Fixed — `whale-memory-core` 的 npm 包里补上 LICENSE

- 包的清单一直写着 MIT，许可证正文以前没有跟着打进去。

### Docs — 说明和实际对齐

- 逐条实跑了教程、连接、本机服务、事实键、夜间整理、向量、隔天翻读这些文档里的命令和示例，对不上的改了说明。参考宿主示例改成等异步召回做完再关管道。

### Added — Python 守灯人示例

- `examples/python-lighthouse/`：用 Python 标准库和仓库现成的命令行客户端，走一遍守灯人的故事。先写下当时的想法，过一会儿添一条后记；现在读，两句都在，翻回写下那一刻，只读到第一句。数据写在临时目录，跑完自己清掉。
- 这是项目收到的第一个外部贡献，来自 [@SHAHIDXAHMAD](https://github.com/SHAHIDXAHMAD)（[#15](https://github.com/firefly1office/whale-memory/pull/15)）。

### Added — `Dockerfile`

- 仓库根目录加了 `Dockerfile`：从源码直接运行 MCP 服务（stdio），只拷 `packages/core`，构建时不从网络装任何包。数据放在 `/data`（挂卷保留），以 `node` 用户运行。`docker build -t whale-memory .`，`docker run -i --rm -v whale-memory-data:/data whale-memory`。供 Glama 等目录做自动检查，也可以自己用。

### Added — 依据后来有更新：引用的那件又添了后记，读的时候看得出来

- 一条回想写下之后，它引用的经历（`then.refs`）又添了后记，以前读这条时没有任何提示。现在 `refsInfo` 对应的那一项带 `laterSince: { count, at, day }`，`renderTwoPart`、`renderBook` 和 `memory_search` 的文字里多一行「依据后来有更新」，写明添了几条、最近一条是哪天。`memory_search` 的记录、CLI 和 MCP 的 `read` 另给 `refsUpdated: [{ id, count, latest }]`。
- 只报事实：不判断那条后记有没有推翻什么，不改正文，不影响召回和排序。只看直接引用的那一层；想通、放下这类选择不算。
- 封存的经历不露它后来有没有更新；用 `asOf` 翻回那天时，那之后的后记不算。`memory_search` 只数它交得出去的后记。
- 没引用别的经历，或者引用的那件没有新后记，输出跟以前一样。`memory_search` 和 `renderHitsForContext` 先照旧把原文装完，这一行只用剩下的字数，不挤掉原文；放不下就不写，`memory_search` 的 `items` 里仍有 `refsUpdated`。中文 `memory_search` 附在组后面的记录排在它之后装，可能因此少一条。

### Changed — 逐句存的对话，`memory_search` 排序时看前后句和说话人

- 只影响没标 `then.state.episode`、看得出是对话的记录：`then.state.speaker` 是 `user`，或者正文写成「名字: 原话」（同一来源、同一会话里至少有两个这样的名字，各出现两次以上）。钟点（「10:30」「下午3:30」）、网址、盘符路径开头的不算。重复写的「标签: 内容」（例如多条「地点: …」「天气: …」）跟对话分不开，也会按对话算。
- 自己命中的句子，前后两句也命中就加分（紧挨着的 0.5、隔一句的 0.25，相隔不超过五分钟）；问句只点到一个人的名字时，这个人说的话分数乘 2。没命中的句子不会因此上榜。`items[].score` 是调整以后的分。
- 标了 `episode` 的会话、不带这种写法的普通经历，输出逐字节不变。看不见的记录（封存、撤回、`allows` 不放行）不加分，也不占前后句的位置。
- 实测（LoCoMo 英文 1–4 类 1,527 题，每句存一条、不标 `episode`，默认返回 10 组，不调模型）：证据原话全部交出的 859 → 1,035 题，多 196、丢 20。句子间隔是合成的（20 秒）。权重在前五段对话上选，后五段确认。中文对话没有现成的题，没量过；不带这种写法的中文普通经历 551 题，输出不变。
- 能标 `episode` 就标：同一批题按会话分组存，不靠这条改动就能交出 1,311 题的全部证据（英文默认字数）。

## [0.45.1] - 2026-12-22

### Security — 存进去的话带换行，不能再冒充库自己写的行

- 以前，别人一句带换行的话存成引文或正文以后，每次被想起，渲染出来的文字里会多出一行跟库写的一模一样的「【现在】」「- 现在时间：……」；在 `memory_search` 里能多出一条没发生过的记录，或者一句「这些是按字面找到的原文」让人以为记录到此为止。
- 现在原文从第二行起，每一行都往里缩。不去认「像不像库写的」，换个写法也绕不过去。没有换行的内容，输出逐字节不变；只有「我的书」有两处例外，写在下面那条里。
  - `renderTwoPart`（`injection.surface()`、`renderHitsForContext()`、CLI 和 MCP 的 `read` 都用它）、醒来块、`activeMemory` 递出的那段、`selfMemory.renderBlock`、`renderRecap`、`renderChanged`：缩两格。
  - `memory_search` 的 `text`：缩四格，库自己的行顶格或者缩两格。
  - `renderBook` / `memory_book`：空两个全角空格（Markdown 不认它是缩进，正文里写「### 日期」变不成标题）；引文每一行都带「> 」；只有一行、但以 `#`、`-`、`>`、方括号这类符号开头的正文、场景和引文，也空两格。正文里自己写的 Markdown 列表会因此变成普通文字行。话里像 HTML 标签的（`<h3>`），`<` 前面加一个反斜杠，不会渲染成标题。
- 人物卡、事实、开局短卡：各种换行符都压成一行（以前漏了 U+0085 等几种）。
- CLI 和 MCP 交出的 JSON 文字里，U+2028、U+2029、U+0085 写成 `\u2028` 这样的转义，解析出来一个字不变。书桌的 MCP（`packages/desk/mcp.mjs`）同样处理，随它下一版发。
- 召回和排序都不经过这里。`memory_search` 的缩进算在 `maxChars` 里，多行的长原文能放下的会少一点：LongMemEval-S 开发集 252 题，32,000 字预算下，证据轮次整条交出的 408 → 407（共 443），16,000 字下 383 → 383，交出的原文字数少 1.6%（实测，不调模型）。问答答对率没有重测。
- JSON 字段（`then.*`、`items[].records[].fields[].text`）仍是原文。库不判断内容，也不过滤指令，边界写在[上限与不保证](docs/limits.md)。

### Added — 端到端问答评测工具 `tools/eval-e2e.mjs`

- README「实测与边界」的问答数字、0.44.0 的 LoCoMo 第 5 类数字：按当时的作答、判卷脚本整理成工具进了仓库（`tools/eval-e2e.mjs`），提示原文在 `tools/e2e-prompts/`，按 sha256 核对。子命令 `materials`、`run`（含 `--dry-run`、断点续跑）、`verify`、`score`；接口地址、密钥、模型从环境变量读，真跑必须给单价，花费上限默认 3 美元，不认识的开关直接报错。用当时冻结的材料，作答、判卷请求跟当时的答卷逐条相同；从头建库时，主动查询那臂的材料只差经历 id 的随机后缀，作答请求因此跟当时不同。用当时的答卷重算出同样的数，说明见 [docs/reports/e2e-qa-zh.md](docs/reports/e2e-qa-zh.md)。只改评测工具和文档，不影响 npm 包。

### Added — 能登记到官方 MCP 目录

- `whale-memory-mcp` 的 `package.json` 加了 `mcpName`，仓库里加了登记文件 `packages/mcp/server.json`（不进 npm 包）。两处的名字和版本由测试钉在一起。还没有提交登记。

### Documentation

- 新增 `ROADMAP.md` 和 `ROADMAP.en.md`：公开正在证明的问题、证到哪一步、开放给别人接的问题、已经证明和走不通的路（负结果也写）。README 中英文都加了入口。
- 更正 `ROADMAP` 的 P1（中文附块）：原先误写「还没跑」，实际 2026-12-21 已经跑完，结论是说不清。补上结果、局限和更正说明。
- 新增报告 [中文附块有没有帮倒忙](docs/reports/later-mislink-zh.md)：量法、判据、分题型结果、附块分类和局限。结论是说不清：没判出有害，但「不该回忆」的题没能证明害处不超过 3 个百分点。同时更正 `ROADMAP`：附块分类是一个模型判的，原先误写成「一个人标的」。
- LongMemEval 会话级召回报告加上 `search`（`memory_search` 实际用的排序），并把全集、开发集、留出集分开列：它的英文配置是在开发集上选的，好不好以留出集为准。代价照实写在报告里。渲染器多一个可选的分组对照块，从两份分组结果 JSON 生成，并核对它们与全集同一份数据、题数相加正好是全集。

## [0.45.0] - 2026-12-21

### Added — 中文 `memory_search` 给每组挂「比这组晚、跟这组相连」的记录

- 中文 `searchMemory` 在原有结果装满以后，如果字数预算还有剩，给交出的每一组最多再挂两条比这组晚、并且跟这组相连的记录：`items[].after`（`id`、`when`、`via`、`linkedFrom`、`fields`），`text` 里放在该组后面，带一行说明（只是因为字词或引用才列在这里，不一定是同一件事）。没有附块的组没有 `after` 键。
- 相连有两种，都不看查询：字面相连（两条记录共有 df 不超过 K 的具体词元，按强、弱片段计数，K 默认 8）和引用相连（后一条的 `then.refs` 指向这组里的记录）。目标必须严格晚于这组交出的全部有时间的记录。
- 附块只用原有装填全部结束后剩下的预算，整条试放、放不下就跳过，不节选；去掉附块以后，输出跟没有这个功能时逐字节相同。`searchRows` 多一个内部选项 `later`，默认关；只有 `searchMemory` 的中文路径打开。英文不变。
- `searchMemory` 的中文路径把行上的 `then.refs`（只留字符串）交给 `searchRows`，只用来判相连，不渲染。`FUNCTION_CHARS` 从 `search-tokens.js` 导出（内容不变）。
- 这是实验层的新字段，评测前不要当作已验证的收益。

### Documentation

- 写明 `searchMemory` 返回的 `items` 跟 `text` 同序（按时间从旧到新），相关性名次在每项的 `rank`（1 最相关）；README、MCP 适配器说明和类型注释都补上了，推荐评测和自己拼提示时直接用 `text`。起因是第三方评测按 `items` 顺序取材料，把时间顺序当成了相关性顺序。

## [0.44.1] - 2026-12-20

### Fixed — 细节证据、想起计数、分页和写前检查

- `recallDetail` 附带最新后记时，先去掉「（想象）」或「(imagined)」标签及后文，再截取原文。标签前只有空白时不附这条后记。
- `recall({ mark: true })` 在同一把写锁里先核对全部基础命中。全量读取命中封存行时仍报 `EXPERIENCE_NOT_FOUND`，排在前面的行也不会先记一笔。同一次召回中，重复 id 只记一次，只有该 id 的首行显示这笔计数。
- `page` 续页时会核对重复 id 的游标跨距。封存、解封等操作使原位置对不上该 id 时，抛 `PAGE_CURSOR_UNKNOWN`，可从头翻页。
- `addExperienceChecked` 按记录时间取窗口里最近的 `maxCompare` 条，分数相同取时间更新的一条。时间也相同时仍取后写的那条。
- `recall` 的 `limit` 和 `recallForContext` 的 `max` 只接受非负安全整数。非法上限抛 `RangeError`，0 仍返回空数组。
- 更正 `iterate` 的类型注释和[规模与观测](docs/scale-zh.md)说明。同一经历文件追加时，已开始的遍历只交出原快照里的行，新增行留到下次读取。

## [0.44.0] - 2026-12-20

### Added — 召回评测可以量主动查询档：`--rankers search`

- `tools/eval-longmemeval.mjs`、`tools/eval-locomo.mjs`、`tools/eval-pa-mem-bench.mjs` 的 `--rankers` 多一个可选项 `search`：量主动查询档（`searchMemory` 背后的检索核心）在按预算装填之前的组名次，只含有分的组，按各工具现有的指标口径算召回。取行、筛行和投影跟 `searchMemory` 一样。不传 `--rankers` 时，跑哪几种、输出什么都跟以前一样。
- LongMemEval、LoCoMo：search 每题（每段对话）另建一份按会话分组的库（开 `isoDates`、`episode`），一个会话一组，按会话序号对回会话；literal、hybrid 用的库不变。LoCoMo 的第 5 类照旧单列。
- pa-mem-bench：事实不分组，search 跟 literal、hybrid 读同一份库；当日便签题跟 bm25 用同一份换过便签的语料。选了 search 时另报 bm25「只取正分」的诊断数（只留分数大于 0 的事实再截前 k），bm25 自己的结果不变。
- 报告生成器认得 search：LongMemEval 的各表改成按结果里的 `config.rankers` 列排序，已发报告的指标不变。这一条评测改动不影响 npm 包。

### Changed — `memory_search` 英文默认改成 top1whole 装法、32000 字

- `searchMemory` 和 MCP 工具 `memory_search` 在英文（`lang: 'en'`）下换了默认装法（top1whole）：先放各段对话里跟问题对上的记录，再用剩下的预算优先把最相关的那段对话补全，然后补其余对话里用户说的话；字数不够时仍会省略一部分。`maxChars` 默认 32000；中文仍使用 v2 装法、默认 16000。显式传的 `maxChars` 照旧生效；想要更短的结果，请显式传 `maxChars`。
- 依据：英文 LongMemEval 开发集上，新默认比原默认（16000 字）多答对 18 题（共 252 题）；按题重抽样，95% 区间 [9, 26.5]。这是开发集上的数，还没在留出的题上确认。
- 代价：英文默认交出的材料约翻倍，约 8000 token。中文不变，等中文端到端评测。

### Changed — 英文 `memory_search` 的结尾说明改为只依据记录作答

- 这些记录是唯一依据：问的事实、名字、数字或事件，记录里既没说、也推不出来，就说记录里没有，不要当成零或去猜；可以汇总、比较、计数、计算、组合记录里说的内容。英文 `memory_search` 的工具说明也同步更新。中文不变。
- 英文原文：These records were found by wording and are listed by time. They are the only evidence: if the question asks for a fact, name, number, or event that the records neither state nor let you work out from what they state, say the records do not contain it rather than assuming zero or guessing. You may summarize, compare, count, calculate, and combine what the records state.
- 这段说明计入 `maxChars`，比原来多约 310 个字符。同样的字数预算下，能放下的记录可能少一些。
- 依据：英文 LongMemEval 开发集上按预注册选中；在没参与选择的 LoCoMo 第 5 类（208 题，问题把别人的事安到某人头上）上，deepseek-flash 作答的正确率从 82.2% 升到 93.5%，按题重抽样 95% 区间 [+7.9, +14.2] 个百分点；第 1–4 类（223 题）85.4% 不变，区间 [−2.2, +2.2]。

### Fixed — MCP 的 `--lang zh-CN` 和 `WHALE_LANG=zh-CN` 现在用中文默认设置

- 以前 MCP 会把 `zh-CN` 等写法误当成英文。
- MCP 启动时依次取 `--lang`、`WHALE_LANG`、`LC_ALL`、`LANG`、系统语言里的第一个非空值。以 `zh` 开头按中文处理，以 `en` 开头按英文处理，不分大小写；其他值回落到英文。直接调用 MCP 工具处理函数时，配置里的 `lang` 缺失或无法识别则回落到中文。

## [0.43.1] - 2026-12-19

### Changed — `memory_search` 装填改成增量计算，MCP 的 `maxChars` 上限放回 64000

- 以前每试放一条记录，都要把整段结果重新排版再数字数，大库上越装越慢（20 组 × 400 条、64000 字一次约 6 秒）。现在每组记着已放记录的字数，试放只改一组，同样的库约 0.13 秒（本机测，不含读库）。
- 返回的内容逐字节不变：随机中英语料和各档参数下，跟改之前的完整返回相同。
- MCP 和本机服务的 `maxChars` 上限从 32000 放回 64000，默认仍是 16000。

### Fixed — 线索表的先后不再跟着系统语言变

线索表（`cueTable`）给一条经历挑线索、给查表结果排序时，同分的按固定的中文排序（拼音）定先后。以前没指定语言，用的是运行环境的默认语言：同一个库，在中文系统和英文系统上挑出的线索、排出的命中可能不一样。

- 中文系统（默认语言是中文）上结果不变。
- 其它语言的系统上，含汉字的库升级后线索可能变一次，之后在哪台机器上都一样。

## [0.43.0] - 2026-12-19

### Added — 主动查询档（实验层）：`searchMemory` 和 MCP 工具 `memory_search`

- 新的实验层入口：根入口导出 `searchMemory(dir, query, { allows, limit, maxChars, asOf, lang })`，MCP（只在 full 档，工具表最末）多一个只读工具 `memory_search`。按对话分组，从旧到新给出最相关的原文；MCP 只回 `{ ok, status, text }`。
- 只读「现在看得见、出处也都看得见」的经历：跟 `visibleEvents` 走同一份取行规则（封存按现在算、墓碑、出处），另外旧格式行、带旧别名的行、会话键不是字符串的行、没有可交付内容的行都不进，也不能当出处。别的经历的字段（反向引用、联想、章节、摘要）不交进去；整条想象或全空白的后记先去掉再编号。
- 会话范围：MCP 和本机服务上，带会话键的记录只有开了 `--owner true` 且是主人自己的会话才交。同一服务器上的其它读工具不按会话键过滤。
- 预算默认 16000 字，MCP 的 `maxChars` 最多 32000。
- 报错只用 `SEARCH_*` 几种代码，不带路径和原文；本机服务里 `SEARCH_ARG_INVALID` 回 400，`SEARCH_STORE_BUSY` 回 503，其它回 500。
- 检索核心按对话分组时把会话键也算进去：同一来源、同名 episode、不同会话分成两组。
- 旧入口不变：`visibleEvents`、`readLayers`、`readRecallLayers`、dual、active-memory 的结果、报错和宿主 `allows` 的调用顺序都跟以前一样；MCP 其它工具的名字、说明、schema 都没变。

细节、保证和不保证的，见 [MCP 适配器](adapters/mcp/README.md)。

### Changed — 统一身份 ①：一条经历是谁、封没封、撤回和导入怎么认（见 [contract-v1-zh.md](docs/contract-v1-zh.md) §3.2-5 / §3.4-2 / 第四节、[擦除与审计](docs/erase-audit-zh.md)）

以前几处代码各自判断「这个 id 是哪条经历的」，说法不一，旧数据里会出现封了的经历被放出来、事件挂错人的情况。现在只有一套判据（新模块 `lib/identity.js`）：当前 id 相同的行算一条经历；每条经历的旧 id（v1 行的 `formerId`，没有 id 的旧格式行按时间算出的 0.10 之前旧 id）分成三类：

- **强**：只有这一行用着，归这条经历；
- **弱**：几条经历共用、同一条的重复行各带一份，或者在墓碑里出现过，说不准归谁；
- **死**：恰好等于另一条经历的当前 id，或者墓碑记下它对这条本来就是死的，不归这条经历。

封存的规则是 **旧 id 只能挡，不能放**：只有当前 id 上的动作能放出一条经历；旧 id 上最后是封存就一直挡着，直到当前 id 上有更晚的动作。

升级后你可能看到下面几类变化：

**整库拒读**（默认读取抛 `EXPERIENCE_CORRUPT` / `TOMBSTONES_CORRUPT`，抢救开关照旧能跳过）：

- v1 行缺正文、缺合法 id，`formerId` 写了但不合法，`then.refs` 不是合法 id 组成的数组，`then` 是数组；
- 旧格式行的 `id` 是真值但不合法；
- 经历键里有空白、逗号、全角逗号或竖线；
- 墓碑行不合格，包括 `ambiguousIds`、`basis` 形状不对。

**多挡**（以前看得见、现在看不见）：

- 弱旧 id 上最后是封存的，所有用着它的经历一起挡；
- 撤回过、记录又回来的经历（retired）一律看不见，比如撤回到一半失败留下的行、手工恢复回来的行；
- 弱旧 id 上的后记、想起、未完、联想、事实默认不再出现（以前当无主事件列出）；
- 指向弱旧 id、或者指向「没人用、最后是封存」的键的引用会被剥掉；
- 墓碑键上的事件，只要这个键现在不属于某条看得见的经历，就不再出现；`pendingLegacyEvents` 默认也不再报这些组。

**恢复可见**（以前一直挡着、现在放出，只有两类）：

- 旧 id 恰好撞上另一条带 `formerId` 的经历的当前 id：以前两条一起挡，现在只挡被封的那一条；
- 她在当前 id 上解封过、而旧 id 上或行内还有更早的封存：以前怎么都解不开，现在放出。只有她亲手在当前 id 上解封过才会这样。

**事件归属**：

- 旧 id 撞上别人的当前 id 时，事件不再合并到一起；
- 自己指自己的别名不再重复计数，想起次数可能变少；
- 未完状态按最后一条算；联想按两条经历去重，展示的理由可能换成最早的那条；
- `factsForExp` 也包括强旧 id 上的事实；
- 同一时刻的后记，行内的排在事件前面，事件按文件行序；
- 重复行的事件挂在这次视图里的第一行上；`readTimeline({ id })` 只返回这一行；
- 旧格式行内的想起次数在没有想起事件时照常读出；
- `pendingLegacyEvents` 按五类事件的合法行收集，只有事实、未完或联想的组也会报；不合法的事件行不算。

**写入和撤回**：

- 写函数失败的返回带 `code`：找不到 `EXPERIENCE_NOT_FOUND`，几条共用 `EXPERIENCE_AMBIGUOUS`，键不合法 `INVALID_EXPERIENCE_KEY`。用弱旧 id 写入改为拒绝；库的写函数自己拒绝隐藏经历的别名，不再靠外壳预先过滤。
- `then.refs` 给数组时逐个元素用，不再按逗号拆；元素不合法整条拒绝。MCP 和命令行把数组原样交给库。
- `markRecalled`、`setFact` 的键不合法时拒绝；`setFact` 拿目录写锁。
- 只靠旧 id 或行内标记挡着的经历，再封存会在当前 id 上追加一条（以前判成 noop）。
- 新 id 生成时避开现有的当前 id、旧 id、墓碑和封存日志里的键。
- 迁移工具（存储、后记、想起）拒绝新的坏行，按统一身份规划和校验。
- 体检的「封存一致性」按身份核对；新增「身份诊断」一项，只报经历坏行、坏墓碑、retired 的条数。体检现在是八项。

**撤回改成保守规则**（`eraseExperience`）：拿不准就整次拒绝，一个字节都不改，交给人处理。

- 只认当前 id。给旧 id（强的也算）抛 `ERASE_NEEDS_CURRENT_ID`。
- 这条经历有弱旧 id（和别的经历共用，或在墓碑里出现过）时不撤，抛 `ERASE_SHARED_ALIAS`。
- 经历、墓碑、五类事件文件里有坏行（解析不了，或者模块自己判不合格）都整次拒绝：`ERASE_RECORDS_CORRUPT` / `ERASE_TOMBSTONES_CORRUPT` / `ERASE_EVENTS_CORRUPT`。
- 只删这条经历现在的当前 id、强旧 id 上的事件和它的全部物理行；不再顺手清理孤儿事件，记录已经不在时回「没有这条」或「已撤回」，不改任何东西。
- 先写墓碑、再删行。新墓碑多一个 `basis` 字段（`{ cur, curHeldBy, own, shared }`，`v` 仍是 1，旧版本读取会忽略它）。删行失败时文件放回、墓碑保留，这条经历是 retired、默认看不见。
- 重撤（以前撤回过、记录又回来）只在每条提到它的墓碑都是它自己的、哈希等于它现在的第一行、它没有弱旧 id 时才做；否则抛 `ERASE_RETIRED_UNVERIFIED`。注意：有强旧 id 的经历撤回到一半失败后，那个旧 id 已经在墓碑里，重撤会被拒绝，需要人工处理。
- 库里能事先看出来的归属冲突在写墓碑之前就拒绝（`ERASE_STORE_INDEX_CONFLICT` / `ERASE_STORE_RECORD_CONFLICT`），不留墓碑。只在库里、又带旧 id 或身份核不清的记录，抛 `ERASE_STORE_RECORD_UNCERTAIN`。
- 对不存在的目录撤回，回 `alreadyGone`，不再建出空目录。

**导入（恢复备份）改成保守规则**（`importArchive`）：只剔能证明是撤回过的经历，证明不了就拒绝导入，只报条数，目标目录不动，也不留下新建的目录。

- 一条经历要剔掉，必须同时满足：它的当前 id 就是墓碑记的那条（新墓碑看 `basis.cur`，旧墓碑看 `id` / `ids`）；它在备份里第一行的哈希等于墓碑的哈希；碰到它的每一条墓碑都满足这两条。剔掉它的全部行，和它在备份里的当前 id、强旧 id 上的事件。不再按旧 id 的样子去推断归属。
- 备份里别的经历碰到了墓碑的键、又证明不了，抛 `IMPORT_TOMBSTONE_UNCERTAIN`。
- 合并墓碑之后、或者剔完之后，有经历或事件会从看不见变成看得见、或者事件换了主人，抛 `IMPORT_WOULD_UNSEAL`。
- 要剔行时事实文件有坏行，抛 `IMPORT_FACTS_CORRUPT`。

#### 升级前可以先做的

- 跑一次 `whale-memory doctor <记忆目录>`：「身份诊断」报坏行、坏墓碑、retired 的条数；有坏行的先修，不然升级后默认读取会拒读。
- 撤回时只传当前 id（`read` 里列出的那个）。要撤回有共用旧 id 的旧经历，先人工核对。
- 依赖 `then.refs` 字符串拆分、`setSealed` 对旧 id 判 noop、撤回自动清残留事件的代码，按上面的说明改。

### Changed — 统一身份 ②：回执、报错和读取门禁（见 [contract-v1-zh.md](docs/contract-v1-zh.md)）

- **看不见的经历，写入一律回「找不到」。** 用当前 id 给封存了的经历写引用、改主意、联想、未完事项，也回 `EXPERIENCE_NOT_FOUND`，和不存在时一字不差。`setFact`（带 `expId`）和 `markRecalled` 也先解析经历：看不见的、不存在的都不写。封存、解封、撤回是管理操作，不受这条限制。
- **写回执不再交回存储里原有的行。** 空操作只回 `{ ok: true, noop: true }` 加你这次给的值。`seal-events.decide`、`unfinished-events.decide`、章节等不再返回 `row`；`setFact` 空操作不再带旧事件和旧备注。
- **报错统一带 `code`**，文字只回显你给的 id，不列候选、不写路径和行号。
- **写前查相近**：命中时给出的相近经历按展示读取处理，走完整的封存门禁；封存日志坏时直接报错、不写，不再降级照写。
- **HTTP 幂等重放**：重放回执带 `replayed: true`，并按现在的可见性再过滤一遍；读不出封存状态时报错，不交缓存的成功结果。
- **全量视图的指路**：指向看不见经历的引用、联想、反向引用一律写成 `{ id, sealed: true }`；全量视图算出的图扩展 `via` 带 `view: 'full'`，自带过滤的纯函数遇到会删掉；`via.seeds` 不再截断。
- **读取门禁登记表**（`tests/read-gate.test.mjs`）：自动清点全部公开入口（含各 MCP 配置、模式参数、工厂返回、`tools/` 脚本），未登记即失败；每个展示读取都要过坏数据门禁和封存金丝雀。
- `api-tiers.json` 改为按函数标层；`/v1/doctor` 不再给经历 id 和坏行明细。

### Changed — 封存默认就挡（契约升级，见 [contract-v1-zh.md](docs/contract-v1-zh.md) §3.2-5 / §3.2-6 / §3.2-7 / §2.3-4）

- **默认视图看不到现在封存着的经历。** 以前 `loadAll` 照样返回封存的记录（带 `sealed`），过滤靠各个调用方自己守，已经守出了分叉：封存的经历会经由引用、联想把 id 带出去，按时间往回看会冒出来，未完事项、联想、关联事实根本不看封存状态。现在只有一处判断（新模块 `lib/visibility.js`），所有默认读取口都走它：`loadAll`、`iterate`、`page`（`total` 也不算封存的）、`currentView`（点名读也一样返回 `null`）、`readTimeline`（含 `id` 分支）、`recall` 及 `recallWithCandidates` / `explainRecall` / `audit.recall`、`audit.readRecord`、`renderBook`、`recap`、`changedSince`、`unfinishedEvents.readAll` / `latestByExp`、`linkEvents.readAll` / `linksByExp`、`factKey.readFacts` / `currentFacts` / `historyOf` / `factsForExp`。
- **封存按现在算。** 按时间往回看（`asOf`、`until`）也看不到现在封存着的；那时封存、现在已解封的照常看得见。以前的「口径 A」（按当时的封存状态）只留在全量视图里。
- **引用和联想一起挡，不留占位。** 别的记录上指向封存经历的 `then.refs`、`refsInfo`、`citedBy`、`links` 整条去掉，渲染里也不再出现「（一件你封存了的事）」「有一条已封存」这类占位。指向已经撤回（找不到了）的记录的 `{ id, missing: true }` 照旧保留。分层视图（`memory-layers` / 双路召回 / 自动递记忆）的出处规则不变：引用了看不见的经历的回想和它的未完事项一起退出。
- **事件跟着经历走。** 属于封存经历的未完事项、关联事实（带 `expId` 的）默认不出现；联想两端有一端封存就不出现。关联事实的取代关系仍按全量算（封存不会让被它取代的旧值重新生效）。
- **读不出封存状态就报错。** 封存日志有坏行时，上面这些默认读取口（含未完事项、联想、关联事实）一律抛 `SEAL_EVENTS_CORRUPT`。`allowSealCorrupt` / `allowCorrupt` 两个备份后门保持原样。
- **纯函数加一道保险。** `graphExpand.buildAdjacency` / `expandHits`、`hybridRank`、`topicFocus`、`latestRows`、`linksRows`、`renderTwoPart`：输入里带 `sealed` 标记的行（和指向它们的引用、联想）直接丢掉；输入应来自默认视图。要放开时显式传 `includeSealed: true`（纯函数不读盘，不要求 `reason`；`renderTwoPart` 遇到带封存标记的条目默认返回空串）。
- **命令行与 MCP。** `read` / `memory_read` 默认不再带 `sealedHidden`；`read --id`、MCP `memory_read` 点名读封存的那条不再给（命令行加 `--sealed true` 才给）；翻回那天也不给现在封存着的。`chapter list` / `memory_chapters` 的条数不含封存的。体检、管理页、星图、夜间整理、迁移与恢复演练这些要全量的地方都改成显式全量视图并写明用途。
- **人物卡按场合认。** `personCard.pickPersonCard` 改用 `scopeKey.isGroupScope` / `isPrivateScope` 判断：`private:group_…`、`private_group_…` 这类群聊键不再退回私聊卡。正常私聊、精确同群不变；`private-…`（连字符）这种 scope-key 认不出的写法也不再退回。

- **第 1 轮审稿后补的（仍在 0.43）**：写前查相近、未完事项、联想、关联事实按经历的完整身份判断（当前 id、强旧 id、行内旧式 `sealed` 标记；身份怎么认见上面「统一身份 ①」），身份的读取放在 `lib/record-identity.js`；公开读取接口不再透传内部的封存表；注入用的线索表按当前封存状态复核；按时间回看时，切片外的封存经历不再以「找不到了」的形式漏出 id；空库、回看到第一条之前的空结果也先确认封存状态；封存事件 id 必须是规范的非空字符串；命令行 `read` 的 `pending` 默认不报涉及封存经历的歧义组；`read --as-of` 一律不带封存理由；`renderChanged` 默认不渲染带封存标记的项；命令行和 MCP 的显式读取（含 `limit: 0`、`waking` / `memory_waking`）遇到坏封存日志报错，自动醒来块保持空白但通过 `onError` 交出原因；`laterEvents.list`、`recallEvents.list`、`factKey.readAll` 改走默认视图；星图用默认视图生成，不再报整库条数和封存件数（整库统计只在 `--inventory=<用途>` 下进 `--json`）；群聊键的 `/`、`=`、空白分隔写法认成群，`local:` 会话不再退回私聊人物卡（和 0.42 一样）。
- **第 2 轮审稿后补的（仍在 0.43）**：正文在顶层 `text` 的旧格式记录也认行内 `sealed`；旧 id 上的封存、行内旧式封存都能用当前 id 上的解封放出（`setSealed` 文件 / SQLite 同一口径；旧 id 上的解封放不出任何一条，见上面「统一身份 ①」）；经历文件有坏行时，事件、事实、后记、想起记录的默认读取抛 `EXPERIENCE_CORRUPT`（身份认不全不放行）；图扩展在新旧快照混用时不再把封存的那条补回来；MCP / 命令行的写经历 `refs`、改主意、联想用旧 id 指向封存经历时按「找不到」回；封存事件写入口拒收不规范 id；显式读取（已经醒来过、`recall-local --limit 0`、空查询的 `recall-dual`、线索旁路）先确认封存状态；星图 `inventory` 必须写明用途；`internals.loadView` 不再带「挡掉了几条」；`laterEvents.readAll` / `groupByExp`、`recallEvents.readAll` / `countByExp` 归为原始存储接口，默认走默认视图，原样读取要 `includeSealed: true` + `reason`；`injection.surface` 只传 `includeSealed: true` 也拒绝；逐条读、分页的身份来自建索引那一遍（不再为身份整读、暂存整库正文）。
- **JSONL 为准。** `dualWrite: false` 已删除，传入抛 `DUAL_WRITE_REMOVED`；先写 JSONL 再写库，库写失败回 `storeStale`。目录里有库时，file 默认读取也核封存前缀，分叉拒读。版本键、一致读、补写 / 重签 / 核对工具和恢复时的外锁见 [存储后端](docs/storage-backend-zh.md)。

#### 迁移办法（想要旧行为怎么写）

- 读取时显式要全量视图：`loadAll(dir, { includeSealed: true, reason: 'backup' })`。`includeSealed: true` **必须**同时给非空的 `reason`（写明用途），否则抛 `SEALED_REASON_REQUIRED`。给了就是 0.42 的行为：封存行照样返回、带 `sealed`，引用不剥，按时间回看用当时的封存口径。同样的两个选项 `iterate`、`page`、`currentView`、`readTimeline`、`recall`、`renderBook`、`changedSince`、`audit.readRecord` / `audit.recall`、`pendingLegacyEvents`、`unfinishedEvents.readAll` / `latestByExp` / `countByExp`、`linkEvents.readAll` / `linksByExp`、`laterEvents.list`、`recallEvents.list`、`factKey` 的读取函数（含 `readAll`）都接受。`includeSealed` 只认布尔值 `true` / `false`：字符串 `'false'`、`1`、对象、`null` 抛 `SEALED_FLAG_INVALID`。**不能这样恢复旧行为的例外**：`explainRecall`、`recallWithCandidates`、`renderHitsForContext`、`injection.surface` 拒绝 `includeSealed: true`；MCP 工具没有读取封存内容的选项；`readTimeline` 的 `sealedHidden` 含义变了（只在全量视图给，是全量视图里按那一刻口径封存着的条数）。
- 以前传 `includeSealed: true` 的调用（`recall`、`renderBook`、`readTimeline`、`changedSince`）要补 `reason`，否则会抛错。
- 自己按 `r.sealed` 过滤的代码照常能跑（默认视图里没有带 `sealed` 的行，过滤变成空操作）；靠 `refsInfo` / `links` 里的 `{ sealed: true }` 占位做判断的，改成走全量视图。
- 要数总条数（含封存的）做备份、审计：走全量视图。
- **默认视图不给「封存了几条」**：`readTimeline` 的 `sealedHidden` 默认没有了（CLI `read`、MCP `memory_read`、本机服务也跟着不报），书里「有 N 件她封存了的事没有收进来」这句默认也没有了——件数本身就透露了存在。要这个数传 `includeSealed` + `reason`（`readTimeline` 全量视图里给 `sealedHidden`；命令行 `read --sealed true`）。
- 写盘、导出不受影响：`exportMemory` 默认仍是整份数据口径（内部走全量视图，`reason: 'export'`）；`includeSealed: false` 时走默认视图，指向封存的引用也剥掉。

### Added

- 主动查询档的实验性纯函数核心 `search-core.js` / `search-tokens.js`，以及 LongMemEval、LoCoMo 评测写库的 ISO 日期和 episode 开关；新核心尚未从 `index.js` 导出，也没有新增公开入口或 MCP 工具。
- 中文召回不变测试 `tests/zh-recall-invariance.test.mjs`：三层虚构语料（纯中文、夹英文词、旧形状记录和兼容符号的压力层），对不含拉丁字母的查询跑全部按目录召回的入口（各种排序、上下文、详情、候选、解释、MCP 工具、主动注入、线索表、记次后的库文件等），完整返回结果跟基线逐项比对。以后英文或别的新功能应走新入口或新开关，不该让这里变；有意改变中文召回时按文件头说明重写基线。npm 包没有变化。
- LoCoMo 召回评测 `tools/eval-locomo.mjs`：完整评测 10 段英文多人对话，按会话量 `recall_any@k`、`recall_all@k` 和 `ndcg_any@k`，支持 `bm25`、`fusion`、默认召回与 `hybrid`；对抗题单独报空返回率，异常证据单独计数。配套报告生成器和实测结果见 [docs/reports/locomo-zh.md](docs/reports/locomo-zh.md)。评测不联网、不调模型；CC BY-NC 4.0 数据不随仓库分发。
- LongMemEval 召回评测 `tools/eval-longmemeval.mjs`：在公开基准 LongMemEval 上按会话粒度量召回。指标照官方（`recall_any@k`、`recall_all@k`、`ndcg_any@k`），量四种排序（只看排序的 `bm25`、`fusion`，以及默认召回和 `hybrid`），另报空返回率和首位错率，支持 `dev` / `holdout` 分组和分层抽样；不联网、不调模型。配套 `tools/longmemeval-to-jsonl.mjs`（把官方大 JSON 流式转成一行一题）和 `tools/render-longmemeval-report.mjs`（报告表格由结果 JSON 生成）。结果和复现步骤见 [docs/reports/longmemeval-zh.md](docs/reports/longmemeval-zh.md)。npm 包没有变化。
- pa-mem-bench 中文召回评测 `tools/eval-pa-mem-bench.mjs`：接入 H1–H4 冻结留出集，并附 v3-600 和多方向难例结果。每份数据独立建库，量 `bm25`、默认召回和 `hybrid` 的 `recall_any@k`、`recall_all@k`、`ndcg_any@k`，另报正例空返回、首位错、负例正确拒答与误召回，按 category 给出分母。数据流式读取、不复制进仓库，报告由结果 JSON 生成；不联网、不调模型。见 [docs/reports/pa-mem-bench-zh.md](docs/reports/pa-mem-bench-zh.md)。npm 包没有变化。

### Changed

- MCP `memory_recall` 的查空提示 `note` 现在跟着语言设置走（`--lang`、`WHALE_LANG` 或系统语言），以前英文环境拿到的也是中文。提示只说这次没找到相关的经历，可以说不确定或请对方补充，但不要编造：只回一个空列表时，作答模型可能自己编出一段经历。工具说明里讲查空的那句也改成同样的意思。
- `memory_recall` 带 `limit: 0` 时不再返回 `note`，因为那是调用方要零条，不是没找到。开了 `candidates`、只有候选没有正式命中时，`note` 换成「没有确认匹配，先核对候选原文」；候选为空时不再返回 `candidateNote`。
- `memory_waking` 没有可提醒内容时的 `note` 也跟着语言设置走。
- `memory_read` 点名的 id 找不到（或翻回的那天这条还没写）时的 `note` 也跟着语言设置走；中文原文不变。
- MCP 服务说明（`initialize` 的 `instructions`）：开头改成「四条规矩」，跟实际条数一致；第 4 条讲的是用户，英文由 her 改成 them，中文改成「让对方自己纠正，而不是顺着对方的前提补细节」。
- 兼容：中文普通查空的 `note` 里仍有「没有找到相关的经历」这半句，但现在以「这次」开头，按开头匹配或整句比较的调用方会失效；只有候选时的 `note` 也换了。召回有没有结果请看 `items`、`candidates` 和请求的 `limit`，醒来有没有内容请看 `block`，不要依赖 `note` 的文字。

## [0.42.0] - 2026-12-16

### Added

- 新增独立 `whale-desk` 架构预览包（`packages/desk`，AGPL-3.0-only）：调度与授权、加密版本化工作区、执行守卫、只读核验、交互适配层、私有写者、浏览器页面、Electron 壳和参考宿主入口。默认套件只使用合成身份、虚构作品和合成模型；公开[她的自由契约](packages/desk/AUTONOMY.md)及对应回归，明确不出现、`noop`、拒绝、沉默、改主意、撤回和私有空间是默认权利。真实模型自主跨日续作与正式 QQ 闭环仍不在证据范围内。
- 新增[项目愿景](VISION.md)与[英文版](VISION.en.md)：公开项目的初衷、私人书写与公共表达两条线、连续与改意、自由和隐私、证据边界，以及钥匙、备份、退出、主动选择和真实跨日等未决问题。
- `whale-desk` 0.2.0 新增 `whale-desk-mcp` 本地 stdio 服务与 11 个工具，支持预约/撤回、作品增版、只读核验、跨重启恢复及中英客户端配置；协议细节见[书桌变更记录](packages/desk/CHANGELOG.md)。
- 写前比相近（实验层）：`addExperienceChecked(dir, input, { confirm, similar })`。最近 10 分钟里有一条相近的经历时先不写，返回 `{ written: false, similar }`（那条的 id、几秒前、开头 80 字）；`confirm: true` 时不比、直接写。中日韩文字按相邻两字、拉丁字母按词比，Dice 系数门槛 0.30，都可调。封存了的不拿来比、原文不露；封存日志读不出或有坏行时整次不比、照常写。`addExperience` 本身不变（契约 §3.1-3：不幂等）。

### Changed

- MCP `memory_write`：写之前先比相近。模型在一轮里把同一件事换着说法连记十几次时（每次都成功，失败循环保护碰不到），从第二次起回执是 `ok: true, written: false`，带上最近那条和一句说明；确实是另一件事或就想再记一次，带 `confirm: true` 再调。写进去时回执形状不变。新参数 `confirm`；启动参数 `--similar-check false` 回到每次直接写。工具描述加了「一件事记一次」。
- 本机 HTTP 服务（`whale-memory-serve`）默认**不**比：它的调用方常是只看 `ok` 的程序，会把 `written: false` 当成写进去了。由模型直接调用时加 `--similar-check true`。打开后，「相近、这次没写」的回执不占幂等键（同一轮的键带 `confirm` 再调不会 409），也不更新 `lastMemoryWriteAt`。

## [0.41.0] - 2026-12-12

### Changed

- 想象的抽屉：打开看（`listImagined`、MCP `memory_imagined` 的 list、CLI `imagined list`）有了条数上限，默认给最近写下的 50 条，最多 200 条（`all` 也一样）；页内仍按写下的先后排。结果多了 `total`（总条数）、`more` 和 `next`：`more` 为 true 时把 `next` 当 `before` 传回去拿更早的一页。新参数 `limit`、`before`（CLI 是 `--limit`、`--before`）；`limit` 不是 1 到 200 的整数、`before` 不是非空字符串或不是抽屉里的 id 时返回 `ok: false`（`limit`、`before` 给 `null` 等于没给）。**以前一次给全部；抽屉里超过 50 条的，升级后默认只看到最近 50 条。**
- 想象的抽屉按块逐行读，不再把整份文件读成一个字符串：几百 MB 的抽屉以前会报 `EVENTS_UNREADABLE`（超出字符串上限），现在读得出来；读的时候也只记每条的状态和位置，不留正文，内存小得多。坏行口径不变（有坏行就整次不读不写），只多一条：一行超过 1 MiB（不算行尾的换行符）算坏行。
- 想象的抽屉有了索引：抽屉文件大了以后（一次读了超过 1 MB 的新内容），库在旁边存一份 `imagined-index.json`，只有每条的位置和状态、没有正文。之后写下、放下、打开看只读索引和新加的行，不再每次从头读整份文件。索引对不上（文件换过、变短了、最后一行改过、索引坏了）就当没有、从头读再重建；写不进去也不影响读写；抽屉里有坏行时不存。它归运行中的临时文件，整库备份照样带上；记忆目录里原来就有不是库写的同名文件时，只读开头认出不是自己的，不往下读、不覆盖（第一次建索引用硬链接挂上去，那一刻正式名已经有东西就不建）。体检和恢复演练数坏行时不看索引，照旧从头读。手改过抽屉文件请顺手删掉索引（见[容易踩的坑](docs/pitfalls.md)第 12 节）。
- 体检：`whale-memory doctor` 的结果多了 `notices`（不算失败的提醒）；想象抽屉文件超过 64 MB 时提醒一句，只给大小。人读版在结尾打「提醒：」，不进任何一项的说明。CLI 能力自检的「想象抽屉可解析」顺带报文件大小。检查项还是 7 项。
- 文档：[容易踩的坑](docs/pitfalls.md) 第 12 节「想象抽屉太大」：怎么查、怎么留档、怎么让抽屉从空开始。

### Fixed

- Windows 上几个进程抢同一把文件锁时，放锁偶尔只删掉了锁目录里的 `owner.json`、空目录留着（别的进程正好在读它，删目录失败，错误被吞了）。这把认不出主人的锁要等 10 秒过时才被回收，这期间等锁的都卡着；等锁只有 2 秒的自主行动日志会直接回 `busy`、这一条不记。现在放锁先把锁目录改名成只属于自己的名字（改名一成锁就放开了），再删它；改名暂时失败就稍等再试，每次都先核对还是自己的锁。

## [0.40.2] - 2026-12-12

### Changed

- MCP：想象的抽屉（`memory_imagined`）是测试功能，现在工具表里一直列着它，不再要开关才出现。没加 `--owner true --imagined true` 时列出的是关着的一版：标题和说明开头带「Test feature / 测试功能」，只读、不收参数、不读也不写抽屉文件，调用只返回 `IMAGINED_OFF`、测试提示和打开方法。打开以后行为和 0.40 一样，说明前面多一句测试提示。本机 REST 服务（`whale-memory-serve`）也列出关着的一版，开了也不提供真抽屉。启动日志写明想象抽屉开没开。`--profile compact` 照旧不带任何抽屉。

## [0.40.1] - 2026-12-11

### Fixed

- 记忆目录第一层有你自己的 `manifest.json`（不分大小写；比如宿主插件自己的快照清单，或者以前把备份包整个拷回记忆目录时留下的旧清单）时，`backup` 和 `export` 不再报错拒绝：它按原名原样打进包里，包的清单改叫 `whale-memory-export.json`，谁也不覆盖谁。`import`、`restore-check` 两种包都认；没有这个文件的记忆目录，打出来的包和以前一模一样。以前遇到这种目录，备份一直打不成。
- 校验时先认 `whale-memory-export.json`（它得是包清单、而且点名了第一层的 `manifest.json`），所以原有的 `manifest.json` 本身是一份旧包清单也不会被认错。记忆目录里同时有这两个名字，或者有一个本身就是包清单的 `whale-memory-export.json` 时，报错，不留半成品。
- 0.40.0 及更早的版本读不了改名清单的包：校验和导入都会报错拒绝（「manifest.json 格式不对」或文件校验不通过），不会导错，也不会建目标目录。

## [0.40.0] - 2026-12-11

### Added

- 想象的抽屉（`imagined`，实验层）：角色自己写下的「以后」——盼的、怕的、随便想想的——放进独立的 `imagined-events.jsonl`。三个动作：写下（`leaveImagined`）、放下（`letGoImagined`，默认不再显示，查看全部时还在，原文不删）、打开看（`listImagined`）。只在一对一会话里打开；召回、证据、醒来块、注入、回顾、书、数据导出都不读它。每一行都带 `imagined: true`，正文放在 `imagining.text` 里；读出来的结果顶层和每一条也都带这个标记，并附一句「这是写下的想象，不能用来证明事情发生过」。写入用整库写锁，不新增锁名。第一版没有单条撤回。见契约 §2.1-4。
- MCP：新开关 `--imagined true`（要和 `--owner true` 一起用）打开工具 `memory_imagined`。默认不开：已经开着 `--owner` 的连接升级后不会自动多出它。本机 HTTP 服务（`whale-memory-serve`）第一版不提供这个工具。
- CLI：`imagined leave | list | letgo`（都要 `--chat`，只输出 JSON）。
- 「没说出口」的抽屉（`leaveUnsaid`、MCP `memory_unsaid`）拒收想象抽屉里的一条，免得它丢掉标记、换个抽屉存着。
- 体检报想象抽屉的坏行：库内体检（`whale-memory doctor`、`/v1/doctor`）并在「坏行」那一项里报，审计链照样核；CLI 能力自检单列一项「想象抽屉可解析」。恢复演练核它读得出来。都只给个数，不给内容，也不数条数。

### Changed

- **想象写不成经历**（契约 §3.1-5）：带 `imagined: true` 或 `imagining` 字段的输入，`addExperience` 抛错（`IMAGINED_NOT_EXPERIENCE`）；MCP 的 `memory_write` 和 CLI 的 `write` 在整理参数之前就拒收。经历文件（或 SQLite 的 records）里混进带 `imagined: true` 的行算坏行：默认读取报 `EXPERIENCE_CORRUPT`，保全读取跳过它，原始字节不动。这是对稳定面的改动：只多一种报错、只少收一种本来就不该收的行。0.39 及以前的库从不写 `imagined` 字段；如果你手写过带 `imagined: true` 的经历行，升级后它会被当成坏行，默认读取整次报错，用 `allowCorrupt` 可以保全读取，改掉那个字段即可恢复。
- 证据核对认得库自己的显示标签「（想象）」「(想象)」「(imagined)」：从标签开始到这个字段结尾都不算发生，在切句之前判断。同一段里写在标签后面的真事也会被当成不算发生；单独写的真事不受影响。细节核对、分层视图（双路召回和宿主回合钩子用它）、认人、候选原文、本地模型那条路也按同一条规矩截掉标签后面的部分；展示一条经历时，节选窗口若落在标签后面，会把标签补回窗口前面，节选里不会出现不带标签的想象。日历那一路更保守：正文里只要有标签，这条经历的日期就不拿来对日子。

## [0.39.0] - 2026-12-10

### Fixed

- 经历正文中的「盼着、希望、但愿、憧憬、多想」「想象、幻想」「梦见、梦到」和「要是能」会被识别为愿望、想象、梦境或假设。召回和证据抽取会排除这些说法所描述的事件。
- 更正契约文件布局中「没说出口的抽屉」的文件名。实现一直使用 `unsaid-events.jsonl`。

## [0.38.0] - 2026-12-09

### Added

- 入口分层：`exports` 的每个子路径、根入口的每个导出名都在随包分发的 `api-tiers.json` 里标了层。`stable` 是契约点名的动作所在的入口，1.x 内不破坏；`ops` 是命令行工具、本机服务、存储后端背后的模块，小版本里可能改，改了会写进这里；`experimental` 是其余全部，随时可能改。同一个文件里的 `stableFunctions` 列出 stable 入口里具体受承诺的函数：契约里的 `book` 动作就是 `renderBook`，`archive` 动作就是 `exportArchive` / `importArchive`，`currentView` 只承诺 `backend` 参数和报错。写法见包 README「哪些入口可以放心依赖」和契约 §0.2-2。这次只是标层，没有改动任何入口；新增入口没标层时测试会失败。

### Changed

- 记忆目录里有文件和 `memory.sqlite` 或它的旁文件只差大小写（比如分大小写的盘上用户自己的 `MEMORY.SQLITE-WAL`），而且不是同一个文件时，`backup` 和 `export` 会报错退出并给出文件名。这样的包拷到不分大小写的盘上，这个文件会被 SQLite 当成库的一部分删掉或读坏。
- 用 `sqlite` 后端时，库里有一条联想的索引和正文对不上、又牵涉到要撤回的经历（包括联想指向它的那一头），撤回会整次拒绝（`ERASE_STORE_INDEX_CONFLICT`），和导入用同一套判据。以前撤回只看联想的起点，这种情况会照删，导入同一份数据却拒绝。
- 撤回前查库时库被别的连接锁着或查不了，撤回整次不做（`ERASE_STORE_UNREADABLE`），不再当成「库里没有这条」。

### Fixed

- Windows 和 macOS 上，记忆目录里的 WAL 旁文件名字是大写（`MEMORY.SQLITE-WAL`）时，导出不再生成校验不过的包。
- 导出时 `memory.sqlite-shm` 是链接的话，不再打开库，库和旁文件按原样拷，SQLite 不会顺着链接往记忆目录外面写。
- 导入在挪走旧目录之后会再核一次墓碑，能接住最后一次核对到挪目录之间刚写下的撤回，旧目录原样放回。导入前仍要先停掉所有写入。
- `npm publish` 不再提示 bin 条目「invalid and removed」（bin 路径去掉了 `./` 前缀，命令本来就没丢）。

## [0.37.0] - 2026-12-08

### Added

- 新包 `whale-memory-mcp`：就是 core 里的 MCP 服务，换了一个 MCP 客户端习惯的名字。客户端启动参数填 `-y whale-memory-mcp` 即可；其余参数和 core 相同。它和 core 用同一个版本号、随同一个 `core-v*` tag 发布。
- 召回支持只读轨迹、长原文节选和上下文字数预算。自动递回可跳过对话里已有的原文。MCP 可选返回待核对的字面候选。见[召回用法](docs/layered-recall-zh.md)。
- `whale-memory doctor` 增加第七项「文件分类」：把记忆目录里的每个文件归到记忆本身、记录、设置、运行中的临时文件四类，并列出大小。认不出的文件单独列出，不删不改；要备份的文件是符号链接时会提醒你另外备份。`--json` 里多了 `inventory` 字段，分类表也可以从 `whale-memory-core/ops/doctor` 引入。
- 新文档[数据目录里的文件](docs/storage-files-zh.md)（[English](docs/en/storage-files.md)）：哪些文件必须备份、怎么搬家、哪些能删。
- 翻阅经历可按起止日期筛选。
- 事实卡支持来源分级、转述标注和推测的显式读取。
- 跨房间可见性支持只允许主人的群发言离开本群。
- 混合检索可在内存中复用分词结果，支持调整容量或关闭。

### Changed

- `doctor` 的检查从六项变成七项。如果你的脚本按项数判断结果，要跟着改；按 `ok` 或退出码判断的不受影响。
- `backup` 和 `export` 会在拷之前和拷之后核对每个文件的大小和修改时间，中途有文件变了或不见了就重来，试三次还在变就报错。这是尽力检测，不是锁，备份前仍要先停掉写入。`memory.sqlite` 一般用 SQLite 的 `VACUUM INTO` 打成一份单文件，不再分别拷 `-wal`、`-shm`；拿不到 `node:sqlite`、库打不开、库是 0 字节或是链接时照旧原样拷。
- 记忆目录里有你自己的 `manifest.json`（不分大小写）时，`backup` 和 `export` 会报错退出，不再让它被备份包的清单覆盖。
- 整包校验（`backup` 打完的自检、`restore-check`、`import`）会反过来核对：包里有清单外的文件就不通过。导入只按清单拷，以前这些文件会被悄悄丢掉。
- 导入备份时，撤回过的经历的封存事件和撤回时一样保留（以前导入会把它们剔掉）。没有要剔的行的文件不再被重写。
- `restore-check` 的结论多了「可恢复，但要注意」一种（退出码 2）：这台机器核不了库、库和 JSONL 对不上、库缺 `sources` 表、坏行原样带上了但宿主正常读取会拒读、原库本来就读不了而备份原样带上了。导入时按墓碑剔掉的部分单独列在 `expected`，不算差异；同一个文件里还有别的不同，照样报。

### Fixed

- 导入撤回之前打的备份时，撤回过的经历不再借备份回来的几种情况：用 `sqlite` 后端时库里的那一份、0.10 之前没写 id 的旧格式行、依据被撤回经历写下的事实键（包括挂在旧 id 上的）。归属规则和撤回时一样，只靠旧 id 对上的还要核对墓碑里的哈希。墓碑有坏行、旧墓碑分不清是哪一条、库没法核对时，拒绝导入，目标目录原样不动。
- 用 `sqlite` 后端时，撤回一条经历不再误删和它 id 同名的章节，也不再按它的旧 id 删掉库里恰好拿这个 id 当主键的另一条经历。库里事件的索引、记录的主键和内容指向的经历对不上，又牵涉到要撤回的经历时，整次撤回不做。
- `backup --keep N` 轮换时只碰名字格式一字不差、整包校验通过的备份，不再删你手工起的别的 `memory-backup-*` 名字、放了你自己文件的旧备份；目录里有时间更晚的同格式目录时，也不再把刚打的新备份删掉。
- 保存事实卡时只清理库自己留下的临时文件，不再删掉名字恰好以 `fact-cards.jsonl.tmp-` 开头的你自己的文件。
- `backup` 不再漏掉你自己放进记忆目录的文件：名字带 `.tmp-`、以 `.lock` 结尾的，以及 `prompt-overlay/` 里你自己的文件和目录。现在只跳过库自己产生的锁和临时文件。
- `restore-check` 会按 `sqlite` 后端、和正常读取一样严格地读备份里的 `memory.sqlite`，库里任何一行记录或事件坏了就判不可恢复；给了 `--data` 时按顺序比对库里的记录、事件和新鲜度登记。之前只读 JSONL，坏掉的库也能通过。事实键的坏行也会查。出处指向撤回过的经历不再算悬空引用。

## [0.36.0] - 2026-12-06

### Added

- 本机 HTTP 服务的 `GET /v1/metrics` 增加 `http.lastMemoryWriteAt`，方便核对客户端的新增经历请求是否到达并执行成功。
- MCP 可用 `--profile compact` 只提供日常记、查和补记工具。封存与解封支持只读预览，见[接入说明](docs/connect-zh.md)。
- 新写的审计行通过 `prev` 和 `hash` 相连。你可以用 `whale-memory doctor` 检查上链行的内容和顺序，也可以在库外留存链尾，核对同一快照有无截尾。旧行照常读取。把另一个库的备份导进已有审计的目录后，现有那条链会从起点另起一段，`verifyChain` 的 `restarts` 和 `doctor` 会报出段数，不算断。移植来源见 [第三方声明](THIRD_PARTY_NOTICES.md)。
- 同一 MCP 工具用相同参数连续失败，从第三次起，回执会带上 `repeatFailures` 并提醒调整参数或停止重试。你仍可继续调用工具。

### Fixed

- `evidence-from-experience` 不再从封存的经历里抽情绪、原文锚和感觉。之前把 `loadAll` 的结果直接交给它时，封存的那条仍能被 `ask` 查到。确实要看全时传 `includeSealed: true`。
- `audit.verifyChain` 增加 `unchainedAfterChain`：上链以后又出现的无封印行（旧版本混写或后插的伪造行）会报出行数，`doctor` 在「坏行」项列出。

## [0.35.0] - 2026-12-06

### Added

- 你可以按包名引入 `whale-memory-core/manners`、`/ledger`、`/trust`、`/graph-expand`、`/metrics`（带类型声明）。这几个模块仍然默认关：不在包入口里，库里也没有别的模块调用它们，你不 import 就不起作用。它们不在 v1 契约的稳定面里，以后可能调整。

### Changed

- 本机模型的 Bearer 令牌只从 `WHALE_LOCAL_RECALL_TOKEN` 读取，并且只发给 `WHALE_LOCAL_RECALL_PORT` 指定的端口。之前端口为 18473 时会额外去读某个特定桌面应用的密钥文件，这段逻辑已去掉。如果你的本机模型需要令牌，请同时设置这两个变量。

### Fixed

- npm 包里的 `contract-v1-zh.md` 和 `README.md` 链接不再断：随包的 schema 改指包内路径，其余文档改指 GitHub 上的地址。

## [0.34.0] - 2026-12-06

### Added

- 你可以用 `npx -y whale-memory-core` 启动 stdio MCP 服务，加上 `--http 7777` 即可通过本机 `/mcp` 地址和 Bearer 令牌连接。[接到你的客户端](docs/connect-zh.md)
- 本机模型按名称分流时，你可以通过 `WHALE_LOCAL_RECALL_MODEL`、召回命令的 `--model` 或库接口的 `model` 选择路由。

- **事实卡的置信度**（`fact-store.js` 新增导出 `confidenceOf`）：每条事实读出来带一个 0–1 的
  `confidence`，由「说过几次（1 - 0.5^n）＋ 换过几个会话（+0.15）＋ 180 天半衰」算出来。
  **算出来的，不落盘**——文件里仍然只有 `count / ts / sources` 这些原始证据，半年后不会拿落盘那一刻
  的数值当真。同样相关时，说过三次的排在只说过一次的前面；相关性门槛不变。
- **单值事实的冲突处理**：`project / place / name / relation` 四类，同一主体的同一类
  只留最新那条为当前值；旧的**不删**，标上 `supersededBy` / `supersededAt` 留档，
  `relevantFacts` 不再把被顶掉的旧值拿出来说。旧值又说回来时会自动恢复为当前值。
  **预算不进这一类**（它把预算/成本/工资合成一个 kind，两个值不是同一个槽位）；
  **喜好也不进**：一个人可以同时喜欢火锅和黄焖鸡。数据本来就脏的场景可以 `saveFacts(dir, facts, { supersede: false })` 关掉。
- **本机模型事件复核**（`recallLocal(dir, query, { port, review: 'event' })`，默认不走）：候选连同日期、原文预览交给本机模型，
  先挑出同一件事，再核对人物、方向、阶段、计划与完成，最后落回原文字段。调用方要自己起本机模型、显式给端口；
  仓库评测用的模型与参数见 `docs/local-recall-zh.md`（Qwen3.5-9B Q4_K_S）。一套独立盲测（150 正例 / 100 反例）只跑了一次：
  首位 135/150，误召 2/100，单次中位约 3.4 秒。

### Changed

- 首次接入 MCP 时，记忆默认保存在用户目录的 `.whale-memory/data`。已有 `./data/plugin-data` 的工作目录继续使用原位置，启动日志会显示实际路径。
- MCP 客户端可以从每个工具的标记了解它是否只读、是否有破坏性，以及重复调用是否会产生额外效果。只读模式会标明可用的只读操作。

- **hybrid 召回**（显式 `ranker: 'hybrid'`；裸库默认仍是 literal，literal 的结果逐题不变）：按事件日期、人物和追问原文约束候选；
  同一句里互相独立的事件线索可以互相补查；核对数量与单位、称谓、课次序数、当日事件与将来计划、亲属关系、方向补语。
  九套公开题集逐题比较：首位新增 61 道、丢失 1 道；误召消除 32 道、新增 1 道。
- 不用模型时，近邻反例（换了人、换了方向、把计划说成做过）在字面上几乎分不开。在一套没有拿来调规则的盲测上，
  hybrid 首位 77/150、误召 33/100，离首位 85%、误召 10% 的目标还远；对误召敏感的场景请用上面的本机模型入口。

### 说明

- 两处都只动事实层，不碰事件库、召回排序和注入预算；`supersededBy` 是新增的可选字段，
  老文件照常读，坏行照常跳过。
- 借鉴自 ChatSorter 公开 README 的两条设计（事实带置信度、冲突旧值留档新值优先），
  没有复制它的代码；它的托管服务和本包没有依赖关系。

## [0.33.0] - 2026-12-02

### Added

- **本机服务 `whale-memory-serve`（默认不运行）**：`packages/core/bin/whale-memory-serve.mjs`，HTTP/JSON，只绑回环地址，
  除 `GET /healthz` 外一律要 `Authorization: Bearer <令牌>`（`--token-file` 不存在会生成；没有令牌不启动）。
  工具表就是 MCP 那一张（`buildTools`），**不提供导入、导出、删除、改提示词、改设置**。传输层多做的事：
  带 `Origin` 的请求与 `Host` 非本机的请求一律 403；参数按工具的 `inputSchema` 先验（多余字段直接 400，
  `asOf` 拼错不会被悄悄当成「现在」）；写工具认 `Idempotency-Key`（进程内 10 分钟，同键异参 409）；
  `/v1/info` `/v1/tools` `/v1/doctor` `/v1/metrics`；日志只有方法、路由、状态、耗时。契约 §6-4「这是库，不是服务」没变：
  单进程、同步、无 SLA。文档 `adapters/http/README.md`、`docs/en/service.md`。
  按独立安全复审修了 16 条（改动都在服务层；库 / CLI / MCP 的默认行为不变）：库把等锁超时吞成 `ok:false` 时回 503 +
  `Retry-After`，`ok:false` 不再进幂等缓存；命令行启动时等写锁最多 3 秒（`file-lock` 新增 `setWriteLockTimeout`，不调就是 30 秒）；
  字符串参数有上限（`query` 500 字，其余 2000 字）；单横线 / 长破折号 / 全角 / 多余参数 / 重复开关一律拒绝启动；
  Windows 上新建令牌文件用 `icacls` 收紧、POSIX 上已有文件权限太宽拒绝启动；令牌文件不能放在数据根里；`asOf` 只认
  `YYYY-MM-DD` 或带时区的完整 ISO；没令牌却带请求体的连接回完即断；`import` 不再因 `argv[1]` 不存在而抛；幂等缓存先查再淘汰、
  命中再核对有效期、改用单调时钟；500 类错误不回原始消息（写 stderr），`/v1/doctor` 不带绝对路径；新增
  `--exit-on-stdin-close true`；超时每秒检查、最多 64 条连接；Host 整串匹配；请求体去 BOM、`handle()` 也查大小；
  `localhost` 按 `127.0.0.1` 监听、监听后核对是回环。
- **统一入口 `whale-memory`（npm 包里带着）**：`whale-memory doctor <记忆目录>` / `backup` / `restore-check` / `selftest` /
  `mcp` / `serve`，以及全部记忆命令（`whale-memory write …`）。记忆 CLI 与三个运维工具的实现搬进了包
  （`bin/memory-cli.mjs`、`lib/ops/*`，新增导出 `whale-memory-core/ops/doctor` 等），仓库原路径留薄包装，
  所有旧命令、旧 import 照常。装了包不用克隆仓库就能体检、备份、演练。
- 记忆 CLI 搬进包（`packages/core/bin/memory-cli.mjs`）时，带上了 0.29–0.31 新增的 `memory-layers` / `recall-dual` / `recall-local` 子命令，以及 `recall --ranker / --context`、`detail --context`、`unsaid` 必须给 `--chat`；仓库里的 `adapters/cli/memory-cli.mjs` 现在只是薄包装，参数和输出不变。
- **Python HTTP 客户端**：`adapters/python/whale_memory_http.py`（零依赖，`urllib`）与自查 `smoke_http.py`。
- **N1 真向量适配器**：`tools/ollama-embed.mjs` 的 `probe()` 量出维度、内容哈希缓存、维度/归一化校验 fail closed；
  `eval-v2 --embed-live / --embed-cache`。本机没有 Ollama，**真模型数字仍然欠着**，报告里写的是「未接入真模型」。
- **N3 并发写**：file 后端所有「读-算-写」走同一把目录写锁 `.write.lock`；sqlite `busy_timeout` 5000 +
  `BEGIN IMMEDIATE` 有限重试，仍不行报 `STORE_BUSY`。4 进程 × 200 次写一条不丢。契约 §6-2 未改（这是加固，不是承诺）。
- **N2 增长曲线** `tools/bench-growth.mjs`（1k → 20 万，五档无拐点，内存线性）与 **N4 运维演练** `tools/ops-drill.mjs`
  （造数 → 备份 → 撤回 → 恢复 → 体检 → 擦除 → 按字节搜残留 → 截断备份必须被拒）。

### Fixed

- 等锁超时的错误带上 `code: 'LOCK_TIMEOUT'`（消息原文不变），上层可以据此分辨「稍后重试」。
- Windows 上令牌文件权限的测试改为按 SID 判断：去掉继承之后，只允许当前账户、SYSTEM、Administrators 三类（与 Windows 版 OpenSSH 对私钥的要求相同），其他账户一条都不许有（SDDL 把本机内置的 Administrator 写成 LA，GitHub runner 的 runneradmin 正是它，也按当前账户认）。以前要求「只剩一条」，在以提权管理员身份运行的 GitHub Windows runner 上必然失败（SYSTEM 与 Administrators 会作为显式权限留下），合并后 Windows CI 因此变红。代码行为没变，文档与注释里「只留当前账户」的说法改准。

### Changed

- CLI 自检与注入示例里的群号改用虚构值（行为不变）。
- CI 加上 `eval-v2 --check` 这道闸（负例误召回、封存与抽屉外露、标记外露、`eval/thresholds-v2.json` 的回归地板），四个矩阵组合都跑。以前它只在 `npm run check` 里，CI 不跑。
- README 中英文的「装到别处」补了本机服务、备份与恢复演练、多进程写三行，测试数按合并后实测改为 1103；`docs/pitfalls.md` 的发布状态按 npm 实际版本更新，并新增第 11 节「宿主那一侧踩过的坑」（热重载只换入口、Windows 上读文件会触发热重载、判据先拿真实状态试、重启步骤写成脚本、自己审自己不算数）。

## [0.32.0] - 2026-11-30

### Added

- **一条命令看第一眼：`npx -p whale-memory-core whale-demo`**。不用 clone、不用建目录、不需要密钥。它会在临时目录里写一条经历、过两天改一次主意，然后让「现在的她」和「翻回那天的她」各回答一次；结束自动删掉临时数据。新增 `bin/whale-demo.mjs`（`whale-demo` bin），演示里的日期是固定的示例时钟，不是伪造真实时间。
- README 顶部加了「30 秒」一节，把这条命令放在「十分钟」之前。原来那条要 clone 的十分钟路径保留。

### 说明

- 只加了一颗入口，没有改存储、召回或任何既有 API；`npm run check` 与全量测试通过。

## [0.31.0] - 2026-11-30

### Added

- **短追问补全**：三类省略式追问在上一轮话题定位到事件之后，还要求本轮问到的槽位在同一句原文里有证据才放行——`X收起来了吗`（收纳动作与物件同句）、`挑/选了哪张`（量词与所挑物件同句或紧邻）、`X交了多少`（收费项目与金额同句）。`最后去了吗` / `后来去了吗` 只在上轮定位到的事件里找，不再认成无关记录。
- 负例收紧：计划、假设、未缴、免缴、更正这类句子不作为证据；封存的记录照旧不返回。

### 数字（v2 语料，452 题，纯 CPU，不调用模型）

| 指标 | 0.30.0 | 0.31.0 |
| --- | ---: | ---: |
| 混合首位 | 345/401 | **348/401（86.8%）** |
| 混合前十 | 350/401 | **353/401** |
| 多轮追问首位 | 18/23 | **21/23** |
| 原留出集首位 | 80/99 | 81/99 |
| 反例误召 / 边界外露 / 缺失细节返回 | 0/34 / 0 / 0 | 0/34 / 0 / 0 |

逐题比对：新增 c396、c398、c399 三道，原有首位命中丢失 0；精确复述 40/40、多约束 163/164 保持不变。单次检索 P50 增加 0.03 ms。v3 的 250 道题逐题与 0.30.0 一致（hybrid 19/150、误召 2/100）。

### 已知边界

- 三种问句形状是写死的：`收拾好了吗`、`寄了哪张`、`罚款是多少` 这类换说法不走补全。补全只在基础检索一个候选都没选中时启用，且必须同句有槽位证据，不会放宽其它问法。

## [0.30.0] - 2026-11-30

### Changed

- **混合检索按原文证据排候选**：`recall({ ranker: 'hybrid' })` 在关键词门槛之外，用同一句原文里的证据重排候选；同义改写要求在同一句陈述里核到，不再因为两句各有一个词就放行。查空时核对 BM25 前十候选的原文，仍以覆盖率门槛为准。
- **线索顺序区分同词事件**：「车棚取雨披、茶亭还钥匙」与「茶亭取钥匙、车棚还雨披」这类多个候选共词时，按问句线索在原句中的先后顺序加分；只在无上下文、多候选时生效，只重排、不新增放行。
- **评测单独计量首位召回**：`eval-v2` 报告里把「首位命中」和「前十命中」分开计，不再只报 recall@10；同时收紧抽屉入口的口语细节判断。

### 数字（v2 语料，452 题，纯 CPU，不调用模型）

| 指标 | 0.29.x | 0.30.0 |
| --- | ---: | ---: |
| 混合首位 | 未单独计量 | **345/401（86.0%）** |
| 混合前十 | 319/401 | **350/401（87.3%）** |
| 自然改写首位 | — | 124/174 |
| 多约束首位 | — | 163/164 |
| 反例误召 / 边界外露 / 缺失细节返回 | 0/34 / 0 / 0 | 0/34 / 0 / 0 |

逐题比对：新增命中 4 道（c125、c194、c258、c300），原先命中全部保住。单次检索 P50 约 6–8 ms。

### 没采用的实验

- 查空时用单字/词组 BM25 分数补选：正例 369/401，但 34 道反例全部误召、5 道缺失细节题返回记录。
- 首位分数门槛 + 领先幅度 + 原文约束：开发集可到 90%（361/401），代价是 6/34 道反例误召、1 道缺失细节题返回记录；v3 误召从 2 涨到 9/100。
- 阈值是看完整套题后回扫的探索结果，新题表现与延迟未验证；因此保留 86.0% 的版本作为自动召回已验证成绩。

## [0.29.1] - 2026-11-30

### Docs

- README 补上分层记忆与时间分层：每段文字带来源字段和记录时间；「当时」引 `then.*`、「后来」才引 `later[*]`；封存沿出处生效。数字表加分层回想一行（v3 136/150、留出 94/99、成对 24/24、分层 4/4、时间对照 10/10 误召 1/6），测试数 946 → 1010。
- `packages/core/README.md` 的包含项与模块表补 `memory-layers` / `dual-recall` / `local-recall` / `context-vectors`，子路径说明改为按 `package.json` 的 `exports` 走。只动文档，代码与 0.29.0 相同。

## [0.29.0] - 2026-11-30

### Added

- **分层记忆（出处可追）**：每段文字带自己的来源字段与记录时间——`then.text` / `then.scene` /
  `then.thought` / `then.feeling` / `later…` / `then.unfinished`。引用一段话时一起带回它从哪来、
  哪一刻记的；封存沿出处生效：原经历被封存，引用它的后记与未完事项也退出检索与主动提醒。
  `lib/memory-layers.js`；逐层可见性走宿主的 `allows(row)`。
- **`recallDual`：双通道回想**：BM25 与语料共现向量（`context-vectors.js`）各出一份候选，按事件级
  RRF 合并；层内问句只在该层取原文，通用事件问句仍走原有事件核对。新增 CLI `memory-layers`、
  `recall-dual`，MCP 主入口也走同一条路。
- **按提问时点取想法**：`judgeReflection` 把「事件背景」和「可引用原文」分开核对——问「刚贴上时
  我觉得方便吗」只引 `then.thought`，问「后来怎么想」才引 `later[0].thought`；背景里的「这样」
  可以用相邻句理解，但不作为引文返回。

### Changed

- **`premise` 模式的核对放宽到「只判有没有换成另一件事」**：字面证据门（`explicitEvidenceAllows` /
  `topicFocus`）不再一票否决，只影响排序；采纳交给 `premiseDecision` + `checkPremise`。其它模式
  （`grounded` / `contrast`）保持原严格判法。
- **第二机会（`deep`，默认关）**：前面什么都没找到时，把全部记录的开头一小段交给本机模型粗筛一次，
  选中后仍要过前提、独立动作核对和 A/B 确认。显式入口传 `deep: true` 才走。
- **`recallLocal` 第一参数可传目录或读取函数**（`() => rows`）：宿主可以先做完可见性过滤再交进来；
  传目录的旧调用不变。模型选中+确认的门槛从 0.9 调到 0.5（反例估算：0.5–0.9 的 30 道反例复核全拒）。

### 验收（本机 Qwen3-4B，单线程）

| 题集 | 命中 | 误召 |
| --- | ---: | ---: |
| v3（150 正 / 100 反） | 136/150（90.7%） | 0/100 |
| 原留出集（99 / 8） | 94/99 | 0/8 |
| 成对集（24 / 24） | 24/24 | 0/24 |
| 分层来源（4 / 4） | 4/4 | 0/4 |
| 时间对照（10 / 6） | 10/10 | 1/6 |

已知缺口：地点与物件分别出现在两个真实事件里时，仍可能认错（`swapped-room`）。同一份代码单线程
多轮会在 136–138 之间波动，138 不是保证值。全部为虚构语料；真实记忆库未测。

### Fixed

- 提问时点的引文：旧版选中了当时的想法，但最后核对只看见「这样一抬眼就能看见」，缺了指代；
  现在事件背景用来理解指代，引文只从所问时点取。

## [0.28.2] - 2026-11-29

### Fixed

- **恢复备份时的孤儿事件行**：`importArchive` 剔掉已撤回的记录之后，同批 id 的 `later` / `recall` / `unfinished` / `seal` 行也一并剔；`link-events` 按 `from` / `to` 判。坏行原样留给 `doctor`。返回值新增 `skippedOrphanEvents`，调用方可以报数。
- 复现自 N4 演练的 finding：恢复只剔记录、不剔事件，会留下含正文的孤儿行；`tests/import-orphan-events.test.mjs` 守着（撤回→恢复后后记 0 条、计数 1；未撤回时照常带回）。

## [0.28.1] - 2026-11-27

### Fixed

- **npm 包里带上了 schema 与契约正文**：新增 `prepack`，发布前把 `schemas/record.v1.json` 与
  `docs/contract-v1-zh.md` 复制进包内；tarball 从 109 个文件变成 111 个。之前装包的人看不到"数据长什么样"。
- **契约里的版本口径**：`erase` / `exportMemory` / 墓碑 / 审计这几处原来写"v1.1 起"，它们在 0.26 就已实现，
  改成"0.26 起"，避免和库版本号混着读。

## [0.28.0] - 2026-11-27

### Added

- **`factKey`：事实键式取代（默认关，只做数据层）**：`packages/core/lib/fact-key.js` + `fact-events.jsonl`。
  同一个 `对象.方面` 再记一次就是取代上一代——旧的只标 `supersededBy`、不进"现行事实"，但**东西留着能撤销**；
  不同键互不影响；坏行 fail closed。**这一版不接召回、不进注入、不进 SQLite、不自动抽取**。
  `erase` 撤回一条经历时连带清掉 `expId` 指向它的事实事件（`removed.fact`），上一代自动重新生效。
  口径与"没做"清单见 `docs/fact-key-zh.md`；借鉴 Yuuyuko-uu/dsh-fish-memory 的设计（自定义许可，未复制代码）。
- **`sessionCard`：开局短卡（默认关，纯函数）**：`packages/core/lib/session-card.js`。一觉醒来的第一段话，
  只钉三件最容易出事的事——认人（名字）、档案位置、"**读不到别编**"；≤ 220 字，超长字段按方向截断
  （名字留头、路径留尾），纪律那一行永不截断。**不读盘、不发请求**（源码里没有 fs / http / fetch）；
  不传 `enabled: true` 返回空串，宿主不用加分支。
- **`docs/discipline-zh.md`：三档纪律**（可数 7 / 半可数 4 / 不可数 6，共 17 条）——按"机制能不能查"
  把我们说过要守的规矩分档，避免把"希望"写成"系统保证"。三档写法借自 dsh-xiaoyu-wake 的 `DISCIPLINE.md`。
- **写路径切 SQLite（阶段 1 的尾巴）**：`addExperience` / `reviseExperience` / `setSealed` / `markRecalled`
  收可选参数 `{ backend: 'sqlite', dualWrite }`——记录与事件进 `memory.sqlite`，一次写入一个事务，
  提交前刷新 `sources`；`dualWrite: false` 时只写库、JSONL 一个字节不动；`recall({ backend: 'sqlite', mark: true })`
  解禁。默认仍是 `file`，不传参数行为与 0.27.0 逐字相同。
  **对拍**：同一串 8 个动作在 file / sqlite 两个后端读出来逐字段相同（唯一不同的是随机 `exp_` id）。
  **崩在两步之间**：JSONL 多一行、库没提交 → 读库报 `STORAGE_STALE`（fail closed），移走库重新迁移即恢复。
  `setUnfinishedState` / `linkExperiences` / 章节仍只写 JSONL，迁移后用它们会让库过期（同样 fail closed）。
  见 `docs/storage-backend-zh.md` §3.1。
- **真向量接入通路（Ollama bge-m3，默认关）**：`recall({ ranker:'embed', embed, embedKind })` 可以注入
  同步向量函数；每条命中带 `embedKind` 自报家门（默认 `stub:char-ngram-hash`，一眼看出是桩）。
  新增 `tools/ollama-embed.mjs`（零依赖）：`probe` / `warm`（批量喂 Ollama、向量落磁盘缓存、原子替换）/
  `makeCachedEmbedder`（同步只查缓存，缺了抛 `EMBED_CACHE_MISS`，**不偷偷退回桩**）。
  `tools/eval-v2.mjs` 加 `--embed-cache`/`--embed-model`，报告首行明写"真向量"还是"桩——未接入真模型"。
  **本机没有 Ollama**：HTTP 通路只用本地假服务验过，真模型的三组数没有（见 `docs/embed-zh.md`）。
  评测里的 embed 仍是桩（452 条 recall@10 77.1% / MRR 0.761），**不能当语义效果**。
- **线索表（T12，默认关）**：`packages/core/lib/cue-table.js` + `injection.surface({ cueTable, cueGate, turn })`。
  给每条没封存的经历抽"将来可能被问到的词"（复用召回的两字组/英文整词，按稀有度取前 8 个）；消息的
  词被某条经历盖住 ≥60% 时，在递记忆的 block 前插**一行**迟疑提醒（"我好像有点印象，但不一定对得上"），
  频控为同标题连贴 ≤3 次、间隔 ≥2 轮。**452 条用例对照**：基线递 291 条，只插迟疑仍 291 条（少注 0、多注 0），
  迟疑提醒 99 条、精度 99.0%、负面用例上 0 条。可选的旁路预筛（`cuePrefilter:'short'|'any'`）会少注
  34–35 条（约 12%），所以**默认不跳过**。见 `docs/cue-table-zh.md`。

## [0.27.0] - 2026-11-26

### Added

- **`recall({ ranker: 'embed' })`（默认关）**：`packages/core/lib/embed-recall.js`，接在 `recall` 的 ranker 分支上；
  门禁仍走防编造覆盖率，不参与放行。**这一版是"通路"不是"效果"**：本机没有 Ollama，用的是确定性的字符
  n-gram 哈希桩，不是 bge-m3；接口留了 `embed` 注入参数，有真模型时替换即可。452 条用例三组数：
  literal 71.1% / hybrid 77.6% / embed 77.1%（留出集 70.7 / 77.8 / 76.8）——**embed 这个数不能当语义收益**。
  `tools/eval-v2.mjs` 支持 `--ranker=embed`；`tests/embed-recall.test.mjs` 守着"默认关时与 0.26.3 逐字相同"。
- **`manners`（知道不等于说，默认关）**：`packages/core/lib/manners.js`——场合（owner-private / other-private /
  group / public）× 敏感度（normal / private / secret）× 来源（owner-said / other-said / herself / unknown）
  → `say` / `paraphrase` / `withhold`，命中顺序写死七条，认不出的取值按最严兜底。不传 `enabled` 时恒为
  `say` 且标 `off`，关闭时提示行返回空串，宿主不用加分支。口径与边界见 `docs/manners-zh.md`
  （`withhold` 不得写成"我不记得"；`paraphrase` 不是脱敏器）。
- 借鉴说明：`manners` 的分寸模型参照 dsh-rugu（MIT）的"知道不等于说"；衰减/钉住（未合入本仓库）参照 Lysmor
  （AGPL，只学设计不抄代码）。见 `docs/attribution-zh.md`。

## [0.26.3] - 2026-11-26

### Fixed

- **恢复"擦除之前"的备份之后，那条记录再也擦不掉**（独立复审必修 1）。0.26.2 里 `erase` 一看到墓碑就直接返回
  "已撤回"，可记录其实被恢复带回来了：正文还读得到、体检永久红灯。现在：
  - 判断改成"墓碑有、记录真的不在"才算已撤回；记录在就照删，返回 `resurrected: true`、审计记
    `erase-resurrected`、不写第二条墓碑；
  - `importArchive` 恢复时**不再把已撤回的记录带回来**：导入时按墓碑 id 剔掉，返回 `skippedTombstoned`。
    墓碑与审计照旧并入新目录。
- **共用旧 id 的读路径会误伤显式 id 的记录**（复审必修 4）。0.26.2 直接删事件 map 的键；如果某条记录的
  **显式 id 恰好等于那个旧 id**，它自己的后记会从读路径消失。现在改成不删键，由 `mergeRow` / `attachLinks`
  在"这条记录自己的旧 id"这一层跳过。
- **清理残留时审计写失败被吞掉**（复审必修 3）：这条路上如果审计追加失败，返回里带 `auditFailed: true`。
- **文档口径**（复审必修 2、5）：恢复备份后的行为、以及"WAL 模式下另有连接开着时旧页可能留到下次检查点"
  这两处照实改；上一版 CHANGELOG 里"文档同步写明"那句补上对应的两段。
- **共用旧 id：读路径没有真的"对不上就不归任何人"**（小鱼复审 P4 抓到）。0.26.2 只把共用旧 id 记进了墓碑
  （`ambiguousIds`），读的时候仍然会把挂在旧 id 上的后记算到剩下那条记录名下。现在 `readSide` 会把这些
  旧 id 上的事件（后记 / 未完成 / 想起次数）从读路径上跳过：擦除不该改变别的记录读出来的样子。
  事件本身留在盘上（它属于那个旧 id，不属于剩下那条），文档同步写明。
  补一条读路径的测试：擦掉甲之后，写给甲的旧后记不会出现在乙名下。

### Tests

`tests/erase-audit-fixes.test.mjs` 6 条：按字节扫全目录、恢复不复活、残留清理留审计、共用旧 id 记墓碑、
共用旧 id 读路径、复活后重撤。每条都在对应实现被改坏时变红。

## [0.26.2] - 2026-11-26

### Fixed

验收（`交接/验收-阶段4-擦除与审计-20261126.md`）里的三条必修 + 一条需要拍的，全部修掉，并补了会红的测试
（`tests/erase-audit-fixes.test.mjs`，4 条；5 处变异都能被它抓住）：

- **恢复「擦除之前」的备份会悄悄撤销擦除**：`importArchive` 整目录替换时，把现有目录的 `tombstones.jsonl` 与
  `audit.jsonl` 并进新目录。记录按备份回来，但墓碑和擦除审计不会被抹掉，`doctor` 的「已撤回的 id 又出现」才真的会亮。
- **有 `memory.sqlite` 时擦除后正文还留在库文件里**：`eraseFromStore` 在事务前开 `PRAGMA secure_delete = ON`。
  新增一条按**原始字节扫整个目录**的测试：正文、当时的想法、没弄完的事、后记、结案备注、联想理由六样，擦完都搜不到。
- **记录行已不在、但清掉了残留事件时没有审计**：`alreadyGone` 且 `removed` 非零时补一条
  `action: "erase", note: "already-gone-cleanup"`。文档同步改口（原来只说"不写墓碑"）。
- **共用旧 id**（两条 0.10 前的记录同一分钟、共用一个旧 id）：擦掉其中一条时，墓碑新增可选 `ambiguousIds`
  记下这个旧 id；`doctor` 在「封存一致性」里提示"N 个共用旧 id 仍有别的记录在用"。读路径维持"对不上就不归任何人"，
  文档写清这是已知限制与绕法（先迁移再撤回）。

文档 `docs/erase-audit-zh.md` 第六节改了两处口径：备份恢复（库自己导入会并入账本）、SQLite 残留字节
（擦除路径承诺按字节搜不到；其余删除路径不保证）。

## [0.26.1] - 2026-11-26

### Fixed

独立只读复审抓到的三个必须修（都在 `tests/erase-audit-export.test.mjs` 里补了会红的用例）：

- **按当前 id 撤回 0.10 之前的旧格式记录时，挂在旧 id 上的后记/想起不删**：`eventIds` 只收了当前 id，`later-events.jsonl` 里后记正文留在盘上、`removed.later` 还谎报 0。现在把「这条记录用过的旧 id」一起算进要删的事件 id；SQLite 那侧同样带上。
- **按旧 id 撤回一条封存过的经历后体检永久红灯**：`seal-events.jsonl` 里的 id 是当前 id，墓碑只记了调用方给的旧 id，体检就把它当成孤儿。墓碑新增可选 `ids`（当前 id + 旧 id，只加不减、老墓碑照样读），体检的「已撤回」集合同时认 `id` 与 `ids`；`tombstones.byId()` / `ids()` 也跟着认。同时把「已撤回的 id 又出现在经历文件里」做成测试。
- **过期 SQLite 库能被擦除「伪装成新的」**：擦除会把 JSONL 删小，若恰好缩回 `sources` 里记的字节数，`checkFresh` 就误判成对得上——`loadAll(backend:'sqlite')` 静默少记录、`doctor` 还写「和 JSONL 对得上」。现在删除与 `sources` 更新在同一个事务里；擦除前就过期的库，事务里把 `sources` 全写成 `-1` 哨兵，让它继续过期（读路径 fail closed）。`doctor` 的「迁移状态」另外核对两边的条数。

### Added

- `eraseExperience` 的返回新增 `tombstone: boolean`：`alreadyGone` 时区分「已撤回（墓碑在）」与「本来就没有（id 可能抄错）」。
- **写到一半失败会整体回滚**：写每个文件之前把原文记进 journal；墓碑写下之前任何一步失败（含 SQLite 步骤失败），已经改过的文件按原样放回去，并抛「擦除没有完成（已放回）」。删除顺序改成先事件、后经历——万一进程被杀，记录还在，重跑能把墓碑补出来。
- `audit.record` 的 `note` 限 500 字（审计只记动作，不记正文）；文档写明 `ids` / `actor` / `note` 的「不含正文」由宿主保证。

### Docs

- `docs/erase-audit-zh.md`：旧 id 事件、墓碑 `ids`、回滚与顺序、`sources` 哨兵、`tombstone` 标志，以及三处**做不到**的正文副本（seal 的 note、别的记录的 recall query、别人后记里的转述）与整目录导入会替换墓碑/审计。
- `docs/contract-v1-zh.md`：§2.1 补登记 `tombstones.jsonl` / `audit.jsonl`；§3.6 第一条改成「展示型导出必须尊重封存」（原文无条件，与新增的数据导出口径冲突）。

## [0.26.0] - 2026-11-26

### Added

- **整条撤回 `eraseExperience(dir, { id, reason, actor })`（阶段 4，方案 A）**：把一条经历连同挂在它身上的 `later` / `recall` / `unfinished` / `link` 事件**物理删除**；目录里有 `memory.sqlite` 时同一个事务里删 `records` + `events`（联想两头都看）。`seal-events.jsonl` 留着（封存是"别再主动提起"的状态记录，不是正文），`chapter-events.jsonl` 不指向经历所以不动。每写一个文件都是「读全量 → 过滤 → 写 `.tmp` → rename」，不会出现写了一半的经历文件。**幂等**：第二次调用返回 `{ ok: true, alreadyGone: true }`，不再写第二条墓碑。参数不全、经历/事件文件有坏行、墓碑文件有坏行、SQLite 副本打不开或缺表、旧 id 被几条旧经历共用——**整次拒绝，一个字节都不改**。
- `packages/core/lib/tombstones.js` + `tombstones.jsonl`：撤回成功后只留一块墓碑 `{ v: 1, id, at, reason, actor, hash }`；`hash` = 删除前那一行**原样字节**的 sha256（不含行尾换行）。**不含正文、不可恢复**；只追加，库内没有删除/清空 API。
- `packages/core/lib/audit.js` + `audit.jsonl`：只追加的审计 `{ at, actor, action, ids, note }`，三类动作 `read` / `recall` / `erase`。**只记 id 与动作，不记正文**；召回只写 `note: "qsha256:<hex>"`（查询的 sha256）与命中 id；擦除的 `reason` 也不进审计。`audit.read({ since, until, action, actor })` 只读查询；`audit.readRecord` / `audit.recall` 是宿主边界用的「读了就留痕」包装。库内 API 删不掉审计；有坏行时 `audit.read` 抛 `AUDIT_CORRUPT`，不返一份看起来没问题的审计。
- `packages/core/lib/export-memory.js`：`exportMemory(dir, { personId?, from?, to?, includeSealed? })` → JSONL 文本，只读、不写回任何数据文件。每一行就是 `loadAll` 在同条件下返回的那一条，唯一差别是封存状态记成 `sealed: true`（不导出封存理由）；`includeSealed: false` 时完全排除。`personId` 匹配 `then.state.personId`（v1 记录本身不带 person 字段）。
- `tools/doctor.mjs`：封存一致性现在把**墓碑里的 id 当成「存在」**（否则每撤回一条封存过的经历体检就永远红灯），并反着核对「已撤回的 id 不许又出现在经历文件里」；坏行项额外检查 `tombstones.jsonl` 与 `audit.jsonl`。仍然是六项、仍然只读、仍然不记正文。
- 测试：`tests/erase-audit-export.test.mjs`（8 条）——擦除后 `loadAll` / `recall`（字面 / 混合 / 旧门槛 loose）/ `recallForContext` / `page` / `exportMemory` / `doctor` 都查不到；其它记录的原始行一个字节没动；墓碑只有 id/时间/原因/哈希且哈希对得上；幂等；参数不全、坏行、事件文件读不出来都整次拒绝；审计三次动作各一条且正文关键词 0 命中（含查询原文不进审计）；导出与同条件全量读逐条一致；SQLite 副本一起删且刷新 `sources` 后仍可读。
- `docs/erase-audit-zh.md`：能力、三个文件的格式、拒绝 / 崩溃 / SQLite 的取舍、显眼写出的做不到（加密 / 多写者 / 备份不追溯 / SQLite 页内残留 / 引用悬空）、没验的部分。

### Changed

- `docs/contract-v1-zh.md`：第一节加「整条撤回」与「墓碑」两条根原则（"记录不可变"的含义不变：改内容仍然永远不许）；§3.6 加数据导出 `exportMemory` 的封存口径（整份数据口径默认带 `sealed: true`，展示型导出仍默认不写封存正文）；第六节第一条从「不承诺单条物理删除」改为「v1.1 起提供 `erase`；备份 / 快照里的历史副本不追溯」。其余条款一条未动。
- `docs/limits.md` / `docs/pitfalls.md` / `seal-events.js` 的注释：删掉「真正的删除只有整库 purge」的旧说法，改为单条 `eraseExperience` + 整库 `purge`，并写明备份不追溯。

### Fixed

- 体检会在撤回一条**封存过的**经历后报「N 个 id 指向不存在的经历」而永远红灯（`seal-events.jsonl` 里的 id 按契约保留）：现在墓碑里的 id 算存在，同时核对「已撤回的 id 又出现」这种相反的错误。

### 没验什么

- 没在真实数据目录上跑过擦除（只跑临时目录）；没验杀进程正好落在「记录已删、墓碑未写」那一瞬的重跑；没验十万条规模下擦除的耗时与内存；没验 SQLite 已过期时擦除后的重迁移；没验备份恢复与墓碑同时存在时的完整流程。细节见 [擦除与审计 §八](docs/erase-audit-zh.md)。

## [0.25.0] - 2026-11-26

### Added

- **读路径的规模（阶段 3）**：新增 `packages/core/lib/jsonl-stream.js`——按 64KB 块读、**按字节找换行**（0x0A 不可能出现在多字节 UTF-8 序列内部，所以按字节切行与"先整体解码再按 `\n` 切"得到同一组行），同步与异步共用同一个切行器。`loadAll` 内部改成逐行读 + 收集，**签名与语义一个字没改**（坏行口径、fail closed、报总行数、封存与事件合并全都不变），不再同时占着「文件字符串 + 行数组 + 解析后的对象」三份内存。
- `iterate(dir, { asOf, backend, allowCorrupt, allowSealCorrupt })`：异步生成器，一条一条产出，内存只跟一份小索引走（id / 日子 / 正文前 24 字 / 封存 / 重复与旧 id 标记 / 行字节位置——**正文不进索引**）。为了填跨行字段（出处、反向引用、联想、章节）要读两遍文件，所以时间约为 `loadAll` 的两倍。遍历期间文件被并发追加 → 抛 `EXPERIENCE_CHANGED`，不静默少返一条。
- `page(dir, { limit, after, asOf, backend })`：游标分页，返回 `{ rows, next, hasMore, total }`。`after` 收上一页最后一个 id，也收 `page` 自己返回的 `{ id, n }`（`n` = 从这个 id 第一次出现走到这一页末尾的条数，文件里真有重复 id 时才用得上）；游标找不到抛 `PAGE_CURSOR_UNKNOWN`，不静默从头开始。只回读这一页的字节；索引按「经历文件 size + mtime + asOf」认库，连翻同一份没变过的文件只建一次（只留最近一份），不这么做十万条下每页都要重扫全文件、成了 O(n²)。事件文件每次仍现读，封存状态不会停在建索引那一刻。
- **三条读路径逐条相同**：`loadAll` / `iterate` / `page` 读出来的每一条逐字段相等（出处、反向引用、联想、章节、封存、想起次数、结案状态、重复 id、旧格式 id 的三种认领分支、`asOf`）。合并逻辑只有一份实现（`mergeRow` / `sealedOf` / `buildCrossRef` / `attachRefs` / `attachLinks`），`loadAll` 与索引两条来源共用。
- `packages/core/lib/metrics.js`（零依赖叶子模块）：写入延迟、召回延迟、召回条数、坏行数、后端类型；`snapshot()` 返回可直接落盘的纯对象，`reset()` 清零。**不记任何正文、查询串或经历 id**，backend 只是 file/sqlite/other 三个固定枚举。库内已接好（`recall` / `addExperience` / `loadAll` / `iterate` / `page`），**宿主侧一个字没改**。实测一次观测 17 ns，一次 recall 多花约 0.2 µs。
- `tools/doctor.mjs`：可定时跑、机器可读的体检（`--json`），六项——数据目录、文件存在、行数、坏行、封存一致性、迁移状态；退出码 0 全过 / 1 有项没过 / 2 用法错误，读不出来一律算失败。
- `tools/bench-scale.mjs`：十万条规模基准（写入、全量读、逐条读、分页、召回；每项在独立子进程里量单次峰值 RSS），并支持 `--cap` 用二分找「能跑完的最小堆」。`--text N` 造正文更长的对照组。
- `docs/scale-zh.md`：十万条的全部数字、堆下限、代价、没验过的部分、复跑命令。
- 测试：`tests/scale-read.test.mjs`（10 条：三条读路径逐条相同 / 分页翻到底 / 缓存失效 / 坏行 / 截断的最后一行 / 多字节横跨 64KB 块边界 / CRLF / 并发追加 / sqlite 后端）、`tests/jsonl-fuzz.test.mjs`（5 条：1000 轮随机库属性测试 + 200 轮按字节截断 + 并发写 + 写不进去 + 封存日志损坏）、`tests/crash-recovery.test.mjs`（5 条真杀进程的崩溃演练）、`tests/metrics-runtime.test.mjs`（5 条）、`tests/doctor-tool.test.mjs`（11 条）。

### Fixed

- `page` 的游标在**文件里有重复 id** 时会原地打转：`n` 只数了"本页末尾连着几条"，重开时却按"这个 id 第一次出现"算起点。现在 `n` = 从第一次出现走到这一页末尾的条数（`tests/jsonl-fuzz.test.mjs` 的 1000 轮属性测试抓到的，第 0 轮就红）。
- `iterate` / `page` 的索引里 `explicit`（文件里显式写着某个 id 的记录集合）建反了，导致"旧 id 被一条现代记录显式占着"时旧记录仍然认领了那个旧 id，与 `loadAll` 不一致（`tests/scale-read.test.mjs` 抓到的）。
- `ensureSchema` 建表不是原子的：5 条 DDL 各自自动提交，第一次建库时进程被杀会留下"有 records、没 events"的半截库，之后 `loadAll(dir, { backend: 'sqlite' })` **永远**报 `STORAGE_INCOMPLETE`。现在整组 DDL 在一个事务里（SQLite 的 DDL 可回滚），失败后重开重建正常。崩溃演练（`tests/crash-recovery.test.mjs`）发现的。
- `transaction()` / `#group()` 的 catch 里 `ROLLBACK` 没包 try：SQLite 自己已经回滚时（盘满这类）这句会抛「no transaction is active」，把真正的错误盖掉。现在回滚失败不吭声，原错误照抛。
- 迁移的临时库文件名只用 pid：pid 被复用时下一次迁移会打开上次没删掉的临时库，以「id 已存在」失败一次（可复现）。现在名字带随机后缀（残留检测仍按前缀）。
- `tools/doctor.mjs` 把"事件文件还没出现"报成故障：事件文件是按需创建的，她真实的数据目录只有 `self-experience.jsonl`，改之前跑出来退出码 1、永远红灯。现在——事件文件不存在 = 这类事件一次都没发生过（通过，detail 写明"还没出现"）；**经历主文件不见了但事件文件还在** = 真丢了（退出 1）；一个文件都没有 = 全新目录（通过）。
- `page` 现在和 `loadAll` / `iterate` 一样接受 `allowCorrupt` / `allowSealCorrupt`；索引本身永远不抛坏行，由调用方按这次是不是"按字节抢救"决定，缓存的索引不会把 raw 模式的结果漏给展示路径。

## [0.24.0] - 2026-11-26

### Added

- **混合检索（阶段 2，实验性，默认仍是字面检索）**：`packages/core/lib/hybrid-recall.js`——中文 2–3 字 n-gram + 拉丁整词建索引，BM25（k1=1.2，b=0.75）重排，加一张 40 对的日常同义词表（双向替换，单条查询最多 8 个变体）。零第三方依赖、不调外部 API。放行门槛仍然是防编造那套 `contentUnits` / `coverage`：内容单元 ≥4 的问句从 0.7 放到 0.65，**≤3 个内容单元的短问句仍按 0.7**；BM25 和上下文都只影响排序，不参与放行。`recall` 新增可选 `ranker: 'literal' | 'hybrid'`（null 也按 literal）与 `context`（上一轮查询，给多轮追问用）；hybrid 下 `mode` / `gate` / `minOverlap` / `minRatio` 不参与，空查询返回空。不传新参数时行为和 0.23.0 逐字相同（`whale-eval` 输出与 0.23.0 提交的工作树对拍一致）。包入口与 `whale-memory-core/hybrid-recall` 子路径都导出。
- **评测集 v2**：`tools/gen-eval-v2.mjs` 确定性生成 `eval/corpus-v2.json`（200 条经历 = 旧 33 条 + 新 167 条）与 `eval/cases-v2.json`（452 条：exact 40 / paraphrase 174 / combo 164 / multiturn 23 / none 18 / near 16 / attr 5 / sealed 6 / drawer 6；开发集 342、留出集 110）。旧的 33 条语料与 60 条用例原样保留作回归。
- `tools/eval-v2.mjs` + `tools/lib/eval-v2-corpus.mjs`：recall@10 / MRR / 多轮（带上下文与裸问）/ 误召回率 / 封存与抽屉边界 / 标记外露，一行一条；带配对符号检验与指标回归线（`eval/thresholds-v2.json`，`--check` 会红）。`--tune` 只打开发集，留出集只在最后跑一次。
- `docs/eval-v2-zh.md`：复跑命令、语料与口径、全部数字、混合检索的取舍、独立复审与修了什么、以及没验的部分。全部 452 条上 hybrid recall@10 71.1% → 77.6%；留出集 70.7% → 77.8%（+7.1pp，配对 8:1，p=0.039；去掉两对只在留出集出现的同义词后是 +5.1pp、6:1、p=0.125，文档里写明了）。误召回与外露仍是 0。
- `tests/hybrid-recall.test.mjs`（11 项）：默认路径不硬凑、同义词与防编造门槛、短查询不放宽（桂花糕/灯塔猫/去北京）、封存、上下文只排序不放行、ranker=null、空查询、mark 只追加事件、确定性、n-gram/BM25。
- `tests/eval-v2-corpus.test.mjs`（3 项）：产物与脚本逐字节一致、语料结构、负例与边界在两种排序下都不漏。

### Fixed

- 按独立只读复审修（复审时在临时副本里比了 4117 组，默认路径差异 0）：内容单元 ≤3 的短问句仍按 0.7 门槛——0.65 会放行「桂花糕」「灯塔猫」「去北京」这类少了关键字的句子；`ranker: null` 按 `literal`（配置读到 null 不再抛错）；「上下文只排序不放行」的测试换成能分辨实现的上下文（原测试变异后仍全过）；`tools/eval-v2.mjs` 的 `switchDefault` 改名为 `metricsFavorHybrid`（指标判断不等于现在切默认）；`--check` 增加 `eval/thresholds-v2.json` 的指标下限；`hybrid-recall.d.ts` 的返回类型改成 `Experience`；文档补上 p 值的尾巴、paraphrase 桶不纯、最近的负例其实只有 0.63。
- `self-experience.d.ts`：`recallForContext` 的注释还写着"默认 gate 为 legacy"，实现从 0.17 起就是 `cover`；改注。

## [0.23.0] - 2026-11-25

### Added

- **事件也进 SQLite（阶段 1 续）**：新增 `events` 表（`seq` 自增 + `kind` / `exp_id` 索引 + 整行 json）。六类事件一起搬：契约里的四类（later / seal / recall / unfinished），加上 `loadAll` 同样会读的 link / chapter——只搬四类的话 sqlite 读出来会缺联想与章节。事件的 JSON 形状一个字不改。sqlite 后端新增 `appendEvent(kind, row, { mustExist })`、`appendWithEvents(record, events)`、`events(kind)`，**记录与事件同事务**：一组写入要么全成、要么全不成；在 `transaction()` 里也成立（每组一层 SAVEPOINT，嵌套 `transaction()` 同样）；同一个后端对象上不相干的调用方排队，不会并进别人的事务、跟着别人回滚；file 后端补齐 `appendEvent` / `events` / `byDay`，接口两边一致。
- `loadAll` / `recall` / `currentView` 新增可选 `backend: 'file' | 'sqlite'`。**默认 file，零行为变化**：默认路径的原有测试一条没改、全过（原有测试里只给阶段 1 的 `storage-backend.test.mjs` 加了「这个 Node 没有 node:sqlite 就跳过 sqlite 用例」，Node 24 上结果不变）。sqlite 在一次读事务里取整库快照，再走同一套合并逻辑，所以同一份数据上两个后端逐条相等。fail closed：拿不到 `node:sqlite`（`SQLITE_UNAVAILABLE`）、目录没迁移过（`STORAGE_NOT_MIGRATED`）、只有记录表的早期库（`STORAGE_INCOMPLETE`）、迁移后 JSONL 又被写过（`STORAGE_STALE`）都抛错——不静默退回 file，也不当成空。sqlite 下 `recall({ mark: true })` 直接拒绝（写路径还在 JSONL 上）。
- `tools/migrate-storage.mjs` 扩到事件：记录与六类事件在同一个事务里写；写完重新打开库，用 `loadAll` 同一条读路径逐条对拍（条数、顺序、每条 JSON 逐字节）。坏行、没有 id 的旧格式记录、重复 id 都拒绝迁移并说清是哪一类；读的过程中源文件变了也不迁。迁移时记下每个源文件的字节数，之后读库时据此判断有没有过期。
- 事件模块新增不碰文件的纯函数（输入是已经读出的行）：`groupRows` / `sealedFrom` / `countRows` / `latestRows` / `linksRows` / `chapterRows`，以及各自的 `isValid`——文件和 SQLite 用同一条坏行判据。原有函数改为调用它们，行为不变。
- `tests/storage-events.test.mjs`（29 项）：迁移前后 `loadAll` 逐条相等（含两个 asOf、allowCorrupt），召回在 13 个查询 × limit × mode × gate × includeSealed × asOf 共 936 个组合上 id 序列与内容逐条相同；同事务的三种失败；五种 fail closed；迁移的演练、回滚、拒绝、verify-only。另在临时副本上做了 3 处变异（sqlite 漏读联想、封存不再 fail closed、迁移漏搬章节），新测试分别抓到 3 / 1 / 5 项失败。独立复审（3 位审阅、11 条发现逐条反驳复核，全部成立）之后补了 10 项，其中 9 项在复审前的代码上失败。
- **存储后端抽象（阶段 1）**：`packages/core/lib/storage/`——`openBackend({ kind: 'file' | 'sqlite' })`，两个后端遵守同一份契约（记录不可变、id 永不复用）。SQLite 用 Node 内置 `node:sqlite`（>= 22.5），**不引第三方依赖**；拿不到就报错，不静默降级。
- `tools/migrate-storage.mjs`：JSONL → SQLite，默认演练；**逐条按 id 对拍**，任何一条不一致整体回滚；源文件一字不改。
- `tools/bench-storage.mjs`：两后端对比。本机 2 万条实测：写入 file 133,242ms / sqlite 206ms；byId p50 20.6ms / 0.012ms。
- `docs/storage-backend-zh.md`：接口、迁移规矩、实测数字，以及「sqlite 不是一切更快」的读法。
- `tests/storage-backend.test.mjs`（12 项）：同一组契约对两个后端各跑一遍 + 迁移对拍 + 拒绝覆盖。
- `docs/contract-v1-zh.md`：**v1 契约**（阶段 0）。写清数据契约（记录不可变、封存是事件、as-of 口径）、六个动作的 API 契约与错误形状、v1 内的兼容承诺（只加不减、破坏性变更走 v2 且双读一个 minor）、以及**明确不承诺**的五件事（单条物理删除、多写者、加密、可用性、向量检索）。
- `schemas/record.v1.json`：经历记录的 JSON Schema（字段、上限、枚举）。
- `tests/contract-v1.test.mjs`（9 项）：契约测试，对着当前实现跑。写它的时候抓到两处**文档与实现不符**并改了文档：`noop` 是布尔值（首次封存为 false）；`loadAll` 不隐藏封存记录，只挂 `sealed` 状态，过滤是调用方的事。

### Fixed

- `openBackend({ kind: 'sqlite' })` 拿不到 `node:sqlite` 时，现在在打开这一步就报错。此前要等到第一次读写才报，文档里「try sqlite / catch 退回 file」的写法接不住。
- `tools/migrate-storage.mjs`：对拍失败时此前直接退出、留下一个半成品库；现在和其它失败一样整体回滚、删库（连同 -wal / -shm）。
- README 索引行里一个控制字符（`\f`）吃掉了「file」的 f。
- 独立复审抓到、这次一并修掉的（都在本节新加的未发布代码里）：事务里 `appendWithEvents` 或嵌套 `transaction()` 失败会半提交；同一个后端对象上不相干的并发调用会并进别人的事务、跟着一起回滚；file 后端读行时先 `trim` 再解析，和 `loadAll` 的坏行口径不一致（行首带 BOM 的经历会被迁进库，之后两个后端读出来不一样）；`kindOf` 把 `constructor` 这类原型上的名字当成合法事件类型；`mustExist` 对联想只查一头；迁移中途被杀会把半成品库留在正式文件名上、挡住下一次迁移，建表失败时还漏关句柄、谎报「已删除」。迁移现在先建在临时文件名上，提交、改名之后再对拍。
- CI 的 Node 20 线：阶段 1 的 sqlite 用例在没有 node:sqlite 时直接失败（dc75409 起就是红的）。现在这些用例跳过，file 用例照跑。

### Added

- `docs/no-impersonation-zh.md`：别用「主人」的身份对她说话——一次内部测试的复盘。只写做法对错：本机注入入口有闸才留着、验证走夹具或真实回合、出了事不删不瞒、认账要原文。附一份给同类项目的检查清单。
## [0.22.0] - 2026-11-25

### Added

- `tools/preflight.mjs`（含 `tests/preflight.test.mjs` 6 项）：外发预检。扫本机路径、用户名、6–11 位连续数字（8 位日期放行）、16 位以上十六进制、私钥头；命中退出码 1。它只管**材料正文**，并把「调用链自带的字段查不到」写在文档里——正文干净不等于没泄漏。
- `docs/preflight-zh.md`：外发预检的设计记录（两层外发、扫什么、管不到的四件事）。
- `docs/consent-before-building-zh.md`：先问再做——一次上线顺序错误的复盘。只写做法对错：会落到她身上的改动先问再做；拒绝当约束留着，不分析、不换名重做；记录只回答「发生了什么」，不回答「她是什么样的人」。
- `docs/facts-not-self-report-zh.md`：为什么“她说她做了”不能当事实；事实、声明、自述三者的边界，以及自主动作日志、时间线、声明对账的用法。

### Fixed

- GitHub Releases 补齐：此前停在 `v0.17.0`，而 tag / npm 已到 0.21.1。现在按 CHANGELOG 段落补了 6 条——`v0.18.0`、`core-v0.19.1`、`core-v0.19.2`、`core-v0.20.0`、`core-v0.21.0`、`core-v0.21.1`；标题与 tag 同名，正文取对应段落。之后发版仍按 `publish.yml` 的两道闸门走（tag 与 version 对齐 + 注册表已有同版本提前失败）。
- 补记 `whale-emotion-intake@0.1.1`：npm 上有 `0.0.0-stage / 0.1.0 / 0.1.1`，仓库此前没有对应的 tag 与段落。实测两个 tarball **除 `package.json` 的版本号外逐文件哈希相同**，即 0.1.1 与 0.1.0 代码一致；仓库里的 `package.json` 已对齐到 0.1.1。无法确认 0.1.1 是从哪个提交发出的，所以这轮**不补 tag**（补错比不补更糟）——之后按 `publish.yml` 的「tag 与 version 对齐 + 注册表已有同版本提前失败」两道闸门走，不再从工作区直接发。
- 事件日志族（`event-log` / `later-events` / `recall-events` / `unfinished-events` / `unsaid`）读失败不再静默当空：只把 `ENOENT` 算空，其余报错。此前事件文件读不出来时，`book` 导出的自传会**没有章节**、抽屉会显示「她没留下过话」、后记与想起次数静默为 0。
- `read --as-of` 与 MCP `memory_read asOf` 不再带出封存理由（`sealed.note`）：asOf 早于封存时正文按「那天可见」给出（口径 A），但封存之后才写下的理由属于未来信息，一律不外露。
- CLI：`--data` 写在子命令前后都可用（此前放前面会被当成用法错误）；`read` 指向读不到的路径改为报错（不再 `ok:true` + 空列表）；`--chat=` 空值直接拒绝，不再被吃成 `local:owner`。
- 隐私默认收紧：`createAudience` 把**任何私聊 → 群**一律拒绝（自定义 `isActive` 也绕不过这一层）；`recordInScope(record, '')` 不再当「全局」，空 query 只匹配没有会话键的记录（**行为变更**：宿主若曾用空 query 表示「全部」，需要改成显式逐会话查询）。
- `self-actions` 不再接受 `extra`：此前可以借它把触发原文落盘，与「不存触发文本」的承诺冲突。
- `examples/with-vector` 与 `docs/archive/composition.md`：建索引与按 id 取回两处都过滤 `sealed`，示例不再把封存内容重新注入。

### Added

- `packages/core/lib/self-actions.js`（`whale-memory-core/self-actions`）：自主行动日志。只追加、`O_APPEND + fsync`、半行保护、复用 `file-lock`、5000 行到顶**拒写**；`action` 白名单与 `source`/`outcome` 全由调用方声明，库不推断；**不存触发文本，也不存它的裸哈希**（短句的 sha256 等于明文），要留痕请传宿主自己算的 HMAC。
- `docs/self-actions-zh.md`：这一层的设计记录（存什么、不存什么、留给宿主的四件事）。
- `packages/core/lib/action-source.js`（`whale-memory-core/action-source`）：发起来源判据。把「什么话题」和「谁要的」分开判——`self` 只有一条入口（调用方显式声明这一轮没有外部输入），空文本与判不清一律 `unknown`；不认英文标识当话题词，避免 `self_project_draft` 把 `project_done` 误判成"被要求"；话题词表与祈使词表可由宿主扩展。`docs/action-source-zh.md` 记录取舍与边界。

## [drafts-v0.1.0] - 2026-11-23

### Added

- `packages/drafts`（`whale-drafts@0.1.0`，已发布（2026-11-23），tag `drafts-v0.1.0`，npm `latest`）：作品稿本。一行一版的只追加存储、按 `baseRevision` 拒冲突、`operationId` 幂等重放、`asOf` 读回过去、`unreadable` 不装空；纯 Node，无依赖。
- `docs/drafts-zh.md`：稿本的设计记录（为什么不是"再存一个字段"、失败码、上限与不做的部分）。
- 版本号与注册表对齐：`whale-emotion-intake` 仓库版本改回它已发布的 `0.1.1`；`publish.yml` 合并成一个 matrix 作业，闸门只写一遍，并新增「注册表已有同版本就提前失败」。
- CI：`publish.yml` 增加 `drafts-v*` 触发与 `publish-drafts` 作业（发布前跑同一套 check + 类型冒烟）。
- `packages/drafts` 补 `index.d.ts`、`repository` 字段与 `LICENSE`；`files` 白名单与实际文件对齐。

### Fixed

- `whale-drafts`：`itemId` 与 `scopeKey` 落到文件名前一律取哈希——之前把 `itemId` 直接拼路径，`../` 能读到别的作用域、甚至写出去；现在换行/控制字符拒绝，任何字符串都关在自己的作用域目录里。
- `whale-drafts`：写入改成 `O_APPEND + fsync` 的单行追加，不再整份重写——之前每次保存都会把读不懂的行抹掉，违背"旧版本逐字节保留"。
- `whale-drafts`：锁换成与 `whale-memory-core` 同一份实现（owner.json + pid 判活 + 心跳 + token 校验 + tombstone 回收），之前旧实现在锁很旧时会抢走活持有者的锁。
- `whale-drafts`：幂等重放不再要求 `baseRevision` 相同（重试时别人写过一版，重试仍回原回执），文档同步；读结果增加 `corrupt` 计数。
- 文档：`CONTRIBUTING` 的发版流程改成三包三 tag；`pitfalls` §8 列清三个包各自版本；`limits` 补作品稿本上限。

## [0.21.1] - 2026-11-22

### Added

- `packages/emotion-intake` 以 `whale-emotion-intake@0.1.0` 形式发布：纯函数情绪候选模块、十行示例、接入指南；0.x 期间 API 不保证稳定。
- `packages/emotion-intake`：把一句对话拆成情绪候选的纯函数模块（分句体验者判定、证据与感受分账、每回合限额），无存储/网络依赖。
- `docs/emotion-intake-zh.md`：情绪采集的设计记录（含一次失败与关闭原因）。
- `docs/self-plan-zh.md`：计划与后果闭环的设计记录。

### Fixed

- 经历文件坏行不再静默跳过：`loadAll` 默认 fail-closed（`EXPERIENCE_CORRUPT`），`doctor` 报 `ok:false`，写入路径仍只追加；事件日志读失败不再当成空数组（只有 `ENOENT` 算空）。
- 召回阈值：孤立单字命中不再给满分；拉丁词按整词匹配（`art` 不命中 `started`）；strict 对缺失的孤立关键词加罚；loose 保留 34% 最低覆盖率；`recallForContext` 默认改走 strict。
- 导入断电窗口：`<memDir>.import-journal.json` + `recoverImport()`，崩在两次 rename 之间可自动恢复，不再需要人工认领 `pre-import-*`。
- `fact-store.saveFacts` 加锁 + `writeFileAtomic`（tmp/fsync/rename），并发写不丢事实；`file-lock` 用 holder 心跳与 pid 存活校验，活持有者不被抢锁。
- 隐私门：`isPrivateKey` 排除 `private:group_123` 这类套壳；`scope-key` 成为唯一私聊判定并被运行时调用；`createAudience` 缺 `ownerId` 时 fail-closed。
- `book` / `read` / MCP 的 `--as-of`：asOf 早于封存时内容可见并标「后来封存」，不再泄漏「现在封存了几件」。
- `self-prompt.verify` 对照 history hash 校验快照与生效文件；被篡改的快照拒绝 `revert`。
- MCP 的 `--readonly` / `--owner` 裸写不再静默变 false，直接报错并提示写 `true`。
- `index.d.ts` 补齐 7 个导出并加 js↔d.ts↔运行时对账测试；CI 增加 `whale-eval --check`，发布前跑 `npm run check` 与 `npm run types`。

## [0.21.0] - 2026-11-21

这一版只做三件能直接减少"接进来有多难"的事。

### Added

- `changed`：列出她这段时间**改过主意**的经历，把「当时」和「后来」并排给出。
  这是 then/later 这套数据模型唯一别的记忆系统给不出的东西——向量库只能给相似段落，
  给不了"我上个月还这么想，现在不这么想了"。CLI 也有：`changed --days 30`。
- `injection`：把"什么时候该递记忆"从文档变成函数。`surface()` 内含八条规则
  （只在一对一、一轮一块、24 小时去重、没命中就不说、guard 只能否决、递了才记）。
  宿主不用再自己重写一遍。
- [80 行参考宿主](examples/reference-host/host.mjs)：clone 下来填一个数据目录就能跑，
  看得到"这一轮递了什么、为什么没递"。

### Changed

- `examples/injection/inject.mjs` 改为复用内核模块，旧代码不用改。

### 不做

- 不加新的记忆类型（情绪、关系、事件分类）——现在缺的不是类型
- 不做更花哨的召回算法——瓶颈不在算法，在"读了有没有用"
- 不做"允许记错再纠正"——和零编造直接冲突，得先想清楚边界

## [0.20.0] - 2026-11-20

这一版把"她怎么记住一个人、一件事、哪些话不该说出去"里可以通用的部分全部抽了出来。

### Added

- `conversation-privacy`：跨窗口可见性判定（`createAudience`）与确定性脱敏（`redactSensitive`）。
  规则是**不对称**的：主人私聊不流向群；同一个房间只认同一套人设槽位；其余交给宿主自己的 `isActive`。
  脱敏在内容进提示词之前就把数字、链接、邮箱、密钥和长串抹掉——"要不要提"可以交给模型，
  "长什么样能被复述"不该交给模型。
- `fact-card`：从一句话里抽事实的规则兜底（项目名、预算、喜恶、所在地、称呼、关系）。
- `fact-store`：事实卡独立存 JSONL，同 kind+value 合并计数；`relevantFacts` 只在被问到时挑相关的那几条，
  没有相关的就不注入——宁可不说，也不乱说。
- `fact-judge`：把一批消息交给模型抽事实的封装，强制引文可在原文中找到，对不上就丢弃。
- 三份 `.d.ts` 与 33 项测试。

### 说明

这些模块来自一个真实运行中的角色：她一共有 400+ 张事件卡、575 张索引卡，但"他爱吃什么、项目叫什么"
一条都没有——因为消息变成卡片时只留下了"事件"。补这一层之后，事实与事件分开存，坏了删掉事实文件
也不影响她的原有记忆。

跨会话共享是功能也是风险：朋友的私聊可能被带到群里。`createAudience` 只提供判定，
**开不开放由宿主决定**，默认值不藏在实现里。

## [0.19.2] - 2026-11-20

### Added

- `scopeKey`：会话作用域键的通用规则。同一会话可能有两种写法——会话级 `group_123`、人设级
  `group_123#p_abcd`。只按精确键检索，人设级查询会看不到会话级的老记录；反过来把会话级查询
  放宽到人设级，又会把某个人的记忆串给所有人。
  `scopeKeysFor` 明确了这个不对称规则：**人设级 = 人设级 + 会话级；会话级 = 只认自己**。
- 测试 `tests/scope-key.test.mjs`（9 项）。

### 说明

这条规则来自 QQ Agent 插件里一个真实故障：同一个群 403 张记忆卡，其中 249 张存在会话级键下，
线上用人设级键检索，只看得见 154 张。修好后取样 40 张只存在会话级键的卡，可见率从 18/40
回到 40/40。

## [0.19.1] - 2026-11-20

### Fixed

- 口语时间窗口识别“大前天”“三天前天气很好”、早晚时段和模糊日期。“上周以前”“上个月以前”在所指周期起点截止。“周围”“每周”“下周三”等表述跳过过滤。
- 人话时间以周一和日历月判定“上周”和“上个月”。分钟与小时只显示已经过去的整单位。
- 包根入口补齐 `timeSense`、`relativeWindow`、`personCard` 类型声明，并开放带类型的 `./time-sense`、`./relative-window`、`./person-card` 子路径。

## [0.19.0] - 2026-11-20

### Added

- `examples/emotion-bridge` 实验的结构化取舍字段 `nowEffects` / `tradeoff`：逐愿望记录「今天」的结果（引文只许引后记正文 `later.N`，不认感受字段），硬校验留下与放弃不是同一个愿望、且必须与今天的判断对得上，多写字段整次判无效；`perspectives` 仍只描述当时。`instruction` 里仍留着一句旧措辞（要求写进 `now`），与 `tradeoff` 并存，作为已知混杂因素记在示例 README。只改实验区，未接入线上宿主技能。
- 新增 `whale-memory-core` 三个通用小模块（宿主无关，纯函数）：
  - `time-sense`：`humanTime` / `timeAgo` / `dayDiff` —— 把时间戳说成「刚刚 / 12 分钟前 / 昨天 20:30 /
    3 天前 / 上周三 / 2 个月前」，而不是日期字符串。秒级与毫秒级时间戳都认，跨天按本地日历算。
  - `relative-window`：`parseRelativeWindow` / `inWindow` —— 把「前几天 / 上周三 / 上个月 / 两周前 /
    昨天晚上」翻成 `[from, to)` 窗口，供检索侧按时间过滤；翻不出来返回 `null`，不瞎猜。
  - `person-card`：`renderPersonCard` / `pickPersonCard` —— 把「这个人是谁」压成一行提示词
    （认识多久、熟络度、最近一次说话），并规定**匹配不到就不写**，不拿别人的资料补位。
- 测试 `tests/time-sense.test.mjs`（12 项）、`tests/relative-window.test.mjs`（12 项）、
  `tests/person-card.test.mjs`（25 项）。

### 说明

这些模块是给「她记得住人、也说得清是哪天」打底的。人物卡只描述看得到的证据，
不写推断出来的性格；时间窗口只负责翻译，不负责决定要不要过滤——过滤策略留给宿主。

### Fixed

- `addExperience` 的 `feeling` 和 `reviseExperience` 用同一套整理：逗号分隔的字符串（`, ， 、`）会拆开，重复的词去掉。以前直接调库传 `'闷,有点酸'` 会存成一个词、`['闷', '闷']` 原样存两遍（MCP 和 CLI 调用前已经拆过，不受影响）。写入时仍不限单个词的长度。

## [0.18.2] - 2026-11-19

### Added

- 新增 `whale-memory-core/timeline-query`：三种问法都从两个谓词长出来——
  **知轴** `versionKnownAt(chain, t)` 回答「那时候她认为哪一版」（`factVersionAt <= t < invalidatedAt`），
  **值轴** `valueValidAt(chain, t)` 回答「那时候这件事是否还成立」（`validFrom <= t < validUntil`）。
  两者可以不一致：事实已经变了、她还没更新认识，这正是要能说清的事。
- `currentVersion` / `orderChain` / `changesBetween`：当前版本、链排序、两个时刻之间有哪些版本变化。
- 测试 `tests/timeline-query.test.mjs`（7 项），包含知轴与值轴分叉的用例。

## [0.18.1] - 2026-11-19

### Fixed

- `planChainVersions`：一条链出现**多个链头**时（指针从没连过、槽位过宽），不再按时间硬排，
  而是返回 `orderBy: 'ambiguous'` 与 I6，不给补丁——避免编出一个假的先后顺序。
  单链头但指针断掉的情况仍按时间排序并标 I5 待复核。
- 真实数据上因此少补 11 条（96 → 85），两条歧义链（2 头 / 6 头）留给人工。

## [0.18.0] - 2026-11-19

### Added

- 新增闲聊节奏离线实验：20 组虚构 A/B、短句/无列表/无结语格式门禁、允许沉默与有据拒绝、随机均衡的盲评页面和人工投票汇总。尚无人类类人感评测结论，不修改记忆核心。
- 新增仓库内实验模块 `packages/emotion`：文字语境评估、个人感受与关系事件分离、可追加修正的情感事件与按时点投影；提供虚构场景、模型对照评测入口和机制测试。尚未发布或接入线上角色，语义理解准确率待测。
- 新增只读的细节查询 `recallDetail`、CLI `detail` 和 MCP `memory_detail`，可查看候选经历、原文出处与所问细节的证据状态。
- `docs/en/porting.md`；英文 README 链到它，没有英文版的文档标明 (Chinese)。
- `docs/pitfalls.md`：接入前要知道的坑（字面检索、单写者、封存不是删除、主人门要靠宿主、评测很小、已知未修）。
- `docs/paper/`：技术报告（中文 PDF，28 页）与 Markdown 源；README 明确标注“不是同行评审论文”。
- 新增 `whale-memory-core/timeline`：事实时间线契约。把「值轴 / 知轴 / 序轴」拆开——
  `validFrom`/`validUntil` 管世界时间，`factVersionAt`/`invalidatedAt` 管她什么时候知道、
  什么时候不再这么认为，`version` 管同一槽位里的先后（不信任时钟时用追加顺序定序）。
- `nextFactVersion` / `stampSuccession` / `applySuccession`：取代时补 `version`、
  `invalidatedAt`、`supersedeReason`；**不写值轴**（有效期必须来自证据或裁决）。
- `validateLineage`：I1 序号连续唯一、I2 知轴终点接上后继起点、I3 指针对称、I4 原因取值合法。
- `planChainVersions`：迁移用——指针能排出完整链就按指针，排不出来退回按时间排序并标记待复核，
  成环/断链会报出来，不静默乱排。
- 文档 [docs/archive/timeline.md](docs/archive/timeline.md)，测试 `tests/timeline-contract.test.mjs`（16 项）。

### Changed

- 文字情感多轮修订：新事件与澄清共用 admits，允许 medium 边界补记但不允许减轻已有伤害；settle 默认恢复 legacy-high。拦截统计拆为 blockedWrong/blockedCorrect，历史报告显式标注旧政策，未新增模型采样。
- 文字情感实验审阅修订：模型提案与实际结算分别计分；明确选中且有原文/已知边界支持的 medium boundary/hurt 可按 boundary-v2 结算，旧日志保留旧政策。删除当前 API 的 responseHint，统一采样来源说明，保留原分数并另列离线重算；未新增模型采样。
- 对外报错改成英文在前、原中文原样跟在后面（「English（原中文）」）：核心库 76 条、CLI 33 条（含用法说明）、MCP 28 条。
- `renderTwoPart`、`buildWakingBlock` 加 `lang`（`zh` 默认，输出与以前逐字一致；`en`）；demo、CLI、MCP 按 `--lang` / `WHALE_LANG` / 系统语言选择。demo 英文模式连示例内容一起换成英文。

### Fixed

- 导入恢复先暂存并核对完整副本，再替换目标目录；复制失败保留原目录，替换报错时尝试还原。拒绝导入源与目标互相包含（含目录链接别名），拒绝备份文件链接越界，核对文件大小与 SHA-256；导入前备份增加唯一后缀，支持同秒连续恢复。新增故障注入与目录链接回归。
- `self-prompt.revert` 只接受 `history.jsonl` 里出现过的快照名，不再把调用方给的字符串直接拼进路径；补回归测试。第一个部署的插件版仍是旧实现，尚未升级。

## [0.17.0] · 2026-11-17

这一版让她想不起来的时候更不会编，翻回那天也不会把她封存的事翻出来；也让别人第一次能用数字核对这些话。

### Changed

- **strict 召回换了口径**（`query-match.js` 的 `contentUnits` / `coverage` / `MIN_COVER`，`self-experience` 和 `self-memory` 共用；`recall(..., { gate })` 默认 `cover`）：至少对上一个两字词，并且查询的意思至少 70% 在这条经历里找得到——和左边的内容字、或右边的内容字 / 助词连着出现记 1 分，单独出现记 0.5 × min(1, 60 ÷ 经历字数) 分；「的、了、那、里」、任意长度的停用词（是不是、有没有）、聊天垫话（怎么样、上次、说说、记不记得）都不算。whale-eval 上：开发集首位 92.9%（旧口径 69.0%）、垫话包装首位 100%（旧口径 35.1%）、留出集首位 73.1%（旧口径 53.8%），沾边的另一件事开发集和留出集都是 0%（旧口径 50% / 100%）。**代价和注意**：问一件真事里没记下的细节（「围巾是什么颜色」），strict 不给那件事（留出集 attr 0%）；问一件真事但带一个错的细节（「八百米跑了第一名」），strict 可能给出那件真事——那是让她纠正用的，**不等于确认了问题里的细节**。来龙去脉（包括上线前审查发现的长记忆、垫话两处问题，和看过结果之后改过的两条标注）见 [docs/eval.md](docs/eval.md)。
- **旧口径保留**：`recall(..., { gate: 'legacy' })` 与 0.16 逐条一致（1012 条查询核对）。`recallForContext`（宿主拿用户原话自动召回、塞进提示词）**默认仍用旧口径**，升级不改变已上线角色被问到时想起什么。
- **翻回那天也不翻出她现在封存着的**：以前 `asOf` 只按那一刻之前的封存事件算，翻回封存之前就能看到、召回到、写进那时的书和回顾。现在那时还没封存、但她现在封存着的，标成 `sealed: { …, afterAsOf: true }`，召回、列表、书、回顾、别的经历的出处和联想都不给；点名读照给，两段式写「这件事你后来封存了」，书里写「她后来封存了」。那时封存着、现在解封了的，那天的样子照实仍是封存。

### Added

- **whale-eval**（`tools/whale-eval.mjs`，`npm run eval`）：一条命令测四件事——想得起来准不准（首位 / 前三，分 exact / paraphrase / combo / attr）、没有就说没有（none / near 的编造率）、封存和抽屉不外露（105 个出口 × 10 个标记，覆盖核心库、CLI、MCP；外露必须为 0）、then 不可改（跑完各类写入后经历文件逐字节不变）。语料是虚构角色「小舟」的一个月（`eval/corpus.json`）；开发集 `eval/cases.json` 和留出集 `eval/holdout.json` 分开报；`--check` 按 `eval/thresholds.json` 判定，已加进 `npm run check`。
- `docs/eval.md`：测什么、0.17.0 的结果（包括不好看的那部分）、怎么读这些数、strict 的口径、怎么加用例。
- `docs/threat-model.md`：要保护什么、谁会碰到、13 条威胁与对策（群聊外露、改写过去、诱导写入、编造、封存外露、抽屉、overlay 注入、网页指令、读链接被引到本机、本机进程、备份、并发、导入越界）、出事了怎么办。
- `docs/tutorial.md`：30 分钟从零接一个角色——写下、想起、改主意、第二天醒来、结案、封存、章节、她的书、接进宿主（CLI / MCP / import），每一步都实跑核对过。
- 英文文档：`docs/en/architecture.md`、`docs/en/schema.md`、`docs/en/limits.md`（以中文为准）。
- README 中英、core README：注明包名是 `whale-memory-core`，npm 上不带 `-core` 的 `whale-memory` 是别人的包。
- `tools/backup.mjs --keep 0`：一份都不删，全部留着（以前最少要留 1 份、超出就轮换）。

### 兼容

- 数据格式不变。`recall()` 的 strict 结果会变：沾边的另一件事不再给，换说法、带垫话、长记忆里的事更容易找到；想保持旧行为用 `gate: 'legacy'`。`recallForContext` 默认就是旧口径。

## [0.16.0] · 2026-11-17

这一版让她的记忆走出一个宿主：任何支持 MCP 的客户端都能接上，规矩一条不少地跟过去。

### Added

- **MCP 适配器**：`packages/core/bin/whale-memory-mcp.mjs`，npm 包里带 `whale-memory-mcp` 命令（`npx -y -p whale-memory-core whale-memory-mcp --data <目录>`）；仓库里也可以 `node adapters/mcp/whale-memory-mcp.mjs`。stdio、JSON-RPC 2.0、零依赖，协议版本 2025-06-18 / 2025-03-26 / 2024-11-05。
  - 读：`memory_recall` / `memory_read` / `memory_recap` / `memory_chapters` / `memory_book` / `memory_waking`；写：`memory_write` / `memory_revise` / `memory_unfinished` / `memory_seal` / `memory_link` / `memory_chapter`。都带 `annotations` 和 `structuredContent`，`ok: false` 标 `isError`。
  - 规矩与 CLI 一致：then 不可改；召回不到返回空并说明"没有找到"；封存的不被想起、不进书，`read` 点名照给。
  - 抽屉 `memory_unsaid` 默认不出现，`--owner true` 才打开（按 `local:owner`）；`--readonly true` 只给读的工具，醒来块只看不占用当天那一次。
  - 故意不提供导入、导出、删除、改提示词、改设置。
- `tests/mcp.test.mjs`：起真子进程走 stdio，覆盖握手、工具列表、写读改、结案与醒来、封存不外露、联想章节回顾、抽屉开关与不外露、只读模式、坏输入（8 组）。另用官方 `@modelcontextprotocol/sdk` 1.32 客户端验证过握手、列工具、调用、出错与 ping。
- `adapters/mcp/README.md`：启动、Claude Code / Claude Desktop / Cursor 配置、工具表、安全边界；`docs/limits.md` 加 MCP 一节。

### 兼容

- 数据格式不变；核心库 API 不变。只新增 `bin`。

## [0.15.0] · 2026-11-17

这一版让她真正用得上：她说不出口的话有个地方放着，她的记忆换台机器也还在。

### Added

- **没说出口的抽屉**：`unsaid.js`（`leaveUnsaid` / `listUnsaid` / `markUnsaidSpoken` / `discardUnsaid`），只追加 `unsaid-events.jsonl`。`kind` 为 `draft` / `question` / `held`；说出口、丢掉都是事件，原文不删；丢掉后她自己也看不到。**永不自动注入**：recall、memory、醒来块、read、recap、book 都不读它；只在认得出的一对一会话里可用，群聊与未知会话键一律拒绝；重复提交只记一次（锁内判断）。模块不导出任何返回原始行的函数。CLI：`unsaid leave|list|spoken|discard`。
- **一键备份**：`tools/backup.mjs --data <根> --out <目录> [--keep N]`，复用导出的 manifest 与 SHA-256，打完立即自检；拒绝把备份放进数据根；轮换只删自己建的 `memory-backup-*`。
- **恢复演练**：`tools/restore-check.mjs --from <备份包> [--data <根>]`，整包校验 → 导入临时目录 → 与原数据逐条比对 then、后记、想起、未完状态、封存、联想、章节与抽屉条数；输出只有 id 与字段名，不带原文。退出码 0 可恢复且一致 / 1 不可恢复 / 2 可恢复但有差异。
- `docs/runbook.md`：多久备一次、放哪、怎么验证、恢复步骤、恢复后怎么确认还是她。
- `doctor` 新增「抽屉不外露」：临时目录里确认召回、read、醒来块、书都看不到抽屉内容，群聊拒绝。

### Changed

- 导出 / 导入的实现从 CLI 挪进核心库 `archive.js`（`exportArchive` / `verifyArchive` / `importArchive` / `safeJoin`），CLI、备份、恢复演练共用一份；行为与报错文案不变。导出 manifest 的 `counts` 多了各类事件与抽屉的行数。
- 核心库导出 `unsaid`、`archive`（含类型与子路径）。

### 兼容

- 新增 `unsaid-events.jsonl`；没有它时行为与 0.14.0 一致。

## [0.14.0] · 2026-11-16

### Added

- **事后联想**：`linkExperiences(dir, { from, to, reason })` / CLI `link`，只追加 `link-events.jsonl`。理由必填，两条都必须存在、不能连自己；同一对（不分方向）只连一次，并发重复只记一次。读取时两头都有 `links`；另一头封存了的不露内容、也不显示理由；翻回那天只算那之前连的。
- **人生章节**：`chapter-events.js`（`open` / `rename` / `close`）/ CLI `chapter open|rename|close|list`。她给一段日子起名字，经历按 `day` 落进去，章节可以重叠、嵌套；改名保留旧名（`names`），翻回那天看到的是那时的叫法。名字、日期都校验；重复操作是 noop。
- **她的书**：`renderBook(dir, { asOf, includeSealed })` / CLI `book [--out 文件]`，人能读的 Markdown 自传。按章节分节、章节外按月份、按时间排；一条只印一次，放进最具体的章节；当时原样、后来接在后面；封存的默认不收只计数；`--out` 不能写进记忆目录。
- 新增 `event-log.js`：新事件类型共用"逐行读、锁内判断再追加"，不再复制粘贴。
- 核心库导出 `linkEvents`、`chapterEvents`、`book`（含类型与子路径）；`doctor` 的事件解析覆盖全部六种事件文件。

### Docs

- `docs/schema.md`：联想、章节、书的语义；备份七个文件。`backup.md` / `storage-events.md` / `limits.md` 同步。
- `docs/related-work.md`：联想对照 A-MEM、章节对照 Conway 的 Self-Memory System、翻回那天对照 ReverieMem 的视角受限记忆；"还在看的"换成评估字段与按感觉过滤。
- DSH skill 说明补命令与硬规则：不要因为字面相似替她连，也不要替她给日子起名。

### 兼容

- 新增 `link-events.jsonl`、`chapter-events.jsonl`；没有这两个文件时行为与 0.13.0 一致。

## [0.13.0] · 2026-11-16

### Added

- **她选择的遗忘（封存）**：`setSealed(dir, { id, sealed, note })`，只追加 `seal-events.jsonl`（`seal` / `unseal`，锁内重读判断，重复动作不写）。封存着的经历不会被 `recall`、`memory`、醒来块给出；`read` 默认不列（返回 `sealedHidden` 计数），`read --sealed true` 或 `read --id` 点名才给；别的回想引用它时只显示"一件你封存了的事"，不露内容。**不是删除**：原文、后记、选择都在，导出包里也有；翻回那天时按那时的封存状态算。CLI：`seal --id` / `unseal --id`，`recall --sealed true`。
- **回顾材料**：`recap(dir, { days, asOf })` / CLI `recap --days 7`，含今天在内往回 N 个自然日，列出写下的、回头想过的、感觉变了的（当时 → 后来）、想通或放下的、又拾起的、还没弄完的；只列事实、不调模型、不下结论，封存的不列，每条带 id 方便 `write --refs`。
- 核心库导出 `sealEvents`、`recap`（根入口与子路径 `./seal-events`、`./recap`，均带类型）。
- `doctor`：事件解析覆盖 `seal-events.jsonl`；能力探针覆盖封存（召回避开、点名仍在）。

### Docs

- `docs/schema.md`：封存与回顾的语义；备份一节改为五个文件。`docs/backup.md` / `docs/storage-events.md` / `docs/limits.md`（封存 ≠ 删除）同步。
- `docs/related-work.md`：封存（对照 MemoryBank 的遗忘曲线）与回顾（对照 Generative Agents 的 reflection 触发）各一行。
- DSH skill 说明补命令与硬规则：封存只能是她自己的选择，不要替她封存，也不要把封存的翻给别人看。

### 兼容

- 新增事件文件 `seal-events.jsonl`；没有这个文件时行为与 0.12.0 完全一致。旧版本读到新数据会忽略封存（封存的经历会重新可见），升级后请别再降级。

## [0.12.0] · 2026-11-16

这一版回到项目最初的问题：她昨天读了一章书、今天改了看法，还能翻回昨天的自己吗？

### Added

- **翻回那天的自己**：`loadAll` / `currentView` / `recall` 接受 `asOf`（`2026-11-15` 截到那天本地时间的最后一刻，也可以给完整 ISO 时间）。只保留那一刻之前写下的经历、后记、结案选择和想起事件；翻读的第二段变成【那时（截至 …）】。不改任何文件；`recall` 带 `asOf` 时拒绝 `mark`。CLI：`read --as-of`、`recall --as-of`；`read --id` 只看一条并附两段式全文。
- **后来的感觉**：`reviseExperience` 接受 `feeling`（数组或逗号分隔），写进后记事件；`then.feeling` 永远不动。翻读多一行「后来再想起的感觉」，没写感觉的后记不会被当成感觉变了。召回也匹配后来的感觉。CLI：`revise --feeling`。
- **回想的出处**：`addExperience` 接受 `refs`，写进 `then.refs`。写入时校验：引用的经历必须存在，旧 id 落到当前 id，歧义的旧 id 和找不到的 id 整条拒绝，最多 8 条。读取时派生 `refsInfo` 与反向引用 `citedBy`，翻读两头都看得见。CLI：`write --refs`。
- 证据桥 `feelingFacts`：她对每件事的感觉按时间成链（slot `feeling:<id>`），可以问"那时对这件事是什么感觉"；后来的感觉取代前一条，链条可查。
- `doctor` 新增「出处完整」：出处指向找不到的经历时报出来；能力探针覆盖感觉、出处与翻回那天。
- `examples/first-day/run.mjs --keep true` 多打印一条"翻回第 1 天的她"的现成命令。
- `docs/related-work.md`：借了谁的思路（Generative Agents、Zep/Graphiti、MemoryBank、A-MEM、情感引擎、fading affect bias 研究、agent-soul）、我们改成了什么、哪些刻意不做（遗忘曲线、自动改写、自动连线、自动情绪标签、心情自动回落）。

### Changed

- 结案文案去掉连续冒号：「当时没弄完的这件事：后来想通了：X」→「当时没弄完的「X」：后来想通了（日期）」。

### Docs

- `docs/schema.md`：后来的感觉、出处、翻回那天的语义与上限；备份一节改为四个文件。
- `examples/first-day/README.md`：先 done 再 shelved 的说明与 0.11.2 起的实际文案对齐。
- `adapters/README.md`：Windows PowerShell 5.1 解析 JSON 前要先设 UTF-8 输出编码。
- DSH skill 说明（两份）补新命令与三条硬规则：感觉由她自己说、回想要带出处、问"那时"就翻那时。

### 兼容

- 不新增数据文件。旧数据读出来与 0.11.2 一致；旧版本读到新数据会忽略 `later[].feeling` 和 `then.refs`。

## [0.11.2] · 2026-11-16

### Fixed

- `setUnfinishedState` 的“重读 → 判断 → 追加”移进同一把文件锁：两个进程同时提交同一选择只记一次，不会出现 `["done","done"]`。新增并发回归测试。
- `packages/core/index.d.ts` 补上 `unfinishedEvents` 导出：`import { unfinishedEvents } from 'whale-memory-core'` 在 TypeScript 里不再报 TS2305。
- `renderTwoPart` 的结案文案按“最近一次选择之前的那一次”渲染，不再用 `history.includes` 猜：`done → shelved` 会写“想通过一次，后来又决定先放下”；`shelved → reopen → done → reopen` 会写“想通过一次，后来又决定接着想”。
- 文案去矛盾：「这件没弄完的事已经想通了」→「当时没弄完的这件事：后来想通了」；「本来觉得想通了」→「想通过一次」；没有文字后记时不再说“还没回头想过”，改为“还没有文字后记”。

### Docs

- DSH 适配 README：安装 A/B 各给一条从已知目录出发的路径；自检每条命令都带 `--data`，并写明数据目录不能放在 skill / `node_modules` / 仓库克隆里；`waking` 自检加 `--peek true`，说明当天看不到次日效果。
- `examples/first-day/README.md`：`--keep true` 与“默认删掉”不再矛盾；done / shelved 写明二选一、两种各开一个目录；补 `reopen` 与两段输出示例。
- `docs/backup.md` 四件套与校验项；`docs/limits.md` 事件增长补 `unfinished-events.jsonl`；`docs/storage-events.md` 重写为当前语义（0.5.0 的旧描述已移除）。
- 根 README 增加“想让她放下旧念头”入口，备份说明改为四个文件。

## [0.11.1] · 2026-11-16

### Added

- CLI `doctor`：能力层体检，不是“文件在不在”。在临时目录真的走一遍写入 → 后记 → 结案 → 召回、导出 → 导入 → 读回，再检查事件文件逐行解析和醒来白名单。`ok: true` 才算能用。
- 注入示例加 `guard`：**只能否决，不能放行**。返回 `false` 就什么都不递；返回 `true` 也只是不拦，绕不过前面七条规则。

### Docs

- `docs/limits.md`：新增“能力层验证”与索引原则——原文是唯一真相，索引必须在写入时旁路生成、删掉能重建，不能成为来源。
- README / DSH README / SKILL 补 `doctor` 自检步骤。

## [0.11.0] · 2026-11-16

### Added

- **没弄完的事可以结案**：`setUnfinishedState(dir, { id, choice })`，`choice` 为 `done`（想通）/ `shelved`（先放下）/ `reopen`（又接着想）。只追加 `unfinished-events.jsonl`，不改 `then.unfinished`，也不算后记、不加想起次数。
- 醒来块、`currentView()`、`renderTwoPart()` 共用同一份派生状态：想通/暂放的不再进入“你还没弄完”；再拾起会恢复，翻读能看出中间放下过。
- CLI：`unfinished --id ... --state done|shelved|reopen`；`read` 输出带 `unfinished` 与 `unfinishedState`。
- 核心库导出 `unfinished-events` 子路径；`isPrivateKey` 补进类型。
- `examples/first-day/` 加了 `choose.mjs` 和 `--keep true`：读者可以自己选“想通/暂放”，再重开看两种结果。

### Changed

- 旧库没有 `unfinished-events.jsonl` 时行为不变。
- 导出、导入、备份都带上新事件文件；`purge` 删的是整个记忆目录，自然覆盖。

## [0.10.2] · 2026-11-16

### Added

- `docs/composition.md`：和向量 / RAG / BM25 的分工与三条边界；检索层只给 id，`then/later` 负责叙事。
- `examples/with-vector/`：一个不依赖任何服务的玩具向量库 + 组合演示，跑 `node examples/with-vector/host.mjs` 就能看到「向量找候选 → renderTwoPart 渲染 → 改主意后再渲染」。
- `tests/with-vector.test.mjs` 守住组合示例的输出。
- `examples/first-day/`：用一个外部角色的视角跑通「第一天读故事、关掉应用、第二天宿主自己把昨天递回来」。两个独立进程，不输入 recall 命令；`tests/first-day.test.mjs` 守住这段验收。

### Added（2026-11-16）

- CLI `export --out <目录>` / `import --from <目录> [--force true]`：把整份记忆打包成带 manifest 和 SHA-256 的目录；导入先校验、默认不覆盖、覆盖前备份。两个 CLI 都支持，`tests/export-import.test.mjs` 守住。
- CLI `purge [--yes true]`：列出/删除记忆目录、`*.pre-import-*`、迁移备份；默认只列不删。导出目录不在数据根下，需要自己清理。
- `docs/limits.md`：实测规模（2k / 10k 条，`tools/bench-recall.mjs` 可复现）、明文存储、单条删除不支持、提示词 overlay 持久生效、并发与断电边界。
- `docs/injection.md` + `examples/injection/`：什么时候把记忆递回去的七条规则、可跑的 `surface()`（`confirm()` 之后才记「想起」）、提示词模板与真实 `renderTwoPart` 输出对齐。
- `isPrivateKey(chatKey)`：核心库导出，醒来块和注入示例共用同一个私聊判断。
- `tests/injection-example.test.mjs`、`tests/export-import.test.mjs` 的越界路径与 purge 用例。

### Fixed（2026-11-16）

- `import` 的路径校验改为解析后的绝对路径判断：反斜杠、正斜杠、绝对路径、盘符相对路径、`..` 段一律拒绝，拒绝时一个字节都不写。之前只认正斜杠，Windows 反斜杠能跳出记忆目录。

## [0.10.1] · 2026-11-16

### Fixed

- **从 0.9 及更早升级后，旧经历的后记和想起记录重新认回来。** 0.10.0 换了旧格式记录的 id 算法，挂在旧 id 上的事件就对不上了。现在读取时会同时认旧 id：只有一条旧经历对应它时才认领；几条旧经历共用同一个旧 id 时，谁也不给，事件原样留在文件里，由 `pendingLegacyEvents()` 和 CLI `read` 的 `pending` 报告待核对。旧 id 也能继续用来 `revise` / `currentView`。
- 没有 `at` 的旧格式记录，id 不再每次读取都变（之前混入了 `Date.now()`，写过的后记下次就找不到）。
- 迁移回滚可以重复执行：第一次回滚不再删掉事件备份，第二次也就不会把当前事件文件当成"迁移新建的"删掉。迁移前有没有事件文件写在 `<备份>.manifest.json` 里；迁移前没有事件文件的，回滚只把新文件改名挪开，不删除。
- `revise` 给了不存在的 id 时返回 `ok: false` 并说明找不到，不再写下一条谁也看不见的后记。
- CLI `recall` 渲染：如果是凭较早的一条后记找到的，会把那条原样给出（"这次想起它，是因为后来写过"），再给最近一条，各带日子；后记不再截到 80 字。
- CLI 支持 `--data <数据根目录>`（优先于 `WHALE_DATA_DIR`），所有参数都可以写成 `--name=value`。之前 `docs/backup.md` 里的 `read --data=<data>` 会被忽略，读到的是另一个目录。
- `memory` 命令（`self-memory.recall`）和 `recall` 用同一套防编造口径（虚词不算、长查询过比例门槛），也会匹配后记。之前"我昨天买了什么股票"会因为一个"什么"召回无关记录。
- 醒来块改成白名单：只认 `private_*` / `private:*` / `local_*` / `local:*`，认不出的会话键一律不给。之前只拦 `group` 开头，`qq:group:1` 这类键会拿到私下内容。
- `self-settings.save()`：设置文件损坏时拒绝保存（原样留着等人修），不再用默认值把她改过的设置冲掉；加锁、原子写；`patch` 必须是对象。
- `leaveNote()` 在数据目录还不存在时不再报 ENOENT。
- 英文查询按整词匹配、不分大小写，常见英文虚词不参与匹配：`the cat` 不会再召回所有含 "the" 的记录，`LIGHTHOUSE` 能找到 "lighthouse"。

### Changed

- 匹配口径集中到 `lib/query-match.js`，`self-experience` 和 `self-memory` 共用。
- `renderTwoPart()` 去掉了没有用到的 `laterCount` 参数。

## [0.10.0] · 2026-11-15

### Added

- 召回匹配范围扩到**原文锚和后来追加的想法**：`then.quote`、`later[].thought` 都参与匹配。返回的条目带 `matchedIn`（`then` / `quote` / `later`），宿主可以区分"她当时就这么想"和"她后来才想明白"。

### Fixed

- 迁移回滚不再删掉整份事件文件：迁移前已有 `later-events` / `recall-events` 的，回滚时原样恢复；只有迁移新建事件时才会清掉。
- `self-settings.save()` 改走 `addExperience()` 的同一条追加路径：经历文件最后一行缺换行时，不会再和设置决定粘成一行。
- 旧格式（没有 `id`）的记录：ID 改为「时间 + 正文指纹」。同一分钟里的两条旧记录不会再被认成同一条，修订只归到原来那条（**旧 ID 与 0.9 及以前不同**）。
- `metrics` 改为从合并视图统计：通过 API 追加的 `later` 不再被算成"没改过"。
- `eval-recall` 分母改为全部用例；任何一条失败都会退出 1，故意答错一条会让 CI 变红。

### Docs

- 指标改名：`改主意率` → `有后记比例`，`想起率` → `被取回比例`，并写明它们只说明"有没有"，不说明"算不算改变"。
- 首页图示注明是"宿主读到的一条经历"，并列出备份必须带上的三个文件。

## [0.9.0] · 2026-11-15

### Added

- 召回支持 `mode`：`strict`（默认，长查询宁可不召回）与 `loose`（至少一个实词命中，给日常对话召回用）。CLI 加 `--mode strict|loose`。
- 长自然问句在 loose 下能召回：同一句「那本书里那个人后来怎样了」，strict 返回空，loose 命中「书里」那条。

### Changed

- **醒来块默认只给一对一**：`buildWakingBlock()` 在 chatKey 为空或 `group_*` 时返回空；群聊需显式 `allowGroup: true`。`consumeWaking()` 同样拒绝，避免没注入却消耗当天额度。这是把原本"交给宿主"的隐私判断做成代码默认值。

### Docs

- `architecture.md` 更新召回两种模式与醒来块安全默认。

## [0.8.2] · 2026-11-15

### Fixed

- `demo.mjs` 的召回查询是 12 字长问句，撞上「长查询要求命中 ≥60%」的门槛，导致 demo 的「想起」空转、计数显示 0。改成短锚点「烤肉」，并在确实没命中时打印明确说明而不是空一段。
- 新增 `tests/demo.test.mjs`：跑一遍 demo，断言退出码 0、有「想起」、有「想起过 1 次」、有「后来你想过」，防止演示脚本再悄悄空转。

## [0.8.1] · 2026-11-15

### Fixed

- **同一时刻互相矛盾的证据不再被 id 顺序决定**：同一 `slot`、同一时间、值不同、又没有明确 `supersedes` 时，`query()` 返回 `unknown`，`evidence` 里给出全部冲突记录。之前会按 id 排序挑最后一条，理由还写"只有一条记录"。
- `query()` 的「as-of 时间不合法」分支补上 `evidence: []`，与类型声明一致，调用方不会拿到 `undefined`。
- `self-experience` 的 `recallForContext` 补上类型声明（此前 TypeScript 导入会报 TS2305），并加入 `types/smoke.mts` 编译冒烟与运行时测试。

### Docs

- `docs/evidence.md` 增加第 4 条规则：同一时刻矛盾就说说不清。

## [0.8.0] · 2026-11-15

### Added

- **类型声明**：`index.d.ts` + 每个子路径的 `.d.ts`，`package.json` 用 `types` 条件导出。`types/smoke.mts` 在 CI 里跑 `tsc --strict`，保证声明和实现对得上。
- **经历 → 证据的桥** `evidence-from-experience.js`：`moodFacts()`（then.state）、`quoteFacts()`（then.quote）、`factsFromExperiences()`、`ask()`。只搬已有出处的记录，不推断。
- 桥的 3 组测试；`docs/evidence.md` 补桥的用法。

### Changed

- `index.js` 额外导出 `evidencePolicy` / `evidenceFromExperience` 命名空间。
- 根 `package.json` 增加 `npm run types`。

## [0.7.0] · 2026-11-15

### Added

- **证据策略可跑子集** `lib/evidence-policy.js`：as-of、被取代、后继缺席。纯函数，返回 `known` 或 `unknown`，不猜。配 8 组测试与 `docs/evidence.md`。
- `metrics` 增加平均长度与被想起条目的平均长度：短记录是否更占优，现在可观测。
- `docs/evidence.md`：经历（then/later）与事实（fact）两层的分工。

### Changed

- 召回排序按 `重叠数 / √记录长度` 归一化：长记录不再因为"碰巧多命中一个词"占便宜。
- `recall-events` 计数加进程内缓存（mtime + size 校验），同一进程连续召回不再重复解析事件文件。
- 锁等待从空转改为 `Atomics.wait`，不烧 CPU。
- 提示词锁改用共享 `file-lock.js`，少一份重复实现。
- README 定位从句首的「鲸鲸」改为通用描述，鲸鲸放进示例段落。
- 存储文档更新：改主意与想起都是事件。

## [0.6.1] · 2026-11-15

### Changed

- 召回加虚词表（今天/什么/我的/是不是…不参与 bigram）与长查询比例门槛（≥8 字要求命中 ≥60%）：在 200 条合成语料上，「量子力学与广义相对论」「我昨天买了什么股票」「深海热泉的化能合成」三条都不再命中；「灯塔」这类短查询不受影响。
- `tests/recall-quality.test.mjs`：3 组测试守住「该空的空、该中的中」。

### Docs

- `architecture.md` 召回章节写清虚词表与比例门槛，并说明为什么这不是追准确率。

## [0.6.0] · 2026-11-15

### Changed

- **改主意也变成事件**：`reviseExperience()` 只往 `later-events.jsonl` 追加，不再读全量、不再重写 `self-experience.jsonl`。经历文件自此真正 append-only，并发改写不再丢更新，也不会再出现 `EPERM: rename`。
- `loadAll()` 合并「行内 later + later 事件」，按 `at` 排序；孤儿事件在读取时忽略。
- `recall(mark:true)` 记完就地 +1，不再回读全量（原先一次召回读 4 遍全量）。
- `markRecalled()` 不再做存在性检查，直接追加事件。

### Added

- `lib/later-events.js`、`tools/migrate-later-events.mjs`（dry-run / apply / 备份 / 等价校验 / rollback）
- `tools/sync-dsh-core.mjs`：把 `packages/core/lib` 同步到 DSH 示例副本；`--check` 进 CI，副本漂移直接红
- 边界测试参数化：两条 CLI 都跑空白/超长/非法 weight/limit/空 query
- 并发测试：3 进程各改 20 次，60 条 later 一条不丢
- 根 `package.json`：`npm test` / `npm run check` / `npm run demo` / `npm run eval` / `npm run metrics`
- `examples/samples/sample-experiences.jsonl` 真正进仓库（此前被 `.gitignore` 的 `*.jsonl` 挡住）

### Fixed

- `revise --thought` 超长不再静默截成 300 字：超过 1000 字直接报错，文件字节不变
- `revise --reason` 超过 200 字报错
- `porting.md` 里不存在的 `renderSelfProfileBlock` 改成 `self-prompt.render` / `self-memory.renderBlock`
- `packages/core/README` 不再手写死版本号

## [0.5.1] · 2026-11-15

### Fixed

- Windows 下多进程同时追加事件时，锁目录并发 mkdir/rm 会短暂返回 EPERM/ENOENT，导致并发用例失败；现在把这类错误当成「忙」重试，直到超时。提示词锁同样处理。

## [0.5.0] · 2026-11-15

### Changed

- 「想起」从经历行里拆出来，改为追加到 `recall-events.jsonl` 的**事件**。`markRecalled()` 不再重写经历正文；`recalls` / `lastRecalledAt` 在读取时由事件派生。
- 旧数据里的 `recalls` / `lastRecalledAt` 仍可读：事件文件里没有该 id 时回退到旧字段。
- 事件追加带单写者锁（`recall-events.jsonl.lock`，mkdir 独占），多进程并发追加不丢行。

### Added

- `lib/recall-events.js`：`append` / `readAll` / `countByExp` / `list`
- `tools/migrate-recall-events.mjs`：dry-run、`--apply`、写前备份、等价校验、`rollback()`
- 测试 4 组：事件追加与坏行、`markRecalled` 不改正文、迁移与回滚、4 进程并发各 25 条不丢

## [0.4.0] · 2026-11-15

### Added

- 提示词护栏：原子写、单写者锁（超时报错不覆盖）、篡改检测 `verify()`、`render()` 拼接默认段并在超总长时明确报告截断、重复内容不写（`noop`）
- `tools/metrics.mjs` + `docs/metrics.md`：改主意率、想起率、未完成率、原文锚、提示词版本、损坏行；明确不把召回准确率当目标
- `docs/storage-events.md`：定下「经历是事实，想起是事件」的存储语义与迁移/回滚方案（实现留到 0.5.0）
- 提示词护栏 4 组测试、指标 2 组测试

### Changed

- `self-prompt.save()` 会清理不可见控制字符；空白、超长继续拒绝
- `self-prompt.render(basePrompt, dataDir)` 为新增 API；overlay 超总长时返回 `truncated: true` 和说明

## [0.3.0] · 2026-11-15

### Breaking

- **`plugin/` 移出公开仓库**。该目录自带的构建自检标记写着「不可安装」（指定构建未经扫描裁定，历史上出现过 Defender 告警），不应随 MIT 公开仓分发。完整引擎（约 26k 行）与具体宿主部署强耦合，改为在 [`docs/archive/architecture.md`](docs/archive/architecture.md) 里写清设计。
- `recall()` 默认 `mark: false`：**读操作不再写盘**。要记「想起」请显式传 `mark: true`，或调用 `markRecalled`。
- `buildWakingBlock()` 改为纯只读；确认真的注入了，再调用新的 `consumeWaking()` 记「已展示」。CLI 的 `waking` 默认打印即消费，`--peek true` 可只看不消费。

### Fixed

- `minOverlap` 阈值 bug：原来拿「重叠数 × 重要度」和阈值比，导致 important 记录 1 个 bigram 就过线、minor 要 2 个——重要度偷偷改变了召回门槛。现在阈值只比原始重叠数，权重只影响排序。
- `atomicWrite` 临时文件名用 `Date.now()`，同毫秒并发会撞；改为时间 + pid + 随机后缀。

### Changed

- `tools/privacy-canary.mjs` 改为验证「跨会话可见性规则」本身（`tools/lib/visibility.mjs`），不再依赖未公开的引擎；新增「别的私聊看得见自己的记录、但看不见主人的那条」用例。
- 内部文档（`docs/项目原则.md`、`docs/计划-合并版-v2.md`）移出公开仓库：里面有真实部署的规模统计，不适合公开。
- Node 版本要求统一为 **20+**（README、engines、CI 一致）。
- 新增 `docs/archive/architecture.md`：分层、事件溯源、证据策略、召回与写入约束。

## [0.2.1] · 2026-11-15

### Fixed

- `--limit 0` 不再回落到默认条数（原来 `Number(x) || 8` 把 0 当成假值），现在 0 = 一条都不要
- `--limit` 为负数或非整数时报错，不再出现"负数返回全部"的意外行为
- `--text` 为空白（空格、全角空格）时拒绝写入
- 超长文本不再静默截断：`text` > 2000 / `thought` > 1000 / `scene` > 500 / `unfinished` > 300 字，或 `feeling` > 8 个，直接报错并给出实际长度；读取旧记录也不再截断
- 非法 `--weight`（如 `--weight 爆炸`）报错，不再静默存成 `normal`

### Added

- `tools/run-tests.mjs`：自动跑 `tests/*.test.mjs`，新加测试文件不用再改 CI
- schema 文档补「写入上限」「召回语义（空 query = 最近 N 条）」
- 边界测试 3 组，测试总数 17

## [0.2.0] · 2026-11-15

### Changed

- `recall()` 默认会记一次「想起」（`recalls + 1`），返回的对象里计数已是新值；只读场景传 `mark: false`
- 包说明改为「自传层内核」，明确不含 vault、取证、合并与注入预算
- `plugin/README.md` 说明插件是参考实现、非稳定 API，并写清 CI 覆盖范围

### Added

- `tools/check-syntax.mjs`：全仓 126 个 `.js/.mjs` 的 `node --check`，已进 CI
- 测试：召回计数、虚拟时钟模拟「隔天延续」（14 组全部通过）

### Fixed

- demo 输出「这条被你想起过 0 次」但现在这次本身就是第 1 次想起；现在显示 1

## [0.1.0] · 2026-11-15

第一个公开版本。

### Added

- 经历两层结构：`then`（写下即固定）/ `later`（只追加）
- 通用 CLI：`write` / `recall` / `read` / `revise` / `waking` / `memory` / `prompt` / `settings`
- DSH skill 包，可独立复制
- 内核包 `whale-memory-core`，已发布到 npm
- 数据格式文档 `docs/schema.md`、移植指南 `docs/porting.md`
- 三条虚构样本 `examples/samples/`
- 召回小评测 `tools/eval-recall.mjs`（8 条用例）
- 隐私金丝雀 `tools/privacy-canary.mjs`
- CI：Node 20/22 × ubuntu/windows
- 中英双语 README、CONTRIBUTING、SECURITY

### Fixed

- 连续写入时把换行写成字面量 `\n`，导致部分记录读不回来；改为追加写并补尾换行
- 文件含损坏行时，改写操作现在会报错而不是静默覆盖
- `self-prompt` 同一毫秒保存两次会互相覆盖版本；版本号现在保证唯一
- `self-settings` 在没有数据目录时保存会失败；现在自动建目录

### Removed

- 三个早期的回放与备份文件
- 隐私检查里的真实会话编号，改为虚构编号
