#!/usr/bin/env node
// 恢复演练。实现搬进了 npm 包：packages/core/lib/ops/restore-check.js，装了包就用 whale-memory restore-check。
// 这里是仓库里的薄包装，用法、输出、退出码都不变：
//   node tools/restore-check.mjs --from <备份包目录> [--data <原数据根目录>]
// 退出码：0 可恢复且一致；1 不可恢复；2 可恢复但与原数据有差异
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { main } from '../packages/core/lib/ops/restore-check.js'

export * from '../packages/core/lib/ops/restore-check.js'

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) main(process.argv.slice(2))
