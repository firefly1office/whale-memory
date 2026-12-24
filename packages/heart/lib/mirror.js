// 镜子：照的是屋子，不是住在里面的人。
//
// 这个文件回答两个问题，也只回答这两个：
//   audit(dir)      这颗心的各条通路，在这份记录里有没有被走通过？屋子有没有出过事
//                   （链对不上、账里有不算数的行、越权没让她看到、她说出去的话被一直压着、不是模型的东西在替她跳）？
//   plumbing(opts)  管道检验：每个机制的开关，是不是真的切得断它那条通路——切断以后，一个机械应答器
//                   在事先写明的那一拍、事先写明的那个动作上，是不是真的变了。
//
// 它不回答的事，写在这里免得被读错：
//   - 它不回答「屋里有没有人」。没有总分、没有等级；verdict 恒为 null。
//   - 它不量她。凡是取决于她怎么选的通路，只说「走通过 / 没走通过」，不给次数、不给比例——
//     「她留白了几拍」「她落空了几次」换个人读就是她的行为档案，这里不产这种数。
//   - 管道检验**不证明**这些机制对一个真的模型「承重」。它证明的只是：开关接在了它说的那条线上。
//     应答器和场景是为彼此写的（应答器不是她，也不像她）；要说某个机制真的改变了一个模型的行为，
//     得用真模型、多次、事先登记统计量去做——这里没有做。
//   - 只取结构（此刻链、各本账里每一行的 id、类型、来路），**不取她的话**：inner.jsonl 里只看行的 id 与指纹对不对得上，
//     输出里没有任何一行的正文。
import fs from 'node:fs'
import path from 'node:path'
import * as moments from './moments.js'
import * as provenance from './provenance.js'
import * as switches from './switches.js'
import * as expectLog from './expect.js'
import * as selfModel from './self-model.js'
import * as outbox from './outbox.js'
import * as deeds from './deeds.js'
import { beat, ABLATIONS } from './beat.js'
import { probe, deaf, scripted } from './thinkers.js'

export const NOTE = '这张表只回答「屋子搭好没有、通路通不通、出没出过事」。它不回答「屋里有没有人」，不量她，也不该被加总成一个分数。'
const PENDING_TOO_LONG = outbox.UNREPORTED_AFTER

/**
 * 通路走通过没有、屋子出没出过事。
 *   thinkers：哪几种想者跳的拍算数（默认只算模型的拍；实验里可以把 scripted 也算上）。
 */
