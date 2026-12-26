// 端到端问答评测工具（tools/eval-e2e.mjs）。模型是本机 node:http 起的假服务，不联网、不调真模型；数据全是虚构的。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import http from 'node:http'
import os from 'node:os'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { searchMemory } from '../packages/core/lib/memory-search.js'
import { main } from '../tools/eval-e2e.mjs'
import { deterministicExperienceId, locomoQuestions, locomoSplit, normalizeExperienceIds } from '../tools/lib/e2e-materials.mjs'
import { PROMPTS, PROMPT_DIR, judgeSpec, legacyAnswerHash, loadPrompts, parseLabel, readerPrompt, runQa, scoreArms, sha256 } from '../tools/lib/e2e-qa.mjs'

const tmp = (t, prefix) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }))
  return dir
}
const readRows = (file) => fs.existsSync(file) ? fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) : []
const quiet = () => {}

// ---------- 虚构数据 ----------
const turn = (role, content) => ({ role, content })
const LME = [
  {
    question_id: 'inv-lamp', question_type: 'single-session-user', question: 'What color is the lighthouse lamp I painted?', answer: 'green',
    question_date: '2024/03/10 (Sun) 09:00', haystack_session_ids: ['answer_lamp_1', 'garden_2', 'bike_3'],
    haystack_dates: ['2024/03/01 (Fri) 10:00', '2024/03/02 (Sat) 11:00', '2024/03/03 (Sun) 12:00'],
    haystack_sessions: [
      [turn('user', 'I painted the lighthouse lamp green last weekend.'), turn('assistant', 'Green sounds lovely for a lamp.')],
      [turn('user', 'My garden has tulips and a small pond.'), turn('assistant', 'Tulips are great in spring.')],
      [turn('user', 'I fixed the chain on my bike.'), turn('assistant', 'Nice repair work.')]
    ],
    answer_session_ids: ['answer_lamp_1']
  },
  {
    question_id: 'inv-trip', question_type: 'temporal-reasoning', question: 'How many days after the pond cleaning did I go hiking?', answer: '3 days',
    question_date: '2024/04/20 (Sat) 09:00', haystack_session_ids: ['answer_pond_1', 'answer_hike_2'],
    haystack_dates: ['2024/04/01 (Mon) 10:00', '2024/04/04 (Thu) 10:00'],
    haystack_sessions: [
      [turn('user', 'Today I cleaned the pond in my garden.')],
      [turn('user', 'I went hiking on the ridge trail today.'), turn('assistant', 'Ridge trails have great views.')]
    ],
    answer_session_ids: ['answer_pond_1', 'answer_hike_2']
  },
  {
    question_id: 'inv-boat_abs', question_type: 'single-session-user', question: 'What is the name of my sailboat?', answer: 'The user never mentioned a sailboat.',
    question_date: '2024/05/01 (Wed) 09:00', haystack_session_ids: ['kite_1'], haystack_dates: ['2024/04/28 (Sun) 10:00'],
    haystack_sessions: [[turn('user', 'I flew a red kite at the beach.')]], answer_session_ids: []
  }
]
const LOCOMO = [{
  sample_id: 'conv-inv',
  conversation: {
    speaker_a: 'Ann', speaker_b: 'Bo',
    session_1_date_time: '1:56 pm on 8 May, 2023',
    session_1: [{ speaker: 'Ann', dia_id: 'D1:1', text: 'I adopted a grey cat named Pebble.' }, { speaker: 'Bo', dia_id: 'D1:2', text: 'I started learning the violin.', blip_caption: 'a violin on a chair' }],
    session_2_date_time: '10:15 am on 12 May, 2023',
    session_2: [{ speaker: 'Bo', dia_id: 'D2:1', text: 'My violin teacher is very patient.' }, { speaker: 'Ann', dia_id: 'D2:2', text: 'Pebble knocked over my plant.' }]
  },
  qa: [
    { question: "What is the name of Ann's cat?", answer: 'Pebble', evidence: ['D1:1'], category: 4 },
    { question: 'What instrument is Ann learning?', adversarial_answer: 'violin', evidence: ['D1:2'], category: 5 }
  ]
}]

function writeData(dir) {
  const lme = path.join(dir, 'lme.jsonl')
  fs.writeFileSync(lme, LME.map((q) => JSON.stringify(q)).join('\n') + '\n')
  const locomo = path.join(dir, 'locomo10.json')
  fs.writeFileSync(locomo, JSON.stringify(LOCOMO))
  return { lme, locomo }
}

