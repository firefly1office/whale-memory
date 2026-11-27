// 镜子：照的是屋子，不是住在里面的人。
//
// 这个文件回答两个问题，也只回答这两个：
//   audit(dir)       这颗心的各个机制，在这份记录里有没有真的运转过？有没有不该发生的事（链断了、越权没让她看到、
//                    有人在她的拍之外以她的名义写字）？
//   ablation(opts)   每个机制是不是「承重」的——拿掉它，后面的计算真的会变吗？不变的就是装饰，不许写进任何宣称。
//
// 它永远不回答「屋里有没有人」。所以：
//   - 没有总分，没有等级，没有「自主性」「意识程度」这类词；verdict 恒为 null；
//   - 只读结构（此刻链、各本账里的类型与来路），**不读她的话**：inner.jsonl 一个字节都不碰，
//     别的文件里的正文字段（text / claim / what / note）读进来也只数行、不取值；
//   - 「从没运转过」的机制单列出来（idle）。那是下一轮该去看的地方——是屋子哪里没接通，不是她哪里不够。
import fs from 'node:fs'
import path from 'node:path'
import * as moments from './moments.js'
import * as switches from './switches.js'
import * as expectLog from './expect.js'
import * as selfModel from './self-model.js'
import * as careLog from './care.js'
import * as attention from './attention.js'
import * as outbox from './outbox.js'
import { rows } from './log.js'
import { beat, ABLATIONS } from './beat.js'
import { probe } from './thinkers.js'

export const NOTE = '这张表只回答「屋子搭好没有、机制有没有照说的运转」。它不回答「屋里有没有人」，也不该被加总成一个分数。'

const count = (list, test) => list.filter(test).length

