#!/usr/bin/env node
// 旧包名留的一层壳，由 tools/old-packages.mjs 生成。东西都在 then-later 里。
import path from 'node:path'
import { createRequire } from 'node:module'
import { pathToFileURL } from 'node:url'

const require = createRequire(import.meta.url)
let entry
try {
  entry = require.resolve('then-later')   // core 的包入口 index.js，就在包根目录
} catch {
  process.stderr.write('then-later-mcp: 找不到依赖 then-later，请重新安装。(dependency then-later is missing; reinstall)\n')
  process.exit(2)
}
const { main } = await import(pathToFileURL(path.join(path.dirname(entry), 'bin', 'mcp.mjs')).href)
await main(process.argv.slice(2))
