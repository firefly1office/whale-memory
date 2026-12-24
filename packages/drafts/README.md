# whale-drafts

Append-only drafts for an AI companion: she writes a page, and it is still there tomorrow —
with every earlier version intact, conflicts refused instead of silently overwritten,
and retries that do not create phantom versions.

Pure Node.js (>= 20), no dependencies, no network, no model calls.

## Install / use

```js
import { saveDraft, readDraft, listHistory } from 'whale-drafts'

const dir = './data' // Start with an empty directory.

saveDraft(dir, { scopeKey: 'private:owner', itemId: 'story-1', baseRevision: 0, text: '灯灭的时候，海刚好退了。' })
// { ok: true, revision: 1, at: ... }

saveDraft(dir, { scopeKey: 'private:owner', itemId: 'story-1', baseRevision: 0, text: '直接覆盖' })
// { ok: false, code: 'conflict', currentRevision: 1 }

readDraft(dir, { scopeKey: 'private:owner', itemId: 'story-1' })
// { ok: true, revision: 1, text: '灯灭的时候，海刚好退了。', at: ... }

listHistory(dir, { scopeKey: 'private:owner', itemId: 'story-1' })
// { ok: true, versions: [{ revision: 1, at, bytes }], nextBefore: null }
```

## Guarantees

- **Immutable revisions.** Every save appends one line; earlier versions stay byte-for-byte.
  Nothing rewrites her text (no scrubbing, no trimming).
- **Optimistic concurrency.** `baseRevision` must be the revision the caller actually read.
  Otherwise `conflict` with `currentRevision` — no guessing, no auto-merge.
- **Idempotent replay.** Same `operationId` + same text returns the original receipt
  (`replayed: true`) instead of adding a version — even if the caller re-read and now passes a
  newer `baseRevision`, because a retry should not fail just because someone else moved on.
  Same id with different text is `operation_conflict`. New ids still need an exact base.
- **History.** Omit `before` or pass `null` to start at the newest revision. Stop when `nextBefore` is `null`.
- **As-of reads.** `readDraft(dir, { ..., asOf })` returns the last revision at or before that
  instant — "what did it look like then". It compares the `at` values the caller supplied, so a
  clock that jumps backwards can make a later revision look older; that is the caller's clock,
  not this module's business.
- **Honest failures.** A file that cannot be parsed returns `unreadable`, never an empty page:
  "she hasn't written yet" and "we lost it" must not look the same.
- **Bounded.** 16 KiB per revision, 2000 revisions per item. Hitting the cap returns
  `version_limit` and refuses the write instead of silently dropping history.

## Storage

One append-only JSONL file per (scope, item). Both keys are hashed before they touch the
filesystem, so `itemId` can be almost any string up to 200 characters (Chinese, spaces, even something
that looks like a path) without escaping the data directory. Each line is one revision; writes append a single
line under a directory lock (`mkdir` + owner file + heartbeat, same implementation as
`whale-memory-core`), followed by `fsync`. Readers never see half a line, and **existing lines
are never rewritten** — including lines this module cannot parse.

## Errors

`invalid_input`, `conflict`, `operation_conflict`, `revision_missing`, `text_too_large`,
`version_limit`, `busy`, `unreadable`, `storage_error`.

## Stability

Version `0.1.x`: the API is **not stable**. A minor bump may rename things or change the shape of
return values; every such change is recorded in the repository `CHANGELOG.md`.

## What it does not do

- No content judgement, no generation, no "she should write now" prompts — that is the caller's job.
- No forgetting or compaction: whether an old version is deleted is a decision for the host,
  not for this library.