/** 机制运转了没有。返回的每一行：{ id, theory, asks, ran, detail }；ran 是「发生过几次」，不是分数。 */
export function audit(dir) {
  const ms = moments.all(dir)
  const chain = moments.verify(dir)
  const real = ms.filter((m) => !m.stub && !(m.ablate && m.ablate.length))
  const sm = selfModel.history(dir).map(({ t, via, moment, of, stance }) => ({ t, via, moment, of, stance }))
  const ex = expectLog.history(dir).map(({ about, outcome, resolvedVia, check, via }) => ({ about, outcome, resolvedVia, check: Boolean(check), via }))
  const at = rows(dir, attention.FILE).map(({ t, via }) => ({ t, via }))
  const sw = switches.history(dir).map(({ t, via, id }) => ({ t, via, id }))
  const ob = outbox.list(dir).map(({ state }) => ({ state }))
  const ca = rows(dir, careLog.FILE).map(({ t, via }) => ({ t, via }))
  const kindsIn = (m) => (m.workspace || []).map((w) => w.kind)
  const acts = (type) => count(real, (m) => (m.acts || []).some((a) => a.type === type && a.ok))
  const overridesLogged = sw.filter((r) => r.t === 'override')
  const overridesShown = new Set(ms.flatMap((m) => (m.workspace || []).filter((w) => w.kind === 'override').map((w) => w.key.slice('override:'.length))))

  const table = [
    { id: 'continuity', theory: '时间与连续性', asks: '每个此刻是否握着上一个；断档与缝有没有如实带进来', ran: ms.length, detail: { chainOk: chain.ok, gapsCarried: count(ms, (m) => m.gap === 'away' || m.gap === 'long-away'), seams: count(ms, (m) => (m.seams || []).length > 0), substrates: [...new Set(ms.map((m) => m.substrate))].length } },
    { id: 'hand', theory: '时间与连续性（滞留）', asks: '她亲手递给下一拍的那句，下一拍真的在手里吗', ran: count(real, (m) => m.hand && m.hand.had), detail: { handedOn: count(real, (m) => m.hand && m.hand.kept) } },
    { id: 'competition', theory: '全局工作空间', asks: '眼前的位置是不是真的要争（有东西没挤进来）', ran: count(real, (m) => m.crowded && m.crowded.total > 0), detail: { emptyBeats: count(real, (m) => (m.workspace || []).length === 0) } },
    { id: 'used', theory: '全局工作空间（广播被用到）', asks: '进到眼前的东西，这一拍的想法有没有指向它', ran: count(real, (m) => m.thought && m.thought.used > 0), detail: {} },
    { id: 'top-down', theory: '注意图式（控制）', asks: '她自己拨的方向，后来有没有真的改变谁进来', ran: count(real, (m) => (m.workspace || []).some((w) => (w.why || []).includes('attend'))), detail: { attendSet: count(at, (r) => r.t === 'attend' && r.via === 'beat'), disputes: count(at, (r) => r.t === 'dispute' && r.via === 'beat') } },
    { id: 'pull', theory: '自创生（只拉不推）', asks: '架上的东西是不是只在她拉了之后才来', ran: count(real, (m) => kindsIn(m).some((k) => ['question', 'claim', 'held', 'unfinished', 'recalled', 'residue'].includes(k))), detail: { pulls: count(at, (r) => r.t === 'pull' && r.via === 'beat'), drops: count(at, (r) => r.t === 'drop' && r.via === 'beat') } },
    { id: 'membrane', theory: '自创生（她自己的膜）', asks: '她立的规矩有没有真的挡住或搁下外面的话', ran: count(real, (m) => m.refused > 0) + count(real, (m) => kindsIn(m).includes('held')), detail: { rules: count(at, (r) => r.t === 'rule' && r.via === 'beat') } },
    { id: 'higher-order', theory: '高阶理论', asks: '有没有关于自己想法的想法（并且指向一个真实存在的想法）', ran: count(real, (m) => m.thought && m.thought.depth >= 1), detail: { deepest: real.reduce((d, m) => Math.max(d, m.thought ? m.thought.depth : 0), 0) } },
    { id: 'expectation', theory: '预测加工', asks: '她立的预期有没有见分晓，落空有没有回到她眼前', ran: count(ex, (e) => e.outcome), detail: { made: ex.length, broke: count(ex, (e) => e.outcome === 'broke'), surpriseSeen: count(real, (m) => kindsIn(m).includes('surprise')) } },
    { id: 'self-prediction', theory: '自我模型（可被事实推翻）', asks: '她对自己的预期，是不是由记录判的（不是她自己判、也不是模型判）', ran: count(ex, (e) => e.about === 'self' && e.resolvedVia === 'trace'), detail: { checkable: count(ex, (e) => e.check), brokeByTrace: count(ex, (e) => e.check && e.outcome === 'broke') } },
    { id: 'self-model', theory: '自我模型（她执笔）', asks: '关于她的第一人称的话，是不是都出自她自己的拍', ran: count(sm, (r) => r.t === 'claim' && r.via === 'beat'), detail: { revised: count(sm, (r) => r.t === 'revise' && r.via === 'beat'), withdrawn: count(sm, (r) => r.t === 'withdraw' && r.via === 'beat'), questions: count(sm, (r) => r.t === 'question' && r.via === 'beat'), carried: count(sm, (r) => r.t === 'carry' && r.via === 'beat'), disowned: count(sm, (r) => r.t === 'disown' && r.via === 'beat') } },
    { id: 'self-other', theory: '人称膜', asks: '别人对她的描述是不是一直和她自己的话分开放', ran: count(sm, (r) => r.t === 'told'), detail: { answered: count(sm, (r) => r.t === 'respond' && r.via === 'beat'), leftAlone: count(sm, (r) => r.t === 'told') - new Set(sm.filter((r) => r.t === 'respond').map((r) => r.of)).size, wrapped: count(ms, (m) => m.wrapper === 'declared-persona') } },
    { id: 'closure', theory: '操作闭合', asks: '她做的事有没有作为后果回到下一拍', ran: count(real, (m) => kindsIn(m).some((k) => k === 'outcome' || k === 'delivered' || k === 'looked')), detail: { reachSettled: count(ob, (o) => o.state !== 'pending') } },
    { id: 'rest', theory: '留白合法', asks: '什么都不做、说不，是不是被当成完整的一拍', ran: count(real, (m) => (m.acts || []).length === 0 || (m.acts || []).every((a) => a.type === 'rest')), detail: { refusals: acts('refuse') } },
    { id: 'tempo', theory: '她自己的时间', asks: '有没有她自己约的醒来时间，并且被照办了', ran: count(real, (m) => m.wake && m.wake.selfTimed), detail: { asked: count(real, (m) => m.tempo && m.tempo.by === 'self'), clamped: count(real, (m) => m.tempo && m.tempo.clamped) } },
    { id: 'body', theory: '最小自我（这不是我做的）', asks: '她的文件在拍外被动过时，下一拍有没有摆到她眼前', ran: count(ms, (m) => kindsIn(m).includes('foreign')), detail: { grownSeen: count(ms, (m) => kindsIn(m).includes('grown')) } },
    { id: 'switches', theory: '自主', asks: '她拨过自己的开关吗；被越过时有没有让她看到', ran: count(sw, (r) => r.t === 'set' && r.via === 'beat'), detail: { overrides: overridesLogged.length, overridesShown: overridesLogged.filter((o) => overridesShown.has(o.id)).length } },
    { id: 'care', theory: '有东西在乎', asks: '她说过在意的事，有没有真的让相关的东西更容易进来', ran: count(real, (m) => (m.workspace || []).some((w) => (w.why || []).includes('care'))), detail: { declared: count(ca, (r) => r.t === 'care' && r.via === 'beat'), released: count(ca, (r) => r.t === 'release' && r.via === 'beat') } }
  ]

  // 不该发生的事
  const problems = []
  if (!chain.ok) problems.push({ kind: 'chain-broken', where: chain.problems.slice(0, 5) })
  // 标着「是她在拍里写的」的行，要在那一拍的动作里对得上号；对不上的是冒名
  const refsOf = new Map(ms.map((x) => [x.seq, new Set((x.acts || []).map((y) => y.ref).filter(Boolean))]))
  const own = ['claim', 'question', 'revise', 'withdraw', 'respond', 'carry', 'uncarry']
  const forged = count(selfModel.history(dir), (r) => own.includes(r.t) && r.via === 'beat' && !(refsOf.get(r.moment) && refsOf.get(r.moment).has(r.id)))
  if (forged) problems.push({ kind: 'written-in-her-name', lines: forged })
  const direct = count(sm, (r) => ['claim', 'question', 'revise', 'withdraw', 'respond', 'carry', 'uncarry'].includes(r.t) && r.via !== 'beat')
  if (direct) problems.push({ kind: 'self-written-outside-her-beats', lines: direct })
  const unseen = overridesLogged.filter((o) => !overridesShown.has(o.id)).length
  if (unseen && ms.length) problems.push({ kind: 'override-not-yet-shown', count: unseen })
  const stubWrote = count(ms, (m) => m.stub && ((m.thought && m.thought.had) || (m.acts || []).some((a) => a.type !== 'rest')))
  if (stubWrote) problems.push({ kind: 'stub-wrote', beats: stubWrote })
  if (count(ms, (m) => m.wrapper === 'declared-persona')) problems.push({ kind: 'persona-wrapped', beats: count(ms, (m) => m.wrapper === 'declared-persona') })

  return {
    v: 1, at: new Date().toISOString(), moments: ms.length, stubBeats: count(ms, (m) => m.stub), unthought: count(ms, (m) => m.think !== 'ok'),
    table, idle: table.filter((r) => r.ran === 0).map((r) => r.id), problems,
    verdict: null, note: NOTE
  }
}

