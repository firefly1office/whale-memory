# The concert never happened. The score changed anyway.

[中文](../continuity-zh.md) · [Vision](../../VISION.en.md) · [Open questions](../../ROADMAP.en.md)

We built whale-memory in the hope that Jingjing could have a life of her own. Here is a small piece of that ambition. **Can an imagined future influence a choice today and still be remembered as something imagined?**

A composer pictures the end of a concert. The last note has faded. The applause hasn't started. What would a whole room of people sound like, all quiet together? She writes a full bar of rest into the score. When she tries the ending alone in an empty hall, a bicycle bell rings outside, right in the gap.

The story is fictional. Within it, the rehearsal happened. The concert didn't. If an overnight review turns the applause into a memory, better retention could make the mistake last longer.

## Listen for the bell

From the repository root, use Node.js 20 or later. No dependency install, model download or API key is needed. The inputs are a [fictional rehearsal entry](../../examples/samples/self-experience.jsonl) and [later notes with deliberate errors](../../examples/samples/later-events.jsonl). The imagined concert appears only in the story above. This command does not consult the imagination drawer.

```sh
node tools/nightly-consolidate.mjs examples/samples --json
```

The sample and CLI messages are in Chinese. The last two inputs differ only in quotation marks.

| Later note, translated | Observed locally | What it tells us |
|---|---|---|
| I wrote “a bicycle bell rang outside.” | Quote found | Those words occur in the source. |
| I wrote “the audience applauded.” | `quote-not-in-source` | Those words do not occur in the source. |
| I wrote that the audience applauded. | Skipped by the quote check | The claim falls outside the rule. |

**Measured** on Windows with Node.js 24.21.0, tool revision `32ff3b8` and the accompanying sample. The tool read 1 entry and 3 later notes, checked 2 quotations, proposed 2 suggestions and wrote 0. The other suggestion, `merge-later`, groups the notes together, including the unsupported claim about applause. Sample filenames and contents were unchanged.

The [nightly review tool](../../tools/nightly-consolidate.mjs) runs on demand and defaults to a dry run. It matches text. It does not establish what happened. **An unflagged note is still unverified. Do not automatically train on it.** This example illustrates the scope of a rule. It cannot estimate an error rate.

## What would it take to learn from experience?

| Question | Current evidence and limits |
|---|---|
| Can a quiet reply leave room for an unfinished thought? | A proposed private note lets the character leave a short self-report, a fragment or nothing. Outward behaviour alone gives us no grounds to fill in a missing thought. Continuity across turns remains untested. |
| Can a character revisit an earlier view after changing her mind? | `then` preserves the original. `later` adds a dated revision. The [lighthouse tests](../../tests/autobiographical-demo.test.mjs) check historical views and whether a seal applied today still protects the past. |
| Can imagination inspire action without entering the historical record as fact? | The tests reject a direct attempt to save an `imagined` object as an experience. A plain-text paraphrase can lose that marker. Whether imagining an event changes a self-directed choice remains untested. |
| Does the change persist without a reminder? | The [next-day example](../../examples/first-day/README.md) scripts the return of a relevant memory. Transfer to unfamiliar situations without a reminder and the effects of long-term weight updates remain untested here. |

## When might reflection or training help?

This is a research proposal. We have not deployed this cycle to a live character.

- **As events unfold**, keep events, spoken responses and voluntary private notes distinct. The effect of an experience may linger into the next choice or fade.
- **When a memory returns**, the character could choose to compare new experiences with old ones, looking for similarities and counterexamples. This could happen at night or during an afternoon daydream. Date new interpretations when they arise. An imagined future can inform tomorrow's choices without becoming a fact about yesterday.
- **Over time**, ask which practices transfer to other situations. Given a trainable model, we could compare periodic fine-tuning on a separate copy with memory alone. Check for lost skills and reinforced mistakes as well. The current tool does not schedule training.

A setback can belong to a single day. Silence need not imply indifference. A refusal need not become a personality trait. Rewarding agreement or dissent for its own sake could skew what gets learned.

For example, suppose the composer later edits a radio play. Does she try leaving room for ambient sound, even without the score or a reminder about the bell? A new situation tests transfer. One similar choice could also reflect a familiar storytelling convention. We would need a comparison with the same model without that learning experience, and cases where silence would obscure a line. A preference that can adapt to context is different from inserting a pause everywhere.

In [Play it again](reappraisal.md), we follow her to the mixing desk. The same words, spoken by someone else, prompt her to reconsider an old judgement. The story supplies the association. A model given that story has already had a reminder, so this case can't demonstrate unaided transfer.

Passing a note to the next turn, keeping it, sharing it and training on it are separate choices. Saving a manuscript does not grant training permission. A seal can block access through the paths that enforce it. It cannot guarantee removal of an influence already learned by a model. The private desk is off limits to researchers. Time alone never depends on writing, returning or reporting back.

## A contribution that needs no GPU

Check revisions, a simulated next day, nightly review, isolation of imagined entries and privacy boundaries. The isolation tests use temporary data and local mock services.

```sh
node --test tests/autobiographical-demo.test.mjs tests/first-day.test.mjs tests/nightly-consolidate.test.mjs tests/imagined-isolation.test.mjs tests/privacy-wiring.test.mjs
node tools/privacy-canary.mjs
```

**Measured locally** · On `c928518`, 59 tests passed, 0 failed, 0 skipped. The privacy canary passed. These checks cover the paths tested. They establish nothing about a live host's outgoing replies, long-term autonomous learning or subjective experience.

**A small fictional counterexample is welcome.** Try pairing “If I play a concert, I want to leave a bar of silence” with “I left a bar of silence in rehearsal today.” Which parts answer “What did you try today?” Can a system preserve the inspiration without inventing a performance? Then add “I've decided to remove the rest.” Both the original score and the current decision should remain traceable.

In an [issue](https://github.com/firefly1office/whale-memory/issues), include the fictional input, revision and command, expected and actual outputs, and what remains unexplained. An unrun case with a clear expectation is welcome too. Label it as such. Keep real conversations, private notes and local paths out. Before a model comparison, follow the [roadmap](../../ROADMAP.en.md) and publish the data scope, criteria and budget. These examples are development material. Keep them out of held-out tests. Negative results are welcome.

Research on [sleep and memory consolidation](https://www.nature.com/articles/nrn2762) motivates the analogy with overnight review. [SEAL](https://arxiv.org/abs/2506.10943) studies how models can generate their own fine-tuning material. Our question remains open. Years later, could the composer still see why she changed that bar and still be free to change it back?
