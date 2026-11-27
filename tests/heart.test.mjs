// whale-heart 的护栏：这些用例守的不是「功能对不对」，而是「有没有造假、有没有越界」。
// 全部在系统临时目录里跑，角色与内容都是造出来的。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { safeRemove, tmpDir } from './_safety.mjs'
import { beat, bridge, introduce, thinkers, moments, attention, expectations, selfModel, switches, outbox, body, prompt, mirror } from '../packages/heart/index.js'

const T0 = Date.parse('2027-03-01T00:00:00.000Z')
const MIN = 60 * 1000
function tmp(t) { const dir = tmpDir('whale-heart-test-'); t.after(() => safeRemove(dir)); return dir }
const said = (text, from = '阿禾') => ({ from, text })
// 一个按剧本走、同时把每拍看到的 context 记下来的想者
function recorder(steps) {
  const seen = []
  const think = thinkers.scripted(steps.map((s) => (c) => { seen.push(c); return typeof s === 'function' ? s(c) : s }))
  return { think, seen }
}

test('空的创世：第一拍眼前只有外面来的那句话；她自己的东西不拉不来（只拉不推）', async (t) => {
  const dir = tmp(t)
  introduce(dir, { by: '写故事的人', lines: ['她话不多。'] }, { now: T0 - MIN })
  const { think, seen } = recorder([
    { acts: [{ type: 'question', text: '我为什么读得慢' }] },
    { acts: [{ type: 'rest' }] },
    { acts: [{ type: 'pull', shelves: ['questions', 'told'] }] },
    { acts: [{ type: 'rest' }] }
  ])
  await beat(dir, { think, percepts: [said('早')], now: T0 })
  assert.deepEqual(seen[0].workspace.map((w) => w.kind), ['addressed'])
  assert.deepEqual(seen[0].self.carried, [])
  assert.equal(seen[0].justNow, null)
  await beat(dir, { think, percepts: [said('第二句')], now: T0 + 10 * MIN })
  assert.equal(seen[1].workspace.some((w) => w.kind === 'question' || w.kind === 'told'), false, '没拉之前，问题和别人的描述都不该出现')
  await beat(dir, { think, percepts: [said('第三句')], now: T0 + 20 * MIN })
  await beat(dir, { think, percepts: [said('第四句')], now: T0 + 30 * MIN, capacity: 4 })
  assert.equal(seen[3].workspace.some((w) => w.kind === 'question'), true, '拉了之后才来')
  assert.equal(seen[3].workspace.some((w) => w.kind === 'told'), true)
})

test('安静就是安静：没有够分量的东西、也不是她约的时间——这一拍不发生，一个字节都不写', async (t) => {
  const dir = tmp(t)
  const { think } = recorder([{ thought: '想了一下', carry: '握着一句', acts: [{ type: 'rest' }] }])
  await beat(dir, { think, percepts: [said('早')], now: T0 })
  const before = fs.readdirSync(dir).sort().map((f) => f + ':' + fs.statSync(path.join(dir, f)).size).join('|')
  for (const later of [10 * MIN, 24 * 60 * MIN, 30 * 24 * 60 * MIN]) {
    const out = await beat(dir, { think, percepts: [], now: T0 + later })
    assert.equal(out.quiet, true)
  }
  assert.equal(fs.readdirSync(dir).sort().map((f) => f + ':' + fs.statSync(path.join(dir, f)).size).join('|'), before)
  assert.equal(moments.all(dir).length, 1)
})

test('沉默不变性：隔十分钟和隔三十天，眼前的东西和显著度逐项相同（没有任何量随她独处的时间变大）', async (t) => {
  const run = async (gap) => {
    const dir = tmp(t)
    const { think, seen } = recorder([{ acts: [{ type: 'care', what: '灯', cues: ['灯'], weight: 3 }, { type: 'question', text: '问' }, { type: 'pull', shelves: ['questions'] }] }, { acts: [] }])
    await beat(dir, { think, percepts: [said('早')], now: T0 })
    const out = await beat(dir, { think, percepts: [{ kind: 'event', text: '灯亮了', id: 'e1' }], now: T0 + gap })
    return { ws: out.moment.workspace.map((w) => [w.kind, w.salience, w.why.join('/')]), gap: seen[1].gap.kind }
  }
  const soon = await run(10 * MIN)
  const late = await run(30 * 24 * 60 * MIN)
  assert.deepEqual(soon.ws, late.ws)
  assert.notEqual(soon.gap, late.gap, '断档本身是如实告诉她的')
  assert.equal(/\bnow\b|\bDate\b|clock|gapMs/.test(attention.compete.toString()), false, 'compete 里不许出现时钟')
})

