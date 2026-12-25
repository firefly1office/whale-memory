import assert from 'node:assert/strict'
import test from 'node:test'
import { recall, reviseExperience, addExperience } from '../packages/core/lib/self-experience.js'
import { buildIndex } from '../packages/core/lib/hybrid-recall.js'
import { seedDevelopmentCorpus, queries } from '../tools/development-recall-fixture.mjs'
import { tmpDir, safeRemove } from './_safety.mjs'

function isolate(t) {
  const prev = process.env.THEN_LATER_TOKEN_CACHE_MAX
  const dir = tmpDir()
  t.after(() => {
    if (prev === undefined) delete process.env.THEN_LATER_TOKEN_CACHE_MAX
    else process.env.THEN_LATER_TOKEN_CACHE_MAX = prev
    safeRemove(dir)
  })
  return dir
}

test('cold and warm tokenization give identical hybrid and verified hits on every development query', t => {
  const dir = isolate(t)
  seedDevelopmentCorpus(dir)
  for (const ranker of ['hybrid','verified']) {
    process.env.THEN_LATER_TOKEN_CACHE_MAX = '0'
    const expected = queries.map(c => recall(dir, c.query, { ranker }))
    process.env.THEN_LATER_TOKEN_CACHE_MAX = '20000'
    for (const [i,c] of queries.entries()) assert.deepEqual(recall(dir,c.query,{ ranker }), expected[i])
  }
})

test('a later note immediately participates after the cache is warm', t => {
  const dir = isolate(t)
  process.env.THEN_LATER_TOKEN_CACHE_MAX = '2'
  const row = addExperience(dir, { text: '路边看到了柳树' })
  const find = () => recall(dir, '蓝莓布丁', { ranker: 'hybrid' })
  assert.deepEqual(find(), [])
  assert.deepEqual(find(), [])
  reviseExperience(dir, { id: row.id, thought: '蓝莓布丁' })
  const warm = find()
  assert.deepEqual(warm.map(r => r.id), [row.id])
  process.env.THEN_LATER_TOKEN_CACHE_MAX = '0'
  assert.deepEqual(find(), warm)
})

test('LRU hits refresh recency and disabling the cache discards previous tokens', t => {
  isolate(t)
  const lower = String.prototype.toLowerCase
  const segmented = []
  t.mock.method(String.prototype, 'toLowerCase', function() {
    if (String(this).startsWith('cacheprobe')) segmented.push(String(this))
    return lower.call(this)
  })
  const index = suffix => buildIndex(['cacheprobe' + suffix])
  process.env.THEN_LATER_TOKEN_CACHE_MAX = '0'
  buildIndex([])
  process.env.THEN_LATER_TOKEN_CACHE_MAX = '2'
  for (const s of ['a','b','a','c','b']) index(s)
  assert.deepEqual(segmented, ['cacheprobea','cacheprobeb','cacheprobec','cacheprobeb'])
  process.env.THEN_LATER_TOKEN_CACHE_MAX = '0'
  index('c')
  assert.equal(segmented.length, 5)
})
