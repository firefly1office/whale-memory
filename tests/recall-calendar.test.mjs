import assert from 'node:assert/strict'
import test from 'node:test'
import { calendarEventQuery } from '../packages/core/lib/recall-calendar.js'

const row = (day, text) => ({ day, then: { text } })

test('calendar evidence scopes a named date, month, or part of a month', () => {
  const log = row('2028-02-29', '和同事把展板挂起来了。')
  for (const query of ['二〇二八年二月二十九日的展板', '2028年02月29号的展板', '在二月底的展板', '二月份的展板']) {
    const scope = calendarEventQuery(query)
    assert.equal(scope.event, '展板')
    assert.equal(scope.relation(log), true)
  }
  for (const query of ['二月上旬的展板', '2027年二月的展板', '三月的展板']) {
    assert.equal(calendarEventQuery(query).relation(log), false)
  }
  assert.equal(calendarEventQuery('六月和同事收展板').event, '和同事收展板')
  assert.equal(calendarEventQuery('六月中考那次停电').event, '中考那次停电')
})

test('a different event date overrides the diary date only when explicit', () => {
  const note = row('2028-05-19', '三月下旬跟同事收了展板。')
  assert.equal(calendarEventQuery('五月中旬收展板').relation(note), false)
  assert.equal(calendarEventQuery('三月底收展板').relation(note), null)
  assert.equal(calendarEventQuery('三月二十五日收展板').relation(note), null)
  assert.equal(calendarEventQuery('2028年三月收展板').relation(note), null)
  const ambiguous = [
    row('2028-05-19', '当时说要等到六月再把展板收回来。'),
    row('2028-05-19', '四月把展板挂了起来，六月才决定收起来。'),
    row('2028-05-19', '五月之前展板已经收起来了。'),
    row('2028-05-19', '上周刚把展板收回来。'),
    row('2028-05-19', '打算去收展板。'),
    row('2028-05-19', '想起小时候同爸爸去收展板。'),
    row('2028-05-19', '2027-02-04 我和同事收了展板。'),
    { day: '2028-04-10', then: { text: '收了展板。', scene: '五月展览厅' } },
    { ...row('2028-04-10', '收了展板。'), later: [{ day: '2028-07-10', thought: '五月才收到展方退的押金。' }] },
    { ...row('2028-04-10', '收了展板。'), later: [{ day: '2028-05-10', thought: '过了这么久，我还记得。' }] },
    row('', '收了展板。')
  ]
  for (const item of ambiguous) assert.equal(calendarEventQuery('五月收展板').relation(item), null)
})

test('diary dates do not establish the date of a wish, dream or imagined event', () => {
  const scope = calendarEventQuery('五月看海')
  for (const text of ['盼着一起看海', '希望一起看海', '但愿一起看海', '想象一起看海',
    '幻想一起看海', '憧憬一起看海', '梦见一起看海', '梦到一起看海', '要是能一起看海', '多想一起看海']) {
    assert.equal(scope.relation(row('2028-05-19', text)), null, text)
  }
  assert.equal(scope.relation(row('2028-05-19', '梦想成真，我们真的去看海了')), true)
})

test('a dated question can still ask about a dream', () => {
  assert.equal(calendarEventQuery('五月梦见看海').event, '梦见看海')
})

test('an approximate month part leaves borderline days available to the original query', () => {
  const april = day => row('2028-04-' + day, '和同事收了展板。')
  assert.equal(calendarEventQuery('四月底收展板').relation(april('28')), true)
  assert.equal(calendarEventQuery('四月底收展板').relation(april('21')), null)
  assert.equal(calendarEventQuery('四月中收展板').relation(april('20')), null)
  assert.equal(calendarEventQuery('四月初收展板').relation(april('10')), null)
  assert.equal(calendarEventQuery('四月下旬收展板').relation(april('21')), true)
})

test('ranges, multiple dates and invalid dates are left on the full question', () => {
  for (const query of ['三月到五月收展板', '四月二十日之后收展板', '三月四日和六日收展板', '三月四日左右收展板',
    '去年十月收展板', '五月收的还是六月收的展板', '五月统计第一季度的展板', '五月计划收展板',
    '2027年二月二十九日收展板', '二月三十二日收展板', '十三月收展板', '十月']) {
    assert.equal(calendarEventQuery(query), null, query)
  }
})
