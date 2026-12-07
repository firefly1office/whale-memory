#!/usr/bin/env node
// 体检（对某个记忆目录做七项检查）。实现搬进了 npm 包：packages/core/lib/ops/doctor.js，
// 装了包就用 whale-memory doctor <memory-dir>。这里是仓库里的薄包装，用法、输出、退出码都不变：
//   node tools/doctor.mjs <memory-dir> [--json]
//   node tools/doctor.mjs --data=<memory-dir> [--json]
//   WHALE_DATA_DIR=<memory-dir> node tools/doctor.mjs --json
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { main } from '../packages/core/lib/ops/doctor.js'

export * from '../packages/core/lib/ops/doctor.js'

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2))
}
