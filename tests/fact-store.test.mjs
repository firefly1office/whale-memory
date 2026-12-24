// 事实卡：读写、去重、相关性挑选。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { loadFacts, relevantFacts, renderFactsLine, saveFacts, confidenceOf } from '../packages/core/lib/fact-store.js'
import { extractFacts } from '../packages/core/lib/fact-card.js'
import { tmpDir, safeRemove } from './_safety.mjs'

const newTmp = () => tmpDir('facts-')

test('空目录读出来是空数组', () => {
  const dir = newTmp()
  assert.deepEqual(loadFacts(dir), [])
})

test('写一条再读回来', () => {
  const dir = newTmp()
  const r = saveFacts(dir, [{ kind: 'like', value: '黄焖鸡', subject: 'Leo', ts: 1000 }])
  assert.deepEqual(r, { added: 1, updated: 0 })
  const rows = loadFacts(dir)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].value, '黄焖鸡')
  assert.equal(rows[0].count, 1)
})

test('同 kind+value 不重复堆积，count 累加', () => {
  const dir = newTmp()
  saveFacts(dir, [{ kind: 'like', value: '黄焖鸡', ts: 1000 }])
  const r = saveFacts(dir, [{ kind: 'like', value: '黄焖鸡', ts: 2000, quote: '第二次' }])
  assert.deepEqual(r, { added: 0, updated: 1 })
  const rows = loadFacts(dir)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].count, 2)
  assert.equal(rows[0].ts, 2000)
  assert.equal(rows[0].quote, '第二次')
})

test('坏行跳过，不影响好行', () => {
  const dir = newTmp()
  fs.writeFileSync(path.join(dir, 'fact-cards.jsonl'), '{"kind":"like","value":"火锅"}\nnot-json\n\n', 'utf8')
  const rows = loadFacts(dir)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].value, '火锅')
})

test('有坏行时再存别的事实：坏行一个字节不变地留着，回执报条数', () => {
  const dir = newTmp()
  const file = path.join(dir, 'fact-cards.jsonl')
  const good = '{"kind":"place","value":"城西","subject":"阿甲","ts":2}'
  // 手改时少打逗号、键名打错、写到一半断在半个汉字里
  const broken = [
    Buffer.from('  {"kind":"like","value":"黄焖鸡米饭" "subject":"阿甲"} ', 'utf8'),
    Buffer.from('{"kind":"like","vlaue":"火锅"}', 'utf8'),
    Buffer.concat([Buffer.from('{"kind":"like","value":"咸', 'utf8'), Buffer.from([0xe8, 0x9b])])
  ]
  const nl = Buffer.from('\r\n')
  fs.writeFileSync(file, Buffer.concat([broken[0], nl, Buffer.from(good), nl, nl, broken[1], nl, broken[2]]))
  assert.deepEqual(saveFacts(dir, [{ kind: 'like', value: '火锅', subject: '阿乙', ts: 3 }]), { added: 1, updated: 0, bad: 3 })
  // 存第二次：坏行不丢、不翻倍
  assert.deepEqual(saveFacts(dir, [{ kind: 'like', value: '火锅', subject: '阿乙', ts: 4 }]), { added: 0, updated: 1, bad: 3 })
  const after = fs.readFileSync(file)
  for (const line of broken) {
    const at = after.indexOf(line)
    assert.ok(at >= 0, '坏行没了：' + line.toString())
    assert.equal(after.indexOf(line, at + 1), -1, '坏行多了一份')
  }
  assert.deepEqual(loadFacts(dir).map((f) => f.value), ['城西', '火锅'])
})

test('修好坏行以后，它不会压过后来存的同一条', () => {
  const dir = newTmp()
  const file = path.join(dir, 'fact-cards.jsonl')
  fs.writeFileSync(file, '{"kind":"place","value":"城西" "ts":5}\n')
  saveFacts(dir, [{ kind: 'place', value: '城东', ts: 5 }])
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('"城西" "ts"', '"城西","ts"'))
  assert.deepEqual(saveFacts(dir, []), { added: 0, updated: 0 })
  assert.deepEqual(loadFacts(dir).filter((f) => !f.supersededBy).map((f) => f.value), ['城东'])
})

