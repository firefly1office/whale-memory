import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { exportArchive, importArchive } from '../packages/core/lib/archive.js'
import { addExperience, loadAll } from '../packages/core/lib/self-experience.js'
import { tmpDir, safeRemove } from './_safety.mjs'

function setup(t) {
  const base = tmpDir('import-links-')
  t.after(() => safeRemove(base))
  const dir = path.join(base, '原盘'), link = path.join(base, '入口')
  addExperience(dir, { text: '纸船' })
  const pack = exportArchive(dir, path.join(base, '包')).dir
  return { base, dir, link, pack }
}

test('覆盖恢复保留联接，原盘和入口仍是同一份', (t) => {
  const { dir, link, pack } = setup(t)
  fs.symlinkSync(dir, link, 'junction')
  addExperience(dir, { text: '雪桥' })
  const receipt = importArchive(pack, link, { force: true })
  assert.ok(fs.lstatSync(link).isSymbolicLink())
  assert.equal(fs.realpathSync(link), fs.realpathSync(dir))
  assert.equal(receipt.restoreTo, link)
  assert.equal(loadAll(receipt.backup).length, 2)
  assert.equal(loadAll(dir).length, 1)
  addExperience(link, { text: '青灯' })
  assert.deepEqual(loadAll(dir), loadAll(link))
})

for (const broken of [true, false]) test('导入前拒绝' + (broken ? '断开的联接' : '通向包内的联接'), (t) => {
  const { base, pack, link } = setup(t)
  fs.symlinkSync(broken ? path.join(base, '不在') : pack, link, 'junction')
  const mkdir = t.mock.method(fs, 'mkdirSync')
  assert.throws(() => importArchive(pack, link, { force: true }), (e) =>
    !e.message.includes(base) && /link|overlap/.test(e.message) && /联接|包含/.test(e.message))
  assert.equal(mkdir.mock.callCount(), 0)
  assert.ok(fs.lstatSync(link).isSymbolicLink())
})
