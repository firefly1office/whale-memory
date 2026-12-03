import assert from 'node:assert/strict'
import test from 'node:test'
import { quantityConflict } from '../packages/core/lib/event-quantity.js'
import { familyAlias, knownTitledPeople } from '../packages/core/lib/verified-recall.js'
import { otherRelative, plannedOnly, recipientFollowUp } from '../packages/core/lib/event-clues.js'
import { buildIndex, hybridRank } from '../packages/core/lib/hybrid-recall.js'

test('explicit different values of the same unit conflict, ambiguous amounts do not', () => {
  const contradicts = quantityConflict('我认领了十二页')
  assert.ok(contradicts('我认领了二十一页。'))
  for (const source of ['我认领了 12 页。', '我认领了二十一张图。', '大约三十页。', '我认领了十页和二十页。']) {
    assert.ok(!contradicts(source))
  }
  assert.ok(!quantityConflict('拿了三个茶杯')('买了两个茶壶'))
  assert.equal(quantityConflict('第十个茶杯'), null)
})

test('the same rare clue in a completed event takes precedence over a future mention', () => {
  const index = buildIndex(['约好下周去采桑葚', '在家擦玻璃', '修了一张桌子'])
  const future = plannedOnly('去采桑葚那次', index)
  assert.ok(future('我打算去采桑葚。'))
  assert.ok(!future('今天采了桑葚，明年计划再去采桑葚。'))
  assert.equal(plannedOnly('明年打算采桑葚吗', index), null)
})

test('do not resolve an ambiguous familial alias or a title absent from visible rows', () => {
  const rows = ['我妹妹陈晴来了。', '我妹妹李青来了。'].map(text => ({ then: { text } }))
  assert.equal(familyAlias('妹妹怎么回家的', rows.slice(0,1)).name, '陈晴')
  assert.equal(familyAlias('妹妹怎么回家的', rows), null)
  assert.deepEqual(knownTitledPeople('胡馆长和罗站长', name => name === '胡馆长'), ['胡馆长'])
  const mother = otherRelative('我妈带我去验光')
  assert.ok(mother('老爸带我去验光'))
  assert.ok(!mother('母亲和老爸带我去验光'))
})

test('the previous item and recipient must belong to the same completed transfer', () => {
  const find = recipientFollowUp('后来寄给谁了？','彩色画册')
  const p = text => ({ source: 'then.text', question: false, text })
  assert.ok(find(p('我把彩色画册寄给邻居')))
  assert.ok(!find(p('我把彩色画册放好，报表寄给邻居')))
  assert.ok(!find(p('我打算把彩色画册寄给邻居')))
})

test('a plan in a separate clause does not date an unrelated event', () => {
  const row = { id:'note', day:'2029-03-16', at:'2029-03-16', then:{text:'取回展柜钥匙，馆长说明年打算修接待室。'}, later:[] }
  const [hit] = hybridRank({ rows:[row], passageFallback:true, query:'三月中旬取回展柜钥匙' })
  assert.ok(hit && hit.id === row.id)
  assert.ok(row.then.text.includes(hit.hybridEvidence.text))
  assert.ok(!hit.hybridEvidence.text.includes('修接待室'))
})
