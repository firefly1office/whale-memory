#!/usr/bin/env node
// 旧包名留的一层壳，由 tools/old-packages.mjs 生成。东西都在 then-later 里。
import { main } from 'then-later/serve'
import { isMainModule } from '../then-later.mjs'

export * from 'then-later/serve'

if (isMainModule(import.meta.url)) await main(process.argv.slice(2))
