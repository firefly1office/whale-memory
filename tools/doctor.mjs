#!/usr/bin/env node
// 体检（对某个记忆目录做八项检查）。实现搬进了 npm 包：packages/core/lib/ops/doctor.js，
// 装了包就用 then-later doctor <memory-dir>。这里是仓库里的薄包装，用法、输出、退出码都不变：
//   node tools/doctor.mjs <memory-dir> [--json]
//   node tools/doctor.mjs --data=<memory-dir> [--json]
//   THEN_LATER_DATA_DIR=<memory-dir> node tools/doctor.mjs --json
import { main } from '../packages/core/lib/ops/doctor.js'
import { isMainModule } from './lib/is-main.mjs'

export * from '../packages/core/lib/ops/doctor.js'

if (isMainModule(import.meta.url)) {
  main(process.argv.slice(2))
}
