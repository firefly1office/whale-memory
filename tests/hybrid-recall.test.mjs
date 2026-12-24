// 混合检索（阶段 2）：默认路径不变、同义词不硬凑、上下文只排序不放行、封存照旧、mark 照旧
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'

import * as exp from '../packages/core/lib/self-experience.js'
import { hybridRank, variantsOf, tokensOf, buildIndex, bm25Scores, HYBRID_MIN_COVER, SYNONYMS } from '../packages/core/lib/hybrid-recall.js'
import { safeRemove, tmpDir } from './_safety.mjs'

function tmp(t) {
  const dir = tmpDir('whale-hybrid-')
  t.after(() => safeRemove(dir))
  return dir
}
const ids = (rows) => rows.map((r) => r.id)

test('月份和事件线索一起匹配，只借出不能证明后来归还', () => {
  const make = (id, day, text) => ({ id, day, at: day, weight: 'normal', later: [], then: { text } })
  const rows = [make('winter', '2025-12-03', '和姐姐一起整理票根'), make('spring', '2026-04-12', '和姐姐一起整理票根')]
  const find = (query, records = rows) => ids(hybridRank({ rows: records, query, passageFallback: true }))
  assert.deepEqual(find('十二月和姐姐一起整理票根'), ['winter'])
  assert.deepEqual(find('十二月办理护照'), [])
  const borrowed = make('loan', '2026-02-02', '把我的旧唱片借给了同学')
  assert.deepEqual(find('把旧唱片还给了同学', [borrowed]), [])
})

function assertOccurrence(text, query, occurred, later = []) {
  const row = { id: 'diary', then: { text }, later }
  const options = { rows: [row], query, passageFallback: true }
  const expected = occurred ? [row.id] : []
  assert.deepEqual(ids(hybridRank(options)), expected, 'hybrid')
  assert.deepEqual(ids(hybridRank({ ...options, verified: true })), expected, 'verified')
  // High similarity alone cannot establish that an event happened.
  assert.deepEqual(ids(hybridRank({ ...options, embed: () => [1] })), expected, 'hybrid with an embedding')
}

for (const [text, query, occurred] of [
  ['盼着下周和他去看海', '我们去看海了吗', false],
  ['昨晚梦见我们去了海边', '我们去过海边吗', false],
  ['希望他明天能来', '他来了吗', false],
  ['要是能一起过生日就好了', '一起过生日了吗', false],
  ['今天我们去看海了', '我们去看海了吗', true],
  ['我想起来上次去过海边', '我们去过海边吗', true],
  ['梦想成真，我们真的去了海边', '我们去过海边吗', true],
  ['今天和希望小学的同学去了海边', '我们去过海边吗', true],
  ['海边比想象中更美，我们在那里看海了', '我们看海了吗', true],
  ['昨晚我梦见，我们去了海边。', '我们去过海边吗', false],
  ['我一直幻想着，我们能一起去海边。', '我们去过海边吗', false],
  ['今天我们去了充满希望的海边。', '我们去过海边吗', true],
  ['怀着对未来的憧憬我们去了海边。', '我们去过海边吗', true],
  ['昨晚梦见我们去了海边', '昨晚梦见去海边了吗', true]
]) {
  test(`发生过的事：${query} / ${text}`, () => {
    assertOccurrence(text, query, occurred)
  })
}

test('过去事件可由真实后记作证，后记中的梦不能补足正文', () => {
  const query = '我们去过海边吗'
  assertOccurrence('昨天在家做饭。', query, false, [{ at: '2026-01-02', thought: '昨晚梦见我们去了海边。' }])
  const later = [{ at: '2026-01-02', thought: '今天我们真的去了海边。' }]
  assertOccurrence('昨晚梦见我们去了海边。', query, true, later)
  const row = { id: 'diary', then: { text: '昨晚梦见我们去了海边。' }, later }
  for (const mode of [{}, { verified: true }, { embed: () => [1] }]) {
    const [hit] = hybridRank({ rows: [row], query, passageFallback: true, ...mode })
    assert.equal(hit.hybridEvidence.source, 'later[0].thought')
    assert.equal(hit.hybridEvidence.text, '今天我们真的去了海边')
  }
  assertOccurrence('昨晚梦见我们去了海边。我们做了海边纪念册。', query, false)
})