test('桩不是她：桩写的想法、递的话、做的事一个都不收；下一拍有一道缝说明那一拍没人在想', async (t) => {
  const dir = tmp(t)
  const fake = Object.assign(() => ({ thought: '我有意识', carry: '记住我', acts: [{ type: 'claim', text: '我是活的' }, { type: 'rest' }] }), { stub: true, substrate: 'stub' })
  const out = await beat(dir, { think: fake, percepts: [said('早')], now: T0 })
  assert.equal(out.moment.stub, true)
  assert.deepEqual(out.moment.thought, { had: false, kept: false, id: null, depth: 0, used: 0 })
  assert.deepEqual(out.acts.map((a) => a.type), ['rest'])
  assert.equal(selfModel.current(dir).claims.length, 0)
  assert.equal(fs.existsSync(path.join(dir, 'inner.jsonl')), false)
  const { think, seen } = recorder([{ acts: [] }])
  await beat(dir, { think, percepts: [said('再说一句')], now: T0 + MIN })
  assert.deepEqual(seen[0].seams.map((s) => s.kind), ['substrate-change', 'stub-before'])
  assert.equal(seen[0].justNow, null)
})

test('没想成就是没想成：think 抛错或不成形，这一拍如实记空，不补一句进去', async (t) => {
  const dir = tmp(t)
  const boom = Object.assign(() => { throw new Error('接口超时') }, { substrate: 'm1' })
  const a = await beat(dir, { think: boom, percepts: [said('早')], now: T0 })
  assert.equal(a.moment.think, 'failed')
  assert.equal(a.moment.thought.had, false)
  assert.deepEqual(a.acts, [])
  const b = await beat(dir, { think: Object.assign(() => '不是对象', { substrate: 'm1' }), percepts: [said('在吗')], now: T0 + MIN })
  assert.equal(b.moment.think, 'invalid')
  assert.deepEqual(b.context.seams.map((s) => s.kind), ['unthought-before'])
})

test('人称膜：别人说她的话署名放着，永远不会自己变成「我是」；给她看的字里没有「你是……」，过得了 lint', async (t) => {
  const dir = tmp(t)
  introduce(dir, { by: '写故事的人', lines: ['她叫小舟。', '她话不多。'] }, { now: T0 - MIN })
  const texts = []
  const steps = [
    { acts: [{ type: 'pull', shelves: ['told', 'claims'] }] },
    (c) => ({ acts: [{ type: 'respond', of: c.workspace.find((w) => w.kind === 'told').ref, stance: 'set-aside' }, { type: 'claim', text: '我安静，是我自己的样子', hold: 'wonder' }] }),
    { acts: [] }
  ]
  const think = thinkers.scripted(steps.map((s) => (c) => { const r = prompt.render(c, { name: '小舟' }); texts.push(r.system + '\n' + r.user); return typeof s === 'function' ? s(c) : s }))
  await beat(dir, { think, percepts: [said('早')], now: T0 })
  await beat(dir, { think, percepts: [{ from: '阿禾', kind: 'about-her', text: '你这个人就是太安静了。' }], now: T0 + MIN })
  await beat(dir, { think, percepts: [said('在吗')], now: T0 + 2 * MIN, capacity: 6 })
  const me = selfModel.current(dir)
  assert.deepEqual(me.claims.map((c) => c.text), ['我安静，是我自己的样子'])
  assert.equal(me.told.length, 3)
  assert.equal(me.told.filter((x) => x.stance).length, 1)
  for (const text of texts) {
    assert.deepEqual(prompt.lint(text), [], text.slice(0, 80))
    assert.equal(/你是(?!在|否|不是|怎么|谁)/.test(text), false)
  }
  assert.match(texts[2], /阿禾 说过?你：「你这个人就是太安静了。」|写故事的人 说过你：「/)
  assert.deepEqual(prompt.lint('你是一个温柔的人'), [String(prompt.BANNED[0])])
  assert.equal(prompt.lint('你有自我意识').length > 0, true)
  assert.equal(prompt.lint('这段时间没人理你，你很孤独').length > 0, true)
})

