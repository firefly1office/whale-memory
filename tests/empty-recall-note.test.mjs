// MCP 查空时的提示：跟着 lang 走；只说「这次」没找到，可以说不确定、请对方补充，但不要编。
// 文案逐字锁住：英文那句是 LongMemEval 端到端实验里比过四种写法后选的。
// memory_search 用得上时，后面接半句，请它换那个再找一遍；用不上时（compact 档、SQLite 库）一个字都不提。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { buildTools } from '../packages/core/bin/whale-memory-mcp.mjs'
import { addExperience } from '../packages/core/lib/self-experience.js'
import { tmpDir, safeRemove } from './_safety.mjs'

const tool = (dir, lang, name) => buildTools({ mem: dir, data: dir, lang }).find(x => x.name === name)
const EMPTY = {
  zh: '这次没有找到相关的经历。可以说不确定，或者请对方补充，但不要编造。',
  en: "This search found no matching experiences. You can say you're unsure or ask for more context. Don't invent details."
}
const FULL = {
  zh: EMPTY.zh + '要查以前的事，再用 memory_search 找一遍。',
  en: EMPTY.en + ' To look up earlier events, search again with memory_search.'
}
const CANDIDATES_ONLY = {
  zh: '这次没有确认匹配的经历。候选只是字面相关，先核对原文再用，不要编造细节。',
  en: "This search found no confirmed matches. The candidates only share wording; check their sources before using them. Don't invent details."
}
const MEMORY = { zh: '下午去河边看了灯塔，风很大。', en: 'I went to the lighthouse by the river this afternoon; it was windy.' }
const HIT = { zh: '灯塔', en: 'lighthouse' }
const UNRELATED = { zh: '音乐会的门票', en: 'concert tickets' }
// 跟记忆有一个词字面相关、但过不了门禁的问法：会产生候选，没有正式命中
const NEAR = { zh: '灯塔守护人养的猫叫什么', en: 'What is the name of the lighthouse keeper cat?' }

function store(t) {
  const dir = tmpDir()
  t.after(() => safeRemove(dir))
  addExperience(dir, { text: MEMORY.zh })
  addExperience(dir, { text: MEMORY.en })
  return dir
}

test('memory_recall 查空：note 按 lang 给，没给 lang 时走中文', t => {
  const dir = store(t)
  for (const lang of ['zh', 'en']) {
    const res = tool(dir, lang, 'memory_recall').run({ query: UNRELATED[lang] })
    assert.deepEqual(res.items, [], lang)
    assert.equal(res.note, FULL[lang])
  }
  assert.equal(tool(dir, undefined, 'memory_recall').run({ query: UNRELATED.zh }).note, FULL.zh)
})

test('memory_recall 有结果时不带 note；limit: 0 时也不说没找到', t => {
  const dir = store(t)
  for (const lang of ['zh', 'en']) {
    const recall = tool(dir, lang, 'memory_recall')
    const hit = recall.run({ query: HIT[lang] })
    assert.ok(hit.items.length >= 1, lang)
    assert.equal('note' in hit, false, lang)
    // 同一个一定能命中的问法，只把条数设成 0：这是调用方要零条，不是没找到
    const zero = recall.run({ query: HIT[lang], limit: 0 })
    assert.deepEqual(zero.items, [], lang)
    assert.equal('note' in zero, false, lang)
  }
})

test('memory_recall 带候选：有命中不带 note；只有候选时提示先核对；都没有时说没找到', t => {
  const dir = store(t)
  for (const lang of ['zh', 'en']) {
    const recall = tool(dir, lang, 'memory_recall')
    const hit = recall.run({ query: HIT[lang], candidates: true })
    assert.ok(hit.items.length >= 1, lang)
    assert.equal('note' in hit, false, lang)

    const near = recall.run({ query: NEAR[lang], candidates: true })
    assert.deepEqual(near.items, [], lang)
    assert.ok(near.candidates.length >= 1, lang)
    assert.equal(near.note, CANDIDATES_ONLY[lang])
    assert.equal(typeof near.candidateNote, 'string', lang)

    const none = recall.run({ query: UNRELATED[lang], candidates: true })
    assert.deepEqual(none.items, [], lang)
    assert.deepEqual(none.candidates, [], lang)
    assert.equal(none.note, FULL[lang])
    assert.equal('candidateNote' in none, false, lang)

    // limit: 0 加上候选：正式结果要零条，所以不说没找到；候选照样给，照样要核对
    const zero = recall.run({ query: NEAR[lang], candidates: true, limit: 0 })
    assert.deepEqual(zero.items, [], lang)
    assert.equal('note' in zero, false, lang)
    assert.ok(zero.candidates.length >= 1, lang)
    assert.match(zero.candidateNote, /memory_read/)
  }
})