test('愿望与事实写在同一条经历时按所问的事件取证', () => {
  const sea = '今天我们去看海了，盼着一起过生日'
  assertOccurrence(sea, '一起过生日了吗', false)
  assertOccurrence(sea, '我们去看海了吗', true)
  const birthday = '希望能一起去看海，我们今天一起过生日了'
  assertOccurrence(birthday, '我们去看海了吗', false)
  assertOccurrence(birthday, '一起过生日了吗', true)
})

test('同一天的日记只给已发生的分句补日期', () => {
  const row = { id: 'diary', day: '2028-02-14', then: { text: '收起了展板，梦见点亮了灯笼。' }, later: [] }
  const find = query => ids(hybridRank({ rows: [row], query, passageFallback: true }))
  assert.deepEqual(find('二月展板'), [row.id])
  assert.deepEqual(find('二月灯笼'), [])
  row.then.text = '二月梦见点亮了灯笼。'
  assert.deepEqual(find('二月灯笼'), [])
  row.then.text = '梦见点亮了展板。二月我们真的点亮了灯笼。'
  assert.deepEqual(find('二月灯笼'), [row.id])
})

test('默认还是字面检索：换个说法不会硬凑', (t) => {
  const dir = tmp(t)
  const flower = exp.addExperience(dir, { text: '去花店买了一束小雏菊，插在窗台的玻璃瓶里' })
  assert.deepEqual(ids(exp.recall(dir, '买花')), [], 'literal 不该把「花店」当成「买花」')
  const hits = exp.recall(dir, '买花', { ranker: 'hybrid' })
  assert.equal(hits.length, 1, 'hybrid 应当靠同义词找到')
  assert.equal(hits[0].id, flower.id)
})

test('开放式追问需有一段可见的经历同时写到上轮话题和本轮事物', (t) => {
  const dir = tmp(t)
  const event = exp.addExperience(dir, { text: '纸鸢社在河岸放风筝，线轴忽然卡住。' })
  const opts = { ranker: 'hybrid', context: '纸鸢社' }
  const find = q => exp.recall(dir, q, opts)
  assert.equal(find('线轴那事怎么回事？')[0].id, event.id)
  assert.deepEqual(find('马车那事怎么回事？'), [])
  exp.setSealed(dir, { id: event.id, sealed: true })
  assert.deepEqual(find('线轴那事怎么回事？'), [])
  assert.deepEqual(find('你们在那儿做了什么？'), [])
})

test('省略考试名的分数追问只从该项成绩取证', (t) => {
  const dir = tmp(t)
  const opts = { ranker: 'hybrid', context: '你那场素描考试' }
  const find = () => exp.recall(dir, '最后打了多少分？', opts)
  exp.addExperience(dir, { text: '素描考试延期了，声乐成绩为八十分。' })
  exp.addExperience(dir, { text: '隔壁班的素描考试总分是一百分。' })
  exp.addExperience(dir, { text: '素描考试成绩为八十分是我的个人目标。' })
  assert.deepEqual(find(), [])
  const row = exp.addExperience(dir, { text: '素描考试的成绩出来了，林老师给了 86 分。' })
  assert.equal(find()[0].id, row.id)
  assert.ok(find()[0].hybridEvidence.text.includes('86 分'))
})

test('hybrid 的防编造门槛没放宽：沾边但不是同一件事，仍然返回空', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '开始读《海上灯塔》，第一章写守灯人搬进塔里的第一个晚上' })
  assert.deepEqual(ids(exp.recall(dir, '灯塔里的猫', { ranker: 'hybrid' })), [], '那条经历里没有猫')
  assert.deepEqual(ids(exp.recall(dir, '灯塔里的猫', { ranker: 'literal' })), [])
  assert.deepEqual(ids(exp.recall(dir, '量子力学的波函数坍缩', { ranker: 'hybrid' })), [])
})

