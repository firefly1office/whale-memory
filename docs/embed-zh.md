# 真向量接入（`ranker: 'embed'`）

让召回按语义相似度排序，而不只是按字面。向量由你提供：一个 `文本 → Float64Array` 的**同步**函数。仓库里带了一个本地 Ollama 适配器，把「异步取向量」和「同步查询」拆开，方便接上。

**默认关闭。** 不传 `ranker`，召回就是字面检索，不联网，不用任何向量。

## 什么时候用

- 用户用和记录不同的说法问起同一件事，字面检索对不上，你想靠向量补一层。
- 你愿意自己跑一个向量模型（例如本机 Ollama 的 bge-m3），或有别的能产出向量的来源。

如果你只想要「同义词」那一档的容错，试试 `ranker: 'hybrid'`（BM25 + 字符 n-gram + 小同义词表），不需要任何外部模型。

## 怎么用

`recall` 是同步 API，而取向量要走 HTTP（异步）。所以分两步：先**预热**，把文本的向量存进缓存文件；再用只查缓存的同步函数召回。

```js
import { selfExperience } from 'whale-memory-core'
// 适配器在仓库的 tools/ 下，不随 npm 包发布；复制过去或按相对路径引用
import { probe, warmEmbedCache, makeCachedEmbedder } from './tools/ollama-embed.mjs'

const dir = './memory'
const cache = './embed-cache.jsonl'

// 0. 本机先 ollama pull bge-m3；这里确认能拿到向量
const info = await probe()           // { available, model, dim, hasModel, reason? }
if (!info.available) throw new Error('向量模型不可用：' + info.reason)

// 1. 预热：每条经历的「正文」以及要查的问句
const rowText = (r) => [r.then.text, r.then.quote?.text, (r.later || []).map((l) => l.thought).filter(Boolean).join(' ')]
  .filter(Boolean).join(' ')
const query = '那本写守灯人的书'
await warmEmbedCache({
  texts: [...selfExperience.loadAll(dir).map(rowText), query],
  file: cache,
  dim: info.dim
})

// 2. 召回：同步函数，只查缓存
const emb = makeCachedEmbedder({ file: cache, dim: info.dim })
const hits = selfExperience.recall(dir, query, { ranker: 'embed', embed: emb.embed, embedKind: emb.kind })
// hits[0].embedKind === 'ollama:bge-m3'
```

要点：

- `embed` 和 `embedKind` 要一起给。`embedKind` 是模型名标签；不给的话，命中里会带桩的标签（见下）。
- 预热的文本必须和召回时要向量的文本**一致**：每条经历的向量文本是 `then.text`、`then.quote.text`、各条后记的 `thought`，用空格拼起来；查询用问句本身。如果你传了 `context`（上一轮问句），而这一轮问句里只有一个内容词，则向量文本是 `context + ' ' + query`，这个组合也要预热。
- 缓存里没有的文本，`embed` 抛 `EMBED_CACHE_MISS`。**不会悄悄退回桩**。新写入的经历、新的问句，都要先预热再召回。
- 召回前的**覆盖率门槛仍然是字面的**：`embed` 排序先要求问句与记录有足够的字面覆盖，通过门槛的才用向量排序。也就是说，向量决定谁排前面，不能让一条字面上完全对不上的记录进来。

## 桩和真向量

不注入 `embed` 时，`ranker: 'embed'` 用一个确定性的字符 n-gram 哈希桩，不联网。它**不是语义效果**，只是换了一种相似度，用来在没有模型时跑通流程。命中里的 `embedKind` 告诉你用的是哪个：

| 字段 | 桩 | 真向量 |
| --- | --- | --- |
| 命中的 `embedKind` | `stub:char-ngram-hash` | `ollama:bge-m3`（`'ollama:' + 模型名`） |
| 命中的 `embedScore` / `embedCover` | 有 | 有 |

在你的界面或日志里把 `embedKind` 带出来，就不会把桩当成语义效果。

另外，`ranker: 'hybrid'` 也能接收 `embed`：字面与原文核对都查空时，才用向量做一次语义补查；不注入就没有这一步。

## 适配器 `tools/ollama-embed.mjs`

