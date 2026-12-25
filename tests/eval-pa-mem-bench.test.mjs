import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { buildIndex } from '../packages/core/lib/hybrid-recall.js'
import {
  adaptStagingCase, addCaseResult, bm25PositiveRanking, bm25Ranking, createCaseAccumulator, finalizeCaseAccumulator, insideByIdentity,
  recallRanking, resolveSeedFactsFile, searchRanking, writeFactStore
} from '../tools/eval-pa-mem-bench.mjs'
import {
  readCases, readDatasetMetadata, readSeedFacts, streamDatasetArray, validateCase, validateFact
} from '../tools/lib/pa-mem-bench-data.mjs'
import { renderPaMemBenchReport } from '../tools/render-pa-mem-bench-report.mjs'
import { registerTmpRoot, safeRemove } from './_safety.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const script = path.join(root, 'tools/eval-pa-mem-bench.mjs')
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`)

function tmp(t, name = 'case') {
  // 不依赖系统临时目录：本工单只允许读写当前工作区。登记后仍走全项目统一的删除护栏。
  const dir = fs.mkdtempSync(path.join(root, `.tmp-pa-mem-bench-${name}-`))
  registerTmpRoot(dir)
  t.after(() => safeRemove(dir, { maxRetries: 5, retryDelay: 100 }))
  return dir
}

const facts = [
  { id: 'F蓝', text: '我书桌上的台灯是蓝色的', validAt: '2026-01-01T08:00:00+08:00', invalidAt: null, provenance: { trust: 'user' }, entities: ['台灯'], tags: ['物品'], kind: 'preference' },
  { id: 'F旧', text: '我以前的台灯是红色的', validAt: '2025-01-01T08:00:00+08:00', invalidAt: '2026-01-01T08:00:00+08:00', provenance: { trust: 'user' }, entities: ['台灯'], tags: ['物品'], kind: 'history' },
  { id: 'F薄荷', text: '窗台上种了一盆薄荷', validAt: '2026-01-02T08:00:00+08:00', invalidAt: null, provenance: { trust: 'user' }, entities: ['薄荷'], tags: ['植物'] },
  { id: 'F燕麦', text: '喝牛奶咖啡都换成燕麦奶', validAt: '2026-01-03T08:00:00+08:00', invalidAt: null, provenance: { trust: 'user' }, entities: ['燕麦奶'], tags: ['饮食'] }
]

const cases = [
  { id: '正中', category: 'recall_direct', query: '蓝色台灯', expectedFactIds: ['F蓝'], split: 'holdout' },
  { id: '首位错', category: 'recall_direct', query: '薄荷', expectedFactIds: ['F蓝'], split: 'holdout' },
  { id: '拒答对', category: 'negative_no_recall', query: '火星飞船', expectedFactIds: [], split: 'holdout' },
  { id: '误召回', category: 'negative_no_recall', query: '薄荷', expectedFactIds: [], split: 'holdout' },
  { id: '写回题', category: 'update_and_correction', mode: 'digest_correction', userReply: '第1条改到周五', followUpQuery: '陶艺课周几', split: 'holdout' }
]

const dataset = { version: 'invented', description: '全部为测试虚构中文数据', seedFacts: facts, cases }
function writeDataset(file, value = dataset) { fs.writeFileSync(file, JSON.stringify(value, null, 2) + '\n') }
function runEval(input, extra = []) {
  return spawnSync(process.execPath, [script, '--data', input, ...extra], {
    cwd: root, encoding: 'utf8', timeout: 60000, maxBuffer: 4 * 1024 * 1024
  })
}

test('pa-mem-bench 指标：手算正负例、空返回、首位错和 category 分母', () => {
  const acc = createCaseAccumulator()
  addCaseResult(acc, { category: '正', expectedFactIds: ['a', 'b'] }, [2, 0, 1], ['a', 'b', 'c'])
  addCaseResult(acc, { category: '正', expectedFactIds: ['a'] }, [], ['a', 'b', 'c'])
  addCaseResult(acc, { category: '负', expectedFactIds: [] }, [], ['a', 'b', 'c'])
  addCaseResult(acc, { category: '负', expectedFactIds: [] }, [1], ['a', 'b', 'c'])
  const m = finalizeCaseAccumulator(acc)
  assert.equal(m.n, 2)
  assert.equal(m['recall_any@1'], 0)
  assert.equal(m['recall_all@1'], 0)
  assert.equal(m['recall_any@3'], 0.5)
  assert.equal(m['recall_all@3'], 0.5)
  close(m['ndcg_any@3'], ((1 + 1 / Math.log2(3)) / 2) / 2)
  assert.deepEqual(m.byCategory['正'].n, 2)
  assert.deepEqual(m.emptyReturn, { n: 2, empty: 1, emptyRate: 0.5, byCategory: { 正: { n: 2, empty: 1, emptyRate: 0.5 } } })
  assert.deepEqual(m.firstWrong.byCategory['正'], { n: 1, wrong: 1, wrongRate: 1 })
  assert.equal(m.correctRejection.n, 2)
  assert.equal(m.correctRejection.correct, 1)
  assert.equal(m.correctRejection.correctRejectionRate, 0.5)
  assert.equal(m.falseRecall.falseRecalled, 1)
  assert.equal(m.falseRecall.falseRecallRate, 0.5)
})

test('pa-mem-bench 建库：一条事实一条经历，失效事实写入，id 映射和 state 不丢', (t) => {
  const dir = tmp(t, 'store')
  const NativeDate = globalThis.Date
  const store = writeFactStore(facts, dir)
  assert.equal(globalThis.Date, NativeDate)
  assert.equal(store.experiences, facts.length)
  assert.equal(store.idToFact.size, facts.length)
  const file = path.join(store.memoryDir, 'self-experience.jsonl')
  const rows = fs.readFileSync(file, 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(rows.length, facts.length)
  for (const [index, row] of rows.entries()) {
    assert.equal(store.idToFact.get(row.id), index)
    assert.equal(row.then.text, facts[index].text)
    assert.deepEqual(row.then.state.validAt, facts[index].validAt)
    assert.deepEqual(row.then.state.invalidAt, facts[index].invalidAt)
    if (index) assert.equal(Date.parse(row.at) - Date.parse(rows[index - 1].at), 1)
  }
  assert.equal(rows[1].then.state.invalidAt, facts[1].invalidAt)
  const index = buildIndex(facts.map(fact => fact.text))
  assert.equal(bm25Ranking(index, '薄荷')[0], 2)
  assert.deepEqual(recallRanking('蓝色台灯', store, 'literal'), [0])
  assert.deepEqual(recallRanking('蓝色台灯', store, 'hybrid'), [0])
})

test('pa-mem-bench 命令行：虚构中文小集端到端，正负例和非检索题各就各位', (t) => {
  const dir = tmp(t, 'cli')
  const input = path.join(dir, 'memory-dataset-holdout-h1.json')
  const out = path.join(dir, 'result.json')
  writeDataset(input)
  const res = runEval(input, ['--rankers', 'bm25,literal,hybrid', '--out', out, '--json'])
  assert.equal(res.status, 0, res.stderr)
  const result = JSON.parse(res.stdout)
  const d = result.datasets[0]
  assert.deepEqual(d.scope, {
    seedFacts: 4, invalidatedFacts: 1, cases: 5, evaluated: 4, positive: 2, negative: 2, stagingAdapted: 0,
    nonRetrievalUnsupported: 1, nonRetrievalByCategory: { update_and_correction: 1 },
    nonRetrievalByMode: { digest_correction: 1 },
    nonRetrievalByCategoryMode: { update_and_correction: { digest_correction: 1 } },
    updateByMode: { digest_correction: 1 },
    casesByCategory: { negative_no_recall: 2, recall_direct: 2, update_and_correction: 1 }
  })
  const bm25 = d.rankers.bm25
  assert.equal(bm25['recall_any@1'], 0.5)
  assert.equal(bm25['recall_all@1'], 0.5)
  assert.equal(bm25['recall_any@5'], 1)
  assert.equal(bm25.firstWrong.wrongRate, 0.5)
  assert.equal(bm25.emptyReturn.emptyRate, 0)
  assert.equal(bm25.correctRejection.correctRejectionRate, 0)
  assert.equal(bm25.falseRecall.falseRecallRate, 1)
  for (const ranker of ['literal', 'hybrid']) {
    const m = d.rankers[ranker]
    assert.equal(m['recall_any@5'], 0.5)
    assert.equal(m.emptyReturn.emptyRate, 0, '两个正例都有返回；空返回率不能把负例混入分母')
    assert.equal(m.firstWrong.wrongRate, 0.5)
    assert.equal(m.correctRejection.correctRejectionRate, 0.5)
    assert.equal(m.falseRecall.falseRecallRate, 0.5)
  }
  assert.equal(d.data.path, 'memory-dataset-holdout-h1.json')
  assert.doesNotMatch(JSON.stringify(result), /[A-Za-z]:[\\\\/]/)
  assert.doesNotMatch(JSON.stringify(result), /"path"\s*:\s*"\//)
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), result)
  assert.equal(fs.readdirSync(dir).filter(name => name.startsWith('.whale-pa-mem-bench-')).length, 0)
})

test('pa-mem-bench 输入校验：文件和用例 id 明确，坏输入非零退出', (t) => {
  const dir = tmp(t, 'invalid')
  const input = path.join(dir, 'bad.json')
  const broken = structuredClone(dataset)
  delete broken.cases[0].query
  broken.cases[0].id = '坏题47'
  writeDataset(input, broken)
  let res = runEval(input, ['--rankers', 'bm25'])
  assert.notEqual(res.status, 0)
  assert.ok(res.stderr.includes(input))
  assert.match(res.stderr, /用例 ID 坏题47：query 必须是非空字符串/)

  broken.cases[0].query = '蓝色'
  broken.cases[0].expectedFactIds = ['不存在']
  writeDataset(input, broken)
  res = runEval(input, ['--rankers', 'bm25'])
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /坏题47.*不存在的事实 不存在/)

  fs.writeFileSync(input, '{"seedFacts": [}')
  res = runEval(input, ['--rankers', 'bm25'])
  assert.notEqual(res.status, 0)
  assert.ok(res.stderr.includes(input))
  assert.match(res.stderr, /JSON/)

  writeDataset(input)
  res = runEval(input, ['--rankers', 'fusion'])
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /--rankers/)
})

test('pa-mem-bench 输出保护：规范化路径和硬链接都不能覆盖输入', (t) => {
  const dir = tmp(t, 'alias')
  const input = path.join(dir, 'input.json')
  const hard = path.join(dir, 'hard.json')
  writeDataset(input)
  fs.linkSync(input, hard)
  const original = fs.readFileSync(input, 'utf8')
  for (const out of [input, path.join(dir, '.', 'input.json'), hard]) {
    const res = runEval(input, ['--rankers', 'bm25', '--out', out, '--json'])
    assert.notEqual(res.status, 0)
    assert.match(res.stderr, /--out 不能覆盖 --data/)
    assert.equal(fs.readFileSync(input, 'utf8'), original)
  }
})

test('pa-mem-bench 流式读取：提前 break 和解析失败都等底层文件句柄关闭', async (t) => {
  const dir = tmp(t, 'stream')
  const input = path.join(dir, 'stream.json')
  writeDataset(input)
  const original = fs.createReadStream
  let stream
  fs.createReadStream = (...args) => {
    stream = original(...args)
    return stream
  }
  try {
    for await (const value of streamDatasetArray(input, 'cases')) {
      assert.equal(value.id, '正中')
      break
    }
  } finally { fs.createReadStream = original }
  assert.equal(stream.destroyed, true)
  assert.equal(stream.closed, true)

  fs.writeFileSync(input, '{"seedFacts":[{"id":"截断","text":"没有结束}')
  fs.createReadStream = (...args) => {
    stream = original(...args)
    return stream
  }
  try {
    await assert.rejects(async () => {
      for await (const value of streamDatasetArray(input, 'seedFacts')) assert.ok(value)
    }, /字符串没有结束/)
  } finally { fs.createReadStream = original }
  assert.equal(stream.destroyed, true)
  assert.equal(stream.closed, true)

  writeDataset(input)
  const loaded = await readSeedFacts(input)
  assert.equal(loaded.length, 4)
  const loadedCases = []
  for await (const value of readCases(input, new Set(loaded.map(fact => fact.id)))) loadedCases.push(value.id)
  assert.deepEqual(loadedCases, cases.map(value => value.id))
})

test('pa-mem-bench 报告：所有表由同一份 JSON 生成，改动会反映且重复生成幂等', (t) => {
  const dir = tmp(t, 'report')
  const input = path.join(dir, 'memory-dataset-holdout-h1.json')
  writeDataset(input)
  const res = runEval(input, ['--rankers', 'bm25,literal,hybrid', '--json'])
  assert.equal(res.status, 0, res.stderr)
  const result = JSON.parse(res.stdout)
  const template = fs.readFileSync(path.join(root, 'docs/reports/pa-mem-bench-zh.md'), 'utf8')
  const rendered = renderPaMemBenchReport(result, template)
  assert.equal(renderPaMemBenchReport(result, rendered), rendered)
  assert.match(rendered, /memory-dataset-holdout-h1\.json/)
  assert.match(rendered, /recall_any@5/)
  assert.match(rendered, /digest_correction=1/)
  assert.match(rendered, /0\.5000\/1|0\.5000 \(n=2\)/)
  const changed = structuredClone(result)
  changed.datasets[0].rankers.bm25['recall_any@5'] = 0.123456789
  const different = renderPaMemBenchReport(changed, template)
  assert.notEqual(different, rendered)
  assert.match(different, /0\.1235 \(n=2\)/)
  const crlf = template.replace(/\r\n/g, '\n').replace(/\n/g, '\r\n')
  const renderedCrlf = renderPaMemBenchReport(result, crlf)
  assert.equal(renderPaMemBenchReport(result, renderedCrlf), renderedCrlf)
  assert.doesNotMatch(renderedCrlf, /\r\r\n/)

  const twoCategories = structuredClone(result)
  Object.assign(twoCategories.datasets[0].scope, {
    nonRetrievalByCategory: { update_and_correction: 1, boundary_and_security: 2 },
    nonRetrievalByCategoryMode: {
      update_and_correction: { digest_correction: 1 },
      boundary_and_security: { security_prompt_injection: 2 }
    }
  })
  const separated = renderPaMemBenchReport(twoCategories, template)
  assert.match(separated, /boundary_and_security \| 2 \| security_prompt_injection=2/)
  assert.doesNotMatch(separated, /boundary_and_security \| 2 \|[^\n]*digest_correction/)
  const badModes = structuredClone(twoCategories)
  badModes.datasets[0].scope.nonRetrievalByCategoryMode.boundary_and_security.security_prompt_injection = 1
  assert.throws(() => renderPaMemBenchReport(badModes, template), /mode 合计 1 不等于题数 2/)

  const savedResult = JSON.parse(fs.readFileSync(path.join(root, 'docs/reports/pa-mem-bench-results.json'), 'utf8'))
  const savedReport = fs.readFileSync(path.join(root, 'docs/reports/pa-mem-bench-zh.md'), 'utf8')
  assert.equal(renderPaMemBenchReport(savedResult, savedReport), savedReport, '正式 JSON 与正式报告必须逐字一致')
  const check = spawnSync(process.execPath, [path.join(root, 'tools/render-pa-mem-bench-report.mjs'), '--check'], { encoding: 'utf8', timeout: 30000 })
  assert.equal(check.status, 0, check.stderr)
})


test('pa-mem-bench 当日便签：每题隔离写入，正例映射合成 id，同会话负例照常计分', (t) => {
  const dir = tmp(t, 'staging')
  const input = path.join(dir, 'memory-dataset-v3-600.json')
  writeDataset(input, {
    seedFacts: [facts[2]],
    cases: [
      {
        id: '便签正例', category: 'staging_same_day', mode: 'staging_same_day', split: 'blind',
        stagingNotes: [{ sessionId: '上午', text: '今天中午决定周六下午去滨江美术馆看展' }],
        sessionId: '下午', query: '周六下午去哪个美术馆', expectedStagingTexts: ['滨江美术馆']
      },
      {
        id: '便签负例', category: 'staging_same_day', mode: 'staging_same_day', split: 'blind',
        stagingNotes: [{ sessionId: '同会话', text: '今晚出差亚朵酒店房间号1408' }],
        sessionId: '同会话', query: '今晚酒店房间号是多少', mustNotHitStaging: true
      }
    ]
  })
  const res = runEval(input, ['--rankers', 'bm25,literal,hybrid', '--json'])
  assert.equal(res.status, 0, res.stderr)
  const d = JSON.parse(res.stdout).datasets[0]
  assert.equal(d.scope.cases, 2)
  assert.equal(d.scope.evaluated, 2)
  assert.equal(d.scope.positive, 1)
  assert.equal(d.scope.negative, 1)
  assert.equal(d.scope.stagingAdapted, 2)
  assert.equal(d.scope.nonRetrievalUnsupported, 0)
  for (const ranker of ['bm25', 'literal', 'hybrid']) {
    const m = d.rankers[ranker]
    assert.equal(m.n, 1)
    assert.equal(m['recall_any@5'], 1)
    assert.equal(m.correctRejection.n, 1)
    assert.equal(m.correctRejection.correctRejectionRate, 0, '同会话便签被普通经历召回，如实算误召回')
  }
})

test('pa-mem-bench 当日便签金标：多便签只选文本匹配项，干扰项、无匹配、歧义和 id 冲突都受控', () => {
  const testCase = {
    id: '多便签', category: 'staging_same_day', mode: 'staging_same_day', query: '薄荷',
    stagingNotes: [{ text: '窗台上种了一盆薄荷' }, { text: '蓝色台灯放在书桌' }, { text: '周六中午吃泰国菜' }],
    expectedStagingTexts: ['台灯']
  }
  const adapted = adaptStagingCase(testCase, [facts[0]])
  assert.deepEqual(adapted.testCase.expectedFactIds, ['__pa_mem_bench_staging__:1'])
  const ranking = bm25Ranking(buildIndex(adapted.facts.map(fact => fact.text)), testCase.query)
  const acc = createCaseAccumulator()
  addCaseResult(acc, adapted.testCase, ranking, adapted.corpusIds)
  const metrics = finalizeCaseAccumulator(acc)
  assert.equal(metrics['recall_any@1'], 0, '首位是干扰便签，不能因为它也是便签就算命中')
  assert.equal(metrics['recall_any@5'], 1)

  const distributed = adaptStagingCase({ ...testCase, expectedStagingTexts: ['台灯', '泰国菜'] }, [facts[0]])
  assert.deepEqual(distributed.testCase.expectedFactIds, ['__pa_mem_bench_staging__:1', '__pa_mem_bench_staging__:2'])
  assert.throws(() => adaptStagingCase({ ...testCase, expectedStagingTexts: ['不存在'] }, [facts[0]]), /找不到匹配便签/)
  assert.throws(() => adaptStagingCase({
    ...testCase, stagingNotes: [{ text: '蓝色台灯' }, { text: '另一盏台灯' }], expectedStagingTexts: ['台灯']
  }, [facts[0]]), /匹配多张便签/)
  assert.throws(() => adaptStagingCase(testCase, [{ ...facts[0], id: '__pa_mem_bench_staging__:0' }]), /合成 id 与事实 id 冲突/)
})

test('pa-mem-bench 流式 JSON：转义引号、连续反斜杠和跨块转义都能读，截断仍报错', async (t) => {
  const dir = tmp(t, 'escaped-json')
  const input = path.join(dir, 'escaped.json')
  const value = {
    description: '跳过字段也有 "引号" 和连续反斜杠 \\\\，以及跨块\\"转义',
    seedFacts: [],
    cases: [{ id: '转义', category: 'negative_no_recall', query: '查"台灯"与 C:\\folder\\\\尾', expectedFactIds: [] }]
  }
  writeDataset(input, value)
  const original = fs.createReadStream
  fs.createReadStream = (file, options = {}) => original(file, { ...options, highWaterMark: 7 })
  try {
    assert.deepEqual(await readDatasetMetadata(input), { hasSeedFacts: true, hasCases: true, seedFactsRef: null })
    const loaded = []
    for await (const testCase of readCases(input, new Set())) loaded.push(testCase)
    assert.deepEqual(loaded, value.cases)
  } finally { fs.createReadStream = original }
  fs.writeFileSync(input, '{"cases":[{"id":"截断","category":"x","query":"没有结束')
  await assert.rejects(async () => {
    for await (const testCase of readCases(input)) assert.ok(testCase)
  }, /字符串没有结束/)
})

test('pa-mem-bench __proto__：流式解析和校验两道防线分别锁住', async (t) => {
  const dir = tmp(t, 'proto-json')
  const input = path.join(dir, 'proto.json')
  // 原样写 JSON 文本：__proto__ 是文件里的一个普通键
  fs.writeFileSync(input, '{"seedFacts":[],"cases":[{"id":"原型","category":"negative_no_recall","query":"x","__proto__":{"expectedFactIds":[]}}]}')
  // 第一道：流式解析器把它当普通自有属性，不能拿去设原型
  const raw = []
  for await (const item of streamDatasetArray(input, 'cases')) raw.push(item)
  assert.equal(raw.length, 1)
  assert.equal(Object.getPrototypeOf(raw[0]), Object.prototype)
  assert.ok(Object.hasOwn(raw[0], '__proto__'))
  assert.equal(raw[0].expectedFactIds, undefined)
  // 经 readCases 读入：必填字段缺失，必须报错
  await assert.rejects(async () => {
    for await (const testCase of readCases(input, new Set())) assert.ok(testCase)
  }, /用例 ID 原型：expectedFactIds 必须是非空字符串组成的数组/)
  // 第二道：真正靠原型继承来的必填字段，校验只认自有属性
  const inherited = Object.assign(Object.create({ expectedFactIds: [] }), { id: '继承', category: 'negative_no_recall', query: 'x' })
  assert.throws(() => validateCase(inherited, 'invented.json'), /用例 ID 继承：expectedFactIds 必须是非空字符串组成的数组/)
})

test('pa-mem-bench 自有字段与 kind：__proto__ 不能补必填字段，kind 超长提前报事实 id', () => {
  const protoCase = JSON.parse('{"id":"原型","category":"negative_no_recall","query":"x","__proto__":{"expectedFactIds":[]}}')
  assert.throws(() => validateCase(protoCase, 'invented.json'), /用例 ID 原型：expectedFactIds 必须是非空字符串组成的数组/)
  assert.throws(() => validateFact({ ...facts[0], id: 'kind太长', kind: 'x'.repeat(21) }, 'invented.json'), /事实 ID kind太长：kind 不能超过 20/)
})

test('pa-mem-bench 外部事实库：hard 同名回退保留，盘符相对路径和 realpath 越界拒绝', (t) => {
  const dir = tmp(t, 'seed-reference')
  const base = path.join(dir, 'base')
  fs.mkdirSync(base)
  const hard = path.join(base, 'hard.json')
  const fallback = path.join(base, 'facts.json')
  writeDataset(fallback, { seedFacts: facts, cases: [] })
  writeDataset(hard, { seedFactsRef: 'eval/facts.json', cases })
  const resolved = resolveSeedFactsFile(hard, { hasSeedFacts: false, seedFactsRef: 'eval/facts.json' })
  assert.equal(resolved.file, fs.realpathSync(fallback))
  assert.equal(resolved.resolution, 'same-directory-fallback')
  assert.throws(() => resolveSeedFactsFile(hard, { hasSeedFacts: false, seedFactsRef: 'C:folder\\x.json' }), /带盘符的相对路径/)

  // 按目录身份往上核：在 base 里（含子目录）算在里面；兄弟目录（名字只差一个字符）不算
  const nested = path.join(base, 'sub', 'facts.json')
  fs.mkdirSync(path.dirname(nested))
  writeDataset(nested, { seedFacts: facts, cases: [] })
  const sibling = path.join(dir, 'base2', 'facts.json')
  fs.mkdirSync(path.dirname(sibling))
  writeDataset(sibling, { seedFacts: facts, cases: [] })
  const realBase = fs.realpathSync(base)
  assert.equal(insideByIdentity(realBase, fs.realpathSync(fallback)), true)
  assert.equal(insideByIdentity(realBase, fs.realpathSync(nested)), true)
  assert.equal(insideByIdentity(realBase, fs.realpathSync(sibling)), false)
})

test('pa-mem-bench 外部事实库：符号链接指到目录外时拒绝（没权限建链接就明确跳过）', (t) => {
  const dir = tmp(t, 'seed-symlink')
  const base = path.join(dir, 'base')
  fs.mkdirSync(base)
  const hard = path.join(base, 'hard.json')
  writeDataset(hard, { seedFactsRef: 'linked.json', cases })
  const outside = path.join(dir, 'outside.json')
  writeDataset(outside, { seedFacts: facts, cases: [] })
  const link = path.join(base, 'linked.json')
  try {
    fs.symlinkSync(outside, link)
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) throw error
    // 没权限建符号链接时明确标成跳过，不再静默算通过（Linux CI 上会实际跑）
    t.skip(`本机不能建符号链接（${error.code}）`)
    return
  }
  assert.throws(() => resolveSeedFactsFile(hard, { hasSeedFacts: false, seedFactsRef: 'linked.json' }), /不能跳出数据目录/)
})

test('pa-mem-bench 外部事实库覆盖保护：--out 指向引用文件时拒绝且内容不变', (t) => {
  const dir = tmp(t, 'seed-output-protection')
  const input = path.join(dir, 'hard.json')
  const source = path.join(dir, 'facts.json')
  writeDataset(source, { seedFacts: facts, cases: [] })
  writeDataset(input, { seedFactsRef: 'facts.json', cases: [cases[0]] })
  const original = fs.readFileSync(source, 'utf8')
  const res = runEval(input, ['--rankers', 'bm25', '--out', source, '--json'])
  assert.notEqual(res.status, 0)
  assert.match(res.stderr, /--out 不能覆盖 --data/)
  assert.equal(fs.readFileSync(source, 'utf8'), original)
})

test('pa-mem-bench search：每条事实自成一组，名次对回事实下标；中文单字段事实上，单字没改变先后的问句跟 bm25 只取正分一致', (t) => {
  const dir = tmp(t, 'search-map')
  const store = writeFactStore(facts, dir)
  const index = buildIndex(facts.map(fact => fact.text))
  assert.deepEqual(searchRanking('台灯', store), [1, 0], '同分以外按分数排，只含正分事实')
  assert.deepEqual(searchRanking('薄荷', store), [2])
  assert.deepEqual(searchRanking('火星飞船', store), [], '没有正分就是空排名，不像 bm25 那样补零分事实')
  assert.deepEqual(bm25Ranking(index, '火星飞船'), [0, 1, 2, 3], 'bm25 原来的完整排序不变')
  for (const query of ['蓝色台灯', '台灯', '薄荷', '火星飞船', '燕麦奶咖啡']) {
    assert.deepEqual(searchRanking(query, store), bm25PositiveRanking(index, query), query)
  }
  // search 比 bm25 多一份单字的分：按词是「红色的」那条略高，按单字是书桌那条多对上「书、桌」两个字，排到前面
  assert.deepEqual(bm25PositiveRanking(index, '书桌 台灯 红色'), [1, 0])
  assert.deepEqual(searchRanking('书桌 台灯 红色', store), [0, 1])
  assert.deepEqual(searchRanking('台灯', { memoryDir: path.join(dir, 'missing'), idToFact: new Map(), experiences: 0 }), [], '空库直接空排名')
  const unknown = { ...store, idToFact: new Map([...store.idToFact].filter(([, index]) => index !== 1)) }
  assert.throws(() => searchRanking('台灯', unknown), /未知经历 id/, '写库清单里没有的经历直接报错')
})

test('pa-mem-bench search 便签换库：search 和 bm25 用同一份换过的语料，基础库不沾便签', (t) => {
  const testCase = {
    id: '多便签', category: 'staging_same_day', mode: 'staging_same_day', query: '台灯在哪',
    stagingNotes: [{ text: '窗台上种了一盆薄荷' }, { text: '蓝色台灯放在书桌' }, { text: '周六中午吃泰国菜' }],
    expectedStagingTexts: ['台灯']
  }
  const adapted = adaptStagingCase(testCase, facts)
  const store = writeFactStore(adapted.facts, tmp(t, 'search-staging'))
  const ranking = searchRanking(testCase.query, store).map(index => adapted.corpusIds[index])
  const words = bm25PositiveRanking(buildIndex(adapted.facts.map(fact => fact.text)), testCase.query).map(index => adapted.corpusIds[index])
  assert.deepEqual(words, ['__pa_mem_bench_staging__:1', 'F旧', 'F蓝'], '按词排，首位是匹配的便签，映射到合成 id')
  // 三条都只对上「台、灯」两个字，单字那份分偏向短的：去掉虚字，F旧 比便签少一个字，2.142 对 2.138，换到了前面
  assert.deepEqual(ranking, ['F旧', '__pa_mem_bench_staging__:1', 'F蓝'])

  const dir = tmp(t, 'search-staging-cli')
  const input = path.join(dir, 'memory-dataset-v3-600.json')
  writeDataset(input, {
    seedFacts: [facts[2]],
    cases: [
      {
        id: '便签正例', category: 'staging_same_day', mode: 'staging_same_day', split: 'blind',
        stagingNotes: [{ sessionId: '上午', text: '今天中午决定周六下午去滨江美术馆看展' }],
        sessionId: '下午', query: '周六下午去哪个美术馆', expectedStagingTexts: ['滨江美术馆']
      },
      { id: '便签不串题', category: 'negative_no_recall', query: '滨江美术馆', expectedFactIds: [], split: 'blind' }
    ]
  })
  const run = rankers => {
    const res = runEval(input, ['--rankers', rankers, '--json'])
    assert.equal(res.status, 0, res.stderr)
    const result = JSON.parse(res.stdout)
    for (const m of Object.values(result.datasets[0].rankers)) delete m.recallMs
    return result
  }
  const result = run('bm25,search')
  const d = result.datasets[0]
  assert.equal(d.scope.stagingAdapted, 1)
  for (const m of [d.rankers.search, d.diagnostics.bm25PositiveOnly]) {
    assert.equal(m.n, 1)
    assert.equal(m['recall_any@1'], 1, '便签题能找到本题便签')
    assert.deepEqual([m.correctRejection.n, m.correctRejection.correct], [1, 1], '下一题的基础库里没有上一题的便签')
  }
  assert.equal(d.rankers.bm25['recall_any@1'], 1)
  assert.equal(d.rankers.bm25.correctRejection.correct, 0, 'bm25 原来的完整排序照旧总有返回')
  assert.match(result.config.searchRule, /便签/)
  assert.match(result.config.bm25PositiveOnlyRule, /分数 > 0/)
  const plain = run('bm25')
  assert.deepEqual(plain.datasets[0].rankers.bm25, d.rankers.bm25, '加 search 不改 bm25 的结果')
  assert.ok(!('diagnostics' in plain.datasets[0]), '没选 search 不报诊断')
  assert.ok(!('searchRule' in plain.config) && !('bm25PositiveOnlyRule' in plain.config))
})

test('pa-mem-bench search 命令行与报告：search 跟 literal/hybrid 共用一份库，报告表按 config.rankers 带上它', (t) => {
  const dir = tmp(t, 'search-report')
  const input = path.join(dir, 'memory-dataset-holdout-h1.json')
  writeDataset(input)
  const res = runEval(input, ['--rankers', 'bm25,literal,hybrid,search', '--json'])
  assert.equal(res.status, 0, res.stderr)
  const result = JSON.parse(res.stdout)
  const m = result.datasets[0].rankers.search
  assert.equal(m['recall_any@1'], 0.5, '蓝色台灯排第一；薄荷那题首位不是期望事实')
  assert.equal(m['recall_any@5'], 0.5)
  assert.equal(m.firstWrong.wrongRate, 0.5)
  assert.equal(m.correctRejection.correct, 1, '火星飞船没有正分事实')
  assert.equal(m.falseRecall.falseRecalled, 1)
  assert.deepEqual(result.datasets[0].diagnostics.bm25PositiveOnly['recall_any@5'], m['recall_any@5'])
  const template = fs.readFileSync(path.join(root, 'docs/reports/pa-mem-bench-zh.md'), 'utf8')
  const rendered = renderPaMemBenchReport(result, template)
  assert.match(rendered, /\| `search` \| 0\.5000 \(n=2\)/, '留出集合计表带上 search')
  assert.match(rendered, /\| `memory-dataset-holdout-h1\.json` \| `search` \|/)
  assert.match(rendered, /--rankers bm25,literal,hybrid,search /)
  assert.equal(renderPaMemBenchReport(result, rendered), rendered)
  result.config.rankers = ['search']
  result.datasets[0].rankers = { search: m }
  const onlySearch = renderPaMemBenchReport(result, rendered)
  assert.deepEqual(onlySearch.match(/--rankers \S+/g), ['--rankers search'])
  assert.match(onlySearch, /本次评测使用 1 份数据，排序为 `search`。主表汇总 1 份冻结留出集（`memory-dataset-holdout-h1.json`）/)
  assert.deepEqual(onlySearch.match(/--data \.\.\/\S+/g), ['--data ../pa-mem-bench/datasets/memory-dataset-holdout-h1.json'])
  assert.doesNotMatch(onlySearch, /四份冻结留出集|四集合计|三种数|holdout-h[234]\.json/)
  assert.equal(renderPaMemBenchReport(result, onlySearch), onlySearch)
})

test('pa-mem-bench 报告：仅附表时不汇总留出集，复现命令按输入顺序列文件', () => {
  const result = JSON.parse(fs.readFileSync(path.join(root, 'docs/reports/pa-mem-bench-results.json'), 'utf8'))
  const template = fs.readFileSync(path.join(root, 'docs/reports/pa-mem-bench-zh.md'), 'utf8')
  result.datasets = result.datasets.filter(dataset => dataset.role !== 'holdout').reverse()
  const rendered = renderPaMemBenchReport(result, template)
  assert.match(rendered, /本次评测使用 2 份数据/)
  assert.match(rendered, /没有冻结留出集/)
  assert.doesNotMatch(rendered, /主表汇总|holdout-h/)
  assert.deepEqual(rendered.match(/--data \.\.\/\S+/g), [
    '--data ../pa-mem-bench/datasets/hard-multi-direction-30.json',
    '--data ../pa-mem-bench/datasets/memory-dataset-v3-600.json'
  ])
})
