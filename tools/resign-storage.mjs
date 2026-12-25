#!/usr/bin/env node
// 无损重签 memory.sqlite。实现搬进了 npm 包：packages/core/lib/ops/resign-storage.js，装了包就用 whale-memory resign-storage。
// 这里是仓库里的薄包装，老用法照旧，和 whale-memory resign-storage 一个样：
//   node tools/resign-storage.mjs <记忆目录> [--write]
import { main } from '../packages/core/lib/ops/resign-storage.js'
import { isMainModule } from './lib/is-main.mjs'

export * from '../packages/core/lib/ops/resign-storage.js'

if (isMainModule(import.meta.url)) await main(process.argv.slice(2))