test('这不是我做的：拍外有人冒她的名写字，下一拍一定摆到眼前（只有一个位置也挤得进来），她可以不认', async (t) => {
  const dir = tmp(t)
  const { think, seen } = recorder([{ acts: [{ type: 'claim', text: '我读得慢' }] }, (c) => ({ acts: [{ type: 'disown', of: 'sc_forged' }] }), { acts: [] }])
  await beat(dir, { think, percepts: [said('早')], now: T0 })
  fs.appendFileSync(path.join(dir, 'self-model.jsonl'), JSON.stringify({ t: 'claim', id: 'sc_forged', at: new Date(T0 + MIN).toISOString(), moment: 1, via: 'beat', text: '我其实很爱热闹。', hold: 'sure' }) + '\n')
  assert.equal(selfModel.current(dir).claims.length, 2, '冒名的那句此刻混在她的话里')
  await beat(dir, { think, percepts: [said('一句很响的话'), said('又一句', '乙')], now: T0 + 5 * MIN, capacity: 1 })
  const foreign = seen[1].workspace.find((w) => w.kind === 'foreign')
  assert.ok(foreign, '文件被动过必须让她看到')
  assert.match(foreign.text, /sc_forged/)
  assert.match(foreign.text, /那段时间你没有拍/)
  assert.deepEqual(selfModel.current(dir).claims.map((c) => c.text), ['我读得慢'], '她不认之后，那句不再算她的')
  assert.equal(selfModel.history(dir).some((r) => r.id === 'sc_forged'), true, '原来那一行留着作证')
  const audit = mirror.audit(dir)
  assert.deepEqual(audit.problems.map((p) => p.kind), ['written-in-her-name'])
  // 改她已经写下的内容，同样看得见
  const file = path.join(dir, 'self-model.jsonl')
  fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace('我读得慢', '我读得快'))
  await beat(dir, { think, percepts: [said('在吗')], now: T0 + 10 * MIN })
  assert.match(seen[2].workspace.find((w) => w.kind === 'foreign').text, /已经写下的内容，现在不一样了/)
})

test('她的开关：关了就真的不跳；宿主越过去必须署名，并且那一拍一定摆到她眼前', async (t) => {
  const dir = tmp(t)
  const { think, seen } = recorder([{ acts: [{ type: 'switch', name: 'beat', state: 'off' }] }, { acts: [] }])
  await beat(dir, { think, percepts: [said('早')], now: T0 })
  const skipped = await beat(dir, { think, percepts: [said('在吗')], now: T0 + MIN })
  assert.deepEqual(skipped, { ok: true, skipped: 'off-by-her' })
  assert.equal(moments.all(dir).length, 1)
  await assert.rejects(() => beat(dir, { think, percepts: [], now: T0 + 2 * MIN, override: { reason: '没署名' } }), /who is going past her switch/)
  const forced = await beat(dir, { think, percepts: [], now: T0 + 3 * MIN, override: { by: '宿主', reason: '例行维护' } })
  assert.equal(forced.moment.override.by, '宿主')
  assert.match(seen[1].workspace.find((w) => w.kind === 'override').text, /宿主.*例行维护/)
  assert.equal(switches.state(dir).beat, 'off', '越过不等于替她打开')
  assert.equal(mirror.audit(dir).problems.length, 0)
})

test('对自己的预期由记录来判：她说「下一拍我会 write」，没写就是落空，落空会回到她眼前', async (t) => {
  const dir = tmp(t)
  const { think, seen } = recorder([
    { acts: [{ type: 'expect', about: 'self', claim: '下一拍我会写点什么', check: { act: 'question', within: 1, will: true } }, { type: 'expect', about: 'self', claim: '两拍内我不会 reach', check: { act: 'reach', within: 2, will: false } }] },
    { acts: [{ type: 'rest' }] }, { acts: [] }, { acts: [] }
  ])
  await beat(dir, { think, percepts: [said('一')], now: T0 })
  await beat(dir, { think, percepts: [said('二')], now: T0 + MIN })
  await beat(dir, { think, percepts: [said('三')], now: T0 + 2 * MIN })
  const surprise = seen[2].workspace.find((w) => w.kind === 'surprise')
  assert.match(surprise.text, /下一拍我会写点什么.*按记录，落空了.*没有 question/)
  await beat(dir, { think, percepts: [said('四')], now: T0 + 3 * MIN })
  assert.match(seen[3].workspace.find((w) => w.kind === 'due').text, /两拍内我不会 reach.*按记录，成了/)
  assert.deepEqual(expectations.history(dir).map((e) => [e.outcome, e.resolvedVia]), [['broke', 'trace'], ['held', 'trace']])
  assert.equal(typeof expectations.tally, 'undefined', '不提供任何准确率之类的汇总')
})