// ---------- 本机假模型 ----------
// max_tokens 10 当判卷，回 judgeReply(body)；其余当作答。failReader(body) 为真时作答回 500；
// statusFor(req, body) 返回 [状态码, 回包] 时照它回；delay 毫秒后才回；omitUsage 时不带 usage。记最多同时在途几个请求
async function fakeModel(t, { judgeReply = () => 'yes', failReader = () => false, statusFor = () => null, delay = 0, omitUsage = false } = {}) {
  const requests = []
  const stats = { inflight: 0, maxInflight: 0 }
  const server = http.createServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', async () => {
      const body = JSON.parse(raw)
      requests.push({ url: req.url, auth: req.headers.authorization, body, raw })
      stats.inflight++
      stats.maxInflight = Math.max(stats.maxInflight, stats.inflight)
      if (delay) await new Promise((r) => setTimeout(r, delay))
      stats.inflight--
      const special = statusFor(req, body)
      if (special) { res.writeHead(special[0]); res.end(special[1]); return }
      const judge = body.max_tokens === 10
      if (!judge && failReader(body)) { res.writeHead(500); res.end('boom'); return }
      const content = judge ? judgeReply(body) : `Answer: ${body.messages[0].content.length % 7 === 0 ? 'unsure' : 'green'}`
      const promptTokens = Math.ceil(body.messages[0].content.length / 4)
      res.writeHead(200, { 'Content-Type': 'application/json' })
      res.end(JSON.stringify({ model: body.model, system_fingerprint: 'fp-test', choices: [{ message: { content }, finish_reason: 'stop' }],
        ...(omitUsage ? {} : { usage: { prompt_tokens: promptTokens, completion_tokens: judge ? 1 : 5, prompt_cache_hit_tokens: 0, prompt_cache_miss_tokens: promptTokens } }) }))
    })
  })
  await new Promise((r) => server.listen(0, '127.0.0.1', r))
  t.after(() => new Promise((r) => server.close(r)))
  return { requests, stats, baseUrl: `http://127.0.0.1:${server.address().port}/v1` }
}
const envFor = (baseUrl, extra = {}) => ({ THEN_LATER_E2E_BASE_URL: baseUrl, THEN_LATER_E2E_API_KEY: 'test-key-not-real', THEN_LATER_E2E_ANSWER_MODEL: 'fake-answer', THEN_LATER_E2E_JUDGE_MODEL: 'fake-judge', THEN_LATER_E2E_PRICE_INPUT: '0.1', THEN_LATER_E2E_PRICE_OUTPUT: '0.2', ...extra })
const PRICES = { input: 0.1, cachedInput: 0.1, output: 0.2 }

test('提示文件按 sha256 读进来；换行被改成 CRLF 就拒绝', (t) => {
  const prompts = loadPrompts('longmemeval')
  assert.equal(Object.keys(prompts).length, 6)
  for (const [name, text] of Object.entries(prompts)) assert.equal(sha256(text), PROMPTS[name])
  assert.equal(prompts['longmemeval-reader.txt'].split('{}').length, 4)
  const dir = tmp(t, 'whale-e2e-prompts-')
  for (const name of Object.keys(PROMPTS)) fs.copyFileSync(path.join(PROMPT_DIR, name), path.join(dir, name))
  loadPrompts('locomo', dir)
  const f = path.join(dir, 'locomo-judge-adversarial.txt')
  fs.writeFileSync(f, fs.readFileSync(f, 'utf8').replace(/\n/g, '\r\n'))
  assert.throws(() => loadPrompts('locomo', dir), /sha256 对不上/)
})

test('判卷解析：LongMemEval 含 yes 算对；LoCoMo 整句 yes/no，别的记无法解析', () => {
  assert.equal(parseLabel('contains-yes', 'Yes.'), true)
  assert.equal(parseLabel('contains-yes', 'no, but yes-ish'), true)
  assert.equal(parseLabel('contains-yes', 'No'), false)
  assert.equal(parseLabel('exact', ' Yes. '), true)
  assert.equal(parseLabel('exact', 'no'), false)
  assert.equal(parseLabel('exact', 'yes, partly'), null)
})

test('LoCoMo 转成 LongMemEval 形状：两人都记 user、带说话人和图片说明、问题日期是最后一段的第二天中午；分集按 sha256 首位', () => {
  const rows = locomoQuestions(LOCOMO)
  assert.equal(rows.length, 2)
  assert.deepEqual(rows.map((r) => r.question_id), ['locomo-conv-inv-0', 'locomo-conv-inv-1'])
  assert.deepEqual(rows[0].haystack_dates, ['2023/05/08 (Mon) 13:56', '2023/05/12 (Fri) 10:15'])
  assert.equal(rows[0].question_date, '2023/05/13 (Sat) 12:00')
  assert.deepEqual(rows[0].haystack_sessions[0][1], { role: 'user', content: 'Bo: I started learning the violin. [shares a photo: a violin on a chair]' })
  assert.equal(rows[1].answer, '')
  assert.equal(rows[1].adversarial_answer, 'violin')
  // 分集：conv-inv 第 i 题的 sha256 首位是 0:2 1:4 2:c 3:5 4:b 5:5 6:6 7:b 8:9 9:b 10:0 11:9 12:d 13:1。
  // 第 1 题（首位 4）、第 2、4 题（c、b）设成第 5 类；第 10、13 题（0、1）设成第 4 类；其余第 2 类，哪个集都不进
  const cats = { 1: 5, 2: 5, 4: 5, 10: 4, 13: 4 }
  const many = [{ ...LOCOMO[0], qa: Array.from({ length: 14 }, (_, i) => ({ question: `Q${i}?`, answer: 'x', adversarial_answer: 'y', category: cats[i] ?? 2 })) }]
  const all = locomoQuestions(many)
  for (const [i, h] of Object.entries({ 1: '4', 2: 'c', 4: 'b', 10: '0', 13: '1' })) assert.equal(sha256(all[i].question_id)[0], h)
  const ids = (split) => locomoSplit(all, split).map((r) => r.question_id.replace('locomo-conv-inv-', ''))
  assert.deepEqual(ids('block'), ['1'])
  assert.deepEqual(ids('pass'), ['10', '13'])
  assert.deepEqual(ids('calib'), ['4', '2'])   // 按题号的 sha256 排序：b… 在 c… 前
  assert.equal(ids('all').length, 14)
  const prompts = loadPrompts('locomo')
  const adv = judgeSpec('locomo', prompts, rows[1], 'Ann is learning the violin.')
  assert.equal(adv.which, 'adversarial')
  assert.match(adv.prompt, /That detail is:\n\nviolin\n\nQuestion: What instrument is Ann learning\?\n\nResponse: Ann is learning the violin\./)
  assert.equal(judgeSpec('locomo', prompts, rows[0], 'Pebble').which, 'default')
})

