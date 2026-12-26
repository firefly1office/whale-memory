import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpDir, safeRemove } from './_safety.mjs'
import { runDoctor } from '../packages/core/lib/ops/doctor.js'

for (const name of ['self-experience', 'later-events', 'recall-events', 'link-events', 'consolidate-events', 'audit', 'seal-events', 'tombstones']) {
  test(name + ' 半行要点名、提示保全原件，不写回、不显示正文', t => {
    const dir = tmpDir('doctor-tail-')
    t.after(() => safeRemove(dir))
    const file = path.join(dir, name + '.jsonl')
    const fragment = '{"id":"虚构海鸟'
    fs.writeFileSync(file, fragment)
    const bad = runDoctor(dir).checks.find(c => c.name === '坏行')
    assert.equal(bad.ok, false)
    assert.equal(bad.badLines[path.basename(file)], 1)
    assert.ok(bad.detail.includes(path.basename(file)))
    assert.match(bad.detail, /停写.*另存.*备份/)
    assert.doesNotMatch(bad.detail, /虚构海鸟/)
    assert.equal(fs.readFileSync(file, 'utf8'), fragment)
  })
}

test('向量末尾缺换行时提醒补算，不把可重算文件算成经历损坏', t => {
  const dir = tmpDir('doctor-vector-')
  t.after(() => safeRemove(dir))
  const file = path.join(dir, 'meaning-vectors.v1.jsonl')
  fs.writeFileSync(file, '{"vector":"虚构')
  const report = runDoctor(dir)
  assert.ok(report.ok)
  assert.match(report.notices.join(' '), /meaning-vectors\.v1\.jsonl.*补算/)
  assert.doesNotMatch(report.notices.join(' '), /虚构/)
  fs.writeFileSync(file, '{}\n')
  assert.deepEqual(runDoctor(dir).notices, [])
})
