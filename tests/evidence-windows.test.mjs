import test from 'node:test'
import assert from 'node:assert/strict'
import { renderTwoPart } from '../packages/core/lib/self-experience.js'
import { evidenceWindows, renderHitsForContext } from '../packages/core/index.js'
import { buildTools } from '../packages/core/bin/whale-memory-mcp.mjs'
import { surface } from '../packages/core/lib/injection.js'
import { addExperience } from '../packages/core/lib/self-experience.js'
import { tmpDir, safeRemove } from './_safety.mjs'

const now = new Date('2020-10-01T00:00:00Z')
const text = '头'.repeat(400) + '深海灯塔' + '尾'.repeat(200)
const entry = { id: 'visible', at: now.toISOString(), day: '2020-10-01', then: { text, quote: { text } } }

test('windows merge overlaps, prefer a late phrase, and index the original', () => {
  const original = '灯塔' + text
  const result = evidenceWindows(original, '深海灯塔', ['灯塔','深海'], 80)
  assert.equal(result.excerptChars, 80)
  assert.ok(result.matchedWindowChars > 80)
  assert.equal(result.windows.length, 1)
  const [w] = result.windows
  assert.ok(w.text.includes('深海灯塔'))
  assert.equal(w.text, original.slice(w.offset, w.end))
  assert.equal(evidenceWindows('灯塔深海', '', ['深海','灯塔'], 20).windows.length, 1)
  assert.deepEqual(evidenceWindows(text, '果园', [], 80).windows, [])
  assert.deepEqual(evidenceWindows(text, '灯塔', [], 0).windows, [])
})

test('partial originals and quotes disclose omissions in both languages', () => {
  for (const lang of ['zh','en']) {
    const full = renderTwoPart(entry, { lang, now })
    const short = renderTwoPart(entry, { lang, now, excerpt: { query: '深海', maxChars: 80 } })
    assert.ok(!short.includes(text))
    assert.ok(short.includes('深海灯塔'))
    assert.match(short.split('\n').at(-1), /这是节选|This is an excerpt/)
    assert.equal(full, renderTwoPart(entry, { now, lang, excerpt: { query: '', maxChars: text.length } }))
    assert.ok(renderTwoPart(entry, { lang, now, excerpt: { query: '果园', maxChars: 80 } }).includes(text.slice(0,80)))
  }
})

test('budget counts headers and separators, shrinks windows and skips sealed rows silently', () => {
  const opts = { now, query: '灯塔', excerptChars: 100, budgetChars: 8000 }
  const sealed = { ...entry, sealed: true, id: 'secret' }
  const fit = budgetChars => renderHitsForContext([sealed, entry], { ...opts, budgetChars })
  const full = fit(8000)
  assert.deepEqual(fit(full.text.length), full)
  const less = fit(full.text.length - 1)
  assert.ok(less.text.length < full.text.length)
  assert.deepEqual(less.included, ['visible'])
  assert.ok(less.text.includes('[id: visible]'))
  assert.deepEqual(fit(0), { text: '', included: [], omitted: [{ id: 'visible', reason: 'budget' }] })
  assert.throws(() => renderHitsForContext([], { ...opts, includeSealed: true }), /includeSealed/)
  assert.throws(() => renderTwoPart(sealed, { excerpt: { query: '', maxChars: 80 } }), /sealed/i)
})

test('MCP and surface preserve full text unless excerptChars is supplied', t => {
  const dir = tmpDir()
  t.after(() => safeRemove(dir))
  addExperience(dir, { text })
  const tool = buildTools({ mem: dir, lang: 'zh' }).find(x => x.name === 'memory_recall')
  const q = { query: '深海灯塔' }
  assert.deepEqual(Object.keys(tool.run(q)), ['ok','items'])
  assert.ok(tool.run(q).items[0].text.includes(text))
  assert.match(tool.run({ ...q, excerptChars: 80 }).items[0].text, /这是节选/)
  const opt = { text: q.query, chatKey: 'local:owner' }
  assert.ok(surface(dir, opt).block.includes(text))
  assert.match(surface(dir, { ...opt, excerptChars: 80 }).block, /这是节选/)
})

test('节选两端不切开代理对，偏移和预算按原文计算', () => {
  const text = '😀'.repeat(300) + '灯塔' + '😀'.repeat(300)
  const hit = { ...entry, then: { text } }
  for (let maxChars = 80; maxChars < 200; maxChars++) {
    const { windows, excerptChars } = evidenceWindows(text, '灯塔', [], maxChars)
    assert.equal(windows.length, 1)
    const [w] = windows
    assert.ok(w.text.includes('灯塔'))
    assert.equal(w.text, text.slice(w.offset, w.end))
    assert.equal(w.text.length, excerptChars)
    assert.ok(excerptChars <= maxChars)
    for (const query of ['灯塔', '没有']) {
      const rendered = renderTwoPart(hit, { now, excerpt: { query, maxChars } })
      assert.ok(rendered.isWellFormed() && rendered.includes('😀'))
      if (query === '灯塔') assert.ok(rendered.includes(query))
    }
    assert.ok(renderHitsForContext([hit], { query: '灯塔', budgetChars: maxChars + 300 }).text.isWellFormed())
  }
})
