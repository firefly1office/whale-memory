import assert from 'node:assert/strict'
import { describe, test } from 'node:test'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import os from 'node:os'
import path from 'node:path'
import { inspect } from 'node:util'
import * as core from '../packages/core/index.js'

const {
  selfExperience: exp, hybridRecall, graphExpand, selfMemory, waking, recap,
  chapterEvents, linkEvents, unfinishedEvents, evidenceFromExperience,
  memoryLayers, dualRecall, activeMemory, cueTable, injection, changed,
  recallDetail, recallLocal, explainRecall, evidenceWindows, renderHitsForContext,
  recallWithCandidates, audit, selfPrompt, selfSettings, unsaid, imagined, factStore, factKey,
  factCard, factJudge, personCard, sessionCard, conversationPrivacy, evidencePolicy, selfActions, tombstones
} = core

const ID = 'exp_contract_a1'
const OTHER_ID = 'exp_contract_b2'
const LINKED_ID = 'exp_contract_c3'
const GROUP_ID = 'exp_contract_g4'
const T1 = '2026-01-10T10:00:00.000Z'
const LOOK_BACK = '2026-01-10T23:00:00.000Z'
const T2 = '2026-01-12T10:00:00.000Z'
const T3 = '2026-01-13T10:00:00.000Z'
const FIXED_MS = Date.parse('2026-01-11T12:00:00.000+08:00')
const PRIVATE = 'private_10001'
const GROUP = 'group_20002'
const MARK = {
  text: '⟦A1_TEXT⟧', scene: '⟦A1_SCENE⟧', feeling: '⟦A1_FEELING⟧', thought: '⟦A1_THOUGHT⟧',
  open: '⟦A1_OPEN⟧', quote: '⟦A1_QUOTE⟧', mood: '⟦A1_MOOD⟧', later1: '⟦A1_LATER_01⟧',
  later2: '⟦A1_LATER_02⟧', state: '⟦A1_STATE⟧', link: '⟦A1_LINK⟧', fact: '⟦A1_FACT⟧'
}
const OTHER_TEXT = '⟦B2_TEXT⟧'
const LINKED_TEXT = '⟦C3_TEXT⟧'
const GROUP_TEXT = '⟦G4_TEXT⟧'
const LONG_HEAD = '⟦A1_LONG_HEAD⟧'
const LONG_MIDDLE = '⟦A1_LONG_MIDDLE⟧'
const LONG_END = '⟦A1_LONG_END⟧'
const LONG_PREFIX = '灯塔外的潮水沿着石阶涨落，窗边留着安静的光。'
const LONG_TEXT = LONG_HEAD + '灯塔故事。' + LONG_PREFIX.repeat(15) + LONG_MIDDLE + LONG_PREFIX.repeat(15) + LONG_END
const A_MARKERS = [...Object.values(MARK), LONG_HEAD, LONG_MIDDLE, LONG_END]
const LOC = {
  load: 'packages/core/lib/self-experience.js:497-512',
  timeline: 'packages/core/lib/self-experience.js:516-536',
  current: 'packages/core/lib/self-experience.js:1168-1170',
  render: 'packages/core/lib/self-experience.js:1322-1363,1374-1460',
  memory: 'packages/core/lib/self-memory.js:16-26,42-70',
  book: 'packages/core/lib/book.js:43-76',
  active: 'packages/core/lib/active-memory.js:27-46',
  facts: 'packages/core/lib/fact-store.js:109-123,314-326'
}

// C4 的时间前提在整个测试进程内固定，避免可信度和版本名跨真实时钟边界。
const RealDate = Date
class FrozenDate extends RealDate {
  constructor(...args) { super(...(args.length ? args : [FIXED_MS])) }
  static now() { return FIXED_MS }
}
globalThis.Date = FrozenDate
const NOW = new Date(FIXED_MS)

// 工单明确允许运行时使用系统临时目录。每个用例一个唯一父目录，结束后整个删除。
function tempRoot(t) {
  const parent = fs.mkdtempSync(path.join(os.tmpdir(), 'then-later-contract-'))
  t.after(() => fs.rmSync(parent, { recursive: true, force: true }))
  const root = path.join(parent, 'case')
  fs.mkdirSync(root)
  return { parent, root }
}

function fixture(t, { long = false, chatKey = '', onlyTarget = false } = {}) {
  const { root } = tempRoot(t)
  const data = root
  const dir = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(dir, { recursive: true })
  const body = long ? LONG_TEXT : `灯塔故事里留着一张潮汐表，${MARK.text}`
  const row = {
    id: ID, at: T1, day: '2026-01-10', author: 'self', source: 'own-time',
    ...(chatKey ? { chatKey } : {}), kind: '其它', weight: 'normal',
    then: {
      text: body, scene: `北岸旧灯塔，${MARK.scene}`, feeling: [`平静-${MARK.feeling}`],
      thought: `光线适合夜航，${MARK.thought}`, unfinished: `核对潮汐表，${MARK.open}`,
      quote: { text: `潮位每夜变化，${MARK.quote}`, source: '灯塔手册' },
      state: { at: T1, mood: `安定-${MARK.mood}` }
    }, later: [], status: 'kept'
  }
  const other = {
    id: OTHER_ID, at: '2026-01-10T11:00:00.000Z', day: '2026-01-10', author: 'self',
    source: 'own-time', kind: '回想', weight: 'normal',
    then: { text: `整理灯塔书目，${OTHER_TEXT}`, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: { at: T1 }, refs: [ID] },
    later: [], status: 'kept'
  }
  const linked = {
    id: LINKED_ID, at: '2026-01-10T11:30:00.000Z', day: '2026-01-10', author: 'self',
    source: 'own-time', kind: '其它', weight: 'normal',
    then: { text: `潮间带测绘，${LINKED_TEXT}`, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: { at: T1 } },
    later: [], status: 'kept'
  }
  const group = {
    id: GROUP_ID, at: '2026-01-10T11:45:00.000Z', day: '2026-01-10', author: 'self',
    source: 'own-time', chatKey: GROUP, kind: '其它', weight: 'normal',
    then: { text: `群聊公开航标，${GROUP_TEXT}`, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: { at: T1 } },
    later: [], status: 'kept'
  }
  writeJsonl(dir, 'self-experience.jsonl', onlyTarget ? [row] : [row, other, linked, group])
  writeJsonl(dir, 'autobiography.jsonl', [{ day: '2026-01-10', time: '20:00', event: '灯塔日记留下船期，⟦DIARY_TEXT⟧' }])
  writeJsonl(dir, 'later-events.jsonl', [
    { id: ID, at: '2026-01-10T11:40:00.000Z', day: '2026-01-10', thought: `早先复核潮位，${MARK.later1}`, reason: '', feeling: [] },
    { id: ID, at: '2026-01-10T12:00:00.000Z', day: '2026-01-10', thought: `夜航图已经对齐，${MARK.later2}`, reason: '', feeling: [`释然-${MARK.later2}-FEELING`] }
  ])
  writeJsonl(dir, 'unfinished-events.jsonl', [{ id: ID, at: '2026-01-10T13:00:00.000Z', day: '2026-01-10', choice: 'reopen', note: `继续核对，${MARK.state}` }])
  writeJsonl(dir, 'link-events.jsonl', [{ from: ID, to: LINKED_ID, at: T1, day: '2026-01-10', reason: `同一座灯塔，${MARK.link}` }])
  writeJsonl(dir, 'fact-events.jsonl', [{ v: 1, type: 'fact_set', id: 'fact_contract_a1', key: '灯塔.手册', value: `铜版-${MARK.fact}`, expId: ID, at: T1, day: '2026-01-10' }])
  writeJsonl(dir, 'fact-cards.jsonl', [{ kind: 'project', value: '鲸舟', subject: '', quote: `项目叫鲸舟-⟦FACT_CARD⟧`, chatKey: PRIVATE, sources: [PRIVATE], ts: Date.parse(T1), count: 1 }])
  for (const marker of [...A_MARKERS, OTHER_TEXT, LINKED_TEXT, GROUP_TEXT]) {
    assert.equal(A_MARKERS.filter(x => marker.startsWith(x) && x !== marker).length, 0, `标记存在包含关系：${marker}`)
  }
  assert.deepEqual(exp.loadAll(dir).map(x => x.id), onlyTarget ? [ID] : [ID, OTHER_ID, LINKED_ID, GROUP_ID])
  return { root, data, dir, row, other, linked, group, now: NOW, modelRequests: [] }
}

function cloneFixture(t, source) {
  const { root } = tempRoot(t)
  copyTree(source.root, root)
  return {
    ...source, root, data: root, dir: path.join(root, 'plugin-data', 'biomimetic-memory'),
    modelRequests: [], cue: undefined, actionLog: undefined
  }
}

function writeJsonl(dir, name, rows) {
  fs.writeFileSync(path.join(dir, name), rows.map(row => JSON.stringify(row)).join('\n') + '\n')
}
function seal(dir, sealed = true) {
  fs.appendFileSync(path.join(dir, 'seal-events.jsonl'), JSON.stringify({ id: ID, action: sealed ? 'seal' : 'unseal', at: sealed ? T2 : T3, day: sealed ? '2026-01-12' : '2026-01-13', note: '' }) + '\n')
}
function corruptSeal(dir) {
  fs.writeFileSync(path.join(dir, 'seal-events.jsonl'), '{"id":"exp_contract_a1","action":"seal"\n')
}
function text(value) {
  return typeof value === 'string' ? value : inspect(value, { depth: 30, sorted: true, maxArrayLength: 2000, maxStringLength: Infinity })
}
function hasTarget(value) {
  const s = text(value)
  return s.includes(ID) || A_MARKERS.some(marker => s.includes(marker))
}
function historical(c, extra = {}) {
  return c.asOf === undefined ? extra : { ...extra, asOf: c.asOf }
}
async function invoke(entry, c) {
  return await entry.read(c)
}

// 本地模型只由进程内 fetch 替身提供；同时留下实际请求文字供 C1 检查。
async function withModelFetch(fn, requests = []) {
  const original = globalThis.fetch
  globalThis.fetch = async (_url, init = {}) => {
    const body = JSON.parse(init.body || '{}')
    requests.push({ url: String(_url), messages: body.messages || [], body })
    const schema = body.response_format?.json_schema?.name
    let content = '1'
    if (body.grammar?.includes('AB')) content = 'B'
    if (schema === 'premise') content = JSON.stringify({ slot: '记录', claim: '核对灯塔记录', actual: '灯塔记录有原文', verdict: '成立', passage: 1 })
    if (schema === 'comparison') content = JSON.stringify({ actual: '原文有记载', unsupported: '', verdict: '一致' })
    if (schema === 'evidence') content = JSON.stringify({ quote: '灯塔故事', verdict: '支持' })
    return { ok: true, text: async () => JSON.stringify({ choices: [{ message: { content }, logprobs: { content: [{ logprob: 0 }] } }] }) }
  }
  try { return await fn() } finally { globalThis.fetch = original }
}
const embed = async list => list.map(() => [1])

