import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { memoryLayers, selfExperience } from '../packages/core/index.js'
import { readRecallLayers } from '../packages/core/lib/memory-layers.js'
import { tmpDir, safeRemove } from './_safety.mjs'

test('time-anchored reflections narrow the evidence window but factual questions keep their search', () => {
  const { resolveRecallLayer: scope } = memoryLayers
  assert.equal(scope('那时候我的心情怎么样？'), 'then')
  assert.equal(scope('刚录完第一段对白的时候，我心里是怎么想的？'), 'then')
  assert.equal(scope('回头看，我又怎么想？'), 'later')
  assert.equal(scope('那后来呢？', 'all', '最初听到这段对白，我有什么感受？'), 'later')
  assert.equal(scope('那时候呢？', 'all', '演出结束以后我心里是什么感受？'), 'then')
  assert.equal(scope('后来呢？', 'all', '录完是在谁家吃饭？'), 'all')
  assert.equal(scope('当时是谁拿走了录音机？'), 'all')
  assert.equal(scope('后来谁发现了录音机？'), 'all')
  assert.equal(scope('当时的心情和后来相比有变化吗？', 'reflective'), 'reflective')
  assert.equal(scope('刚回来时我很紧张，门口放着什么？'), 'all')
  assert.equal(scope('当时我觉得方便的那张表贴在哪里？'), 'all')
  assert.equal(scope('后来我喜欢的舞台布景是谁画的？'), 'all')
  assert.equal(scope('当时是谁觉得方便？'), 'all')
  assert.equal(scope('我当时担心的是谁？'), 'then')
  assert.equal(scope('我那时候的心情是什么？'), 'then')
  assert.equal(scope('我觉得那场演出怎么样？'), 'all')
  for (const explicit of ['working', 'episodic', 'then', 'later']) {
    assert.equal(scope('那时我怎么想？', explicit), explicit)
  }
})

test('original and revised feelings can be read separately without changing old layer labels', t => {
  const dir = tmpDir('whale-temporal-read-')
  t.after(() => safeRemove(dir))
  const event = { id: 'river', at: '2025-04-01T10:00:00Z', then: {
    text: '我录下一段环湖骑行的对白。' + '🚲'.repeat(180), scene: '湖边',
    thought: '声音太轻了。', feeling: ['疑惑', '紧张'], unfinished: '重听末尾'
  }, later: [{ at: '2025-05-03T10:00:00Z', thought: '后来发现旁白刚好。', feeling: ['安心'] }] }
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl'), JSON.stringify(event) + '\n')
  const read = (layer, options) => memoryLayers.readLayers(dir, { layer, ...options })
  const initial = read('then')[0]
  const revised = read('later')[0]
  assert.deepEqual(initial.fields.map(f => f.source), ['then.thought', 'then.feeling[0]', 'then.feeling[1]'])
  assert.deepEqual(revised.fields.map(f => f.source), ['later[0].thought', 'later[0].feeling[0]'])
  assert.ok(initial.fields.every(f => f.layer === 'then' && f.at === event.at))
  assert.ok(revised.fields.every(f => f.layer === 'later' && f.at === event.later[0].at))
  assert.ok(!Object.hasOwn(initial, 'background'))
  assert.ok(!Object.hasOwn(memoryLayers, 'readRecallLayers'))
  assert.deepEqual(read('reflective')[0].fields.map(f => f.layer), Array(5).fill('reflective'))
  assert.deepEqual(read('all')[0].fields.filter(f => f.layer === 'reflective'), read('reflective')[0].fields)
  assert.deepEqual(read('later', { asOf: '2025-04-10' }), [])
  assert.deepEqual(read('then', { asOf: '2025-04-10' })[0].fields, initial.fields)

  const candidates = readRecallLayers(dir, { layer: 'then' })
  assert.deepEqual(candidates[0].background.map(f => f.source), ['then.text', 'then.scene'])
  assert.equal([...candidates[0].background[0].text].length, 160)
  assert.deepEqual(candidates[0].fields, initial.fields)
  assert.deepEqual(readRecallLayers(dir, { layer: 'then', allows: () => false }), [])
  selfExperience.setSealed(dir, { id: event.id, sealed: true })
  assert.deepEqual(readRecallLayers(dir, { layer: 'later', asOf: '2025-06-01' }), [])
})
