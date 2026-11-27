#!/usr/bin/env node
// 一键备份。实现搬进了 npm 包：packages/core/lib/ops/backup.js，装了包就用 whale-memory backup。
// 这里是仓库里的薄包装，用法、输出、退出码都不变：
//   node tools/backup.mjs --data <数据根目录> --out <备份目录> [--keep 7]
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { main } from '../packages/core/lib/ops/backup.js'

export * from '../packages/core/lib/ops/backup.js'

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) main(process.argv.slice(2))