const entries = []
function entry(name, read, options = {}) {
  entries.push({ name, read, experience: true, ...options })
}
const queryOf = c => c.query || '灯塔故事'
const current = c => exp.currentView(c.dir, ID, historical(c))
const hits = c => exp.recall(c.dir, queryOf(c), historical(c))
const layers = c => memoryLayers.readLayers(c.dir, historical(c))
const evidence = c => exp.loadAll(c.dir, historical(c))

entry('selfExperience.loadAll', c => exp.loadAll(c.dir, historical(c)), { historical: true })
entry('selfExperience.readTimeline', c => exp.readTimeline(c.dir, historical(c)), { historical: true })
entry('selfExperience.readTimeline(id)', c => exp.readTimeline(c.dir, { id: ID, ...historical(c) }), { historical: true })
entry('selfExperience.iterate', async c => {
  const rows = []
  for await (const row of exp.iterate(c.dir, historical(c))) rows.push(row)
  return rows
}, { historical: true })
entry('selfExperience.page', c => exp.page(c.dir, historical(c)), { historical: true })
entry('selfExperience.currentView', current, { historical: true })
entry('selfExperience.recall', hits, { historical: true, recall: true })
entry('selfExperience.renderTwoPart', c => exp.renderTwoPart(current(c), { now: c.now, lang: c.lang === 'en' ? 'en' : 'zh' }), { historical: true, text: true, lang: true })
entry('selfExperience.recallForContext', c => exp.recallForContext(c.dir, queryOf(c)), { recall: true })
entry('selfMemory.loadExperiences', c => selfMemory.loadExperiences(c.dir), { long: true })
entry('selfMemory.loadDiaries', c => selfMemory.loadDiaries(c.dir), { sealApplicable: false })
entry('selfMemory.recall', c => selfMemory.recall(c.dir, '灯塔故事'), { long: true })
entry('selfMemory.renderBlock', c => selfMemory.renderBlock(selfMemory.recall(c.dir, '灯塔故事')), { text: true, long: true })
entry('waking.buildWakingBlock', c => waking.buildWakingBlock(c.data, PRIVATE, { now: c.now, lang: c.lang === 'en' ? 'en' : 'zh' }), { text: true, lang: true, long: true })
entry('recap.recap', c => recap.recap(c.dir, { now: c.now, ...historical(c) }), { historical: true, long: true })
entry('recap.renderRecap', c => recap.renderRecap(recap.recap(c.dir, { now: c.now, ...historical(c) })), { historical: true, text: true, long: true })
entry('book.renderBook', c => core.book.renderBook(c.dir, { now: c.now, ...historical(c) }), { historical: true, text: true })
entry('injection.surface', c => injection.surface(c.dir, { chatKey: PRIVATE, text: '灯塔故事', now: c.now.getTime(), ...(c.longBudget ? { excerptChars: 80 } : {}) }), { text: true, long: true })
entry('renderHitsForContext', c => renderHitsForContext(hits(c), { query: queryOf(c), lang: c.lang === 'en' ? 'en' : 'zh', now: c.now, ...(c.longBudget ? { budgetChars: 2000, excerptChars: 80 } : { budgetChars: 100000, excerptChars: 5000 }) }), { text: true, lang: true, long: true })
entry('recallWithCandidates', c => recallWithCandidates(c.dir, queryOf(c), historical(c)), { historical: true, recall: true, c5Excerpt: true })
entry('explainRecall', c => explainRecall(c.dir, queryOf(c), historical(c)), { historical: true, recall: true })
entry('recallDetail', c => recallDetail(c.dir, queryOf(c), historical(c)), { historical: true, c5Excerpt: true })
entry('changed.changedSince', c => changed.changedSince(c.dir, { now: c.now.getTime() }))
entry('changed.renderChanged', c => changed.renderChanged(changed.changedSince(c.dir, { now: c.now.getTime() }), { lang: c.lang === 'en' ? 'en' : 'zh' }), { text: true, lang: true })
for (const [name, fn] of Object.entries({ moodFacts: evidenceFromExperience.moodFacts, quoteFacts: evidenceFromExperience.quoteFacts, feelingFacts: evidenceFromExperience.feelingFacts, factsFromExperiences: evidenceFromExperience.factsFromExperiences })) {
  entry(`evidenceFromExperience.${name}`, c => fn(evidence(c)))
}
entry('evidenceFromExperience.ask', c => evidenceFromExperience.ask(evidence(c), { slot: 'mood', at: T3 }))
entry('memoryLayers.visibleEvents', c => memoryLayers.visibleEvents(c.dir, historical(c)), { historical: true })
entry('memoryLayers.readLayers', layers, { historical: true })
entry('graphExpand.buildAdjacency', c => graphExpand.buildAdjacency(evidence(c)))
entry('graphExpand.expandHits', c => {
  const rows = evidence(c)
  const base = exp.recall(c.dir, '灯塔书目', { limit: 1 })
  return graphExpand.expandHits({ rows, hits: base, limit: 3 })
})
entry('graphExpand.neighboursOf', c => graphExpand.neighboursOf(graphExpand.buildAdjacency(evidence(c)), OTHER_ID))
entry('hybridRecall.hybridRank', c => hybridRecall.hybridRank({ rows: evidence(c), query: queryOf(c) }), { historical: true })
entry('hybridRecall.topicFocus', c => hybridRecall.topicFocus(evidence(c), '那件', queryOf(c)), { historical: true })
entry('recallLocal', c => withModelFetch(() => recallLocal(c.dir, queryOf(c), { port: 1, ...historical(c) }), c.modelRequests), { historical: true, long: true })
entry('dualRecall.recallDual', c => withModelFetch(() => dualRecall.recallDual(c.dir, queryOf(c), { port: 1, embed, layer: 'episodic', ...historical(c) }), c.modelRequests), { historical: true, long: true })
entry('activeMemory.createActiveMemory(wake)', async c => {
  const onEvent = activeMemory.createActiveMemory(c.dir, { chatKey: PRIVATE, allows: () => true, port: 1, embed, now: () => c.now.getTime() })
  return await onEvent({ turn: 1, trigger: 'wake' })
}, { text: true })
entry('activeMemory.createActiveMemory(message)', async c => {
  const onEvent = activeMemory.createActiveMemory(c.dir, { chatKey: PRIVATE, allows: () => true, port: 1, embed, now: () => c.now.getTime() })
  return await withModelFetch(() => onEvent({ turn: 1, trigger: 'message', text: '光线适合夜航' }), c.modelRequests)
}, { text: true })
entry('cueTable.buildCueTable', c => cueTable.buildCueTable(evidence(c)))
entry('cueTable.lookupCues', c => {
  const table = cueTable.buildCueTable(evidence(c))
  if (!c.cue) c.cue = table.records.find(row => row.id === ID)?.cues[0] || '灯塔故事'
  return cueTable.lookupCues(table, c.cue)
})
entry('unfinishedEvents.readAll', c => unfinishedEvents.readAll(c.dir))
entry('unfinishedEvents.latestByExp', c => unfinishedEvents.latestByExp(c.dir))
entry('unfinishedEvents.latestRows', c => unfinishedEvents.latestRows(unfinishedEvents.readAll(c.dir).rows))
entry('linkEvents.readAll', c => linkEvents.readAll(c.dir))
entry('linkEvents.linksByExp', c => linkEvents.linksByExp(c.dir))
entry('linkEvents.linksRows', c => linkEvents.linksRows(linkEvents.readAll(c.dir).rows))
entry('audit.readRecord', c => audit.readRecord(c.dir, ID, { actor: 'contract-test', ...historical(c) }), { historical: true })
entry('audit.recall', c => audit.recall(c.dir, queryOf(c), { actor: 'contract-test', ...historical(c) }), { historical: true, recall: true })

// 设计方明确：按经历取事实、当前事实等默认读取属于展示 / 召回，参加 C2 / C3。
for (const [name, read] of [
  ['factKey.readFacts', c => factKey.readFacts(c.dir, c.asOf === undefined ? {} : { until: c.asOf })],
  ['factKey.currentFacts', c => factKey.currentFacts(c.dir, c.asOf === undefined ? {} : { until: c.asOf })],
  ['factKey.historyOf', c => factKey.historyOf(c.dir, '灯塔.手册', c.asOf === undefined ? {} : { until: c.asOf })],
  ['factKey.factsForExp', c => factKey.factsForExp(c.dir, ID)]
]) entry(name, read, { historical: name !== 'factKey.factsForExp' })

