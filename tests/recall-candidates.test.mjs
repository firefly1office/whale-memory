import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { explainRecall, recallWithCandidates, renderHitsForContext, selfExperience as exp } from '../packages/core/index.js'
import { buildTools } from '../packages/core/bin/mcp.mjs'
import { tmpDir, safeRemove } from './_safety.mjs'

const row = (id, day, text) => ({ id, at: day + 'T12:00:00Z', day, weight: 'normal', then: { text, feeling: [] }, later: [] })
const publicRow = row('ordinary', '2000-06-11', '松柏树旁有一座灯塔')
const hidden = row('sealed-id', '1998-03-17', '铜铃刺绣')
const future = row('future-id', '2099-08-17', '铜铃刺绣')
const write = (dir, name, rows) => fs.writeFileSync(path.join(dir, name), rows.map(x => JSON.stringify(x)).join('\n') + '\n')

test('sealed and future matches cannot influence counts, candidate scores, or evidence', t => {
  const dir = tmpDir()
  t.after(() => safeRemove(dir))
  const opts = { asOf: '2002-01-01', mark: true }
  const inspect = query => [explainRecall(dir, query, opts), recallWithCandidates(dir, query, opts)]
  write(dir, 'self-experience.jsonl', [publicRow])
  const queries = ['铜铃刺绣', '铜铃松柏刺绣', '灯塔']
  const before = queries.map(inspect)
  write(dir, 'self-experience.jsonl', [publicRow, hidden, future])
  write(dir, 'seal-events.jsonl', [{ id: hidden.id, action: 'seal', at: '1999-01-01T12:00:00Z', day: '1999-01-01' }])
  assert.deepEqual(queries.map(inspect), before)
  assert.equal(before[0][1].candidates.length, 0)
  assert.equal(before[1][1].candidates.length, 1)
  assert.throws(() => recallWithCandidates(dir, '', { includeSealed: true }), /includeSealed/)
})

test('hits retain baseline sealed link stubs while excerpts, omitted and trace hide their identities', t => {
  const dir = tmpDir()
  t.after(() => safeRemove(dir))
  const visible = { ...publicRow, then: { ...publicRow.then, refs: [hidden.id] } }
  write(dir, 'self-experience.jsonl', [visible, hidden])
  exp.linkExperiences(dir, { from: visible.id, to: hidden.id, reason: '机密理由' })
  exp.setSealed(dir, { id: hidden.id })
  const query = '灯塔'
  const baseline = exp.recall(dir, query)
  // 0.43 起默认视图：指向封存那头的联想、出处整条去掉，不留占位
  assert.equal(baseline[0].links, undefined)
  assert.equal(baseline[0].refsInfo, undefined)
  const { hits, trace } = explainRecall(dir, query)
  assert.deepEqual(hits, baseline)
  const result = recallWithCandidates(dir, query, { mark: true })
  assert.deepEqual(result.hits, baseline)
  const opts = { query, excerptChars: 80, budgetChars: 8000 }
  const view = renderHitsForContext(hits, opts)
  assert.ok(!view.text.includes('一件你封存了的事'), '不写「有一条已封存」')
  const omitted = renderHitsForContext(hits, { ...opts, budgetChars: 0 })
  const tool = buildTools({ mem: dir, lang: 'zh' }).find(x => x.name === 'memory_recall')
  const rendered = tool.run({ query, candidates: true, excerptChars: 80 })
  for (const marker of [hidden.id, hidden.day, hidden.then.text, '机密理由']) {
    assert.ok(!JSON.stringify([trace, result.candidates, view, omitted, rendered]).includes(marker))
  }
  assert.deepEqual(exp.recall(dir, query), baseline)
})

test('candidate gate, ordering, cap, and MCP opt-in contract', t => {
  const dir = tmpDir()
  t.after(() => safeRemove(dir))
  const query = '铜铃松柏刺绣'
  const rows = ['z','a','b','c','d','e','f'].map(id => row(id, '2001-01-02', '林间松柏'))
  rows[0].day = '2002-01-02'
  rows[0].at = rows[0].day + 'T12:00:00Z'
  write(dir, 'self-experience.jsonl', rows)
  const { hits, candidates } = recallWithCandidates(dir, query, { k: 50 })
  assert.deepEqual(hits, [])
  assert.deepEqual(candidates.map(c => c.id), ['z','a','b','c','d'])
  for (const c of candidates) {
    assert.deepEqual(c.matched, ['松柏'])
    assert.equal(c.status, 'unconfirmed')
    assert.ok(c.evidence.length <= 2 && c.evidence.reduce((n,w) => n+w.text.length, 0) <= 240)
  }
  assert.equal(recallWithCandidates(dir, '松铜').candidates.length, 0)
  for (const lang of ['zh','en']) {
    const tool = buildTools({ mem: dir, lang }).find(x => x.name === 'memory_recall')
    const normal = tool.run({ query })
    assert.deepEqual(normal, tool.run({ query, candidates: false }))
    assert.deepEqual(Object.keys(normal), ['ok','items','note'])
    const { candidates: c, candidateNote, note, ...rest } = tool.run({ query, candidates: true })
    const { note: normalNote, ...normalRest } = normal
    assert.deepEqual(rest, normalRest)
    // 开了候选、只有候选没有正式命中时，note 换成「先核对候选原文」那句；其余字段跟不开候选时一样
    assert.notEqual(note, normalNote)
    assert.match(note, lang === 'en' ? /no confirmed matches/ : /没有确认匹配/)
    assert.deepEqual(c, candidates.slice(0,3))
    assert.match(candidateNote, /memory_read/)
  }
})

test('normalized overlap across punctuation falls back to a bounded original prefix', t => {
  const dir = tmpDir()
  t.after(() => safeRemove(dir))
  const text = '铜，铃 remember ' + '旁白'.repeat(150)
  write(dir, 'self-experience.jsonl', [row('bell', '2001-01-02', text)])
  const { candidates } = recallWithCandidates(dir, '铜铃 remember 玻璃围墙', { limit: 0 })
  assert.deepEqual(candidates[0].matched, ['铜铃'])
  assert.deepEqual(candidates[0].evidence, [{ offset: 0, end: 240, text: text.slice(0,240) }])
})
