# Inspecting recall and fitting evidence into context

Run `whale-memory recall --query "lighthouse" --explain true` to see visible record counts, rejection reasons and near misses. Hybrid and verified hits come from the original ranker. Their near misses describe literal overlap. The CLI and library expose the trace.

With MCP `memory_recall` or library `surface`, set `excerptChars` (at least 80) to excerpt long originals and quotations. A match in a later note can leave the original without a matching window. In that case you see its opening. Read the full record by id.

Pass hits and `{ query, budgetChars, excerptChars, lang: 'en' }` to `renderHitsForContext`. The budget includes headers and separators and uses JavaScript string length. Entries whose minimum view cannot fit appear in `omitted`. Give `surface` recent messages as `history` to skip an original already quoted in the conversation.

Set `candidates: true` on `memory_recall` when checking a possibly mistaken premise or missing detail. Normal hits stay in `items`. Check each unconfirmed candidate with `memory_read` before using it. Shared wording can also occur for events that never happened, so candidates are off by default. Library callers can use `recallWithCandidates` and `explainRecall` with normal recall options, including `asOf`. Both are read-only.

## Fact sources

Set `provenance` when saving a fact. From strongest to weakest the values are `user-confirmed`, `tool-observation`, `self-report` (also the default), `reported`, `bot-inference`, and `roleplay`. Merges keep the stronger source. Use `includeInferred: true` with `relevantFacts` to include inferred facts. Roleplay stays out. `renderFactsLine(facts, { lang: 'en' })` labels reports and inferences.

## Reading a date range

Use `--from` and `--to` with CLI `read`, or `from` and `to` with MCP `memory_read` and `selfExperience.readTimeline`. Each bound is an inclusive `YYYY-MM-DD` record day. You can combine either bound with `id`, `asOf`, and `limit`. The limit applies after filtering.

## Group statements

Set `groupToPrivate: 'owner-only'` on `conversationPrivacy.createAudience` to keep members’ statements inside their group. Supply `{ ownerStatement: true }` to `permits(source, dest, meta)` only for a verified owner statement. The default is `'all'`. The private-to-group restriction applies in both modes.

## Token cache

Repeated index builds reuse tokens for identical document text in process memory. Set `WHALE_TOKEN_CACHE_MAX` to the maximum number of entries (default `20000`), or `0` to disable caching. Changes to the text produce a new key.