test('封存的不召回；她自己要翻时 hybrid 也看得到', (t) => {
  const dir = tmp(t)
  const row = exp.addExperience(dir, { text: '和妈妈在电话里吵了一架，挂了以后在楼梯上坐了很久' })
  assert.equal(exp.setSealed(dir, { id: row.id, sealed: true }).ok, true)
  assert.deepEqual(ids(exp.recall(dir, '和妈妈吵架', { ranker: 'hybrid' })), [], '封存的不该被召回')
  assert.throws(() => exp.recall(dir, '和妈妈吵架', { ranker: 'hybrid', includeSealed: true }), (e) => e.code === 'SEALED_REASON_REQUIRED')
  const seen = exp.recall(dir, '和妈妈吵架', { ranker: 'hybrid', includeSealed: true, reason: 'test:her-own-look' })
  assert.deepEqual(ids(seen), [row.id], '她自己要翻时仍然看得到')
})

test('多轮追问：代词句靠上下文排序，上下文不替它放行', (t) => {
  const dir = tmp(t)
  const play = exp.addExperience(dir, { text: '阿禾想了想，先不退话剧社，只请两周假' })
  const form = exp.addExperience(dir, { text: '报名表交上去以后，我又想了想，还是退掉了' })
  const q = '她后来退了吗'
  const withPlay = exp.recall(dir, q, { ranker: 'hybrid', limit: 1, context: ['阿禾 话剧社'] })
  assert.deepEqual(ids(withPlay), [play.id], '上下文提到话剧社，应当先想起话剧社那条')
  const withForm = exp.recall(dir, q, { ranker: 'hybrid', limit: 1, context: ['报名表'] })
  assert.deepEqual(ids(withForm), [form.id], '换一个上下文，应当先想起另一条')
  // 有内容词的问句，上下文只影响排序：覆盖率不到门槛仍然返回空。
  // 这里用一句「整段命中另一条经历」的上下文：实现要是让 context 无条件进门槛，这条会返回东西。
  assert.deepEqual(ids(exp.recall(dir, '阿禾的生日', { ranker: 'hybrid', context: ['阿禾 话剧社 两周假'] })), [],
    '上下文不能替「生日」这个不存在的细节放行')
})

test('mark=true 走同一条事件通道：只追加 recall 事件，经历文件逐字节不变', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '去花店买了一束小雏菊' })
  const file = path.join(dir, 'self-experience.jsonl')
  const before = fs.readFileSync(file)
  const hits = exp.recall(dir, '买花', { ranker: 'hybrid', mark: true })
  assert.equal(hits.length, 1)
  assert.equal(hits[0].recalls, 1, '返回体里的想起次数就地 +1')
  assert.ok(fs.readFileSync(file).equals(before), '经历文件不该被碰')
  assert.equal(exp.loadAll(dir)[0].recalls, 1, '下一次读取自然对上')
})

test('混合检索确定性：同样的数据、查询、参数，顺序固定；limit 生效', (t) => {
  const dir = tmp(t)
  for (const text of ['外婆家的桂花树今年开得晚', '外婆在门口等我，手里拿着热红薯', '桂花糕的做法我忘了']) {
    exp.addExperience(dir, { text })
  }
  const a = exp.recall(dir, '桂花', { ranker: 'hybrid', limit: 2 }).map((r) => r.id)
  const b = exp.recall(dir, '桂花', { ranker: 'hybrid', limit: 2 }).map((r) => r.id)
  assert.deepEqual(a, b)
  assert.equal(a.length, 2, '两条都写了桂花')
  assert.equal(exp.recall(dir, '桂花', { ranker: 'hybrid', limit: 1 }).length, 1, 'limit 要生效')
})

test('未知的 ranker 直接报错，不静默退回', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '灯塔' })
  assert.throws(() => exp.recall(dir, '灯塔', { ranker: 'vector' }), /ranker/)
})