test('写出来的文件是逐行 JSON，方便手改', () => {
  const dir = newTmp()
  saveFacts(dir, [{ kind: 'project', value: '鲸舟' }, { kind: 'dislike', value: '香菜' }])
  const lines = fs.readFileSync(path.join(dir, 'fact-cards.jsonl'), 'utf8').trim().split('\n')
  assert.equal(lines.length, 2)
  for (const line of lines) assert.ok(JSON.parse(line).kind)
})

test('挑最相关的：提到就优先', () => {
  const facts = [
    { kind: 'like', value: '火锅', count: 1 },
    { kind: 'like', value: '黄焖鸡', count: 5 },
    { kind: 'project', value: '鲸舟', count: 1 }
  ]
  const top = relevantFacts(facts, '晚上吃黄焖鸡吗', { limit: 2 })
  assert.equal(top[0].value, '黄焖鸡')
})

test('没有明显相关的：不硬塞', () => {
  const facts = [{ kind: 'like', value: '火锅', count: 1 }]
  const top = relevantFacts(facts, '今天天气不错', { limit: 3 })
  assert.deepEqual(top, [])
})

test('渲染成一行', () => {
  const line = renderFactsLine([
    { kind: 'like', value: '黄焖鸡' },
    { kind: 'dislike', value: '香菜' }
  ])
  assert.ok(line.startsWith('（你还记得：'))
  assert.ok(line.includes('喜欢黄焖鸡'))
  assert.ok(line.includes('不喜欢香菜'))
})

test('空列表渲染空串', () => {
  assert.equal(renderFactsLine([]), '')
  assert.equal(renderFactsLine(null), '')
})
test('两个人都喜欢咖啡：两条事实各自保留主体与会话', () => {
  const dir = tmpDir('facts-')
  saveFacts(dir, [{ kind: 'like', value: '咖啡', subject: 'Alice', chatKey: 'private:alice', ts: 1000 }])
  saveFacts(dir, [{ kind: 'like', value: '咖啡', subject: 'Bob', chatKey: 'private:bob', ts: 2000 }])
  const rows = loadFacts(dir)
  assert.equal(rows.length, 2, '不能合成一条：' + JSON.stringify(rows))
  const alice = rows.find((f) => f.subject === 'Alice')
  const bob = rows.find((f) => f.subject === 'Bob')
  assert.equal(alice.count, 1)
  assert.equal(bob.count, 1)
  assert.deepEqual(alice.sources, ['private:alice'])
  assert.deepEqual(bob.sources, ['private:bob'])
})

test('同一主体在不同会话说过同一件事：来源都留下', () => {
  const dir = tmpDir('facts-')
  saveFacts(dir, [{ kind: 'like', value: '咖啡', subject: 'Alice', chatKey: 'private:alice', ts: 1000 }])
  saveFacts(dir, [{ kind: 'like', value: '咖啡', subject: 'Alice', chatKey: 'group:9', ts: 2000 }])
  const rows = loadFacts(dir)
  assert.equal(rows.length, 1)
  assert.equal(rows[0].count, 2)
  assert.deepEqual(rows[0].sources.sort(), ['group:9', 'private:alice'])
})

// —— 置信度：算出来的，不落盘 ——

test('说过几次越多越可信；换过会话再加一点', () => {
  const once = confidenceOf({ kind: 'like', value: '火锅', count: 1 })
  const thrice = confidenceOf({ kind: 'like', value: '火锅', count: 3 })
  const multiChat = confidenceOf({ kind: 'like', value: '火锅', count: 1, sources: ['private:a', 'group:9'] })
  assert.ok(thrice > once, `3 次应该比 1 次可信：${thrice} vs ${once}`)
  assert.ok(multiChat > once, `换过会话应该比只在一个会话说过可信：${multiChat} vs ${once}`)
  assert.ok(once >= 0 && thrice <= 1)
})