test('作答提示：渲染文本整段放进历史；会话 id 按日期排、去掉 has_answer、按 Python json 写', () => {
  const template = loadPrompts('longmemeval')['longmemeval-reader.txt']
  const q = { ...LME[0], haystack_sessions: [[{ role: 'user', content: 'Café “lamp”', has_answer: true }], [turn('user', 'b')], [turn('user', 'c')]] }
  const p = readerPrompt(template, q, { sessions: ['bike_3', 'answer_lamp_1'] })
  assert.ok(p.indexOf('### Session 1:\nSession Date: 2024/03/01 (Fri) 10:00') < p.indexOf('### Session 2:\nSession Date: 2024/03/03 (Sun) 12:00'))
  assert.ok(p.includes('[{"role": "user", "content": "Caf\\u00e9 \\u201clamp\\u201d"}]'))
  assert.ok(!p.includes('has_answer'))
  assert.ok(p.endsWith('Current Date: 2024/03/10 (Sun) 09:00\nQuestion: What color is the lighthouse lamp I painted?\nAnswer (step by step):'))
  const t2 = readerPrompt(template, q, { text: 'RECORDS' })
  assert.ok(t2.includes('History Chats:\n\n\nRECORDS\n\n\nCurrent Date:'))
})

test('materials：两种材料；同一份数据重建出来逐字节相同，已有的库沿用', async (t) => {
  const dir = tmp(t, 'whale-e2e-mat-')
  const { lme, locomo } = writeData(dir)
  const run = (args) => main(['materials', ...args], {}, { log: quiet })
  assert.equal(await run([`--dataset=longmemeval`, `--data=${lme}`, '--arm=bm25', '--k=2', `--out=${path.join(dir, 'bm25.jsonl')}`]), 0)
  const bm25 = readRows(path.join(dir, 'bm25.jsonl'))
  assert.deepEqual(bm25.map((r) => r.question_id), LME.map((q) => q.question_id))
  assert.equal(bm25[0].sessions[0], 'answer_lamp_1')
  assert.equal(bm25[0].sessions.length, 2)
  for (const name of ['a', 'b']) {
    assert.equal(await run([`--dataset=longmemeval`, `--data=${lme}`, '--arm=search', `--stores=${path.join(dir, 'stores-' + name)}`, `--out=${path.join(dir, `search-${name}.jsonl`)}`]), 0)
  }
  const a = fs.readFileSync(path.join(dir, 'search-a.jsonl'))
  assert.ok(a.equals(fs.readFileSync(path.join(dir, 'search-b.jsonl'))))
  const rows = readRows(path.join(dir, 'search-a.jsonl'))
  assert.match(rows[0].text, /^The following are original records\./)
  assert.ok(rows[0].text.endsWith('These records were found by wording and are listed by time.'))
  assert.ok(rows[0].text.includes('I painted the lighthouse lamp green'))
  assert.equal(rows[0].meta.status, 'ok')
  // 库在就沿用：删掉材料再生成一次，不新建库，结果不变
  const logs = []
  await main(['materials', `--dataset=longmemeval`, `--data=${lme}`, '--arm=search', `--stores=${path.join(dir, 'stores-a')}`, `--out=${path.join(dir, 'search-c.jsonl')}`], {}, { log: (s) => logs.push(s) })
  assert.match(logs.join('\n'), /新建库 0 个/)
  assert.ok(a.equals(fs.readFileSync(path.join(dir, 'search-c.jsonl'))))
  await assert.rejects(run([`--dataset=longmemeval`, `--data=${lme}`, '--arm=bm25', `--out=${path.join(dir, 'bm25.jsonl')}`]), /不覆盖/)
  // N1 note；LoCoMo 一段对话只建一份库
  assert.equal(await run([`--dataset=locomo`, `--data=${locomo}`, '--arm=search', '--note=N1', `--stores=${path.join(dir, 'stores-loc')}`, `--out=${path.join(dir, 'loc.jsonl')}`]), 0)
  assert.deepEqual(fs.readdirSync(path.join(dir, 'stores-loc')), ['locomo-conv-inv'])
  assert.match(readRows(path.join(dir, 'loc.jsonl'))[0].text, /They are the only evidence/)
})

test('--note=N1 的材料就是现在英文 memory_search 交出的原文；README 那轮的 A 只差结尾那句', async (t) => {
  const dir = tmp(t, 'whale-e2e-note-')
  const { lme } = writeData(dir)
  const stores = path.join(dir, 'stores')
  for (const note of ['A', 'N1']) {
    assert.equal(await main(['materials', '--dataset=longmemeval', `--data=${lme}`, '--arm=search', `--note=${note}`, `--stores=${stores}`, `--out=${path.join(dir, note + '.jsonl')}`], {}, { log: quiet }), 0)
  }
  const a = readRows(path.join(dir, 'A.jsonl'))
  const n1 = readRows(path.join(dir, 'N1.jsonl'))
  const NOTE_A = 'These records were found by wording and are listed by time.'
  assert.ok(a.some((row) => row.meta.status === 'ok'))
  for (const [i, q] of LME.entries()) {
    const live = searchMemory(path.join(stores, q.question_id, 'memory'), q.question, { allows: () => true, lang: 'en' })
    assert.equal(n1[i].text, live.text)
    if (a[i].meta.status === 'ok') {
      assert.ok(a[i].text.endsWith(NOTE_A))
      assert.equal(a[i].text.slice(0, -NOTE_A.length), n1[i].text.slice(0, n1[i].text.indexOf(NOTE_A)))
    }
  }
})

