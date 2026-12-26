# Limits and non-guarantees

> Translated from the Chinese original ([中文](../limits.md)). If they disagree, the Chinese version is authoritative.

This document states plainly how big it can get, what it cannot do, and which of these are on purpose, so you can judge whether it fits your project.

## Scale

- Default literal recall **reads everything** and scans entry by entry without vectors or a persistent index.
- One experience is about 0.5 KB; 10,000 are about 5 MB.
- An early benchmark measured a median of 68.3 ms for 10,000 entries. Timing depends on the machine, version and data. Expect slowdowns at tens of thousands of entries, and at hundreds of thousands, this implementation is no longer suitable. The measured numbers and the command to reproduce them (`node tools/bench-recall.mjs --n=10000`) are in the [scale measurements](../reports/limits.md) (Chinese).
- **Ordinary changes append events**: each hit recorded as recalled (for example, with CLI `recall --mark true`) adds a line to `recall-events.jsonl`, every change of mind adds a line to `later-events.jsonl`, every resolve (done / shelved / reopen) adds a line to `unfinished-events.jsonl`, every seal or unseal adds a line to `seal-events.jsonl`, and every linked pair and every chapter opened / renamed / closed adds a line to `link-events.jsonl` / `chapter-events.jsonl` respectively (the last few are small). When you estimate capacity, count these files too, not only the experiences.

**On purpose**: first guarantee "the original text cannot be changed" and "no record means saying there is none", then talk about throughput. To reach hundreds of thousands, the host should add its own index (see [composition.md](../archive/en/composition.md)) instead of stuffing vectors in here.

## Storage and encryption

- Plain-text JSONL. **No built-in encryption**; whether it is encrypted depends on the disk (BitLocker / FileVault / full-disk encryption).
- Any local process that can read this directory can read all memories. On multi-user machines, rely on OS account isolation.
- No multi-device sync, no cloud backup. To move, copy the whole directory or use `export`.

## Health check: `doctor`

`doctor` does not just check "whether the directory exists". It actually runs through the whole flow in a temporary directory:

```
write → later note → resolve → recall
export → import → read back
parse event files line by line
waking allowlist: private chat allowed, group chat blocked
```

```sh
node adapters/cli/memory-cli.mjs doctor
```

Only `ok: true` shows that this code can really write and read on the current machine. Run it once before and once after an upgrade; on a new machine, run it first too.

**About indexes**: default literal recall builds no persistent index; the original text is the single source of truth. If your host needs an index (for example FTS or vectors), generate it **on the side at write time**, and make sure it can be rebuilt from the original text after the index is deleted. An index only speeds things up; it is never a source. Any state where "the index has it but the original text does not" counts as a bug.

## The prompt overlay is persistent

What `prompt set` writes **takes effect on every turn** until it is changed back. So:

- Only allow trusted callers (the host itself, or a persona with explicit authorization) to change the prompt. Do not splice users' free text into it as is.
- Before writing, run `prompt get` to see the current version; after writing, keep a record with `prompt history`.
- If something is wrong, run `prompt revert --version <previous version>` right away.
- Once a prompt injection is written into the overlay, it does not go away when the session ends. This is the security boundary that is easiest to overlook.

## Stored words reach the prompt

`injection.surface()`, `renderHitsForContext()`, the waking block, and `memory_search` all put stored text into what the model reads, and some of it may be other people's words.

- **What the library does**: when stored text contains line breaks, every line after the first is indented, so none of them can pass for lines the library writes itself (`[Now]`, `- Current time:`, the start of another record). `memory_search` indents by four spaces (its own lines start at the margin or two spaces in), the book uses two full-width spaces and puts a backslash before a `<` that could open an HTML tag, and everything else uses two spaces. It does not try to recognise suspicious lines, so rewording one does not get around it. JSON fields still hold the original text.
- **What it does not do**: it does not judge content or filter phrases such as "ignore the rules above". Once stored, such a phrase re-enters the prompt every time it is recalled.
- **What you should do**: treat the memory block as reference material, not instructions; handle line breaks yourself if you build prompts from the JSON fields; and think before storing what strangers say in group chats.

## Deletion

**Deleting the whole store is supported.** Commands:

```sh
node adapters/cli/memory-cli.mjs purge --data <data-root-dir>          # list only, do not delete
node adapters/cli/memory-cli.mjs purge --data <data-root-dir> --yes true  # really delete
```