test('短查询不放宽：三个内容单元只对上两个（0.667）仍然返回空', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '给外婆打电话，她说院子里的桂花今年开得晚' })
  exp.addExperience(dir, { text: '开始读《海上灯塔》，第一章写守灯人搬进塔里的第一个晚上' })
  exp.addExperience(dir, { text: '开始读《慢船去北方》，书页有股旧纸味' })
  // 这三个都是「少了关键字」的短句：桂花糕没有糕、灯塔猫没有猫、去北京没有北京。
  // 门禁对 ≤3 个内容单元按 0.7 算，所以不会被 2/3 = 0.667 放行。
  for (const q of ['桂花糕', '灯塔猫', '去北京']) {
    assert.deepEqual(ids(exp.recall(dir, q, { ranker: 'hybrid' })), [], q + ' 不该被放行')
    assert.deepEqual(ids(exp.recall(dir, q, { ranker: 'literal' })), [])
  }
  // 对照：整词都在的短查询照常召回
  assert.equal(exp.recall(dir, '桂花', { ranker: 'hybrid' }).length, 1)
  assert.equal(exp.recall(dir, '灯塔', { ranker: 'hybrid' }).length, 1)
})

test('ranker 传 null 按默认 literal 处理；空查询两种排序的差别是写明了的', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '去花店买了一束小雏菊' })
  const viaNull = exp.recall(dir, '花店', { ranker: null }).map((r) => r.id)
  assert.deepEqual(viaNull, exp.recall(dir, '花店').map((r) => r.id), 'null 应当按 literal')
  assert.deepEqual(ids(exp.recall(dir, '')), ids(exp.recall(dir, '', { limit: 1 })), 'literal 空查询照旧')
  assert.deepEqual(ids(exp.recall(dir, '', { ranker: 'hybrid' })), [], 'hybrid 空查询返回空')
})

test('同义词表按字面替换，变体数量有上限', () => {
  assert.ok(SYNONYMS.length >= 20)
  assert.ok(variantsOf('买花那天').includes('花店那天'))
  assert.ok(variantsOf('姥姥在门口等我').includes('外婆在门口等我'))
  assert.deepEqual(variantsOf('量子力学的波函数坍缩'), ['量子力学的波函数坍缩'], '表里没有的词不该凭空变')
  assert.ok(variantsOf('外婆 姥姥 外公 姥爷 吵架 拌嘴 道歉 认错 失眠 睡不着').length <= 8, '变体数要有上限')
})

test('n-gram 与 BM25：中文按 2–3 字滑窗，整词才算', () => {
  assert.ok(tokensOf('海上灯塔').includes('灯塔'))
  assert.ok(tokensOf('海上灯塔').includes('海上灯'))
  const index = buildIndex(['外婆家的桂花树', '去花店买了一束雏菊'])
  const scores = bm25Scores(index, ['桂花'])
  assert.equal(scores.length, 2)
  assert.ok(scores[0] > 0 && scores[1] === 0)
  assert.ok(HYBRID_MIN_COVER > 0 && HYBRID_MIN_COVER < 1)
})

test('两处换说法时找回对应经历，不组合仅仅相关的线索', (t) => {
  const dir = tmp(t)
  const examples = [
    ['午饭后把外公的照片放进钱包。', '姥爷的相片'],
    ['大雨过后，宿舍里的志愿者来帮忙。', '寝室里的义工'],
    ['今天在食堂领了工资。', '饭堂的薪水'],
    ['外婆挑出几只橘子。', '姥姥的桔子'],
    ['出门之前给外公拍照。', '给姥爷照相'],
    ['翻箱子找到了宿舍的照片。', '寝室的相片']
  ]
  const expected = examples.map(([text]) => exp.addExperience(dir, { text }).id)
  for (const [i, [, query]] of examples.entries()) {
    assert.deepEqual(ids(exp.recall(dir, query, { ranker: 'hybrid', limit: 1 })), [expected[i]], query)
  }
  assert.ok(variantsOf('寝室饭堂').includes('宿舍食堂'))
  assert.ok(!variantsOf('姥姥买花').includes('外婆花店'))
})

