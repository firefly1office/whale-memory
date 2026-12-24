import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import {
  LOCOMO_K, buildCorpus, metricAtK, parseEvidence, readLocomo,
  recallRanking, searchRanking, validateConversation, writeConversationStore
} from '../tools/eval-locomo.mjs'
import { renderLocomoReport } from '../tools/render-locomo-report.mjs'
import { bm25Ranking } from '../tools/eval-longmemeval.mjs'
import { SEARCH_STORE_OPTIONS } from '../tools/lib/eval-search.mjs'
import { safeRemove, tmpDir } from './_safety.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const script = path.join(root, 'tools/eval-locomo.mjs')
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-12, `${actual} != ${expected}`)

// 全部人物、对话、问题和答案都是本测试虚构的；不读取或复制 data/ 中的真实 LoCoMo 内容。
const fixture = [
  {
    sample_id: 'invented-locomo-a',
    conversation: {
      speaker_a: 'Alice', speaker_b: 'Bob',
      session_1_date_time: '2026-01-01T09:00:00Z',
      session_1: [
        { speaker: 'Alice', dia_id: 'D1:1', text: 'I bought a red bicycle.' },
        { speaker: 'Bob', dia_id: 'D1:2', text: 'The bicycle is bright red.' }
      ],
      session_2_date_time: '2026-01-02T09:00:00Z',
      session_2: [
        { speaker: 'Alice', dia_id: 'D2:1', text: 'We visited the quiet museum.' },
        { speaker: 'Bob', dia_id: 'D2:2', text: 'The museum opens on Monday.' }
      ],
      session_3_date_time: '2026-01-03T09:00:00Z',
      session_3: [{ speaker: 'Alice', dia_id: 'D3:1', text: 'I planted basil on the balcony.' }]
    },
    qa: [
      { question: 'What color is my bicycle?', answer: 'red', evidence: ['D1:1'], category: 4 },
      { question: 'What connects the bicycle and museum?', answer: 'invented', evidence: ['D1:2', 'D2:1'], category: 1 },
      { question: 'When does the museum open?', answer: 'Monday', evidence: ['D2:2'], category: 2 },
      { question: 'Give a summary without annotation.', answer: 'invented', evidence: [], category: 3 },
      { question: 'What is the name of my spaceship?', answer: '', adversarial_answer: 'No information available', evidence: ['D3:1'], category: 5 },
      { question: 'Which malformed note mentions the bicycle?', answer: 'invented', evidence: ['D1:1; D2:1'], category: 1 },
      { question: 'When did the unknown session happen?', answer: 'invented', evidence: ['D99:1'], category: 2 },
      { question: 'What did the out of range turn say?', answer: 'invented', evidence: ['D1:99'], category: 4 },
      { question: 'Where did I plant basil?', answer: 'balcony', evidence: ['D03:01'], category: 4 }
    ]
  },
  {
    sample_id: 'invented-locomo-b',
    conversation: {
      speaker_a: 'Charlie', speaker_b: 'Dana',
      session_1_date_time: '2026-02-01T10:00:00Z',
      session_1: [
        { speaker: 'Charlie', dia_id: 'D1:1', text: 'I adopted a black cat.' },
        { speaker: 'Dana', dia_id: 'D1:2', text: 'The cat sleeps near the window.' }
      ]
    },
    qa: [
      { question: 'What color is my cat?', answer: 'black', evidence: ['D1:1'], category: 3 },
      { question: "What is my dragon's name?", answer: '', adversarial_answer: 'Not mentioned', evidence: ['D1:1'], category: 5 }
    ]
  }
]

function writeFixture(file, value = fixture) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2))
}

function runEval(input, extra = []) {
  return spawnSync(process.execPath, [script, '--data', input, ...extra], {
    encoding: 'utf8', timeout: 60000, maxBuffer: 8 * 1024 * 1024
  })
}

