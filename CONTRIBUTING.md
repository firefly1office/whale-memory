# 参与这个项目

[中文](CONTRIBUTING.md) · [English](#english)

这个项目关心的是：一个角色能不能拥有自己的经历，并且回头看的时候，还能看见自己怎么变的。

第一次参与，可以从标着 [good first issue](https://github.com/firefly1office/then-later/labels/good%20first%20issue) 的问题开始；想做大一点的，看 [ROADMAP](ROADMAP.md) 里的开放问题。

欢迎的贡献：

- 缺陷报告，尤其是数据读不回来、跨会话看到不该看的东西
- 接入示例（别的宿主、别的语言、别的 agent 框架）
- 测试：召回是否准确、损坏文件是否保住、隐私边界是否守住
- 文档与翻译

不欢迎的提交：

- **真实的聊天记录、真人隐私、真实会话编号、本机绝对路径**
- API key、token、cookie
- 把 `then` 覆盖掉的"优化"
- 让人物"更像人"但删除历史的功能

## 第一次来，先看这几行

- **接口说明在哪**：哪些函数能放心用，看[包的 README](packages/core/README.md)；每个函数收什么、交回什么，看 [index.d.ts](packages/core/index.d.ts)；库保证什么、不保证什么，看 [v1 契约](docs/contract-v1-zh.md)。
- **例子能不能拿走**：能。例子和核心包都是 [MIT 许可](LICENSE)，可以拿走，可以改，可以放进你自己的项目。最短的一份是 [examples/my-own-ai](examples/my-own-ai/README.md)：一个文件，一条测试，都在 `packages/core/examples` 里。（书桌 `packages/desk` 例外，它用的是 AGPL-3.0。）
- **第一次提交怎么做**：在 GitHub 上点 Fork，得到你自己的一份，再照下面打。只改了上面那个例子的，`npm test` 可以先换成 `node --test tests/my-own-ai.test.mjs`，快得多。Windows 的 PowerShell 说不让跑 `npm`，就打 `npm.cmd`。

```sh
git clone https://github.com/你的用户名/then-later.git
cd then-later
git switch -c my-first-change
npm test                             # 改之前先跑一遍，都通过再动手；改完再跑一遍
git add -A
git commit -m "说清楚改了什么"
git push -u origin my-first-change   # 然后回到 GitHub 上点 Compare & pull request
```

## 开发环境

- Node.js 20 或更新（CI 同时跑 20 与 22）
- 没有第三方依赖，`git clone` 完就能跑

```sh
node packages/core/demo.mjs
npm test
node tools/privacy-canary.mjs
```

## 改动前先想清楚的四件事

1. **旧的内容不能删**：`then` 是当时，`later` 是后来，只追加
2. **没有证据就说没有**：召回为空就是空，不要补一段"看起来合理"的
3. **隐私按会话隔离**：日记只在一对一；别人的私事不跨会话
4. **别替角色做决定**：什么时候记、记多细，是角色和宿主的事

## 提交 PR

- 一个 PR 只做一件事；说明里写清楚"改了什么、为什么、怎么验证的"
- 带测试；没有测试的修补丁，请说明手工验证步骤
- 涉及数据格式的改动，必须向后兼容，并在 PR 里写明迁移方式
- 提交信息用中文或英文都行，说清楚即可

## 版本与发布

遵循语义化版本：

- **patch**（0.1.x）：修缺陷、改文档、不改数据格式
- **minor**（0.x.0）：加字段、加命令、仍能读旧数据
- **major**（1.0.0 起）：需要迁移，或改变 `then` / `later` 的语义

仓库里这些包会发到 npm。前四个用同一个版本号、同一个 tag，一起发：

| 包 | 目录 | 包名 | tag 前缀 |
| --- | --- | --- | --- |
| 核心 | `packages/core` | `then-later` | `core-v*` |
| 记忆服务（MCP） | `packages/mcp` | `then-later-mcp` | `core-v*` |
| 旧名字的两个 | `packages/whale-memory-core`、`packages/whale-memory-mcp` | `whale-memory-core`、`whale-memory-mcp` | `core-v*` |
| 情绪采集 | `packages/emotion-intake` | `whale-emotion-intake` | `emotion-v*` |
| 作品稿本 | `packages/drafts` | `whale-drafts` | `drafts-v*` |

发版流程（以要发的那个包为准）：

1. 更新 `CHANGELOG.md` 的 `[Unreleased]`，改成 `<包前缀>-v<版本>` 与日期（例如 `## [drafts-v0.1.0] - 2026-11-23`）
2. 改对应包 `packages/<包>/package.json` 的 `version`。核心改了版本号、`exports`、`bin` 或导出的名字，再跑一遍 `node tools/old-packages.mjs`：两个旧包是照着核心生成的，别手改（它们的 README 除外）
3. 语法/测试/闸门全过：`npm run check`（发布作业里也会再跑一次）
4. 打对应前缀的 tag：`git tag core-vX.Y.Z` / `emotion-vX.Y.Z` / `drafts-vX.Y.Z`，再 `git push origin <tag>`
5. tag 会触发 `.github/workflows/publish.yml` 里对应的作业，用 npm trusted publishing（OIDC）发布；失败不会消耗版本号，修完后删掉 tag 重打（`git tag -d <tag>` + `git push origin :refs/tags/<tag>`，再重新 `git tag` / `git push`）
6. 在 GitHub 建 release，正文取 CHANGELOG 对应段落

注意：`workflow_dispatch` 会同时尝试三个作业；只想发一个包时，用 tag，不要用手动触发。

破坏性改动必须在 PR 标题里写 `BREAKING`，并在 CHANGELOG 里单独一段。

## 跑不过怎么办

先看 `npm test` 的具体失败项。数据相关的失败，**先备份 `THEN_LATER_DATA_DIR` 再动手**——这个项目里，数据比代码重要。

---

## English

Short version:

- First time here? Start with an issue labelled [good first issue](https://github.com/firefly1office/then-later/labels/good%20first%20issue). For bigger problems, see the open problems in the [roadmap](ROADMAP.en.md).
- Where the interface is described: [index.d.ts](packages/core/index.d.ts) says what each function takes and returns, the [package README](packages/core/README.md) says which ones are stable, and the [v1 contract](docs/contract-v1-zh.md) says what the library guarantees (the last two are in Chinese).
- The core package and the examples are [MIT licensed](LICENSE): take them, change them, put them in your own project. The shortest example is [examples/my-own-ai](examples/my-own-ai/README.md#english), one file and one test, both in `packages/core/examples`. (The desk in `packages/desk` is different: it is AGPL-3.0.)
- Your first change: fork the repository on GitHub, clone your fork, make a branch with `git switch -c my-first-change`, change one thing, run `npm test`, commit, push, then open a pull request on GitHub. If you only touched that example, `node --test tests/my-own-ai.test.mjs` is much faster.
- Contributions welcome: bug reports (especially lost records or cross-chat leaks), integration examples, tests, docs, translations.
- Do **not** submit real chat logs, personal data, real session ids, local absolute paths, API keys, or cookies.
- Node.js 20+ (CI runs 20 and 22); no dependencies. Run `npm test` and `node tools/privacy-canary.mjs` before opening a PR.
- Design rules: `then` is immutable, `later` is append-only; never fabricate when evidence is missing; keep diary content to one-to-one conversations; let the character decide what to remember.
- One PR = one change, with tests and a short "what / why / how verified" note. Data-format changes must stay backward compatible and describe migration.
- When tests fail on data, back up `THEN_LATER_DATA_DIR` first. In this project, data matters more than code.