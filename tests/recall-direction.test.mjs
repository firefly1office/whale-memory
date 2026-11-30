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

test('买/卖按视角判断：“他买走了”就是“我卖给他”', () => {
  assert.equal(directionConflict('二胡八百卖给了贺叔', '贺叔八百块买走了我那把二胡'), false)
  assert.equal(directionConflict('我从贺叔那买了把二胡', '把二胡卖给了贺叔'), true)
  assert.equal(directionConflict('我在网上从外地买了台二胡', '把修好的二胡挂到网上，外地一位叫沈禾的老师八百买走了'), true)
  assert.equal(directionConflict('卖掉旧书架', '在二手群里买了个旧书架'), true)
  assert.equal(directionConflict('卖掉旧书架', '把旧书架卖给了收废品的'), false)
})

test('常见交接句式：寄来、双宾语、物主、代词、找我借', () => {
  const cases = [
    ['我给我妈寄了笋干', '用我妈寄来的笋干炒了肉', true],
    ['我妈寄来的笋干', '用我妈寄来的笋干炒了肉', false],
    ['沈禾送了我一本画册', '把一本旧画册送给了沈禾', true],
    ['我送了沈禾一本画册', '沈禾送了我一本她自己印的画册', true],
    ['我借了贺叔的梯子', '贺叔来敲门，问我借梯子。我把梯子扛过去给了他', true],
    ['贺叔问我借梯子', '贺叔来敲门，问我借梯子。我把梯子扛过去给了他', false],
    ['梅姐来找我借推车', '我向梅姐借了她家的推车', true],
    ['向梅姐借推车', '我向梅姐借了她家的推车', false]
  ]
  for (const [q, p, want] of cases) assert.equal(directionConflict(q, p), want, q + ' | ' + p)
})

// DeepSeek 复审 P1：裸“借了 + 人 + 物”有两种读法，不判方向
test('“他借了我那本书”有歧义，不当作明确方向', (t) => {
  assert.equal(directionConflict('我把《灯塔》借给他了吗', '他借了我那本《灯塔》，说月底还'), false)
  assert.equal(directionConflict('他把《灯塔》借给我了吗', '我借了他那本《灯塔》，说月底还'), false)
  // 写了方向词的照判
  assert.equal(directionConflict('他把《灯塔》借给我了吗', '我把《灯塔》借给了他'), true)
  assert.equal(directionConflict('我借了沈禾的《灯塔》', '沈禾问我借《灯塔》，我给了她'), true)
  const dir = tmp(t)
  const row = exp.addExperience(dir, { text: '他借了我那本《灯塔》，说月底还' })
  assert.equal(exp.recall(dir, '我把《灯塔》借给他了吗', { ranker: 'hybrid' })[0]?.id, row.id)
})

// 对抗测试（2026-11-30，6 类 678 对新编例句，独立复判确认 101 条误拦）撞出的几类，修后不能再拦
test('同一笔交易的前后两步、否定、副词“还”、一起买、一来一往、陪送，都不当作方向相反', () => {
  const same = [
    ['我把扳手借给老金了吗', '老金把扳手还给我了'],               // 借了再还，是同一笔
    ['我还记得小周借给我的那本书吗', '小周借给我一本书，说不急着还'], // 副词“还”
    ['那次聚会没办成', '取消了原定周六举行的聚会'],               // 不再按字面相反表
    ['他没同意', '他拒绝了我的提议'],                            // 否定
    ['老王跟我一起买的那台冰箱', '我和老王一起买了台冰箱'],         // 跟 = 一起
    ['我送她的那本诗集', '她送我一支钢笔，我回赠了一本诗集'],         // 一来一往，问的是另一笔
    ['我送她到车站那天', '那天下雨，她送了我一把伞，我陪她走到了车站'], // 陪送不是赠送
    ['我递给老板的那份合同', '老板把合同递给我，我签完又还给了他'],     // 还给 = 递回去
    ['我把相机从小周那要回来了吗', '我把相机借给了小周'],            // 要回 = 归还
    ['老周借我的那辆车', '老周把车借给了我']                        // “X 借我的”两读，不判
  ]
  for (const [q, p] of same) assert.equal(directionConflict(q, p), false, q + ' | ' + p)
  // 写明了方向且确实相反的照拦
  assert.equal(directionConflict('我找沈禾借相机', '沈禾把相机还回来了，还附了张照片'), true)
  assert.equal(directionConflict('爸妈给我寄月饼', '订了两盒月饼，直接寄到老家给爸妈'), true)
})