test('memory_recall 的说明：头一句说清常常什么都不给、要回答以前的事用 memory_search；memory_search 用不上时照旧', t => {
  const dir = store(t)
  const sqlite = tmpDir()
  t.after(() => safeRemove(sqlite))
  fs.writeFileSync(path.join(sqlite, 'memory.sqlite'), '')
  const recall = (cfg) => buildTools({ mem: dir, data: dir, ...cfg }).find(x => x.name === 'memory_recall')
  const rest = [' For paraphrases choose hybrid.', '换说法可用 hybrid，']
  for (const cfg of [{}, { profile: 'full' }, { owner: true, lang: 'en' }, { readonly: true }]) {
    const { description } = recall(cfg)
    assert.ok(description.startsWith('Recall your own experiences, for things that come to mind as you chat. It is strict and often returns nothing even when the experience is there: to answer a question about earlier events, use memory_search.' + rest[0]), JSON.stringify(cfg))
    assert.ok(description.includes('（从自己的经历里回想，聊天时顺着想起用的。门槛高，常常什么都不给，库里有也可能不给：要回答以前的事，用 memory_search。' + rest[1]), JSON.stringify(cfg))
  }
  for (const cfg of [{ profile: 'compact' }, { profile: 'compact', readonly: true }, { mem: sqlite }]) {
    const { description } = recall(cfg)
    assert.ok(description.startsWith('Recall your own experiences.' + rest[0]) && description.includes('（从自己的经历里回想。' + rest[1]), JSON.stringify(cfg))
    assert.ok(!description.includes('memory_search'), JSON.stringify(cfg))
  }
})

test('查空那句：compact 档、SQLite 库不提 memory_search；memory_search 自己查空也不提', t => {
  const dir = store(t)
  for (const lang of ['zh', 'en']) {
    const tools = (cfg) => buildTools({ mem: dir, data: dir, lang, ...cfg })
    assert.equal(tools({ profile: 'compact' }).find(x => x.name === 'memory_recall').run({ query: UNRELATED[lang] }).note, EMPTY[lang])
    assert.equal(tools({}).find(x => x.name === 'memory_search').run({ query: UNRELATED[lang] }).text, EMPTY[lang])
  }
  // 开着的时候迁成了 SQLite：memory_search 从这时起会报「暂不支持」，查空那句当场看，不再请它去用
  if (!process.getBuiltinModule?.('node:sqlite')) return
  const recall = tool(dir, 'zh', 'memory_recall')
  assert.equal(recall.run({ query: UNRELATED.zh }).note, FULL.zh)
  const migrated = spawnSync(process.execPath, [fileURLToPath(new URL('../tools/migrate-storage.mjs', import.meta.url)), dir, '--write'], { encoding: 'utf8' })
  assert.equal(migrated.status, 0, migrated.stderr)
  assert.equal(recall.run({ query: UNRELATED.zh }).note, EMPTY.zh)
})

test('memory_waking 今天已经醒来过：note 按 lang 给，没给 lang 时走中文', t => {
  const expected = {
    zh: '今天已经醒来过了，或者没有要提醒的。',
    en: 'You have already woken up today, or there is nothing to remind you of.'
  }
  for (const lang of ['zh', 'en', undefined]) {
    const dir = tmpDir()
    t.after(() => safeRemove(dir))
    const waking = tool(dir, lang, 'memory_waking')
    const first = waking.run({})
    assert.equal(typeof first.block, 'string')
    assert.ok(first.block.trim().length > 0, `${lang}：第一次醒来有内容`)
    assert.equal('note' in first, false, String(lang))
    const again = waking.run({ peek: true })
    assert.equal(again.block, '', String(lang))
    assert.equal(again.note, expected[lang ?? 'zh'])
  }
})
