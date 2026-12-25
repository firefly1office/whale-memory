import assert from 'node:assert/strict'
import test from 'node:test'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { execFileSync } from 'node:child_process'
import { tmpDir, safeRemove } from './_safety.mjs'
import { readTimeline } from '../packages/core/lib/self-experience.js'
import { buildTools } from '../packages/core/bin/mcp.mjs'

test('timeline intersects inclusive day bounds, asOf and id before taking the limit', t => {
  const root = tmpDir()
  t.after(() => safeRemove(root))
  const dir = path.join(root, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(dir, { recursive: true })
  const dates = ['2024-02-28','2024-02-29','2024-03-01','2024-03-02']
  const rows = dates.map((day,i) => ({ id: 'r'+i, day, at: day+'T12:00:00Z', then: { text: 'synthetic' } }))
  fs.writeFileSync(path.join(dir,'self-experience.jsonl'), rows.map(r => JSON.stringify(r)).join('\n'))
  fs.writeFileSync(path.join(dir,'seal-events.jsonl'), JSON.stringify({ id: 'r0', action: 'seal', at: '2024-02-28T13:00:00Z', day: dates[0] }))
  const tool = buildTools({ mem: dir }).find(r => r.name === 'memory_read')
  const cli = fileURLToPath(new URL('../packages/core/bin/cli.mjs', import.meta.url))
  for (const [options, expected] of [
    [{}, ['r1','r2','r3']], [{ from: dates[1], to: dates[2] }, ['r1','r2']],
    [{ to: dates[2], limit: 1 }, ['r2']], [{ from: dates[1], asOf: dates[1] }, ['r1']],
    // 0.43 起封存默认就挡：点名读现在封存着的 r0 也不给
    [{ from: dates[1], id: 'r0' }, []], [{ to: dates[0], id: 'r0' }, []],
    // 点名读看得见的那条：日期边界正例、范围外反例、asOf 之前反例（防止「点名一律返回空」也能过）
    [{ id: 'r1', from: dates[1], to: dates[1] }, ['r1']], [{ id: 'r1', from: dates[2] }, []], [{ id: 'r2', asOf: dates[1] }, []],
    [{ from: dates[1], limit: 0 }, []]
  ]) {
    const lib = readTimeline(dir, options)
    const mcp = tool.run(options)
    const args = Object.entries(options).flatMap(([k,v]) => ['--'+(k === 'asOf' ? 'as-of' : k), String(v)])
    const out = JSON.parse(execFileSync(process.execPath, [cli,'read','--data',root,...args]))
    for (const list of [lib.rows, mcp.items, out.items]) assert.deepEqual(list.map(r => r.id), expected)
    assert.equal(out.sealedHidden, mcp.sealedHidden)
    // 0.43 起默认视图不报封存了几条；全量视图（includeSealed + reason）才给，点名读时不给
    assert.equal('sealedHidden' in lib, false)
    const full = readTimeline(dir, { ...options, includeSealed: true, reason: 'test:timeline-count' })
    if (!options.id) assert.equal(full.sealedHidden, 1)
    else assert.equal('sealedHidden' in full, false)
    // 全量视图的实际行：比默认视图多出的只能是封存的 r0（点名 r0 时就是它）
    const extra = full.rows.map((r) => r.id).filter((id) => !expected.includes(id))
    assert.ok(extra.every((id) => id === 'r0'), JSON.stringify(options) + ' 全量视图多出了别的：' + extra)
    if (options.id === 'r0' && !options.from) assert.deepEqual(full.rows.map((r) => r.id), ['r0'], '全量点名读给出封存那条')
  }
  for (const opts of [{ from: '2023-02-29' },{ to: '03-01' },{ from: dates[3], to: dates[1] }]) {
    assert.throws(() => readTimeline(dir, opts))
  }
})