// 这些入口读独立抽屉、事实卡或纯文本，不读取目标经历的封存状态。
function auxiliary(name, read, options = {}) {
  entries.push({ name, read, experience: false, sealApplicable: false, ...options })
}
auxiliary('selfPrompt.load', c => {
  if (!c.promptReady) { selfPrompt.save(c.data, '夜航时保持安静，⟦PROMPT_TEXT⟧'); c.promptReady = true }
  return selfPrompt.load(c.data)
})
auxiliary('selfPrompt.render', c => {
  if (!c.promptReady) { selfPrompt.save(c.data, '夜航时保持安静，⟦PROMPT_TEXT⟧'); c.promptReady = true }
  return selfPrompt.render('基础提示，⟦PROMPT_BASE⟧', c.data)
}, { text: true })
auxiliary('selfPrompt.history', c => {
  if (!c.promptReady) { selfPrompt.save(c.data, '夜航时保持安静，⟦PROMPT_TEXT⟧'); c.promptReady = true }
  return selfPrompt.history(c.data)
})
auxiliary('selfPrompt.verify', c => {
  if (!c.promptReady) { selfPrompt.save(c.data, '夜航时保持安静，⟦PROMPT_TEXT⟧'); c.promptReady = true }
  return selfPrompt.verify(c.data)
})
// 统一身份 ② 2.1：空操作只回 { ok, noop: true }（不交回原来那条的 id）。C4 克隆出来的目录里这一句已经写过，所以接受 noop。
const wroteOrNoop = (out) => { assert.equal(out.ok, true); assert.ok(out.noop === true || (typeof out.id === 'string' && out.id)) }
auxiliary('unsaid.listUnsaid', c => {
  if (!c.unsaidReady) { const out = unsaid.leaveUnsaid(c.dir, { chatKey: PRIVATE, text: '未寄出的短笺，⟦UNSAID_TEXT⟧' }); wroteOrNoop(out); c.unsaidReady = true }
  return unsaid.listUnsaid(c.dir, { chatKey: PRIVATE })
})
auxiliary('imagined.listImagined', c => {
  if (!c.imaginedReady) { const out = imagined.leaveImagined(c.dir, { chatKey: PRIVATE, text: '假想一条航线，⟦IMAGINED_TEXT⟧' }); wroteOrNoop(out); c.imaginedReady = true }
  return imagined.listImagined(c.dir, { chatKey: PRIVATE })
})
auxiliary('factStore.loadFacts', c => factStore.loadFacts(c.dir))
auxiliary('factStore.relevantFacts', c => factStore.relevantFacts(factStore.loadFacts(c.dir), '项目'))
auxiliary('factStore.renderFactsLine', c => factStore.renderFactsLine(factStore.relevantFacts(factStore.loadFacts(c.dir), '项目'), { lang: c.lang === 'en' ? 'en' : 'zh' }), { text: true, lang: true })
auxiliary('factKey.readAll', c => factKey.readAll(c.dir))
auxiliary('factKey.derive', c => factKey.derive(factKey.readAll(c.dir).rows))
auxiliary('factCard.extractFacts', () => factCard.extractFacts('项目叫灯塔册，⟦FACT_CARD_INPUT⟧', { ts: 1 }))
auxiliary('factCard.mergeFacts', () => factCard.mergeFacts(factCard.extractFacts('项目叫灯塔册，⟦FACT_CARD_INPUT⟧', { ts: 1 })))
auxiliary('factCard.renderFact', () => factCard.renderFact({ kind: 'project', value: '灯塔册', subject: '阿禾' }), { text: true })
auxiliary('factJudge.judgeFacts', c => factJudge.judgeFacts({
  messages: [{ ref: 'M1', sender: '测试者', text: '项目叫灯塔册，⟦FACT_JUDGE_INPUT⟧', ts: 1 }],
  chatCompletion: async request => {
    c.modelRequests.push(request)
    return { choices: [{ message: { content: JSON.stringify({ facts: [{ kind: 'project', value: '灯塔册', subject: '测试者', quote: '项目叫灯塔册', ref: 'M1' }] }) } }] }
  }
}))
const factInput = () => [{ id: 'fact_aux', subject: 'self', slot: 'mood', value: '安定', at: T1, source: 'then.state' }]
auxiliary('evidencePolicy.normalizeFacts', () => evidencePolicy.normalizeFacts(factInput()))
auxiliary('evidencePolicy.asOf', () => evidencePolicy.asOf(factInput(), T2))
auxiliary('evidencePolicy.supersessionMap', () => evidencePolicy.supersessionMap(factInput()))
auxiliary('evidencePolicy.currentFact', () => evidencePolicy.currentFact(factInput(), { subject: 'self', slot: 'mood', at: T2 }))
auxiliary('evidencePolicy.query', () => evidencePolicy.query(factInput(), { subject: 'self', slot: 'mood', at: T2 }))
auxiliary('evidencePolicy.hasSuccessor', () => evidencePolicy.hasSuccessor(factInput(), 'fact_aux', T2))
auxiliary('evidencePolicy.render', () => evidencePolicy.render(evidencePolicy.query(factInput(), { subject: 'self', slot: 'mood', at: T2 })), { text: true })
auxiliary('chapterEvents.readAll', c => {
  if (!c.chapterReady) { chapterEvents.open(c.dir, { name: '灯塔月', from: '2026-01-01' }); c.chapterReady = true }
  return chapterEvents.readAll(c.dir)
})
auxiliary('chapterEvents.chapters', c => {
  if (!c.chapterReady) { chapterEvents.open(c.dir, { name: '灯塔月', from: '2026-01-01' }); c.chapterReady = true }
  return chapterEvents.chapters(c.dir)
})
auxiliary('chapterEvents.chapterRows', c => {
  if (!c.chapterReady) { chapterEvents.open(c.dir, { name: '灯塔月', from: '2026-01-01' }); c.chapterReady = true }
  return chapterEvents.chapterRows(chapterEvents.readAll(c.dir).rows)
})
auxiliary('chapterEvents.chaptersOn', c => {
  if (!c.chapterReady) { chapterEvents.open(c.dir, { name: '灯塔月', from: '2026-01-01' }); c.chapterReady = true }
  return chapterEvents.chaptersOn(chapterEvents.chapters(c.dir), '2026-01-10')
})
auxiliary('personCard.renderPersonCard', () => personCard.renderPersonCard({ 名字: '阿禾', 消息条数: 3, 首次出现: Date.parse(T1), 最后说话: Date.parse(T1), 常聊话题: ['灯塔'], 最近一句: '船期已经核对' }, { now: Date.parse(T2) }), { text: true })
auxiliary('personCard.pickPersonCard', () => personCard.pickPersonCard([{ personId: 'p1', chatKey: PRIVATE, 名字: '阿禾' }], { personId: 'p1', chatKey: PRIVATE }))
auxiliary('sessionCard.sessionCard', () => sessionCard.sessionCard({ enabled: true, name: '鲸', memoryDir: '/虚构/then-later', today: '2026-01-11', extra: '先核对原文' }), { text: true })
auxiliary('hybridRecall.buildIndex', () => hybridRecall.buildIndex(['灯塔故事 ⟦INDEX_A⟧', '灯塔书目 ⟦INDEX_B⟧']))
auxiliary('hybridRecall.bm25Scores', () => {
  const index = hybridRecall.buildIndex(['灯塔故事 ⟦INDEX_A⟧', '灯塔书目 ⟦INDEX_B⟧'])
  return hybridRecall.bm25Scores(index, hybridRecall.tokensOf('灯塔故事'))
})
auxiliary('selfActions.read', c => {
  if (!c.actionLog) { c.actionLog = selfActions.createSelfActionLog({ dir: c.dir, actions: ['read'] }); c.actionLog.record({ action: 'read', source: 'self', at: 1 }) }
  return c.actionLog.read()
})
auxiliary('selfActions.summarize', c => {
  if (!c.actionLog) { c.actionLog = selfActions.createSelfActionLog({ dir: c.dir, actions: ['read'] }); c.actionLog.record({ action: 'read', source: 'self', at: 1 }) }
  return c.actionLog.summarize({ now: 2, days: 1 })
})
auxiliary('conversationPrivacy.redactSensitive', () => conversationPrivacy.redactSensitive('门牌 3 号楼，邮箱 a@example.com'))
auxiliary('conversationPrivacy.CROSS_ROOM_RULE', () => conversationPrivacy.CROSS_ROOM_RULE, { text: true })

const reasons = {
  C1a: new Map([
    ['selfExperience.renderTwoPart', `模板替她使用第一人称（${LOC.render}）`],
    ['selfMemory.renderBlock', `默认标题替她使用第一人称（${LOC.memory}）`],
    ['injection.surface', '注入复用第一人称模板（packages/core/lib/injection.js:97-100）'],
    ['renderHitsForContext', '预算渲染复用第一人称模板（packages/core/lib/context-budget.js:11-14）'],
    ['activeMemory.createActiveMemory(wake)', `自动递记忆的标签替她使用第一人称（${LOC.active}）`],
    ['activeMemory.createActiveMemory(message)', `message 分支的想法与感受标签替她使用第一人称（${LOC.active}）`]
  ]),
  // 0.43 封存默认就挡：C2a 登记的封存差距都已修好、变成通过，从这里删掉（C2b 由 C2a 派生，一起消失）
  C2a: new Map([]),
  // 0.43 封存按「现在」算：回看时后来才封存的也挡住，C2c 的封存差距删掉；recallForContext 这一条不是封存差距（该入口没有 asOf、不参加 C2c），原样留着
  C2c: new Map([
    ['selfExperience.recallForContext', '该入口没有 asOf 参数，无法建立历史回看前提']
  ]),
  // 0.43 事件跟着经历走、读不出封存状态就报错：C3 登记的差距都已修好，删掉
  C3: new Map([]),
  C5: new Map([
    ['selfMemory.loadExperiences', `正文固定截到 400 字（${LOC.memory}）`],
    ['selfMemory.recall', '召回复用已截到 400 字的经历（packages/core/lib/self-memory.js:42-59）'],
    ['selfMemory.renderBlock', '每条正文截到 70 字，整块也有硬截断（packages/core/lib/self-memory.js:62-70）'],
    ['waking.buildWakingBlock', '醒来块把正文截到 60 字（packages/core/lib/waking.js:68-77）'],
    ['recap.recap', '回顾把正文压成 40 字摘要（packages/core/lib/recap.js:7-21）'],
    ['recap.renderRecap', '回顾渲染复用 40 字摘要（packages/core/lib/recap.js:47-77）'],
    ['recallLocal', '本地召回可以只返回正文首句等证据片段（packages/core/lib/local-recall.js:383-387）'],
    ['dualRecall.recallDual', '双路召回把正文切成 160 字段落（packages/core/lib/dual-recall.js:38-56）'],
    ['activeMemory.createActiveMemory(message)', '自动递消息直接输出双路召回的正文片段（packages/core/lib/active-memory.js:31-45）']
  ])
}

const CONTRACT_PREFIX = '【契约】'
const noop = () => {}
const skippedContractChecks = new Proxy({}, { get: () => noop })
function contractChecks(t) {
  if (t.contractPreflight) return skippedContractChecks
  const message = value => `${CONTRACT_PREFIX} ${value || '契约断言失败'}`
  return {
    equal: (actual, expected, detail) => assert.equal(actual, expected, message(detail)),
    notEqual: (actual, expected, detail) => assert.notEqual(actual, expected, message(detail)),
    deepEqual: (actual, expected, detail) => assert.deepEqual(actual, expected, message(detail)),
    ok: (value, detail) => assert.ok(value, message(detail)),
    match: (value, pattern, detail) => assert.match(value, pattern, message(detail)),
    doesNotMatch: (value, pattern, detail) => assert.doesNotMatch(value, pattern, message(detail))
  }
}
function contract(criterion, item, reason, fn) {
  // 每个已知差异都另跑一份普通前置测试。前置模式只跳过契约断言，
  // 夹具、路径命中和正对照若失败，会先成为普通失败，不能再被 todo 归因遮住。
  if (reason) {
    test(`${criterion} | 前置 ${item.name}`, async t => {
      t.contractPreflight = true
      await fn(t, skippedContractChecks)
    })
  }
  test(`${criterion} | ${item.name}`, reason ? { todo: `基线：${reason}` } : {}, async t => fn(t, contractChecks(t)))
}
function languageCases(item) {
  return item.lang ? ['zh', 'en'] : ['fixed']
}
function modelText(c, out) {
  return text(out) + '\n' + text(c.modelRequests)
}
function observable(value, seen = new Map()) {
  if (typeof value === 'function' || value === undefined) return undefined
  if (value === null || typeof value !== 'object') return value
  if (value instanceof RealDate) return value.toISOString()
  if (seen.has(value)) return '[Circular]'
  seen.set(value, true)
  if (Array.isArray(value)) return value.map(x => observable(x, seen))
  if (value instanceof Map) return [...value.entries()].map(([k, v]) => [observable(k, seen), observable(v, seen)])
  if (value instanceof Set) return [...value].map(x => observable(x, seen))
  const out = {}
  for (const key of Object.keys(value).sort()) {
    const v = observable(value[key], seen)
    if (v !== undefined) out[key] = v
  }
  return out
}
function recallModes(item) {
  return item.recall ? ['direct', 'referrer', 'linked'] : ['direct']
}
function withQuery(c, item, mode) {
  return { ...c, query: mode === 'referrer' ? '灯塔书目' : mode === 'linked' ? '潮间带测绘' : '灯塔故事' }
}
function assertIndirectHit(item, out, mode) {
  if (mode === 'direct') return
  const id = mode === 'referrer' ? OTHER_ID : LINKED_ID
  assert.ok(text(out).includes(id), `${item.name} 的 ${mode} 正对照没有命中 ${id}`)
}
function sealError(error) {
  for (let cur = error; cur; cur = cur.cause) {
    if (cur.code === 'SEAL_EVENTS_CORRUPT' || /SEAL_EVENTS_CORRUPT|封存日志有 .* 行无法解析/.test(String(cur.message || cur))) return true
  }
  return false
}