test('同一次数，越旧越不可信', () => {
  const now = Date.UTC(2026, 11, 3)
  const fresh = confidenceOf({ kind: 'like', value: '火锅', count: 1, ts: now - 86400000 }, { now })
  const old = confidenceOf({ kind: 'like', value: '火锅', count: 1, ts: now - 86400000 * 540 }, { now })
  assert.ok(fresh > old, `新鲜的事实应该更可信：${fresh} vs ${old}`)
})

test('置信度不写进文件：落盘的只有原始证据', () => {
  const dir = tmpDir('facts-')
  saveFacts(dir, [{ kind: 'like', value: '火锅', ts: 1000 }])
  const raw = fs.readFileSync(path.join(dir, 'fact-cards.jsonl'), 'utf8')
  assert.equal(raw.includes('"confidence"'), false, '文件里不该有 confidence：' + raw)
  assert.ok(Number.isFinite(loadFacts(dir)[0].confidence), '读出来要带上算好的置信度')
})

test('置信度每 180 天减半，重复会话只算一次', () => {
  const ts = Date.UTC(2025, 0, 1)
  const fact = { ts, count: 1, sources: ['同一会话', '同一会话'] }
  const scores = [0, 180, 360].map(days => confidenceOf(fact, { now: ts + days * 86400000 }))
  assert.deepEqual(scores, [0.5, 0.25, 0.125])
})

test('关闭冲突处理后重报旧值，保留原有留档标记', () => {
  const dir = tmpDir('facts-')
  const older = { kind: 'project', value: '鲸舟', ts: 1000 }
  saveFacts(dir, [older, { kind: 'project', value: '鲸波', ts: 2000 }])
  saveFacts(dir, [{ ...older, ts: 3000 }], { supersede: false })
  const archived = loadFacts(dir).find(f => f.value === older.value)
  assert.equal(archived.supersededBy, 'project||鲸波')
  assert.equal(archived.supersededAt, 2000)
})

test('时间戳相同的更正按写入顺序，省略时间的重报也能恢复旧值', () => {
  const dir = tmpDir('facts-')
  const first = { kind: 'project', value: '鲸舟', ts: 1000 }
  const second = { kind: 'project', value: '鲸波', ts: 1000 }
  const current = () => loadFacts(dir).filter(f => !f.supersededBy).map(f => f.value)
  saveFacts(dir, [first, second, first])
  assert.deepEqual(current(), ['鲸舟'])
  saveFacts(dir, [{ ...second, ts: undefined }])
  assert.deepEqual(current(), ['鲸波'])
  saveFacts(dir, [first])
  assert.deepEqual(current(), ['鲸波'])
})

// —— 冲突：单值事实新的压旧的，旧的留档 ——

test('项目改名：新的当前、旧的留档，检索只出新的', () => {
  const dir = tmpDir('facts-')
  saveFacts(dir, [{ kind: 'project', value: '鲸舟', ts: 1000 }])
  saveFacts(dir, [{ kind: 'project', value: '鲸波', ts: 2000 }])
  const rows = loadFacts(dir)
  assert.equal(rows.length, 2, '旧的不能删，要留档')
  const cur = rows.find((f) => f.value === '鲸波')
  const old = rows.find((f) => f.value === '鲸舟')
  assert.equal(cur.supersededBy, undefined, '新的应该是当前值')
  assert.equal(old.supersededBy, 'project||鲸波', '旧的应该标上被谁顶掉')
  const top = relevantFacts(rows, '我们那个项目叫什么来着', { limit: 3 })
  assert.deepEqual(top.map((f) => f.value), ['鲸波'])
})

test('又说回旧值：旧值重新成为当前，中间那个下来', () => {
  const dir = tmpDir('facts-')
  saveFacts(dir, [{ kind: 'project', value: '鲸舟', ts: 1000 }])
  saveFacts(dir, [{ kind: 'project', value: '鲸波', ts: 2000 }])
  saveFacts(dir, [{ kind: 'project', value: '鲸舟', ts: 3000 }])
  const rows = loadFacts(dir)
  assert.equal(rows.length, 2)
  const back = rows.find((f) => f.value === '鲸舟')
  const dropped = rows.find((f) => f.value === '鲸波')
  assert.equal(back.supersededBy, undefined)
  assert.equal(dropped.supersededBy, 'project||鲸舟')
  assert.deepEqual(relevantFacts(rows, '项目现在叫什么', { limit: 3 }).map((f) => f.value), ['鲸舟'])
})

