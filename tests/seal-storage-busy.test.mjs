import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { addExperience, loadAll, setSealed } from '../packages/core/lib/self-experience.js'
import { openDatabase, sqliteAvailable, writeSources, sourceVersions } from '../packages/core/lib/sqlite-store.js'
import { arena, waitFor } from './_contend.mjs'

test('另一进程短暂占用 SQLite 时，等到能核对封存历史再读', { skip: !sqliteAvailable() }, async (t) => {
  const { root, start } = arena(t)
  const dir = path.join(root, 'mem')
  const db = openDatabase(dir, { create: true })
  try { writeSources(db, sourceVersions(dir)) } finally { db.close() }
  const options = { backend: 'sqlite' }
  const { id } = addExperience(dir, { text: '虚构盐湖' }, options)
  assert.ok(setSealed(dir, { id }, options).ok)
  const open = addExperience(dir, { text: '虚构渡船' }, options)
  const child = start(`
    import fs from 'node:fs'
    import { waitFor } from './tests/_contend.mjs'
    import { openDatabase } from './packages/core/lib/sqlite-store.js'
    const dir = process.argv[1]
    const db = openDatabase(dir)
    db.exec('PRAGMA locking_mode=EXCLUSIVE; BEGIN EXCLUSIVE')
    fs.writeFileSync(dir + '.ready', '')
    waitFor(dir + '.query')
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 30)
    db.exec('ROLLBACK')
    db.close()
  `, dir)
  waitFor(dir + '.ready')
  assert.throws(() => loadAll(dir), (error) =>
    error.code === 'STORE_BUSY' && /try again/i.test(error.message) && /重试/.test(error.message) &&
    !error.message.includes(root) && !error.message.includes('虚构'))
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  const prepare = DatabaseSync.prototype.prepare
  try {
    // 从核对真正发起时算占用时间，避免把进程启动时间算进去。
    DatabaseSync.prototype.prepare = function (...args) {
      DatabaseSync.prototype.prepare = prepare
      fs.writeFileSync(dir + '.query', '')
      return prepare.apply(this, args)
    }
    assert.deepEqual(loadAll(dir).map((row) => row.id), [open.id])
  } finally {
    DatabaseSync.prototype.prepare = prepare
  }
  assert.equal((await once(child, 'exit'))[0], 0)
})