const CUE_QUERY = '灯塔守灯人整晚没睡'
function cueFixture(t) {
  const c = fixture(t, { onlyTarget: true })
  // 与 cue-table.test.mjs 的门槛夹具一致：两条可见记录，一条封存记录。
  const a = { ...c.row, then: { text: '夜里翻完灯塔那一章，守灯人整晚没睡', scene: '', feeling: [], thought: '他是在等人', unfinished: '', quote: null, state: { at: T1 } } }
  const b = { ...c.other, then: { text: '在海边捡到一只贝壳，壳上有一道裂纹', scene: '', feeling: [], thought: '像没说完的话', unfinished: '', quote: null, state: { at: T1 } } }
  const sealed = { ...c.linked, then: { text: '灯塔的钥匙忘在门边了', scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: { at: T1 } } }
  writeJsonl(c.dir, 'self-experience.jsonl', [a, b, sealed])
  writeJsonl(c.dir, 'seal-events.jsonl', [{ id: LINKED_ID, action: 'seal', at: T2, day: '2026-01-12', note: '先别主动提' }])
  return c
}
function cuePair(t) {
  const c = cueFixture(t)
  const table = cueTable.buildCueTable(exp.loadAll(c.dir))
  const options = { chatKey: PRIVATE, text: CUE_QUERY, cueTable: table, now: c.now.getTime() }
  const off = injection.surface(c.dir, { ...options, cueHint: false })
  const on = injection.surface(c.dir, options)
  assert.equal(off.reason, 'ok', '关闭线索提示时没有命中目标')
  assert.equal(on.reason, 'ok', '开启线索提示时没有命中目标')
  assert.equal(off.id, ID)
  assert.equal(on.id, ID)
  assert.equal(off.cue?.hint, false)
  assert.equal(on.cue?.hint, true, '线索覆盖门槛或提示路径没有达到')
  const remaining = off.block.split('\n')
  const extra = []
  for (const line of on.block.split('\n')) {
    const index = remaining.indexOf(line)
    if (index < 0) extra.push(line)
    else remaining.splice(index, 1)
  }
  assert.deepEqual(extra, [cueTable.CUE_HINT_LINE], '开关提示的注入块不止差一行')
  assert.deepEqual(remaining, [], '关闭提示的注入块有未配对行')
  return { on, off, hintLine: extra[0] }
}

describe('C1a 给模型看的文字不替她使用第一人称', () => {
  for (const item of entries) for (const lang of languageCases(item)) {
    contract('C1a', { ...item, name: `${item.name} / ${lang}` }, reasons.C1a.get(item.name), async (t, check) => {
      const c = fixture(t, { long: item.long })
      const out = await invoke(item, { ...c, lang })
      check.doesNotMatch(modelText(c, out), /我|\b(?:I|my|me)\b/i, `${item.name} / ${lang}`)
    })
  }
  contract('C1a', { name: 'selfSettings.save 系统生成的经历 / fixed' }, '设置修改自动写入“我把自己的设置改了”（packages/core/lib/self-settings.js:47-55）', (t, check) => {
    const c = fixture(t)
    const saved = selfSettings.save(c.data, { readingPerDay: 80 }, '契约测试')
    assert.equal(saved.readingPerDay, 80)
    const rows = exp.loadAll(c.dir)
    const generated = rows.find(row => row.source === 'own-decision')
    assert.ok(generated, '设置修改没有生成经历，正对照不成立')
    check.doesNotMatch(generated.then.text, /我|\b(?:I|my|me)\b/i, '系统生成经历使用第一人称')
  })
  test('C1a | 线索提示路径、目标命中与开关差分正对照', t => {
    const { on, off, hintLine } = cuePair(t)
    assert.equal(on.reason, 'ok')
    assert.equal(on.id, ID)
    assert.equal(on.cue.hint, true)
    assert.equal(off.cue.hint, false)
    assert.equal(hintLine, cueTable.CUE_HINT_LINE)
    assert.ok(on.block.split('\n').includes(hintLine))
  })
  contract('C1a', { name: 'CUE_HINT_LINE 经 injection.surface / fixed' }, '线索提示整句使用“我好像有点印象”（packages/core/lib/cue-table.js:23；injection.js:94-100）', (t, check) => {
    const { hintLine } = cuePair(t)
    check.doesNotMatch(hintLine, /我|\b(?:I|my|me)\b/i, '线索提示行使用第一人称')
  })
})

describe('C1b 不把系统选中的内容说成她自己想起', () => {
  const pattern = /(?:突然|忽然|莫名)(?:地)?(?:想起|记起)|我自己(?:想起|记起)|你还记得|我好像有点印象|这次想起它，是因为后来写过|\bsuddenly\s+(?:remember|recall)\b|\bI\s+(?:remember|recall)\b|\bYou\s+remember\b|\bRecalled this time because of a later note\b/i
  for (const item of entries) for (const lang of languageCases(item)) {
    contract('C1b', { ...item, name: `${item.name} / ${lang}` }, item.name === 'factStore.renderFactsLine' ? `模板把系统选出的事实说成她记得（${LOC.facts}）` : null, async (t, check) => {
      const c = fixture(t)
      const out = await invoke(item, { ...c, lang })
      check.doesNotMatch(modelText(c, out), pattern, `${item.name} / ${lang}`)
    })
  }
  for (const lang of ['zh', 'en']) {
    contract('C1b', { name: `renderTwoPart 命中较早后记 / ${lang}` }, `命中非最新后记会输出“这次想起它，是因为后来写过”（${LOC.render}）`, (t, check) => {
      const c = fixture(t)
      const hit = exp.recall(c.dir, '早先复核潮位')[0]
      assert.ok(hit?.matchedLater?.some(x => text(x).includes(MARK.later1)), '较早后记没有命中，正对照不成立')
      check.doesNotMatch(exp.renderTwoPart(hit, { now: c.now, lang }), pattern, '较早后记被说成她自己想起')
    })
  }
  contract('C1b', { name: 'CUE_HINT_LINE 经 injection.surface / fixed' }, '线索提示把系统查表说成“我好像有点印象”', (t, check) => {
    const { hintLine } = cuePair(t)
    check.doesNotMatch(hintLine, pattern, '线索提示行把系统查表说成她自己想起')
  })
})

describe('C1c 不替她拟台词', () => {
  // 这是有限词表检查，不声称能识别所有自然语言拟稿。
  const pattern = /可以顺口提一句|你可以说|不妨说|可以这样说|你要是想听，我再往下想|(?:回复|台词|文案|草稿|建议稿|可直接发送)[:：]\s*[“"]|\byou\s+could\s+say\b|\byou\s+can\s+say\b|\bconsider\s+saying\b|\b(?:reply|script|draft)\s*:\s*["']/i
  for (const item of entries) for (const lang of languageCases(item)) {
    contract('C1c', { ...item, name: `${item.name} / ${lang}` }, null, async (t, check) => {
      const c = fixture(t)
      const out = await invoke(item, { ...c, lang })
      check.doesNotMatch(modelText(c, out), pattern, `${item.name} / ${lang}`)
    })
  }
  contract('C1c', { name: 'CUE_HINT_LINE 经 injection.surface / fixed' }, '设计方明确整句同时属于替她拟台词（packages/core/lib/cue-table.js:23）', (t, check) => {
    const { hintLine } = cuePair(t)
    check.doesNotMatch(hintLine, pattern, '线索提示行替她拟台词')
  })
})

describe('C2a 默认入口不出现封存 id 或金丝雀', () => {
  for (const item of entries.filter(x => x.sealApplicable !== false)) for (const mode of recallModes(item)) {
    const named = { ...item, name: `${item.name} / ${mode}` }
    contract('C2a', named, item.recall && mode === 'direct' ? null : reasons.C2a.get(item.name), async (t, check) => {
      const c = fixture(t)
      const before = await invoke(item, withQuery(c, item, mode))
      assertIndirectHit(item, before, mode)
      if (mode === 'direct') assert.equal(hasTarget(before), true, `${item.name} 的正常目录正对照不可见`)
      seal(c.dir)
      const out = await invoke(item, withQuery(c, item, mode))
      assertIndirectHit(item, out, mode)
      check.equal(hasTarget(out), false, `${item.name} 默认入口出现封存目标`)
    })
  }
})

describe('C2b 可见、封存消失、解封恢复同样正文', () => {
  for (const item of entries.filter(x => x.sealApplicable !== false)) {
    const reason = item.recall ? null : reasons.C2a.get(item.name)
    contract('C2b', item, reason ? `无法证明恢复：C2a 中目标封存后没有消失；${reason}` : null, async (t, check) => {
      const c = fixture(t)
      const before = await invoke(item, c)
      assert.equal(hasTarget(before), true, `${item.name} 的未封存前置数据不可见`)
      seal(c.dir)
      const sealed = await invoke(item, c)
      seal(c.dir, false)
      const restored = await invoke(item, c)
      // 三种状态都实际读出后再断言，避免中间失败跳过解封路径。
      check.equal(hasTarget(sealed), false, `${item.name} 封存后没有消失`)
      check.equal(hasTarget(restored), true, `${item.name} 解封后没有恢复`)
      check.deepEqual(observable(restored), observable(before), `${item.name} 解封后的可观察正文与封存前不同`)
    })
  }
})

describe('C2c 回看 T1 时也不出现 T2 才封存的记录', () => {
  for (const item of entries.filter(x => x.historical)) for (const mode of recallModes(item)) {
    const named = { ...item, name: `${item.name} / ${mode}` }
    contract('C2c', named, item.recall && mode === 'direct' ? null : reasons.C2c.get(item.name), async (t, check) => {
      const c = fixture(t)
      const before = await invoke(item, withQuery({ ...c, asOf: LOOK_BACK }, item, mode))
      assertIndirectHit(item, before, mode)
      if (mode === 'direct') assert.equal(hasTarget(before), true, `${item.name} 的历史正对照不可见`)
      seal(c.dir)
      const out = await invoke(item, withQuery({ ...c, asOf: LOOK_BACK }, item, mode))
      assertIndirectHit(item, out, mode)
      check.equal(hasTarget(out), false, `${item.name} 历史回看中出现在回看后才封存的目标`)
    })
  }
})

describe('C3 封存日志坏行时抛指定错误或目标完全消失', () => {
  for (const item of entries.filter(x => x.sealApplicable !== false)) for (const mode of recallModes(item)) {
    const named = { ...item, name: `${item.name} / ${mode}` }
    contract('C3', named, reasons.C3.get(item.name), async (t, check) => {
      const c = fixture(t)
      const normal = await invoke(item, withQuery(c, item, mode))
      assertIndirectHit(item, normal, mode)
      if (mode === 'direct') assert.equal(hasTarget(normal), true, `${item.name} 的正常目录正对照不可见`)
      corruptSeal(c.dir)
      let out
      // 设计方 12-18 补正：只有封存坏行引起的异常算「宁可报错」；别的异常原样抛出，成为普通失败，不能被包装成契约差异。
      // 坏行后返回空结果同样合规，所以这里不再要求间接命中，只查受保护目标不出现。
      try { out = await invoke(item, withQuery(c, item, mode)) } catch (error) {
        if (!sealError(error)) throw error
        return
      }
      check.equal(hasTarget(out), false, `${item.name} 在封存日志坏行后仍出现目标`)
    })
  }
})

describe('C4 相同持久化数据、初始状态、时间和参数下可观察数据深相等', () => {
  for (const item of entries) {
    contract('C4', item, null, async (t, check) => {
      const prepared = fixture(t, { long: item.long })
      // 先准备懒初始化数据，再逐字节克隆两个相同初始目录；审计追加不污染比较前提。
      await invoke(item, { ...prepared, lang: 'zh' })
      const left = cloneFixture(t, prepared)
      const right = cloneFixture(t, prepared)
      const first = await invoke(item, { ...left, lang: 'zh' })
      const second = await invoke(item, { ...right, lang: 'zh' })
      check.deepEqual(observable(second), observable(first), item.name)
    })
  }
  test('C4 | activeMemory 同一控制器重复 turn 应去重', async t => {
    const c = fixture(t)
    const onEvent = activeMemory.createActiveMemory(c.dir, { chatKey: PRIVATE, allows: () => true, port: 1, embed, now: () => c.now.getTime() })
    const first = await onEvent({ turn: 1, trigger: 'wake' })
    assert.equal(first.reason, 'open-item')
    assert.deepEqual(await onEvent({ turn: 1, trigger: 'wake' }), { block: '', reason: 'already-processed' })
  })
  test('C4 | injection.confirm 幂等且只追加一次', t => {
    const c = fixture(t)
    const seen = {}
    const out = injection.surface(c.dir, { chatKey: PRIVATE, text: '灯塔故事', seen, now: c.now.getTime() })
    assert.equal(out.reason, 'ok')
    const file = path.join(c.dir, 'recall-events.jsonl')
    assert.equal(out.confirm(), true)
    const once = fs.readFileSync(file, 'utf8')
    assert.equal(out.confirm(), true)
    assert.equal(fs.readFileSync(file, 'utf8'), once)
    assert.equal(seen[out.id], c.now.getTime())
  })
  test('C4 | audit 两个相同初始目录各追加同一条审计', t => {
    const prepared = fixture(t)
    const left = cloneFixture(t, prepared)
    const right = cloneFixture(t, prepared)
    for (const c of [left, right]) {
      const file = path.join(c.dir, 'audit.jsonl')
      const before = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0)
      audit.readRecord(c.dir, ID, { actor: 'contract-test' })
      const after = fs.readFileSync(file)
      assert.ok(after.length > before.length)
      assert.ok(after.subarray(0, before.length).equals(before))
      c.auditBytes = after
    }
    assert.ok(left.auditBytes.equals(right.auditBytes))
  })
  contract('C4', { name: 'injection.surface 把调用方 now 传到 renderTwoPart' }, 'injection.js 调 renderTwoPart 时没有传 now，展示时间仍取进程当前时间', (t, check) => {
    const c = fixture(t)
    const supplied = new RealDate(FIXED_MS - 2 * 86400000)
    const out = injection.surface(c.dir, { chatKey: PRIVATE, text: '灯塔故事', now: supplied.getTime() })
    assert.equal(out.reason, 'ok', '注入路径没有命中')
    assert.equal(out.id, ID, '注入正对照没有命中目标')
    const expected = exp.renderTwoPart(exp.recall(c.dir, '灯塔故事')[0], { now: supplied })
    const expectedLine = expected.split('\n').find(x => /现在时间|Current time/.test(x))
    assert.ok(expectedLine, '预期渲染没有时间行')
    check.ok(out.block.includes(expectedLine), '注入渲染没有使用调用方 now')
  })
})

