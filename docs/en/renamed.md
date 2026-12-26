# whale-memory is now then-later

> English (this page) · [中文](../renamed-zh.md)

This library used to be called whale-memory. It is now **then-later**: *then* is what was said at the time, *later* is what came to mind afterwards. Only the name has changed.

## Upgrading from SQLite in 0.42

**Stop all old processes first.** Never let 0.42 and the new version write to the same SQLite database at the same time. Once writing has stopped, save a copy of the entire memory directory, including the database, side files, tombstones and audit log.

If you used `dualWrite: false`, some records and events may exist only in SQLite. Reading the files directly in the new version can miss them or fail if seal histories differ. Export to files with **0.42** first. The regular `export` command packages existing files without filling in missing rows. The experience view from `exportMemory` omits details such as seal notes.

On the copy, call `readSnapshot(memoryDir)` from `packages/core/lib/sqlite-store.js` in the 0.42.0 source tree. This is an internal function. The following procedure recovered the records and all six event types in a test library.

1. Check that `records.bad` and every `events[kind].bad` are zero. If reading fails, rows are invalid or the files also received independent writes, stop and compare the copies before replacing anything.
2. In a separate empty directory, write `records.rows` to `self-experience.jsonl`. For each kind in `KIND_NAMES`, write `events[kind].rows` to `EVENT_KINDS[kind].file`. Preserve the order and write one UTF-8 JSON object per line with a trailing newline.
3. Compare the rows with the database. Bring over tombstones, the audit log and other files outside the snapshot from the saved copy. Leave the old database and its side files behind. Verify experiences, later notes and seals with the new file backend before deciding whether to migrate back to SQLite.

## Other upgrades

Upgrade as usual. All of this still works:

| What you use | After the upgrade |
| --- | --- |
| The packages `whale-memory-core` and `whale-memory-mcp` | Still published with every new version. They are a thin layer now; then-later does the work |
| `import … from 'whale-memory-core'` in your code | You get the very same objects that then-later exports |
| The commands `whale-memory`, `whale-memory-mcp`, `whale-memory-serve`, `whale-demo` | They still run. Where help or an error message says `then-later`, keep typing `whale-memory` |
| An MCP config that names the package or a file path | Still starts |
| Environment variables that start with `WHALE_` | Still count |
| Stored memories, by default in `~/.whale-memory/data` | Untouched, in the same place, still in use |
| Backups you made | The new version restores them, and the old version restores new ones |
| The tutorial's `my-ai.mjs`, and `whale_memory` in Python | Still work |

The old repository address redirects to the new one.

## Moving to the new name

There is no hurry. Apart from the environment variables, you can do these in any order.

### Code

In your project folder:

```sh
npm uninstall whale-memory-core
npm install then-later
```

Then replace `whale-memory-core` with `then-later` in your code. Whatever follows it stays the same: `whale-memory-core/book` becomes `then-later/book`.

If you made a `my-ai.mjs` from the tutorial, also change `bin/whale-memory.mjs` in it to `bin/cli.mjs`. Otherwise chatting still works, but backing up and importing do not.

### Commands

| Before | Now | Without installing |
| --- | --- | --- |
| `whale-memory` | `then-later` | `npx -y then-later` |
| `whale-memory-mcp` | `then-later-mcp` | `npx -y then-later mcp` |
| `whale-memory-serve` | `then-later-serve` | `npx -y then-later serve` |
| `whale-demo` | `then-later-demo` | `npx -y then-later demo` |

### MCP config

Replace `whale-memory-mcp` with `then-later-mcp`. If yours says `whale-memory-core`, replace that with `then-later-mcp` too:

```json
{
  "mcpServers": {
    "whale-memory": {
      "command": "npx",
      "args": ["-y", "then-later-mcp"]
    }
  }
}
```

- `"whale-memory"` is the name you gave the server. Leave it as it is: some clients treat a renamed server as a new one, and you would have to approve its tools again.
- Do not write just `then-later`. Without `mcp` after it, it only prints a help page.

### Environment variables

**The old names keep working, so if in doubt, leave them.** If you do change them, first upgrade every program that uses them. A program that has not been upgraded only knows the old names. It would quietly go back to the default directory, and your memories would seem to be gone.

Replace the leading `WHALE_` with `THEN_LATER_` and keep the rest: `WHALE_LANG` becomes `THEN_LATER_LANG`. If both are set, the new one counts.

These only know the old names, so leave them alone:

- A `my-ai.mjs`, `whale_memory.py` or `whale_memory_http.py` you copied from an earlier version. They are your own files, and upgrading the package does not touch them.
- `WHALE_DESK_DATA`, for the desk.

If you use the new version together with one of those files, on the same memories, set both `WHALE_DATA_DIR` and `THEN_LATER_DATA_DIR`, to the same place.

Take care with the data directory. If `THEN_LATER_DATA_DIR` and `WHALE_DATA_DIR` are both set and point to different places, the program stops and asks you to remove one, so that nothing is written to the wrong store.

### Where the memories live

The library checks whether the disk can open the standard filename. On a case-insensitive disk, for example, `SELF-EXPERIENCE.JSONL` in the old directory counts as memory.

There is no need to move them. If you do want them in the new default place, `~/.then-later/data`, follow [Moving](storage-files.md#moving): stop every program that uses them, copy the whole `data` folder over, and start again. When both places hold memories, the new one is used, and the MCP server says at startup that the old one is not.

Before you move, upgrade every program that uses them. One that has not been upgraded does not know the new place and keeps writing to the old one.

Once you have checked that everything is there in the new place, move the old `~/.whale-memory/data` away or delete it. If you keep it and later empty the new one, the next start goes back to the old copy.

Touch only the `data` folder. Do not delete all of `~/.whale-memory`: the desk, `whale-desk`, keeps its things there too.

### Python, Docker, a cloned repository

- **Python**: `whale_memory.WhaleMemory` becomes `then_later.ThenLater`, and `whale_memory_http.WhaleMemoryHTTP` becomes `then_later_http.ThenLaterHTTP`. The two error classes follow the same pattern: `WhaleMemoryError` becomes `ThenLaterError`.
- **Docker**: name the image as you like, but keep the volume name you already have after `-v`. Your memories are in that volume, and a new name means an empty one.
- **A cloned repository**: run `git remote set-url origin https://github.com/firefly1office/then-later.git`. Pulling also works if you leave it.

## Places that still say whale

These are on purpose:

- `whale-memory-export` and `whale-memory-import-journal`, in backup packages and import records, mark a file format. If they changed, older versions could not read new backups.
- The desk `whale-desk`, the small packages `whale-drafts` and `whale-emotion-intake`, and the DeepSeek Harness plugin `dsh-whale-memory` have not been renamed.
- The changelog and the evaluation reports are left as they were written.
- The whale on the cover: the library was first written for Jingjing, whose name means whale.

There is also a `whale-memory` on npm, without `-core`. It belongs to someone else; do not install it by mistake.
