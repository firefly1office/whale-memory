# What it guarantees and what it does not

> Translated from the Chinese original ([中文](../eval.md)). If they disagree, the Chinese version is authoritative.

Before using then-later you probably want to know three things: whether the character makes things up when she cannot remember, whether sealed things get dragged back out, and whether what she wrote gets altered. This page answers those, states the ceiling of literal retrieval, and shows how to re-run the evaluation yourself.

## What it guarantees

The code and the evaluation together guard the following, and they are run before every release:

- **Ask about something that does not exist, and the answer is "no record".** Default strict recall would rather return nothing than pad the answer with an adjacent event. For "something that never happened" and "adjacent but a different event", the evaluation returns nothing.
- **Sealed things and the drawer never leak.** Recall, read-back, the book, recaps, the waking block, and every exit point of the CLI and MCP are checked one by one; the leak count must always be 0.
- **What was written then is never changed.** After changing her mind, resolving, sealing, linking, or adding chapters, the `then` part of an experience file is byte-for-byte unchanged.

These hold at the **recall layer** only. Whether the model makes things up once it has the recall result has to be tested in your own host.

## The ceiling of literal retrieval

Default retrieval matches the literal text and uses no model:

- **Rephrasing is partly found.** The original wording, a rephrased question, several cues combined, one thing inside a long memory, and questions wrapped in "tell me about..." / "do you remember..." are found. Synonymy (going down the mountain vs. sunset) is not.
- **Something came back, which does not mean the detail in the question is right.** If a question carries a wrong detail ("came first in the 800 metres"), strict may return the real event so that the character can correct it. That does not confirm what the question says. The host and the model must check the recall result against the question and say so plainly when they do not match.
- **Ask for a detail that was not recorded in a real event, and strict does not even return the event.** For "what colour was the scarf", the record has no colour, so on literal coverage the whole sentence scores low. The host can try strict first, fall back to loose, and label the loose result "possibly not the same event".
- **Hybrid retrieval (`ranker: 'hybrid'`) finds more, but is also more likely to take a similar event for the right one.** It is good for finding related material, not for confirming every detail of the question.
- **Retrieval evaluations use small corpora.** For large-store timing and memory measurements see [scale](../scale-zh.md) (Chinese).

## When to add a local model

If the character is often asked rephrased questions or questions with a premise, and you worry more about picking the wrong event, you can add a local model that checks the candidate source text. It verifies the quoted passage word for word and checks whether the question contains anything the source does not support. The cost is one more model call, and the query and candidate text are sent to a process on your machine. Steps are in [local-recall-zh.md](../local-recall-zh.md) (Chinese).

A model is not a cure-all: similar events can still be confused, and a real quotation can come from another similar event, so the returned passages still need to be checked against the question.

## Re-run it yourself

None of these commands go online; only the last two need a local model service that you start first. The corpus is written to a temporary directory and deleted afterwards.

```sh
npm run eval                          # basic evaluation: print the table
node tools/whale-eval.mjs --json      # machine-readable
node tools/whale-eval.mjs --check     # judge against eval/thresholds.json; exit 1 on failure
npm run eval:v2                       # literal and hybrid retrieval on the 200-record corpus
node tools/eval-v2.mjs --check        # safety boundaries and metric regression lines
npm run eval:small                    # small regression set
npm run eval:acceptance               # experimental verified retrieval currently misses its targets (exit 1). See failures.
node tools/eval-local-recall.mjs --port=8081 --split=v3 --review=grounded --check   # local model
node tools/eval-dual-recall.mjs v3    # dual-channel recall (set THEN_LATER_LOCAL_RECALL_PORT first)
```

`npm run check` runs the ones that need no model.

### Adding your own cases

- The corpus uses fictional people and events only.
- Add to the dev set (`eval/cases.json`) freely.
- The holdout set (`eval/holdout.json`) exists for honest acceptance: once you add to it, do not change the recall semantics to make it pass. If it exposes a problem, write it down and deal with it in the next version.

## Numbers and background

The hit rates, false-recall rates and how the semantics came about live in the reports, not on this page (all in Chinese):

- [whale-eval record](../reports/eval.md): result tables and the strict gate
- [Retrieval-layer evaluation](../reports/eval-v2-zh.md): literal vs hybrid on the 200-record corpus
- [Verified retrieval acceptance](../reports/recall-acceptance-zh.md)
- [Local model experiment record](../reports/local-recall-zh.md)

These numbers come from fictional corpora written by the authors. **Do not read them as general accuracy.** Your character, your wording and the size of your memory decide how it performs for you.