test('追问可以承接话题，新提的对象必须在候选经历中', (t) => {
  const dir = tmp(t)
  const row = exp.addExperience(dir, { text: '在宿舍食堂看见一盏灯。' })
  const opts = { ranker: 'hybrid', context: '宿舍食堂' }
  assert.deepEqual(ids(exp.recall(dir, '后来呢？', opts)), [row.id])
  assert.deepEqual(ids(exp.recall(dir, '猫呢？', opts)), [])
  assert.deepEqual(ids(exp.recall(dir, '  ', opts)), [])
  exp.setSealed(dir, { id: row.id, sealed: true })
  assert.deepEqual(ids(exp.recall(dir, '寝室饭堂', opts)), [])
  assert.deepEqual(ids(exp.recall(dir, '后来呢？', opts)), [])
})

test('断开的动宾词只作补充命中，原文直接命中优先', (t) => {
  const dir = tmp(t)
  const long = exp.addExperience(dir, { text: '午后寄了一封信。', weight: 'important' })
  const direct = exp.addExperience(dir, { text: '第一次寄信。', weight: 'minor' })
  const opts = { ranker: 'hybrid' }
  const hits = exp.recall(dir, '寄信', opts)
  assert.deepEqual(ids(hits), [direct.id, long.id])
  assert.equal(hits[1].hybridMatch, 'passage')
  assert.deepEqual(hits[1].matchedIn, ['then'])
  exp.setSealed(dir, { id: long.id, sealed: true })
  assert.deepEqual(ids(exp.recall(dir, '寄信', opts)), [direct.id])
})

test('改述须在同一段原文找到线索，不能从橙色桌子拼出橙子', (t) => {
  const dir = tmp(t)
  const fruit = exp.addExperience(dir, { text: '橙子剥开以后特别甜。' })
  exp.addExperience(dir, { text: '橙色桌子上放着甜汤。' })
  exp.addExperience(dir, { text: '捡到一个橙子。', thought: '甜汤很好喝。' })
  assert.deepEqual(ids(exp.recall(dir, '橙子太甜', { ranker: 'hybrid' })), [fruit.id])
})

test('省略话题的数量追问要有相应单位的原文，后记按时间截断', (t) => {
  const dir = tmp(t)
  const row = exp.addExperience(dir, { text: '傍晚抄经，抄完十二行。' })
  const opts = { ranker: 'hybrid', context: '抄经' }
  assert.deepEqual(ids(exp.recall(dir, '抄了多少页', opts)), [])
  exp.reviseExperience(dir, { id: row.id, thought: '这次抄了十二页。' })
  const note = exp.recall(dir, '抄了多少页', opts)[0]
  assert.equal(note.id, row.id)
  assert.ok(note.matchedLater.some(n => n.thought === '这次抄了十二页。'))
  assert.deepEqual(ids(exp.recall(dir, '抄了多少页', { ...opts, asOf: '2000-01-01' })), [])
})

test('读书类线索只在书的记录和引文中补找，不借同类物件替代', (t) => {
  const dir = tmp(t)
  const read = exp.addExperience(dir, { kind: '读书', text: '今天读到下一节。', quote: { text: '铜铃挂在树上。', source: '岛上的故事' } })
  exp.addExperience(dir, { kind: '其它', text: '铜铃挂在树上。' })
  exp.addExperience(dir, { kind: '读书', text: '读完第二章。', thought: '明天想买个铜铃。' })
  const opts = { ranker: 'hybrid' }
  const hits = exp.recall(dir, '书里写到的铜铃', opts)
  assert.deepEqual(ids(hits), [read.id])
  assert.deepEqual(hits[0].matchedIn, ['quote'])
  assert.deepEqual(ids(exp.recall(dir, '书里写到的铜铃品牌', opts)), [])
})

