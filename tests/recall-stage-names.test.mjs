// 基础混合召回的通用约束：问句写明的阶段/次数、点名的人，原句要对得上；语义补查只在注入 embed 时启用。
// 用例全是新编的，不来自任何评测集。
import assert from 'node:assert/strict'
import test from 'node:test'

import * as exp from '../packages/core/lib/self-experience.js'
import { stageConflict, namedPeople } from '../packages/core/lib/verified-recall.js'
import { hybridRank, SEMANTIC_MIN } from '../packages/core/lib/hybrid-recall.js'
import { safeRemove, tmpDir } from './_safety.mjs'

function tmp(t) {
  const dir = tmpDir('whale-stage-')
  t.after(() => safeRemove(dir))
  return dir
}
const ids = rows => rows.map(r => r.id)

test('阶段冲突只看双方明写的词', () => {
  assert.equal(stageConflict('再包一次饺子', '第一次包饺子，皮全破了'), true)
  assert.equal(stageConflict('再包一次饺子', '第二次包饺子，一个都没破'), false)
  assert.equal(stageConflict('学包饺子那回', '第二次包饺子，一个都没破'), true)
  assert.equal(stageConflict('读完那本讲灯塔的书', '开始读一本讲灯塔的书'), true)
  assert.equal(stageConflict('台灯修好了', '台灯坏了，按开关没反应'), true)
  assert.equal(stageConflict('第三次去游泳馆', '第二次去游泳馆，敢把头埋进水里了'), true)
  assert.equal(stageConflict('奶奶又摔了一跤', '奶奶在院子里摔了一跤，扭到了脚'), true)
  assert.equal(stageConflict('奶奶又摔了一跤', '奶奶又摔了，这回是在楼梯上'), false)
  // 没写阶段的原句不算冲突
  assert.equal(stageConflict('读完那本讲灯塔的书', '那本讲灯塔的书看到最后一页，合上发了会儿呆'), false)
})

test('问“再试一次”时不按次数核对，按阶段挑出第二回', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '第一次包饺子，皮擀得太薄，下锅全破了', at: '2027-03-01T10:00:00.000Z' })
  const second = exp.addExperience(dir, { text: '第二次包饺子，一个都没破，还剩了半盘冻起来', at: '2027-03-08T10:00:00.000Z' })
  const hits = exp.recall(dir, '再包一次饺子', { ranker: 'hybrid', limit: 5 })
  assert.equal(hits[0]?.id, second.id)
})

test('只有坏掉那条时，问“修好了”宁可不答', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '书桌上的台灯坏了，按开关没反应，换了灯泡也不亮' })
  assert.deepEqual(ids(exp.recall(dir, '台灯修好了', { ranker: 'hybrid' })), [])
})

test('问句点了谁的名，别人的同类事不算', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '游泳课上教练让我先抱着浮板练换气，呛了两口水' })
  assert.deepEqual(ids(exp.recall(dir, '韩青教我游泳', { ranker: 'hybrid' })), [], '那条经历里没有韩青')
  const withHer = exp.addExperience(dir, { text: '韩青在游泳馆教我换气，说别憋着，吐完再吸' })
  assert.equal(exp.recall(dir, '韩青教我游泳', { ranker: 'hybrid' })[0]?.id, withHer.id)
})

test('人名识别：姓 + 单字、姓 + 称谓；量词和常用词不算', () => {
  assert.deepEqual(namedPeople('韩青教我游泳'), ['韩青'])
  assert.deepEqual(namedPeople('冯老师回信了'), ['冯老师'])
  assert.deepEqual(namedPeople('老周的修鞋摊'), ['老周'])
  assert.ok(!namedPeople('用小苏打通下水道').includes('老苏'), '小 + 姓 不能拼成 老 + 姓')
  assert.deepEqual(namedPeople('那张卡'), [])
  assert.deepEqual(namedPeople('考试周抢座位'), [])
  assert.deepEqual(namedPeople('高兴地买了金鱼'), [])
})

