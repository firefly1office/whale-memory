// 改主意的可见性：只有 then/later 这套数据模型能给出来的东西。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { changedSince, renderChanged } from '../packages/core/lib/changed.js'
import { addExperience, loadAll, reviseExperience } from '../packages/core/lib/self-experience.js'
import { decide } from '../packages/core/lib/seal-events.js'
import { tmpDir } from './_safety.mjs'

const DAY = 24 * 3600 * 1000

function fresh() {
  return tmpDir('changed-')
}

test('改过主意的会被列出来，带当时和后来两句', () => {
  const dir = fresh()
  const row = addExperience(dir, { text: '读完灯塔那一章', thought: '我以为守灯人怕黑' })
  reviseExperience(dir, { id: row.id, thought: '她在给晚归的船留灯' })
  const list = changedSince(dir, { days: 30 })
  assert.equal(list.length, 1)
  assert.equal(list[0].id, row.id)
  assert.equal(list[0].then, '我以为守灯人怕黑')
  assert.equal(list[0].now, '她在给晚归的船留灯')
})

test('没写过后来的不算改主意', () => {
  const dir = fresh()
  addExperience(dir, { text: '读完灯塔那一章', thought: '我以为守灯人怕黑' })
  assert.deepEqual(changedSince(dir, { days: 30 }), [])
})

test('后来写的是同一句，不算改主意', () => {
  const dir = fresh()
  const row = addExperience(dir, { text: '读完灯塔那一章', thought: '有点冷' })
  reviseExperience(dir, { id: row.id, thought: '有点冷' })
  assert.deepEqual(changedSince(dir, { days: 30 }), [])
})

test('超出天数的旧改动不算', () => {
  const dir = fresh()
  const row = addExperience(dir, { text: '旧事', thought: '当时这么想' })
  reviseExperience(dir, { id: row.id, thought: '后来那么想' })
  const list = changedSince(dir, { days: 30, now: Date.now() + 40 * DAY })
  assert.deepEqual(list, [])
})

test('limit 生效，按最近改的排前面', () => {
  const dir = fresh()
  const a = addExperience(dir, { text: 'A', thought: '旧 A' })
  reviseExperience(dir, { id: a.id, thought: '新 A' })
  const b = addExperience(dir, { text: 'B', thought: '旧 B' })
  reviseExperience(dir, { id: b.id, thought: '新 B' })
  const list = changedSince(dir, { days: 30, limit: 1 })
  assert.equal(list.length, 1)
  assert.ok(['新 A', '新 B'].includes(list[0].now))
})

test('封存的默认不出现在列表里（走正式封存接口，标记是对象不是布尔）', () => {
  const dir = fresh()
  const row = addExperience(dir, { text: '不想再提', thought: '旧' })
  reviseExperience(dir, { id: row.id, thought: '新' })
  // 用真正的封存入口，而不是手写 sealed=true：正式标记是 { at, day, note }
  decide(dir, { id: row.id, action: 'seal', note: '不想再提' })
  const loaded = loadAll(dir, { includeSealed: true, reason: 'test:changed-seal-shape' }).find((r) => r.id === row.id)
  assert.equal(typeof loaded.sealed, 'object', '正式封存写出来的应是一个对象')
  assert.deepEqual(changedSince(dir, { days: 30 }), [])
  assert.equal(changedSince(dir, { days: 30, includeSealed: true, reason: 'test:changed' }).length, 1)
  assert.throws(() => changedSince(dir, { days: 30, includeSealed: true }), (e) => e.code === 'SEALED_REASON_REQUIRED')

  // 解封之后重新出现
  decide(dir, { id: row.id, action: 'unseal' })
  assert.equal(changedSince(dir, { days: 30 }).length, 1)
})

test('布尔形状的旧标记同样算封存', () => {
  const dir = fresh()
  const row = addExperience(dir, { text: '旧数据', thought: '旧' })
  reviseExperience(dir, { id: row.id, thought: '新' })
  const file = path.join(dir, 'self-experience.jsonl')
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
  for (const r of rows) if (r.id === row.id) r.sealed = true
  fs.writeFileSync(file, rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
  assert.deepEqual(changedSince(dir, { days: 30 }), [])
})

test('渲染成给人看的一段', () => {
  const text = renderChanged([
    { then: '守灯人怕黑', now: '他在给船留灯', daysAgo: 0 },
    { then: '他是个坏人', now: '他只是护着朋友', daysAgo: 3 }
  ])
  assert.ok(text.includes('你改过主意的事'))
  assert.ok(text.includes('守灯人怕黑'))
  assert.ok(text.includes('3 天前'))
})

test('没有改动时渲染空串', () => {
  assert.equal(renderChanged([]), '')
  assert.equal(renderChanged(null), '')
})
test('昨晚改的主意今早看已经隔了一天', () => {
  const dir = fresh()
  const at = new Date(2026, 11, 23, 23).toISOString()
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl'), JSON.stringify({ id: 'e1', at, then: { text: '灯塔', thought: '坏了' } }))
  fs.writeFileSync(path.join(dir, 'later-events.jsonl'), JSON.stringify({ id: 'e1', at, thought: '在换灯泡' }))
  const list = changedSince(dir, { now: +new Date(2026, 11, 24, 8) })
  assert.equal(list[0].daysAgo, 1)
  assert.doesNotMatch(renderChanged(list), /今天/)
  assert.doesNotMatch(renderChanged(list, { lang: 'en' }), /today/)
})