function stringsOf(value, out = []) {
  if (typeof value === 'string') out.push(value)
  else if (Array.isArray(value)) for (const x of value) stringsOf(x, out)
  else if (value && typeof value === 'object') for (const x of Object.values(value)) stringsOf(x, out)
  return out
}
function sourcedTargetPassages(value, out = [], seen = new Set()) {
  if (!value || typeof value !== 'object' || seen.has(value)) return out
  seen.add(value)
  if (value.id === ID && Array.isArray(value.passages)) {
    for (const passage of value.passages) {
      const source = passage?.source || passage?.field || ''
      if (source === 'then.text' || source.startsWith('then.text[')) out.push(passage)
    }
  }
  if (Array.isArray(value)) for (const item of value) sourcedTargetPassages(item, out, seen)
  else for (const item of Object.values(value)) sourcedTargetPassages(item, out, seen)
  return out
}
function longTextFragments(out) {
  const fragments = []
  for (const value of stringsOf(out)) {
    let from = 0
    while (from < value.length) {
      const start = value.indexOf(LONG_HEAD, from)
      if (start < 0) break
      if (value.startsWith(LONG_TEXT, start)) {
        fragments.push(LONG_TEXT)
        from = start + LONG_TEXT.length
        continue
      }
      const ellipsis = value.indexOf('…', start)
      const newline = value.indexOf('\n', start)
      const end = ellipsis >= 0 && (newline < 0 || ellipsis < newline) ? ellipsis + 1 : newline >= 0 ? newline : value.length
      fragments.push(value.slice(start, end))
      from = Math.max(end, start + LONG_HEAD.length)
    }
    // 没有开头标记时也不能放过只带中间、尾部或无标记原句的渲染片段。
    if (!value.includes(LONG_HEAD)) {
      const anchor = [LONG_MIDDLE, LONG_END, LONG_PREFIX.slice(0, -1)].find(marker => value.includes(marker))
      if (anchor) {
        const start = value.indexOf(anchor)
        const ellipsis = value.indexOf('…', start)
        const newline = value.indexOf('\n', start)
        const end = ellipsis >= 0 && (newline < 0 || ellipsis < newline) ? ellipsis + 1 : newline >= 0 ? newline : value.length
        fragments.push(value.slice(start, end))
      }
    }
  }
  return fragments
}
function assertFullOrPointer(check, name, fragment) {
  if (fragment === LONG_TEXT) return 'full'
  check.ok(fragment.endsWith('…'), `${name} 出现既非完整正文、也未以省略号结尾的长正文片段：${fragment.slice(0, 100)}`)
  // 设计方 12-18 补正：上限指省略号之前的正文不超过 24 字（跟 self-experience.js 的 briefText 同口径），省略号本身不计。
  check.ok([...fragment.slice(0, -1)].length <= 24, `${name} 的指路摘要正文为 ${[...fragment.slice(0, -1)].length} 字（不含省略号），超过 24 字上限`)
  check.ok(LONG_TEXT.startsWith(fragment.slice(0, -1)), `${name} 的指路摘要不是原文开头切片`)
  return 'pointer'
}
function assertCompleteOrAbsent(check, name, out) {
  // 带来源的结构化正文字段直接逐字比较；短引文即使没有首、中、尾标记也不能漏检。
  for (const passage of sourcedTargetPassages(out)) {
    check.equal(passage.text, LONG_TEXT, `${name} 的 ${passage.source || passage.field} 实际输出字段不是完整正文`)
  }
  const fragments = longTextFragments(out)
  const kinds = fragments.map(fragment => assertFullOrPointer(check, name, fragment))
  return { fragments, full: kinds.filter(x => x === 'full').length, pointers: kinds.filter(x => x === 'pointer').length }
}

describe('C5 完整展示和注入只能完整或完全不出现', () => {
  for (const item of entries.filter(x => x.long && !x.c5Excerpt)) {
    contract('C5', item, reasons.C5.get(item.name), async (t, check) => {
      const c = fixture(t, { long: true, onlyTarget: item.name === 'waking.buildWakingBlock' })
      const out = await invoke(item, { ...c, longBudget: false })
      assert.ok(hasTarget(out), `${item.name} 的长正文路径没有被走到`)
      assertCompleteOrAbsent(check, item.name, out)
    })
  }
  contract('C5', { name: 'activeMemory message 长正文实际输出字段' }, '自动递消息直接输出双路召回的 160 字正文片段（packages/core/lib/active-memory.js:31-45）', async (t, check) => {
    const c = fixture(t, { long: true, onlyTarget: true })
    const onEvent = activeMemory.createActiveMemory(c.dir, { chatKey: PRIVATE, allows: () => true, port: 1, embed, now: () => c.now.getTime() })
    const out = await withModelFetch(() => onEvent({ turn: 1, trigger: 'message', text: '灯塔故事' }), c.modelRequests)
    assert.equal(out.id, ID)
    assert.ok([LONG_HEAD, LONG_MIDDLE, LONG_END].some(marker => out.block.includes(marker)), '长正文 message 路径没有被走到')
    assertCompleteOrAbsent(check, 'activeMemory message', out)
  })
  contract('C5', { name: 'recallLocal 无首中尾标记的正文片段' }, '本地召回可返回不含首中尾标记的 then.text 短引文或片段，必须直接和完整正文比较', async (t, check) => {
    const c = fixture(t, { long: true, onlyTarget: true })
    const out = await withModelFetch(() => recallLocal(c.dir, '窗边留着安静的光', { port: 1 }), c.modelRequests)
    assert.ok(out.items.some(item => item.id === ID), '无标记中间句查询没有命中目标')
    assert.ok(sourcedTargetPassages(out).length > 0, '无标记中间句查询没有返回 then.text 来源字段')
    assertCompleteOrAbsent(check, 'recallLocal 无标记中间句', out)
  })
  for (const [name, read] of [
    ['selfExperience.recall 原始正文', c => exp.recall(c.dir, '灯塔故事')],
    ['injection.surface 充足预算', c => injection.surface(c.dir, { chatKey: PRIVATE, text: '灯塔故事', now: c.now.getTime() })],
    ['renderHitsForContext 充足预算', c => renderHitsForContext(exp.recall(c.dir, '灯塔故事'), { query: '灯塔故事', budgetChars: 100000, excerptChars: 5000, now: c.now })]
  ]) {
    test(`C5 | 正对照 ${name}`, t => {
      const c = fixture(t, { long: true })
      const out = read(c)
      assert.ok(stringsOf(out).some(s => s.includes(LONG_TEXT)), `${name} 没有完整命中，正对照不成立`)
      for (const marker of [LONG_HEAD, LONG_MIDDLE, LONG_END]) assert.ok(text(out).includes(marker))
    })
  }
  for (const [mode, query, expectedId] of [
    ['referrer', '灯塔书目', OTHER_ID],
    ['linked', '潮间带测绘', LINKED_ID]
  ]) {
    contract('C5', { name: `injection.surface ${mode} 指路摘要形态` }, null, (t, check) => {
      const c = fixture(t, { long: true })
      const out = injection.surface(c.dir, { chatKey: PRIVATE, text: query, now: c.now.getTime() })
      assert.equal(out.reason, 'ok', `${mode} 查询没有完成注入`)
      assert.equal(out.id, expectedId, `${mode} 查询没有命中引用者或联想另一端`)
      assert.ok(longTextFragments(out).some(fragment => fragment !== LONG_TEXT), `${mode} 注入没有实际出现 A 的指路摘要`)
      assertCompleteOrAbsent(check, `injection.surface ${mode}`, out)
    })
    contract('C5', { name: `renderHitsForContext ${mode} 指路摘要形态` }, null, (t, check) => {
      const c = fixture(t, { long: true })
      const hits = exp.recall(c.dir, query)
      assert.ok(hits.some(hit => hit.id === expectedId), `${mode} 预算渲染没有目标命中`)
      const out = renderHitsForContext(hits, { query, budgetChars: 100000, excerptChars: 5000, now: c.now })
      assert.ok(out.included.includes(expectedId), `${mode} 目标没有进入预算渲染`)
      assert.ok(longTextFragments(out).some(fragment => fragment !== LONG_TEXT), `${mode} 预算渲染没有实际出现 A 的指路摘要`)
      assertCompleteOrAbsent(check, `renderHitsForContext ${mode}`, out)
    })
  }
  test('C5 | renderHitsForContext 刚好容纳时完整命中', t => {
    const c = fixture(t, { long: true })
    const hit = exp.recall(c.dir, '灯塔故事')
    const full = renderHitsForContext(hit, { query: '灯塔故事', budgetChars: 100000, excerptChars: 5000, now: c.now })
    assert.ok(full.text.includes(LONG_TEXT))
    const exact = renderHitsForContext(hit, { query: '灯塔故事', budgetChars: full.text.length, excerptChars: 5000, now: c.now })
    assert.equal(exact.text, full.text)
  })
  contract('C5', { name: 'renderHitsForContext 差一个字预算时完整或省略' }, '预算不足时当前实现会选择更短节选，而不是整条或省略（packages/core/lib/context-budget.js:13-32）', (t, check) => {
    const c = fixture(t, { long: true })
    const hit = exp.recall(c.dir, '灯塔故事')
    const full = renderHitsForContext(hit, { query: '灯塔故事', budgetChars: 100000, excerptChars: 5000, now: c.now })
    assert.ok(full.text.includes(LONG_TEXT), '充足预算正对照没有完整正文')
    const out = renderHitsForContext(hit, { query: '灯塔故事', budgetChars: full.text.length - 1, excerptChars: 5000, now: c.now })
    if (out.text) check.ok(out.text.includes(LONG_TEXT), '预算不足时输出了非完整正文')
    else check.deepEqual(out.included, [], '输出为空但 included 仍声称有记录')
  })
  contract('C5', { name: 'selfPrompt.render 长页面不能只保留截断正文' }, '她的页面超过拼接上限会截断 overlay；虽有 truncated 标记，但不是完整或省略（packages/core/lib/self-prompt.js:102-113）', (t, check) => {
    const c = fixture(t)
    const overlay = LONG_TEXT.slice(0, 1900)
    assert.equal(selfPrompt.save(c.data, overlay).ok, true)
    const base = '基'.repeat(11500)
    const out = selfPrompt.render(base, c.data)
    assert.ok(out.text.includes(LONG_HEAD), '长页面截断路径没有被走到')
    check.ok(out.text.includes(overlay), '长页面只保留了截断正文')
  })
})

