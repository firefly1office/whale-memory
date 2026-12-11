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
| Arguments | `-y` and `whale-memory-mcp` (one per line) |

Or paste this into the JSON config:

```json
{
  "mcpServers": {
    "whale-memory": { "command": "npx", "args": ["-y", "whale-memory-mcp"] }
  }
}
```

In Claude Code it is one line:

```sh
claude mcp add whale-memory -- npx -y whale-memory-mcp
```

**Prefer HTTP?** Start the server in a terminal; it prints the address and the token to use:

```sh
npx -y whale-memory-mcp --http 7777
```

In your client choose HTTP, set the URL to `http://127.0.0.1:7777/mcp` and add the header `Authorization: Bearer <the printed token>`. The server only listens on your own machine.

**Where the memory lives**: by default under your home folder (`%USERPROFILE%\.whale-memory\data` on Windows, `~/.whale-memory/data` on macOS and Linux). To use another folder, add `--data` and a full path at the end of the arguments. **Do not keep the memory inside the program folder**: deleting an old copy when you upgrade would delete the memory with it.

Running from a source archive, connecting a local model, or `npx` not starting on Windows: see [Connect your client](docs/en/connect.md).

## See it in 30 seconds

```sh
npx -p whale-memory-core whale-demo
```

It writes one experience, changes its mind two days later, then asks "her now" and "her on that day" the same question. The demo uses a temporary folder and deletes it at the end.

![One reading note; she changed her mind later](docs/assets/demo.gif)

## What it records

An experience has two layers: `then` is what was written at the time and never changes; `later` holds later thoughts and is only ever appended.

```json
{ "day": "2026-11-14",
  "then": { "text": "read the passage by the office door", "thought": "if I don't say it now there is really nothing between us" },
  "later": [{ "at": "2026-11-15T09:12:00Z", "thought": "now I think he was protecting a friend" }] }
```

![What she thought then is kept; later thoughts are appended](docs/assets/then-later.png)

So you can ask her "what did you think then" and "how do you see it now", and each answer points to its source. You can also go back to a given day: only what was written before it is visible.

## What it does not do

- **No user profiling.** It stores *her* experiences, not a file on you.
- **No guessing.** If it cannot find it, it says so; if it is unsure, it says that.
- **It never brings up what she sealed or never said.** Sealing means "not mentioned again", not "deleted"; real deletion is a separate erase.
- **It never treats an imagining as something that happened.** The futures she imagines (hopes, fears) live in a separate drawer that never comes up by itself and can never be used to show that anything happened (0.40+, off by default; see section 4 of [host-boundary-zh.md](docs/host-boundary-zh.md)).

## Use it from code

| What you want | Where to start |
| --- | --- |
| Read and write from JavaScript | `npm install whale-memory-core` (note the `-core`: the `whale-memory` package on npm is somebody else's), then the [tutorial](docs/en/tutorial.md) |
| Use the command line | `npx -y -p whale-memory-core whale-memory`, or `node adapters/cli/memory-cli.mjs` in the repo |
| Call it from Python or another long-running process | [Local service](docs/en/service.md), with a zero-dependency [Python client](adapters/python/whale_memory_http.py) |
| Run a working host first | [80-line reference host](examples/reference-host/host.mjs) |
| Use it in DSH | [DSH skill and setup](examples/dsh-plugin/dsh-whale-memory/README.md) |

## Documentation

English:
- [Connect your client](docs/en/connect.md): stdio, JSON config, HTTP, local model
- [Tutorial](docs/en/tutorial.md): write, recall, change your mind, wake up the next day
- [Pitfalls](docs/en/pitfalls.md) · [Limits and non-guarantees](docs/en/limits.md) · [Results and limits](docs/en/eval.md)
- [Local service](docs/en/service.md)
- Back up, rehearse a restore, health check: `npx -y -p whale-memory-core whale-memory backup` / `restore-check` / `doctor`

The rest of the documentation is in Chinese; see the [Chinese documentation index](docs/README.md). Evaluation data and development notes are in [docs/reports/](docs/reports/) (Chinese).

## Results and limits

- **It does not make things up.** Ask about a detail that was never recorded and it answers "no record"; on the fictional evaluation corpus the fabrication rate is 0.
- **Literal retrieval has a ceiling.** Without a model, near-identical events ("a different person did it", "a plan reported as done") are hard to tell apart. If false recalls matter to you, add a local model as a checker (see [Connect your client](docs/en/connect.md)).
- **Single writer.** One program should write a given memory folder; storage is plain text, protected by your own computer's permissions.

What these numbers do and do not cover: [Results and limits](docs/en/eval.md).

## Checks

```sh
npm test      # all tests
npm run check # syntax, tests, privacy canary, evaluation gates
```

MIT licensed — see [LICENSE](LICENSE). Please read [CONTRIBUTING.md](CONTRIBUTING.md) before contributing; changes are in [CHANGELOG.md](CHANGELOG.md); privacy and security issues in [SECURITY.md](SECURITY.md).
