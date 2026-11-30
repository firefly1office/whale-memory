// 基础准入的方向核对：问句的动作在原句里换成相反的那个，或显式交接正好反过来，就不返回。
// 只拦“明确反过来”；解析不出人时不判。用例全是新编的，不来自任何评测集。
import assert from 'node:assert/strict'
import test from 'node:test'

import * as exp from '../packages/core/lib/self-experience.js'
import { directionConflict } from '../packages/core/lib/verified-recall.js'
import { safeRemove, tmpDir } from './_safety.mjs'

function tmp(t) {
  const dir = tmpDir('whale-direction-')
  t.after(() => safeRemove(dir))
  return dir
}
const ids = rows => rows.map(r => r.id)

test('相反动作：买/卖、借/还', () => {
  assert.equal(directionConflict('买了把尤克里里', '把那把旧尤克里里卖给了隔壁的学生'), true)
  assert.equal(directionConflict('卖掉旧书架', '在二手群里买了个旧书架'), true)
  assert.equal(directionConflict('买了把尤克里里', '在琴行买了把尤克里里'), false)
  assert.equal(directionConflict('借过邻居的梯子', '借了邻居的梯子，用完当天就还了'), false, '两边都写到不算相反')
})

test('交接方向正好反过来才拦', () => {
  const cases = [
    ['沈禾把画板借给我了吗', '我把画板借给了沈禾', true],
    ['我把画板借给沈禾', '我把画板借给了沈禾', false],
    ['我把画板借给沈禾那次', '从沈禾那借了块画板，周末画了两张', true],
    ['从沈禾那借画板', '从沈禾那借了块画板，周末画了两张', false],
    ['我把锯子还给老钟', '老钟把锯子还回来了，还顺手磨了磨', true],
    ['老钟把锯子还回来了吗', '老钟把锯子还回来了，还顺手磨了磨', false],
    ['爸妈给我寄海苔', '我给爸妈寄了一箱海苔', true],
    ['爸妈给我寄海苔', '直接寄到老家给爸妈，一箱海苔', true],
    ['给爸妈寄海苔', '直接寄到老家给爸妈，一箱海苔', false],
    ['路边捡到钥匙交给保安', '我把它交给了小区南门的保安亭', false]
  ]
  for (const [q, p, want] of cases) assert.equal(directionConflict(q, p), want, q + ' | ' + p)
})

test('召回时不返回方向相反的经历，同向的照常返回', (t) => {
  const dir = tmp(t)
  const lent = exp.addExperience(dir, { text: '我把画板借给了沈禾，她说下周还' })
  assert.deepEqual(ids(exp.recall(dir, '沈禾把画板借给我', { ranker: 'hybrid' })), [])
  assert.equal(exp.recall(dir, '我把画板借给沈禾', { ranker: 'hybrid' })[0]?.id, lent.id)
})
