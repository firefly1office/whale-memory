import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { loadAll, page } from '../packages/core/lib/self-experience.js'
import { safeRemove, tmpDir } from './_safety.mjs'

test('一次合并只读一遍事件，强旧 id 和当前 id 按日志顺序合流', async (t) => {
  const dir = tmpDir('whale-merge-')
  t.after(() => safeRemove(dir))
  const at = '2026-01-01T00:00:00Z'
  const put = (name, rows) => fs.writeFileSync(path.join(dir, name + '.jsonl'),
    rows.map(row => JSON.stringify({ at, ...row })).join('\n') + '\n')
  put('self-experience', [
    { id: 'a', formerId: 'old', then: { text: '甲', unfinished: '待办' }, later: [{ at, thought: '行内' }] },
    { id: 'b', formerId: 'shared', then: { text: '乙' } },
    { id: 'c', formerId: 'shared', then: { text: '丙' } }
  ])
  put('later-events', [{ id: 'old', thought: '先' }, { id: 'a', thought: '后' }])
  put('unfinished-events', [{ id: 'old', choice: 'done' }, { id: 'a', choice: 'reopen' }])
  put('link-events', [
    { from: 'a', to: 'shared', reason: '歧义' },
    { from: 'b', to: 'old', reason: '先' },
    { from: 'a', to: 'c', reason: '后' },
    { from: 'a', to: 'b', reason: '重复' }
  ])
  const reads = new Map(['later', 'unfinished', 'link'].map(kind => [path.join(dir, kind + '-events.jsonl'), 0]))
  const read = fs.readFileSync
  t.mock.method(fs, 'readFileSync', (file, ...args) => {
    if (reads.has(file)) reads.set(file, reads.get(file) + 1)
    return read(file, ...args)
  })
  const rows = loadAll(dir)
  assert.deepEqual(rows[0].links.map(link => [link.id, link.reason]), [['b', '先'], ['c', '后']])
  assert.deepEqual(rows[0].later.map(note => note.thought), ['行内', '先', '后'])
  assert.deepEqual(rows[0].unfinishedState.history, ['done', 'reopen'])
  assert.deepEqual([...reads.values()], [1, 1, 1])
  assert.deepEqual((await page(dir)).rows, rows)
  assert.deepEqual([...reads.values()], [2, 2, 2])
})