// 语义补查：用一个确定的假向量函数，只验证接线和门槛，不代表任何模型的效果。
function fakeEmbed(table) {
  return text => {
    for (const [key, vec] of table) if (text.includes(key)) return vec
    return [0, 0, 1]
  }
}

test('不注入 embed 时与之前逐字相同；注入后只在查空时补查，并带原文引文', (t) => {
  const dir = tmp(t)
  const row = exp.addExperience(dir, { text: '学会用口哨吹那首很老的歌，吹到一半忘了调' })
  assert.deepEqual(ids(exp.recall(dir, '用嘴吹出那首歌', { ranker: 'hybrid' })), [], '字面路径找不到')
  const embed = fakeEmbed([['口哨', [1, 0, 0]], ['用嘴吹', [0.99, 0.1, 0]]])
  const hits = exp.recall(dir, '用嘴吹出那首歌', { ranker: 'hybrid', embed })
  assert.equal(hits[0]?.id, row.id)
  assert.equal(hits[0].hybridMatch, 'semantic')
  assert.ok(row.then.text.includes(hits[0].hybridEvidence.text), '引文出自原文')
})

test('语义补查过不了的：相似度不够、领先不够、点名的人不在', (t) => {
  const rows = [
    { id: 'a', at: '2027-03-01T00:00:00.000Z', then: { text: '在操场跑了三圈，膝盖有点疼' } },
    { id: 'b', at: '2027-03-02T00:00:00.000Z', then: { text: '在操场走了两圈，膝盖不疼了' } }
  ]
  const low = fakeEmbed([['跑了', [1, 0, 0]], ['走了', [0, 1, 0]], ['绕圈', [0.5, 0.5, 0.7]]])
  assert.deepEqual(hybridRank({ rows, query: '绕圈', limit: 3, passageFallback: true, embed: low }), [], `低于 ${SEMANTIC_MIN}`)
  const tie = fakeEmbed([['跑了', [1, 0, 0]], ['走了', [0.98, 0.2, 0]], ['绕圈', [0.99, 0.1, 0]]])
  assert.deepEqual(hybridRank({ rows, query: '绕圈', limit: 3, passageFallback: true, embed: tie }), [], '两条太接近，不替她挑')
  const named = fakeEmbed([['跑了', [1, 0, 0]], ['走了', [0, 1, 0]], ['韩青陪我绕圈', [1, 0, 0]]])
  assert.deepEqual(hybridRank({ rows, query: '韩青陪我绕圈', limit: 3, passageFallback: true, embed: named }), [], '经历里没有韩青')
})

// DeepSeek 复审（2026-11-30）找到的三处误伤：误认的人名、上位词指称、“去过两次”
test('误认成人名的词（宋词）记忆里没有时不拿来卡', (t) => {
  const dir = tmp(t)
  const row = exp.addExperience(dir, { text: '那首词背完了。' })
  assert.equal(exp.recall(dir, '宋词那首词背完了吗', { ranker: 'hybrid' })[0]?.id, row.id)
})

test('“那盆植物”在记忆里对不上任何东西时按上位词处理，不当硬约束', (t) => {
  const dir = tmp(t)
  const row = exp.addExperience(dir, { text: '早上拉开阳台门，那盆薄荷的叶子全耷拉着，摸了摸土是干的' })
  assert.equal(exp.recall(dir, '阳台上那盆植物叶子全耷拉下来那次', { ranker: 'hybrid' })[0]?.id, row.id)
})

test('“去过两次”写明了不止一回，问“第二次”不算冲突', (t) => {
  assert.equal(stageConflict('第二次去北京是什么时候', '他去过两次北京。'), false)
  const dir = tmp(t)
  const row = exp.addExperience(dir, { text: '他去过两次北京。' })
  assert.equal(exp.recall(dir, '第二次去北京是什么时候', { ranker: 'hybrid' })[0]?.id, row.id)
})

test('已知代价：只有一条记录时问“又…了吗”，宁可不答', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '周末去爬山了。' })
  assert.deepEqual(ids(exp.recall(dir, '周末又去爬山了吗', { ranker: 'hybrid' })), [])
})
