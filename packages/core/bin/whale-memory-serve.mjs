#!/usr/bin/env node
// 以前的文件名，留着给写了这个路径的配置和程序用。现在是旁边的 serve.mjs，这里不进 npm 包。
import fs from 'node:fs'
import { fileURLToPath } from 'node:url'
import { main } from './serve.mjs'
export * from './serve.mjs'

let direct = false // 是不是 node 直接跑的这个文件，不是被别处 import 的
try { direct = fs.realpathSync(process.argv[1]) === fs.realpathSync(fileURLToPath(import.meta.url)) } catch { }
if (direct) await main(process.argv.slice(2))
