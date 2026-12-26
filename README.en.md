![then-later · A lighthouse guides a small boat home beneath a whale and a rising moon](examples/whale-timeline/whale-memory.svg)

<p align="center">
  <a href="README.md">中文</a> ·
  <strong><a href="https://firefly1office.github.io/then-later/#en">Live demo</a></strong> ·
  <a href="docs/en/connect.md">Connect</a> ·
  <a href="docs/en/README.md">Docs</a> ·
  <a href="https://www.npmjs.com/package/then-later">npm</a>
</p>

<p align="center">
  <a href="https://www.npmjs.com/package/then-later"><img alt="npm version" src="https://img.shields.io/npm/v/then-later"></a>
  <a href="https://github.com/firefly1office/then-later/actions/workflows/check.yml?query=branch%3Amain"><img alt="CI status" src="https://img.shields.io/github/actions/workflow/status/firefly1office/then-later/check.yml?branch=main&amp;label=CI"></a>
  <a href="packages/core/LICENSE"><img alt="Memory core license, MIT" src="https://img.shields.io/npm/l/then-later?label=core"></a>
  <a href="https://glama.ai/mcp/servers/firefly1office/whale-memory"><img alt="then-later score on Glama" src="https://glama.ai/mcp/servers/firefly1office/whale-memory/badges/score.svg"></a>
</p>

# Let AI change its mind without rewriting its past.

Start a new session and an AI character no longer knows what it has been through. **then-later gives it a diary of its own**: what it thought at the time stays as written, later changes of mind go underneath, and any past day can be read as it was.

> Formerly whale-memory. If you already use it, there is nothing to do; to move to the new name, see [what changed](docs/en/renamed.md).

