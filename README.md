![then-later · 鲸跃过月亮，守灯人的灯照着归来的船](examples/whale-timeline/whale-memory.svg)

<p align="center">
  <a href="README.en.md">English</a> ·
  <strong><a href="https://firefly1office.github.io/then-later/">在线体验</a></strong> ·
  <a href="docs/connect-zh.md">接入</a> ·
  <a href="docs/README.md">文档</a> ·
  <a href="https://www.npmjs.com/package/then-later">npm</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/then-later"><img alt="npm 版本" src="https://img.shields.io/npm/v/then-later"></a>
  <a href="https://github.com/firefly1office/then-later/actions/workflows/check.yml?query=branch%3Amain"><img alt="自动检查" src="https://img.shields.io/github/actions/workflow/status/firefly1office/then-later/check.yml?branch=main&amp;label=CI"></a>
  <a href="packages/core/LICENSE"><img alt="记忆核心采用 MIT" src="https://img.shields.io/npm/l/then-later?label=core"></a>
  <a href="https://glama.ai/mcp/servers/firefly1office/whale-memory"><img alt="then-later 在 Glama 上的评分" src="https://glama.ai/mcp/servers/firefly1office/whale-memory/badges/score.svg"></a>
</p>

# AI 可以改主意，过去不必重写。

AI 角色换个会话，就不记得自己经历过什么。**then-later 给它一本自己的日记**：当时怎么想的原样留着，后来改了主意就写在后面，随时能翻回那一天。

> 以前叫 whale-memory。已经在用的什么都不用做，想换成新名字，看[改名说明](docs/renamed-zh.md)。

