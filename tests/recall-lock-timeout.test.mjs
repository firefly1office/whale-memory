import test from 'node:test'
import assert from 'node:assert/strict'
import { tmpDir, safeRemove } from './_safety.mjs'
import { addExperience, loadAll, markRecalled, recall } from '../packages/core/lib/self-experience.js'
import { LOCKED_MESSAGE, setWriteLockTimeout, withOuterWriteLock } from '../packages/core/lib/file-lock.js'

for (const direct of [false, true]) test((direct ? 'markRecalled' : 'recall(mark)') + ' 写锁超时按入口处理，重试只记一次', (t) => {
  const dir = tmpDir('then-mark-')
  const old = setWriteLockTimeout(0)
  t.after(() => { setWriteLockTimeout(old); safeRemove(dir) })
  const text = '虚构琥珀沙洲'
  const { id } = addExperience(dir, { text })
  const mark = () => direct ? markRecalled(dir, id) : recall(dir, text, { mark: true })
  withOuterWriteLock(dir, () => {
    if (direct) assert.throws(mark, { code: 'LOCK_TIMEOUT', message: LOCKED_MESSAGE })
    else assert.deepEqual(mark(), recall(dir, text))
    assert.equal(loadAll(dir)[0].recalls ?? 0, 0)
  })
  mark()
  assert.equal(loadAll(dir)[0].recalls, 1)
})