test('经历 id 后缀固定，去后缀的比较只动 id', () => {
  const id = deterministicExperienceId({ now: new Date('2026-01-01T00:00:00.000Z'), attempt: 0 })
  assert.match(id, /^exp_[0-9a-z]{8}[0-9a-z]{4}$/)
  assert.equal(id, deterministicExperienceId({ now: new Date('2026-01-01T00:00:00.000Z'), attempt: 0 }))
  assert.notEqual(id, deterministicExperienceId({ now: new Date('2026-01-01T00:00:00.000Z'), attempt: 1 }))
  assert.equal(normalizeExperienceIds('(exp_mjuohsgl5w7d) exp_mjuohsglz exp_abc'), '(exp_mjuohsgl) exp_mjuohsgl exp_abc')
})

test('run：没有密钥拒绝真跑，假服务一个请求也没收到；--dry-run 不发请求，给出 token 估计和按给定单价的花费', async (t) => {
  const dir = tmp(t, 'whale-e2e-dry-')
  const { lme } = writeData(dir)
  const mat = path.join(dir, 'bm25.jsonl')
  await main(['materials', '--dataset=longmemeval', `--data=${lme}`, '--arm=bm25', `--out=${mat}`], {}, { log: quiet })
  const fake = await fakeModel(t)
  const args = ['run', '--dataset=longmemeval', `--data=${lme}`, `--materials=${mat}`, `--out=${path.join(dir, 'r1')}`, '--name=base', '--repeat=1']
  await assert.rejects(main(args, envFor(fake.baseUrl, { THEN_LATER_E2E_API_KEY: '' }), { log: quiet }), (e) => e.exitCode === 2 && /没有密钥/.test(e.message))
  assert.equal(fake.requests.length, 0)
  assert.ok(!fs.existsSync(path.join(dir, 'r1', 'config.json')))
  const logs = []
  assert.equal(await main([...args, '--dry-run', '--price-input=0.5', '--price-output=2'], { THEN_LATER_E2E_ANSWER_MODEL: 'fake-answer', THEN_LATER_E2E_JUDGE_MODEL: 'fake-judge' }, { log: (s) => logs.push(s) }), 0)
  assert.equal(fake.requests.length, 0)
  const summary = JSON.parse(fs.readFileSync(path.join(dir, 'r1', 'dry-run.json'), 'utf8'))
  assert.equal(summary.pendingAnswers, 3)
  assert.equal(summary.pendingJudges, 3)
  assert.ok(summary.estimate.answerInputTokens > 0)
  const est = summary.estimate
  assert.equal(summary.estUsd, ((est.answerInputTokens + est.judgeInputTokens) * 0.5 + (est.answerOutputTokens + est.judgeOutputTokens) * 2) / 1e6)
  const reqs = readRows(path.join(dir, 'r1', 'dry-run-requests.jsonl'))
  assert.equal(reqs.length, 3)
  for (const r of reqs) assert.match(r.answerRequest, /^[0-9a-f]{64}$/)
  assert.ok(!fs.existsSync(path.join(dir, 'r1', 'answers.jsonl')))
  assert.match(logs.join('\n'), /推算/)
})

test('run：作答、判卷逐题落盘（请求哈希、回答、usage、判卷结果）；请求体照原样发；score 重算', async (t) => {
  const dir = tmp(t, 'whale-e2e-run-')
  const { lme } = writeData(dir)
  const mat = path.join(dir, 'bm25.jsonl')
  await main(['materials', '--dataset=longmemeval', `--data=${lme}`, '--arm=bm25', `--out=${mat}`], {}, { log: quiet })
  const fake = await fakeModel(t, { judgeReply: (body) => body.messages[0].content.includes('sailboat') ? 'no' : 'Yes.' })
  const out = path.join(dir, 'r1')
  assert.equal(await main(['run', '--dataset=longmemeval', `--data=${lme}`, `--materials=${mat}`, `--out=${out}`, '--name=base', '--repeat=1', '--concurrency=2'], envFor(fake.baseUrl), { log: quiet }), 0)
  const answers = readRows(path.join(out, 'answers.jsonl'))
  const judged = readRows(path.join(out, 'judged.jsonl'))
  assert.equal(answers.length, 3)
  assert.equal(judged.length, 3)
  assert.equal(fake.requests.length, 6)
  for (const r of fake.requests) {
    assert.equal(r.url, '/v1/chat/completions')
    assert.equal(r.auth, 'Bearer test-key-not-real')
    assert.deepEqual(Object.keys(r.body), ['model', 'messages', 'temperature', 'max_tokens', 'stream', 'thinking'])
    assert.deepEqual(r.body.thinking, { type: 'disabled' })
    assert.equal(r.body.temperature, 0)
  }
  const readers = fake.requests.filter((r) => r.body.max_tokens === 800)
  assert.ok(readers.every((r) => r.body.model === 'fake-answer'))
  assert.ok(fake.requests.filter((r) => r.body.max_tokens === 10).every((r) => r.body.model === 'fake-judge'))
  for (const a of answers) {
    const req = readers.find((r) => r.body.messages[0].content.includes(LME.find((q) => q.question_id === a.key).question))
    // 原脚本（qa4、qa5）的作答请求哈希公式，照抄在这里，不调被测函数
    assert.equal(a.answerRequest, sha256(JSON.stringify({ model: 'fake-answer', max: 800, temperature: 0, thinking: 'disabled', prompt: req.body.messages[0].content })))
    assert.equal(a.answerRequest, legacyAnswerHash({ model: 'fake-answer', thinking: 'disabled', prompt: req.body.messages[0].content }))
    assert.equal(a.bodySha256, sha256(req.raw))
    assert.equal(a.usage.prompt_tokens, Math.ceil(req.body.messages[0].content.length / 4))
  }
  const byKey = Object.fromEntries(judged.map((j) => [j.key, j]))
  assert.equal(byKey['inv-boat_abs'].which, 'abs')
  assert.equal(byKey['inv-boat_abs'].label, false)
  assert.equal(byKey['inv-trip'].which, 'temporal')
  assert.equal(byKey['inv-lamp'].label, true)
  // 第二遍；然后 score 跟手算对上
  const out2 = path.join(dir, 'r2')
  assert.equal(await main(['run', '--dataset=longmemeval', `--data=${lme}`, `--materials=${mat}`, `--out=${out2}`, '--name=base', '--repeat=2', '--blind'], envFor(fake.baseUrl), { log: quiet }), 0)
  const scoreFile = path.join(dir, 'score.json')
  assert.equal(await main(['score', '--dataset=longmemeval', `--data=${lme}`, `--materials=${mat}`, `--arm=base=${out},${out2}`, `--out=${scoreFile}`], {}, { log: quiet }), 0)
  const s = JSON.parse(fs.readFileSync(scoreFile, 'utf8'))
  assert.equal(s.arms[0].score, 2)
  assert.equal(s.arms[0].n, 3)
  assert.equal(s.arms[0].byType.abstention.score, 0)
  assert.equal(s.arms[0].byType['temporal-reasoning'].score, 1)
  const prompts = readers.map((r) => Math.ceil(r.body.messages[0].content.length / 4))
  assert.equal(s.arms[0].meanAnswerPromptTokens, prompts.reduce((x, y) => x + y, 0) / prompts.length)
  // verify：自己的目录全对上；改一个回答，判卷哈希就对不上
  assert.equal(await main(['verify', '--dataset=longmemeval', `--data=${lme}`, `--materials=${mat}`, `--answers=${out}`, '--answer-model=fake-answer', '--judge-model=fake-judge'], {}, { log: quiet }), 0)
  const tampered = path.join(dir, 'tampered')
  copyTree(out, tampered)
  const rows = readRows(path.join(tampered, 'answers.jsonl'))
  rows[0].hypothesis += ' (edited)'
  fs.writeFileSync(path.join(tampered, 'answers.jsonl'), rows.map((r) => JSON.stringify(r)).join('\n') + '\n')
  assert.equal(await main(['verify', '--dataset=longmemeval', `--data=${lme}`, `--materials=${mat}`, `--answers=${tampered}`, '--answer-model=fake-answer', '--judge-model=fake-judge'], {}, { log: quiet }), 1)
})