test('喜好不是单值：火锅和黄焖鸡互不覆盖', () => {
  const dir = tmpDir('facts-')
  saveFacts(dir, [{ kind: 'like', value: '火锅', ts: 1000 }])
  saveFacts(dir, [{ kind: 'like', value: '黄焖鸡', ts: 2000 }])
  const rows = loadFacts(dir)
  assert.equal(rows.length, 2)
  assert.ok(rows.every((f) => f.supersededBy === undefined), '喜好不该被顶掉：' + JSON.stringify(rows))
})

test('不同主体的单值事实互不干扰', () => {
  const dir = tmpDir('facts-')
  saveFacts(dir, [{ kind: 'name', value: '阿舟', subject: 'Leo', ts: 1000 }])
  saveFacts(dir, [{ kind: 'name', value: '阿波', subject: 'Alice', ts: 2000 }])
  const rows = loadFacts(dir)
  assert.equal(rows.length, 2)
  assert.ok(rows.every((f) => f.supersededBy === undefined), '换个人不该顶掉：' + JSON.stringify(rows))
})

test('没写 subject、只有 personId：两个人的事实互不顶掉，同一个人的照样更正', () => {
  const dir = tmpDir('facts-')
  const say = (personId, text, ts) => saveFacts(dir, extractFacts(text, { personId, ts }))
  say('A', '我住在成都', 1000)
  say('B', '我住在上海', 2000)
  const current = () => loadFacts(dir).filter((f) => !f.supersededBy).map((f) => [f.personId, f.value])
  assert.deepEqual(current(), [['A', '成都'], ['B', '上海']])
  say('A', '我住在杭州', 3000)
  assert.deepEqual(current(), [['B', '上海'], ['A', '杭州']])
  // 两个人说了同一件事：各记各的，说话时不念两遍
  say('A', '我最爱吃火锅', 4000)
  say('B', '我最爱吃火锅', 5000)
  const likes = loadFacts(dir).filter((f) => f.kind === 'like')
  assert.deepEqual(likes.map((f) => [f.personId, f.count]), [['A', 1], ['B', 1]])
  assert.equal(renderFactsLine(relevantFacts(likes, '吃火锅吗')), '（你还记得：你喜欢火锅。）')
})

test('没有 personId 的旧事实：照旧被更新的同类事实顶掉，不会和新的并排当现在', () => {
  const dir = tmpDir('facts-')
  saveFacts(dir, [{ kind: 'place', value: '成都', ts: 1000 }])
  assert.equal(Object.hasOwn(loadFacts(dir)[0], 'personId'), false)
  saveFacts(dir, [{ kind: 'place', value: '上海', personId: 'A', ts: 2000 }])
  const current = () => loadFacts(dir).filter((f) => !f.supersededBy).map((f) => f.value)
  assert.deepEqual(current(), ['上海'])
  // 反过来，不知道是谁说的，不拿去顶掉 A 的
  saveFacts(dir, [{ kind: 'place', value: '北京', ts: 3000 }])
  assert.deepEqual(current(), ['上海', '北京'])
})

test('写了 subject 的：personId 不参与判断，也不落盘', () => {
  const dir = tmpDir('facts-')
  saveFacts(dir, [{ kind: 'place', value: '成都', subject: '阿甲', personId: 'A', ts: 1000 }])
  assert.deepEqual(saveFacts(dir, [{ kind: 'place', value: '成都', subject: '阿甲', personId: 'A2', ts: 2000 }]), { added: 0, updated: 1 })
  assert.equal(fs.readFileSync(path.join(dir, 'fact-cards.jsonl'), 'utf8').includes('personId'), false)
})