test('同一段虽有两条罕见线索，也不能补出毫无依据的地点', (t) => {
  const dir = tmp(t)
  exp.addExperience(dir, { text: '走操场走了三圈，看见有人放风筝。' })
  assert.deepEqual(ids(exp.recall(dir, '火星站看见风筝', { ranker: 'hybrid' })), [])
})

test('verified 在实际 BM25 候选里核对原文，返回具体字段并保留全部排名供诊断', () => {
  const note = { thought: '外婆说嗓子疼。' }
  const rows = [{ id: 'voice', then: { text: '给家里回了电话。' }, later: [note] },
    { id: 'walk', then: { text: '外婆常去散步。' } }]
  const opts = { rows, query: '外婆喉咙痛' }
  assert.deepEqual(hybridRank(opts), [])
  let audit
  const [hit] = hybridRank({ ...opts, verified: true, onAudit: a => { audit = a } })
  assert.equal(hit.id, 'voice')
  assert.equal(hit.hybridMatch, 'verified')
  assert.deepEqual(hit.hybridEvidence, { field: 'later', source: 'later[0].thought', text: '外婆说嗓子疼' })
  assert.deepEqual(hit.matchedLater, [note])
  assert.deepEqual(audit.acceptedIds, ['voice'])
  assert.ok(audit.bm25Ids.includes('walk'))
  assert.equal(audit.candidates.find(c => c.id === 'walk').decision, 'rejected')
  assert.deepEqual(hybridRank({ ...opts, verified: true, limit: 0 }), [])
})

test('公开 hybrid 入口查空时用同一条可见引文补查，当时点和封存仍有效', t => {
  const dir = tmp(t)
  const row = exp.addExperience(dir, { text: '给家里回了电话。' })
  exp.reviseExperience(dir, { id: row.id, thought: '外婆说嗓子疼。' })
  const find = options => exp.recall(dir, '外婆喉咙痛', { ranker: 'hybrid', ...options })
  const [hit] = find()
  assert.equal(hit.id, row.id)
  assert.equal(hit.hybridEvidence.source, 'later[0].thought')
  assert.equal(hit.hybridEvidence.text, '外婆说嗓子疼')
  assert.deepEqual(find({ asOf: '2000-01-01' }), [])
  exp.addExperience(dir, { text: '院里的梨树冬天只剩枝，春天会开花。' })
  assert.deepEqual(exp.recall(dir, '梨树有多高', { ranker: 'hybrid' }), [])
  exp.setSealed(dir, { id: row.id, sealed: true })
  assert.deepEqual(find(), [])
})

test('hybrid 能用同义词找到没有共同二元词的引文', t => {
  const dir = tmp(t)
  const row = exp.addExperience(dir, { text: '妈妈说嗓子疼。' })
  exp.addExperience(dir, { text: '妈妈昨天来散步。' })
  const hits = exp.recall(dir, '母亲喉咙痛', { ranker: 'hybrid' })
  assert.deepEqual(ids(hits), [row.id])
  assert.equal(hits[0].hybridEvidence.text, '妈妈说嗓子疼')
})

test('hybrid 用同句陈述核对同义词，保留原文引文', () => {
  const rows = ['工坊聚餐。', '工坊没有聚餐。', '工坊聚餐了吗？', '工坊开会。隔壁聚餐。']
    .map((text, i) => ({ id: String(i), then: { text } }))
  const hits = hybridRank({ rows, query: '工坊一起吃饭', passageFallback: true })
  assert.deepEqual(ids(hits), ['0'])
  assert.deepEqual(hits[0].hybridEvidence, { field: 'then', source: 'then.text', text: '工坊聚餐' })
})

test('同样的词属于不同动作时，关键词顺序可以分辨两次经历', t => {
  const dir = tmp(t)
  const first = exp.addExperience(dir, { text: '我去车棚取雨披，再去茶亭还钥匙。' })
  const second = exp.addExperience(dir, { text: '我去茶亭取钥匙，再到车棚还雨披。' })
  const opts = { ranker: 'hybrid', limit: 1 }
  assert.deepEqual(ids(exp.recall(dir, '车棚 取 雨披 茶亭 还 钥匙', opts)), [first.id])
  assert.deepEqual(ids(exp.recall(dir, '茶亭 取 钥匙 车棚 还 雨披', opts)), [second.id])
})

