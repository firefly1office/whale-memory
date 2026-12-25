# Read this before integrating: the easy pitfalls

> Translated from the Chinese original ([中文](../pitfalls.md)). If they disagree, the Chinese version is authoritative.

This is not a feature list; it says up front the places where using it can disappoint you. Measurements and development history are in the [development notes](../reports/pitfalls.md) (Chinese).

## 1. Default recall is literal matching

Default recall is literal: Chinese is grouped by adjacent character pairs, English by whole-word substrings. No thesaurus.

- "下山" (going down the mountain) and "日落" (sunset) will not hit each other.
- Ask about a detail that was never recorded in a real event ("what color was the scarf") and strict mode returns empty. It cannot even recall the event itself.
- To cover paraphrases you have two options: use hybrid retrieval (`ranker: 'hybrid'` / `'embed'`; you supply the embedding function, see [real embeddings](../embed-zh.md), Chinese), or have the host add a retrieval layer in front and hand ids to this library, see [composition.md](../archive/en/composition.md).

## 2. The strict-mode threshold was tuned on a small corpus

Strict mode requires that at least 0.7 (`MIN_COVER`) of the query's meaning can be found in the memory. Raise it a little and things that should be recalled start to be missed; lower it a little and things that should not be recalled come back. The value is not "universally optimal": on your own corpus, measure with your data first before deciding to keep it.

## 3. Sealing is not deletion

After sealing, it is no longer actively recalled, but the original text, later notes and the contents of backup packages are all still there. Deleting a single entry is `eraseExperience` (retract the whole entry, leave a tombstone); deleting the whole store is `purge`. Neither is retroactive to backups.

- Backup packages are plain text and contain the original text of sealed items and of the drawer.
- Before promising "delete this memory", read [erase and audit](../erase-audit-zh.md) (Chinese): once the text is deleted, the tombstone still holds id, time, reason and hash; copies in backups are not retroactive.
- "Discarding" in the drawer is only a state; the original text is still in the file (drawer items have no `exp_` id, so the retraction interface cannot reach them).
- The imagined drawer (0.40+) is plain text too and goes along with backups. "Letting go" only hides an item by default; it is still there when you list all. There is no single-item withdrawal in the first version; the only way to delete is `purge` for the whole library.
- The migration drill (`tools/migrate-drill.mjs`) copies the whole library into the work directory you give it and leaves it there, so that directory holds a plain-text copy of the drawers.
- The evidence check only knows the listed phrasings (盼着, 梦见, 要是能 …) and the library's own display label "（想象）" / "(imagined)". An experience written as "在想象中我们去了海边" may still be taken as having happened, and a real event written after the label in the same field is taken as not having happened.
- An imagined-drawer row copied into the experience file counts as corrupt and blocks default reads. The erasure API treats its ID as already gone. Whole-store export and import carry the row along. Move it out of the file by hand.
- Drawer reads and writes take the store write lock. Calling a drawer function while holding that lock can block until timeout (30 seconds by default).

## 4. One writer only

The contract does not promise concurrent writers (see [contract §6-2](../contract-v1-zh.md), Chinese). The implementation adds a layer of protection: every "append one line" write in the same directory (record, later note, seal, recall, resolve, link, erase) goes through one directory write lock, `.write.lock`, so several processes on one machine writing at the same time do not lose lines. But note:

- The lock only works on **the same machine and the same directory**; across machines, shared drives and network drives it does not count.
- Reads (`loadAll` / `recall`) take no lock: you read a snapshot of "some moment", not transaction isolation.
- Every read replays everything and there is no index; tens of thousands of entries are noticeably slower, and more than a hundred thousand is unsuitable (see [limits](limits.md)).
- The lock's concurrency test only covers Windows/NTFS and is not a cross-platform guarantee.

## 5. The core layer only distinguishes "one-to-one / not one-to-one"

The session gates of the waking block (`waking`), the unsaid drawer (`unsaid`) and the imagined drawer (`imagined`) only check whether a session is one-to-one; they **do not check whose** one-to-one it is.