test('预算不是单值：两个值都留，不算更正', () => {
  const dir = tmpDir('facts-')
  saveFacts(dir, [{ kind: 'budget', value: '5万', ts: 1000 }])
  saveFacts(dir, [{ kind: 'budget', value: '3千', ts: 2000 }])
  const rows = loadFacts(dir)
  assert.equal(rows.length, 2)
  assert.ok(rows.every((f) => f.supersededBy === undefined), '预算和工资不是同一个槽位：' + JSON.stringify(rows))
})

test('supersede:false 时不标冲突（抽取器给不出一句话还是一个名字的场合）', () => {
  const dir = tmpDir('facts-')
  saveFacts(dir, [{ kind: 'project', value: '和朋友合伙搞公司', ts: 1000 }])
  saveFacts(dir, [{ kind: 'project', value: '第二个项目', ts: 2000 }], { supersede: false })
  const rows = loadFacts(dir)
  assert.equal(rows.length, 2)
  assert.ok(rows.every((f) => f.supersededBy === undefined), '关掉以后一条都不该被顶：' + JSON.stringify(rows))
})

test('provenance merges by strength, including implicit self reports', () => {
  const dir = newTmp()
  const base = { kind: 'like', value: '咖啡' }
  const levels = ['roleplay','bot-inference','reported',undefined,'tool-observation','user-confirmed']
  for (const provenance of levels) {
    saveFacts(dir, [{ ...base, provenance }])
    const [saved] = loadFacts(dir)
    assert.equal(saved.provenance, provenance)
    assert.equal(Object.hasOwn(saved, 'provenance'), provenance !== undefined)
  }
  saveFacts(dir, [base])
  assert.equal(loadFacts(dir)[0].provenance, 'user-confirmed')
  assert.throws(() => saveFacts(dir, [{ ...base, provenance: 'unknown' }]), /provenance/)
})

test('inferences require opt-in, roleplay stays hidden, reports are attributed', () => {
  for (const provenance of ['roleplay', 'bot-inference', 'reported']) {
    const facts = [{ kind: 'like', value: '咖啡', provenance }]
    assert.equal(relevantFacts(facts, '咖啡').length, provenance === 'reported' ? 1 : 0)
    const shown = relevantFacts(facts, '咖啡', { includeInferred: true })
    if (provenance === 'roleplay') { assert.deepEqual(shown, []); continue }
    assert.ok(renderFactsLine(shown).includes(provenance === 'reported' ? '（听别人说的）' : '（推测，没确认）'))
    assert.ok(renderFactsLine(shown, { lang: 'en' }).includes(provenance === 'reported' ? 'reported by someone else' : 'inferred, unconfirmed'))
  }
})

test('有坏字节的行：JSON 看着合法也算看不懂，原样留着', (t) => {
  const dir = tmpDir('fact-bytes-')
  t.after(() => safeRemove(dir))
  const file = path.join(dir, 'fact-cards.jsonl')
  const broken = Buffer.concat([Buffer.from('{"kind":"like","value":"'), Buffer.from([0xe8, 0x9b]), Buffer.from('"}\n')])
  fs.writeFileSync(file, broken)
  assert.equal(saveFacts(dir, [{ kind: 'like', value: '米饭' }]).bad, 1)
  assert.ok(fs.readFileSync(file).includes(broken))
  assert.deepEqual(loadFacts(dir).map((f) => f.value), ['米饭'])
})

test('名字恰好写成 person:A 的，不和按 personId 分的 A 合成一个人', (t) => {
  const dir = tmpDir('fact-owner-')
  t.after(() => safeRemove(dir))
  const place = { kind: 'place', value: '成都' }
  const got = saveFacts(dir, [{ ...place, subject: 'person:A', ts: 1 }, { ...place, personId: 'A', ts: 2 }, { ...place, subject: 'subject:person:A', ts: 3 }])
  assert.deepEqual([got.added, got.updated], [3, 0])
  assert.equal(loadFacts(dir).some((f) => f.supersededBy), false)
})