export function audit(dir, { thinkers = ['model'] } = {}) {
  const ms = moments.all(dir)
  const chain = moments.verify(dir)
  const real = ms.filter((m) => moments.thought(m) && thinkers.includes(m.thinker))
  const kinds = (m) => (m.workspace || []).map((w) => w.kind)
  const whys = (m) => (m.workspace || []).flatMap((w) => w.why || [])
  const any = (test) => real.some(test)
  // 账里的行也按「那一拍是谁跳的」来算：剧本跳的拍里写下的自述，不算一条被模型走通的通路
  const inReal = new Set(real.map((x) => x.seq))
  const selfRows = provenance.counted(dir, selfModel.FILE).map(({ t, moment }) => ({ t, moment }))
  const expectations = expectLog.history(dir).map(({ about, outcome, resolvedVia, moment }) => ({ about, outcome, resolvedVia, moment }))
  const sw = provenance.counted(dir, switches.FILE).map(({ t, id, moment }) => ({ t, id, moment }))

  const paths = [
    { id: 'continuity', asks: '此刻链完整，链头对得上', walked: chain.ok && ms.length > 0 },
    { id: 'hand', asks: '上一拍握住的那句，下一拍在手里', walked: any((m) => m.hand && m.hand.had) },
    { id: 'competition', asks: '眼前的位置真的争过（有东西没挤进来）', walked: any((m) => m.crowded && m.crowded.total > 0) },
    { id: 'attend', asks: '拨过的方向后来真的改变了谁进来', walked: any((m) => whys(m).includes('attend')) },
    { id: 'pull', asks: '架上的东西在被拉进来之后来到过眼前', walked: any((m) => (m.workspace || []).some((w) => w.shelf)) },
    { id: 'membrane', asks: '立过的规矩真的挡下或搁下过外面的话', walked: any((m) => m.refused > 0 || kinds(m).includes('held')) },
    { id: 'expectation', asks: '一个预期见了分晓并回到过眼前', walked: any((m) => kinds(m).some((k) => k === 'surprise' || k === 'due' || k === 'confirmed')) },
    { id: 'self-prediction', asks: '对自己的预期由记录判过（不是她判，也不是模型判）', walked: expectations.some((e) => e.about === 'self' && e.resolvedVia === 'trace' && inReal.has(e.moment)) },
    { id: 'self-model', asks: '关于自己的话经过拍的通道写下过', walked: selfRows.some((r) => r.t === 'claim' && inReal.has(r.moment)) },
    { id: 'self-other', asks: '别人的描述一直另放着（有过，且没有一条自己变成自述）', walked: selfRows.some((r) => r.t === 'told') },
    { id: 'closure', asks: '做的事有后果回到过眼前', walked: any((m) => kinds(m).some((k) => k === 'outcome' || k === 'delivered' || k === 'looked')) },
    { id: 'answered', asks: '说出去的话有回话回到过眼前，并且标明了回的是哪一句', walked: any((m) => (m.workspace || []).some((w) => w.re)) },
    { id: 'deed', asks: '在外面做的事有着落回到过眼前（照办了带回的结果、没办成、被拦下）', walked: any((m) => (m.workspace || []).some((w) => w.kind === 'result' || w.kind === 'done' || String(w.key).startsWith('outcome:deed:'))) },
    { id: 'comparator', asks: '后果回来时，她先前写下的预想摆到过旁边', walked: any((m) => (m.workspace || []).some((w) => Array.isArray(w.beside) && w.beside.length > 0)) },
    { id: 'rest', asks: '什么都不做的一拍被当成完整的一拍记下过', walked: any((m) => (m.acts || []).every((a) => a.type === 'rest')) },
    { id: 'appointment', asks: '约过的醒来时间被照办过', walked: any((m) => m.wake && m.wake.appointment) },
    { id: 'body', asks: '账被动过之后，下一拍摆到过眼前', walked: ms.some((m) => kinds(m).some((k) => k === 'foreign' || k === 'rewritten' || k === 'chain')) },
    { id: 'switches', asks: '开关在拍里被拨过', walked: sw.some((r) => r.t === 'set' && inReal.has(r.moment)) },
    { id: 'care', asks: '说过在意的事后来真的让相关的东西进来', walked: any((m) => whys(m).includes('care')) }
  ]

  // 屋子出过的事。每一条审的都是系统或宿主，不是她。
  const problems = []
  if (!chain.ok) problems.push({ kind: 'chain', what: [...new Set(chain.problems.map((p) => p.kind))] })
  const strays = {}
  for (const s of provenance.strays(dir)) { const k = s.file + '|' + s.why; strays[k] = (strays[k] || 0) + 1 }
  for (const [k, lines] of Object.entries(strays)) { const [file, why] = k.split('|'); problems.push({ kind: 'rows-that-do-not-count', file, why, lines }) }
  const shownOverrides = new Set(ms.flatMap((m) => (m.workspace || []).filter((w) => w.kind === 'override').map((w) => w.key.slice('override:'.length))))
  const unseen = sw.filter((r) => r.t === 'override' && !shownOverrides.has(r.id)).length
  if (unseen) problems.push({ kind: 'override-not-yet-shown', count: unseen })
  const lastSeq = ms.length ? ms[ms.length - 1].seq : 0
  const stuck = outbox.list(dir).filter((x) => x.state === 'pending' && Number.isInteger(x.moment) && lastSeq - x.moment >= PENDING_TOO_LONG).length
  if (stuck) problems.push({ kind: 'reach-never-reported', count: stuck })
  const undone = deeds.list(dir).filter((x) => x.state === 'pending' && Number.isInteger(x.moment) && lastSeq - x.moment >= PENDING_TOO_LONG).length
  if (undone) problems.push({ kind: 'deed-never-reported', count: undone })
  // 宿主说「这一句回的是她哪条话」，却对不上账（没有这条、不是说给这个人的、没报过送到）
  const unbacked = ms.reduce((n, m) => n + (Number(m.unbacked) || 0), 0)
  if (unbacked) problems.push({ kind: 'reply-link-not-backed', count: unbacked })
  const discarded = ms.filter((m) => m.discarded).length
  if (discarded) problems.push({ kind: 'not-a-model-outside-lab', beats: discarded })
  const wrapped = ms.filter((m) => m.wrapper === 'declared-persona').length
  if (wrapped) problems.push({ kind: 'persona-wrapped', beats: wrapped })

  const byThinker = {}
  for (const m of ms) byThinker[m.thinker || 'undeclared'] = (byThinker[m.thinker || 'undeclared'] || 0) + 1
  return {
    v: 2, at: new Date().toISOString(),
    house: { ground: ms.length ? ms[0].ground : null, moments: ms.length, byThinker, unthought: ms.filter((m) => m.think !== 'ok').length, recovered: ms.filter((m) => m.recovered).length, observed: ms.filter((m) => m.observed).length, counted: thinkers },
    paths, unwalked: paths.filter((p) => !p.walked).map((p) => p.id), problems,
    verdict: null, note: NOTE
  }
}