- "Only the owner can see this" must be guaranteed by your host.
- If the host passes a wrong `chatKey`, private content can end up in a group chat.
- An MCP client is treated as a trusted local process: by default it can read and write unsealed experiences. `--readonly true` disables writes. Do not connect it anywhere other people can send messages.

## 6. The prompt overlay is the weakest link

The overlay is injected into all sessions and takes effect on every turn.

- Whatever entry point writes or reverts the overlay must have an owner gate; do not connect untrusted people or users' free text to it.
- `revert` only accepts snapshot names that appear in `history.jsonl`.
- Do not use the overlay in multi-user scenarios.
- Back up `prompt-overlay/` before changing the overlay.

## 7. The evaluation is small

The evaluation set in the repository was written by the authors and the sample is small. It shows that on this corpus strict mode is better than the old criterion; do not read its numbers as "general accuracy". The numbers and the make-up of the samples are in the [development notes](../reports/pitfalls.md) (Chinese).

## 8. Check the version before installing

- The core package is `whale-memory-core`; emotion intake is `whale-emotion-intake` and the draft manuscripts are `whale-drafts`; the three packages are released separately.
- Before installing, check `npm view whale-memory-core dist-tags`: caches and mirrors occasionally serve an old version.
- The local service `whale-memory-serve` and the unified entry `whale-memory` (health check, backup, restore drill, re-signing `memory.sqlite` and all memory commands) are inside the `whale-memory-core` package; the Python HTTP client and the ops drill `tools/ops-drill.mjs` are only in the repository.
- For the latest MCP notes, follow [adapters/mcp/README.md](../../adapters/mcp/README.md) in the repository.

## 9. Known and unfixed

- If the write-type tools your host exposes to the model (writing experiences, writing the overlay) have no owner gate, being induced to write false memories is a real risk. The MCP adapter does not provide tools that change the prompt or the settings.
- The cover gate of strict mode is the default option of `recall`; if your host has its own recall paths, they do not necessarily go through this gate, so check them yourself.

## 10. Do not use literal matching to decide "is this about something from before"

The literal matching in item 1 suits finding things inside "what she herself experienced": the candidate set is her own memory, small and with a strong prior. But using it to decide whether "the current sentence is asking about something discussed in another room" does not work: the candidate set becomes a large amount of what other people said, a single content-word hit counts as a match, and the result is mostly noise (words like "come out", "how much", "session" collide). Adding stop words only treats one batch of symptoms; another sample brings another batch.

So do not use a literal hit to decide "whether to bring in what was said in another session". Whether to bring it in, and how much, is the host's product decision; see [cross-room-memory.md](../archive/en/cross-room-memory.md). This only shows that judging "is this about something from before" by literal matching is not feasible; it does not show that cross-window memory is infeasible. The samples and failure cases are in the [development notes](../reports/pitfalls.md) (Chinese).

## 11. Notes for wiring it into a long-running host

These are not problems in the library itself; they show up after wiring it into a long-running host whose plugins hot-reload. The mechanisms are general.

- **Hot reload replaced only the entry, not the dependencies.** When the host reloads a plugin, if it only adds `?t=timestamp` to the entry and runs `import()` again, the `lib/*.js` files that the entry imports statically still come from the ESM cache as old modules (ESM caches by URL, and you cannot clear a single one). There are two consequences: a "hot update" that only changed files under `lib/` did not actually take effect, and a "loaded successfully" log line is not evidence; and a new entry paired with old dependencies can produce half-new, half-old errors. After changing dependencies, restart the host, or have the host load plugins in a child process / worker.
- **On Windows, merely reading a file can trigger a hot reload.** With NTFS "last access time" updates on, libuv's `fs.watch` reports an access-time change as `change`. If grep, hashing or a backup script reads a watched plugin directory, the host may reload the whole plugin (reading the same file again within an hour does not trigger it again). To check live files, compare against the hash recorded at deployment first, then read a copy; tests and scripts should not import files from the install directory directly either.
- **Try criteria and templates against real state first.** Designing a criterion with only clean samples easily misses three cases: a leftover pending event that makes "reset once the gap is long enough" never true; a machine that always shuts down after midnight, so "the first row after the day changes" is almost never reached; and when the head count is 0, a template says "now there are 0 people ...". Before settling on a criterion, run it against real routines, dirty data and the 0 / 1 / limit boundaries.
- **Write the restart steps as a script; do not rely on memory.** If a restart forgets the data-directory environment variable, the host falls back to the default data root; the library's path safety check fails and it keeps refusing reads and writes. Refusing is fail-closed working as intended, but it shows that the environment at restart must match the usual one exactly.

