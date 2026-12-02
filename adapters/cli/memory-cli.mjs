#!/usr/bin/env node
// 仓库里直接跑记忆 CLI 用的入口；实现在 packages/core/bin/memory-cli.mjs（npm 包里也带着它，装了包就用 whale-memory <命令>）
//   node adapters/cli/memory-cli.mjs <命令> [参数]，输出 JSON 到 stdout
// 实现是「一 import 就执行」的脚本（直接读 process.argv），所以这里只 import 它：参数、输出、退出码都和原来一样。
import '../../packages/core/bin/memory-cli.mjs'