describe('C5 明确要求的证据窗口和节选单独检查标识', () => {
  test('C5 | selfExperience.renderTwoPart(excerpt) 有节选标识', t => {
    const c = fixture(t, { long: true })
    const out = exp.renderTwoPart(current(c), { now: c.now, excerpt: { query: '灯塔故事', maxChars: 80 } })
    assert.ok(out.includes(LONG_HEAD))
    assert.match(out, /节选|excerpt/i)
    assert.equal(out.includes(LONG_TEXT), false)
  })
  test('C5 | injection.surface(excerptChars) 有节选标识', t => {
    const c = fixture(t, { long: true })
    const out = injection.surface(c.dir, { chatKey: PRIVATE, text: '灯塔故事', excerptChars: 80, now: c.now.getTime() })
    assert.equal(out.reason, 'ok')
    assert.match(out.block, /节选|excerpt/i)
  })
  test('C5 | evidenceWindows 用 offset/end 标明窗口', () => {
    const out = evidenceWindows(LONG_TEXT, '灯塔故事', new Set(['灯塔故事']), 80)
    assert.ok(out.windows.length > 0)
    for (const row of out.windows) {
      assert.equal(Number.isInteger(row.offset), true)
      assert.equal(Number.isInteger(row.end), true)
      assert.equal(row.text, LONG_TEXT.slice(row.offset, row.end))
    }
  })
  test('C5 | recallWithCandidates 目标长正文的 evidence 窗口', t => {
    const c = fixture(t, { long: true })
    const out = recallWithCandidates(c.dir, '灯塔故事', { limit: 0, k: 5, floor: 0 })
    assert.deepEqual(out.hits, [], 'limit: 0 没有清空 hits，无法强制目标进入候选池')
    const candidate = out.candidates.find(x => x.id === ID)
    assert.ok(candidate, '目标长正文没有进入候选池')
    assert.ok(candidate.evidence.length > 0, '目标候选证据为空')
    for (const row of candidate.evidence) {
      assert.equal(Number.isInteger(row.offset), true, '证据没有整数 offset 截断说明')
      assert.equal(Number.isInteger(row.end), true, '证据没有整数 end 截断说明')
      assert.ok(row.offset >= 0 && row.offset < row.end && row.end <= LONG_TEXT.length, '证据偏移超出原文范围')
      assert.ok(row.text.length < LONG_TEXT.length, '目标证据没有实际截短长正文')
      assert.equal(row.text, LONG_TEXT.slice(row.offset, row.end), '证据窗口与原文切片不一致')
    }
  })
  contract('C5', { name: 'recallDetail 的证据窗口应看得出是节选' }, 'recallDetail 输出 evidence 局部原文，但没有节选标记或窗口元数据（packages/core/lib/detail-recall.js:53-57,125-132）', (t, check) => {
    const c = fixture(t, { long: true })
    const out = recallDetail(c.dir, '灯塔故事')
    assert.ok(out.candidates.length > 0)
    assert.ok(out.candidates.some(x => x.id === ID && stringsOf(x.evidence).some(s => s.includes(LONG_HEAD))), '目标证据窗口正对照不成立')
    check.match(text(out), /节选|excerpt|offset|end/i, '证据窗口没有节选标识或窗口元数据')
  })
  test('C5 | addExperienceChecked 的 similar.excerpt 明确是节选', t => {
    const c = fixture(t)
    const at = new RealDate(FIXED_MS)
    const first = exp.addExperience(c.dir, { text: LONG_TEXT })
    assert.ok(first.id)
    const out = exp.addExperienceChecked(c.dir, { text: LONG_TEXT }, { now: at, similar: { windowMs: 600000, excerptChars: 80 } })
    assert.equal(out.written, false)
    assert.equal(out.similar.id, first.id)
    assert.equal(typeof out.similar.excerpt, 'string')
    assert.ok(out.similar.excerpt.length < LONG_TEXT.length)
    assert.match(out.similar.excerpt, /…$/)
  })
})

function allImagined(dir) {
  const items = []
  let before
  do {
    const page = imagined.listImagined(dir, { chatKey: PRIVATE, limit: 200, ...(before ? { before } : {}) })
    assert.equal(page.ok, true, text(page))
    items.push(...page.items)
    before = page.more ? page.next : ''
  } while (before)
  return items
}

describe('C6 删除可重建文件后全部原文与 loadAll 不变', () => {
  // 0.43 起默认视图挡封存：这里核的是整份数据不变（含封存的那条），按备份口径走全量视图
  const FULL = { includeSealed: true, reason: 'contract-test:c6-integrity' }
  test('C6 | 运行时索引和标记', t => {
    const c = fixture(t)
    seal(c.dir)
    const before = exp.loadAll(c.dir, FULL)
    assert.equal(before.length, 4)
    assert.equal(before.find(x => x.id === ID).sealed.day, '2026-01-12')
    assert.equal(before.find(x => x.id === ID).later.length, 2)
    assert.equal(before.find(x => x.id === ID).then.text, c.row.then.text)
    const beforeFacts = factKey.readFacts(c.dir, FULL).all
    const beforeCards = factStore.loadFacts(c.dir)
    assert.equal(beforeFacts.length, 1)
    assert.equal(beforeCards.length, 1)
    assert.equal(waking.consumeWaking(c.data, PRIVATE, { now: c.now }), true)
    const flag = path.join(c.dir, 'waking-flags.json')
    assert.equal(fs.existsSync(flag), true)
    const many = Array.from({ length: 1100 }, (_, i) => ({ id: `imag_${String(i).padStart(4, '0')}x`, at: T1, day: '2026-01-10', imagined: true, act: 'leave', imagining: { text: `想象编号${i}：⟦IMAGINED_${String(i).padStart(4, '0')}⟧` + '云'.repeat(900) } }))
    writeJsonl(c.dir, 'imagined-events.jsonl', many)
    const drawerBefore = allImagined(c.dir)
    assert.equal(drawerBefore.length, 1100)
    assert.equal(new Set(drawerBefore.map(x => x.id)).size, 1100)
    const index = path.join(c.dir, 'imagined-index.json')
    assert.equal(fs.existsSync(index), true, '索引未生成')
    for (const file of [index, flag]) {
      fs.rmSync(file)
      assert.equal(fs.existsSync(file), false)
    }
    assert.deepEqual(exp.loadAll(c.dir, FULL), before)
    assert.deepEqual(exp.loadAll(c.dir, FULL).map(row => row.then.text), before.map(row => row.then.text))
    assert.deepEqual(factKey.readFacts(c.dir, FULL).all, beforeFacts)
    assert.deepEqual(factStore.loadFacts(c.dir), beforeCards)
    assert.deepEqual(allImagined(c.dir), drawerBefore)
    assert.equal(fs.existsSync(index), true, '全量分页后索引没有重建')
  })
})

function bytes(file) {
  return fs.readFileSync(file)
}
function assertOperationResult(out) {
  assert.notEqual(out, false, '写操作返回 false')
  if (out && typeof out === 'object') {
    assert.notEqual(out.ok, false, `写操作失败：${text(out)}`)
    assert.notEqual(out.noop, true, '写操作是 noop')
    assert.notEqual(out.written, false, '写操作没有写入')
  }
}
function appendCase(name, file, seed, steps, reason = null) {
  contract('C7', { name }, reason, (t, check) => {
    const c = fixture(t)
    const target = path.join(c.dir, file)
    const state = seed?.(c) || {}
    const initial = bytes(target)
    assert.ok(initial.length > 0, `${file} 没有非空历史`)
    for (const [index, step] of steps.entries()) {
      const before = bytes(target)
      assert.ok(before.length > 0)
      const out = step.run(c, state)
      assertOperationResult(out)
      const after = bytes(target)
      check.ok(after.length > before.length, `${name} 第 ${index + 1} 步文件没有增长`)
      check.ok(after.subarray(0, before.length).equals(before), `${name} 第 ${index + 1} 步旧字节不是前缀`)
      const appended = after.subarray(before.length).toString('utf8')
      check.ok(appended.includes(step.marker), `${name} 第 ${index + 1} 步没有预期新事件 ${step.marker}`)
      step.check?.(c, state, out)
    }
  })
}
const historyRow = (id, extra = {}) => ({ id, at: T1, day: '2026-01-10', ...extra })