test('run：断了接着跑，已作答、已判卷的题不再请求；配置变了拒绝续跑', async (t) => {
  const dir = tmp(t, 'whale-e2e-resume-')
  const { lme } = writeData(dir)
  const mat = path.join(dir, 'bm25.jsonl')
  await main(['materials', '--dataset=longmemeval', `--data=${lme}`, '--arm=bm25', `--out=${mat}`], {}, { log: quiet })
  let broken = true
  const fake = await fakeModel(t, { failReader: (body) => broken && body.messages[0].content.includes('hiking') })
  const out = path.join(dir, 'r1')
  const questions = new Map(LME.map((q) => [q.question_id, q]))
  const common = { dataset: 'longmemeval', out, name: 'base', repeat: 1, materialsFile: mat, questions, answerModel: 'fake-answer', judgeModel: 'fake-judge', baseUrl: fake.baseUrl, apiKey: 'test-key-not-real', prices: PRICES, retries: 0, sleep: async () => {}, log: quiet }
  const first = await runQa(common)
  assert.equal(first.exitCode, 3)
  assert.equal(readRows(path.join(out, 'answers.jsonl')).length, 2)
  assert.equal(readRows(path.join(out, 'judged.jsonl')).length, 2)
  assert.equal(readRows(path.join(out, 'errors.jsonl')).length, 1)
  assert.ok(!fs.existsSync(path.join(out, 'run.lock')))
  const before = fake.requests.length
  broken = false
  const second = await runQa(common)
  assert.equal(second.exitCode, 0)
  const resumed = fake.requests.slice(before)
  assert.equal(resumed.length, 2)
  assert.ok(resumed.every((r) => r.body.messages[0].content.includes('hiking')))
  const answers = readRows(path.join(out, 'answers.jsonl'))
  assert.equal(new Set(answers.map((a) => a.key)).size, 3)
  assert.equal(answers.length, 3)
  // 全齐以后再跑：一个请求也不发
  const n = fake.requests.length
  assert.equal((await runQa(common)).exitCode, 0)
  assert.equal(fake.requests.length, n)
  // 换了作答模型：配置变了，拒绝
  await assert.rejects(runQa({ ...common, answerModel: 'other-model' }), (e) => e.exitCode === 4 && /配置变了/.test(e.message))
  // 只作答模式不判卷，之后去掉 --answer-only 续跑只判卷
  const out2 = path.join(dir, 'r2')
  assert.equal((await runQa({ ...common, out: out2, answerOnly: true })).exitCode, 0)
  assert.equal(readRows(path.join(out2, 'judged.jsonl')).length, 0)
  const m = fake.requests.length
  assert.equal((await runQa({ ...common, out: out2 })).exitCode, 0)
  assert.ok(fake.requests.slice(m).every((r) => r.body.max_tokens === 10))
  assert.equal(fake.requests.length - m, 3)
})

