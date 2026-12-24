import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpDir, safeRemove } from './_safety.mjs'

const desk = fileURLToPath(new URL('../packages/desk/', import.meta.url))
const [major, minor] = process.versions.node.split('.').map(Number)
const deskTest = major > 22 || (major === 22 && minor >= 13) ? test : test.skip

deskTest('临时目录为链接时，演示只清掉自己创建的目录', (t) => {
  const root = tmpDir('whale-demo-')
  t.after(() => safeRemove(root))
  const real = path.join(root, 'real')
  const link = path.join(root, 'link')
  fs.mkdirSync(real)
  fs.mkdirSync(path.join(real, 'stage-a-keep'))
  fs.symlinkSync(real, link, 'junction')
  const out = execFileSync(process.execPath, [path.join(desk, 'examples/quickstart.mjs')], {
    encoding: 'utf8', env: { ...process.env, TEMP: link, TMP: link, TMPDIR: link },
  })
  assert.equal(JSON.parse(out).cleanup, 'temporary directory removed')
  assert.deepEqual(fs.readdirSync(real), ['stage-a-keep'])
})

test('我的空档在整分时隐藏秒，有秒时保留', () => {
  const lines = fs.readFileSync(path.join(desk, 'ui.mjs'), 'utf8').split(/\r?\n/)
  const helpers = lines.filter((line) => /^\s*const (shanghai|clockTime|display)=ms=>/.test(line))
  const display = new Function(helpers.join('\n') + '\nreturn display')()
  const start = Date.parse('2026-12-25T15:00:00+08:00')
  assert.equal(display(start), '2026-12-25 15:00')
  assert.equal(display(start + 32000), '2026-12-25 15:00:32')
})

deskTest('书桌包入口每个运行时导出都有对应类型声明', async () => {
  const api = await import('../packages/desk/api.mjs')
  const types = fs.readFileSync(path.join(desk, 'index.d.ts'), 'utf8')
  const declared = [...types.matchAll(/export declare (?:function|const) (\w+)/g)].map((m) => m[1])
  assert.deepEqual(declared.sort(), Object.keys(api).sort())
})