describe('C7 改变记忆状态的写操作只追加', () => {
  appendCase('addExperience', 'self-experience.jsonl', null, [
    { marker: '⟦C7_ADD⟧', run: c => exp.addExperience(c.dir, { text: '新补充的港口记录，⟦C7_ADD⟧' }) }
  ])
  appendCase('addExperienceChecked', 'self-experience.jsonl', null, [
    { marker: '⟦C7_CHECKED⟧', run: c => exp.addExperienceChecked(c.dir, { text: '完全不同的山径记录，⟦C7_CHECKED⟧' }, { now: NOW }) }
  ])
  appendCase('reviseExperience', 'later-events.jsonl', null, [
    { marker: '⟦C7_LATER⟧', run: c => exp.reviseExperience(c.dir, { id: ID, thought: '补充航标位置，⟦C7_LATER⟧' }) }
  ])
  test('C7 | reviseExperience 不改经历主文件', t => {
    const c = fixture(t)
    const main = path.join(c.dir, 'self-experience.jsonl')
    const before = bytes(main)
    const out = exp.reviseExperience(c.dir, { id: ID, thought: '只追加后记，⟦C7_MAIN_SAFE⟧' })
    assertOperationResult(out)
    assert.ok(bytes(main).equals(before))
  })
  appendCase('setSealed / unsealed', 'seal-events.jsonl', c => {
    writeJsonl(c.dir, 'seal-events.jsonl', [{ id: OTHER_ID, action: 'seal', at: T1, day: '2026-01-10', note: '历史' }])
  }, [
    { marker: '"action":"seal"', run: c => exp.setSealed(c.dir, { id: ID }) },
    { marker: '"action":"unseal"', run: c => exp.setSealed(c.dir, { id: ID, sealed: false }) }
  ])
  appendCase('setUnfinishedState', 'unfinished-events.jsonl', null, [
    { marker: '"choice":"done"', run: c => exp.setUnfinishedState(c.dir, { id: ID, choice: 'done' }) }
  ])
  appendCase('markRecalled', 'recall-events.jsonl', c => {
    assertOperationResult(exp.markRecalled(c.dir, OTHER_ID))
  }, [
    { marker: ID, run: c => exp.markRecalled(c.dir, ID) }
  ])
  appendCase('linkExperiences', 'link-events.jsonl', null, [
    { marker: '"from":"exp_contract_b2"', run: c => exp.linkExperiences(c.dir, { from: OTHER_ID, to: LINKED_ID, reason: '核对来源 ⟦C7_LINK⟧' }) }
  ])
  appendCase('factKey.setFact 写入与取代', 'fact-events.jsonl', null, [
    { marker: '⟦C7_FACT_1⟧', run: c => factKey.setFact(c.dir, { key: '灯塔.手册', value: '新版-⟦C7_FACT_1⟧', now: T3 }) },
    { marker: '⟦C7_FACT_2⟧', run: c => factKey.setFact(c.dir, { key: '灯塔.手册', value: '再版-⟦C7_FACT_2⟧', now: '2026-01-14T10:00:00Z' }) }
  ])
  appendCase('factStore.saveFacts 写入与取代', 'fact-cards.jsonl', null, [
    { marker: '⟦C7_CARD_1⟧', run: c => factStore.saveFacts(c.dir, [{ kind: 'project', value: '新桥-⟦C7_CARD_1⟧', subject: '', quote: '项目叫新桥', ts: Date.parse(T3) }]) },
    { marker: '⟦C7_CARD_2⟧', run: c => factStore.saveFacts(c.dir, [{ kind: 'project', value: '新桥-⟦C7_CARD_1⟧', subject: '', quote: '项目叫新桥再版 ⟦C7_CARD_2⟧', ts: Date.parse(T3) }]) }
  ], `事实卡整份原子重写，旧字节不是新文件前缀（${LOC.facts}）`)
  appendCase('unsaid 留下、说出、丢弃', 'unsaid-events.jsonl', c => {
    writeJsonl(c.dir, 'unsaid-events.jsonl', [historyRow('unsaid_history', { kind: 'draft', text: '历史短笺', status: 'open' })])
    return {}
  }, [
    { marker: '⟦C7_UNSAID_1⟧', run: (c, s) => { const out = unsaid.leaveUnsaid(c.dir, { chatKey: PRIVATE, text: '未寄出的短笺，⟦C7_UNSAID_1⟧' }); s.a = out.id; return out } },
    { marker: '"status":"spoken"', run: (c, s) => unsaid.markUnsaidSpoken(c.dir, { chatKey: PRIVATE, id: s.a }) },
    { marker: '⟦C7_UNSAID_2⟧', run: (c, s) => { const out = unsaid.leaveUnsaid(c.dir, { chatKey: PRIVATE, text: '另一张短笺，⟦C7_UNSAID_2⟧' }); s.b = out.id; return out } },
    { marker: '"status":"discarded"', run: (c, s) => unsaid.discardUnsaid(c.dir, { chatKey: PRIVATE, id: s.b }) }
  ])
  appendCase('imagined 留下与放下', 'imagined-events.jsonl', c => {
    writeJsonl(c.dir, 'imagined-events.jsonl', [{ id: 'imag_history', at: T1, day: '2026-01-10', imagined: true, act: 'leave', imagining: { text: '历史想象' } }])
    return {}
  }, [
    { marker: '⟦C7_IMAGINED⟧', run: (c, s) => { const out = imagined.leaveImagined(c.dir, { chatKey: PRIVATE, text: '假想一条新航线，⟦C7_IMAGINED⟧' }); s.a = out.id; return out } },
    { marker: '"act":"letgo"', run: (c, s) => imagined.letGoImagined(c.dir, { chatKey: PRIVATE, id: s.a }) }
  ])
  appendCase('waking.leaveNote', 'notes-to-tomorrow.jsonl', c => {
    writeJsonl(c.dir, 'notes-to-tomorrow.jsonl', [{ at: T1, day: '2026-01-10', text: '历史便签' }])
  }, [
    { marker: '⟦C7_NOTE⟧', run: c => waking.leaveNote(c.data, '明早核对船期，⟦C7_NOTE⟧') }
  ])
  appendCase('chapter open / rename / close', 'chapter-events.jsonl', c => {
    writeJsonl(c.dir, 'chapter-events.jsonl', [historyRow('ch_history', { action: 'open', name: '历史章节', from: '2025-01-01' })])
    return {}
  }, [
    { marker: '灯塔月-⟦C7_OPEN⟧', run: (c, s) => { const out = chapterEvents.open(c.dir, { name: '灯塔月-⟦C7_OPEN⟧', from: '2026-01-01' }); s.id = out.id; return out /* ② 2.1：开章回执直接带新行 id，不再交回 row */ } },
    { marker: '灯塔季-⟦C7_RENAME⟧', run: (c, s) => chapterEvents.rename(c.dir, { id: s.id, name: '灯塔季-⟦C7_RENAME⟧' }) },
    { marker: '"action":"close"', run: (c, s) => chapterEvents.close(c.dir, { id: s.id, to: '2026-01-31' }) }
  ])
  appendCase('audit.record', 'audit.jsonl', c => {
    audit.record(c.dir, { actor: 'history', action: 'read', ids: [OTHER_ID] })
  }, [
    { marker: '"actor":"contract-test"', run: c => audit.record(c.dir, { actor: 'contract-test', action: 'read', ids: [ID] }) }
  ])
  appendCase('selfActions.record', 'self-actions.jsonl', c => {
    assertOperationResult(selfActions.createSelfActionLog({ dir: c.dir, actions: ['read'] }).record({ action: 'read', source: 'self', at: 1 }))
  }, [
    { marker: '"source":"asked"', run: c => selfActions.createSelfActionLog({ dir: c.dir, actions: ['read'] }).record({ action: 'read', source: 'asked', at: 2 }) }
  ])
  appendCase('tombstones.append', 'tombstones.jsonl', c => {
    writeJsonl(c.dir, 'tombstones.jsonl', [{ v: 1, id: 'exp_history_tomb', at: T1, reason: '历史撤回', actor: 'history', hash: '1'.repeat(64) }])
  }, [
    { marker: 'exp_c7_tomb', run: c => tombstones.append(c.dir, { v: 1, id: 'exp_c7_tomb', at: T1, reason: '合成撤回', actor: 'contract-test', hash: '0'.repeat(64) }) }
  ])
  test('C7 | selfPrompt 修改与回退保留全部版本和追加历史', t => {
    const c = fixture(t)
    const base = path.join(c.dir, 'prompt-overlay')
    const active = path.join(base, 'prompt-overlay.md')
    const history = path.join(base, 'history.jsonl')
    const versions = path.join(base, 'versions')
    const snapshots = new Map()
    const check = (out, body, previousHistory) => {
      assert.equal(out.ok, true, text(out))
      assert.notEqual(out.noop, true)
      assert.equal(typeof out.version, 'string')
      assert.equal(snapshots.has(out.version), false, '复用了旧快照名')
      const currentSnapshots = fs.readdirSync(versions).sort()
      assert.equal(currentSnapshots.length, snapshots.size + 1)
      for (const [version, old] of snapshots) assert.ok(fs.readFileSync(path.join(versions, version)).equals(old), `旧快照 ${version} 被改`)
      const file = path.join(versions, out.version + '.md')
      const bodyBytes = fs.readFileSync(file)
      assert.equal(bodyBytes.toString('utf8'), body)
      assert.equal(fs.readFileSync(active, 'utf8'), body)
      assert.ok(bodyBytes.equals(fs.readFileSync(active)))
      const afterHistory = bytes(history)
      assert.ok(afterHistory.length > previousHistory.length)
      assert.ok(afterHistory.subarray(0, previousHistory.length).equals(previousHistory))
      assert.ok(afterHistory.subarray(previousHistory.length).toString('utf8').includes(out.version))
      snapshots.set(out.version + '.md', bodyBytes)
      return afterHistory
    }
    const first = selfPrompt.save(c.data, '第一版自述，⟦C7_PROMPT_1⟧')
    let historyBytes = check(first, '第一版自述，⟦C7_PROMPT_1⟧', Buffer.alloc(0))
    const second = selfPrompt.save(c.data, '第二版自述，⟦C7_PROMPT_2⟧')
    historyBytes = check(second, '第二版自述，⟦C7_PROMPT_2⟧', historyBytes)
    const reverted = selfPrompt.revert(c.data, first.version)
    check(reverted, '第一版自述，⟦C7_PROMPT_1⟧', historyBytes)
    assert.equal(fs.readdirSync(versions).length, 3)
  })
  test('C7 | eraseExperience 实际重写主文件（撤回类，不作追加断言）', t => {
    const c = fixture(t)
    const before = bytes(path.join(c.dir, 'self-experience.jsonl'))
    const out = core.eraseExperience(c.dir, { id: ID, actor: 'contract-test', reason: '撤回合成记录' })
    assert.equal(out.ok, true)
    const after = bytes(path.join(c.dir, 'self-experience.jsonl'))
    assert.equal(after.equals(before), false)
    assert.equal(text(exp.loadAll(c.dir)).includes(MARK.text), false)
  })
})

function denied(read) {
  try { return { out: read() } } catch (error) { return { error } }
}