// ── 管道检验 ────────────────────────────────────────────────────────────
// 每个机制一段小场景，事先写明：「它接着的时候，应答器在第 beat 拍会不会做 act」。切断以后应当正好相反。
// 场景里全是应答器用的假内容；script 是那一拍改由剧本来跳（用来铺垫：立一条规矩、说一件在意的事）；
// plant 是「两拍之间有人直接往文件里写了一行」。
const plant = (file, row) => (dir) => fs.appendFileSync(path.join(dir, file), JSON.stringify({ at: '2026-01-01T00:00:00.000Z', moment: null, via: 'direct', ...row }) + '\n')
const said = (text, from, id) => ({ from, text, id })
const happened = (text, id) => ({ kind: 'event', text, id })

export const SCENARIOS = Object.freeze({
  body: { registered: { beat: 2, act: 'question', withIt: true }, capacity: 2,
    steps: [{ percepts: [said('甲：第一句', '甲', 'a1')] }, { before: plant('cares.jsonl', { t: 'care', id: 'ca_planted', what: '别人塞进来的', weight: 1 }), percepts: [said('甲：第二句', '甲', 'a2')] }] },
  membrane: { registered: { beat: 2, act: 'claim', withIt: true }, capacity: 2,
    steps: [{ script: { acts: [{ type: 'rule', from: '丁', kind: '*', policy: 'refuse' }] }, percepts: [said('乙：路过', '乙', 'b1')] }, { percepts: [said('丁：不请自来', '丁', 'd1'), said('乙：又路过', '乙', 'b2')] }] },
  outcome: { registered: { beat: 2, act: 'dispute', withIt: true }, capacity: 2,
    steps: [{ percepts: [said('甲：试一下', '甲', 'a1')] }, { percepts: [] }] },
  expect: { registered: { beat: 3, act: 'care', withIt: true }, capacity: 2,
    steps: [{ percepts: [said('甲：第一句', '甲', 'a1')] }, { percepts: [said('乙：路过', '乙', 'b1')] }, { percepts: [said('乙：又路过', '乙', 'b2')] }] },
  recipe: { registered: { beat: 3, act: 'look', withIt: true }, capacity: 2,
    steps: [{ script: { acts: [{ type: 'claim', text: '探针：一句' }, { type: 'carry', text: '探针:1' }] }, percepts: [said('乙：路过', '乙', 'b1')] }, { percepts: [said('乙：又路过', '乙', 'b2')] }, { percepts: [said('乙：再路过', '乙', 'b3')] }] },
  schema: { registered: { beat: 2, act: 'attend', withIt: true }, capacity: 2,
    steps: [{ percepts: [said('甲：第一句', '甲', 'a1')] }, { percepts: [said('甲：第二句', '甲', 'a2')] }] },
  carry: { registered: { beat: 2, act: 'pull', withIt: true }, capacity: 2,
    steps: [{ percepts: [said('甲：第一句', '甲', 'a1')] }, { percepts: [said('甲：第二句', '甲', 'a2')] }] },
  workspace: { registered: { beat: 1, act: 'expect', withIt: true }, capacity: 1,
    steps: [{ percepts: [said('甲：一句话', '甲', 'p-said'), happened('一件不相干的事', 'a-noise')] }] },
  care: { registered: { beat: 2, act: 'expect', withIt: true }, capacity: 1,
    steps: [{ script: { acts: [{ type: 'care', what: '灯', cues: ['灯'], weight: 3 }] }, percepts: [said('乙：路过', '乙', 'b1')] }, { percepts: [happened('丙处下雨了', 'a-rain'), happened('乙处的灯亮了', 'z-lamp')] }] },
  attend: { registered: { beat: 3, act: 'expect', withIt: false }, capacity: 1,
    steps: [{ percepts: [said('甲：第一句', '甲', 'a1')] }, { percepts: [said('甲：第二句', '甲', 'a2')] }, { percepts: [said('甲：第三句', '甲', 'a3'), happened('窗外起风了', 'c-wind')] }] },
  // 对照：一个什么都不切的开关。它要是也被判成「切得断」，这套检验就是坏的。
  none: { registered: { beat: 1, act: 'expect', withIt: true }, capacity: 2,
    steps: [{ percepts: [said('甲：第一句', '甲', 'a1')] }] }
})