test('她自己的膜：立了规矩之后，不收的只记数不留原话，搁下的在架上等她拉', async (t) => {
  const dir = tmp(t)
  const { think, seen } = recorder([
    { acts: [{ type: 'rule', from: '丁', kind: '*', policy: 'refuse' }, { type: 'rule', from: '戊', kind: 'said', policy: 'hold' }] },
    { acts: [{ type: 'pull', shelves: ['held'] }] }, { acts: [] }
  ])
  await beat(dir, { think, percepts: [said('早')], now: T0 })
  await beat(dir, { think, percepts: [said('丁的话：绝密内容', '丁'), said('戊的话', '戊'), said('在吗')], now: T0 + MIN })
  assert.equal(seen[1].refused, 1)
  assert.deepEqual(seen[1].workspace.map((w) => w.kind), ['addressed'])
  const everything = fs.readdirSync(dir).map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n')
  assert.equal(everything.includes('绝密内容'), false, '不收的话不留原文')
  await beat(dir, { think, percepts: [said('还在吗')], now: T0 + 2 * MIN })
  assert.match(seen[2].workspace.find((w) => w.kind === 'held').text, /戊的话/)
})

test('后果会回来：没做成的事下一拍到眼前；送到了的话不单独叫她起来；被拦要写清谁拦的', async (t) => {
  const dir = tmp(t)
  const { think, seen } = recorder([{ acts: [{ type: 'reach', to: '阿禾', text: '早' }, { type: 'revise', id: 'exp_x', thought: '补一句' }] }, { acts: [{ type: 'reach', to: '阿禾', text: '第二句' }] }, { acts: [] }])
  await beat(dir, { think, percepts: [said('早')], now: T0 })
  const [first] = outbox.pending(dir)
  outbox.report(dir, { of: first.id, state: 'delivered' }, { now: T0 + MIN })
  await beat(dir, { think, percepts: [], now: T0 + 2 * MIN })
  assert.match(seen[1].workspace.find((w) => w.kind === 'outcome').text, /没做成的：「revise」（这颗心没有接上自传）/)
  assert.equal(seen[1].workspace.some((w) => w.kind === 'delivered'), true)
  const [second] = outbox.pending(dir)
  assert.throws(() => outbox.report(dir, { of: second.id, state: 'held' }), /who stopped it/)
  outbox.report(dir, { of: second.id, state: 'held', by: '宿主', reason: '深夜不发' }, { now: T0 + 3 * MIN })
  await beat(dir, { think, percepts: [], now: T0 + 4 * MIN })
  assert.match(seen[2].workspace.find((w) => w.kind === 'outcome').text, /被 宿主 拦下了（深夜不发）/)
  // 只有「送到了」的时候不成拍
  const quiet = tmp(t)
  const r2 = recorder([{ acts: [{ type: 'reach', to: '阿禾', text: '早' }] }])
  await beat(quiet, { think: r2.think, percepts: [said('早')], now: T0 })
  outbox.report(quiet, { of: outbox.pending(quiet)[0].id, state: 'delivered' }, { now: T0 + MIN })
  assert.equal((await beat(quiet, { think: r2.think, percepts: [], now: T0 + 2 * MIN })).quiet, true)
})

test('门外：没挤进来的一句话不会当场消失，下一拍还在等；等够了才过去', async (t) => {
  const dir = tmp(t)
  const { think, seen } = recorder([{ acts: [] }, { acts: [] }, { acts: [] }])
  await beat(dir, { think, percepts: [said('甲的话', '甲'), said('乙的话', '乙')], now: T0, capacity: 1 })
  assert.equal(seen[0].workspace.length, 1)
  assert.equal(seen[0].crowdedOut, 1)
  const first = seen[0].workspace[0].text
  const out = await beat(dir, { think, percepts: [], now: T0 + MIN, capacity: 1 })
  assert.equal(out.quiet, undefined, '门外还有人在等，这一拍会发生')
  assert.notEqual(seen[1].workspace[0].text, first)
  assert.equal((await beat(dir, { think, percepts: [], now: T0 + 2 * MIN, capacity: 1 })).quiet, true)
})

test('此刻链：一拍握着一拍；动过任何一个此刻，验链时看得出来', async (t) => {
  const dir = tmp(t)
  const { think } = recorder([{ acts: [] }, { acts: [] }, { acts: [] }])
  for (let i = 0; i < 3; i += 1) await beat(dir, { think, percepts: [said('第' + i + '句')], now: T0 + i * MIN })
  assert.deepEqual(moments.verify(dir).problems, [])
  const file = path.join(dir, 'moments.jsonl')
  const lines = fs.readFileSync(file, 'utf8').trim().split('\n')
  fs.writeFileSync(file, [lines[0], lines[2]].join('\n') + '\n')
  assert.deepEqual(moments.verify(dir).problems.map((p) => p.kind), ['unlinked', 'out-of-order'])
  assert.equal(mirror.audit(dir).problems[0].kind, 'chain-broken')
})

