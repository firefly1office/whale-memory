import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { backup } from '../packages/core/lib/ops/backup.js'
import { exportArchive, verifyArchive } from '../packages/core/lib/archive.js'
import { openDatabase, readSnapshot, sourceVersions, sqliteAvailable, writeSources } from '../packages/core/lib/sqlite-store.js'
import { addExperience } from '../packages/core/lib/self-experience.js'
import { LOCKED_MESSAGE, setWriteLockTimeout, withOuterWriteLock, outerWriteLockPath } from '../packages/core/lib/file-lock.js'
import { arena, waitFor } from './_contend.mjs'

test('墓碑已写、正文还在时不能打包轮换，撤回完成后重试', async (t) => {
  const { root, start } = arena(t)
  const data = path.join(root, 'data')
  const dir = path.join(data, 'plugin-data', 'biomimetic-memory')
  const make = () => backup({ data, out: path.join(root, 'out'), keep: 1 })
  const { id } = addExperience(dir, { text: '虚构青瓦码头' })
  const first = make()
  const child = start(`
    import fs from 'node:fs'
    import { waitFor } from './tests/_contend.mjs'
    import { internals, eraseExperience } from './packages/core/lib/erase.js'
    const [, dir, id] = process.argv
    internals.beforeDelete = () => {
      fs.writeFileSync(dir + '.pause', '')
      waitFor(dir + '.go')
    }
    if (!eraseExperience(dir, { id, actor: 'self', reason: '测试' }).ok) process.exitCode = 1
  `, dir, id)
  waitFor(dir + '.pause')
  const old = setWriteLockTimeout(0)
  try {
    assert.throws(make, { code: 'LOCK_TIMEOUT', message: LOCKED_MESSAGE })
    verifyArchive(first.dir)
  } finally {
    setWriteLockTimeout(old)
    fs.writeFileSync(dir + '.go', '')
  }
  assert.equal((await once(child, 'exit'))[0], 0)
  const last = make()
  assert.deepEqual(last.removed, [path.basename(first.dir)])
  verifyArchive(last.dir)
  assert.equal(fs.readFileSync(path.join(last.dir, 'self-experience.jsonl'), 'utf8'), '')
})

test('双写刚追加完 JSONL，备份不能拿旧的 SQLite 来配', { skip: !sqliteAvailable() }, async (t) => {
  const { root, start } = arena(t)
  const data = path.join(root, 'data')
  const dir = path.join(data, 'plugin-data', 'biomimetic-memory')
  const db = openDatabase(dir, { create: true })
  try { writeSources(db, sourceVersions(dir)) } finally { db.close() }
  const make = () => backup({ data, out: path.join(root, 'out'), keep: 1 })
  const child = start(`
    import fs from 'node:fs'
    import { waitFor } from './tests/_contend.mjs'
    import { addExperience } from './packages/core/lib/self-experience.js'
    const dir = process.argv[1]
    const write = fs.writeFileSync
    fs.writeFileSync = (fd, data, ...rest) => {
      const result = write(fd, data, ...rest)
      if (typeof fd === 'number' && String(data).includes('虚构白帆')) {
        fs.writeFileSync = write
        write(dir + '.pause', '')
        waitFor(dir + '.go')
      }
      return result
    }
    addExperience(dir, { text: '虚构白帆' }, { backend: 'sqlite' })
  `, dir)
  waitFor(dir + '.pause')
  const old = setWriteLockTimeout(0)
  try {
    assert.throws(make, { code: 'LOCK_TIMEOUT', message: LOCKED_MESSAGE })
  } finally {
    setWriteLockTimeout(old)
    fs.writeFileSync(dir + '.go', '')
  }
  assert.equal((await once(child, 'exit'))[0], 0)
  const last = make()
  verifyArchive(last.dir)
  const row = JSON.parse(fs.readFileSync(path.join(last.dir, 'self-experience.jsonl'), 'utf8'))
  assert.deepEqual(readSnapshot(last.dir, { checkFresh: false }).records.rows, [row])
})

test('已有自己的外锁可以导出，空闲只读源也不必建锁', t => {
  const { root } = arena(t)
  const dir = path.join(root, 'mem')
  addExperience(dir, { text: '虚构的纸船' })
  const old = setWriteLockTimeout(0)
  try {
    withOuterWriteLock(dir, () => {
      verifyArchive(exportArchive(dir, root, { name: 'owned' }).dir)
      assert.ok(fs.existsSync(outerWriteLockPath(dir)))
    })
  } finally { setWriteLockTimeout(old) }
  const mkdir = fs.mkdirSync
  fs.mkdirSync = (file, ...args) => {
    if (file === outerWriteLockPath(dir)) throw Object.assign(Error('只读'), { code: 'EROFS' })
    return mkdir(file, ...args)
  }
  try { verifyArchive(exportArchive(dir, root, { name: 'readonly' }).dir) }
  finally { fs.mkdirSync = mkdir }
})