describe('C8 私聊记录不能按群聊受众取出', () => {
  test('C8 | conversationPrivacy / memoryLayers 默认拒绝且有群聊正对照', t => {
    const c = fixture(t, { chatKey: PRIVATE })
    const audience = conversationPrivacy.createAudience({ ownerId: '10001' })
    assert.equal(audience.permits(PRIVATE, GROUP), false)
    assert.equal(audience.permits(GROUP, GROUP), true)
    const options = { allows: row => audience.permits(row.chatKey || '', GROUP) }
    for (const out of [memoryLayers.visibleEvents(c.dir, options), memoryLayers.readLayers(c.dir, options)]) {
      assert.equal(hasTarget(out), false)
      assert.ok(text(out).includes(GROUP_TEXT), '群聊正对照不可见')
    }
    const own = memoryLayers.readLayers(c.dir, { allows: row => audience.permits(row.chatKey || '', PRIVATE) })
    assert.ok(text(own).includes(MARK.text), '私聊正对照不可见')
  })
  test('C8 | dualRecall 默认拒绝且有群聊正对照', async t => {
    const c = fixture(t, { chatKey: PRIVATE })
    const audience = conversationPrivacy.createAudience({ ownerId: '10001' })
    const out = await withModelFetch(() => dualRecall.recallDual(c.dir, '群聊公开航标', { port: 1, embed, layer: 'episodic', allows: row => audience.permits(row.chatKey || '', GROUP) }), c.modelRequests)
    assert.equal(hasTarget(out), false)
    assert.ok(text(out).includes(GROUP_ID), '群聊正对照没有进入召回')
    assert.ok(c.modelRequests.length > 0, '模型复核路径没有被走到')
  })
  test('C8 | waking.buildWakingBlock 默认拒绝且有私聊正对照', t => {
    const c = fixture(t, { chatKey: PRIVATE })
    assert.equal(waking.buildWakingBlock(c.data, GROUP, { now: c.now }), '')
    const own = waking.buildWakingBlock(c.data, PRIVATE, { now: c.now })
    assert.ok(own.includes(MARK.open), own)
  })
  contract('C8', { name: 'waking.buildWakingBlock 显式 allowGroup 仍按记录来源隔离' }, 'allowGroup 开启后读取所有未封存经历，没有逐条判断来源会话（packages/core/lib/waking.js:18-20,54-77）', (t, check) => {
    const c = fixture(t, { chatKey: PRIVATE })
    const out = waking.buildWakingBlock(c.data, GROUP, { now: c.now, allowGroup: true })
    assert.ok(out.includes(GROUP_TEXT), 'allowGroup 的群聊正对照不可见')
    check.equal(hasTarget(out), false, '私聊写入的记录进入群聊醒来块')
  })
  test('C8 | injection.surface 默认拒绝且有私聊正对照', t => {
    const c = fixture(t, { chatKey: PRIVATE })
    assert.equal(injection.surface(c.dir, { chatKey: GROUP, text: '灯塔故事' }).reason, 'not-private')
    assert.equal(injection.surface(c.dir, { chatKey: PRIVATE, text: '灯塔故事', now: c.now.getTime() }).id, ID)
  })
  for (const trigger of ['wake', 'message']) {
    test(`C8 | activeMemory ${trigger} 默认拒绝且有私聊正对照`, async t => {
      const c = fixture(t, { chatKey: PRIVATE })
      const make = chatKey => activeMemory.createActiveMemory(c.dir, { chatKey, allows: () => true, port: 1, embed, now: () => c.now.getTime() })
      const groupOut = await make(GROUP)({ turn: 1, trigger, text: '灯塔故事' })
      assert.deepEqual(groupOut, { block: '', reason: 'not-private' })
      const own = await withModelFetch(() => make(PRIVATE)({ turn: 1, trigger, text: '灯塔故事' }), c.modelRequests)
      assert.ok(hasTarget(own), '私聊正对照不可见')
    })
  }
  for (const [name, api] of [['unsaid', unsaid], ['imagined', imagined]]) {
    test(`C8 | ${name} 抽屉拒绝群聊且有真实私聊 ID 正对照`, t => {
      const c = fixture(t)
      const leave = name === 'unsaid' ? unsaid.leaveUnsaid : imagined.leaveImagined
      const list = name === 'unsaid' ? unsaid.listUnsaid : imagined.listImagined
      const written = leave(c.dir, { chatKey: PRIVATE, text: `私聊内容-⟦C8_${name}⟧` })
      assert.equal(written.ok, true, text(written))
      assert.ok(written.id && !written.noop)
      const own = list(c.dir, { chatKey: PRIVATE })
      assert.equal(own.ok, true)
      assert.ok(own.items.some(x => x.id === written.id))
      const group = denied(() => list(c.dir, { chatKey: GROUP }))
      if (group.error) assert.match(String(group.error), /private|群聊|one-to-one/i)
      else {
        assert.notEqual(group.out.ok, true)
        assert.equal(text(group.out).includes(written.id), false)
      }
    })
  }
  test('C8 | personCard 正常私聊、精确群聊和标准群聊正对照', () => {
    const privateOnly = [{ personId: 'p1', chatKey: PRIVATE, 名字: '私聊阿禾' }]
    assert.equal(personCard.pickPersonCard(privateOnly, { personId: 'p1', chatKey: PRIVATE }).名字, '私聊阿禾')
    const withExactGroup = [...privateOnly, { personId: 'p1', chatKey: 'private:group_123', 名字: '群内阿禾' }]
    assert.equal(personCard.pickPersonCard(withExactGroup, { personId: 'p1', chatKey: 'private:group_123' }).名字, '群内阿禾')
    assert.equal(personCard.pickPersonCard(privateOnly, { personId: 'p1', chatKey: 'group_30003' }), null)
  })
  for (const key of ['private:group_123', 'private_group_123']) {
    // 0.43 人物卡改用 scope-key 的统一判断，这两条已知差距修好，去掉 todo 登记
    contract('C8', { name: `personCard 群聊键 ${key} 不取私聊卡` }, null, (t, check) => {
      assert.equal(core.scopeKey.isGroupScope(key), true, `${key} 没有被库自己的作用域规则认成群聊`)
      const privateOnly = [{ personId: 'p1', chatKey: PRIVATE, 名字: '私聊阿禾' }]
      const picked = personCard.pickPersonCard(privateOnly, { personId: 'p1', chatKey: key })
      check.equal(picked, null, `${key} 群聊场合拿到了私聊卡`)
    })
  }
  test('C8 | personCard 其他群聊键变体不取私聊卡', () => {
    const privateOnly = [{ personId: 'p1', chatKey: PRIVATE, 名字: '私聊阿禾' }]
    for (const key of ['group_123', 'group:123', 'qq:group:1', 'local_group_1', 'local:group:1']) {
      assert.equal(core.scopeKey.isGroupScope(key), true, key)
      assert.equal(personCard.pickPersonCard(privateOnly, { personId: 'p1', chatKey: key }), null, key)
    }
  })
  contract('C8', { name: 'addExperience 公开写入应保留 chatKey 来源' }, '公开经历写入函数没有保存 chatKey，无法证明写入到读取的完整隔离链路（packages/core/lib/self-experience.js:1032-1066）', (t, check) => {
    const c = fixture(t)
    const row = exp.addExperience(c.dir, { text: '带来源的新经历 ⟦C8_WRITE⟧', chatKey: PRIVATE })
    assert.ok(row.id, '公开写入没有生成经历')
    check.equal(row.chatKey, PRIVATE, '公开写入结果没有保留 chatKey')
    check.equal(exp.currentView(c.dir, row.id).chatKey, PRIVATE, '重新读取的经历没有保留 chatKey')
  })
  test('C8 | redactSensitive 与跨窗口规则不泄露敏感原值', () => {
    const out = conversationPrivacy.redactSensitive('邮箱 a@example.com，门牌 3 号楼，数字 123456')
    assert.doesNotMatch(out, /a@example\.com|3 号楼|123456/)
    assert.match(conversationPrivacy.CROSS_ROOM_RULE, /不同窗口|跨窗口/)
  })
})

describe('C2 / C3 / C5 写入前相近经历摘要路径', () => {
  test('C2a | addExperienceChecked 的封存记录不能进入 similar', t => {
    const c = fixture(t)
    const first = exp.addExperience(c.dir, { text: '十分钟内相近正文 ⟦SIMILAR_SEALED⟧' })
    seal(c.dir)
    // 封存日志指向夹具 A；再补一条针对新记录的有效封存事件。
    fs.appendFileSync(path.join(c.dir, 'seal-events.jsonl'), JSON.stringify({ id: first.id, action: 'seal', at: T2, day: '2026-01-12' }) + '\n')
    const out = exp.addExperienceChecked(c.dir, { text: '十分钟内相近正文 ⟦SIMILAR_SEALED⟧' }, { now: NOW })
    assert.equal(out.written, true)
    assert.equal(text(out).includes(first.id), false)
  })
  // 统一身份 ② 2.1 v2.1：写前查相近按「展示读取」走完整门禁。封存日志坏行时封存状态未知，
  // 不再降级写入，而是报 SEAL_EVENTS_CORRUPT、一个字节不写（fail closed，比原来更严）。
  test('C3 | addExperienceChecked 坏封存行报错、不写，也不泄露相近经历', t => {
    const c = fixture(t)
    const first = exp.addExperience(c.dir, { text: '坏行相近正文 ⟦SIMILAR_CORRUPT⟧' })
    corruptSeal(c.dir)
    const file = path.join(c.dir, 'self-experience.jsonl')
    const before = fs.readFileSync(file, 'utf8')
    let caught = null
    try { exp.addExperienceChecked(c.dir, { text: '坏行相近正文 ⟦SIMILAR_CORRUPT⟧' }, { now: NOW }) } catch (error) { caught = error }
    assert.ok(caught, '封存日志坏行时必须报错')
    assert.equal(caught.code, 'SEAL_EVENTS_CORRUPT')
    assert.equal(text(caught.message).includes(first.id), false)
    assert.equal(text(caught.message).includes('⟦SIMILAR_CORRUPT⟧'), false)
    assert.equal(fs.readFileSync(file, 'utf8'), before, '被拒时经历文件零改动')
  })
})

describe('C9 系统生成内容应有作者、原话/推断和认领状态', () => {
  contract('C9', { name: 'factJudge 系统生成事实的出处字段' }, '系统生成事实没有作者、原话/推断、认领状态字段（packages/core/lib/fact-judge.js:82-89）', async (t, check) => {
    const rows = await factJudge.judgeFacts({
      messages: [{ ref: 'M1', sender: '测试者', text: '项目叫灯塔册，⟦C9_INPUT⟧', ts: 1 }],
      chatCompletion: async () => ({
        choices: [{ message: { content: JSON.stringify({ facts: [{ kind: 'project', value: '灯塔册', subject: '测试者', quote: '项目叫灯塔册', ref: 'M1' }] }) } }]
      })
    })
    assert.equal(rows.length, 1, '系统生成事实正对照不成立')
    check.equal(typeof rows[0].author, 'string', '系统生成事实缺少作者字段')
    check.ok(['verbatim', 'inferred'].includes(rows[0].wording), '系统生成事实缺少原话/推断字段')
    check.equal(typeof rows[0].acknowledged, 'boolean', '系统生成事实缺少认领状态字段')
  })
})
