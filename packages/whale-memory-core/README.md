# whale-memory-core 改名叫 then-later 了

[English](#english)

新名字：[then-later](https://www.npmjs.com/package/then-later)。*then* 是当时的原话，*later* 是后来的看法。

**装着这个旧包的，什么都不用改。** 它跟着新版本一起发，里面只有一层壳，事情都由 then-later 做：

- 照旧 `import` 旧包名，拿到的就是 then-later 里的同一个东西。
- 旧命令 `whale-memory`、`whale-memory-mcp`、`whale-memory-serve`、`whale-demo`，还有 `npx whale-memory-core`，照样能跑。
- 以前设的 `WHALE_` 开头的环境变量照样认。
- 以前的记忆还在原来的地方，接着用。

想换成新名字，看[怎么换](https://github.com/firefly1office/then-later/blob/main/docs/renamed-zh.md)。刚开始用的，直接装 [then-later](https://www.npmjs.com/package/then-later)。

## English

`whale-memory-core` is now called [then-later](https://www.npmjs.com/package/then-later): *then* is what was said at the time, *later* is what came to mind afterwards.

**If you already have this package, there is nothing you need to change.** It is released together with every new version, and is only a thin layer: then-later does the work.

- Keep importing the old package name. You get the very same objects that then-later exports.
- The old commands `whale-memory`, `whale-memory-mcp`, `whale-memory-serve` and `whale-demo` still run, and so does `npx whale-memory-core`.
- Environment variables that start with `WHALE_` still count.
- Memories you already have stay where they are and stay in use.

To move to the new name, see [how to switch](https://github.com/firefly1office/then-later/blob/main/docs/en/renamed.md). If you are just starting, install [then-later](https://www.npmjs.com/package/then-later) instead.

MIT License