零依赖，用 Node 内置 `fetch`（Node 18 以上）。服务地址默认 `http://127.0.0.1:11434`，模型默认 `bge-m3`，可用环境变量 `OLLAMA_URL`、`OLLAMA_EMBED_MODEL` 改。用的是 Ollama 的 `/api/embeddings` 接口。

命令行：

```bash
node tools/ollama-embed.mjs probe                                            # Ollama 在不在、模型有没有、维度多少
node tools/ollama-embed.mjs warm --texts=texts.json --cache=embed-cache.jsonl  # texts.json 是字符串数组
# 可选参数：--model=bge-m3  --url=http://127.0.0.1:11434  --dim=1024
```

函数：

| 函数 | 作用 |
| --- | --- |
| `probe({ url, model })` | 探活并真的取一条向量量出维度。返回 `{ available, model, dim, hasModel, models, reason? }`；拿不到就是 `available: false`、`dim: null` 加 `reason`，不抛错、不编维度 |
| `warmEmbedCache({ texts, file, url, model, dim })` | 批量预热，向量落进缓存文件。同文本只请求一次。返回 `{ requested, cached, written, total, model, dim }` |
| `embed(texts, { file, url, model, dim })` | 带内容哈希缓存的批量取向量（`warmEmbedCache` 的底层） |
| `makeCachedEmbedder({ file, model, dim })` | 返回 `{ embed, kind, model, dim, size, missing(text) }`；`embed` 是同步的，只查缓存 |
| `readCache(file)` / `writeCache(file, entries, opts)` | 直接读写缓存文件 |

`probe` 之后传 `dim`，之后预热回来的向量维度对不上会直接失败。

## 缓存与失败口径

- 缓存键是 `sha256(模型名 + '\n' + 文本)` 的前 32 位（内容哈希）：同一个文本、同一个模型永远同一个键，文本变了不会错配。值是向量（保留 6 位小数）。文件是 JSONL，每行一条，原子替换。
- **维度校验，失败即停。** 回来的向量长度对不上、同一批长短不一、缓存里维度混杂，都抛 `EMBED_DIM_MISMATCH`，并且一个字节都不写缓存。
- **向量必须有效。** NaN、Infinity、零向量抛 `EMBED_BAD_VECTOR`；出去的向量一律是单位长度（旧缓存里没归一化的，读取时归一化）。
- **取不到模型。** `probe` 返回 `available: false`；`warmEmbedCache` 抛 `EMBED_UNAVAILABLE`，不建缓存文件。
- **缓存文件坏了。** 坏行计数、好行照用（缓存不是真相来源，重新预热即可）。JSON 坏、`dim` 与向量长度不符、向量含 NaN，都算坏行。
- 这样设计的原因：cosine 遇到长短不一的向量会静默返回 0，把候选排到后面。宁可报错，也不让错维度的向量悄悄进排序。

## 隐私

缓存是**明文**的，和记忆正文放在一起：向量能反推出一些语义方向。不要放在别人能读的位置。

## 局限

- 向量是你自己的责任：模型选什么、中文效果怎样，要用你自己的数据评估。仓库里没有 bge-m3 用在 `recall` 上的效果结论，也不提供。
- 适配器没有并发写保护：多个进程同时预热，可能互相覆盖，最后写入的赢。
- 向量没有接进写路径：每次召回都要对所有候选的文本查一次缓存；记录正文变了要重新预热。
- 没有向量存储或索引：几万条时，把所有向量放内存里不划算。
- 上面说的都是 `recall`。`searchMemory` 另有一套自己存、自己清的向量，用法见 [README 的「查过去的对话」](../README.md#查过去的对话)，两边的文件不通用。
- 适配器只用了 Ollama 的老接口 `/api/embeddings`，没有适配新的 `/api/embed`。
- 如果你已有一个兼容 `/v1/embeddings` 的向量服务，分层召回走的是另一条路，见 [layered-recall-zh.md](layered-recall-zh.md) 与 [local-recall-zh.md](local-recall-zh.md)。
- 评测用的开关（`node tools/eval-v2.mjs --ranker=embed --embed-cache=<file>` 或 `--embed-live`）和当时的结果记录见 [reports/embed-zh.md](reports/embed-zh.md)。