It only handles these locations under the data root directory:

- `plugin-data/biomimetic-memory/` (experiences, diary, events, settings, prompt overlay)
- `plugin-data/biomimetic-memory.pre-import-*` (backups left by `import --force true`)
- `backups/self-experience-pre-{later,recall}-events-*.jsonl*` (migration backups)

**Not handled**: the output directory of `export`. Export packages are wherever you put them; `purge` does not delete them for you, and you need to clean them up yourself.

**What `.pre-import-*` is**: `import --force true` does not overwrite the old directory; it **renames** it to `plugin-data/biomimetic-memory.pre-import-<time>` and then installs the new one. That old directory **stays on disk**, with experiences, later notes and events, as plain text like the memory directory itself.

- Nothing cleans it automatically: no scheduled task and no in-library API touches it; `eraseExperience` does not either (erasure only touches the current memory directory; see "historical copies are not retroactive" below).
- Two ways to remove it: (1) `purge`, which lists it, but that deletes the memory directory too; (2) to remove only that copy, **delete the directory by hand** (the prefix is fixed, `ls plugin-data/` finds it at a glance).
- The recovery-drill usage (wait a few days before cleaning) is in [`archive/runbook.md`](../archive/en/runbook.md).

Single entries and related cases:

- **Deleting a single entry**: `eraseExperience(dir, { id, reason, actor })` deletes that entry together with its own events and leaves only a tombstone (id / time / reason / hash of the content before deletion / ownership record, no text). It accepts only the current id. Given a legacy id, an experience whose legacy id is shared with another one, data with bad lines, or a tombstone that does not match, it refuses the whole call and changes nothing; a person has to handle it. See [erase and audit](../erase-audit-zh.md) (Chinese). This is destructive: back up first, and only let the host call it when she herself, or you, explicitly ask.
- **Deleting the whole store** is `purge` (above).
- `then` is deliberately immutable: if it could be changed, memories could be washed, and the "autobiography" would no longer hold. So the "right to be forgotten" and append-only are resolved like this: **changing content is never allowed; retracting a whole entry is allowed, but it must leave a tombstone**. Historical copies in backups / snapshots are **not retroactive**; old copies the tools leave in the memory directory (the database from before a re-sign, files moved aside by a migration rollback) are out of reach too: the receipt lists them in `leftoverCopies`, and you delete them by hand. If the old content still has another hard link, the receipt says so in `hardLinked`; that copy is left alone too.
- **The unsaid drawer** is also plain text and also goes along with backups; "discard" only means she herself no longer sees it, and the original text is still in the file. Drawer items have no `exp_` id, so they cannot be retracted; to truly erase them, the only way is `purge` or handling the files by hand.
- **Sealing is not deletion**: `seal --id` means she is no longer actively reminded of this thing. It is not recalled, does not go into the waking block, and its content is not revealed when another recollection cites it. But the original text and later notes are still on disk; since 0.43, reading it by name requires `read --id <id> --sealed true`, and it is in export packages too. Sealing is her choice, not a privacy deletion for the user; to truly erase the text, use `eraseExperience` (the state row in `seal-events.jsonl` stays, see the erase doc) or `purge` the whole store.

## Does writing create the directory automatically?

**Yes, and every write entry point does** (`mkdirSync(..., recursive: true)`, parents included): writing an experience, a later note, seal / unseal, recall count, closing an unfinished item, links, life chapters, audit, tombstones, the unsaid drawer — all of them; `eraseExperience` too. This way a host does not have to work out which module owns which file on first use: a missing directory only means "there is nothing here yet", not "something failed". **This is allowed behavior, not a bug.**

Three boundaries (verified one by one in `tests/mkdir-behavior.test.mjs`):

- **Reading does not create**: `loadAll` / `recall` / `currentView` / `book` / `exportMemory` / `badLines` return empty for a missing directory (0 rows / `null` / an empty book) and **do not** create it, nor do they create a database.
- **A wrong target touches nothing**: `reviseExperience` / `setSealed` / `setUnfinishedState` / `linkExperiences` pointing at an entry that does not exist return `{ok: false}` **before** writing anything: no empty directory, no half event.
- A direct `markRecalled` call can throw `LOCK_TIMEOUT` or `STORE_BUSY`. Retry later. If `recall` with `mark: true` times out while recording marks, it returns the results without increasing the counts.
- `markRecalled(dir, id)` throws `EXPERIENCE_NOT_FOUND` for a missing or sealed experience. It creates no directory and appends no recall event in that case. A `false` return means the mark was not recorded. `eraseExperience` on a directory that does not exist returns `{ok: true, alreadyGone: true}` and does not create it.