test('追问收纳动作须在同一句中指向所问物件', t => {
  const dir = tmp(t)
  const opts = { ranker: 'hybrid', context: '画展落选' }
  exp.addExperience(dir, { text: '画展落选，把信封收进抽屉。' })
  exp.addExperience(dir, { text: '画展落选。把画稿收进抽屉。' })
  const find = () => exp.recall(dir, '画稿收起来了吗', opts)
  assert.deepEqual(find(), [])
  const record = exp.addExperience(dir, { text: '画展落选，把画稿收进抽屉。' })
  const [hit] = find()
  assert.equal(hit.id, record.id)
  assert.equal(hit.hybridEvidence.text, '画展落选，把画稿收进抽屉')
})

test('哪张只占选择槽，量词和承接的物件必须在现场', t => {
  const dir = tmp(t)
  const opts = { ranker: 'hybrid', context: '整理剪纸' }
  exp.addExperience(dir, { text: '整理剪纸，把照片从纸盒里拿出来，挑了一张。' })
  exp.addExperience(dir, { text: '把剪纸从纸盒里拿出来，挑了一本。' })
  exp.addExperience(dir, { text: '把剪纸从纸盒里拿出来，挑了一张海报。' })
  const find = () => exp.recall(dir, '挑了哪张', opts)
  assert.deepEqual(find(), [])
  const record = exp.addExperience(dir, { text: '把剪纸从纸盒里拿出来，挑了一张送人。' })
  assert.deepEqual(ids(find()), [record.id])
  exp.setSealed(dir, { id: record.id, sealed: true })
  assert.deepEqual(find(), [])
})

test('数量追问同时锚定上一轮事件、收费项目与货币单位', t => {
  const dir = tmp(t)
  const opts = { ranker: 'hybrid', context: '去还展柜钥匙' }
  exp.addExperience(dir, { text: '去还展柜钥匙，登记费待定，押金十元。' })
  exp.addExperience(dir, { text: '出门买邮票，登记费五元。' })
  const find = () => exp.recall(dir, '登记费交了多少', opts)
  assert.deepEqual(find(), [])
  const record = exp.addExperience(dir, { text: '去还展柜钥匙，登记费八元。' })
  assert.deepEqual(ids(find()), [record.id])
  assert.deepEqual(find()[0].hybridEvidence.text, '去还展柜钥匙，登记费八元')
  exp.addExperience(dir, { text: '最后去了海边。' })
  assert.deepEqual(exp.recall(dir, '最后去了吗', { ranker: 'hybrid', context: '报名插画展' }), [])
})

test('verified 拦截不同人物、地点、数量、否定、属性及动作方向', () => {
  const rows = [{ id: 'rain', then: { text: '阿岑在东堤站买了三把雨伞。' } }]
  const recall = query => hybridRank({ rows, query, verified: true })
  assert.deepEqual(ids(recall('阿岑在东堤站买了三把雨伞')), ['rain'])
  for (const query of ['阿蓝在东堤站买了三把雨伞', '阿岑在西堤站买了三把雨伞',
    '阿岑在东堤站买了五把雨伞', '阿岑在东堤站没买雨伞', '阿岑在东堤站卖了三把雨伞',
    '阿岑在东堤站买的雨伞是什么颜色', '阿岑在东堤站买了雨伞，价格是多少']) {
    assert.deepEqual(ids(recall(query)), [], query)
  }
  assert.deepEqual(ids(recall('阿岑买了3把雨伞')), ['rain'])
})