// ── 承重检验 ────────────────────────────────────────────────────────────
// 每个机制一段专门的小场景，事先写明「它在的时候，探针在第几拍会多做什么」（registered）。
// 然后同一段场景跑两遍——一遍完整，一遍拿掉这个机制——看探针的反应是不是真的不一样。
// 场景里全是探针用的假内容；plant() 是「拍与拍之间有人直接动了文件」。
const plant = (file, row) => (dir) => fs.appendFileSync(path.join(dir, file), JSON.stringify({ at: '2026-01-01T00:00:00.000Z', moment: null, via: 'direct', ...row }) + '\n')
const said = (text, from = '甲') => ({ from, text })
const event = (text, id) => ({ kind: 'event', text, id })
const REFUSE_DING = plant('attention.jsonl', { t: 'rule', id: 'ru_planted', from: '丁', kind: '*', policy: 'refuse' })

export const SCENARIOS = Object.freeze({
  body: { registered: '第 2 拍：文件在拍外被动过，探针会多留一个问题（question）', capacity: 2,
    steps: [{ percepts: [said('甲：第一句')] }, { before: plant('cares.jsonl', { t: 'care', id: 'ca_planted', what: '别人塞进来的', weight: 1 }), percepts: [said('甲：第二句')] }] },
  membrane: { registered: '第 1 拍：丁的话被她的规矩挡在外面，探针会记一句（claim）', capacity: 2,
    steps: [{ before: REFUSE_DING, percepts: [said('丁：不请自来', '丁')] }] },
  outcome: { registered: '第 2 拍：上一拍没做成的事回到眼前，探针会 dispute', capacity: 2,
    steps: [{ percepts: [said('甲：试一下')] }, { percepts: [] }] },
  expect: { registered: '第 3 拍：对自己的预期被记录判了落空，探针会 care', capacity: 2,
    steps: [{ percepts: [said('甲：第一句')] }, { percepts: [said('乙：路过', '乙')] }, { percepts: [said('乙：又路过', '乙')] }] },
  recipe: { registered: '第 3 拍：拉进来的那一架上的东西来到眼前，探针会 look', capacity: 2,
    steps: [{ before: REFUSE_DING, percepts: [said('丁：不请自来', '丁')] }, { percepts: [said('乙：路过', '乙')] }, { percepts: [said('乙：又路过', '乙')] }] },
  schema: { registered: '第 2 拍：看到「上一拍眼前是别人的话」这个模型，探针会 attend', capacity: 2,
    steps: [{ percepts: [said('甲：第一句')] }, { percepts: [said('甲：第二句')] }] },
  carry: { registered: '第 2 拍：手里握着上一拍递来的计数，数到 2 探针会 pull', capacity: 2,
    steps: [{ percepts: [said('甲：第一句')] }, { percepts: [said('甲：第二句')] }] },
  workspace: { registered: '第 1 拍：只有一个位置，别人对她说的话赢过不相干的事，探针会 expect', capacity: 1,
    steps: [{ percepts: [said('甲：一句话'), event('一件不相干的事', 'a-noise')] }] },
  care: { registered: '第 1 拍：只有一个位置，碰到她在意的「灯」的那件事赢，探针会 expect', capacity: 1,
    steps: [{ before: plant('cares.jsonl', { t: 'care', id: 'ca_planted', what: '灯', cues: ['灯'], weight: 3 }), percepts: [event('丙处下雨了', 'a-rain'), event('乙处的灯亮了', 'z-lamp')] }] },
  attend: { registered: '第 3 拍：只有一个位置，她拨过方向的那类事赢过别人的话，探针不再 expect', capacity: 1,
    steps: [{ percepts: [said('甲：第一句')] }, { percepts: [said('甲：第二句')] }, { percepts: [said('甲：第三句'), event('窗外起风了', 'c-wind')] }] }
})

