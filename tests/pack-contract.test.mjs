// 随 npm 包分发的契约（packages/core/contract-v1-zh.md）是 docs/contract-v1-zh.md 改写链接后的版本：
// 包里带着的 schema 指包内路径，其余仓库文件指 GitHub 绝对地址。这里核三件事：
// 已提交的那份与 prepack 生成的一致；除链接目标外逐字不变；每条链接都指得到东西。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { safeRemove, tmpDir } from './_safety.mjs'
import { fileURLToPath } from 'node:url'
import { packContractText, readPackedContract } from '../packages/core/prepack.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const pkgDir = path.join(root, 'packages/core')
const docText = fs.readFileSync(path.join(root, 'docs/contract-v1-zh.md'), 'utf8')
const packed = fs.readFileSync(path.join(pkgDir, 'contract-v1-zh.md'), 'utf8')
const BLOB = 'https://github.com/firefly1office/then-later/blob/main/'
const targets = (t) => [...t.matchAll(/\]\(([^)\s]+)\)/g)].map((m) => m[1])

test('已提交的包内契约与 prepack 生成的一致（改了 docs/contract-v1-zh.md 要跑 node packages/core/prepack.mjs）', () => {
  assert.equal(packed, readPackedContract())
})

test('除链接目标外，包内契约与 docs 原件逐字相同', () => {
  const strip = (t) => t.replace(/\]\([^)\s]+\)/g, '](·)')
  assert.equal(strip(packed), strip(docText))
  assert.equal(targets(packed).length, targets(docText).length)
})

test('包内契约的每条链接都指得到东西', () => {
  const files = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8')).files
  let checked = 0
  for (const t of targets(packed)) {
    const file = t.split('#')[0]
    if (t.startsWith(BLOB)) {
      assert.ok(fs.existsSync(path.join(root, file.slice(BLOB.length))), `仓库里没有：${t}`)
    } else if (/^[a-z][a-z0-9+.-]*:/i.test(t) || t.startsWith('#')) {
      continue
    } else {
      const rel = path.posix.normalize(file)
      assert.ok(!rel.startsWith('../'), `包内链接跑出包外：${t}`)
      assert.ok(files.some((f) => rel === f || rel.startsWith(f + '/')), `链接目标不在 package.json 的 files 里：${t}`)
      assert.ok(fs.existsSync(path.join(pkgDir, rel)), `包里没有：${t}`)
    }
    checked++
  }
  assert.ok(checked >= 9, `只核到 ${checked} 条链接`)
})

test('包内 README 的相对链接不跑出包外（装进 node_modules 后 ../../ 指不到仓库）', () => {
  const readme = fs.readFileSync(path.join(pkgDir, 'README.md'), 'utf8').replace(/```[\s\S]*?```/g, '')
  const escaping = targets(readme).filter((t) => !/^[a-z][a-z0-9+.-]*:/i.test(t) && !t.startsWith('#') && path.posix.normalize(t.split('#')[0]).startsWith('../'))
  assert.deepEqual(escaping, [])
})

test('改写规则：schema 指包内，其余指 GitHub，锚点保留，外部链接不动', () => {
  assert.equal(packContractText('[a](../schemas/record.v1.json)'), '[a](./schemas/record.v1.json)')
  assert.equal(packContractText('[a](erase-audit-zh.md#x)'), `[a](${BLOB}docs/erase-audit-zh.md#x)`)
  assert.equal(packContractText('[a](https://example.com/x)'), '[a](https://example.com/x)')
  assert.equal(packContractText('[a](#sec)'), '[a](#sec)')
  assert.throws(() => packContractText('[a](../../outside.md)'), /仓库外/)
})

test('通过目录联接执行 prepack，空包中实际生成契约和 schema', (t) => {
  const dir = tmpDir('whale-prepack-')
  t.after(() => safeRemove(dir))
  const copy = path.join(dir, 'repo')
  const link = path.join(dir, 'link')
  for (const file of ['packages/core/prepack.mjs', 'docs/contract-v1-zh.md', 'schemas/record.v1.json', 'docs/tutorial.md', 'docs/en/tutorial.md']) {
    fs.mkdirSync(path.dirname(path.join(copy, file)), { recursive: true })
    fs.copyFileSync(path.join(root, file), path.join(copy, file))
  }
  try { fs.symlinkSync(copy, link, 'junction') } catch (e) {
    if (['EPERM', 'EACCES', 'ENOSYS', 'ENOTSUP'].includes(e.code)) return t.skip('当前系统不能建立目录联接')
    throw e
  }
  const pkg = path.join(copy, 'packages/core')
  const r = spawnSync(process.execPath, [path.join(link, 'packages/core/prepack.mjs')], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.equal(fs.readFileSync(path.join(pkg, 'contract-v1-zh.md'), 'utf8'), packed)
  assert.deepEqual(fs.readFileSync(path.join(pkg, 'schemas/record.v1.json')), fs.readFileSync(path.join(root, 'schemas/record.v1.json')))
})