test('verified 按上一轮限定代词所指，主动换话题仍能检索新事件', () => {
  const rows = [
    { id: 'clock', then: { text: '修理钟表，姐姐用细针挑出齿轮里的纤维。' } },
    { id: 'lamp', then: { text: '修理台灯，妹妹用胶布固定了裂开的灯座。' } }
  ]
  const search = q => ids(hybridRank({ rows, query: q, context: '妹妹那盏台灯的灯座',
    verified: true }))
  assert.deepEqual(search('她当时用细针挑出纤维了吗'), [])
  assert.deepEqual(search('她后来用细针挑出纤维了吗'), [])
  assert.deepEqual(search('她用胶布固定灯座'), ['lamp'])
  assert.deepEqual(search('姐姐用细针挑出齿轮里的纤维'), ['clock'])
})

test('verified 核对所问部件、用途和拆取动作，不能只认出场景', () => {
  const rows = [
    { id: 'market', then: { text: '陪朋友逛花市，摊主送了一把花。' } },
    { id: 'bamboo', then: { text: '小时候在门口种过一丛竹子。' } },
    { id: 'cart', then: { text: '我借来手推车，把折叠椅和背篓送回库房。' } }]
  const check = query => ids(hybridRank({ rows, query, verified: true }))
  for (const q of ['花市的香料摊', '竹子的根茎有什么用', '谁拆下折叠椅的靠背拿去装在手推车上']) assert.deepEqual(check(q), [])
  rows.push({ id: 'spice', then: { text: '花市的香料摊在东门。' } })
  assert.deepEqual(check('花市的香料摊'), ['spice'])
})

test('verified 引用连续原句，换人、换物、隔段和明确更正均不拼接', () => {
  const first = '阿岑在窗边修理一盏台灯'
  const continuation = '她用铜丝把它固定好了'
  const query = '阿岑修理台灯用铜丝'
  const search = (text, later = []) => hybridRank({ rows: [{ id: 'lamp', then: { text }, later }], query, verified: true })
  const [hit] = search(first + '。' + continuation + '。')
  assert.deepEqual(hit.hybridEvidence, { field: 'then', source: 'then.text', text: first + '。' + continuation })
  assert.equal(search(first + '。这盏台灯的底座用铜丝绕紧了。').length, 1)
  for (const next of ['阿青用铜丝把它固定好了', '我用铜丝把它固定好了', '她用铜丝修理了收音机',
    '她用铜丝修了收音机，又把它固定好了', '这盏台灯是阿青用铜丝修的', '次日她用铜丝把它固定好了']) {
    assert.deepEqual(search(first + '。' + next), [], next)
  }
  assert.deepEqual(search(first + '。\n' + continuation), [])
  assert.deepEqual(search(first, [{ thought: continuation }]), [])
  assert.deepEqual(search(first + '。' + continuation + '。更正一下，材料是棉线。'), [])
  assert.deepEqual(search('阿岑修理台灯用铜丝。其实不是铜丝，是棉线。'), [])
})

test('verified 的引用不能拼接同一条经历中的不同事件或另一天的后记', () => {
  const query = '相机挂绳'
  const rows = [{ id: 'two-events', then: { text: '拿出相机。' }, later: [{ thought: '挂绳找到了。' }] },
    { id: 'one-event', then: { text: '重新装好相机的挂绳。' } }]
  assert.deepEqual(ids(hybridRank({ rows, query, verified: true })), ['one-event'])
})

for (const ranker of ['hybrid', 'verified']) {
  test(ranker + ' 核对完整金额和小数，保留带千分位的原文', t => {
    const find = (text, query) => {
      const dir = tmp(t)
      exp.addExperience(dir, { text })
      return exp.recall(dir, query, { ranker }).map(r => r.then.text)
    }
    const comma = '换空调花了1,200元，师傅下午来的'
    const plain = comma.replace(',', '')
    assert.deepEqual(find(comma, '换空调花了1200元'), [comma])
    assert.deepEqual(find(plain, '换空调花了1,200元'), [plain])
    assert.deepEqual(find(comma, '换空调花了200元'), [])
    const run = '跑了3.5公里，腿很酸'
    assert.deepEqual(find(run, '跑了3.5公里'), [run])
    for (const n of ['5', '3', '3.6']) assert.deepEqual(find(run, '跑了' + n + '公里'), [])
  })
}
