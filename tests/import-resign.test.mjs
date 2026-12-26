import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpDir, safeRemove } from './_safety.mjs'
import { exportArchive, importArchive } from '../packages/core/lib/archive.js'
import { addExperience, loadAll } from '../packages/core/lib/self-experience.js'
import { sqliteAvailable, openDatabase, writeSources, sourceVersions } from '../packages/core/lib/sqlite-store.js'
import { resignStorage } from '../packages/core/lib/ops/resign-storage.js'

function setup(t) {
  const root = tmpDir('import-resign-')
  t.after(() => safeRemove(root))
  return { root, from: path.join(root, '原库'), target: path.join(root, '新库') }
}

test('文件后端的回执没有变化', (t) => {
  const { root, from, target } = setup(t)
  addExperience(from, { text: '绿帆' })
  const pack = exportArchive(from, root)
  assert.equal(JSON.stringify(importArchive(pack.dir, target)), JSON.stringify({
    ok: true, files: pack.files, restoreTo: target, backup: '', counts: { experiences: 1 },
    skippedTombstoned: 0, skippedOrphanEvents: 0, purged: {}, removedIds: [], recovered: false, recoveredFrom: ''
  }))
})

test('能直接读的 SQLite 空库不用重签', { skip: !sqliteAvailable() }, (t) => {
  const { root, from, target } = setup(t)
  const db = openDatabase(from, { create: true })
  try { writeSources(db, sourceVersions(from)) } finally { db.close() }
  const result = importArchive(exportArchive(from, root).dir, target)
  assert.deepEqual(loadAll(target, { backend: 'sqlite' }), [])
  assert.ok(!('needsResign' in result) && !('warning' in result))
})

for (const edited of [false, true]) test('SQLite 导入回执提醒重签，清单改过=' + edited, { skip: !sqliteAvailable() }, (t) => {
  const { root, from, target } = setup(t)
  addExperience(from, { text: '绿帆' })
  const tool = fileURLToPath(new URL('../tools/migrate-storage.mjs', import.meta.url))
  const r = spawnSync(process.execPath, [tool, from, '--write'], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stdout + r.stderr)
  const pack = exportArchive(from, root)
  if (edited) fs.appendFileSync(path.join(pack.dir, 'manifest.json'), ' ')
  const result = importArchive(pack.dir, target, { force: edited })
  assert.throws(() => loadAll(target, { backend: 'sqlite' }), { code: 'STORAGE_STALE' })
  assert.equal(result.needsResign, true)
  assert.match(result.warning, /重签.*then-later resign-storage <new-memory-dir> --write/)
  if (edited) assert.match(result.warning, /清单对不上/)
  assert.ok(!result.warning.includes(root) && !result.warning.includes('绿帆'))
  resignStorage(target, { write: true })
  assert.equal(loadAll(target, { backend: 'sqlite' }).length, 1)
})
