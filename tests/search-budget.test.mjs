// 主动查询档 B-perf：装填时的字数账改成增量计算以后，结果跟以前逐字节相同，大库也不再是平方级。
//
// 哈希是改之前（main @ 0fe32ee，每试放一条就整段 render 再数一遍）在同一批语料上的完整返回算出来的。
// 只有有意改变 searchRows 输出的提交才可以改这几个哈希，并在提交说明里写清原因。
//
// 中文加了单字打分以后换过一次（以前是 ab5f72832f0a0454、b53698829d496577、893fce278ced2893）：问句带汉字的例子里，
// 分数变大，有的先后也变了；问句没有汉字的一个字节没变。新的三个是拿上面那份整段重数的旧实现，加上照说明另写的一份单字分
// 算出来的，所以仍然管着「装填跟增量计算之前一样」；现在的代码去掉单字那一份，三个旧哈希照样还原。
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'

import { searchRows } from '../packages/core/lib/search-core.js'
import { budgetCases, extremeRows } from './fixtures/search-budget-corpus.mjs'
import { laterCases } from './fixtures/search-later-corpus.mjs'

const digest = (cases) => {
  const hash = crypto.createHash('sha256')
  for (const { rows, query, options } of cases) {
    let out
    try { out = searchRows(rows, query, options) } catch (error) { out = { error: error.code || String(error) } }
    hash.update(JSON.stringify(out) + '\n')
  }
  return hash.digest('hex').slice(0, 16)
}

test('B-perf：随机中英语料、各档参数下，searchRows 的完整返回跟增量计算之前相同', () => {
  assert.equal(digest(budgetCases({ rounds: 8 })), '5c18829f4386664b', '一般语料')
  // 长文本多、预算小：多走节选、组里放不下、整组放不下
  assert.equal(digest(budgetCases({ rounds: 10, hard: true })), '49d17dd4e32faaaf', '难语料')
})

test('B-perf：20 组 × 400 条的大库，maxChars 64000 也不慢，结果跟以前相同', () => {
  const rows = extremeRows()
  const cases = []
  for (const maxChars of [16000, 64000]) for (const packing of ['v2', 'top1whole']) {
    cases.push({ rows, query: '灯塔 lighthouse', options: { maxChars, limit: 20, packing } })
  }
  assert.equal(digest(cases), '77f80abcef490fde')
  // 以前本机 64000 一次要约 6 秒，现在约 0.13 秒；门槛放得很宽，只防退回平方级
  const started = performance.now()
  const result = searchRows(rows, '灯塔 lighthouse', { maxChars: 64000, limit: 20 })
  const elapsed = performance.now() - started
  assert.equal(result.status, 'partial')
  assert.ok([...result.text].length <= 64000)
  assert.ok(elapsed < 2000, `64000 字一次用了 ${Math.round(elapsed)} ms`)
})

// 附块（later）占预算的字数账：codePoints(render) === budget.length()。
// 账多算了：把 maxChars 设成刚好等于输出字数再跑一遍，附块会被挤掉，输出变了；账少算了：输出会超过 maxChars。
test('附块字数账：开着附块时输出不超预算，且 maxChars 设成输出字数时输出不变、少 1 个字时放得下的部分不超', () => {
  let checked = 0
  let withAfter = 0
  for (const { rows, query, options } of laterCases({ rounds: 14, seed: 99 })) {
    if (options.maxChars === null) continue
    const result = searchRows(rows, query, { ...options, later: true })
    const length = [...result.text].length
    assert.ok(length <= options.maxChars, `超出预算 ${length} > ${options.maxChars}`)
    if (result.items.some(item => item.after)) withAfter++
    if (length >= 2000) {
      const exact = searchRows(rows, query, { ...options, maxChars: length, later: true })
      assert.equal(JSON.stringify(exact), JSON.stringify(result), '预算正好用尽时输出应不变')
      checked++
    }
    if (length - 1 >= 2000) {
      const less = searchRows(rows, query, { ...options, maxChars: length - 1, later: true })
      assert.ok([...less.text].length <= length - 1)
    }
  }
  assert.ok(checked >= 20 && withAfter >= 5, `检查了 ${checked} 例，其中有附块 ${withAfter} 例`)
})
