#!/usr/bin/env node
// 仓库里直接跑 MCP 适配器用的入口；实现在 packages/core/bin/whale-memory-mcp.mjs（npm 包里也带着它）
//   node adapters/mcp/whale-memory-mcp.mjs --data <数据根目录> [--owner true] [--readonly true]
import { main } from '../../packages/core/bin/whale-memory-mcp.mjs'

await main(process.argv.slice(2))