test('LoCoMo 会话建文档：两个说话人都保留，轮次按换行连接且会话按数字排序', () => {
  const reversed = structuredClone(fixture[0])
  const c = reversed.conversation
  reversed.conversation = {
    speaker_a: c.speaker_a, speaker_b: c.speaker_b,
    session_10_date_time: '2026-01-10T09:00:00Z',
    session_10: [{ speaker: 'Bob', dia_id: 'D10:1', text: 'Later turn.' }],
    session_2_date_time: c.session_2_date_time, session_2: c.session_2,
    session_1_date_time: c.session_1_date_time, session_1: c.session_1
  }
  const corpus = buildCorpus(reversed)
  assert.deepEqual(corpus.docs.map(doc => doc.id), ['session_1', 'session_2', 'session_10'])
  assert.equal(corpus.docs[0].text, 'Alice: I bought a red bicycle.\nBob: The bicycle is bright red.')
  assert.match(corpus.docs[0].text, /Bob:/, '第二个说话人不能漏掉')
  assert.equal(corpus.docs[0].date, '2026-01-01T09:00:00Z')
  assert.equal(corpus.docs[0].turnCount, 2)
})

test('LoCoMo 证据解析：多项去重、前导零、坏格式、未知会话和轮次越界', () => {
  const docs = buildCorpus(fixture[0]).docs
  assert.deepEqual(parseEvidence(['D1:1', 'D01:02', 'D2:1'], docs), {
    correctDocs: ['session_1', 'session_2'], issues: []
  })
  const parsed = parseEvidence(['D1:1; D2:1', 'D', 'D:1:2', 'D0:1', 'D99:1', 'D1:99'], docs)
  assert.deepEqual(parsed.correctDocs, ['session_1'], '轮次越界仍保留可确定的会话')
  assert.deepEqual(parsed.issues.map(x => x.type), [
    'malformed', 'malformed', 'malformed', 'malformed', 'unknownSession', 'turnOutOfRange'
  ])
  assert.deepEqual(parseEvidence([], docs), { correctDocs: [], issues: [] })
})

test('LoCoMo 指标：只算指定 k，多证据的 any/all/NDCG 与手算一致', () => {
  const values = metricAtK([2, 1, 0], ['session_1', 'session_2'], ['session_1', 'session_2', 'session_3'])
  assert.deepEqual(LOCOMO_K, [1, 3, 5, 10])
  assert.equal(Object.keys(values).length, 12)
  assert.equal(values['recall_any@1'], 0)
  assert.equal(values['recall_all@1'], 0)
  assert.equal(values['recall_any@3'], 1)
  assert.equal(values['recall_all@3'], 1)
  close(values['ndcg_any@3'], (1 / Math.log2(3) + 1 / Math.log2(2)) / (1 + 1 / Math.log2(2)))
  const empty = metricAtK([], ['session_1'], ['session_1'])
  for (const k of LOCOMO_K) {
    assert.equal(empty[`recall_any@${k}`], 0)
    assert.equal(empty[`recall_all@${k}`], 0)
    assert.equal(empty[`ndcg_any@${k}`], 0)
  }
})