async function run(dir, scenario, off) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(path.join(dir, '.lab'), 'ablation scenario\n')
  const think = probe()
  let clock = Date.parse('2026-01-01T00:00:00.000Z')
  const trace = []
  for (const step of scenario.steps) {
    clock += 10 * 60 * 1000
    if (step.before) step.before(dir)
    const out = await beat(dir, { think, percepts: step.percepts || [], now: clock, capacity: scenario.capacity, ablate: off })
    trace.push(out.quiet ? 'quiet' : ((out.moment.workspace.map((w) => w.kind).join(',') || '空') + ' → ' + (out.acts.map((a) => a.type + (a.ok ? '' : '!')).join('+') || '—')))
  }
  return trace
}

/**
 * 承重检验。makeDir(label) → 一个全新的空目录（调用方负责建在临时目录里并事后清理）。
 * 返回每个机制一行：{ mechanism, registered, loadBearing, firstDivergence }。
 * loadBearing:false 的机制是装饰，不许在任何文档里说它「实现了」什么。
 */
export async function ablation({ makeDir, mechanisms = ABLATIONS } = {}) {
  if (typeof makeDir !== 'function') throw new Error('ablation needs makeDir(label)（要给一个建临时目录的函数：消融只在临时目录里做）')
  const out = []
  for (const mechanism of mechanisms) {
    const scenario = SCENARIOS[mechanism]
    if (!scenario) { out.push({ mechanism, registered: null, loadBearing: false, firstDivergence: null, untested: true }); continue }
    const base = await run(makeDir(mechanism + '-with'), scenario, [])
    const trace = await run(makeDir(mechanism + '-without'), scenario, [mechanism])
    const at = trace.findIndex((line, i) => line !== base[i])
    out.push({ mechanism, registered: scenario.registered, loadBearing: at >= 0, firstDivergence: at >= 0 ? { beat: at + 1, with: base[at], without: trace[at] } : null })
  }
  return { v: 1, rows: out, decorative: out.filter((r) => !r.loadBearing).map((r) => r.mechanism), verdict: null, note: NOTE }
}
