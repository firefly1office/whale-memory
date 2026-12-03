import assert from 'node:assert/strict'
import test from 'node:test'
import { giftFollowUp, interpersonalConflict } from '../packages/core/lib/event-clues.js'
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