test('LoCoMo 写库：日期进 state，长会话分段后召回映射去重并恢复 Date', (t) => {
  const dir = tmpDir('whale-locomo-store-')
  t.after(() => safeRemove(dir, { maxRetries: 5, retryDelay: 100 }))
  const item = structuredClone(fixture[1])
  item.conversation.session_1[0].text = 'black cat '.repeat(220) + 'tail'
  const docs = buildCorpus(item)
  const NativeDate = globalThis.Date
  const store = writeConversationStore(docs.docs, dir)
  assert.equal(globalThis.Date, NativeDate)
  assert.ok(store.experiences > 1, '虚构长会话确实被拆开')
  const rows = fs.readFileSync(path.join(store.memoryDir, 'self-experience.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.equal(rows.length, store.experiences)
  for (const row of rows) {
    assert.equal(row.source, 'locomo')
    assert.equal(row.then.state.at, '2026-02-01T10:00:00Z')
    assert.ok(row.then.text.length <= 2000)
  }
  assert.deepEqual(recallRanking('black cat tail', store, 'literal'), [0], '多段命中只占一个会话名次')
  assert.deepEqual(recallRanking('black cat tail', store, 'hybrid'), [0])
})

test('LoCoMo 命令行：虚构小集全题型端到端，异常证据和指标分母如实入 JSON', (t) => {
  const dir = tmpDir('whale-locomo-e2e-')
  t.after(() => safeRemove(dir, { maxRetries: 5, retryDelay: 100 }))
  const input = path.join(dir, 'invented.json')
  const out = path.join(dir, 'result.json')
  writeFixture(input)
  const res = runEval(input, ['--rankers', 'bm25,fusion,literal,hybrid', '--out', out, '--json'])
  assert.equal(res.status, 0, (res.stdout || '') + (res.stderr || ''))
  const result = JSON.parse(res.stdout)
  assert.equal(result.conversations.selected, 2)
  assert.equal(result.conversations.sessions, 4)
  assert.equal(result.questions.selected, 11)
  assert.deepEqual(result.questions.selectedByCategory, { 1: 2, 2: 2, 3: 2, 4: 3, 5: 2 })
  assert.equal(result.questions.excludedAnswerableNoCorrectEvidence, 3)
  assert.equal(result.questions.metricDenominator, 6)
  assert.equal(result.evidence.entries, 11)
  assert.equal(result.evidence.validSessionEntries, 9)
  assert.equal(result.evidence.malformed, 1)
  assert.equal(result.evidence.unknownSession, 1)
  assert.equal(result.evidence.turnOutOfRange, 1)
  assert.equal(result.evidence.affectedQuestions, 3)
  assert.equal(result.evidence.noEvidenceQuestions, 1)
  assert.equal(result.evidence.noValidSessionQuestions, 3)
  for (const ranker of ['bm25', 'fusion', 'literal', 'hybrid']) {
    const m = result.rankers[ranker]
    assert.equal(m.n, 6)
    assert.deepEqual(Object.fromEntries(Object.entries(m.byType).map(([k, v]) => [k, v.n])), { 1: 1, 2: 1, 3: 1, 4: 3 })
    assert.equal(m.emptyReturn.answerable.n, 9)
    assert.equal(m.emptyReturn.adversarial.n, 2)
    assert.equal(m.adversarialFirstEvidence.n, 2 - m.emptyReturn.adversarial.empty)
    assert.equal(m.firstWrong.n, 9 - m.emptyReturn.answerable.empty)
    for (const k of LOCOMO_K) {
      for (const metric of ['recall_any', 'recall_all', 'ndcg_any']) assert.equal(typeof m[`${metric}@${k}`], 'number')
    }
  }
  for (const ranker of ['bm25', 'fusion']) {
    assert.equal(result.rankers[ranker]['recall_any@5'], 1, '完整排序在五篇内覆盖所有正确会话')
    assert.equal(result.rankers[ranker]['recall_all@10'], 1)
    assert.equal(result.rankers[ranker].emptyReturn.adversarial.empty, 0)
  }
  assert.deepEqual(result.rankers.bm25.adversarialFirstEvidence, { n: 2, hit: 1, rate: 0.5 })
  assert.equal(result.data.path, 'invented.json')
  assert.ok(!path.posix.isAbsolute(result.data.path) && !path.win32.isAbsolute(result.data.path))
  assert.doesNotMatch(JSON.stringify(result), /[A-Za-z]:[\\\\/]/)
  assert.doesNotMatch(JSON.stringify(result), /"path"\s*:\s*"\//)
  assert.deepEqual(JSON.parse(fs.readFileSync(out, 'utf8')), result)
})

test('LoCoMo 第 5 类：空返回单独计，非空首位证据率使用非空分母', (t) => {
  const dir = tmpDir('whale-locomo-adversarial-')
  t.after(() => safeRemove(dir, { maxRetries: 5, retryDelay: 100 }))
  const input = path.join(dir, 'invented.json')
  const only = [structuredClone(fixture[1])]
  only[0].qa = [only[0].qa[1]]
  writeFixture(input, only)
  const res = runEval(input, ['--rankers', 'literal,hybrid', '--json'])
  assert.equal(res.status, 0, res.stderr)
  const result = JSON.parse(res.stdout)
  assert.equal(result.questions.metricDenominator, 0)
  for (const ranker of ['literal', 'hybrid']) {
    const m = result.rankers[ranker]
    assert.equal(m.n, 0)
    assert.equal(m['recall_any@5'], null, '对抗题不进入 1–4 类指标')
    assert.equal(m.emptyReturn.answerable.n, 0)
    assert.equal(m.emptyReturn.adversarial.n, 1)
    assert.equal(m.adversarialFirstEvidence.n, 1 - m.emptyReturn.adversarial.empty)
    if (m.adversarialFirstEvidence.n) assert.ok([0, 1].includes(m.adversarialFirstEvidence.hit))
    else assert.equal(m.adversarialFirstEvidence.rate, null)
  }
})

test('LoCoMo 第 5 类：证据排第二而首位错误时，首位命中仍是 0', (t) => {
  const dir = tmpDir('whale-locomo-adversarial-second-')
  t.after(() => safeRemove(dir))
  const input = path.join(dir, 'invented.json')
  const item = {
    conversation: {
      speaker_a: 'Alice', speaker_b: 'Bob',
      session_1_date_time: '2026-01-01', session_1: [{ speaker: 'Alice', dia_id: 'D1:1', text: 'A red bicycle is in the garage.' }],
      session_2_date_time: '2026-01-02', session_2: [{ speaker: 'Alice', dia_id: 'D2:1', text: 'Basil grows on the balcony.' }],
      session_3_date_time: '2026-01-03', session_3: [{ speaker: 'Bob', dia_id: 'D3:1', text: 'The museum is quiet.' }]
    },
    qa: [{ question: 'red bicycle basil', answer: '', adversarial_answer: 'No information', evidence: ['D2:1'], category: 5 }]
  }
  assert.deepEqual(bm25Ranking(buildCorpus(item).docs, item.qa[0].question).slice(0, 2), [0, 1], '固定夹具的错误文档第一、证据第二')
  writeFixture(input, [item])
  const res = runEval(input, ['--rankers', 'bm25', '--json'])
  assert.equal(res.status, 0, res.stderr)
  const m = JSON.parse(res.stdout).rankers.bm25
  assert.deepEqual(m.adversarialFirstEvidence, { n: 1, hit: 0, rate: 0 })
})

test('LoCoMo 输入校验：错误包含文件、对话序号和字段位置', (t) => {
  const dir = tmpDir('whale-locomo-validation-')
  t.after(() => safeRemove(dir))
  const input = path.join(dir, 'bad.json')
  const bad = structuredClone(fixture)
  delete bad[1].qa[0].question
  writeFixture(input, bad)
  const res = runEval(input, ['--rankers', 'bm25'])
  assert.notEqual(res.status, 0)
  assert.ok(res.stderr.includes(input))
  assert.match(res.stderr, /第 2 段对话：qa\[0\]\.question 必须是非空字符串/)
  assert.throws(() => validateConversation({ conversation: {}, qa: [] }, 'invented.json', 2), /invented\.json：第 3 段对话：conversation\.speaker_a/)

  for (const [name, mutate, pattern] of [
    ['category', x => { x[0].qa[0].category = 6 }, /qa\[0\]\.category 必须是 1 到 5/],
    ['evidence', x => { x[0].qa[0].evidence = [1] }, /qa\[0\]\.evidence 必须是字符串数组/],
    ['date', x => { delete x[0].conversation.session_1_date_time }, /session_1_date_time 必须是非空字符串/],
    ['turn', x => { x[0].conversation.session_1[0].text = null }, /session_1\[0\]\.text 必须是字符串/]
  ]) {
    const value = structuredClone(fixture)
    mutate(value)
    writeFixture(input, value)
    const checked = runEval(input, ['--rankers', 'bm25'])
    assert.notEqual(checked.status, 0, name)
    assert.match(checked.stderr, pattern)
  }
  fs.writeFileSync(input, '[{},]')
  const syntax = runEval(input)
  assert.notEqual(syntax.status, 0)
  assert.match(syntax.stderr, /bad\.json/)
})

test('LoCoMo 会话键：编号必须是正安全整数、数值唯一且使用规范形式', () => {
  const duplicate = structuredClone(fixture[0])
  duplicate.conversation.session_01 = [{ speaker: 'Alice', dia_id: 'D1:1', text: 'different content' }]
  duplicate.conversation.session_01_date_time = '2026-01-01'
  assert.throws(() => validateConversation(duplicate), /会话编号 1 数值重复/)

  const nonCanonical = structuredClone(fixture[0])
  nonCanonical.conversation.session_01 = nonCanonical.conversation.session_1
  nonCanonical.conversation.session_01_date_time = nonCanonical.conversation.session_1_date_time
  delete nonCanonical.conversation.session_1
  delete nonCanonical.conversation.session_1_date_time
  assert.throws(() => validateConversation(nonCanonical), /规范形式 session_1/)

  for (const key of ['session_0', 'session_9007199254740992']) {
    const invalid = structuredClone(fixture[0])
    invalid.conversation[key] = invalid.conversation.session_1
    invalid.conversation[`${key}_date_time`] = invalid.conversation.session_1_date_time
    delete invalid.conversation.session_1
    delete invalid.conversation.session_1_date_time
    assert.throws(() => validateConversation(invalid), /正的安全整数/)
  }
  assert.deepEqual(parseEvidence(['D30:05'], [{ id: 'session_30', number: 30, turnCount: 5 }]), {
    correctDocs: ['session_30'], issues: []
  }, '文档键禁止前导零不影响证据轮次前导零')
})

test('LoCoMo 命令行：重复 --data 立即报错，两个输入和覆盖目标都保持原样', (t) => {
  const dir = tmpDir('whale-locomo-duplicate-data-')
  t.after(() => safeRemove(dir))
  const first = path.join(dir, 'first.json')
  const second = path.join(dir, 'second.json')
  writeFixture(first, [fixture[0]])
  writeFixture(second, [fixture[1]])
  const beforeFirst = fs.readFileSync(first, 'utf8')
  const beforeSecond = fs.readFileSync(second, 'utf8')
  for (const args of [
    ['--data', first, '--data', second],
    [`--data=${first}`, `--data=${second}`],
    ['--data', first, `--data=${second}`],
    [`--data=${first}`, '--data', second]
  ]) {
    const res = spawnSync(process.execPath, [script, ...args, '--out', first, '--rankers', 'bm25'], { encoding: 'utf8', timeout: 30000 })
    assert.notEqual(res.status, 0)
    assert.match(res.stderr, /--data 只能指定一次/)
    assert.equal(fs.readFileSync(first, 'utf8'), beforeFirst)
    assert.equal(fs.readFileSync(second, 'utf8'), beforeSecond)
  }
})

test('LoCoMo 命令行：拒绝覆盖输入的规范化路径、硬链接和符号链接', (t) => {
  const dir = tmpDir('whale-locomo-path-')
  t.after(() => safeRemove(dir))
  const input = path.join(dir, 'input.json')
  writeFixture(input, [fixture[1]])
  const original = fs.readFileSync(input, 'utf8')
  const targets = [input, path.join(dir, '.', 'input.json')]
  const hard = path.join(dir, 'hard.json')
  fs.linkSync(input, hard)
  targets.push(hard)
  const link = path.join(dir, 'link.json')
  try {
    fs.symlinkSync(input, link)
    targets.push(link)
  } catch (error) {
    if (!['EPERM', 'EACCES'].includes(error.code)) throw error
  }
  for (const out of targets) {
    const res = runEval(input, ['--rankers', 'bm25', '--out', out])
    assert.notEqual(res.status, 0)
    assert.match(res.stderr, /--out 不能覆盖 --data/)
    assert.equal(fs.readFileSync(input, 'utf8'), original)
  }
})

test('LoCoMo 流式读取：提前结束后不解析下一段，文件句柄真正关闭', async (t) => {
  const dir = tmpDir('whale-locomo-stream-')
  t.after(() => safeRemove(dir, { maxRetries: 5, retryDelay: 100 }))
  const input = path.join(dir, 'stream.json')
  const value = [fixture[0], { bad: true }]
  writeFixture(input, value)
  const originalCreate = fs.createReadStream
  let stream
  fs.createReadStream = (...args) => {
    stream = originalCreate(...args)
    return stream
  }
  try {
    for await (const row of readLocomo(input)) {
      assert.equal(row.conversationIndex, 0)
      break
    }
  } finally {
    fs.createReadStream = originalCreate
  }
  assert.equal(stream.destroyed, true)
  assert.equal(stream.closed, true, 'Windows + Node 20 清理前必须已关闭')
})

test('LoCoMo 报告：所有表格从结果 JSON 生成，LF/CRLF 幂等且 --check 通过', (t) => {
  const dir = tmpDir('whale-locomo-report-')
  t.after(() => safeRemove(dir, { maxRetries: 5, retryDelay: 100 }))
  const input = path.join(dir, 'invented.json')
  writeFixture(input, [fixture[1]])
  const res = runEval(input, ['--rankers', 'bm25,fusion,literal,hybrid', '--json'])
  assert.equal(res.status, 0, res.stderr)
  const result = JSON.parse(res.stdout)
  const template = fs.readFileSync(path.join(root, 'docs/reports/locomo-zh.md'), 'utf8')
  const rendered = renderLocomoReport(result, template)
  assert.match(rendered, /recall_any@5/)
  assert.doesNotMatch(rendered, /<!-- generated:main -->\n未做/)
  assert.equal(renderLocomoReport(result, rendered), rendered)
  const lf = rendered.replace(/\r\n/g, '\n')
  const crlf = lf.replace(/\n/g, '\r\n')
  assert.equal(renderLocomoReport(result, crlf), crlf)
  const changed = structuredClone(result)
  changed.rankers.bm25['recall_any@5'] = 0.123456789
  assert.notEqual(renderLocomoReport(changed, rendered), rendered)
  assert.match(renderLocomoReport(changed, rendered), /0\.1235 \(n=1\)/)

  // 仓库交付的报告和正式结果也必须逐字一致；这里不需要真实数据文件。
  const savedResult = JSON.parse(fs.readFileSync(path.join(root, 'docs/reports/locomo-results.json'), 'utf8'))
  const savedReport = fs.readFileSync(path.join(root, 'docs/reports/locomo-zh.md'), 'utf8')
  assert.equal(renderLocomoReport(savedResult, savedReport), savedReport)
  const check = spawnSync(process.execPath, [path.join(root, 'tools/render-locomo-report.mjs'), '--check'], { encoding: 'utf8', timeout: 30000 })
  assert.equal(check.status, 0, check.stderr)
})

test('LoCoMo 报告：单排序和双排序都能生成并通过 --check，仅排序明确未写库', (t) => {
  const savedResult = JSON.parse(fs.readFileSync(path.join(root, 'docs/reports/locomo-results.json'), 'utf8'))
  const savedReport = fs.readFileSync(path.join(root, 'docs/reports/locomo-zh.md'), 'utf8')
  for (const selected of [['bm25'], ['bm25', 'literal']]) {
    const result = structuredClone(savedResult)
    result.config.rankers = selected
    result.rankers = Object.fromEntries(selected.map(ranker => [ranker, result.rankers[ranker]]))
    if (!selected.includes('literal') && !selected.includes('hybrid')) result.conversations.experiences = 0
    const rendered = renderLocomoReport(result, savedReport)
    assert.equal(renderLocomoReport(result, rendered), rendered)
    if (selected.length === 1) assert.match(rendered, /否（仅完整排序，没有调用写接口或创建临时库）/)
    else assert.match(rendered, /是（literal 需要临时库）/)
    // 开头那句、耗时说明和复现命令都按本次实际运行的排序生成，不再写死四种
    const names = selected.map(ranker => '`' + ranker + '`').join('、')
    assert.ok(rendered.includes(`${selected.length === 1 ? '一' : '两'}种排序基线（${names}）`), '开头那句应写实际运行的排序')
    assert.ok(rendered.includes(`--rankers ${selected.join(',')} `), '复现命令应写实际运行的排序')
    assert.ok(!rendered.includes('bm25,fusion,literal,hybrid'), '只跑部分排序时不能再出现四种排序的复现命令')
    assert.ok(rendered.includes(selected.length === 1 ? '这次没有建库' : '建库、召回和临时目录清理'), '耗时说明应跟是否建库一致')

    const dir = tmpDir(`whale-locomo-report-${selected.length}-`)
    t.after(() => safeRemove(dir))
    fs.mkdirSync(path.join(dir, 'tools/lib'), { recursive: true })
    fs.mkdirSync(path.join(dir, 'docs/reports'), { recursive: true })
    const renderer = path.join(dir, 'tools/render-locomo-report.mjs')
    const resultPath = path.join(dir, 'docs/reports/locomo-results.json')
    const reportPath = path.join(dir, 'docs/reports/locomo-zh.md')
    fs.copyFileSync(path.join(root, 'tools/render-locomo-report.mjs'), renderer)
    fs.copyFileSync(path.join(root, 'tools/lib/is-main.mjs'), path.join(dir, 'tools/lib/is-main.mjs'))
    fs.writeFileSync(resultPath, JSON.stringify(result))
    fs.writeFileSync(reportPath, rendered)
    const check = () => spawnSync(process.execPath, [renderer, '--check'], { encoding: 'utf8', timeout: 30000 })
    assert.equal(check().status, 0, `${selected.join(',')} 的 --check 应通过`)
    fs.writeFileSync(reportPath, rendered.replace('recall_any@5', 'recall_any@5（被改动）'))
    assert.equal(check().status, 1, '内容被改动后 --check 必须失败')
    fs.writeFileSync(reportPath, rendered.replace(`--rankers ${selected.join(',')} `, '--rankers bm25,fusion,literal,hybrid '))
    assert.equal(check().status, 1, '复现命令被改动后 --check 必须失败')
  }
  // 选了 literal、但输入里没有任何可写入的经历：不能说「实际写库」
  const empty = structuredClone(savedResult)
  empty.config.rankers = ['literal']
  empty.rankers = { literal: empty.rankers.literal }
  empty.conversations.experiences = 0
  const emptyReport = renderLocomoReport(empty, savedReport)
  assert.match(emptyReport, /否（选了 literal，但输入里没有可写入的经历）/)
  assert.ok(emptyReport.includes('这次没有建库'))
  const missing = structuredClone(savedResult)
  missing.config.rankers = ['bm25', 'fusion']
  missing.rankers = { bm25: missing.rankers.bm25 }
  assert.throws(() => renderLocomoReport(missing, savedReport), /缺少 config\.rankers 声明的排序结果：fusion/)
})

test('LoCoMo search：组按 session_N 的 N 对回会话下标，编号不连续、长会话多段只算一次、空库空排名', (t) => {
  const conversation = {
    sample_id: 'invented-search', qa: [],
    conversation: {
      speaker_a: 'Alice', speaker_b: 'Bob',
      session_10_date_time: '1:05 pm on 2 March, 2024', session_10: [{ speaker: 'Bob', dia_id: 'D10:1', text: 'bicycle '.repeat(300).trim() }],
      session_7_date_time: '12:05 pm on 1 March, 2024', session_7: [{ speaker: 'Alice', dia_id: 'D7:1', text: 'We visited the quiet museum.' }],
      session_1_date_time: '12:05 am on 29 February, 2024', session_1: [{ speaker: 'Alice', dia_id: 'D1:1', text: 'I planted basil.' }]
    }
  }
  const docs = buildCorpus(conversation).docs
  assert.deepEqual(docs.map(doc => doc.id), ['session_1', 'session_7', 'session_10'])
  const dir = tmpDir('whale-locomo-search-map-')
  t.after(() => safeRemove(dir))
  const store = writeConversationStore(docs, dir, { ...SEARCH_STORE_OPTIONS, label: 'conversation 1' })
  const rows = fs.readFileSync(path.join(store.memoryDir, 'self-experience.jsonl'), 'utf8').trim().split('\n').map(JSON.parse)
  assert.deepEqual(rows.map(row => row.then.state.episode), ['s001', 's007', 's010', 's010'])
  assert.deepEqual(searchRanking('museum', docs, store), [1], 's007 对回下标 1，不是 7')
  assert.deepEqual(searchRanking('bicycle', docs, store), [2], '一篇会话拆成两条经历也只占一个名次')
  assert.deepEqual(searchRanking('basil museum bicycle', docs, store), [2, 0, 1])
  assert.deepEqual(searchRanking('dragon', docs, store), [])

  const emptyDocs = buildCorpus({ ...conversation, conversation: {
    speaker_a: 'Alice', speaker_b: 'Bob', session_1_date_time: '12:05 am on 29 February, 2024', session_1: []
  } }).docs
  const emptyDir = tmpDir('whale-locomo-search-empty-')
  t.after(() => safeRemove(emptyDir))
  const emptyStore = writeConversationStore(emptyDocs, emptyDir, { ...SEARCH_STORE_OPTIONS, label: 'conversation 2' })
  assert.equal(emptyStore.experiences, 0)
  assert.deepEqual(searchRanking('museum', emptyDocs, emptyStore), [])

  const plainDir = tmpDir('whale-locomo-search-plain-')
  t.after(() => safeRemove(plainDir))
  const plain = writeConversationStore(docs, plainDir, { label: 'conversation 1' })
  assert.throws(() => searchRanking('museum', docs, plain), /会话序号/, '库没开 episode 就报错，不悄悄按经历排')
})

test('LoCoMo search 命令行：第 5 类单列，证据会话口径不变；只选 search 也记写入经历数，加 search 不改 literal', (t) => {
  const dir = tmpDir('whale-locomo-search-cli-')
  t.after(() => safeRemove(dir))
  const input = path.join(dir, 'invented.json')
  writeFixture(input)
  const run = rankers => {
    const res = runEval(input, ['--rankers', rankers, '--json'])
    assert.equal(res.status, 0, res.stderr)
    const result = JSON.parse(res.stdout)
    for (const ranker of Object.keys(result.rankers)) delete result.rankers[ranker].recallMs
    return result
  }
  const result = run('bm25,search')
  assert.equal(result.conversations.experiences, 4, '只选 search 时经历数来自 search 的库')
  assert.match(result.config.searchRule, /session_N 的 N/)
  const m = result.rankers.search
  assert.equal(m.n, 6)
  close(m['recall_any@5'], 5 / 6)
  close(m['recall_all@10'], 5 / 6)
  assert.deepEqual(m.emptyReturn.adversarial, { n: 2, empty: 2, rate: 1 }, '两道对抗题都没有正分会话')
  assert.deepEqual(m.adversarialFirstEvidence, { n: 0, hit: 0, rate: null })
  assert.equal(m.emptyReturn.answerable.n, 9)
  assert.equal(m.emptyReturn.answerable.empty, 3)
  assert.equal(m.firstWrong.n, 6)
  const both = run('literal,search')
  assert.deepEqual(both.rankers.literal, run('literal').rankers.literal, 'search 另建库，literal 的结果不变')
  assert.deepEqual(both.rankers.search, m)
})

test('LoCoMo 报告：选了 search 时写库说明带上它，复现命令照实际排序', () => {
  const savedResult = JSON.parse(fs.readFileSync(path.join(root, 'docs/reports/locomo-results.json'), 'utf8'))
  const savedReport = fs.readFileSync(path.join(root, 'docs/reports/locomo-zh.md'), 'utf8')
  const result = structuredClone(savedResult)
  result.config.rankers = ['bm25', 'search']
  result.rankers = { bm25: result.rankers.bm25, search: structuredClone(result.rankers.literal) }
  const rendered = renderLocomoReport(result, savedReport)
  assert.match(rendered, /是（search 需要临时库）/)
  assert.ok(rendered.includes('--rankers bm25,search '))
  assert.doesNotMatch(rendered, /全部四种排序|选择 `literal` 或 `hybrid` 时才/)
  assert.match(rendered, /- `search`：每段对话单独建库/)
  assert.doesNotMatch(rendered, /- `(literal|hybrid|fusion)`：/)
  result.config.rankers = ['search']
  const onlySearch = renderLocomoReport(result, rendered)
  assert.match(onlySearch, /一种排序基线（`search`）/)
  assert.match(onlySearch, /--rankers search /)
  assert.match(onlySearch, /`search` 需要临时隔离库/)
  assert.doesNotMatch(onlySearch, /- `bm25`：/)
  result.config.rankers = ['bm25', 'search']
  assert.match(rendered, /\| `search` \|/)
  assert.equal(renderLocomoReport(result, rendered), rendered)
  result.conversations.experiences = 0
  assert.match(renderLocomoReport(result, savedReport), /否（选了 search，但输入里没有可写入的经历）/)
})
