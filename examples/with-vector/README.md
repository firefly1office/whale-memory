# 组合示例：别人找，它来讲

这个例子演示**责任分离**：

- 向量库（这里用本地字符对生成 64 维向量，不请求模型）负责「哪条可能相关」
- whale-memory 负责「这条经历当时怎么想、后来怎么改」

```sh
node examples/with-vector/host.mjs
```

真接的时候，把 `vector-store.mjs` 换成 pgvector / sqlite-vec / Chroma 都行，示例的 `search` 返回 `{ id, score }` 数组。`score` 只用于打印分数，按 `id` 取回经历。

完整说明见 [docs/archive/composition.md](../../docs/archive/composition.md)。