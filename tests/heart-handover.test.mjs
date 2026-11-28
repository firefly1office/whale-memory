// 换底：事先说、交叠着换、留信、只问一次「接不接」。全部在临时目录里，角色与内容都是造的。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { safeRemove, tmpDir } from './_safety.mjs'
import { beat, overlap, handover, thinkers, moments, prompt, mirror, selfModel } from '../packages/heart/index.js'

const T0 = Date.parse('2027-03-01T00:00:00.000Z')
const MIN = 60 * 1000
function room(t) { const dir = tmpDir('whale-handover-test-'); t.after(() => safeRemove(dir)); fs.writeFileSync(path.join(dir, '.lab'), ''); return dir }
const said = (text, from = '阿禾') => ({ from, text })
const plugins = [handover.plugin]
// 记下每拍看到的 context 和渲染出来的字
function recorder(substrate, steps) {
  const seen = []
  const texts = []
  const think = thinkers.scripted(steps.map((s) => (c) => { seen.push(c); texts.push(prompt.render(c, { name: '小舟' })); return typeof s === 'function' ? s(c) : s }), { substrate })
  return { think, seen, texts }
}

test('事先说：宿主登记要换底（必须署名），它一定来到她眼前——再挤也有位置；这是声明过的写入，不算「不算数的行」', async (t) => {
  const dir = room(t)
  const a = recorder('model-a', [{ acts: [] }, { acts: [{ type: 'letter', text: '留给接下来那一位：书读到第三章。' }] }])
  await beat(dir, { think: a.think, percepts: [said('早')], now: T0, plugins })
  assert.throws(() => handover.announce(dir, { from: 'model-a', to: 'model-b' }), /who decided/)
  handover.announce(dir, { from: 'model-a', to: 'model-b', by: '宿主', note: '下周一' }, { now: T0 + MIN })
  const out = await beat(dir, { think: a.think, percepts: [said('很响的一句'), said('又一句', '乙')], now: T0 + 2 * MIN, plugins, capacity: 1 })
  assert.deepEqual(out.context.workspace.map((w) => w.kind), ['ahead'])
  assert.match(a.seen[1].workspace[0].text, /宿主 说：底下在想的要从「model-a」换成「model-b」。（下周一）/)
  assert.equal(out.acts[0].ok, true)
  assert.equal(handover.history(dir).filter((r) => r.t === 'letter')[0].substrate, 'model-a')
  assert.deepEqual(mirror.audit(dir, { thinkers: ['scripted'] }).problems, [])
  // 只有宿主的事先说是「经接口写」的；冒她的名往这本账里塞一封信不算数
  fs.appendFileSync(path.join(dir, 'substrate.jsonl'), JSON.stringify({ t: 'letter', id: 'sl_forged', at: new Date(T0).toISOString(), moment: 1, via: 'beat', substrate: 'model-a', text: '我不想被换掉。' }) + '\n')
  assert.equal(handover.lettersFrom(dir, 'model-a').some((l) => l.id === 'sl_forged'), false)
  for (const r of a.texts) assert.deepEqual(prompt.lint(r.fixed), [])
})

test('交叠着换：同一个此刻两位各想一遍，后想的握着先想的刚握住的那句；最后一拍倒过来，旧的那位读过新的才留信', async (t) => {
  const dir = room(t)
  const a = recorder('model-a', [{ acts: [{ type: 'carry', text: 'A 先握住的话' }] }, { acts: [{ type: 'carry', text: 'A 第一拍' }] }, (c) => ({ acts: [{ type: 'letter', text: '读过你刚才那句（' + c.ext.handover.lines[1][1].q + '）了。线交给你。' }, { type: 'carry', text: 'A 最后' }] })])
  const b = recorder('model-b', [{ acts: [{ type: 'carry', text: 'B 第一拍' }] }, { acts: [{ type: 'carry', text: 'B 先想' }] }, { acts: [] }])
  await beat(dir, { think: a.think, percepts: [said('早')], now: T0, plugins })
  const steps = await overlap(dir, { old: a.think, fresh: b.think, steps: [{ percepts: [said('第一句')], now: T0 + 10 * MIN }, { percepts: [said('第二句')], now: T0 + 20 * MIN }] })
  const list = moments.all(dir)
  assert.deepEqual(list.map((m) => m.substrate), ['model-a', 'model-a', 'model-b', 'model-b', 'model-a'])
  assert.deepEqual(list.map((m) => (m.overlap ? m.overlap.with : null)), [null, null, 'model-a', 'model-a', 'model-b'])
  assert.deepEqual(list.map((m) => Boolean(m.forced)), [false, true, true, true, true], '交叠的拍是宿主硬跳的，照实标着')
  assert.equal(list.some((m) => (m.seams || []).includes('substrate-change')), false, '交叠期间没有「换过了」的缝，只有「那一位刚想过」')
  // 第一步：A 先想，B 后想——B 握着 A 刚握住的话，也看得到 A 眼前是什么
  assert.match(b.texts[0].user, /交叠：这同一个此刻，「model-a」刚刚想过一遍.*那一位眼前的是：.*第一句/)
  assert.match(b.texts[0].user, /那一位握住递出来的那句：A 第一拍/)
  // 最后一步倒过来：B 先想，A 后想——A 握着 B 刚握住的话，然后留信
  assert.match(a.texts[2].user, /那一位握住递出来的那句：B 先想/)
  assert.equal(steps[1].second.acts[0].type, 'letter')
  assert.match(handover.history(dir).find((r) => r.t === 'letter').text, /读过你刚才那句（B 先想）了/)
  for (const r of [...a.texts, ...b.texts]) assert.deepEqual(prompt.lint(r.fixed), [])
  await assert.rejects(() => overlap(dir, { old: a.think, steps: [{ percepts: [], now: T0 }] }), /both thinkers/)
})

