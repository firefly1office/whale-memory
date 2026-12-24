#!/usr/bin/env node
// 一键备份。实现搬进了 npm 包：packages/core/lib/ops/backup.js，装了包就用 whale-memory backup。
// 这里是仓库里的薄包装，用法、输出、退出码都不变：
//   node tools/backup.mjs --data <数据根目录> --out <备份目录> [--keep 7]
import { main } from '../packages/core/lib/ops/backup.js'
import { isMainModule } from './lib/is-main.mjs'

export * from '../packages/core/lib/ops/backup.js'

const isMain = isMainModule(import.meta.url)
if (isMain) main(process.argv.slice(2))
