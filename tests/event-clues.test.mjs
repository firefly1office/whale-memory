import assert from 'node:assert/strict'
import test from 'node:test'
import { eventClueMatcher, giftFollowUp, interpersonalConflict, plannedOnly, recipientFollowUp } from '../packages/core/lib/event-clues.js'
import { hybridRank } from '../packages/core/lib/hybrid-recall.js'

test('a meal or a lesson binds the first-person participant to the stated role', () => {
  const meal = interpersonalConflict('我请林老师吃砂锅粥')
  assert.ok(meal('林老师请我吃了砂锅粥。'))
  assert.equal(meal('我请林老师吃砂锅粥。林老师上次也请我吃砂锅粥。'), false)
  assert.equal(meal('林老师请我吃煎饺。'), false)
  const lesson = interpersonalConflict('林老师教我画素描')
  assert.ok(lesson('林老师来画室借纸，我在窗边教他画素描。'))
  assert.equal(lesson('林老师教我画素描。'), false)
})

test('an elliptical gift question binds giver, receiver and item to the same clause', () => {
  const find = giftFollowUp('她寄给我什么书？', '林老师', () => ['林老师'])
  const p = text => ({ source: 'then.text', question: false, text })
  assert.ok(find(p('林老师寄给我一本摄影书')))
  for (const text of ['林老师寄给我一盒饼干', '我寄给林老师一本摄影书',
    '林老师计划寄给我一本摄影书', '林老师寄给我一张照片，桌上另有一本摄影书']) assert.ok(!find(p(text)))
})

test('an opening event may borrow its diary date, a later plan cannot', () => {
  const row = { id: 'entry', day: '2027-06-16', at: '2027-06-16', then: { text: '在大厅整理档案柜。馆长说明年打算给仓库装电梯。' }, later: [] }
  const search = query => hybridRank({ rows: [row], query, passageFallback: true })
  const [hit] = search('六月中旬整理档案柜')
  assert.equal(hit.id, row.id)
  assert.equal(hit.then.text, row.then.text)
  assert.ok(row.then.text.includes(hit.hybridEvidence.text))
  assert.equal(hit.hybridEvidence.text.includes('电梯'), false)
})

test('海边只出现在愿望或梦境里时，不能佐证去过海边', () => {
  const veto = plannedOnly('那次去海边了吗', { df: new Map([['海边', 1]]), n: 1 })
  for (const text of [
    '盼着和他去海边', '希望能去海边', '但愿能去海边', '想象我们去了海边', '幻想去海边',
    '憧憬着去海边', '昨晚梦见我们去了海边', '昨晚梦到我们去了海边', '要是能去海边就好了', '多想去海边'
  ]) assert.equal(veto(text), true, text)
  for (const text of [
    '我想起来上次去过海边', '梦想成真，我们真的去了海边', '曾盼着去海边，后来我们真的去了海边'
  ]) assert.equal(veto(text), false, text)
})

test('梦里的回请不构成真实的主客颠倒', () => {
  const conflict = interpersonalConflict('我请林老师吃砂锅粥')
  assert.equal(conflict('昨晚梦见林老师请我吃砂锅粥'), false)
  assert.equal(conflict('林老师请我吃砂锅粥，我盼着请林老师吃砂锅粥'), true)
})

test('补充召回的同句线索不能来自想象', () => {
  const match = eventClueMatcher('周末整理档案柜', '', { df: new Map(), n: 1 })
  const passage = text => ({ source: 'then.text', question: false, text })
  assert.ok(match(passage('周末整理档案柜')))
  assert.equal(match(passage('想象自己周末整理档案柜')), false)
})

test('追问收到的礼物要有真实的赠送动作', () => {
  const find = giftFollowUp('她寄给我什么书？', '林老师', () => ['林老师'])
  const passage = text => ({ source: 'then.text', question: false, text })
  assert.equal(find(passage('梦见林老师寄给我一本摄影书')), false)
  assert.ok(find(passage('我想起来林老师寄给我一本摄影书')))
})

test('追问礼物收件人时逐分句取证', () => {
  const find = recipientFollowUp('后来送给谁了', '摄影书')
  const passage = text => ({ source: 'then.text', question: false, text })
  assert.equal(find(passage('希望把摄影书送给林老师')), false)
  assert.ok(find(passage('希望能再见面，我把摄影书送给林老师')))
})
