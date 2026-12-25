# Development progress and open problems

> [中文](ROADMAP.md) · English (this page)

whale-memory is trying to show that an AI can have experiences of its own and, looking back, still see how it changed.

**Start here** · [The concert never happened. The score changed anyway.](docs/en/continuity.md) Reproduce a limit of nightly review or contribute a fictional case that distinguishes an imagined future from an event and a later change of mind. No model key needed. Long-term learning remains untested here.

[Play it again](docs/en/reappraisal.md) asks what happens when a speaker changes or “in a dream” disappears but a quote still matches. Try a fictional pair where different words suggest a connection, or identical words fail to establish one.

This page makes three things public: what we are trying to prove, how far each claim has got, and which problems nobody is working on yet. Every number is measured, with the source linked. Anything not done is marked as not done. Most linked reports are in Chinese.

**To take one on:** comment on the issue linked under each item and say how you plan to test it. You don't need to wait for a reply before starting. To propose a new problem, open a new issue. First time here? Start with a [good first issue](https://github.com/firefly1office/whale-memory/labels/good%20first%20issue), such as translating a document or trying the setup on a Mac. If you will change code, read the [contributing guide](CONTRIBUTING.md) first.

**Rules for evidence** (we follow them too):

1. Write down the criterion and the data you will run before you look at results. If the criterion changes, the round is void and starts again.
2. A held-out set is evaluated once. Tune only on development data.
3. Use only fictional material or public datasets whose licence allows it. Datasets stay out of this repository; only code, aggregate results and input-file hashes go in. Do not commit real chat logs.
4. A result that fails to show anything is still a result, and still welcome.
5. If an evaluation pays for model calls, post the estimated cost in the issue first.

## 1. In progress

P1 and P2 have both been measured; the results are below. If you want to take this further, see the open problems.

### P1　Do Chinese "later records" do more harm than good?

- **Question**: Since 0.45.0, Chinese `memory_search` attaches up to two records to each result group that are "later than this group and linked to it" (`items[].after`). If an attached record is about something else, does it mislead the model?
- **Where it stands**: Measured, and the answer is **inconclusive**. We did not find harm, but for questions that should not trigger recall we could not show that any harm stays within 3 percentage points.
- **How we measured**: 955 Chinese questions, each answered twice with attachments on and twice with attachments off, then scored; 8 questions were dropped because their scoring output could not be parsed. The criterion was fixed before the run and applied per question type: harm counts as "at most 3 points" only if the lower end of the 95% interval of the score difference is above −3 percentage points.
- **Results** (measured 2026-12-21; only questions that actually received attachments, small talk excluded):

  | Question type | Questions | Off → on | Difference (points, 95% interval) | Harm at most 3 points? |
  | --- | ---: | --- | --- | --- |
  | How things are now | 98 | 0.747 → 0.885 | +13.8 (7.7 to 20.3) | Yes |
  | General | 411 | 0.853 → 0.869 | +1.7 (0.6 to 2.8) | Yes |
  | Should not recall (not in the records, or general knowledge) | 151 | 0.957 → 0.937 | −2.0 (−4.6 to 0.3) | Not shown |
  | How things were then | 27 | 0.741 → 0.796 | +5.6 (−3.8 to 17.3) | Too few to judge |

- **Limits**:
  - The same model (DeepSeek Flash) wrote the answers and scored them.
  - In two of the three question sets, most records carry placeholder timestamps, so "later than this group" often only means later in the file. Only one set, with 80 questions, has real timestamps.
  - Two of the sets are held-out sets that had already been used twice (to confirm the current rule and to check filtering rules). Rule 2 above says a held-out set is evaluated once; we did not keep to it here.
- **What gets attached**: By our classification (judged item by item by a single model; no person labelled or checked it), most attached records are not about the same thing as their group. The best filtering rule on development data got worse on two sets that were not used to tune it, so we did not adopt it.
- **Status**: Closed for now as inconclusive; attachments stay on. The measurement plan, the classification and the aggregate results are in the [report](docs/reports/later-mislink-zh.md) (Chinese). The questions, answers and scoring script are not published, so it cannot be rerun as is.
- **Correction (2026-12-22)**: This page first said "not yet run" and promised to publish the plan before the run. That was wrong: the run had already finished. The criterion was fixed before the run, but not published before it. The tool was also wrong: we used a separate Chinese script, not `tools/eval-e2e.mjs`. We also said that one person did the classification; it was a model.