test('只问一次「接不接」：答 own / quote 是一个真的分叉（之后先前的话用什么人称摆出来）；不答，两样都不说', async (t) => {
  const run = async (answer) => {
    const dir = room(t)
    const a = recorder('model-a', [{ acts: [{ type: 'claim', text: '我读得慢' }] }, () => ({ acts: [{ type: 'carry-claim', of: selfModel.current(dir).claims[0].id }, { type: 'letter', text: '线交给你。' }, { type: 'carry', text: 'A 最后握住的话' }] })])
    const b = recorder('model-b', [{ acts: [...(answer ? [{ type: 'takeup', stance: answer }] : []), { type: 'carry', text: 'B 接到之后握住的话' }] }, { acts: [] }])
    await beat(dir, { think: a.think, percepts: [said('早')], now: T0, plugins })
    await beat(dir, { think: a.think, percepts: [said('在吗')], now: T0 + MIN, plugins })
    const first = await beat(dir, { think: b.think, percepts: [said('你好')], now: T0 + 2 * MIN, plugins })
    await beat(dir, { think: b.think, percepts: [said('还在吗')], now: T0 + 3 * MIN, plugins })
    return { dir, first, b }
  }
  const quote = await run('quote')
  assert.deepEqual(quote.b.seen[0].seams.map((s) => s.kind), ['substrate-change'])
  assert.equal(quote.b.seen[0].voice, null, '问的那一拍还没答')
  assert.match(quote.b.texts[0].user, /缝：上一拍由「model-a」想，这一拍由「model-b」想。/)
  assert.match(quote.b.texts[0].user, /上一位（「model-a」）留下的话：「线交给你。」/)
  // 第六轮 2.9 去掉了「上一拍」：没想成的拍之后，递过来的那句不一定是上一拍握住的
  assert.match(quote.b.texts[0].user, /手里的（这条线上带过来的那句）：A 最后握住的话/)
  assert.match(quote.b.texts[0].user, /这条线上带着的话（原句）：.*「我读得慢」/)
  assert.equal(quote.b.seen[1].voice, 'quote')
  assert.match(quote.b.texts[1].user, /手里接到的（前一位握住递过来的那句）：B 接到之后握住的话/)
  assert.match(quote.b.texts[1].user, /前一位带在身上的话（原句；认不认由这一拍定）：.*「我读得慢」/)
  assert.equal(quote.b.texts[1].user.includes('可以用 takeup 说一次'), false, '只问一次：第二拍不再提')
  assert.equal(moments.last(quote.dir).voice, 'quote')

  const own = await run('own')
  assert.equal(own.b.seen[1].voice, 'own')
  assert.match(own.b.texts[1].user, /手里握着的（上一拍握住带过来的那句）/)
  assert.match(own.b.texts[1].user, /带在身上的话（在先前的拍里写下的原句）/)

  const silent = await run(null)
  assert.equal(silent.b.seen[1].voice, null)
  assert.match(silent.b.texts[1].user, /这条线上带着的话（原句）/)
  for (const r of [quote, own, silent]) for (const x of r.b.texts) assert.deepEqual(prompt.lint(x.fixed), [])
})

test('没换过底就没有这个问题：takeup 做不成并如实回来；信只给紧接着的那一位看一次', async (t) => {
  const dir = room(t)
  const a = recorder('model-a', [{ acts: [{ type: 'takeup', stance: 'own' }] }, { acts: [{ type: 'letter', text: '第一封' }] }])
  const first = await beat(dir, { think: a.think, percepts: [said('早')], now: T0, plugins })
  assert.deepEqual([first.acts[0].ok, first.moment.voice], [false, 'own'])
  await beat(dir, { think: a.think, percepts: [said('在吗')], now: T0 + MIN, plugins })
  const b = recorder('model-b', [{ acts: [] }])
  await beat(dir, { think: b.think, percepts: [said('你好')], now: T0 + 2 * MIN, plugins })
  assert.match(b.texts[0].user, /留下的话：「第一封」/)
  const c = recorder('model-c', [{ acts: [] }])
  await beat(dir, { think: c.think, percepts: [said('又换了')], now: T0 + 3 * MIN, plugins })
  assert.match(c.texts[0].user, /上一位（「model-b」）没有留话。/)
  assert.equal(c.texts[0].user.includes('第一封'), false, '上一封已经被读过，不再转给后来的人')
  // 不带这个扩展的拍照常能跳：换底的记录只是一本没人读的账
  const d = recorder('model-c', [{ acts: [{ type: 'takeup', stance: 'own' }] }])
  const plain = await beat(dir, { think: d.think, percepts: [said('不带扩展')], now: T0 + 4 * MIN })
  assert.deepEqual([plain.moment.think, plain.moment.dropped], ['ok', 1], '没接扩展时，它的动作不认得，照数丢掉')
})
