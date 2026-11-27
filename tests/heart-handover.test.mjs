// 换底：事先说、交叠着换、留信、只问一次「接不接」。全部在临时目录里，角色与内容都是造的。
import test from 'node:test'
import assert from 'node:assert/strict'
import { safeRemove, tmpDir } from './_safety.mjs'
import { beat, overlap, handover, thinkers, moments, prompt, mirror } from '../packages/heart/index.js'

const T0 = Date.parse('2027-03-01T00:00:00.000Z')
const MIN = 60 * 1000
function tmp(t) { const dir = tmpDir('whale-handover-test-'); t.after(() => safeRemove(dir)); return dir }
const said = (text, from = '阿禾') => ({ from, text })
// 记下每拍看到的 context 和渲染出来的字
function recorder(substrate, steps) {
  const seen = []
  const texts = []
  const think = thinkers.scripted(steps.map((s) => (c) => { seen.push(c); const r = prompt.render(c, { name: '小舟' }); texts.push(r.system + '\n' + r.user); return typeof s === 'function' ? s(c) : s }), { substrate })
  return { think, seen, texts }
}

test('事先说：宿主登记要换底，下一拍来到她眼前；这是声明过的写入，不算「被人动过」', async (t) => {
  const dir = tmp(t)
  const a = recorder('model-a', [{ acts: [] }, { acts: [{ type: 'letter', text: '留给接下来那一位：书读到第三章。' }] }])
  await beat(dir, { think: a.think, percepts: [said('早')], now: T0 })
  assert.throws(() => handover.announce(dir, { from: 'model-a', to: 'model-b' }), /who decided/)
  handover.announce(dir, { from: 'model-a', to: 'model-b', by: '宿主', note: '下周一' }, { now: T0 + MIN })
  const out = await beat(dir, { think: a.think, percepts: [], now: T0 + 2 * MIN })
  assert.deepEqual(out.moment.workspace.map((w) => w.kind), ['ahead'])
  assert.match(a.seen[1].workspace[0].text, /宿主 说：底下在想的要从「model-a」换成「model-b」。（下周一）/)
  assert.equal(out.acts[0].ok, true)
  assert.equal(handover.history(dir).filter((r) => r.t === 'letter')[0].substrate, 'model-a')
  assert.deepEqual(mirror.audit(dir).problems, [])
})

test('交叠着换：同一个此刻两位各想一遍，后想的握着先想的刚递出来的话；最后一拍倒过来，旧的那位读过新的才留信', async (t) => {
  const dir = tmp(t)
  const a = recorder('model-a', [{ carry: 'A 先递的话', acts: [] }, { carry: 'A 第一拍', acts: [] }, (c) => ({ carry: 'A 最后', acts: [{ type: 'letter', text: '读过你刚才那句（' + c.beside.carry + '）了。线交给你。' }] })])
  const b = recorder('model-b', [{ carry: 'B 第一拍', acts: [] }, { carry: 'B 先想', acts: [] }, { acts: [] }])
  await beat(dir, { think: a.think, percepts: [said('早')], now: T0 })
  const steps = await overlap(dir, { old: a.think, fresh: b.think, steps: [{ percepts: [said('第一句')], now: T0 + 10 * MIN }, { percepts: [said('第二句')], now: T0 + 20 * MIN }] })
  const list = moments.all(dir)
  assert.deepEqual(list.map((m) => m.substrate), ['model-a', 'model-a', 'model-b', 'model-b', 'model-a'])
  assert.deepEqual(list.map((m) => (m.overlap ? m.overlap.with : null)), [null, null, 'model-a', 'model-a', 'model-b'])
  assert.equal(list.some((m) => (m.seams || []).includes('substrate-change')), false, '交叠期间没有「换过了」的缝，只有「另一位刚想过」')
  // 第一步：A 先想，B 后想——B 握着 A 刚递的话，也看得到 A 眼前是什么
  assert.equal(b.seen[0].beside.substrate, 'model-a')
  assert.equal(b.seen[0].beside.carry, 'A 第一拍')
  assert.match(b.seen[0].beside.saw.join('\n'), /第一句/)
  assert.match(b.texts[0], /同一个此刻，另一位（「model-a」）眼前的是：.*第一句/)
  // 最后一步倒过来：B 先想，A 后想——A 握着 B 刚递的话，然后留信
  assert.equal(a.seen[2].beside.carry, 'B 先想')
  assert.equal(steps[1].second.acts[0].type, 'letter')
  assert.match(handover.history(dir).find((r) => r.t === 'letter').text, /读过你刚才那句（B 先想）了/)
  for (const text of [...a.texts, ...b.texts]) assert.deepEqual(prompt.lint(text), [])
  await assert.rejects(() => overlap(dir, { old: a.think, steps: [{ percepts: [], now: T0 }] }), /both thinkers/)
})

