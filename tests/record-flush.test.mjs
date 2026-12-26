import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpDir, safeRemove } from './_safety.mjs'
import { addExperience, loadAll } from '../packages/core/lib/self-experience.js'

test('经历返回前同步追加过的文件，同步失败不报成功', t => {
  const dir = tmpDir('record-flush-')
  t.after(() => safeRemove(dir))
  const first = addExperience(dir, { text: '虚构的星星' })
  const file = path.join(dir, 'self-experience.jsonl')
  const old = fs.readFileSync(file)
  const { fsyncSync } = fs
  fs.fsyncSync = fd => {
    if (fs.fstatSync(fd).ino === fs.statSync(file).ino && fs.statSync(file).size > old.length) throw new Error('同步失败')
    return fsyncSync(fd)
  }
  try { assert.throws(() => addExperience(dir, { text: '第二颗' })) } finally { fs.fsyncSync = fsyncSync }
  assert.ok(fs.readFileSync(file).subarray(0, old.length).equals(old))
  assert.equal(loadAll(dir)[0].id, first.id)
})

test('经历末行断在同步前，按提示只去掉确认未存成的半行', t => {
  const dir = tmpDir('record-torn-')
  t.after(() => safeRemove(dir))
  const file = path.join(dir, 'self-experience.jsonl')
  addExperience(dir, { text: '完整的星星' })
  const before = fs.readFileSync(file)
  const old = loadAll(dir)
  fs.appendFileSync(file, '{"id":"exp_cut","then":{"text":"虚构的秘密')
  assert.throws(() => loadAll(dir), e => e.code === 'EXPERIENCE_CORRUPT' && /末行.*备份.*last line/.test(e.message) && !e.message.includes(dir) && !e.message.includes('虚构'))
  const copy = fs.readFileSync(file)
  fs.writeFileSync(path.join(dir, 'saved'), copy)
  fs.truncateSync(file, copy.lastIndexOf(10) + 1)
  assert.deepEqual(fs.readFileSync(file), before)
  assert.deepEqual(loadAll(dir), old)
})
