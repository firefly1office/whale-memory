# Local Service

**What this means for the character**: a long-running host can call the same memory over local HTTP/JSON. MCP also supports `--http` with a different protocol. It does not have to cold-start the CLI for every action, and a non-Node host does not have to speak MCP over stdio. Health checks, timeout retries, and idempotent retries for writes have an entry point. The boundaries are the same as MCP: `then` cannot be changed; when there is no record, say there is none; sealed entries are not exposed; the drawer stays closed by default; no import, export, delete, prompt editing, or settings changes.

This is not a service with an SLA. It is one process, synchronous, one request at a time. It is not meant to be exposed directly.

- **Transport**: HTTP/JSON, loopback only, token required.
- **Runtime**: local machine, Node 20+.
- **Dependencies**: none.
- **Boundaries**: same as MCP. `then` cannot be changed; when there is no record, say there is none; sealed entries are not exposed; the drawer stays closed by default; no import, export, delete, prompt editing, or settings changes.

## Start

```sh
# from the npm package (0.33.0 and later)
npx -y -p whale-memory-core whale-memory-serve --data /path/to/data --token-file /path/to/serve.token

# or directly in the repository
node packages/core/bin/whale-memory-serve.mjs --data /path/to/data --token-file /path/to/serve.token
```

`--data` is the data root that contains `plugin-data/`, same as the CLI. If omitted, it uses `WHALE_DATA_DIR`; if that is also omitted, it uses `./data`.

| Option | Effect |
| --- | --- |
| `--data` | Data root. It contains `plugin-data/`. Falls back to `WHALE_DATA_DIR`, then `./data` |
| `--token-file` | Token file. If it does not exist, a random token is generated and written there. If it exists, the file wins. If both this and `WHALE_SERVE_TOKEN` are given, the file wins. **It must be outside the data root** (inside it, the service refuses to start: backups and exports would carry the token away) |
| `WHALE_SERVE_TOKEN` | Another token source. If neither this nor `--token-file` is present, the service does not start |
| `--port` | Port, default `7411`. `0` lets the system pick a free port; the actual port is in the first stdout JSON line |
| `--host` | Accepts only `127.0.0.1` / `::1` / `localhost`. Default `127.0.0.1`. `localhost` always listens on `127.0.0.1` (it is not left to the system resolver); after listening, the actual address is checked again, and a non-loopback address closes the server with exit code 2 |
| `--readonly true` | Read tools only. Write tools are not exposed; calling one gives `unknown_tool` |
| `--owner true` | Opens the **unsaid drawer** (`memory_unsaid`). Open it only on your own machine, for the character herself |
| `--quiet true` | No request logs. Logs normally contain only time, method, route, status, and duration. Raw messages of 500-class errors still go to stderr |
| `--similar-check true` | Turn on the similar-write check for `memory_write` (0.42): if something similar was written in the last 10 minutes, this call is not written and returns `ok: true, written: false` with that entry; call again with `confirm: true` to write it. **Off by default here**: a program that only checks `ok` would treat an unwritten call as written. Turn it on when a model calls this service directly |
| `--exit-on-stdin-close true` | Stop gracefully when stdin reaches its end (see “Stopping” below). The parent must give the service a pipe as stdin; if stdin is not a pipe, the service does not start |

Unknown options are rejected; they are never silently ignored. Options must start with two ASCII hyphens (`--name value` or `--name=value`): a single hyphen (`-readonly`), an em dash (`—readonly`), full-width hyphens (`－－readonly`), a missing prefix (`readonly=true`), extra arguments, and repeating an option all fail with exit code 2. The same holds when forwarded through `whale-memory serve …`. Boolean switches need an explicit `true` or `false`.

The first stdout line is JSON for the parent process. It never contains the token.

| Field | Meaning |
| --- | --- |
| `ready` | Always `true`; the service is listening |
| `url` | Actual URL. With `--port 0`, this contains the system-picked port |
| `port` | Actual port |
| `pid` | Process ID |
| `version` | Service version |
| `api` | API version, `v1` |
| `readonly` / `owner` | Startup switch state |

Startup messages go to stderr. If the token file was just generated, stderr also prints its path.

## Token

A token is required. Without one, the service does not start.