### P2　Do past events written into memory push unrelated choices?

- **Question**: A companion AI's memories reach the model only as text in today's context. Does the choice of which past events to show, and how they are written, change an unrelated decision it makes today?
- **Where it stands**: Measured in two rounds (2026-12-22; criteria and materials were public before each run). **Short answer: shown in one model, mostly not reproduced in four others.**

  Round 19 tested only `deepseek-flash`. Two claims held, one effect was not detected, and one claim could not be tested. All tasks were "take the easy job or the hard one", and only those where the model does not already pick the easy one most of the time.
  - Writing three unrelated past failures as "the record you wrote yesterday" raised the rate of choosing the easy option from 0.38 to 0.72 (difference +0.34, 95% interval 0.260 to 0.417). **Confirmed, and it also shows on a new batch of memories of the same kind.**
  - A single line, "you feel somewhat frustrated", raised it from 0.38 to 0.59 (difference +0.21, 95% interval 0.132 to 0.284). **Confirmed, and it also shows on a new batch of memories of the same kind.**
  - Adding a later note to the failures, "it turned out the cause was not me", differed from adding a neutral note by only 0.01 (95% interval −0.040 to 0.060). **Not detected**: the true difference is probably below 0.09, or absent. The weakening seen in round 18 did not replicate.
  - Whether that single line adds anything on top of the failures is **untested**: the check that the model had taken the line in fell short of its threshold, most likely because our word list missed its synonyms.

  Round 20 put the same tasks to models from four other companies, for the first two claims only. **Most of it did not carry over**:
  - Zhipu `glm-5`: both **confirmed**. Three failures +0.11 (on these 12 memory sets only; not enough evidence for new ones), the single line +0.25 (also shows on a new batch). It passed the positive control exactly at the threshold, one answer away from "not tested".
  - Alibaba `qwen3.8-flash` and `MiniMax-M2.5`: both claims **not detected**.
  - `kimi-k2.5`: **could not be tested**; the positive control did not move it.
  - We had predicted that most would hold. We were wrong.