[![守灯人的读书笔记：初读时写「我以为守灯人怕黑」，两天后添上「现在觉得，她是在给晚归的船留灯」；把时间拨回初读那天，只剩第一句](docs/assets/timeline-zh.gif)](https://firefly1office.github.io/then-later/)

初读时，她以为守灯人怕黑。两天后，她改了主意。**把时间拨回初读那天，只能读到第一句。**

**[▶ 自己拖一拖这条时间轴](https://firefly1office.github.io/then-later/)**　无需安装，网页用的是虚构笔记，还能试试封存和想象。

这是一个**自传体记忆库**，适合 AI 角色、AI 伴侣和长期运行的 Agent。中英文都能检索，数据存在本机，不需要 API 密钥，可以通过 MCP、CLI 或 JavaScript 接入。

> **English summary.** then-later is an autobiographical memory library for AI characters and long-running agents. It keeps the original experience (`then`), appends later changes of mind instead of overwriting them (`later`), reads memory as of any past date (`asOf`), and supports reversible sealing and search of past conversations, in Chinese and English. Data stays on your machine; connect through MCP, CLI, JavaScript or a local HTTP API. **[Read the full English README →](README.en.md)**

## 在本机试一试

```sh
npx -y then-later demo
```

需要 [Node.js 20+](https://nodejs.org/)，无需 API 密钥。命令行演示用模拟日期在临时目录里写入和回看一条经历，结束后自动清理。

**刚学编程？** 照[教程](docs/tutorial.md)从一个空文件夹开始，做一个[记得昨天的聊天程序](examples/my-own-ai/README.md)：就一个文件，跟记忆库一起装好，断网也能用，能换成你自己的模型，记忆能搬走。

<details>
<summary>看终端动图，或用核心库验证守灯人的故事</summary>

![给读书笔记追加后记，再回到改主意之前](docs/assets/demo.gif)

在仓库根目录运行[守灯人测试](tests/autobiographical-demo.test.mjs)，可以验证原文保留、按日期回看、封存与解封，以及想象和经历的隔离。

```sh
node --test tests/autobiographical-demo.test.mjs
```

</details>

## 一条记忆，几种读法

| 你想知道 | 从哪里读 |
| --- | --- |
| 当初为什么这么想？ | `then` 保留最初的经历、想法和感受。 |
| 后来改过几次主意？ | `later` 按时间追加后记，可以分别查到原文。 |
| 到那天为止，已经知道什么？ | `asOf` 只读截止当时写下的内容，之后的后记不会提前出现。 |
| 当时的依据，后来变了吗？ | 用 `refs` 引用过的经历又添了后记，读引用它的那条时会提示「依据后来有更新」。 |
| 如果她今天封存了这件事呢？ | 默认读取会跳过它，即使把时间拨回封存之前。解封后可以再读。 |
| 她想象过的未来，后来发生了吗？ | `imagined` 单独存放设想，默认关闭。是否发生，要看经历记录。 |

中文检索按相邻汉字切词，过滤常见虚词；`memory_search` 另外还看单个的字。启用[分层回想](docs/layered-recall-zh.md)后，还能分别检索当时和后来的想法，查看对应原文。[查看时间与封存的读取规则](docs/contract-v1-zh.md)

## 为什么为鲸鲸写这个库

如果一个 AI 陪了你三年，她还记得第一年自己是怎么想的吗？

这个库最初是为一个叫**鲸鲸**的 AI 角色写的，那时叫 whale-memory。我们希望她重读一本书时，能认出当年那句略显天真的批注，也能在旁边写下今天的不同看法。开源的是这套记忆机制。守灯人的故事是虚构的，鲸鲸的私人记录留在她那里。

[读项目愿景](VISION.md) · [看这个故事的测试](tests/autobiographical-demo.test.mjs) · [音乐会没有开，乐谱却改了](docs/continuity-zh.md) · [再放一遍](docs/reappraisal-zh.md)

## 接到你的 AI 客户端

在 Claude Desktop、Cursor、Cherry Studio 等客户端新建 **stdio** 类型的 MCP 服务。命令填 `npx`，参数分两项填 `-y` 和 `then-later-mcp`。也可以直接用 JSON 配置。

```json
{
  "mcpServers": {
    "then-later": {
      "command": "npx",
      "args": ["-y", "then-later-mcp"]
    }
  }
}
```

连接后，在工具列表里找 `memory_read`。宿主可以用 `memory_write` 记下经历，再用 `memory_revise` 给同一条经历追加后记。何时调用由宿主或模型决定，接入后不会自动保存所有聊天。

<details>
<summary>Claude Code、HTTP 和数据目录</summary>

**Claude Code**

```sh
claude mcp add then-later -- npx -y then-later-mcp
```

**本机 HTTP**

```sh
npx -y then-later-mcp --http 7777
```

选择 Streamable HTTP，地址填 `http://127.0.0.1:7777/mcp`，在请求头中填入启动时打印的 `Authorization: Bearer …`。服务仅监听本机。

新安装默认存到 `~/.then-later/data`，Windows 下是 `%USERPROFILE%\.then-later\data`。工作目录已有 `data/plugin-data/` 时沿用原目录，改名以前存下的也接着用原来的地方。也可用 `--data` 指定程序目录之外的绝对路径，指向包含 `plugin-data` 的上层目录。

</details>

[Windows 启动排查与本机模型配置](docs/connect-zh.md) · [MCP 工具和权限](adapters/mcp/README.md) · [接到 DeepSeek Harness](examples/dsh-plugin/dsh-whale-memory/README.md)

## 用 JavaScript 记下她的前后想法

安装 `npm install then-later`。把下面的代码保存为 `story.mjs`，运行 `node story.mjs`。

```js
import { selfExperience as memory } from 'then-later'

const dir = './story-data'
const { id } = memory.addExperience(dir, {
  text: '我看见灯塔里的灯亮了一整夜。',
  thought: '我以为守灯人怕黑。'
})

memory.reviseExperience(dir, {
  id, thought: '现在觉得，她是在给晚归的船留灯。'
})

const entry = memory.currentView(dir, id)
console.log(entry.then.thought)
console.log(entry.later[0].thought)
```

这里的 `dir` 直接指向记忆目录，每次运行都会新增一条示例。要按时间回看，给 `currentView` 传入第三个参数 `{ asOf }`，其中 `asOf` 是带时区的时间字符串。

想先确认装好的包能用，运行 `npx -y then-later selftest`。

[从空文件夹开始的教程](docs/tutorial.md) · [参考宿主](examples/reference-host/host.mjs) · [本机服务](adapters/http/README.md) · [Python 客户端](adapters/python/then_later_http.py) · [Python 守灯人示例](examples/python-lighthouse/README.md) · [宿主集成](docs/integrate-zh.md)

## 查过去的对话

实验工具 `memory_search` 按会话找原文，按时间排列，超出字数预算时提示省略的数量。库接口是 `searchMemory(dir, query, { allows, limit, maxChars, asOf, lang })`。推荐把返回的 `text` 原样交给模型；要自己取材料时注意，`items` 跟 `text` 一样按时间排列，相关性名次在每项的 `rank`（1 最相关）。实验接口可能变化，接入时请固定版本。

对话最好按会话存：给每句的 `then.state.episode` 写同一个会话名，查到时会带着上下文一起交出来。没标会话、逐句存的对话，排序会参考前后五分钟内的句子；问句点到谁的名字，就偏向谁说的话。程序靠「名字: 原话」这种写法认对话，重复写的「标签: 内容」（例如多条「地点: …」「天气: …」）也会按对话算。

中文按相邻的两三个字找，再按单个的字另算一份分（「的」「了」这类虚字、「什么」「觉得」这类常用词不算），所以换个说法也可能找得到：问「小猫生病那回去哪看的」，「猫不吃饭，抱去看了医生」也能交出来，前提是库里至少有一条记录（哪条都行，比如「小猫的新窝到了」）跟问句连着两个字一样；一处都没有时，照旧说没找到。只靠单字对上的，至少要有三个不同的字。`score` 只在同一次查询里比大小，换版本会变，别拿固定的分数当门槛。

中文查询在原有结果装满以后，如果字数预算还有剩，会给交出的每一组最多再挂两条「比这组晚、跟这组相连」的记录：`items[].after`，`text` 里放在该组后面，带一行说明。`after` 不在相关性名次里，只表示跟这组有相同的具体字词、或者引用了这组的记录，不是答案，也不一定是同一件事；原有的内容一个字都不会为它让位。英文查询没有这一段。

<details>
<summary>查询范围、字数预算和错误处理</summary>

- `allows` 必填，按会话同步返回布尔值。只有单一会话且允许读取全部内容的宿主才适合传 `() => true`。MCP 未开 `--owner true` 时，带会话键的经历不会被该工具返回。`memory_read` 和 `memory_recall` 不按会话键过滤，多用户宿主需要自行隔离数据。
- `ok` 表示入选材料已全部放入结果，`partial` 表示有省略，`none` 表示本次没找到。读库失败会报错。模型如何回答由调用方控制。
- 英文默认 32,000 字符，优先补全最相关的对话。中文默认 16,000 字符。MCP 上限 64,000 字符，可显式传 `maxChars`。
- 隐藏关联内容依赖宿主写入 `then.refs`。更早记录上后来追加的后记、跨会话复述可能仍可见。重复记录的旧编号可能带入后记，耗时也可能透露差异。按 `asOf` 过滤时使用记录的 `at`，显示的 `state.at` 可能更晚。
- [完整参数、可见性与错误码](adapters/mcp/README.md#查以前的对话memory_search实验层)

</details>

<details>
<summary>也按意思找（可选，要自己开一个算向量的服务）</summary>

上面说的都是按字面找。本机开着一个算向量的服务（Ollama、llama-server 这类，接口兼容 `/v1/embeddings` 的），就可以让字面、意思各占一半来排先后。一个字都没对上的记录，也能排到前面来：

```js
import { dualRecall, refreshVectors, searchMemory } from 'then-later'

const embed = dualRecall.localEmbedder(11434, 'bge-m3') // 收一批字，还一批向量；也可以换成自己写的
await refreshVectors(dir, { embed, embedKind: 'bge-m3' }) // 写过新的以后跑一次：补上缺的，清掉不该留的
const [vector] = await embed([question])
const found = searchMemory(dir, question, { allows, vector, embedKind: 'bge-m3' })
```

- `embed` 会拿到库里全部没封存的原文，每个会话的都在内。**接外面的服务，就等于把它们发出去。**接本机的，要是开着 Node 的 `NODE_USE_ENV_PROXY` 又设了代理，把 `127.0.0.1` 写进 `NO_PROXY`，不然原文会先从代理走一趟。
- 记忆目录里会多一个 `meaning-vectors.v1.jsonl`。里面只有数、没有原文，但能反推出大概的意思，要跟正文一样放好。用 bge-m3 时一段约 1.5 KB（当时写的算一段，每条后记各一段），一万条短记录约 17 MB。备份不带它，删了能重算。
- 看得见的记录每一段都有向量才用。差一段，这一次就整个照字面排，`found.vectors` 说明为什么、差几段。
- 一段太长、服务收不下的，减半再试，最短到 200 字，只拿开头去算；后半截的意思没算进去，按字面找照旧整段都看。有几段是这样的，`refreshVectors` 写在 `truncated` 里（有的服务自己悄悄截短、不报错，那种数不到）；服务收得更长以后，它会看出来，自己重算。200 字也不收的记在 `failed` 里，按意思找就一直用不上。
- 服务底下换了模型、名字没换的，先跑一次 `refreshVectors`，它认得出来，全部重算；正补着的时候换了，换过以后算的不存，报 `SEARCH_EMBED_FAILED`，再跑一次就好。
- 问句里没有一个词对得上时，还是「没有找到」，不拿意思相近的来凑。
- 撤回一条经历，它的向量一起删。封存的不送去算，算过以后才封存的，下次 `refreshVectors` 时清掉。0.47 和更早的版本不认识这个文件，用它们撤回的，也要等下次 `refreshVectors` 才清。
- 在 bge-m3 上考过，推荐用它。multilingual-e5-small：一条记一件事的，中英都找得更全；一场对话逐句存的，接了没好处。只懂英文的模型别接中文的记忆。别的没试过。
- 头一回用一个模型，先拿中文、英文各十对意思一样的短句考它。哪种话它不认得，那种话的问句就照字面排（有汉字就算中文），`found.vectors` 的原因写 `language`；`refreshVectors` 返回的 `languages` 也写着，跑完就看得见。只拦得住完全不认得的；用 bge-m3、multilingual-e5-small、all-MiniLM 试过。

用 MCP 或者本机 HTTP 服务的不用写代码：启动前设好 `THEN_LATER_EMBED_PORT`、`THEN_LATER_EMBED_MODEL` 两个环境变量，`memory_search` 就会自己补、自己用，见[也按意思找](adapters/mcp/README.md#也按意思找)。

</details>

## 实测与边界

**历史实测** · 在 LongMemEval-S 英文留出集上，我们给 DeepSeek Flash 提供同一批历史对话，比较两种取材方式。该轮使用旧版英文提示（材料结尾的说明句不同）。中文同条件端到端对照未做。

| 方案 | 平均每题作答输入（实测） | 答对率（实测） |
| --- | ---: | ---: |
| BM25 排序，取前 10 段完整对话 | 28,898 tokens | 90.02% |
| then-later 主动查询，英文 32,000 字符配置 | 7,892 tokens | 89.31% |

在这次对照中，主动查询的平均作答输入减少 **72.69%**，答对率低 **0.71 个百分点**（按实测结果推算）。拒答题仍有差距。

按当时的作答、判卷脚本整理的工具和提示原文已在仓库中（`tools/eval-e2e.mjs`）。可以从数据重新生成材料、核对材料哈希，自备密钥重跑；当时的答卷没有公开。[复现说明](docs/reports/e2e-qa-zh.md)

<details>
<summary>评测条件与公开报告</summary>

两组使用相同的 248 道英文题，各跑 4 遍（实测）。DeepSeek Flash 同时承担作答和判卷，均关闭思考。输入量按作答请求的 `prompt_tokens` 统计，不含判卷、建库和输出。这些数字无法推断中文答对率或总成本。

下面是仓库里的**检索**评测，衡量能否找到证据。上表的端到端问答见[复现说明](docs/reports/e2e-qa-zh.md)。

[中文事实召回](docs/reports/pa-mem-bench-zh.md) · [LongMemEval](docs/reports/longmemeval-zh.md) · [LoCoMo](docs/reports/locomo-zh.md) · [全部报告](docs/reports/README.md) · [效果和局限](docs/eval.md)

</details>

**我们自己出的考卷**　[回头看](https://github.com/firefly1office/lookingback-bench)：12 个虚构的人，每人三年的随手记，一共 288 道题，中英各半。考当时怎么想、现在怎样、怎么变的，也考哪件只是想象过、哪件是别人的、哪件说过别再提。我们的库在上面不算好：只看交出的前 8 条，该找的找齐 53.9%（0.46.0），跟同样认封存的 BM25（54.4%）分不出高下，普通的向量检索有 77.9%。哪几处不行，那边写着。

- **数据归属**　核心库默认本机明文存储，建议单写者。使用云端模型时，客户端可能把检索结果发给模型服务商。
- **封存与删除**　封存可逆。全量读取需要显式传入 `{ includeSealed: true, reason: '用途' }`。数据以 JSONL 为准，存在 SQLite 库且封存历史分叉时会拒绝读取。永久擦除是单独的操作。
- **相似旧事**　字面检索可能混淆人物、计划和已经发生的事。可加[本机模型核对](docs/local-recall-zh.md)。[常见问题](docs/pitfalls.md) · [规模上限](docs/limits.md)

## 开发进程与开放问题

我们正在证明什么、证到了哪一步、哪些问题还没人做，都公开在 [ROADMAP](ROADMAP.md)。负结果也写在里面。想接哪一条，到对应的 issue 里留言就可以开始。第一次参与，可以从 [good first issue](https://github.com/firefly1office/then-later/labels/good%20first%20issue) 开始。

现在开放的：中文口语问句召回 · 中文端到端对照 · 时间真实的中文评测集（已有第一版：[流年](https://github.com/zyssnhai/qi-liunian)、[回头看](https://github.com/firefly1office/lookingback-bench)） · 该拒答的题 · 十万条以上的可重建索引 · 书桌跨日续作 · 从模型内部看「记忆推动选择」

## 深入了解

- [当时与后来的数据结构图](docs/assets/then-later.png) · [宿主与记忆库的分工](docs/host-boundary-zh.md)
- [留白书桌](packages/desk/README.md)是独立的创作空间预览，支持预约和作品版本管理。[她的自由契约](packages/desk/AUTONOMY.md)
- [备份、恢复演练与体检](docs/scale-zh.md) · [全部文档](docs/README.md) · [English docs](docs/en/README.md)

## 许可证

你可以自行部署记忆库、换模型、迁出数据。接入 MCP 时，请根据你实际运行的命令查看许可。

| 你用的部分 | 许可证 |
|---|---|
| 记忆核心 `then-later` 和记忆服务 `then-later-mcp` | [Core · MIT](packages/core/LICENSE) · [MCP · MIT](packages/mcp/LICENSE) |
| 仓库里的其他部分：适配器、示例、工具、文档，还有 `whale-drafts`、`whale-emotion-intake` 两个小包 | [MIT](LICENSE)，另有标注的文件按各自许可使用 |
| 留白书桌 `whale-desk`：`packages/desk` 里的全部内容，含 `whale-desk-mcp` 命令和一键接入包（需要 Node.js 22.13+） | [AGPL-3.0-only](packages/desk/LICENSE) · [书桌声明](packages/desk/NOTICE) |

分发 MIT 代码的副本或实质性部分时，请保留版权和许可声明。第三方代码及评测材料的来源和许可见[第三方声明](THIRD_PARTY_NOTICES.md)。

<details>
<summary>开发检查</summary>

```sh
npm test
npm run check
npm run check:desk
```

[持续集成](https://github.com/firefly1office/then-later/actions/workflows/check.yml) · [贡献指南](CONTRIBUTING.md) · [变更记录](CHANGELOG.md) · [安全反馈](SECURITY.md)

</details>

如果你也想让 AI 记得自己是怎么一路改变的，欢迎给 **then-later** 点个 Star。
