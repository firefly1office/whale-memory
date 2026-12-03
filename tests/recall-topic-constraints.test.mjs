import assert from 'node:assert/strict'
import test from 'node:test'
import { makeNamedTopicCheck } from '../packages/core/lib/recall-topic-constraints.js'

test('a matching name cannot supply the missing activity', () => {
  const check = makeNamedTopicCheck('陪韩青去放风筝', ['韩青'])
  assert.equal(check('我陪韩青去菜市场买了辣椒。'), false)
  assert.equal(check('韩青说那只风筝已经放上天了。'), true)
  assert.equal(makeNamedTopicCheck('和韩青去看青蛙', ['韩青'])('韩青看了我一眼。'), false)
})

test('another clue can use a different word order, an alias, or a book title', () => {
  assert.equal(makeNamedTopicCheck('韩老师修伞', ['韩老师'])('韩老师把雨伞修好了。'), true)
  assert.equal(makeNamedTopicCheck('韩老师的围脖', ['韩老师'])('韩老师把围巾放在桌上。'), true)
  assert.equal(makeNamedTopicCheck('韩老师卖书', ['韩老师'])('韩老师卖掉了《春潮》。'), true)
})

test('simple name lookups impose no event constraint', () => {
  for (const query of ['韩老师呢？', '韩老师做了什么？', '韩老师怎么了？', '韩老师为什么这么说？', '韩老师在哪里？']) {
    assert.equal(makeNamedTopicCheck(query, ['韩老师']), null)
  }
  assert.equal(makeNamedTopicCheck('风筝是什么颜色？', []), null)
  const one = makeNamedTopicCheck('韩老师的猫', ['韩老师'])
  assert.equal(one('韩青来了。'), false)
  assert.equal(one('韩青捡到一只猫。'), true)
})

test('a Latin clue from the query must match a full word', () => {
  const check = makeNamedTopicCheck('韩老师的 art', ['韩老师'])
  assert.equal(check('韩青在读一本叫 started 的书。'), false)
  assert.equal(check('韩青选了 Art 课。'), true)
})

test('ambiguous surname-like entities do not create an extra constraint', () => {
  assert.equal(makeNamedTopicCheck('宋词写的是哪一年', ['宋词']), null)
  assert.equal(makeNamedTopicCheck('小苏打什么时候用完的', ['小苏', '苏打']), null)
  assert.equal(makeNamedTopicCheck('和秦汉有关的古董', ['秦汉']), null)
})
