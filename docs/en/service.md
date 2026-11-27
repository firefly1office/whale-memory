# Local Service

**What this means for the character**: a long-running host can call the same memory over local HTTP/JSON. It does not have to cold-start the CLI for every action, and a non-Node host does not have to speak MCP over stdio. Health checks, timeout retries, and idempotent retries for writes have an entry point. The boundaries are the same as MCP: `then` cannot be changed; when there is no record, say there is none; sealed entries are not exposed; the drawer stays closed by default; no import, export, delete, prompt editing, or settings changes.

This is not a service with an SLA. It is one process, synchronous, one request at a time. It is not meant to be exposed directly.

- **Transport**: HTTP/JSON, loopback only, token required.
- **Runtime**: local machine, Node 20+.
- **Dependencies**: none.
- **Boundaries**: same as MCP. `then` cannot be changed; when there is no record, say there is none; sealed entries are not exposed; the drawer stays closed by default; no import, export, delete, prompt editing, or settings changes.

## Start

```sh
# from the npm package
npx -y -p whale-memory-core whale-memory-serve --data /path/to/data --token-file /path/to/serve.token

# or directly in the repository
node packages/core/bin/whale-memory-serve.mjs --data /path/to/data --token-file /path/to/serve.token
```

`--data` is the data root that contains `plugin-data/`, same as the CLI. If omitted, it uses `WHALE_DATA_DIR`; if that is also omitted, it uses `./data`.

| Option | Effect |
| --- | --- |
| `--data` | Data root. It contains `plugin-data/`. Falls back to `WHALE_DATA_DIR`, then `./data` |
| `--token-file` | Token file. If it does not exist, a random token is generated and written there. If it exists, the file wins. If both this and `WHALE_SERVE_TOKEN` are given, the file wins |
| `WHALE_SERVE_TOKEN` | Another token source. If neither this nor `--token-file` is present, the service does not start |
| `--port` | Port, default `7411`. `0` lets the system pick a free port; the actual port is in the first stdout JSON line |
| `--host` | Accepts only `127.0.0.1` / `::1` / `localhost`. Default `127.0.0.1` |
| `--readonly true` | Read tools only. Write tools are not exposed; calling one gives `unknown_tool` |
| `--owner true` | Opens the **unsaid drawer** (`memory_unsaid`). Open it only on your own machine, for the character herself |
| `--quiet true` | No request logs. Logs normally contain only time, method, route, status, and duration |

Unknown options are rejected; they are never silently ignored. Boolean switches need an explicit `true` or `false`.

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
- On POSIX, the token file is written as `0600`, readable by the owner only. On Windows this permission bit does not apply; protect the directory instead.
- Do not commit the token file.

## Routes

Every route except `GET /healthz` requires a token. `GET /healthz` needs no token, but still goes through the Host and Origin checks.

| Route | Token | Returns |
| --- | --- | --- |
| `GET /healthz` | No | `{"ok":true}` |
| `GET /v1/info` | Yes | Name, version, API version, contract version, `readonly` / `owner` / `lang`, enabled tool names, limits (body size, idempotency TTL, idempotent tools) |
| `GET /v1/tools` | Yes | Tool table: names, descriptions, input schemas, annotations. Same tools as MCP |
| `POST /v1/tools/<tool>` | Yes | Calls one tool. The body is the arguments as JSON |
| `GET /v1/doctor` | Yes | Runs a read-only check on the memory directory and returns `report`. Returns `501 not_available` if this process has no doctor wired in |
| `GET /v1/metrics` | Yes | HTTP counters and tool timings. No bodies, queries, or ids |

A wrong method returns `405` with an `Allow` header. An unknown path returns `404 not_found`. An unknown tool, or a tool switched off by `--readonly` / `--owner`, returns `404 unknown_tool`.

## Tools

The tool table is exactly the same as in the MCP adapter; see [`../../adapters/mcp/README.md`](../../adapters/mcp/README.md). Tool names:

