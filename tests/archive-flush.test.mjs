import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpDir, safeRemove } from './_safety.mjs'
import { addExperience, loadAll, setSealed } from '../packages/core/lib/self-experience.js'
import { backup } from '../packages/core/lib/ops/backup.js'
import { exportArchive, importArchive, verifyArchive } from '../packages/core/lib/archive.js'

// 只保留最后一次同步的内容，未同步的新文件留下前半截。
function interrupt(run, boundary) {
  const saved = new Set()
  const { fsyncSync, renameSync, rmSync } = fs
  const ino = fd => fs.fstatSync(fd, { bigint: true }).ino
  let hit = false
  function cut(dir) {
    hit = true
    for (const name of fs.readdirSync(dir)) {
      const file = path.join(dir, name)
      const stat = fs.statSync(file, { bigint: true })
      if (stat.isFile() && !saved.has(stat.ino)) fs.truncateSync(file, Number(stat.size / 2n))
    }
  }
  fs.fsyncSync = fd => { fsyncSync(fd); saved.add(ino(fd)) }
  fs.renameSync = (from, to) => {
    if (String(from).includes('.import-stage-')) cut(from)
    return renameSync(from, to)
  }
  fs.rmSync = (file, options) => {
    if (boundary && file === boundary) {
      const base = path.dirname(file)
      const next = fs.readdirSync(base).find(name => path.join(base, name) !== file)
      cut(path.join(base, next))
    }
    return rmSync(file, options)
  }
  try { return run() } finally {
    Object.assign(fs, { fsyncSync, renameSync, rmSync })
    assert.ok(hit)
  }
}

function fixture(t) {
  const root = tmpDir('archive-flush-')
  t.after(() => safeRemove(root))
  const data = path.join(root, 'data')
  const dir = path.join(data, 'plugin-data', 'biomimetic-memory')
  const a = addExperience(dir, { text: '虚构的云朵' })
  return { dir, a, data, out: path.join(root, 'out') }
}

test('轮换删旧包之前，新包和清单已经同步', t => {
  const { dir, data, out } = fixture(t)
  const old = exportArchive(dir, out, { name: 'memory-backup-2025-02-02T10-00-00-000Z' })
  const next = interrupt(() => backup({ data, out, keep: 1 }), old.dir)
  assert.equal(verifyArchive(next.dir).counts.experiences, 1)
})

for (const force of [false, true]) {
  test('安装前同步拷来的经历和合并后的封存日志，覆盖=' + force, t => {
    const { dir, a, out } = fixture(t)
    const pack = exportArchive(dir, out)
    const target = force ? dir : dir + '-empty'
    if (force) setSealed(dir, { id: a.id })
    interrupt(() => importArchive(pack.dir, target, { force }))
    assert.equal(loadAll(target, { includeSealed: true, reason: '核对' })[0].then.text, a.then.text)
    assert.equal(loadAll(target).length, force ? 0 : 1)
  })
}