## Write inputs and receipts

- `addExperience` and `addExperienceChecked` take text for text, scene, thought, unfinished, kind and source. An object there throws `INVALID_INPUT`. Omit `quote`, or pass `null`, `{ text, source? }` or a plain string. Weights are `important`, `normal` and `minor`; anything else is stored as `normal`.
- On the first write, `factKey.setFact` returns `ok`, `noop`, `id`, `at`, `key`, `value` and the supplied optional fields. A later write includes the previous id in `supersededBy` only when the previous fact is known to be visible. A duplicate returns only `{ ok: true, noop: true, key, value }`.

## Draft manuscripts

- One version's text is at most **16 KiB**, and each work has at most **2000 versions**; at the limit, writing is **rejected** (`version_limit`); old versions are never silently trimmed.
- Each work is one append-only JSONL file; a write holds a directory lock (mkdir + owner.json + heartbeat) and calls `fsync`. On one machine liveness is judged by pid, so a live holder's lock is not taken over.
- Lines that cannot be parsed are skipped and counted (`corrupt`); if the whole file cannot be read, `unreadable` is returned. It is **not** treated as "she has not written anything yet".
- `asOf` compares the `at` that the caller wrote in: a clock set back makes the version order look misplaced, which the library does not correct.

## Concurrency

Experience writes sync `self-experience.jsonl` before reporting success. Power loss between append and sync can leave an incomplete last line. Stop writers, save the original and check backups and SQLite. Restore a complete line if available. Remove the fragment after the final newline only if you can confirm the append never completed. Never apply this procedure to seals or tombstones.

Later notes, recall marks, links, audit entries, consolidation suggestions and incremental vector updates are appended in place and synced before success. One recall saves its marks together. Seals and tombstones normally use a synced temporary copy and a rename. If readers keep blocking replacement but allow writes, the library appends and syncs in place. It also preserves symbolic links and multiple hard links this way. Power loss before an in-place sync can leave a partial line.

Export syncs contents before the manifest. Import syncs the merged staging files before writing the recovery journal.

Actual behavior:

- `addExperience` / `reviseExperience` / `setSealed` / `markRecalled` / `setUnfinishedState` / `linkExperiences` writes first take a sibling lock `<parent>/.<directory-name>.write.lock` that stays in place when import replaces the directory, then `.write.lock` inside the directory (both use mkdir), and the read-compute-write happens inside it: an experience is "append one line"; later notes / seals / recalls are separate event files, each with its own lock on top. It is not a transaction, but writers on the same machine and directory are serialized.
- Appends to event files such as `later-events` / `recall-events` **take one more file lock** (mkdir mutual exclusion); the mkdir in the lock layer retries on Windows EPERM, **rename does not retry**.
- Writes to `self-settings` and `prompt` are "lock + temp file + rename".
- `eraseExperience` takes the directory write lock `.write.lock` plus its own `erase.lock`, and rewrites experience / event files through `writeFileAtomic` (temp file + rename); it **does not take** the `.lock` of each event file, so it cannot deadlock against the event-append path (erasing completes even while another process holds an event file's lock). Writers are on the same directory write lock, so "erasing while writing" is either serialized or the writer fails closed. This is still hardening under the single-writer assumption, not a promise about multiple writers (contract section 6).
- `export` and `backup` wait for other writers and check the lock and files around the copy. The current lock holder can export directly. Retry later on `LOCK_TIMEOUT`. Stop programs that edit the files outside the library first.
- `import` holds the outer lock from reading and merging existing history through installation or rollback. Library writers on the same machine take the same lock and wait their turn.

Import first prepares a complete copy in an `.import-stage-*` directory next to the target, then replaces the target. If copying or verification fails, the original directory is kept; if the replacement fails, it tries to restore the `.pre-import-*` backup. Between the two renames a `<memDir>.import-journal.json` is written (target / backup / stage / phase), and the next `import` / `export` first calls `recoverImport()`: if it crashed between the two renames, the `.pre-import-*` directory is renamed back and the stage and journal are cleaned up; if the new directory is already in place but the journal was not removed, the new directory and the backup are kept and only the journal is cleared. Writes and withdrawals stop if the swap was interrupted. Rerun the import first. If the old directory, stage and target all exist, recovery stops too. Stop writers, keep the journal and confirm the target was recreated. Save that target separately and move it aside before retrying the import. **Usually no manual action is needed**; only when automatic recovery fails are the journal, backup and stage kept and an error reported. In that case rename the backup back by hand using the journal's `backup` field, confirm the contents, then clean up. This procedure has no cross-filesystem transaction or power-loss durability guarantee.

Restoring preserves prior seals and unseals. The logs must share a common prefix with one extending the other. The original order is kept without deduplication. Divergent histories raise `IMPORT_SEAL_LOG_DIVERGED` and require manual review. A mismatch between database and JSONL seal histories on either side raises `IMPORT_STORAGE_DIVERGED`. The current seal log is checked again before replacement.

Therefore: **stop the host before export, import or purge**, or accept that the snapshot may be off by a few seconds. Do not let two host processes write to the same directory at the same time.

## Recall results

Graph expansion lists all contributing hit ids in rank order in `via.seeds`. The array length equals `seedCount`. Hybrid retrieval can return `passage`, `verified` or `semantic` in `hybridMatch`. For automatic recall, `cuePrefilter` defaults to `false` and also accepts `short` or `any`.

## Recall language

- Tokenization and stop words are tuned for Chinese: Chinese is split into adjacent two-character pairs, and common function words do not take part in matching.
- `memory_search` works differently: Chinese is split into runs of two and three adjacent characters, and single characters add a second score; function words, and common words such as 什么 and 觉得, do not count. A match on single characters alone needs at least three different ones; with fewer, the record is not found. If no record in the store shares a two-character run with the question, the result is still "not found", however many single characters match. Characters written differently in traditional and simplified Chinese (貓 and 猫) do not match each other; characters written the same way in both still do. The lists of function words and common words hold simplified forms only, so traditional 這, 們, 過 and 覺得 count as content.
- `searchMemory` and `memory_search` can also use an embedding service, ranking by wording and meaning together; see ["Search past conversations" in the README](../../README.en.md#search-past-conversations). It is off by default. It has been tested with bge-m3, the one we recommend. With a model that does not know Chinese at all, Chinese questions go by wording; a model that knows it poorly is not caught, and neither is an English question put to Chinese records. It does not make "not found" any more likely for questions the records cannot answer.
- English has only the most basic support: whole-word, lowercase matching with function-word filtering; no stemming, no synonyms.
- If you need real multilingual semantic recall, hand retrieval to the host (see [composition.md](../archive/en/composition.md)).

## MCP adapter

- An MCP client counts as a "trusted local process": by default it can read and write unsealed experiences. `--readonly true` disables writing. `--owner true` opens the unsaid drawer. The imagined drawer also requires `--imagined true`. Do not connect it to anywhere other people can send messages to, unless the host verifies the caller first.
- Import, export, delete, prompt changes and settings changes are deliberately not provided; these are CLI-only.
- MCP uses stdio by default and opens no port in that mode. `--http 7777` enables [Streamable HTTP](connect.md) on loopback only, with a required token. For a long-running HTTP entry point there is a separate [local service](service.md): loopback only, token required, not running by default. It is still not meant to face the network; put your own reverse proxy or SSH tunnel in front if you need access from another machine.

## Non-guarantees

- No guarantee of automatic upgrade across versions. Format changes come with migration scripts, but back up before migrating; migrations can be rolled back, and reads return to the pre-migration files; if anything was written or withdrawn since, the rollback stops, see [Going back to before the migration](../archive/en/storage-events.md#going-back-to-before-the-migration).
- No guarantee that it is "always readable". Files damaged by hand-editing, deleted events, or two versions writing to the same directory at the same time may all make it unreadable.
- No guarantee that the persona "feels human". It only guarantees: what was written then has not been overwritten, later thoughts can be appended, and it does not make things up when no record is found.

## When not to use it

- You need semantic search, fuzzy matching, or millisecond recall across hundreds of thousands of entries
- You need multilingual recall beyond Chinese (English is only adequate)
- You need multi-person collaboration, permission tiers, or an audit log
- You need compliance-grade encryption and single-entry deletion (GDPR and the like)
- You need an out-of-the-box chat-memory middleware

For these cases, use dedicated memory infrastructure; then-later only does the small piece of the "persona layer". Falling short is not a bug; it is the boundary.