`memory_recall`, `memory_read`, `memory_recap`, `memory_chapters`, `memory_book`, `memory_waking`, `memory_write`, `memory_revise`, `memory_unfinished`, `memory_seal`, `memory_link`, `memory_chapter`, `memory_unsaid`.

## curl example

```sh
TOKEN=$(cat /path/to/serve.token)

# write one entry
curl -sS http://127.0.0.1:7411/v1/tools/memory_write \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"text":"Today I fixed the old boat.","asOf":"2026-01-02T10:00:00Z"}'

# recall
curl -sS http://127.0.0.1:7411/v1/tools/memory_recall \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"query":"old boat"}'

# change your mind: append a later thought, never edit the original
curl -sS http://127.0.0.1:7411/v1/tools/memory_revise \
  -H "Authorization: Bearer $TOKEN" \
  -H 'Content-Type: application/json' \
  -d '{"id":"<id returned above>","text":"Later I thought fixing it was not only about going to sea.","asOf":"2026-01-03T09:00:00Z"}'
```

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
| 400 | `invalid_json` | The request body is not valid JSON. Send valid JSON. |
| 400 | `invalid_arguments` | Arguments failed the tool `inputSchema`: misspelled field, missing required field, wrong type, extra field. Fix them against `GET /v1/tools`. |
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
| 500 | `storage_error` | The storage layer failed; `detail` carries the library error code. Check the data directory, logs, and `/v1/doctor`; use the CLI if needed. |
| 500 | `internal_error` | The service itself failed, such as a type error. Check logs and report with reproduction details. |
| 500 | `doctor_failed` | The doctor function threw. Check the error message and the data directory. |
| 501 | `not_available` | This process has no `/v1/doctor` wired in. Use `/healthz` for liveness; do not treat doctor as required. |
| 503 | `busy` | Timed out waiting for the directory write lock, or storage is busy. Wait for `Retry-After`, then retry. |

## Argument validation

The body is validated against the tool’s `inputSchema` first.

Extra fields are not ignored. They return `400 invalid_arguments`. For example, if `asOf` is misspelled as `as_of`, it is not silently treated as “now”; it fails. If a time, reference, or action is misspelled, silently ignoring it would write a wrong memory. Failing is safer.

Required fields, types, and enums are checked the same way.

## Idempotency keys

Write tools may send `Idempotency-Key`. Tools that accept it:

`memory_write`, `memory_revise`, `memory_unfinished`, `memory_seal`, `memory_link`, `memory_chapter`, `memory_unsaid`.

The `list` action of `memory_unsaid` does not accept it. The currently enabled tools and the idempotency TTL are visible in `limits` from `GET /v1/info`.

- TTL is 10 minutes; at most 1000 keys are kept.
- Same key with the same arguments: replay the previous response with `Idempotent-Replay: true`.
- Same key with different arguments: `409 idempotency_conflict`.
- A thrown failure that produces no response does not occupy a key. A completed response, including a 200 with `ok:false`, is replayed for the same key.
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
- The Host check prevents DNS rebinding. A non-loopback Host gets `403 forbidden_host`.
- Logs contain only time, method, route, status, and duration. No request body, response body, or raw URL.
- Metrics contain no bodies, queries, or ids.
- To use it from another machine, put authentication and encryption in your own reverse proxy or SSH tunnel. This service is not meant to be exposed directly.

## Writing alongside other processes

The service and processes that use the library or CLI directly can write to the same directory at the same time. The library has a directory write lock, so writers on the same machine and the same directory are serialized. Waiting for the lock can time out and return `503 busy` with `Retry-After`.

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

```js
import { listen } from 'whale-memory-core/serve'

const running = await listen(
  { data: '/path/to/data', host: '127.0.0.1', port: 7411, token: process.env.WHALE_SERVE_TOKEN },
  { log: (line) => console.error(line) }
)
console.error(running.url)
await running.close()
```

`createApp` / `listen` accept a `doctor` dependency in `deps`. Without it, `/v1/doctor` returns `501 not_available`.

## Not included

- No TLS.
- No multi-user or permission tiers.
- No rate limiting.
- Idempotency keys are not persisted.
- No streaming or subscriptions.