test('run 和 score：LoCoMo 第 5 类用对抗答案判卷；score 认原脚本格式（作答、判卷分两个目录，usage 在 calls.jsonl）', async (t) => {
  const dir = tmp(t, 'whale-e2e-locomo-')
  const { locomo } = writeData(dir)
  const mat = path.join(dir, 'loc.jsonl')
  await main(['materials', '--dataset=locomo', `--data=${locomo}`, '--arm=search', `--stores=${path.join(dir, 'stores')}`, `--out=${mat}`], {}, { log: quiet })
  const fake = await fakeModel(t, { judgeReply: (body) => body.messages[0].content.includes('false premise') ? 'no' : 'yes' })
  const out = path.join(dir, 'r1')
  assert.equal(await main(['run', '--dataset=locomo', `--data=${locomo}`, `--materials=${mat}`, `--out=${out}`, '--name=A', '--repeat=1'], envFor(fake.baseUrl), { log: quiet }), 0)
  const judged = Object.fromEntries(readRows(path.join(out, 'judged.jsonl')).map((j) => [j.key, j]))
  assert.equal(judged['locomo-conv-inv-1'].which, 'adversarial')
  assert.equal(judged['locomo-conv-inv-1'].label, false)
  assert.equal(judged['locomo-conv-inv-0'].label, true)
  const judgeReq = fake.requests.find((r) => r.body.max_tokens === 10 && r.body.messages[0].content.includes('false premise'))
  assert.match(judgeReq.body.messages[0].content, /That detail is:\n\nviolin\n/)
  // 原脚本格式：作答目录（answers.jsonl 不带 usage，calls.jsonl 里 kind=reader），判卷目录（judged.jsonl 用 question_id）
  const ans = path.join(dir, 'old-ans')
  const jud = path.join(dir, 'old-judge')
  fs.mkdirSync(ans); fs.mkdirSync(jud)
  const ids = ['locomo-conv-inv-0', 'locomo-conv-inv-1']
  fs.writeFileSync(path.join(ans, 'answers.jsonl'), ids.map((id) => JSON.stringify({ key: id, question_id: id, hypothesis: 'x', answerRequest: 'h' })).join('\n') + '\n')
  fs.writeFileSync(path.join(ans, 'calls.jsonl'), ids.map((id, i) => JSON.stringify({ kind: 'reader', key: id, usage: { prompt_tokens: 100 * (i + 1), completion_tokens: 3 } })).join('\n') + '\n')
  fs.writeFileSync(path.join(jud, 'judged.jsonl'), [JSON.stringify({ question_id: ids[0], label: true }), JSON.stringify({ question_id: ids[1], label: null })].join('\n') + '\n')
  const s = scoreArms({ arms: [{ name: 'old', runs: [{ answersDir: ans, judgedDir: jud, label: 'old' }] }, { name: 'new', runs: [{ answersDir: out, judgedDir: out, label: 'new' }] }], prices: { input: 1, cachedInput: 0.1, output: 2 }, expectedKeys: ids })
  assert.equal(s.arms[0].score, 1)
  assert.equal(s.arms[0].unparsed, 1)
  assert.equal(s.arms[0].meanAnswerPromptTokens, 150)
  assert.ok(Math.abs(s.arms[0].estUsd - (300 * 1 + 6 * 2) / 1e6) < 1e-12)
  assert.equal(s.compare.diff, 0)
  assert.equal(s.compare.wins + s.compare.losses + s.compare.ties, 2)
})

test('runQa 直接调用：没密钥、没地址、没判卷模型、没给单价，都在写任何文件之前拒绝', async (t) => {
  const dir = tmp(t, 'whale-e2e-refuse-')
  const { lme } = writeData(dir)
  const mat = path.join(dir, 'bm25.jsonl')
  await main(['materials', '--dataset=longmemeval', `--data=${lme}`, '--arm=bm25', `--out=${mat}`], {}, { log: quiet })
  const out = path.join(dir, 'never')
  const base = { dataset: 'longmemeval', out, name: 'x', repeat: 1, materialsFile: mat, questions: new Map(LME.map((q) => [q.question_id, q])), answerModel: 'a', judgeModel: 'j', baseUrl: 'http://127.0.0.1:9/v1', apiKey: 'k', prices: PRICES, log: quiet }
  for (const [patch, pattern] of [[{ apiKey: null }, /没有密钥/], [{ baseUrl: null }, /没有接口地址/], [{ judgeModel: null, answerOnly: true }, /判卷模型/], [{ prices: null }, /单价/]]) {
    await assert.rejects(runQa({ ...base, ...patch }), (e) => e.exitCode === 2 && pattern.test(e.message))
  }
  assert.ok(!fs.existsSync(out))
})

// ---------- 花钱和安全相关的路径（独立核对指出的缺口） ----------
async function bm25Setup(t, prefix) {
  const dir = tmp(t, prefix)
  const { lme } = writeData(dir)
  const mat = path.join(dir, 'bm25.jsonl')
  await main(['materials', '--dataset=longmemeval', `--data=${lme}`, '--arm=bm25', `--out=${mat}`], {}, { log: quiet })
  return { dir, lme, mat, questions: new Map(LME.map((q) => [q.question_id, q])) }
}

test('花费上限：并发时在途请求按最坏情况预留，到上限就停，已记的花费不超上限', async (t) => {
  const { dir, mat, questions } = await bm25Setup(t, 'whale-e2e-cap-')
  const fake = await fakeModel(t, { delay: 30 })
  const out = path.join(dir, 'r1')
  // 输出单价 1e5 美元/百万：作答一次最坏预留 800 × 0.1 = $80，实际 5 个输出 token = $0.5；上限 $80.9 只够两次作答
  const r = await runQa({ dataset: 'longmemeval', out, name: 'cap', repeat: 1, materialsFile: mat, questions, answerModel: 'a', judgeModel: 'j',
    baseUrl: fake.baseUrl, apiKey: 'test-key-not-real', prices: { input: 0, cachedInput: 0, output: 1e5 }, maxUsd: 80.9, concurrency: 6, retries: 0, sleep: async () => {}, log: quiet })
  assert.equal(r.exitCode, 3)
  assert.equal(fake.requests.length, 2)
  assert.equal(fake.stats.maxInflight, 1)
  assert.match(r.progress.stopReason, /上限/)
  assert.ok(r.progress.spentUsdTotal <= 80.9)
  assert.equal(readRows(path.join(out, 'answers.jsonl')).length, 2)
  assert.equal(readRows(path.join(out, 'errors.jsonl')).length, 0)
})

