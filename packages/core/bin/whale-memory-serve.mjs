#!/usr/bin/env node
// 以前的文件名，留着给写了这个路径的配置和程序用。现在是旁边的 serve.mjs，这里不进 npm 包。
import { isMainModule } from '../../../tools/lib/is-main.mjs'
import { main } from './serve.mjs'
export * from './serve.mjs'

if (isMainModule(import.meta.url)) await main(process.argv.slice(2))
