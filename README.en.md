# Whale-memory · an autobiographical memory for an AI companion

**Write the past of an AI character.** What she thought then, how she changed her mind later —
old views are never overwritten, changes are only appended.

She read a chapter yesterday and changed her mind today. Can she still go back to the person she was yesterday? That is what this project makes possible.

[中文](README.md) · [English](README.en.md) · [All English docs](docs/en/README.md)

[![Public examples](https://github.com/firefly1office/whale-memory/actions/workflows/check.yml/badge.svg)](https://github.com/firefly1office/whale-memory/actions/workflows/check.yml)

## Connect it to your AI client

You need [Node.js](https://nodejs.org/) 20 or newer. No clone, no API key; the memory stays on your own computer.

**Any MCP client** (Claude Desktop, Cursor, Cherry Studio and others): add an MCP server, choose stdio, and fill in:

| Field | Value |
| --- | --- |
| Command | `npx` |
| Arguments | `-y` and `whale-memory-core` (one per line) |

Or paste this into the JSON config:

```json
{
  "mcpServers": {
    "whale-memory": { "command": "npx", "args": ["-y", "whale-memory-core"] }
  }
}
```

In Claude Code it is one line:

```sh
claude mcp add whale-memory -- npx -y whale-memory-core
```

**Prefer HTTP?** Start the server in a terminal; it prints the address and the token to use:

```sh
npx -y whale-memory-core --http 7777
```

In your client choose HTTP, set the URL to `http://127.0.0.1:7777/mcp` and add the header `Authorization: Bearer <the printed token>`. The server only listens on your own machine.

**Where the memory lives**: by default under your home folder (`%USERPROFILE%\.whale-memory\data` on Windows, `~/.whale-memory/data` on macOS and Linux). To use another folder, add `--data` and a full path at the end of the arguments. **Do not keep the memory inside the program folder**: deleting an old copy when you upgrade would delete the memory with it.

Running from a source archive, connecting a local model, or `npx` not starting on Windows: see [Connect your client](docs/en/connect.md).

## Ten minutes

Node.js 20 or newer. Offline, no API key, data goes to `./data`:

```sh
git clone https://github.com/firefly1office/whale-memory.git
cd whale-memory
node adapters/cli/memory-cli.mjs write --text "Read the opening; closed the book wondering: does the lighthouse keeper keep the light alone because he is afraid of the dark?" --thought "I thought he was afraid of the dark."
node adapters/cli/memory-cli.mjs revise --id <the id printed above> --thought "She is keeping the light for the boats that come back late."
node adapters/cli/memory-cli.mjs read --id <id>
node adapters/cli/memory-cli.mjs read --id <id> --as-of 2026-11-14
```

The last one is **going back to the person she was that day**: only the thoughts written before that date are visible.

![One reading note; she changed her mind later](docs/assets/demo.gif)

`then` is fixed the moment it is written; `later` is only ever appended. That is the whole mechanism — everything else grew around it.

## What one experience looks like

```json
{ "day": "2026-11-14",
  "then": { "text": "read the passage by the office door", "thought": "if I don't say it now there is really nothing between us" },
  "later": [{ "at": "2026-11-15T09:12:00Z", "thought": "now I think he was protecting a friend" }] }
```

![What she thought then is kept; later thoughts are appended](docs/assets/then-later.png)

## Numbers

| | |
|---|---|
| Fabrication rate | **0** — ask about a detail that was never recorded and she answers "no record"; same on the dev and held-out sets |
| Basic recall (strict, first hit, no model) | Literal 282/401 (70.3%), hybrid 352/401 (87.8%, P50/P95 7.87/11.81 ms on 200 records). Held-out positives: 69/99 and 81/99 respectively. Both abstained on all 34 negative cases; hybrid answered with a wrong first hit on 7/359. **On three independently written blind sets (v5–v7), hybrid got 89/150, 93/150 and 97/150 first hits but falsely recalled 24/100, 41/100 and 38/100 negatives** (v7 on its single blind run: 97/150, 45/100), mostly events that never happened, plans reported as done, or near misses with the right person but a different action or stage; see [the evaluation log](docs/eval-v2-zh.md). |
| Layered explicit recall (local Qwen3-4B) | v3 first hit 136/150 (90.7%), false recalls 0/100, single-worker P50/P95 1.970/5.836 s. |
| Sealing vs. leaking | 1290 checks (counted live by `whale-eval`), **0** leaks |
| Tests | 1103, CI runs ubuntu / windows × node 20 / 22 |

The corpus is 200 fictional experiences / 452 cases (plus a 33-case quick regression set) — [what it cannot measure](docs/eval.md) is written down too. Do not read this table as general accuracy.

## What it does not do

- **No user profiling.** It stores *her* experiences, not a file on you.
- **No guessing.** If it cannot find it, it says so.
- **It never brings up what she sealed or never said.** That is "not mentioned", not "deleted".

## Wiring it into something

| What you want | Where to start |
| --- | --- |
| Let DSH read and write experiences via commands | [A self-contained DSH skill](examples/dsh-plugin/dsh-whale-memory/README.md) |
| Connect to Claude Desktop / Claude Code / Cursor | `npx -y whale-memory-core` · [Connect your client](docs/en/connect.md) |
| Call it over local HTTP (Python or any long-running process) | [Local service](docs/en/service.md): `node packages/core/bin/whale-memory-serve.mjs --data <dir> --token-file <file>`. Loopback only, bearer token required, the same tool table as MCP, no import / export / delete. A zero-dependency Python client is in [adapters/python/whale_memory_http.py](adapters/python/whale_memory_http.py); from 0.33.0 the npm package ships it too: `npx -y -p whale-memory-core whale-memory-serve --data <dir> --token-file <file>` |
| Check, back up, and rehearse a restore | `node tools/doctor.mjs <dir> --json`, `node tools/backup.mjs --data <root> --out <dir>`, `node tools/restore-check.mjs --from <backup>`; `node tools/ops-drill.mjs` runs the whole chain (seed → back up → retract → restore → check → erase → scan bytes for leftovers → a truncated backup must be rejected) in a temp directory. The same tools sit behind the unified entry `whale-memory doctor / backup / restore-check` (from 0.33.0, straight from npm: `npx -y -p whale-memory-core whale-memory doctor <memory dir>`; in the repo: `node packages/core/bin/whale-memory.mjs`) |
| Several processes writing at once | The contract is still single-writer. In practice, every read-compute-write in the file backend takes the same directory write lock, and sqlite uses `busy_timeout` plus bounded retries; 4 processes × 200 writes lost nothing in testing ([storage backends, in Chinese](docs/storage-backend-zh.md)). Growth curve: `node tools/bench-growth.mjs` (1k → 200k, [notes in Chinese](docs/scale-zh.md)) |
| Run a working host first | [80-line reference host](examples/reference-host/host.mjs): `node examples/reference-host/host.mjs --data ./xiaozhou` |
| Read and write it from JavaScript | `npm install whale-memory-core`. Note the `-core`: the `whale-memory` package on npm is somebody else's and has nothing to do with this project |

## Read these four before integrating

- [Ten-minute tutorial](docs/tutorial.md): write, recall, change your mind, wake up the next day
- [Known pitfalls and boundaries](docs/pitfalls.md): limits of literal retrieval, single-writer assumption, sealing is not deletion, the owner gate is the host's job
- [Limits and non-guarantees](docs/limits.md): measured scale, plaintext storage, deletion semantics
- [Evaluation](docs/eval.md): how accurate it is, whether it fabricates, whether it misses

Everything else (architecture, schema, threat model, cross-window memory, porting guide, the technical report) now lives in [docs/archive/](docs/archive/).

## Checks

```sh
npm test      # every test under tests/, both CLIs run
npm run check # syntax + copy consistency + tests + canary + recall evaluation
```

MIT licensed — see [LICENSE](LICENSE). Please read [CONTRIBUTING.md](CONTRIBUTING.md) before contributing; changes are in [CHANGELOG.md](CHANGELOG.md); privacy and security issues in [SECURITY.md](SECURITY.md).
