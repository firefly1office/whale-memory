import assert from 'node:assert/strict'
import fs from 'node:fs'
import test from 'node:test'
import {
  bm25Scores, buildIndex, indexTokensOf, legacyTokenSpans, legacyTokensOf, skipEnglishRankingToken,
  tokensOf, variantsOf
} from '../packages/core/lib/search-tokens.js'

const fixture = JSON.parse(fs.readFileSync(new URL('./fixtures/search-core-a9a-ref.json', import.meta.url), 'utf8'))
const entries = map => [...map.entries()].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)

test('A9a 对拍：keys、双 tf/df、长度、N、avgdl、逐位分数和排序全部一致', () => {
  for (const item of fixture.cases) {
    assert.deepEqual(variantsOf(item.query), item.variants, `${item.name} variants`)
    const queryTokens = tokensOf(variantsOf(item.query).join(' '))
    const keys = [...new Set(queryTokens)]
    assert.deepEqual(keys, item.keys, `${item.name} keys`)
    const index = buildIndex(item.docs)
    assert.equal(index.n, item.index.n, `${item.name} N`)
    assert.equal(index.avgdl, item.index.avgdl, `${item.name} avgdl`)
    assert.equal(index.docs.length, item.index.docs.length, `${item.name} docs`)
    index.docs.forEach((doc, i) => {
      const expected = item.index.docs[i]
      assert.deepEqual(entries(doc.tf), expected.tf, `${item.name} docs[${i}].tf`)
      assert.deepEqual(entries(doc.legacyTf), expected.legacyTf === 'same' ? expected.tf : expected.legacyTf,
        `${item.name} docs[${i}].legacyTf`)
      assert.equal(doc.len, expected.len, `${item.name} docs[${i}].len`)
    })
    assert.deepEqual(entries(index.df), item.index.df, `${item.name} df`)
    assert.deepEqual(entries(index.legacyDf), item.index.legacyDf, `${item.name} legacyDf`)
    const scores = bm25Scores(index, keys, { legacy: item.legacyQuery })
    assert.equal(scores.length, item.scores.length, `${item.name} scores length`)
    scores.forEach((score, i) => assert.equal(score, item.scores[i], `${item.name} scores[${i}]`))
    const order = scores.map((score, index) => ({ score, index }))
      .sort((a, b) => b.score - a.score || a.index - b.index).map(item => item.index)
    assert.deepEqual(order, item.order, `${item.name} order`)
  }
})

test('带位置旧分词：夹具和 Unicode 反例的 token 文本及顺序逐项相同', () => {
  const texts = fixture.cases.flatMap(item => [item.query, ...item.variants, ...item.docs])
  texts.push(
    '我的猫', '一个的', 'ΟΣ οσ ΟΣ.', 'Σ ΣΟ ΣΟΣ', '开尔文K和 Kelvin',
    'İ I i\u0307', '😀表情🐱和数字2026年', '全角１２３ｃａｔ，标点！',
    'cafe\u0301 café needn\'t', '中文\n分段\t测试', 'aİbΟΣc'
  )
  for (const text of texts) {
    assert.deepEqual(legacyTokenSpans(text).map(span => span.token), legacyTokensOf(text), JSON.stringify(text))
    for (const span of legacyTokenSpans(text)) {
      assert.ok(Number.isInteger(span.start) && Number.isInteger(span.end))
      assert.ok(span.start >= 0 && span.start < span.end && span.end <= text.length)
    }
  }
  assert.deepEqual(legacyTokenSpans('我的猫').filter(span => span.token === '我的猫'), [{ token: '我的猫', start: 0, end: 3 }])
  assert.deepEqual(legacyTokenSpans('x'.repeat(20) + '我的猫').filter(span => span.token === '我的猫'),
    [{ token: '我的猫', start: 20, end: 23 }], '压缩拉丁分隔不能移动后续原文位置')
})

test('分词边界：停用词、旧中文滑窗、全角和重音等价键', () => {
  assert.deepEqual(tokensOf('the'), [])
  assert.equal(skipEnglishRankingToken('the'), true)
  assert.equal(skipEnglishRankingToken('not'), false)
  assert.deepEqual(tokensOf('ｃａｔ'), ['cat', 'ｃａ', 'ａｔ', 'ｃａｔ'])
  assert.deepEqual(tokensOf('café'), ['café', 'cafe', 'caf'])
  assert.deepEqual(indexTokensOf('cat 生日').tokens, ['cat', '生日'])
  assert.deepEqual(legacyTokensOf('2026年'), ['20', '02', '26', '6年', '202', '026', '26年'])
})

test('组合表情只作分隔，分词和原文位置一致', () => {
  const raw = '海边❤️栈桥1️⃣👨‍👩‍👧日落'
  const tokens = legacyTokensOf('海边 栈桥1 日落')
  assert.deepEqual(legacyTokensOf(raw), tokens)
  const spans = legacyTokenSpans(raw)
  assert.deepEqual(spans.map(s => s.token), tokens)
  for (const { start, end, token } of spans) assert.equal(raw.slice(start, end), token)
})
