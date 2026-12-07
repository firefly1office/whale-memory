// 版本号只在发版时改一次，几个地方要一起改：packages/core、packages/mcp（packages/mcp 自己的测试管它和 core 对齐），
// 还有仓库根目录的 package.json 和 CHANGELOG 里最新一个已发布版本的标题。根目录那个曾经停在 0.28.2 好几个版本没人发现，
// 所以在这里钉住：谁发版时漏改了，测试就红。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const readJson = (rel) => JSON.parse(fs.readFileSync(path.join(root, rel), 'utf8'))

test('仓库根目录的版本号跟 core 一致', () => {
  assert.equal(readJson('package.json').version, readJson('packages/core/package.json').version)
})

test('CHANGELOG 里最新一个已发布版本的标题就是 core 现在的版本号', () => {
  const text = fs.readFileSync(path.join(root, 'CHANGELOG.md'), 'utf8')
  // [Unreleased] 不算；取第一个带版本号的二级标题
  const m = /^## \[([0-9]+[.][0-9]+[.][0-9]+)\]/m.exec(text)
  assert.ok(m, 'CHANGELOG 里应该至少有一个已发布版本的标题')
  assert.equal(m[1], readJson('packages/core/package.json').version)
})