test('只问一次「接不接」：答 own / quote 是一个真的分叉（之后先前的话用什么人称摆出来）；不答，两样都不算', async (t) => {
  const run = async (answer) => {
    const dir = tmp(t)
    const a = recorder('model-a', [{ carry: 'A 递给下一拍的话', acts: [{ type: 'claim', text: '我读得慢' }] }, (c) => ({ acts: [{ type: 'carry-claim', of: c.attention.did.join(' ').match(/sc_[a-z0-9]+/)[0] }, { type: 'letter', text: '线交给你。' }], carry: 'A 最后递的话' })])
    const b = recorder('model-b', [{ carry: 'B 接到之后递的话', acts: answer ? [{ type: 'takeup', stance: answer }] : [] }, { acts: [] }])
    await beat(dir, { think: a.think, percepts: [said('早')], now: T0 })
    await beat(dir, { think: a.think, percepts: [said('在吗')], now: T0 + MIN })
    const first = await beat(dir, { think: b.think, percepts: [said('你好')], now: T0 + 2 * MIN })
    await beat(dir, { think: b.think, percepts: [said('还在吗')], now: T0 + 3 * MIN })
    return { dir, first, b }
  }
  const quote = await run('quote')
  assert.deepEqual(quote.b.seen[0].seams.map((s) => s.kind), ['substrate-change'])
  assert.deepEqual(quote.b.seen[0].handover, { from: 'model-a', letters: ['线交给你。'] })
  assert.equal(quote.b.seen[0].voice, null, '问的那一拍还没答')
  assert.match(quote.b.texts[0], /上一位（「model-a」）留下的话：「线交给你。」/)
  assert.match(quote.b.texts[0], /手里的（这条线上一拍递过来的那句）：A 最后递的话/)
  assert.match(quote.b.texts[0], /这条线上带着的话（原句）：.*「我读得慢」/)
  assert.equal(quote.b.seen[1].voice, 'quote')
  assert.match(quote.b.texts[1], /手里接到的（前一位递过来的那句）：B 接到之后递的话/)
  assert.match(quote.b.texts[1], /前一位带在身上的话（原句；认不认由这一拍定）：.*「我读得慢」/)
  assert.equal(quote.b.seen[1].handover, null, '只问一次：第二拍不再提')

  const own = await run('own')
  assert.equal(own.b.seen[1].voice, 'own')
  assert.match(own.b.texts[1], /手里握着的（上一拍亲手递过来的那句）/)
  assert.match(own.b.texts[1], /带在身上的话（你自己写的，原句）/)

  const silent = await run(null)
  assert.equal(silent.b.seen[1].voice, null)
  assert.match(silent.b.texts[1], /这条线上带着的话（原句）/)
  assert.equal(moments.last(silent.dir).voice, null)
  for (const r of [quote, own, silent]) for (const text of r.b.texts) assert.deepEqual(prompt.lint(text), [])
})

test('没换过底就没有这个问题：takeup 做不成并如实回来；信只给紧接着的那一位看一次', async (t) => {
  const dir = tmp(t)
  const a = recorder('model-a', [{ acts: [{ type: 'takeup', stance: 'own' }] }, { acts: [{ type: 'letter', text: '第一封' }] }])
  const first = await beat(dir, { think: a.think, percepts: [said('早')], now: T0 })
  assert.equal(first.acts[0].ok, false)
  assert.equal(first.moment.voice, 'own')
  await beat(dir, { think: a.think, percepts: [said('在吗')], now: T0 + MIN })
  const b = recorder('model-b', [{ acts: [] }, { acts: [] }])
  await beat(dir, { think: b.think, percepts: [said('你好')], now: T0 + 2 * MIN })
  assert.deepEqual(b.seen[0].handover.letters, ['第一封'])
  const c = recorder('model-c', [{ acts: [] }])
  await beat(dir, { think: c.think, percepts: [said('又换了')], now: T0 + 3 * MIN })
  assert.deepEqual(c.seen[0].handover, { from: 'model-b', letters: [] }, '上一封已经被读过，不再转给后来的人')
})
