# Files in the data directory: backup, moving, what you can delete

All data for one library lives in the **memory directory**, `<data-root>/plugin-data/biomimetic-memory/`. Where the data root is depends on how you start the server: a fresh MCP install uses `~/.then-later/data` (`%USERPROFILE%\.then-later\data` on Windows), or `data/plugin-data/` under the working directory if that already exists, and a directory from before the rename [stays in use](renamed.md#where-the-memories-live); the local HTTP service (`then-later serve`) defaults to `data` under the working directory. `--data` and `THEN_LATER_DATA_DIR` override these. The MCP server writes the actual path to its log on startup. See [Connect your client](connect.md).

The files fall into four groups, by what happens if you lose them:

| Group | If you lose it | Back it up? |
| --- | --- | --- |
| **Memory** | It is gone; nothing else can bring it back | Always |
| **Records** | You lose part of the history; the memory itself is unaffected | Recommended |
| **Settings** | Back to defaults; changed settings and prompt additions are gone | Recommended (small) |
| **Runtime files** | No data is lost; some markers start over (for example, today's waking block may show again) | No |

There is no separate "index" file today. `memory.sqlite` is not an index: it is the main store of the `sqlite` backend, and SQLite keeps its indexes inside it.

To see which files your directory has and which group each belongs to, run the health check:

```bash
npx -y then-later doctor <memory-dir>
```

The last item, "file categories" (`文件分类`), lists every file with its group and size, as the directory was when the check started (before the SQLite check). Files it does not recognize are listed separately; the check never deletes or changes them.

The bad lines check (`坏行`) inspects known top-level JSON and JSONL files other than runtime files, plus the JSON text of SQLite records and events. Invalid UTF-8 makes the check exit with code 1 even if the JSON still parses. A half-written last line is reported as a bad line; a character cut in half at its end is not reported again as invalid UTF-8. It reports line numbers for files and a row count for SQLite. A literal “�” is valid.

## Every file

Files are created on first use. A library that has never sealed anything has no `seal-events.jsonl`, and that is normal.

With the `sqlite` backend, experiences and the six event kinds (later notes, seals, recalls, unfinished, links, chapters) are read from `memory.sqlite`. What the tables below say about losing those JSONL files applies to the `file` backend; for `sqlite`, see [What you can delete](#what-you-can-delete).

### Memory

| File | What it is | If you lose it |
| --- | --- | --- |
| `self-experience.jsonl` | Experiences, as written at the time | All experiences are gone, and every event loses what it points to |
| `later-events.jsonl` | Later notes: later thoughts and feelings | Only what was written at the time remains |
| `seal-events.jsonl` | Seal and unseal | **Sealed experiences come back into active recall** |
| `unfinished-events.jsonl` | What became of unfinished things | They are "unfinished" again |
| `link-events.jsonl` | Two experiences linked afterwards, and why | The links are gone, and so is recall that follows them |
| `chapter-events.jsonl` | Names given to stretches of time | Chapter names and their rename history are gone |
| `tombstones.jsonl` | Whole-record withdrawals: id, time, reason, who asked, hash, and in new tombstones the ownership at the moment of withdrawal (`basis`); no text | **Importing a backup made before a withdrawal brings the withdrawn experience back**; rows left behind by a withdrawal that failed halfway (retired) become visible again; legacy ids recorded in tombstones stop counting as weak, so events on them may show again; seal records pointing at withdrawn experiences are reported as mismatched by the check |
| `autobiography.jsonl` | Diary, written by the host | The diary is gone |
| `unsaid-events.jsonl` | The drawer of things left unsaid | What was in the drawer is gone |
| `imagined-events.jsonl` | The imagined drawer (0.40+; writes take the whole-library write lock, no lock of its own) | What was in the imagined drawer is gone |
| `notes-to-tomorrow.jsonl` | Notes left for tomorrow | All notes are gone |
| `fact-cards.jsonl` | Fact cards | The cards are gone; experiences are unaffected, but the cards must be rebuilt |
| `fact-events.jsonl` | Fact keys: facts that can be superseded, with history | The facts and their history are gone |
| `memory.sqlite` | Main store of the `sqlite` backend: experiences and six event kinds | The JSONL is authoritative: normal writes go to the JSONL first, then to the database. Rows that an older version wrote only to the database are not in the JSONL and would be lost by migrating again; export and compare first |
| `memory.sqlite-wal` | The database's write-ahead log | Committed writes not yet merged into the main file exist only here |
| `memory.sqlite-journal` | The database's rollback journal | It restores the database after an interrupted transaction; without it, the database may be left half-written |

### Records

| File | What it is | If you lose it |
| --- | --- | --- |
| `recall-events.jsonl` | Recall log: which record was recalled, when, for which query, in which conversation | Recall counts and last-recalled dates are gone (old records that carry these fields themselves fall back to those values), and so are the query snippets and conversations. With the `file` backend, which records are recalled and in what order does not change |
| `audit.jsonl` | Audit: who read, recalled or withdrew which records, and when. Rows the library writes contain no text; whatever a host puts in `note` is the host's responsibility | Those questions can no longer be answered; new rows start a fresh hash chain |
| `self-actions.jsonl` | Self-action log: what was done and who started it. Only present if you point the log here | That history is gone |
| `consolidate-events.jsonl` | Suggestions from the nightly review tool; they copy text from later notes and experiences. Only present if you ran that tool with `--write`; recall never reads it | The suggestions are gone; experiences and later notes are unaffected. Running the tool again recomputes them, including ones you had undone |
| `later-events-migration-receipt.json` | Receipt from the later-notes migration tool: which notes it wrote, as ids, fingerprints and counts only. Receipts written by 0.46.0 and earlier contain the text of the migrated notes | If a migration was interrupted, re-running it may migrate the same note twice. If the migration finished long ago, nothing changes |
| `self-experience.jsonl.rolled-back-*` | The experiences file moved aside when a migration was rolled back. The library no longer reads it, but it **holds complete text that withdrawal does not reach**; experiences written after the migration and before the rollback exist only here | Experiences written in that interval are gone for good. Check whether anything needs to be brought back, then delete it |
| `later-events.jsonl.rolled-back-*`, `recall-events.jsonl.rolled-back-*` | Event files moved aside when a migration was rolled back. The library no longer reads them, but they hold complete event rows; later notes and recalls written after the migration exist only here | That old copy is gone. Delete only once you are sure the rollback is fine and nothing needs to be brought back |
| `.memory.sqlite.resign-backup-*` | A full copy of the database from before it was re-signed (`resign-storage --write`). The library no longer reads it, but it **holds complete text that withdrawal does not reach**. This version deletes it once re-signing succeeds and keeps it only when re-signing fails; 0.45.1 and earlier left one behind every time | That old copy is gone; memory is unaffected. Delete it once you have confirmed the database reads fine, all the more so if you have withdrawn an experience |
| `seal-events.jsonl.backup-*` | The seal log as it was before `repair-seal-events --write` filled in its missing tail: ids, actions and reasons, no experience text | What the log looked like before the repair is gone. Delete only once you are sure the repair is fine |

### Settings

| File | What it is | If you lose it |
| --- | --- | --- |
| `self-settings.json` | The character's own settings | Back to defaults |
| `prompt-overlay/` | Prompt additions, earlier versions and the change log | Back to the default prompt; earlier versions are gone |

### Runtime files

| File | What it is |
| --- | --- |
| `waking-flags.json` | Whether each conversation has had today's waking block. If deleted, a conversation may see it again today, possibly including notes from yesterday |
| `memory.sqlite-shm` | Shared index for the write-ahead log; can be rebuilt. Do not delete it while the database is open |
| `imagined-index.json` | Index of the imagined drawer (0.41+): where each entry sits and its state, no text. Only appears once the drawer file is large; if deleted, it is rebuilt the next time the drawer is opened. Still included in backups (the name only became the library's in 0.41; in an older library a file with this name may be your own). Only a file whose first line starts with `{"about":"Index of imagined-events.jsonl` was written by the library; anything else is left unread and is never overwritten |
| `meaning-vectors.v1.jsonl` | Vectors for searching by meaning (0.48+), computed from entries that are not sealed. No text, but they give away the gist; for a passage too long for the service, `cut` says how many characters were used. Only present if you [connected an embedding service](../../README.en.md#search-past-conversations). Not included in backups; if deleted, they can be computed again, and until then search goes by wording |
| Write locks (directories containing `owner.json`) | `.write.lock`, `erase.lock`, and "file name + `.lock`" such as `later-events.jsonl.lock`. Only these files get locked: later notes, seals, recalls, unfinished, links, chapters, the drawer, tombstones, audit, fact keys, fact cards, the self-action log and settings. Plus `prompt-overlay/.lock` |
| `<lock>.stale-<pid>-<UUID>` | Expired locks being cleaned up |
| `<file>.tmp-<pid>-<suffix>` | Half-written temporary files; the real file is unaffected |
| `.memory.sqlite.migrating-*` | An interrupted migration can leave a database and side files containing full text. The withdrawal receipt lists possible copies in `leftoverCopies` and the health check flags them. Stop writers and confirm migration has stopped and all data is accounted for before removing them. |

The health check only treats names and shapes the library actually produces as runtime files: which files get locked and what temporary-file suffixes look like are matched character by character against the code that writes them. A directory such as `later-events.jsonl.lock` is recognized; your own `notes.tmp-archive/`, `my-photos.lock` or `self-settings.json.tmp-42-keep-my-copy` is reported as unrecognized.

## Backing up

First stop every process that writes: the MCP server, the HTTP service, the host; with the `sqlite` backend, also close every open database connection. Then:

```bash
npx -y then-later backup --data <data-root> --out <backup-dir> [--keep 7]
npx -y then-later restore-check --from <backup-package> --data <data-root>
```

Use `--json` alone with `backup` and `restore-check`, and `--dry-run` alone with `migrate-later-events` and `migrate-recall-events`. A value after a space or `=` stops the command before it runs. The backup tools exit with code 1 and the migration tools with code 2.

`backup` packs the whole memory directory into a package with checksums and verifies it right away:

- It records every file's size and modification time before and after copying. If anything changed or disappeared during the copy, it starts over; if it is still changing after three attempts, it stops with an error. This is a best-effort check, not a lock: a writer that happens to pause between the two looks goes unnoticed. So stop the writers first anyway.
- `memory.sqlite` is written with SQLite's own `VACUUM INTO` as one consistent file; `-wal` and `-shm` are no longer copied separately. In these cases the database file and its side files are copied as they are instead, so even a broken database is preserved: `node:sqlite` is not available on this machine; the database cannot be opened; it is 0 bytes; it or its `-wal` or `-journal` is a link.
- Only the library's own locks, temporary files and `-shm` are skipped, using the same rules as the health check; inside `prompt-overlay/`, only the exact places the library writes to are skipped. Files of your own in the memory directory are packed, whatever their names and wherever they are.
- If the top level of the memory directory contains a `manifest.json` of your own (in any letter case; for example a host plugin's own snapshot manifest, or an old package manifest left behind when a backup was copied back into the memory directory), it is packed as is under its own name, and the package manifest is named `whale-memory-export.json` instead, so neither overwrites the other; `import` and `restore-check` accept both kinds of package. If the memory directory also contains a `whale-memory-export.json`, there is no free name for the manifest and the backup stops with an error; it also stops if the memory directory contains a `whale-memory-export.json` that is itself a then-later package manifest, since it would be taken for the package manifest. Rename or move it first.
- When `--keep N` rotates old backups, it only touches directories whose name matches the `memory-backup-<time>` format exactly (for example `memory-backup-2026-12-07T15-24-21-561Z`) and whose whole package verifies; the backup just made is always kept. A directory you named differently, or a backup directory you put your own files into, is never deleted. A name you chose in exactly the same format cannot be told apart from one this command created and will be rotated too: keep your own archives out of this backup directory, or name them differently.
- When there are no experiences at all (the file is missing or empty) while events still point to experiences that were never withdrawn, it still packs the directory, adds a `warning` to the result, and removes no older backup in that run. Stop the writers, then recover the file from an earlier backup.
- Before rotating an old backup away, it checks every experience in it: unless withdrawn, each must still be readable in the new package with the same original content. Adding later notes is fine. The check covers later notes, recalls, links and chapter events, counting duplicate rows. Events that belonged to a withdrawn experience were removed with it and do not count as missing. If events are missing or cannot be checked, the receipt reports how many older packages were kept for this reason in `keptForEvents`. The seal log must continue the older history. Sealed experiences must stay sealed unless later unsealed or withdrawn. If content differs, a seal or an experience is missing, either package has malformed experience rows or invalid UTF-8, or the check is inconclusive, the old backup stays and the result carries a `warning`. Replacing the contents of the memory directory yourself (importing another copy, for example) triggers this too; delete the old ones by hand once you are sure nothing is lost.
- After packing, it reads every line the way the restore drill does. If there is [damage from before the backup](#damage-from-before-the-backup), or a file ends with [half a line](#a-half-written-last-line), the backup is still made and the exit code is 0, but `warning` names the file and the line, and no older backup is removed in that run, because the last good copy may be among them. Once you have dealt with it, the next run rotates again. Until then, older backups keep piling up.
- If a file you need to back up is a symbolic link, `backup` does not pack what it points to; back that up separately. The health check lists the links it finds, including those inside `prompt-overlay/`; it does not look inside directories it does not recognize.
- The backup does not change the data's contents. When there is a `memory.sqlite`, SQLite opens it to read it and may restore it from a rollback journal or merge `-wal` into the main file when closing, so file sizes and modification times can change. To keep a failure scene byte for byte, first copy the whole directory while nothing is writing.

`restore-check` first verifies the package: the manifest matches its own checksum, every file in it is present with a matching checksum, and there are no files outside the manifest (import only copies what the manifest lists, so anything else would be dropped). It looks at every line for [bytes that were damaged before the backup was made](#damage-from-before-the-backup). It then imports the package into a temporary directory and reads it back as JSONL. If the package contains `memory.sqlite`, it also reads it with the `sqlite` backend, as strictly as normal reads do. With `--data`, it also compares the original data with the restored data record by record, and, when there is a database, compares the database's records and events in order. The verdict comes in a few kinds:

Check the verdict when `ok` is `false`. An unrestorable backup gives exit code 1. A restorable backup with a warning, such as `STORAGE_STALE`, gives exit code 2.

- **Not restorable**: the package itself is damaged (one bad byte in a file the manifest lists, or a listed file missing; also a manifest that cannot be read, or extra files next to an unchanged manifest), experiences, events or other written memories contain damaged bytes that the original does not have, the restored data cannot be read, the package has no experiences at all while events point to experiences that were never withdrawn (they were already gone when it was made), there are bad lines the original does not have, or the database is broken (any record or event row that cannot be parsed counts, unless the original's database cannot be read either and the package holds an exact byte-for-byte copy of it).
- **Restorable, with something to note** (exit code 2): [only the manifest was changed](#backups-with-only-the-manifest-changed) and the files it lists are all intact; [a file ends with half a line](#a-half-written-last-line); `node:sqlite` is not available on this machine, so the database was not checked; the database does not match its JSONL (`STORAGE_STALE`); the database lacks the `sources` table, so it reads but cannot be written; the original has the same bad lines or damaged bytes and the package preserved them; there is damage in the audit trail, settings, fact cards or prompt files; the original's database could not be read either and the package holds an exact copy; a reference points to an old-format experience that was probably withdrawn but cannot be verified.
- When the database does not match its JSONL, **do not simply migrate again**: migration rebuilds from JSONL, and experiences and events written only to the database would be lost. Try re-signing as described in step 3 under Moving. If it fails, [compare copies](#if-re-signing-fails).
- **Expected differences**: withdrawn experiences removed according to tombstones during the import are listed separately under `expected` and do not count as the backup differing. This only applies when the package's copy before removal is identical to the original; any other difference in the same file is still reported.

It does not change the original data's contents; when there is a database, SQLite opens the original to read it (see [Does the health check change files?](#does-the-health-check-change-files)). More options (in Chinese): [backup, restore drill and health check](../scale-zh.md#备份与恢复演练).

### Damage from before the backup

A checksum only shows that the package is the same as at the moment it was made. If a byte was already damaged by then (a failing disk, a file saved in another encoding), the checksum was computed over the damaged bytes and still matches. Normal reads turn such bytes into "�" without an error. So the drill looks at the raw bytes of every line. Two entries in `checks`, `文件内容` (file contents) and `库里的内容` (database contents), name the file and the line, never the text:

- Damage in experiences, events, the diary, notes, the drawers, tombstones or `memory.sqlite`: not restorable.
- Damage in the audit trail, settings, fact cards, prompt additions or the migration receipt: restorable, with something to note.
- If you pass `--data` and the original is damaged in the same way, it is only a note: the backup is a faithful copy, and the original is what needs repair. If the original is fine, back up again.

When this happens, keep the older backups and look for those lines there. Keep this one too: if the drill says that the package can still be imported, `import` accepts it, and only the places the drill names are damaged.

If no backup has a good copy (with the `sqlite` backend, look in the database too), stop the writers, copy that line somewhere else, and delete the whole line from the file. If a whole file is damaged, such as the settings or the receipt, move it away. The next backup rotates again. After you delete a line from the experiences file, older backups that still hold it cannot be checked and stay; delete them yourself once you are sure nothing is lost. Do not delete bad lines from `tombstones.jsonl` or `seal-events.jsonl`: the library would forget what was withdrawn or sealed.

Two things go unnoticed: a byte that happens to turn into another valid character, which only a comparison with an earlier backup can show; and files of your own in the memory directory, because the drill cannot know what they should look like.

### A half-written last line

If the power goes out during a write, a file that is written line by line (the diary, notes, experiences, events) can end with half a line. A file that was cut short, by an unfinished copy or sync, ends the same way. The entry `文件末尾` (end of file) in `checks` names the file and says how many lines come before it, and the exit code is 2. Importing the backup still works.

Stop the writers, then look at the same file in your earlier backups:

- **It is longer there, or has this line in full: the file was cut short.** Recover the missing lines from that backup, and do not delete anything. Leave out whatever you have withdrawn since then.
- **Neither: the line was never saved.** Delete the half line at the end of that file in the memory directory and back up again, and the note stops. Leave the package itself alone: an edited file no longer matches its manifest.

Also:

- If you want to keep those words, copy them out before you delete the line.
- If the half line is in the experiences, the seal log or the fact keys, normal reads are refused until you have dealt with it.
- Deal with it before the host writes again. After that the half line sits in the middle of the file, and the drill reports it as a bad line. If no earlier backup has it either, delete the whole line.
- With the `sqlite` backend, re-sign after deleting a half line from the experiences or an event file; see step 3 under [Moving](#moving). If the drill says that `memory.sqlite` still holds the whole line, do not delete it: that line was saved, only the JSONL is incomplete. [Put it back](#if-re-signing-fails) instead.
- If `self-experience.jsonl` ends with half a line while events point to experiences it does not contain, the file was cut short and the experiences after that point are gone. The drill says so and reports the backup as not restorable: keep the older backups and look there.
- A half-written tombstone is not in this group. Nobody can tell which withdrawal it was, so the import is refused and the backup is still not restorable.

### Backups with only the manifest changed

If an editor saved `manifest.json` again, or one character in its backup time went bad, the manifest no longer matches its own checksum, yet not one byte of the memory is damaged. The drill then says `清单动过，列着的 N 个文件都没坏；清单里会不会少列了几个，没法保证` (the manifest was changed; the N files it lists are intact; whether it should list more cannot be guaranteed) and exits with code 2. `import` stops first. To import the package anyway, add `--force true` to the same command. It still verifies every listed file, and the receipt says `manifestMismatch: true`. A script that always passes `--force true` to overwrite an old directory accepts such a package straight away, so check the receipt for that field. If the target directory already has data, that data is renamed and kept next to it.

After importing, run the health check, look at the counts, and make a new backup. The changed package will keep giving this warning, and `backup` never rotates it away.

- Files in the package that the manifest does not list are named by both the drill and the import, and are left out. If `self-experience.jsonl`, `tombstones.jsonl` or `seal-events.jsonl` is not listed, the package is not restorable, and `--force true` does not import it: without them there would be no experiences at all, or withdrawn or sealed ones could be read again.
- If one listed file does not match, the package is still not restorable, and `--force true` does not import it.
- A manifest that is no longer valid JSON is refused even with `--force true`. In this case, and when one of those three files is not listed, the other files in the package are still plain copies: if you have no other backup, copy everything except the manifest into a new memory directory and run the health check.

### Backups made by older versions

In packages made by 0.46.0 and earlier, the manifest has no checksum of its own. They still restore and import, and every file inside is still verified. Only damage to the manifest's own notes, such as the backup time and the counts, goes unnoticed. The verdict ends with `清单本身没法核` (the manifest itself cannot be verified) and the exit code stays the same. Older versions can import packages made by newer ones.

A package is not damaged either if the error says that `memory.sqlite-shm` and `memory.sqlite-wal` are not in the manifest. Version 0.46.0 and earlier opened the database inside the package while checking it, which leaves these two files behind when the database is a raw copy (packages made on Node older than 22.5). Move the two files out and the package restores as usual. Current versions check a copy and leave the package alone.

If you copy by hand:

- **Stop all writers first**, for the same reason: files are copied one at a time, and copying while writes happen can give a combination that does not fit together.
- **Copy the whole memory directory**; do not pick files. One experience can be spread across seven or more files. Copying only `self-experience.jsonl` loses later notes, seals and withdrawals.
- **With the `sqlite` backend**, copy `memory.sqlite` together with its `-wal` and `-journal` (whichever exist). Recent writes may exist only in `-wal`; copying the main file alone loses them.
- **Leave out the library's own lock directories**: the exact names listed in the table above (`.write.lock`, `erase.lock`, names like `later-events.jsonl.lock`, and their `.stale-*`). A copied lock can keep writers in the new place waiting; see [What you can delete](#what-you-can-delete). Do not exclude everything ending in `.lock`: copy directories of your own with such names as usual.

## Moving

Stop every process that uses the directory, then pick one way:

- **Copy the whole data root** (without the library's lock directories). This also moves everything else in the data root, such as the pre-migration backups the migration tools keep under `<data-root>/backups/`.
- **Use a backup package**: `backup` in the old place, then `then-later import --data <new-data-root> --from <backup-package>` in the new one. The package holds only the memory directory; copy anything else in the data root (pre-migration backups, `.pre-import-*` left by imports) yourself.

Then:

1. Change `--data` (or `THEN_LATER_DATA_DIR`) in your client configuration.
2. Run `then-later doctor <new-memory-dir>` and confirm everything passes and the counts match what you had before.
3. If reading SQLite after import would report `STORAGE_STALE`, the receipt includes `needsResign: true` and the re-signing command in `warning`. If a copied or restored database reports `STORAGE_STALE`, run `then-later resign-storage <new-memory-dir> --write`. This updates file identities only if the records and events match line by line. Without `--write` it only compares; it works on a copy of the database in a temporary directory, deletes that copy at the end, and leaves no new file in the memory directory. If it is interrupted, a `then-later-resign-storage-*` directory (`whale-resign-storage-*` before the rename) with the full text stays in the system temporary directory; delete it yourself. **Do not point it at a backup package**: changing the database inside would make the package fail its own manifest, and it could never be imported again. If it recognises a package it stops with exit code 1 and changes nothing; `import` the package into a new directory first, then re-sign that directory. When it does re-sign, it first makes a copy of the database, and deletes the copy once re-signing succeeds. If something goes wrong, the copy stays in the memory directory and the message names it. Run the check again. If re-signing fails, [compare copies](#if-re-signing-fails) before rebuilding anything. The npm package does not have this command in 0.46.0 and earlier: run `node tools/resign-storage.mjs <new-memory-dir> --write` from a checkout of the same version of the repository, with the absolute path of the memory directory.

To check seal history, run `node tools/check-seal-storage.mjs <memory-dir>`. It checks the seal log even without SQLite. A missing or invalid directory gives exit code 2. Bad rows, divergent histories, extra database events or a failed check give code 1.

Token files:

- When the MCP server runs over HTTP (`then-later-mcp --http`), the default token file is `mcp-token` one level above the data root; if you passed `--token-file`, it is wherever you put it; with only `THEN_LATER_MCP_TOKEN` there is no token file.
- The local HTTP service (`then-later serve`) uses the file given with `--token-file` (which must be outside the data root) or `THEN_LATER_SERVE_TOKEN`; it has no default file.

Move the token according to your actual setup; if you create a new token in the new place, update it in your client too.

### If re-signing fails

The command exits with code 1. The message says whether experiences or one kind of event differ and at which row, or that the counts differ or a line cannot be read. Stop writers, close connections and keep the original database. Copy the whole memory directory, including `memory.sqlite` and its side files, to an isolated location. `exportMemory` still rejects a stale database with `STORAGE_STALE`. On the copy, use the low-level `SqliteBackend` and `FileBackend` APIs. Compare `await backend.all()` for experiences and `await backend.events(kind)` for each of `later`, `seal`, `recall`, `unfinished`, `link` and `chapter`. Check counts, order and each row's contents. Call `await backend.close()` on both. If a read fails or anything differs, stop and preserve any database-only records and events. Rebuilding from JSONL would lose them.

After a power cut, a JSONL file may end with half a line while the database still has that line in full; the restore drill says so. Take the whole line from the database, put it in place of the half line at the end of the JSONL file, and re-sign. Experiences are in the `records` table. Events are in the `events` table: take the last row of that `kind`. The `json` column is the whole line.

## What you can delete

- **Safe to delete**: runtime files, as long as no process is using the directory.
  - Check `self-experience.jsonl.tmp-*` and the `.tmp-*` of event files before deleting them: after an interrupted migration, a line another program had just written may exist only there. After an [interrupted withdrawal](#interrupted-withdrawal), those files may also contain text withdrawn later. When you withdraw an experience the library checks for you: it removes such a file only if every line is accounted for, and otherwise names it in `leftoverCopies`. Identical lines are counted: if the temporary file holds two and the live file only one, it is kept. If listing the directory fails, the withdrawal still succeeds. Check `uncheckedDirectory` and `warning`, then retry with the same id once the directory is readable.
  - Except `imagined-index.json`: before 0.41 this name did not belong to the library, so in an older library a file with this name may be your own. Look at its first line before deleting it; only one that starts with `{"about":"Index of imagined-events.jsonl` is the library's index.
  - When a lock directory is reclaimed automatically: if its holder was on this machine and has exited, the next process that needs the same lock reclaims it; if the holder was on another machine or cannot be identified, only after its heartbeat expires. If the holder's process id is still alive on this machine (including when another program happens to reuse that id), it is never reclaimed; delete it by hand once you are sure nothing is writing.
  - The `*.stale-*` left behind when a lock is reclaimed may not be cleaned up; you can delete it by hand.
- **Do not delete**: any memory file. To stop an experience from being recalled, seal it; to remove it for good, withdraw it (see [erase and audit](../erase-audit-zh.md), in Chinese). Deleting a file leaves no withdrawal record.
- **Think first**: records and settings. Memory is unaffected, but recall counts, the audit trail, settings and old events left by migrations will not come back.
- **Delete once you are sure all is well**: `.memory.sqlite.resign-backup-*` and `*.rolled-back-*`. The library does not read them, yet they hold complete text or event rows that withdrawing an experience does not reach. The health check reminds you at the end of its report, and the withdrawal receipt names them in `leftoverCopies`.
- **With the `sqlite` backend**, the database records a version key (which file it is, its size, and when it changed) for the experiences file and the six event files (`later`, `seal`, `recall`, `unfinished`, `link`, `chapter`), and every dual write updates that record. If a key differs from the last recorded one, reads are refused with `STORAGE_STALE`. So deleting one of these files that was there when last recorded makes reads fail, even if it was empty. Other JSONL files (tombstones, diary, fact cards and so on) are not in that record, so the database will not notice if they go, but what they hold is lost; see the tables above.
- **Unrecognized files** (the "unrecognized" line in the health check): this version cannot tell where they came from. You may have put them there, another program may have left them, or a newer or older version of the library may have written them. The check never touches them; verify before deleting.
- When `import --force true` overwrites a directory that already has data, a `<dir-name>.pre-import-*` directory is left **next to** the memory directory. It holds the data from before the import. Delete it once you are sure the new data is fine. Importing into an empty directory does not leave one.
- For a junction or symbolic link, import replaces the directory it points to and keeps the link. The previous copy stays beside the real directory. Import refuses a broken link or one pointing into the source package.

## Interrupted withdrawal

1. Stop all writers. Copy the whole memory directory, including `*.tmp-*`, to an isolated location outside the data and backup directories. The backup command skips temporary files. Keep the saved temporary files there. Never copy them back or append them wholesale.
2. Retry the withdrawal in the live directory with the same id. If it fails, stop and resolve the error before continuing.
3. Check each saved row against `tombstones.jsonl` in both directories. Skip any match on a current or former id or either end of an event. A temporary file from withdrawing A may still contain B, even if B was later withdrawn.
4. Compare against the live experience and event files and `memory.sqlite` if present. Skip migrated data (such as inline notes moved to events), rows the live files already have, incomplete or invalid rows, and anything uncertain. Count identical rows: two recalls in the same millisecond are two identical lines, so if the saved file has two and the live file one, a recall may be missing. If the tombstones are unreadable, restore nothing. Restore individual rows in their original order to the corresponding files only when a write log or trusted backup confirms a missed write. If the receipt still lists live temporary files, retry with the same id after checking them.
5. Run `then-later doctor <memory-dir>`. Resume writes only after it passes.

## Withdrawals and restoring backups

Importing into `~/.then-later/data` or `~/.whale-memory/data` first checks the other default library. Import stops and reports counts if it finds withdrawn or currently sealed experiences from the package there. It also stops if the check fails. Prefer restoring to the original library. Only if you accept that these experiences may reappear, add `--allow-restoring-withdrawn-or-sealed true` (API option and receipt field `allowRestoringWithdrawnOrSealed: true`). The `--force true` option alone cannot bypass this check. Import never merges withdrawals or seals across the two libraries.

When importing a backup (`import`, and the import `restore-check` does in a temporary directory), the library merges the target directory's existing tombstones in, then removes from the data being installed every experience it can **prove** was withdrawn, together with:

- later notes, recalls, unfinished and link events on their current id and strong legacy ids;
- fact keys written from them (rows in `fact-events.jsonl` whose `expId` points to them);
- nightly review suggestions that involve them (rows in `consolidate-events.jsonl` whose `ids` include any key in the tombstones, even if the experience itself is not in the backup; unparseable rows go too, because nobody can tell whose words they copied);
- the same experiences and events in `memory.sqlite`. After removing them, it reads the database again to confirm they are gone before installing.

Seal events are kept, as withdrawal itself keeps them (only id, action and reason). Files with nothing to remove are left byte for byte as they were. When import removes rows, it preserves any invalid UTF-8 bytes in the remaining records and events for inspection and repair.

What counts as withdrawn (judged over the JSONL files and the database together; a row present in both counts once): an experience counts only when both hold:

- its current id is the one the tombstone records: `basis.cur` in new tombstones, `id` or an entry of `ids` in old ones;
- the hash of its first line in the backup equals that tombstone's hash.

Every tombstone that touches the experience (its current id or any legacy id appears among the tombstone's keys) must meet both conditions. The library no longer infers ownership from the shape of a legacy id, from `basis` or from `ids`.

**The import is refused**, reporting only counts, leaving the target directory untouched and leaving behind no directory it created, when:

- an experience in the backup touches a tombstone's keys (its current id or a legacy id is in a tombstone) but cannot be proven to be the withdrawn one (`IMPORT_TOMBSTONE_UNCERTAIN`). Early tombstones that record only a minute-level legacy id, an explicit id that equals a legacy id in a tombstone, and a legacy id shared by several experiences all fall under this;
- after merging the tombstones, or after removing the withdrawn experiences, some experience or event would go from hidden to visible, or an event would change owner (for example a shared legacy id becomes another experience's own once one sharer is removed) (`IMPORT_WOULD_UNSEAL`);
- rows must be removed while the fact file has bad lines whose owner cannot be confirmed (`IMPORT_FACTS_CORRUPT`);
- the tombstones have bad lines (in the package or in the target directory): it is unclear what was withdrawn. Fix those lines first;
- the package contains `memory.sqlite` and withdrawn experiences must be checked in it, but `node:sqlite` is not available (below Node 22.5) or the database cannot be read; a record's primary key differs from the id in its content while touching a withdrawal; an event's index and content point to different experiences;
- something is withdrawn in the target directory while the import is running. This only narrows the window, it does not close it: **stop all writers before importing**.

When the import is refused, the library does not guess what to keep; a person needs to check.

This protection has conditions:

- **There must be a tombstone**, either in the target directory or in the package. Importing a backup made before a withdrawal into a brand-new directory (on a new computer, say) has no tombstone for that withdrawal, and the withdrawn experience comes back. When moving, prefer a backup made after the withdrawal; to use an older one, first copy the old directory's `tombstones.jsonl` into the new memory directory. The directory is then no longer empty, so import with `--force true`.
- **Old copies left by the tools are not cleaned.** `later-events-migration-receipt.json` written by 0.46.0 and earlier, `*.rolled-back-*` and `.memory.sqlite.resign-backup-*` are copied as they are and may still contain withdrawn experiences: later notes and events in the first two, and a whole database, text included, in the last.
- Other limits of withdrawal (text quoted in other records, copies in backups and snapshots, and so on) are in [erase and audit](../erase-audit-zh.md#局限) (in Chinese).

## Does the health check change files?

The "file categories" item only lists the directory and looks at file sizes. It never reads file contents.

The whole check does not change any JSONL file or any data. If the directory has `memory.sqlite`, the "migration status" item opens it with SQLite to read it, and SQLite itself may:

- create or rebuild `-shm`;
- find a rollback journal left by an interrupted transaction and use it to restore the database;
- when the last connection closes, merge `-wal` into `memory.sqlite` and remove `-wal` and `-shm`. If another process still has the database open, `-wal` and `-shm` stay.

None of this changes the contents, but file sizes and modification times change. If the original directory must not be touched at all, run the check on a copy taken while nothing was writing.