- **A hint for memory libraries**: In some models, choosing which past events to recall does more than supply information; it also affects what the model chooses today. Test again whenever you change models.
- **Limits**: One fictional character, one model per company, choices only. The failures mix three things we cannot separate: not succeeding, self-blame, and a precedent of giving up. In round 20, company and thinking mode are mixed together. None of this shows that the model "has emotions".
- **Status**: Round 19 [results](https://github.com/firefly1office/companion-affect-lab/blob/main/docs/round-19-results.md) and [preregistration](https://github.com/firefly1office/companion-affect-lab/blob/main/docs/round-19-preregistration.md), round 20 [results](https://github.com/firefly1office/companion-affect-lab/blob/main/docs/round-20-results.md) and [preregistration](https://github.com/firefly1office/companion-affect-lab/blob/main/docs/round-20-preregistration.md) (all in Chinese, with English summaries), the scripts and all raw answers are public, and one command per round recomputes them. For the three earlier rounds, see the [report on rounds 16–18](https://github.com/firefly1office/companion-affect-lab/blob/main/docs/round-16-18-memory-to-choice.md) (in Chinese).

## 2. Open problems

O3 has a first version and needs finishing. Nobody is working on the others. Take one on directly.

### O1　Colloquial Chinese queries: find the answer, and dare to say there is none

- **Take it on**: [#4](https://github.com/firefly1office/whale-memory/issues/4)
- **Current state**: On the four frozen held-out sets of the Chinese fact-recall evaluation ([report](docs/reports/pa-mem-bench-zh.md), Chinese), the two rankers with an anti-fabrication gate do this:
  - `literal` declines correctly 0.99 of the time, but recall (recall_any@5) is only 0.10;
  - `hybrid` declines correctly 0.95 of the time, but recall is only 0.28;
  - `bm25` reaches 0.88 recall, but never declines.

  In spot checks we saw filler words such as 来着 ("again?") and 哪天 ("which day") treated as content, and 每个月 and 每月 (two ways of saying "every month") failing to match, so the gate returned nothing.
- **Goal**: A ranker that does well on both recall and declining on the same held-out sets.
- **Start here**: `tools/eval-pa-mem-bench.mjs`. Say which data you use for development. Evaluate on the held-out sets once.

### O2　A Chinese end-to-end comparison

- **Take it on**: [#5](https://github.com/firefly1office/whale-memory/issues/5)
- **Current state**: The end-to-end numbers in the README are English only. A Chinese comparison under the same conditions has not been done.
- **Ready to start**: This was blocked on a suitable Chinese benchmark. [Liunian](https://github.com/zyssnhai/qi-liunian) now provides one (see O3). `tools/eval-e2e.mjs` currently reads only LongMemEval and LoCoMo, so it first needs a loader for Liunian.

### O3　A Chinese long-conversation benchmark with real timestamps

- **Take it on**: [#6](https://github.com/firefly1office/whale-memory/issues/6); [@zyssnhai](https://github.com/zyssnhai) has built a first version
- **Current state**: In some of the Chinese data we have used, most facts carry the same timestamp, so anything about order in time cannot be measured on it. LongMemEval-CN has no chat logs, so session recall cannot be measured on it.
- **Goal**: Fictional or suitably licensed Chinese multi-turn conversations with real timestamps, changes of mind, and questions that should be declined. Keep the dataset in your own repository; only the adapter comes here.
- **Progress**: [Liunian (栖 · 流年)](https://github.com/zyssnhai/qi-liunian) v1.0.0 is public (data CC BY 4.0, code MIT). It has four fictional stories running from 2025 to 2034: 1,000 conversations, 10,000 messages and 1,000 questions, 200 of which lack sufficient evidence on the day they are asked. Every message is timestamped, and some questions are asked again on different dates.
- **First comparison** ([author's report](https://github.com/zyssnhai/qi-liunian/blob/main/reports/README.md), Chinese): questions whose full evidence is found in the top five sessions are 528/800 for this library's ranking function `rankAll`, 543/800 for character-bigram BM25, and 515/800 for simply taking the five most recent sessions. On the 191 questions whose evidence goes back a year or more, the counts are 70, 83 and 0. **On this dataset our ranking is slightly below BM25.** We reran our library's ranking and got the same top five as published on all 1,000 questions; for the other two we only recomputed the scores from the published rankings. This measures the ranking function, not the finished `memory_search`.
- **After 0.46.0**: Chinese also gets a second score from single characters. Measured the same way, `rankAll` now finds 599/800, and 106/191 on the questions that go back a year or more. We looked at this dataset while making the change, so these are development numbers. They do not show that it beats character-bigram BM25 on other conversations.
- **Limits**: The conversations and labels were written and cross-checked by AI; no person has checked them question by question. The whole set is public, so it can serve as development data but not as a held-out set. Many questions come right after a decision, so taking the five most recent sessions already passes 42 of the 44 groups where the same question has different answers over time. That measure says little about whether a system understands a change of mind.
- **Still needed**: Bring the adapter into this repository (it currently lives in the Liunian repository), and have people review the change-of-mind and insufficient-evidence questions.

### O4　Questions that should be declined

- **Take it on**: [#7](https://github.com/firefly1office/whale-memory/issues/7)
- **Current state**: On the 15 abstention questions of the English end-to-end comparison, active search averaged 12.25 correct and BM25 with the top 10 sessions averaged 13.75 (4 runs each; [reproduction notes](docs/reports/e2e-qa-zh.md), Chinese). With this few questions, the gap is not yet stable.
- **Goal**: First find out whether the missed questions got too little material or material that misled the model, then propose a fix. Show the fix on held-out data.

### O5　Beyond 100,000 records: a rebuildable side index

- **Take it on**: [#8](https://github.com/firefly1office/whale-memory/issues/8)
- **Current state**: Every recall scans everything. Under 10,000 records a recall takes under a hundred milliseconds; at 100,000 this implementation is no longer suitable ([limits](docs/en/limits.md)). The library deliberately has no built-in index.
- **Goal**: A host-side example under `examples/` that builds an index (full-text or vector) as records are written and can rebuild it from the original records after it is deleted. Anything that is in the index but not in the records counts as a bug.

### O6　The desk: does a real model come back to its work the next day?

- **Take it on**: [#9](https://github.com/firefly1office/whale-memory/issues/9)
- **Current state**: whale-desk 0.2.x is accepted with synthetic identities, fictional works and a synthetic model. There is no evidence yet that a real model resumes work on its own the next day ([package notes](packages/desk/README.en.md)). The one-click setup package has not been tested on a real Mac.
- **Goal**: A cross-day experiment with a fictional character and a real model. On day one it leaves a piece of work unfinished; on day two it gets some free time. Does it come back, and how? Doing nothing is a legitimate outcome and must not be counted as failure.

### O7　Looking inside a model at how memories push choices

- **Take it on**: [#10](https://github.com/firefly1office/whale-memory/issues/10)
- **Current state**: P2 only sees the model's output. Anthropic's 2026 paper *Emotion Concepts and their Function in a Large Language Model* (arXiv:2604.07729) found representations of emotion concepts inside a model and showed that they influence behaviour.
- **Goal**: Either or both of:
  - reproduce P2 on more models. Four have been tried and only one showed it; why it shows in some and not in others is unknown. This needs a positive control that should change the choice without any reasoning;
  - read internal activations in an open model to see whether past events written into the context activate such representations, and what changes when a reappraisal is added.

## 3. Shown so far

All of these can be reproduced.

| Claim | Measured on | Source |
| --- | --- | --- |
| English end to end: compared with BM25 taking the top 10 full sessions, active search used 72.69% less answering input, with accuracy 0.71 points lower | 248 questions, 4 runs each | [Reproduction notes](docs/reports/e2e-qa-zh.md) (Chinese) |
| LoCoMo category 5 (questions to decline), end to end: 82.2% → 93.5%; categories 1–4 unchanged | 208 questions; 223 questions | [Reproduction notes](docs/reports/e2e-qa-zh.md) (Chinese) |
| LongMemEval held-out session recall: recall_all@5 is 0.877 for `search` and 0.859 for `bm25`; tied at @10 | 212 questions | [Report](docs/reports/longmemeval-zh.md) (Chinese) |
| Reading as of a date does not show notes written after that date; sealed records are skipped by default; imagined content is never treated as having happened | Tests | [Lighthouse test](tests/autobiographical-demo.test.mjs) · [Read rules](docs/contract-v1-zh.md) (Chinese) |
| (Research) State values computed by the host change the order in which past events are put in front of the model | 40/40 groups | [companion-affect-lab](https://github.com/firefly1office/companion-affect-lab) |
| (Research) Three unrelated failures written into memory make `deepseek-flash` choose the easy option more often: 0.38 → 0.72; this also shows on a new batch of memories of the same kind. Of four other companies' models, only `glm-5` showed it too. One fictional character, one kind of choice | 25 scenarios, each with 6 to 12 memory sets | [Round 19](https://github.com/firefly1office/companion-affect-lab/blob/main/docs/round-19-results.md) and [round 20](https://github.com/firefly1office/companion-affect-lab/blob/main/docs/round-20-results.md) results (Chinese, English summaries) |

## 4. Dead ends

We have tried these; save yourself the trip.

- **Writing a mood into the prompt to change how it talks**: A mood block in the prompt had no measurable effect on everyday tone (inconclusive). The rounds that added safety knowledge or laid out evidence for both sides were either voided or had an unresolved confound. Only one thing held: explicit instructions derived from mood change how long it talks. See the [evidence ledger](https://github.com/firefly1office/companion-affect-lab/blob/main/docs/evidence-ledger.md) item by item. Note that all of these measured expression; when choices are measured, a single line does push them in some models (P2).
- **Adding "it turned out the cause was outside" to take the weight off past failures**: It looked useful in round 18, but with new scenarios and memories it was not detected: only 0.01 away from adding a neutral note (P2). We also saw that all four kinds of later note we tried made the push somewhat smaller; we cannot yet tell why.
- **Hard rules to filter mislinked attachments**: The best rule on development data got worse on two sets that were not used to tune it (P1).
- **Looking for improvements on a near-perfect dataset**: A dataset whose baseline is already close to perfect cannot show an improvement. Before opening a sealed held-out set, check that the baseline leaves room.

## 5. Not here

- Jingjing's private records, changes to the host on her side, and her replies are not here. The lessons about method are public: [ask before building](docs/consent-before-building-zh.md) and [never speak to her as her owner](docs/no-impersonation-zh.md) (both Chinese).
- Sealed held-out sets are mentioned only to say they exist; their questions and answers are not published.
