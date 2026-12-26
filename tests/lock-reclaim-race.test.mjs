import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { withFileLock } from '../packages/core/lib/file-lock.js'
import { arena, waitFor } from './_contend.mjs'

test('两个进程回收同一把死锁，后到的不能搬走先到者的新锁', async (t) => {
  const { root, start } = arena(t)
  const lock = path.join(root, 'writer.lock')
  const code = `
    import fs from 'node:fs'
    import { waitFor } from './tests/_contend.mjs'
    import { withFileLock } from './packages/core/lib/file-lock.js'
    const [, lock, tag] = process.argv
    if (tag === 'next') waitFor(lock + '.go')
    withFileLock(lock, () => {
      fs.writeFileSync(lock + '.' + tag, '')
      waitFor(lock + '.stop')
    })
  `
  const first = start(code, lock, 'first')
  waitFor(lock + '.first')
  first.kill('SIGKILL')
  await once(first, 'exit')
  const next = start(code, lock, 'next')
  const kill = process.kill
  try {
    // 已查到旧 pid 退出，此时让另一位竞争者完成回收并进入。
    process.kill = (pid, signal) => {
      try { return kill(pid, signal) } catch (error) {
        process.kill = kill
        fs.writeFileSync(lock + '.go', '')
        waitFor(lock + '.next')
        throw error
      }
    }
    let entered = false
    assert.throws(() => withFileLock(lock, () => { entered = true }, { timeoutMs: 1000 }), { code: 'LOCK_TIMEOUT' })
    assert.equal(entered, false)
    assert.equal(JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'))).pid, next.pid)
  } finally {
    process.kill = kill
    fs.writeFileSync(lock + '.stop', '')
  }
  await once(next, 'exit')
  assert.equal(withFileLock(lock, () => 'ok'), 'ok')
})
