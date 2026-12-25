#!/usr/bin/env node
// then-later-mcp：then-later 的 MCP 服务，换一个 MCP 客户端习惯的包名。
// 这里不做任何事，参数原样交给 core（--data、--http、--owner、--readonly、--profile……）。
// core 的 exports 没有登记 bin 文件，所以先找到 core 的包目录，再按文件路径加载它的 MCP 入口。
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
