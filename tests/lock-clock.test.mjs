import test from 'node:test'
import assert from 'node:assert/strict'
import path from 'node:path'
import { withFileLock, LOCKED_MESSAGE } from '../packages/core/lib/file-lock.js'
import { arena, waitFor } from './_contend.mjs'

test('持锁进程还活着，等待者的时钟回拨也要按时返回可重试的错误', async (t) => {
  const { root, start } = arena(t)
  const lock = path.join(root, 'clock.lock')
  start(`
    import fs from 'node:fs'
    import { withFileLock } from './packages/core/lib/file-lock.js'
    withFileLock(process.argv[1], () => {
      fs.writeFileSync(process.argv[1] + '.ready', '')
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5000)
    })
  `, lock)
  waitFor(lock + '.ready')
  const now = Date.now
  const wait = Atomics.wait
  let polls = 0
  try {
    // 第一次等待时回拨，限定轮数，旧实现也能退出测试。
    Date.now = () => now() - (polls && polls <= 20 ? 3600000 : 0)
    Atomics.wait = (...args) => {
      polls++
      return wait(...args)
    }
    assert.throws(() => withFileLock(lock, () => assert.fail(), { timeoutMs: 25, pollMs: 5 }),
      { code: 'LOCK_TIMEOUT', message: LOCKED_MESSAGE })
    assert.ok(polls <= 20, '回拨后超过等锁预算')
  } finally {
    Date.now = now
    Atomics.wait = wait
  }
})
