# Storage semantics: experiences are facts, changes are events

> Translated from the Chinese original ([中文](../storage-events.md)). If they disagree, the Chinese version is authoritative.

Current version: 0.11.x. None of the "later changes" rewrite the body of an experience; they append events, which are merged at read time.

## In one sentence

```
then is written once and never changed;
what happens afterwards (changing your mind, recalling, letting go) each goes to its own event file;
at read time they are merged into "what one experience looks like now".
```

## Division of labor between files

| Data | Nature | File | How it is written |
| --- | --- | --- | --- |
| Experience body (`then`) | fact, append-only | `self-experience.jsonl` | append one line; writes take no lock |
| Change of mind (`later`) | event, append-only | `later-events.jsonl` | append one line `{id, at, thought, reason?}`; goes through the file lock |
| Recall | event, append-only | `recall-events.jsonl` | append one line `{id, at, query, chatKey?}`; goes through the file lock |
| Unfinished things | event, append-only | `unfinished-events.jsonl` | append one line `{id, at, day, choice, note?}`; goes through the file lock |
| Seal / unseal | event, append-only | `seal-events.jsonl` | append one line `{id, at, day, action, note?}`; re-read inside the lock to decide, a repeated action is not written |
| Links made afterwards | event, append-only | `link-events.jsonl` | append one line `{from, to, at, day, reason}`; the same pair (direction ignored) is linked only once |
| Life chapters | event, append-only | `chapter-events.jsonl` | one line each for `open` / `rename` / `close`; renaming keeps the old name |
| What was never said | event, append-only | `unsaid-events.jsonl` | leaves one line with `status:open`; saying it / discarding it each appends one line; only read out in private chats via `listUnsaid` |
| Diary | fact, append-only | `autobiography.jsonl` | append one line |
| Settings | state, overwritable | `self-settings.json` | lock + temp file + rename |
| Prompt | state/history | `prompt-overlay/` | lock + atomic write, versions kept |

## Derivation rules

```
later          = the old inline later + the events for that id in later-events (sorted by at)
recalls        = the number of events for that id in recall-events
lastRecalledAt = the largest at among that id's events
unfinishedState = the last line for that id in unfinished-events; history keeps the full order
sealed         = the last line for that id in seal-events is seal (unseal, or nothing, does not count as sealed)
links          = each pair in link-events that involves that id (both ends present)
chapters       = among the chapters obtained by replaying chapter-events, those with from ≤ day ≤ to
refsInfo / citedBy = derived from then.refs in the experience line (since 0.12)
all of the above accept a cut-off moment until (going back to who she was that day): replay only events before that moment
```

- The old inline `later` / `recalls` / `lastRecalledAt` are still readable; when events exist, events win.
- Old ids from before 0.10.0: at read time an old id is claimed only when it uniquely corresponds to one experience; when several experiences share it, it is not attributed to any of them, and `read`'s `pending` lists them.
- Derived results can be rebuilt from the raw files at any time; no migration state is needed.

## Invariants

1. Once `then` is written, its bytes are not changed.
2. Counts (`recalls`) are not written back into the experience line.
3. Event files are append-only and never rewritten; deletion can only be whole-store deletion (see `purge` in [limits.md](../../limits.md)).
4. Read operations do not write to disk; `recall` is read-only by default, and recording a "recall" requires an explicit `mark: true` or `markRecalled`.
5. Submitting the same choice repeatedly does not write a second line; concurrent submissions are guaranteed to record it only once by "re-read → decide → append" inside the lock.
6. Experience appends take no lock, event appends go through the lock: do not let two host processes write the same directory at the same time.

## Migration

- Old inline `later` → `later-events.jsonl`: `tools/migrate-later-events.mjs`
- Old inline `recalls` → `recall-events.jsonl`: `tools/migrate-recall-events.mjs`

Both tools are dry-run by default. They back up first, validate, and can be rolled back; a rollback can be run repeatedly. The backup and the new file are flushed to disk before anything is replaced. When writing, they hold the directory write lock and check once more before replacing a file: if another process changed the data during the migration, they stop with `code: 'CONCURRENT_WRITE'` and overwrite nothing.

**Before migrating, stop the host, any older version of the library and any script of your own.** The directory write lock only holds back this version of the library; a line written by something that does not take the lock, in the instant the file is replaced, can be lost while the result still says success. Where hard links are not available (exFAT, some network drives) or not permitted, the tools copy instead, which makes that gap wider, and they say so on screen.

- `leftover` in the result: the new file is in place and the migration is done; only the replaced file could not be removed because another program had it open. Do not run it again; check that it has no line the current files lack, then delete it.
- Interrupted halfway (power loss, killed process): stop every writer first, save a copy of the whole memory directory including `*.tmp-*`, run it again, then compare against the copy. A line another program had just written when the file was being replaced may exist only in a `*.tmp-*` file.
- Running it again recognizes the rows the interrupted run already put into the event file, so neither later notes nor recalls are doubled. **Finish an interrupted run with this version; do not go back to an older one for it**: older versions cannot read the new receipt and would double every later note.
- A later-notes migration interrupted under 0.46.0 or earlier: stop every writer, [go back to before the migration](#going-back-to-before-the-migration) first, then run it again with this version; nothing is doubled. If the rollback refuses, just run the migration again. In that case the notes the interrupted run had already written cannot be recognized, because it left no usable receipt, and they are kept twice. `unsure` in the output names them (id, time, how many extra). Once you have checked that they are the same note, remove the repeated lines from `later-events.jsonl` yourself.

### Going back to before the migration

Stop every writer, then run this in the root of the repository (it works as is in Git Bash and PowerShell):

```sh
node --input-type=module -e "import { rollback } from './tools/migrate-later-events.mjs'; console.log(rollback({ dataDir: process.argv[1], backup: process.argv[2] }))" <data-root> <backup-file>
```

The backup file is that run's `self-experience-pre-later-events-*.jsonl` in `<data-root>/backups/`. For the recall migration, replace `migrate-later-events` with `migrate-recall-events` and use `self-experience-pre-recall-events-*.jsonl`. If an interrupted run was run again, there are two; use the earlier one. If you ran both migrations, start with the one you ran last.

It checks before it touches anything. In the three cases below it stops with an error and changes no file. Do not roll back then; just run the migration again:

- `ROLLBACK_BACKUP_INCOMPLETE`: the backup is incomplete. The migration was most likely interrupted while backing up, before the memory directory was touched.
- `ROLLBACK_WITHDRAWN`: something was withdrawn since, the backup still holds its text, and rolling back would bring it back. A withdrawal record with unreadable lines counts too, because nobody can tell. No switch overrides this one.
- `ROLLBACK_NEWER_WRITES`: something was written since, and rolling back would move it aside, where it cannot be read. To roll back anyway, add `force: true` after `backup`: those rows stay only in the `*.rolled-back-*` files, and `onlyInMoved` in the result says how many of each.


Rollback restores records and events missing from the current files if they have no withdrawal record. The result includes counts for experiences, later notes and recalls in `onlyInBackup`. The `warning` asks you to check for manual deletions. Experiences are matched by current ID. Event counts cover only rows already in the event file before migration.

## Why there is no compaction

Compaction produces a summary, and once a summary replaces the original text, "how she thought at the time" is no longer inspectable. This project chooses to keep the original text and leave abstraction to the host; the host may build an index on the side at write time, but an index is never a source (see [limits.md](../../limits.md)).
