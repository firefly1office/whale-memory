#!/usr/bin/env node
// 跑 tests/ 下所有 *.test.mjs；新加测试文件不用再改 CI 列表
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { readEnv } from '../packages/core/lib/env.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const dir = path.join(root, 'tests')
const files = fs.readdirSync(dir).filter((f) => f.endsWith('.test.mjs')).sort().map((f) => path.join(dir, f))

if (!files.length) {
  console.error('tests/ 下没有 *.test.mjs')
  process.exit(1)
}

console.log('测试文件：' + files.map((f) => path.basename(f)).join(', '))
// 输出语言固定成中文：断言里的标签是中文；英文另有专门的测试显式传 --lang en
// 外面设过的旧名字（WHALE_*）先去掉：测试只清新名字，旧的还在的话会被认出来，跑到真的库里去
const env = { ...process.env }
for (const name of Object.keys(env)) if (/^WHALE_/i.test(name) && name !== 'WHALE_ZH_BASELINE_WRITE') delete env[name]
env.THEN_LATER_LANG = readEnv('LANG') || 'zh'
const res = spawnSync(process.execPath, ['--test', ...files], { stdio: 'inherit', env })
process.exit(res.status === null ? 1 : res.status)