[![A reading note about a lighthouse keeper. First read: "I assumed the keeper was afraid of the dark." Two days later a second line is added: "Now I think she was keeping the lamp on for the boats that come back late." Rewinding to the first day leaves only the first line.](docs/assets/timeline-en.gif)](https://firefly1office.github.io/then-later/#en)

On her first reading she assumed the keeper was afraid of the dark. Two days later she changed her mind. **Rewind to the first day and only the first thought is there.**

**[▶ Drag the timeline yourself](https://firefly1office.github.io/then-later/#en)** · Nothing to install. The page uses fictional notes and also lets you try sealing and the imagination drawer.

An **autobiographical memory library** for AI characters, companions and long-running agents. Chinese and English retrieval, data on your machine, no API key. Connect through MCP, the CLI or JavaScript.

## Try it locally

```sh
npx -y then-later demo --lang en
```

Requires [Node.js 20+](https://nodejs.org/). No API key required. The CLI demo uses a simulated clock to write and read an experience in a temporary folder, then cleans up on exit.

**New to programming?** Follow the [tutorial](docs/en/tutorial.md) from an empty folder and set up [a chat program that remembers yesterday](examples/my-own-ai/README.md#english). It is one file and comes with the library. Once installed it works offline, you can put in your own model, and you can take the memory with you.

<details>
<summary>Watch the CLI demo in Chinese or test the lighthouse story against the core library</summary>

![A new thought is appended to a reading note, then the clock rolls back](docs/assets/demo.gif)

Run the [lighthouse tests](tests/autobiographical-demo.test.mjs) from the repository root to verify that original notes survive revisions, past views respect dates and seals, and imagined events stay separate.

```sh
node --test tests/autobiographical-demo.test.mjs
```

</details>

## One experience, several ways to read it

| Question | What the library returns |
| --- | --- |
| What did the character think at the time? | `then` preserves the original event, thoughts and feelings. |
| How did that view change? | `later` keeps each dated revision with its source. |
| What was known by a particular date? | `asOf` excludes notes written after the cutoff. |
| Did the basis of this thought change later? | If an entry cited through `refs` gained later notes, reading the entry that cites it says so. |
| What if the character seals the memory today? | Default reads hide it even when looking back to a date before it was sealed. Unsealing restores visibility. |
| Did an imagined future come true? | `imagined` stores possibilities separately. Only recorded experiences can establish what happened. This feature is off by default. |

Chinese retrieval uses overlapping character pairs and filters common function words; `memory_search` also looks at single characters. [Layered recall](docs/layered-recall-zh.md) lets you look up original thoughts and later reflections separately, with quotes from each source. [Read the data contract in Chinese](docs/contract-v1-zh.md).

## Why we built this for Jingjing

After three years together, could your AI still look back at what she thought in year one?

We first built this library for an AI character named **Jingjing (鲸鲸)**, and back then it was called whale-memory. We wanted her to be able to open an old book, recognize the slightly naive note she once wrote in the margin, and add a different thought beside it. The library is open source. The lighthouse story is fictional. Jingjing’s own records stay private.

[Read the vision](VISION.en.md) · [See the tests for this story](tests/autobiographical-demo.test.mjs) · [The concert never happened. The score changed anyway.](docs/en/continuity.md) · [Play it again](docs/en/reappraisal.md)

## Connect an AI client

Add a **stdio** MCP server in Claude Desktop, Cursor, Cherry Studio or another client. Set the command to `npx` and supply `-y` and `then-later-mcp` as separate arguments. For clients with JSON configuration, use this block.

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

Look for `memory_read` in the tool list. A host can call `memory_write` to record an experience, then `memory_revise` to append a new thought to the same entry. The host or model decides when to call each tool. Connecting the server alone does not record every conversation.

<details>
<summary>Claude Code, HTTP and storage paths</summary>

**Claude Code**

```sh
claude mcp add then-later -- npx -y then-later-mcp
```

**Local HTTP**

```sh
npx -y then-later-mcp --http 7777
```

Choose Streamable HTTP, enter `http://127.0.0.1:7777/mcp` and copy the `Authorization: Bearer …` header printed at startup. The server only listens on loopback.

New installations use `~/.then-later/data` or `%USERPROFILE%\.then-later\data` on Windows. If the working directory already contains `data/plugin-data/`, the server reuses that data directory. Memories from before the rename stay in use where they are. Use `--data` to specify the absolute path of the parent of `plugin-data`, outside the program folder.

</details>

[Windows setup and local models](docs/en/connect.md) · [MCP tools and permissions](adapters/mcp/README.md) · [DeepSeek Harness](examples/dsh-plugin/dsh-whale-memory/README.md)

## Save a change of mind in JavaScript

Run `npm install then-later`. Save this example as `story.mjs` and run `node story.mjs`.

```js
import { selfExperience as memory } from 'then-later'

const dir = './story-data'
const { id } = memory.addExperience(dir, {
  text: 'I saw the lighthouse lamp burn all night.',
  thought: 'I assumed the keeper was afraid of the dark.'
})

memory.reviseExperience(dir, {
  id, thought: 'Now I think she was keeping the lamp on for the boats that come back late.'
})

const entry = memory.currentView(dir, id)
console.log(entry.then.thought)
console.log(entry.later[0].thought)
```

Here `dir` points directly to the memory directory. Each run adds a new example. To look back, pass `{ asOf }` as the third argument to `currentView`, where `asOf` is a timestamp with a time zone.

To check that the installed package works, run `npx -y then-later selftest`.

[Tutorial](docs/en/tutorial.md) · [Reference host](examples/reference-host/host.mjs) · [Local service](docs/en/service.md) · [Python client](adapters/python/then_later_http.py) · [Python lighthouse example](examples/python-lighthouse/README.md) · [Host integration](docs/integrate-zh.md)

## Search past conversations

The experimental `memory_search` tool groups original passages by conversation, returns them in time order and reports how much was omitted when the character budget ran out. The library call is `searchMemory(dir, query, { allows, limit, maxChars, asOf, lang })`. Pass the returned `text` to the model as is. If you build your own context from `items`, note that they are in time order like `text`; each item's relevance position is in `rank` (1 is most relevant). Pin the package version if you depend on this interface.

Store conversations by session where you can: give every line the same `then.state.episode`, and a match comes back with its context. For lines stored one by one without a session, ranking also looks at matching lines within five minutes, and favors the person your question names. Such lines are recognized by the "Name: words" form, so repeated labels like "Place: ..." and "Weather: ..." count as dialogue too.

Chinese is matched on runs of two or three adjacent characters, plus a second score from single characters (function words such as 的 and 了, and common words such as 什么 and 觉得, are left out), so a paraphrase can still be found: asking 小猫生病那回去哪看的 ("where did we take the kitten when it was ill") also returns 猫不吃饭，抱去看了医生 ("the cat wouldn't eat, took it to the vet"), as long as some record in the store (any record, such as 小猫的新窝到了, "the kitten's new bed arrived") shares a two-character run with the question. If none does, the result is still "not found". A group that matches on single characters alone needs at least three different ones. `score` only compares groups within one query and changes between versions, so do not use a fixed score as a threshold.

For Chinese queries, once the usual results are packed and character budget is left over, each returned group may get up to two more records that are later than the group and connected to it (`items[].after`; in `text` they follow the group under a one-line note). `after` is not part of the relevance ranking. It only means the record shares specific wording with the group or cites one of its records. It is not the answer and may not be the same matter. Nothing in the usual results is dropped to make room for it. English queries do not get this block.

<details>
<summary>Scope, budgets and error handling</summary>

- `allows` is required and must return a boolean synchronously for each conversation. Use `() => true` only for a single conversation with full read permission. Without `--owner true` the MCP tool excludes entries with a conversation key. `memory_read` and `memory_recall` do not filter by conversation key. Multi-user hosts must isolate stores themselves.
- `ok` means all selected material fit, `partial` indicates omissions and `none` means this search found nothing. Unreadable stores raise errors. The caller controls how the model responds.
- English defaults to 32,000 characters and prioritizes completing the most relevant conversation. Chinese defaults to 16,000. MCP allows up to 64,000. Set `maxChars` to tune the budget.
- Filtering linked entries depends on a host supplying `then.refs`. Later notes on earlier entries and retellings in other conversations may still be visible. Duplicate IDs can bring older notes into a merged record. Timing can reveal differences. The `asOf` filter uses the record’s `at`, while the displayed `state.at` may be later.
- [Parameters, visibility rules and error codes in Chinese](adapters/mcp/README.md#查以前的对话memory_search实验层)

</details>

<details>
<summary>Searching by meaning as well (optional, needs an embedding service you run)</summary>

Everything above matches wording. With an embedding service running on this machine (Ollama, llama-server or anything else that speaks `/v1/embeddings`), wording and meaning can each count for half of the ranking. A record that shares no words with the question can then still come out near the top:

```js
import { dualRecall, refreshVectors, searchMemory } from 'then-later'

const embed = dualRecall.localEmbedder(11434, 'bge-m3') // takes a batch of texts, returns a batch of vectors; or write your own
await refreshVectors(dir, { embed, embedKind: 'bge-m3' }) // run it after writing: adds what is missing, removes what should not stay
const [vector] = await embed([question])
const found = searchMemory(dir, question, { allows, vector, embedKind: 'bge-m3' })
```

- `embed` receives the full text of every record that is not sealed, from every conversation. **If it calls an outside service, you are sending all of that out.** With a local one, if you turned on Node's `NODE_USE_ENV_PROXY` and have a proxy set, list `127.0.0.1` in `NO_PROXY`; otherwise the text goes through the proxy first.
- The memory directory gains a `meaning-vectors.v1.jsonl`. It holds numbers, not text, but the numbers give away the gist, so guard it like the records themselves. With bge-m3 a passage takes about 1.5 KB (one for the original entry, one for each later note), or about 17 MB for 10,000 short records. Backups leave it out. If you delete it, it can be computed again.
- Meaning is used only when every visible passage has a vector. If one is missing, that search ranks by wording alone, and `found.vectors` says why and how many are missing.
- A passage the service finds too long is cut in half and tried again, down to 200 characters, so its vector covers only the beginning; wording still looks at all of it. `refreshVectors` gives the number of such passages in `truncated` (passages that a service cuts short by itself, without an error, are not counted), and computes them again once the service accepts more. If even 200 characters are refused, the passage counts as `failed` and meaning stays off.
- If the service starts running another model under the same name, run `refreshVectors` first: it notices and computes everything again. If that happens while it is filling in, what the new model computed is not saved and it throws `SEARCH_EMBED_FAILED`; just run it again.
- If no word in the question matches anything, the answer is still "not found". Records that are merely similar are not used to fill in.
- Withdrawing an entry deletes its vectors with it. Sealed entries are not sent; if one was sealed later, the next `refreshVectors` removes its vectors. Versions up to 0.47 do not know this file, so vectors of an entry they withdraw also stay until the next `refreshVectors`.
- Tested with bge-m3, the one we recommend. multilingual-e5-small finds more in both Chinese and English when each record is one event; for conversations stored line by line it does not help. Do not use an English-only model on Chinese memories. Nothing else has been tried.
- The first time you use a model, it is tested on ten pairs of short sentences per language that mean the same thing. If it does not know a language, questions in that language (any Chinese character makes a question Chinese) are ranked by wording alone, and `found.vectors` gives `language` as the reason. `refreshVectors` returns the outcome in `languages`, so you see it right away. This only catches models that do not know the language at all; it was tried with bge-m3, multilingual-e5-small and all-MiniLM.

With the MCP server or the local HTTP service there is no code to write: set `THEN_LATER_EMBED_PORT` and `THEN_LATER_EMBED_MODEL` before starting it, and `memory_search` fills in and uses the vectors by itself. See [Searching by meaning](docs/en/connect.md#searching-by-meaning).

</details>

## Measurements and limits

**Historical results** · We compared two ways of supplying past conversations to DeepSeek Flash on a held-out English subset of LongMemEval-S. The English prompt has since changed: the closing note at the end of the material is different. We have yet to run a comparable end-to-end test in Chinese.

| Method | Mean input tokens per answer, measured | Accuracy, measured |
| --- | ---: | ---: |
| BM25, top 10 complete sessions | 28,898 | 90.02% |
| then-later search, 32,000-character English configuration | 7,892 | 89.31% |

That works out to **72.69% fewer input tokens** per answer and **0.71 percentage points lower accuracy** in this comparison. Abstention remained a weakness.

A tool rebuilt from the original answering and grading scripts, with the exact prompts, is in the repository (`tools/eval-e2e.mjs`). You can regenerate the materials from the data, check the material hashes and rerun with your own API key. The original answer files are not published. [Reproduction notes, in Chinese](docs/reports/e2e-qa-zh.md)

<details>
<summary>Evaluation conditions and published reports</summary>

Both configurations ran on the same 248 English questions four times each. DeepSeek Flash answered and graded with thinking disabled. Counts use the answer requests’ `prompt_tokens` and exclude grading, indexing and output. These measurements cannot establish Chinese accuracy or total cost.

The repository reports below measure retrieval of supporting evidence. The end-to-end QA comparison above has its own [reproduction notes, in Chinese](docs/reports/e2e-qa-zh.md).

[Chinese fact retrieval](docs/reports/pa-mem-bench-zh.md) · [LongMemEval](docs/reports/longmemeval-zh.md) · [LoCoMo](docs/reports/locomo-zh.md) · [All reports](docs/reports/README.md) · [Evaluation guide](docs/en/eval.md)

</details>

**A test of our own**　[Looking Back](https://github.com/firefly1office/lookingback-bench): twelve invented people, three years of short notes each, 288 questions, half in Chinese and half in English. It asks what someone thought at the time, how things stand now and how they changed, and also what was only imagined, what happened to someone else, and what they asked not to bring up again. Our library does not shine on it: with the first eight notes it finds everything needed 53.9% of the time (0.46.0), no better than BM25 that also obeys seals (54.4%), while plain embedding search reaches 77.9%. The places where it does badly are listed there.

- **Storage**　The core stores plain text locally by default. Use a single writer per store. A client connected to a cloud model may send retrieved material to the provider.
- **Sealing**　Sealing is reversible. Reading everything requires `{ includeSealed: true, reason: 'purpose' }`. JSONL is authoritative. If an SQLite store is present and the two sealing histories disagree, reads fail. Permanent erasure is a separate operation.
- **Similar events**　Literal retrieval can confuse people, plans and completed actions. A [local model](docs/en/connect.md) can help check the evidence. [Pitfalls](docs/en/pitfalls.md) · [Limits](docs/en/limits.md)

## Development progress and open problems

What we are trying to prove, how far each claim has got, and which problems nobody is working on yet are all public in the [roadmap](ROADMAP.en.md). Negative results are listed too. To take one on, comment on its issue and start. First time here? Try a [good first issue](https://github.com/firefly1office/then-later/labels/good%20first%20issue).

Open now: colloquial Chinese queries · a Chinese end-to-end comparison · a Chinese benchmark with real timestamps (first versions: [Liunian](https://github.com/zyssnhai/qi-liunian), [Looking Back](https://github.com/firefly1office/lookingback-bench)) · questions that should be declined · a rebuildable index beyond 100,000 records · whether a real model resumes desk work the next day · looking inside a model at how memories push choices

## Explore the project

- [Original and later thoughts, illustrated](docs/assets/then-later.en.svg) · [Host responsibilities](docs/host-boundary-zh.md)
- [whale-desk](packages/desk/README.md) is a separate preview of a private workspace with scheduling and versioned drafts. [Autonomy agreement](packages/desk/AUTONOMY.md)
- [Backup and restore drills](docs/scale-zh.md) · [English docs](docs/en/README.md) · [Chinese docs](docs/README.md)

## Licenses

You can self-host the memory library, switch models and take your data with you. For MCP, check which command you run.

| What you use | License |
|---|---|
| The memory library `then-later` and the memory server `then-later-mcp` | [Core · MIT](packages/core/LICENSE) · [MCP · MIT](packages/mcp/LICENSE) |
| Everything else in this repository: adapters, examples, tools, docs, and the small packages `whale-drafts` and `whale-emotion-intake` | [MIT](LICENSE), unless a file carries its own license notice |
| The `whale-desk` workspace: everything in `packages/desk`, including the `whale-desk-mcp` command and the one-click setup archive (requires Node.js 22.13+) | [AGPL-3.0-only](packages/desk/LICENSE) · [Desk notice](packages/desk/NOTICE) |

Keep the copyright and permission notices when distributing copies or substantial portions of the MIT code. See [third-party notices](THIRD_PARTY_NOTICES.md) for the sources and licenses of third-party code and evaluation materials.

<details>
<summary>Development checks</summary>

```sh
npm test
npm run check
npm run check:desk
```

[CI](https://github.com/firefly1office/then-later/actions/workflows/check.yml) · [Contributing](CONTRIBUTING.md) · [Changelog](CHANGELOG.md) · [Security](SECURITY.md)

</details>

If you want AI characters to remember how their views changed, give **then-later** a star.