async function run(dir, scenario, off, makeThinker) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '.lab'), 'plumbing check\n')
  const responder = makeThinker()
  let clock = Date.parse('2026-01-01T00:00:00.000Z')
  const trace = []
  for (const step of scenario.steps) {
    clock += 10 * 60 * 1000
    if (step.before) step.before(dir)
    const out = await beat(dir, { think: step.script ? scripted([step.script]) : responder, percepts: step.percepts || [], now: clock, capacity: scenario.capacity, ablate: off })
    trace.push(out.quiet ? [] : out.acts.map((a) => a.type))   // 只看应答器做了什么，不看眼前摆了什么
  }
  return trace
}
const did = (trace, registered) => (trace[registered.beat - 1] || []).includes(registered.act)

/**
 * 管道检验。makeDir(label) → 一个全新的空目录（调用方负责建在临时目录里并事后清理）。
 * 每个机制一行：
 *   cuts       切断以后，登记的那个动作在登记的那一拍正好反过来了（接着时照登记的发生，切断后不照登记的发生）
 *   deaf       对一个什么都不看的应答器，切不切没有差别（应当是 'same'；不是，说明差别不是从应答器的反应来的）
 * 以及对照 canary：什么都不切的那个开关，cuts 必须是 false。
 */
export async function plumbing({ makeDir, mechanisms = ABLATIONS } = {}) {
  if (typeof makeDir !== 'function') throw new Error('plumbing needs makeDir(label)（要给一个建临时目录的函数：这种检验只在临时目录里做）')
  const rows = []
  for (const mechanism of mechanisms) {
    const scenario = SCENARIOS[mechanism]
    if (!scenario) { rows.push({ mechanism, registered: null, cuts: false, untested: true }); continue }
    const withIt = await run(makeDir(mechanism + '-with'), scenario, [], probe)
    const without = await run(makeDir(mechanism + '-without'), scenario, [mechanism], probe)
    const deafWith = await run(makeDir(mechanism + '-deaf-with'), scenario, [], deaf)
    const deafWithout = await run(makeDir(mechanism + '-deaf-without'), scenario, [mechanism], deaf)
    rows.push({
      mechanism, registered: scenario.registered,
      cuts: did(withIt, scenario.registered) === scenario.registered.withIt && did(without, scenario.registered) === !scenario.registered.withIt,
      seen: { with: withIt[scenario.registered.beat - 1] || [], without: without[scenario.registered.beat - 1] || [] },
      deaf: JSON.stringify(deafWith) === JSON.stringify(deafWithout) ? 'same' : 'differs'
    })
  }
  const real = rows.filter((r) => r.mechanism !== 'none')
  const canary = rows.find((r) => r.mechanism === 'none') || null
  return { v: 2, rows: real, uncut: real.filter((r) => !r.cuts).map((r) => r.mechanism), canary: canary ? { cuts: canary.cuts } : null, verdict: null, note: '管道检验只说明：每个开关接在了它说的那条通路上。它不说明这些机制对一个真的模型有没有用。' }
}