## 12. The imagined drawer has grown too large

One imagining is at most 1000 characters; years of normal use keep `imagined-events.jsonl` well under tens of MB. The health check (`whale-memory doctor <memory-dir>`) adds a notice once it is over 64 MB (size only; the check still passes). A file that large almost always means a loop or a script keeps writing to it.

What happens now (0.41+):

- The file can still be read however large it is (it is read line by line in chunks). Once the drawer file is large, the library keeps an index next to it, `imagined-index.json` (where each entry sits and its state, no text). After that, leave, let-go and list read the index plus the lines added since, not the whole file (a leave also reads back the still-open entries of the same length, to check for a duplicate). The first time the index is built, or after it has been discarded, the whole file is read from the start, which takes seconds at a few hundred MB; during that time the whole-library write lock is held and other writes wait (30 seconds by default; after that they fail with a lock timeout).
- The index is only a shortcut: if deleted it is rebuilt, and it is not written while the drawer has bad lines. When the drawer file is replaced by another file (a different file number), gets shorter, or its last line no longer matches, the index is discarded and the file is read from the start. Whole-library backups still carry it; after a restore it no longer matches the new file and is discarded and rebuilt. If the memory directory already has an `imagined-index.json` that the library did not write, the library looks only at its start to see that it is not its own, reads no further and never overwrites it, and that library simply goes without an index.
- `list` returns at most 200 items per call, 50 by default, the most recently written ones. When `more` is true, pass `next` back as `before` to see earlier ones. `total` is the full count.

What to do:

1. Find whatever keeps writing and stop it first, or the drawer fills up again.
2. Stop every process that uses this memory directory (MCP, `whale-memory-serve`, the host), so nothing writes halfway through.
3. Take a whole-library backup: `whale-memory backup --data <data root> --out <backup directory>` (the data root is the level that has `plugin-data/` under it; the backup directory must not be inside the data root).
4. Rename `imagined-events.jsonl` to keep it, e.g. `imagined-events.jsonl.20261212.bak`. After the rename the drawer starts empty and accepts writes as usual. The library no longer reads the renamed file and does not delete it on its own (a whole-library `purge` removes the whole memory directory, this file included): the health check lists it as unrecognized, and whole-library backups still carry it. If you do not want every future backup to carry it, move it out of the memory directory after the backup and keep it elsewhere.
5. To keep part of it: for each item you want to keep, copy **every** line with its id from the renamed file into a new `imagined-events.jsonl`, byte for byte and in the original order (the "leave" line first, then the "let go" line). If you copy the "leave" line but miss the "let go" line after it, the health check still passes, but that item shows up again as still open. Then run the health check, `whale-memory doctor <data root>/plugin-data/biomimetic-memory`; the "坏行" (bad lines) item must pass.
6. Whenever you edit `imagined-events.jsonl` by hand, however you do it, also delete the library's `imagined-index.json` next to it (if there is one; only a file whose first line starts with `{"about":"Index of imagined-events.jsonl` is the library's, anything else is your own file, so leave it). A file replaced by another file, a shortened file, or a changed last line is detected on its own; an in-place rewrite of earlier content (including truncating and writing it back) that leaves the last line's position and bytes as they were is not.

For the known issues that remain to be fixed, see [threat-model.md](../archive/en/threat-model.md).