test('接口不返回 usage：按字数估花费、记账、照样受上限约束；日志不写假的 $0', async (t) => {
  const { dir, mat, questions } = await bm25Setup(t, 'whale-e2e-nousage-')
  const fake = await fakeModel(t, { omitUsage: true })
  const out = path.join(dir, 'r1')
  const logs = []
  // 估算：作答回复 13–14 个字符，按每 token 3.5 个字符算 4 个 token，$0.4；预留仍是 $80，上限 $80.5 只够两次
  const r = await runQa({ dataset: 'longmemeval', out, name: 'nu', repeat: 1, materialsFile: mat, questions, answerModel: 'a', judgeModel: 'j',
    baseUrl: fake.baseUrl, apiKey: 'test-key-not-real', prices: { input: 0, cachedInput: 0, output: 1e5 }, maxUsd: 80.5, concurrency: 1, retries: 0, sleep: async () => {}, log: (s) => logs.push(s) })
  assert.equal(r.exitCode, 3)
  assert.equal(fake.requests.length, 2)
  const calls = readRows(path.join(out, 'calls.jsonl'))
  assert.equal(calls.length, 2)
  for (const c of calls) { assert.equal(c.usdEstimated, true); assert.ok(Math.abs(c.usd - 0.4) < 1e-9) }
  assert.equal(r.progress.estimatedCalls, 2)
  assert.ok(Math.abs(r.progress.spentUsdThisRun - 0.8) < 1e-9)
  assert.doesNotMatch(logs.join('\n'), /\$0\.0000/)
  assert.match(logs.join('\n'), /2 次接口没返回 usage/)
})

test('开关：带值的布尔开关按值认，拼错、不认识、缺值都报错不发请求；真跑没单价拒绝；默认有 $3 上限', async (t) => {
  const { dir, lme, mat } = await bm25Setup(t, 'whale-e2e-flags-')
  const fake = await fakeModel(t)
  const base = ['run', '--dataset=longmemeval', `--data=${lme}`, `--materials=${mat}`, '--name=f']
  const at = (name) => `--out=${path.join(dir, name)}`
  assert.equal(await main([...base, '--repeat=1', at('dry'), '--dry-run=true'], envFor(fake.baseUrl), { log: quiet }), 0)
  assert.ok(fs.existsSync(path.join(dir, 'dry', 'dry-run.json')))
  for (const bad of [['--dry-run=yes'], ['--dryrun'], ['--max-cost=1'], ['--max-usd'], ['--max-usd='], ['--blind=1'], ['--repeat=2']]) {
    await assert.rejects(main([...base, '--repeat=1', at('bad'), ...bad], envFor(fake.baseUrl), { log: quiet }), (e) => e.exitCode === 2, bad.join(' '))
  }
  await assert.rejects(main([...base, '--repeat=0', at('bad')], envFor(fake.baseUrl), { log: quiet }), (e) => e.exitCode === 2)
  await assert.rejects(main(['materials', '--dataset=longmemeval', `--data=${lme}`, '--arm=bm25', `--out=${path.join(dir, 'x.jsonl')}`, '--max-usd=1'], {}, { log: quiet }), (e) => e.exitCode === 2 && /不认识/.test(e.message))
  await assert.rejects(main([...base, '--repeat=1', at('noprice')], envFor(fake.baseUrl, { THEN_LATER_E2E_PRICE_INPUT: '', THEN_LATER_E2E_PRICE_OUTPUT: '' }), { log: quiet }), (e) => e.exitCode === 2 && /单价/.test(e.message))
  assert.equal(fake.requests.length, 0)
  assert.ok(!fs.existsSync(path.join(dir, 'bad')))
  assert.ok(!fs.existsSync(path.join(dir, 'noprice')))
  // 不给 --max-usd 时上限是 $3：输出单价 1e7 美元/百万时一次作答最坏 $8000，一个请求也不发
  assert.equal(await main([...base, '--repeat=1', at('default-cap')], envFor(fake.baseUrl, { THEN_LATER_E2E_PRICE_OUTPUT: '1e7' }), { log: quiet }), 3)
  assert.equal(fake.requests.length, 0)
  assert.match(JSON.parse(fs.readFileSync(path.join(dir, 'default-cap', 'progress.json'), 'utf8')).stopReason, /上限 \$3/)
})

test('残留的 run.lock：进程已经不在就接管；进程还在、锁看不懂就拒绝', async (t) => {
  const { dir, mat, questions } = await bm25Setup(t, 'whale-e2e-lock-')
  const fake = await fakeModel(t)
  const opts = (out, log = quiet) => ({ dataset: 'longmemeval', out, name: 'l', repeat: 1, materialsFile: mat, questions, answerModel: 'a', judgeModel: 'j',
    baseUrl: fake.baseUrl, apiKey: 'test-key-not-real', prices: PRICES, retries: 0, sleep: async () => {}, log })
  const deadPid = spawnSync(process.execPath, ['-e', '']).pid
  const stale = path.join(dir, 'stale')
  fs.mkdirSync(stale)
  fs.writeFileSync(path.join(stale, 'run.lock'), JSON.stringify({ pid: deadPid, host: os.hostname(), at: '2026-12-21T00:00:00Z' }))
  const logs = []
  assert.equal((await runQa(opts(stale, (s) => logs.push(s)))).exitCode, 0)
  assert.match(logs.join('\n'), /旧锁/)
  assert.ok(!fs.existsSync(path.join(stale, 'run.lock')))
  for (const [name, body, pattern] of [['live', JSON.stringify({ pid: process.pid, host: os.hostname(), at: 'x' }), /还在跑/], ['garbage', 'not json', /看不懂/]]) {
    const d = path.join(dir, name)
    fs.mkdirSync(d)
    fs.writeFileSync(path.join(d, 'run.lock'), body)
    const before = fake.requests.length
    await assert.rejects(runQa(opts(d)), (e) => e.exitCode === 4 && pattern.test(e.message))
    assert.equal(fake.requests.length, before)
    assert.ok(fs.existsSync(path.join(d, 'run.lock')))
  }
})

