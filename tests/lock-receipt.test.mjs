import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { addExperience, reviseExperience, loadAll } from '../packages/core/lib/self-experience.js'
import { LOCKED_MESSAGE, setWriteLockTimeout } from '../packages/core/lib/file-lock.js'
import { writeFailure } from '../packages/core/lib/write-receipt.js'
import { arena, waitFor } from './_contend.mjs'

test('后记拿不到写锁时，回执保留重试提示，不含路径和正文', async (t) => {
  const { root, start } = arena(t)
  const dir = path.join(root, 'mem')
  const text = '虚构琥珀沙洲'
  const { id } = addExperience(dir, { text })
  const child = start(`
    import fs from 'node:fs'
    import { waitFor } from './tests/_contend.mjs'
    import { withWriteLock } from './packages/core/lib/file-lock.js'
    const dir = process.argv[1]
    withWriteLock(dir, () => {
      fs.writeFileSync(dir + '.ready', '')
      waitFor(dir + '.go')
    })
  `, dir)
  waitFor(dir + '.ready')
  const old = setWriteLockTimeout(0)
  const later = () => reviseExperience(dir, { id, thought: text })
  try {
    const busy = { code: 'LOCK_TIMEOUT', message: LOCKED_MESSAGE }
    const receipt = { ok: false, code: busy.code, error: busy.message }
    assert.deepEqual(later(), receipt)
    assert.deepEqual(writeFailure({ code: busy.code, message: dir + text }), receipt)
    assert.equal(loadAll(dir)[0].later.length, 0)
  } finally {
    setWriteLockTimeout(old)
    fs.writeFileSync(dir + '.go', '')
  }
  assert.equal((await once(child, 'exit'))[0], 0)
  assert.ok(later().ok)
  assert.equal(loadAll(dir)[0].later.length, 1)
})

test('SQLite 忙时只给双语重试提示，不照抄底层错误', () => {
  const result = writeFailure({ code: 'STORE_BUSY', message: '虚构白帆' })
  assert.equal(result.code, 'STORE_BUSY')
  assert.match(result.error, /try again/i)
  assert.match(result.error, /重试/)
  assert.ok(!result.error.includes('虚构白帆'))
})