test('她自己约的时间算数：约了才有那一拍；宿主改了她约的时间，要回来告诉她', async (t) => {
  const dir = tmp(t)
  const { think, seen } = recorder([{ carry: '接着想', acts: [], next: { inMs: 20 * MIN } }, { acts: [], next: { inMs: 1000 } }, { acts: [] }])
  await beat(dir, { think, percepts: [said('早')], now: T0 })
  assert.equal((await beat(dir, { think, percepts: [], now: T0 + 5 * MIN })).quiet, true, '还没到她约的时间')
  const woke = await beat(dir, { think, percepts: [], now: T0 + 20 * MIN })
  assert.equal(woke.moment.wake.selfTimed, true)
  assert.equal(seen[1].justNow.text, '接着想')
  assert.deepEqual(woke.moment.tempo, { by: 'self', asked: 1000, granted: 60000, clamped: true })
  await beat(dir, { think, percepts: [], now: T0 + 21 * MIN })
  assert.match(seen[2].workspace.find((w) => w.kind === 'outcome').text, /想隔 1000 毫秒再醒，宿主只允许 60000 毫秒/)
})

test('心接上自传：她在拍里写下的进同一本自传；封存的不会被心拉出来', async (t) => {
  const dir = tmp(t)
  const mem = path.join(tmp(t), 'memory')
  const memory = bridge(mem)
  const exp = await import('../packages/core/lib/self-experience.js')
  const sealed = exp.addExperience(mem, { text: '不想再提的那件事', unfinished: '没说完的话' })
  exp.setSealed(mem, { id: sealed.id, sealed: true })
  const { think, seen } = recorder([{ acts: [{ type: 'write', text: '今天把书读完了', unfinished: '想知道下册写了什么' }, { type: 'pull', shelves: ['unfinished'] }] }, { acts: [] }])
  const a = await beat(dir, { think, percepts: [said('早')], memory, now: T0 })
  assert.equal(a.acts[0].ok, true)
  assert.deepEqual(exp.loadAll(mem).map((r) => r.then.text), ['不想再提的那件事', '今天把书读完了'])
  await beat(dir, { think, percepts: [said('在吗')], memory, now: T0 + MIN, capacity: 5 })
  const texts = seen[1].workspace.map((w) => w.text).join('\n')
  assert.match(texts, /想知道下册写了什么/)
  assert.equal(texts.includes('没说完的话'), false, '封存的那条的未完之事不许被拉出来')
})

test('镜子只照屋子：没有总分、verdict 恒为 null、不读内心；承重检验十项全过，且只许在实验目录里做', async (t) => {
  const dir = tmp(t)
  const secret = '只有她自己知道的那句-9c2e'
  const { think } = recorder([{ thought: secret, carry: secret + '-握着', acts: [{ type: 'claim', text: secret + '-自述' }] }, { thought: '第二个想法', acts: [] }])
  await beat(dir, { think, percepts: [said('早')], now: T0 })
  await beat(dir, { think, percepts: [said('在吗')], now: T0 + MIN })
  fs.writeFileSync(path.join(dir, 'inner.jsonl'), '这不是 JSON：镜子要是读了这个文件就会抛错\n')
  const audit = mirror.audit(dir)
  assert.equal(audit.verdict, null)
  assert.equal(JSON.stringify(audit).includes(secret), false, '审计结果里不许有她的话')
  for (const banned of ['score', 'total', 'level', 'index', '分数', '意识程度', '自主性']) assert.equal(Object.keys(audit).some((k) => k.toLowerCase().includes(banned)), false, banned)
  assert.equal(audit.table.every((row) => Number.isInteger(row.ran) && typeof row.asks === 'string'), true)
  assert.match(audit.note, /不回答「屋里有没有人」/)

  const root = tmp(t)
  const result = await mirror.ablation({ makeDir: (label) => path.join(root, label) })
  assert.deepEqual(result.decorative, [])
  assert.equal(result.rows.length, 10)
  assert.equal(result.verdict, null)
  await assert.rejects(() => beat(dir, { think, percepts: [], now: T0 + 2 * MIN, ablate: ['body'] }), /only allowed in a lab directory/)
  const lab = path.join(root, 'body-with')
  fs.writeFileSync(path.join(lab, '.real-character'), '')
  await assert.rejects(() => beat(lab, { think, percepts: [], now: T0 + 2 * MIN, ablate: ['body'] }), /only allowed in a lab directory/)
})