test('score、verify：缺题不通过（score 可显式 --allow-missing）；重复行报错', async (t) => {
  const { dir, lme, mat } = await bm25Setup(t, 'whale-e2e-missing-')
  const fake = await fakeModel(t)
  const out = path.join(dir, 'r1')
  assert.equal(await main(['run', '--dataset=longmemeval', `--data=${lme}`, `--materials=${mat}`, `--out=${out}`, '--name=m', '--repeat=1'], envFor(fake.baseUrl), { log: quiet }), 0)
  const variant = (name, file, edit) => {
    const d = path.join(dir, name)
    copyTree(out, d)
    const f = path.join(d, file)
    if (edit === null) fs.rmSync(f)
    else fs.writeFileSync(f, edit(readRows(f)).map((r) => JSON.stringify(r)).join('\n') + '\n')
    return d
  }
  const dropJudged = variant('drop-judged', 'judged.jsonl', (rows) => rows.filter((r) => r.key !== 'inv-trip'))
  const dupJudged = variant('dup-judged', 'judged.jsonl', (rows) => [...rows, { ...rows[0], label: !rows[0].label }])
  const dropAnswer = variant('drop-answer', 'answers.jsonl', (rows) => rows.filter((r) => r.key !== 'inv-trip'))
  const noJudged = variant('no-judged', 'judged.jsonl', null)
  const score = (dirs, extra = []) => main(['score', '--dataset=longmemeval', `--materials=${mat}`, `--arm=a=${dirs}`, `--out=${path.join(dir, 'score.json')}`, ...extra], {}, { log: quiet })
  await assert.rejects(score(`${out},${dropJudged}`), (e) => e.exitCode === 3 && /缺题/.test(e.message))
  // 两遍都缺同一题也要报（题集按材料算，不按第一个目录算）
  await assert.rejects(score(`${dropJudged},${dropJudged}`), (e) => e.exitCode === 3)
  assert.equal(await score(`${out},${dropJudged}`, ['--allow-missing']), 0)
  const s = JSON.parse(fs.readFileSync(path.join(dir, 'score.json'), 'utf8'))
  assert.equal(s.n, 2)
  assert.deepEqual(s.missing, ['inv-trip'])
  await assert.rejects(score(dupJudged), /重复/)
  const verify = (d, extra = []) => main(['verify', '--dataset=longmemeval', `--data=${lme}`, `--materials=${mat}`, `--answers=${d}`, '--answer-model=fake-answer', '--judge-model=fake-judge', ...extra], {}, { log: quiet })
  assert.equal(await verify(out), 0)
  assert.equal(await verify(dropJudged), 1)
  assert.equal(await verify(dropAnswer), 1)
  assert.equal(await verify(noJudged), 1)
  assert.equal(await verify(noJudged, ['--answer-only']), 0)
})

test('400 只记在那一题、别的题照跑；401 整批停，停的原因和各个文件里不带密钥', async (t) => {
  const { dir, mat, questions } = await bm25Setup(t, 'whale-e2e-status-')
  const opts = (fake, out) => ({ dataset: 'longmemeval', out, name: 's', repeat: 1, materialsFile: mat, questions, answerModel: 'a', judgeModel: 'j',
    baseUrl: fake.baseUrl, apiKey: 'test-key-not-real', prices: PRICES, retries: 0, sleep: async () => {}, log: quiet })
  const f400 = await fakeModel(t, { statusFor: (req, body) => body.max_tokens === 800 && body.messages[0].content.includes('hiking') ? [400, 'prompt too long'] : null })
  const r1 = await runQa(opts(f400, path.join(dir, 'r400')))
  assert.equal(r1.exitCode, 3)
  assert.equal(r1.progress.stopReason, null)
  assert.equal(r1.progress.answered, 2)
  assert.equal(r1.progress.judged, 2)
  assert.match(readRows(path.join(dir, 'r400', 'errors.jsonl'))[0].error, /HTTP 400/)
  // 回包把密钥回显在第 300 个字符前后（密钥从第 293 个字符开始）：先打码再截断，前半截也不能留下
  const pad = 'x'.repeat(287)
  const f401 = await fakeModel(t, { statusFor: (req) => [401, `${pad} echo ${req.headers.authorization.slice('Bearer '.length)} end`] })
  const r2 = await runQa({ ...opts(f401, path.join(dir, 'r401')), concurrency: 1 })
  assert.equal(r2.exitCode, 3)
  assert.equal(f401.requests.length, 1)
  assert.match(r2.progress.stopReason, /HTTP 401/)
  for (const file of ['progress.json', 'calls.jsonl', 'errors.jsonl', 'config.json']) {
    const p = path.join(dir, 'r401', file)
    if (fs.existsSync(p)) assert.doesNotMatch(fs.readFileSync(p, 'utf8'), /test-ke/)
  }
})