- `--token-file` points to a file. If it does not exist, 32 random bytes are written there. It is create-only and does not overwrite.
- Or set `WHALE_SERVE_TOKEN`.
- The token must be at least 24 characters and contain no whitespace.
- Requests use `Authorization: Bearer <token>`.
- The token file must be outside the data root, for example `%APPDATA%\whale-memory\serve.token` or `~/.config/whale-memory/serve.token`. Inside the data root, the service refuses to start.
- On POSIX, a newly created token file is `0600`. When reading an existing file, any group or other permission (`mode & 077` not zero) makes the service refuse to start; run `chmod 600` first.
- On Windows, `0600` does not apply and a new file inherits the directory permissions (for example, every signed-in user may modify files under `D:\`). When the service creates the token file, it runs `icacls` to remove inheritance and grant full control to the current account. When running as an elevated administrator, explicit entries for SYSTEM and the Administrators group stay (they can take over any file anyway; Windows OpenSSH accepts the same two for private keys); no other account keeps any access. If that fails (for example, `icacls` cannot run), startup continues and stderr says so. **An existing token file is not checked on Windows** (this cannot be judged reliably): if you create or copy a token file yourself, keep it in a directory only you can read.
- Do not commit the token file.

## Routes

Every route except `GET /healthz` requires a token. `GET /healthz` needs no token, but still goes through the Host and Origin checks.

| Route | Token | Returns |
| --- | --- | --- |
| `GET /healthz` | No | `{"ok":true}` |
| `GET /v1/info` | Yes | Name, version, API version, contract version, `readonly` / `owner` / `lang`, enabled tool names, limits (body size, idempotency TTL, idempotent tools) |
| `GET /v1/tools` | Yes | Tool table: names, descriptions, input schemas, annotations for this service configuration |
| `POST /v1/tools/<tool>` | Yes | Calls one tool. The body is the arguments as JSON |
| `GET /v1/doctor` | Yes | Runs a read-only check on the memory directory and returns `report` with `ok`, `checks` and `counts`, plus `notices` when there is something to point out. Each check contains `name`, `ok` and optionally `badLines` counts. Neither `dir` nor `detail` is returned. Returns `501 not_available` if this process has no doctor wired in |
| `GET /v1/metrics` | Yes | HTTP counters and tool timings, without text, queries or IDs. `http.lastMemoryWriteAt` gives the UTC time of the last successful new `memory_write` on this service instance, or `null` since startup. Replayed responses, failed writes and calls not written because of a similar entry leave it unchanged. |

A wrong method returns `405` with an `Allow` header. An unknown path returns `404 not_found`. An unknown tool, or a tool switched off by `--readonly` / `--owner`, returns `404 unknown_tool`.

## Tools

For tool descriptions see [`../../adapters/mcp/README.md`](../../adapters/mcp/README.md). Default tools:

`memory_detail`, `memory_recall`, `memory_search`, `memory_read`, `memory_recap`, `memory_chapters`, `memory_book`, `memory_waking`, `memory_write`, `memory_revise`, `memory_unfinished`, `memory_seal`, `memory_link`, `memory_chapter`, `memory_imagined` (disabled).

`--owner true` adds `memory_unsaid`, limited to `list` in read-only mode. See below for local model tools. Check `GET /v1/tools` for the active list. With `WHALE_EMBED_PORT` and `WHALE_EMBED_MODEL` set before starting, `memory_search` also [searches by meaning](connect.md#searching-by-meaning).

## curl example

Replace `<result.id>` and `<result.at>` with `result.id` and `result.at` from the first write. The final read should show the original text with an empty `later` array.

```sh
TOKEN=$(cat /path/to/serve.token)

# write one entry
curl -sS http://127.0.0.1:7411/v1/tools/memory_write \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"text":"Today I fixed the old boat.","thought":"I thought it was only about going to sea."}'

# recall
curl -sS http://127.0.0.1:7411/v1/tools/memory_recall \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"query":"old boat"}'

# change your mind: append a later thought, never edit the original
curl -sS http://127.0.0.1:7411/v1/tools/memory_revise \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"id":"<result.id>","thought":"Later I thought fixing it was not only about going to sea."}'

# Turn back to that day: only what had been written and thought by then
curl -sS http://127.0.0.1:7411/v1/tools/memory_read \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"id":"<result.id>","asOf":"<result.at>"}'
```

These four calls are executed in the test suite (`tests/serve.test.mjs` sends every example in this document to a real service).

## Response envelope

Tool call responses use an envelope.

Success:

```json
{"ok":true,"result":{}}
```

Failure:

```json
{"ok":false,"error":{"code":"...","message":"...","detail":"..."}}
```

`detail` is optional.

**“It ran, but the library said no” is still 200 with `ok: false`**: for example, the target does not exist or the library rejects the action. Callers must check `ok` first, then the HTTP status. Do not treat 200 as business success.

Other successful routes also carry `ok:true`; their fields follow the route table.

## Status and error codes

| Status | Code | When you will see it / what to do |
| --- | --- | --- |
| 400 | `invalid_json` | The request body is not valid JSON, or is not encoded as UTF-8. Send valid JSON in UTF-8; non-ASCII text typed into a Windows command line is often not UTF-8. |
| 400 | `invalid_arguments` | Arguments failed the tool `inputSchema`: misspelled field, missing required field, wrong type, extra field; or a string is too long, or `asOf` has the wrong format (see “Argument validation”). Fix them against `GET /v1/tools`. |
| 400 | `rejected` | The library rejected the arguments, such as empty text, too long, or a missing reference. Change the content according to `message`; do not retry unchanged. |
| 400 | `invalid_idempotency_key` | A write tool got an `Idempotency-Key` that is not 1–128 characters of `A-Z a-z 0-9 _ . : -`. Use a valid key or omit it. |
| 401 | `unauthorized` | Missing or wrong token. Send `Authorization: Bearer $TOKEN`. The response carries `WWW-Authenticate: Bearer`. |
| 403 | `forbidden_host` | Host is not `127.0.0.1` / `::1` / `localhost`. Use a loopback address. |
| 403 | `forbidden_origin` | The request has an `Origin` header, meaning a browser page sent it. Call from a server or the command line; browser calls are blocked on purpose. |
| 404 | `not_found` | No such path. Check the route table. |
| 404 | `unknown_tool` | No such tool, or it is switched off by `--readonly` / `--owner`. Check `GET /v1/tools` and the startup switches. |
| 405 | `method_not_allowed` | Wrong method. Use the GET / POST shown in the `Allow` header. |
| 409 | `idempotency_conflict` | The same `Idempotency-Key` was already used with different arguments. Use a new key, or replay with the same arguments. |
| 413 | `too_large` | The request body is over 256 KiB. Send a smaller body. |
| 415 | `unsupported_media_type` | There is a body, but `Content-Type` is not `application/json`. Set it. |
| 500 | `storage_error` | The storage layer failed; `detail` is the library error code. `message` is a fixed sentence; the raw message (which may contain local paths) is only written to the service’s stderr. Check stderr, the data directory, and `/v1/doctor`; use the CLI if needed. |
| 500 | `internal_error` | The service itself failed; `detail` is the error type (such as `TypeError`). The raw message is only in stderr. Check logs and report with reproduction details. |
| 500 | `doctor_failed` | The doctor function threw. The raw message is only in stderr; `detail` is the error code. Check stderr and the data directory. |
| 501 | `not_available` | This process has no `/v1/doctor` wired in. Use `/healthz` for liveness; do not treat doctor as required. |
| 503 | `busy` | Timed out waiting for the directory write lock (a service started from the command line waits at most 3 seconds; this includes the write tools whose library functions turn a lock timeout into `ok:false`), or storage is busy. Wait for `Retry-After`, then retry; the failed call does not occupy the idempotency key, so a retry with the same key really writes. |

## Argument validation

The body is validated against the tool’s `inputSchema` first.

Extra fields are not ignored. They return `400 invalid_arguments`. For example, if `asOf` is misspelled as `as_of`, it is not silently treated as “now”; it fails. If a time, reference, or action is misspelled, silently ignoring it would write a wrong memory. Failing is safer.

Required fields, types, and enums are checked the same way.

Strings have a length limit, counted in characters: `query` of `memory_recall` and `memory_detail` is at most 500; every other string without its own limit is at most 2000 (including strings in arrays and nested objects). The limits exist only in the HTTP layer; `GET /v1/tools` still lists the MCP table unchanged, and the limits are in `limits.stringChars` / `limits.fieldChars` of `GET /v1/info`.

`asOf` accepts only two forms: `YYYY-MM-DD` (the last moment of that local day), or a full ISO 8601 time with a timezone (`2026-11-15T21:30:00+08:00`, `2026-11-15T13:30:00Z`). `1`, `Nov 27`, `2026/11/27`, `2026-11-5`, an empty string, `2026-11-27T00:00` without a timezone, and days that do not exist (`2026-02-30`) all return `400 invalid_arguments`. The library itself parses more loosely and would silently turn these into another day and return “nothing found”; the CLI and MCP keep that behavior.

A UTF-8 BOM at the start of the body is removed before parsing.

## Idempotency keys

When `memory_write` creates an entry, it returns the `id` and UTC timestamp `at`. To retry a write with the Python client while the service still caches the result, reuse the same string key and arguments. Passing `idempotency_key=True` generates a new key on every call.

Write tools may send `Idempotency-Key`. Tools that accept it:

`memory_write`, `memory_revise`, `memory_unfinished`, `memory_seal`, `memory_link`, `memory_chapter`, `memory_unsaid`.

The `list` action of `memory_unsaid` does not accept it. The currently enabled tools and the idempotency TTL are visible in `limits` from `GET /v1/info`.

- TTL is 10 minutes; at most 1000 keys are kept.
- Same key with the same arguments: replay the previous response with `Idempotent-Replay: true`.
- Same key with different arguments: `409 idempotency_conflict`.
- Only successful receipts occupy a key. Thrown failures, `503 busy`, and a 200 with `ok:false` do not: a retry with the same key really runs again.
- With `--similar-check true`, a `memory_write` that was not written because of a similar entry (`written: false`) does not occupy a key either: the same key with `confirm: true` really writes and does not get a 409.
- Keys must be globally unique (for example, UUIDs): when several hosts share one token, their keys share one space.
- Memory only. A restart forgets everything.
- Read tools and `memory_waking` do not accept it. Their responses contain text, and keeping another copy in memory for replay is not worth it.

## Boundaries kept

Same as MCP:

- `then` cannot be changed. What was written can only get a later thought (`memory_revise`); the original text is not edited.
- When there is no record, say there is none. If recall finds nothing, return empty; do not invent.
- Sealed entries are not exposed.
- The drawer stays closed by default; `--owner true` opens it.
- No import, export, delete, prompt editing, or settings changes. Those high-risk actions stay in the CLI, done by a person.

## Security model

- Loopback only. `--host` accepts only `127.0.0.1` / `::1` / `localhost`.
- Any request with `Origin` is rejected. Browser pages cannot call it; this is intentional.
- The Host check prevents DNS rebinding: the whole header must be `127.0.0.1` / `localhost` / `[::1]`, optionally with `:port`; anything else gets `403 forbidden_host`.
- A request that has no token (or a wrong Host or path) but carries a body gets its answer and then the connection is closed (`Connection: close`); the rest of the body is not read.
- At most 64 connections at once; 10 seconds for request headers and 30 seconds for the whole request (checked every second).
- Logs contain only time, method, route, status, and duration. No request body, response body, or raw URL. A 500-class error additionally writes one line with the raw error message to stderr (regardless of `--quiet`); it is not sent to the caller.
- Metrics contain no bodies, queries, or ids.
- To use it from another machine, put authentication and encryption in your own reverse proxy or SSH tunnel. This service is not meant to be exposed directly.

## Writing alongside other processes

The service and processes that use the library or CLI directly can write to the same directory at the same time. The library has a directory write lock, so writers on the same machine and the same directory are serialized. Waiting for the lock is a synchronous busy wait, and the whole service stops answering meanwhile (`/healthz` too), so a service started from the command line waits at most 3 seconds (the library default is 30) and then returns `503 busy` with `Retry-After`.

## Stopping

`SIGINT` / `SIGTERM`: stop accepting new connections, let in-flight requests finish, then exit (if they are not done within 5 seconds, force exit with code 1). On Windows only Ctrl+C in a console takes this path; SIGINT / SIGTERM sent by a host are hard kills there.

For hosts on Windows: start with `--exit-on-stdin-close true`, give the service a pipe as stdin, and close that pipe to stop it; the effect is the same as above. When the parent exits and no other process holds the write end of the pipe, the service stops too.

## One role, one process

For multiple roles, start multiple processes, each with its own port and token. Isolation is process-level. The service itself has no multi-user or permission tiers.

## Embedding in your Node host

`createApp(cfg, deps)` is a pure function and does not touch a socket. `listen(cfg, deps)` starts listening.

```js
import { createApp } from 'whale-memory-core/serve'

const token = process.env.WHALE_SERVE_TOKEN
const app = createApp({ data: '/path/to/data', owner: false, readonly: false, token })
const res = app.handle({
  method: 'GET', url: '/v1/info',
  headers: { host: '127.0.0.1:7411', authorization: `Bearer ${token}` }
})
console.log(res.status, res.body)
```

`handle()` returns synchronously. The exceptions are `memory_recall_local`, `memory_recall_dual` and `memory_attention` (all require `WHALE_LOCAL_RECALL_PORT`, and the last two also require `--owner true`), plus `memory_search` when `WHALE_EMBED_PORT` and `WHALE_EMBED_MODEL` are set. They wait for a local model and return a Promise. Writing `await app.handle(…)` everywhere also works. `memory_search` may keep filling in vectors after it has answered; to stop that, pass `createApp` a `signal` (an `AbortSignal`) and abort it when you shut down.

```js
import { listen } from 'whale-memory-core/serve'

const running = await listen(
  { data: '/path/to/data', host: '127.0.0.1', port: 7411, token: process.env.WHALE_SERVE_TOKEN },
  { log: (line) => console.error(line) }
)
console.error(running.url)
await running.close()
```

`createApp` / `listen` accept a `doctor` dependency in `deps`. Without it, `/v1/doctor` returns `501 not_available`. They also accept `logError(line)` for the raw messages of 500-class errors; without it they go to stderr.

Embedding does not change the process-wide lock wait (the library default is 30 seconds). To wait only 3 seconds like the command line, call `setWriteLockTimeout(3000)` (`whale-memory-core/file-lock`) yourself.

## Not included

- No TLS.
- No multi-user or permission tiers.
- No rate limiting.
- Idempotency keys are not persisted.
- No streaming or subscriptions.
