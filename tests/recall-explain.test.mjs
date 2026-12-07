import test from 'node:test'
import { execFileSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpDir, safeRemove } from './_safety.mjs'
import { explainRecall } from '../packages/core/index.js'
import { recall } from '../packages/core/lib/self-experience.js'
import { queries, seedDevelopmentCorpus } from '../tools/development-recall-fixture.mjs'

test('trace observes the real ranker for every development query and never records recall', t => {
  const dir = tmpDir()
  t.after(() => safeRemove(dir))
  seedDevelopmentCorpus(dir)
  const snapshot = () => fs.readdirSync(dir).map(n => [n, fs.readFileSync(path.join(dir,n), 'hex')])
  const before = snapshot()
  for (const ranker of ['literal', 'hybrid']) {
    for (const { query } of queries) {
      const expected = recall(dir, query, { ranker })
      const actual = explainRecall(dir, query, { ranker, mark: true })
      assert.deepEqual(actual.hits, expected)
      assert.deepEqual(actual, explainRecall(dir, query, { ranker }))
      const { counts, visible } = actual.trace
      assert.equal(Object.values(counts).reduce((a,b) => a+b, 0) + expected.length, visible)
    }
  }
  assert.deepEqual(snapshot(), before)
  assert.throws(() => explainRecall(dir, '', { includeSealed: true }), /includeSealed/)
})

test('literal accounting names the gate and limit, CLI explain stays read-only', t => {
  const root = tmpDir()
  t.after(() => safeRemove(root))
  const dir = path.join(root, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(dir, { recursive: true })
  const rows = ['铜铃刺绣','铜铃刺绣','铜铃','松柏'].map((text,i) => ({
    id: 'row'+i, at: '2001-01-02T12:00:00Z', day: '2001-01-02', then: { text }, later: []
  }))
  fs.writeFileSync(path.join(dir,'self-experience.jsonl'), rows.map(r => JSON.stringify(r)).join('\n')+'\n')
  const { trace } = explainRecall(dir, '铜铃刺绣', { limit: 1 })
  assert.deepEqual(trace.counts, { noOverlap: 1, belowGate: 1, cutByLimit: 1 })
  assert.deepEqual(trace.nearMisses.map(m => m.reason), ['cut-by-limit','below-cover'])
  const missed = explainRecall(dir, '铜铃刺绣', { mode: 'loose', minOverlap: 2 }).trace.nearMisses
  assert.equal(missed[0].reason, 'below-overlap')
  const cli = fileURLToPath(new URL('../packages/core/bin/whale-memory.mjs', import.meta.url))
  const result = execFileSync(process.execPath, [cli,'recall','--data',root,'--query','铜铃刺绣','--limit','1','--mark','true','--explain','true'])
  assert.deepEqual(JSON.parse(result).trace, trace)
  assert.deepEqual(fs.readdirSync(dir), ['self-experience.jsonl'])
})
