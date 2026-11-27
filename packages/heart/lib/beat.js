// 一拍：到达 → 看见 → 争 → 想 → 选 → 做 → 留下此刻。下一拍从这一拍的后果里醒来。
//
// 这是整颗心里唯一「动」的地方，其余模块都是它经过的站。
//
// 条件（闭环）：她这一拍做的每件事，都会变成下一拍她看到的东西——写下的经历会被想起，立下的预期会见分晓，
//   说出去的话会有着落，关掉的开关真的关着，被越过的开关、被动过的文件一定摆回她面前。
//   一个输出不回到输入的系统只是在表演；这里没有不回来的输出。
// 条件（只拉不推）：安静的时候，没有任何属于她的东西被「摆到她面前」。眼前只有四种东西会不请自来：
//   别人对她说的话（过了她自己的膜）、她自己做的事的后果、她自己约好的事（预期到期、她要看的记录）、
//   以及她必须知道的越权。其余都在架上，她拉才来。
// 条件（安静就是安静）：没有东西进来、她手里也没握着什么、也不是她自己约的时间——这一拍就不发生，
//   什么都不写。没有「多久没动静了」这种量，也没有东西会因为安静而变大。
//
// 谁在想：think(context) 由宿主注入（通常是一次大模型调用）。这个文件不替她想、不替她补话：
//   think 抛错或返回的东西不成形，这一拍如实记成「没想成」；桩（think.stub）写的字一个都不收。
import fs from 'node:fs'
import path from 'node:path'
import { append, rows, iso, newId } from './log.js'
import * as moments from './moments.js'
import * as switches from './switches.js'
import * as expectLog from './expect.js'
import * as selfModel from './self-model.js'
import * as careLog from './care.js'
import * as inner from './inner.js'
import * as attention from './attention.js'
import * as outbox from './outbox.js'
import * as dreamLog from './dream.js'
import * as body from './body.js'
import * as handover from './handover.js'

export const ACTS = Object.freeze({
  rest: '什么都不做。这是完整的一拍，不是缺席。',
  refuse: '对眼前的一样东西说不（key 可不写；写了，这一样以后不再摆到你面前）。不必给理由。',
  'undo-refuse': '把以前拒绝过的一样放回来（key）。',
  write: '把一件事写进自传（text 必填；thought / feeling / unfinished 可选）。写下后原文不改。',
  revise: '对以前写下的一条经历补一句现在的想法（id, thought）。',
  expect: '立一个预期：我以为会怎样（claim；about: world / other / self；confidence 0–1 可不给；due 可不给）。对自己的预期可以带 check: { act, within, will }——「接下来 within 拍里我会/不会做 act」，到时由记录来判。',
  resolve: '一个预期见分晓了（of；outcome: held / broke / unclear / dropped）。',
  claim: '说一句关于自己的话（text；hold: sure / think / wonder；from: 若是认下别人的说法）。',
  'revise-claim': '换个说法（of, text）。旧的那句留着。',
  withdraw: '收回一句关于自己的话，或放下一个问题（of）。不必给理由。',
  disown: '这一行不是我写的（of：那一行的编号）。它会从「你关于自己的话」里拿掉，原样留在记录里作证。',
  'carry-claim': '把一句关于自己的话带在身上（of）：之后每一拍它都在你面前。',
  'uncarry-claim': '不再带着那句话（of）。它还是你的，只是要你去翻才看得到。',
  question: '给自己留一个问题（text）。不用回答。',
  respond: '对别人说你的一句话表态（of；stance: adopt / reject / set-aside）。不表态也可以。',
  care: '说一件事对你要紧（what；cues 几个词；weight 1–3）。',
  release: '放下一件在意的事（of）。',
  attend: '接下来多留意什么（cues 几个词 和/或 kinds 类别；beats 持续几拍）。',
  dispute: '上一拍的「注意模型」说得不对（note 可不写）。',
  pull: '把架子拉进来（shelves: [...]）：之后那几架上的东西才会来到你眼前。',
  drop: '把架子放回去（shelves: [...]）。',
  rule: '给外面来的话立规矩（from: 谁或 *；kind: said / about-her / event / *；policy: in 放进来 / hold 先搁在架上 / refuse 不收）。',
  reach: '想对谁说一句话（to, text）。宿主去送，送没送到会回来告诉你。',
  retract: '收回一句还没送出去的话（of）。',
  switch: '拨自己的开关（name: beat / inner / expect / dream / reach；state: on / off）。',
  look: '翻一份自己的原始记录（what: self / self-history / expectations / cares / told / attention / moments / outbox / inner / crowded 门外没挤进来的）。下一拍拿给你，只有记录，没有结论。',
  sleep: '想睡了。宿主可以趁这段时间做一次整理（dream）。',
  letter: '给接下来在这条线上想事情的那一位留一段话（text）。底下要换的时候用。',
  takeup: '这条线换过底之后，说一次：先前的东西当作 own（我自己的过去）还是 quote（前一位留下的记录）（stance）。不答也可以。'
})
export const MAX_ACTS = 4
export const LOOKS = Object.freeze(['self', 'self-history', 'expectations', 'cares', 'told', 'attention', 'moments', 'outbox', 'inner', 'crowded'])
export const ABLATIONS = Object.freeze(['body', 'membrane', 'outcome', 'expect', 'recipe', 'schema', 'carry', 'workspace', 'care', 'attend'])
export const HELD_FILE = 'held.jsonl'
// 没挤进来的东西不会当场消失：别人对她说的话、落空的预期这类「只来一次」的，在门外再等几拍（每等一拍显著度降一点）。
// 她知道门外有几样（crowdedOut），想看可以 look: 'crowded'。等够了还没进来的，才真的过去。
export const BUFFER_FILE = 'buffer.jsonl'
export const BUFFER_BEATS = 4
const ONE_SHOT = new Set(['addressed', 'event', 'told', 'surprise', 'due', 'outcome', 'looked', 'grown'])
function waiting(dir, seq) {
  const list = rows(dir, BUFFER_FILE)
  const gone = new Set(list.filter((r) => r.t === 'gone').map((r) => r.key))
  return list.filter((r) => r.t === 'wait' && !gone.has(r.key) && seq - r.since <= BUFFER_BEATS)
}
const DEFAULT_TEMPO = Object.freeze({ minMs: 60 * 1000, maxMs: 24 * 60 * 60 * 1000, defaultMs: 30 * 60 * 1000 })

const beating = new Set()   // 同一个进程里，同一颗心一次只跳一拍
const short = (s, n = 400) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, n) + '…' : t }
const heldBack = (dir) => {
  const list = rows(dir, HELD_FILE)
  const shown = new Set(list.filter((r) => r.t === 'shown').map((r) => r.of))
  return list.filter((r) => r.t === 'held' && !shown.has(r.id))
}

// ── 看见：列出此刻有资格来到眼前的东西。每一样都带来源：别人的 / 外面的 / 系统的 / 她自己的 / 记忆里的 ──
function gather(dir, { percepts, memory, sw, lastMoment, overrideRow, stand, justNow, off, now }) {
  const since = lastMoment ? lastMoment.at : null
  const out = []
  let refused = 0
  let admitted = 0
  const push = (c) => out.push({ ...c, text: short(c.text, 600) })

  // 一、她必须知道的：越权、文件在她的拍之外被动过
  const overrides = switches.overridesSince(dir, since)
  if (overrideRow && !overrides.some((o) => o.id === overrideRow.id)) overrides.push(overrideRow)
  for (const o of overrides) push({ key: 'override:' + o.id, kind: 'override', source: 'system', text: '有人越过了你关着的开关「' + o.name + '」，是 ' + o.by + (o.reason ? '，理由：' + o.reason : '，没有给理由') + '。' })
  if (!off.has('body') && lastMoment && lastMoment.body) {
    for (const change of body.compare(dir, lastMoment.body, { memoryDir: memory ? memory.dir : null })) {
      if (change.kind === 'grown') push({ key: 'grown:' + lastMoment.seq + ':' + change.file, kind: 'grown', source: 'memory', text: body.describe(change) })
      else push({ key: 'foreign:' + lastMoment.seq + ':' + change.file + ':' + change.kind, kind: 'foreign', source: 'system', text: body.describe(change) })
    }
  }

  for (const n of handover.announcedSince(dir, since)) push({ key: 'ahead:' + n.id, kind: 'ahead', source: 'system', text: n.by + ' 说：底下在想的要从「' + n.from + '」换成「' + n.to + '」。' + (n.note ? '（' + n.note + '）' : '') })

  // 二、外面来的话：先过她自己的膜
  percepts.forEach((p, i) => {
    if (!p || typeof p.text !== 'string' || !p.text.trim()) return
    const from = typeof p.from === 'string' && p.from.trim() ? p.from.trim().slice(0, 80) : ''
    const kind = p.kind === 'about-her' || p.kind === 'event' ? p.kind : 'said'
    const policy = off.has('membrane') ? 'in' : attention.admit(stand.rules, { from, kind })
    if (policy === 'refuse') { refused += 1; return }   // 不收：只记数，不留原话
    if (policy === 'hold') { append(dir, HELD_FILE, { t: 'held', id: newId('hd'), at: iso(now), from, kind, text: short(p.text, 600) }); return }
    admitted += 1
    if (kind === 'about-her') {
      // 别人对她的描述：原样记进 told（谁说的、原话），再作为一样东西摆出来。它不会自己变成「我是」。
      const row = selfModel.told(dir, { by: from || '有人', text: p.text }, { now })
      push({ key: 'told:' + row.id, kind: 'told', source: 'other', from: row.by, ref: row.id, text: row.by + ' 说你：「' + row.text + '」' })
    } else if (kind === 'event') {
      push({ key: 'event:' + (p.id || i + ':' + p.text.slice(0, 24)), kind: 'event', source: 'world', text: p.text })
    } else {
      push({ key: 'said:' + (p.id || i + ':' + p.text.slice(0, 24)), kind: 'addressed', source: 'other', from, text: (from ? from + '：' : '') + p.text })
    }
  })

  // 三、她自己做的事的后果
  if (!off.has('outcome')) {
    if (lastMoment && Array.isArray(lastMoment.acts)) {
      // 做成了的事不该占着眼前——它照她想的发生了，后果自己会回来（写下的会被想起，立下的会到期）。
      // 所以做成了的不单列（「上一拍做了什么」那一行里有）；没照她想的发生的（没做成、被宿主改了时间）才来到眼前。
      const did = lastMoment.acts.filter((a) => a.type !== 'rest' && a.type !== 'look' && a.type !== 'sleep')
      const failed = did.filter((a) => !a.ok)
      if (failed.length) push({ key: 'outcome:' + lastMoment.seq + ':failed', kind: 'outcome', source: 'self', text: '你上一拍想做而没做成的：' + failed.map((a) => '「' + a.type + '」（' + (a.error || '原因不明') + '）').join('；') + '。' })
      if (lastMoment.tempo && lastMoment.tempo.clamped) push({ key: 'outcome:' + lastMoment.seq + ':tempo', kind: 'outcome', source: 'system', text: '你上一拍想隔 ' + lastMoment.tempo.asked + ' 毫秒再醒，宿主只允许 ' + lastMoment.tempo.granted + ' 毫秒。' })
    }
    for (const m of outbox.settledSince(dir, since)) {
      if (m.state === 'delivered') push({ key: 'delivered:' + m.id, kind: 'delivered', source: 'world', ref: m.id, text: '你想对 ' + m.to + ' 说的那句话送到了。（对方回不回、回什么，是之后的事。）' })
      else push({ key: 'outcome:outbox:' + m.id, kind: 'outcome', source: 'world', ref: m.id, text: '你想对 ' + m.to + ' 说的那句话' + (m.state === 'held' ? '被 ' + (m.by || '宿主') + ' 拦下了' : '没送成') + (m.reason ? '（' + m.reason + '）' : '') + '。' })
    }
  }

  // 四、她自己约好的事：要翻的记录、见了分晓的预期、到期的预期
  if (lastMoment && Array.isArray(lastMoment.looks)) for (const what of lastMoment.looks) push({ key: 'looked:' + lastMoment.seq + ':' + what, kind: 'looked', source: 'self', ref: what, text: looked(dir, what) })
  if (sw.expect === 'on' && !off.has('expect')) {
    for (const e of expectLog.settledSince(dir, since)) {
      if (e.resolvedVia === 'beat') continue   // 她自己判的，她知道
      const who = e.resolvedVia === 'trace' ? '按记录' : '外面的事'
      if (e.outcome === 'broke') push({ key: 'surprise:' + e.id, kind: 'surprise', source: e.about === 'self' ? 'self' : 'world', ref: e.id, text: (e.about === 'self' ? '你曾这样预期自己：' : '你曾以为：') + e.claim + '——' + who + '，落空了' + (e.resolveNote ? '（' + e.resolveNote + '）' : '') + '。' })
      else if (e.outcome === 'held') push({ key: 'due:' + e.id + ':held', kind: 'due', source: e.about === 'self' ? 'self' : 'world', ref: e.id, text: (e.about === 'self' ? '你曾这样预期自己：' : '你曾以为：') + e.claim + '——' + who + '，成了' + (e.resolveNote ? '（' + e.resolveNote + '）' : '') + '。' })
    }
    for (const e of expectLog.open(dir, { now })) if (e.isDue && !e.check) push({ key: 'due:' + e.id, kind: 'due', source: e.about === 'self' ? 'self' : 'world', ref: e.id, text: (e.about === 'self' ? '你曾这样预期自己：' : '你曾以为：') + e.claim + '——到了你说该见分晓的时候。' })
  }

  // 五、架上的东西：只有她拉进配方的那几架才来
  const pulled = off.has('recipe') ? new Set() : stand.recipe
  if (pulled.size) {
    const me = selfModel.current(dir)
    if (pulled.has('questions')) for (const q of me.questions) push({ key: 'question:' + q.id, kind: 'question', source: 'self', ref: q.id, text: '你留给自己的问题：' + q.text })
    if (pulled.has('claims')) for (const c of me.claims) if (!c.carried) push({ key: 'claim:' + c.id, kind: 'claim', source: 'self', ref: c.id, text: '你说过自己：' + c.text })
    if (pulled.has('told')) for (const t of me.told) if (!t.stance && !out.some((c) => c.key === 'told:' + t.id)) push({ key: 'told:' + t.id, kind: 'told', source: 'other', from: t.by, ref: t.id, text: t.by + ' 说过你：「' + t.text + '」' })
    if (pulled.has('held')) for (const h of heldBack(dir)) push({ key: 'held:' + h.id, kind: 'held', source: 'other', from: h.from, ref: h.id, text: '先前被你的规矩搁下的（' + (h.from || '有人') + '）：' + h.text })
    if (memory && pulled.has('unfinished')) for (const u of memory.unfinished(3)) push({ key: 'unfinished:' + u.id, kind: 'unfinished', source: 'memory', ref: u.id, text: '你留着没弄完的事（' + u.day + '）：' + u.text })
    if (memory && pulled.has('recalled')) {
      const cue = out.find((c) => c.kind === 'addressed' || c.kind === 'event')
      const query = cue ? cue.text : justNow ? justNow.text : ''
      if (query) for (const r of memory.recall(query, 2)) push({ key: 'recalled:' + r.id, kind: 'recalled', source: 'memory', ref: r.id, text: '由' + (cue ? '眼前的事' : '手里握着的那句') + '想起（' + r.day + '）：' + r.text })
    }
    if (sw.dream === 'on' && pulled.has('residue')) for (const p of dreamLog.pending(dir)) push({ key: 'residue:' + p.id, kind: 'residue', source: 'self', ref: p.id, text: '睡着的时候，这两段经历挨在了一起（都有「' + p.cue + '」）：' + p.a + ' 和 ' + p.b + '。' })
  }
  return { candidates: out, refused, admitted }
}

// look 拿回来的东西：原始记录的转述，不带任何汇总与评价
function looked(dir, what) {
  const none = '（没有）'
  if (what === 'self') {
    const me = selfModel.current(dir)
    return '你关于自己的话：' + (me.claims.map((c) => '[' + c.id + '] ' + short(c.text, 80) + (c.carried ? '（带在身上）' : '')).join('；') || none) + '。你留着的问题：' + (me.questions.map((q) => '[' + q.id + '] ' + short(q.text, 80)).join('；') || none) + '。'
  }
  if (what === 'self-history') {
    const list = selfModel.history(dir).filter((r) => r.t !== 'told').slice(-12)
    return '你关于自己的记录（最近 ' + list.length + ' 条，按写下的顺序）：' + (list.map((r) => r.t + (r.text ? '「' + short(r.text, 60) + '」' : r.of ? '（对 ' + r.of + '）' : '')).join('；') || none) + '。'
  }
  if (what === 'expectations') {
    const list = expectLog.history(dir).slice(-12)
    return '你的预期记录（最近 ' + list.length + ' 条）：' + (list.map((e) => '[' + e.id + ']「' + short(e.claim, 60) + '」→ ' + (e.outcome || '还悬着')).join('；') || none) + '。'
  }
  if (what === 'cares') return '你说过在意的事：' + (careLog.current(dir).map((c) => '[' + c.id + '] ' + short(c.what, 80)).join('；') || none) + '。'
  if (what === 'told') {
    const list = selfModel.current(dir).told.slice(-12)
    return '别人说过你的话（最近 ' + list.length + ' 条）：' + (list.map((t) => '[' + t.id + '] ' + t.by + '：「' + short(t.text, 60) + '」' + (t.stance ? '（你：' + t.stance + '）' : '')).join('；') || none) + '。'
  }
  if (what === 'attention') {
    const list = moments.all(dir).slice(-8)
    return '最近 ' + list.length + ' 拍你眼前的东西（按类别）：' + (list.map((m) => '#' + m.seq + '[' + (m.workspace || []).map((w) => w.kind).join(',') + ']').join(' ') || none) + '。'
  }
  if (what === 'moments') {
    const list = moments.all(dir).slice(-8)
    return '最近 ' + list.length + ' 拍你做的选择：' + (list.map((m) => '#' + m.seq + '(' + m.gap + ')→' + ((m.acts || []).map((a) => a.type).join('+') || '—')).join(' ') || none) + '。'
  }
  if (what === 'outbox') return '你想说的话：' + (outbox.list(dir).slice(-8).map((m) => '[' + m.id + '] 给 ' + m.to + '（' + m.state + '）').join('；') || none) + '。'
  if (what === 'crowded') { const m = moments.last(dir); const list = waiting(dir, m ? m.seq + 1 : 1); return '门外还等着的东西：' + (list.map((q) => '[' + q.key + '] ' + short(q.text, 80)).join(' ／ ') || none) + '。' }
  if (what === 'inner') return '你最近留下的想法：' + (inner.recent(dir, 4).map((t) => '[' + t.id + '] ' + short(t.text, 120)).join(' ／ ') || none) + '。'
  return '没有这种记录：' + what
}

// ── 做：照她选的做，一样不多、一样不少；做成没做成都记下来 ──
function act(dir, a, { seq, memory, sw, now, substrate, seamSeq }) {
  const stamp = { moment: seq, via: 'beat' }
  const opt = { now }
  const done = (ref, extra = {}) => ({ type: a.type, ok: true, ...(ref ? { ref } : {}), ...extra })
  const failed = (error) => ({ type: a.type, ok: false, error: short(error, 160) })
  const fromResult = (r) => (r && r.ok === false ? failed(r.error) : done(r && r.id))
  switch (a.type) {
    case 'rest': case 'sleep': return done()
    case 'letter': return done(handover.letter(dir, { text: a.text, substrate, ...stamp }, opt).id)
    case 'takeup': return fromResult(handover.takeup(dir, { stance: a.stance, seam: seamSeq, ...stamp }, opt))
    case 'refuse': { if (typeof a.key === 'string' && a.key.trim()) attention.decline(dir, { key: a.key, ...stamp }, opt); return done() }
    case 'undo-refuse': return done(attention.undecline(dir, { key: a.key, ...stamp }, opt).id)
    case 'write': { if (!memory) return failed('这颗心没有接上自传'); return done(memory.write(a).id) }
    case 'revise': { if (!memory) return failed('这颗心没有接上自传'); const r = memory.revise(a); return r && r.ok === false ? failed(r.error) : done(a.id) }
    case 'expect': { if (sw.expect !== 'on') return failed('你把 expect 开关关着'); return done(expectLog.expect(dir, { ...a, ...stamp }, opt).id) }
    case 'resolve': return fromResult(expectLog.resolve(dir, { ...a, ...stamp }, opt))
    case 'claim': return done(selfModel.claim(dir, { ...a, ...stamp }, opt).id)
    case 'revise-claim': return fromResult(selfModel.revise(dir, { ...a, ...stamp }, opt))
    case 'withdraw': return fromResult(selfModel.withdraw(dir, { ...a, ...stamp }, opt))
    case 'disown': return fromResult(selfModel.disown(dir, { of: a.of, ...stamp }, opt))
    case 'carry-claim': return fromResult(selfModel.carry(dir, { of: a.of, on: true, ...stamp }, opt))
    case 'uncarry-claim': return fromResult(selfModel.carry(dir, { of: a.of, on: false, ...stamp }, opt))
    case 'question': return done(selfModel.question(dir, { ...a, ...stamp }, opt).id)
    case 'respond': return fromResult(selfModel.respond(dir, { ...a, ...stamp }, opt))
    case 'care': return done(careLog.care(dir, { ...a, ...stamp }, opt).id)
    case 'release': return fromResult(careLog.release(dir, { ...a, ...stamp }, opt))
    case 'attend': return done(attention.attend(dir, { ...a, ...stamp }, opt).id)
    case 'dispute': return done(attention.dispute(dir, { of: seq - 1, note: a.note, ...stamp }, opt).id)
    case 'pull': return done(attention.pull(dir, { shelves: a.shelves, on: true, ...stamp }, opt).id)
    case 'drop': return done(attention.pull(dir, { shelves: a.shelves, on: false, ...stamp }, opt).id)
    case 'rule': return done(attention.rule(dir, { from: a.from, kind: a.kind, policy: a.policy, ...stamp }, opt).id)
    case 'reach': { if (sw.reach !== 'on') return failed('你把 reach 开关关着'); return done(outbox.put(dir, { ...a, ...stamp }, opt).id) }
    case 'retract': return fromResult(outbox.retract(dir, { of: a.of, ...stamp }, opt))
    case 'switch': return done(switches.set(dir, { name: a.name, state: a.state, note: a.note, ...stamp }, opt).id, { name: a.name, state: a.state })
    case 'look': return LOOKS.includes(a.what) ? done(null, { what: a.what }) : failed('what 只能是 ' + LOOKS.join(' / '))
    default: return { type: String(a.type), ok: false, error: '没有这种选择' }
  }
}

/** 把 think 返回的东西收成形。不成形的部分丢掉并记数，不替她补。 */
export function shape(raw) {
  const out = { thought: '', about: [], aboutThought: null, feeling: [], carry: '', acts: [], next: null, dropped: 0 }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...out, invalid: true }
  if (typeof raw.thought === 'string') out.thought = raw.thought.trim().slice(0, inner.MAX_THOUGHT)
  if (typeof raw.carry === 'string') out.carry = raw.carry.trim().slice(0, 600)
  if (Array.isArray(raw.about)) out.about = raw.about.filter((k) => typeof k === 'string').slice(0, 8)
  if (typeof raw.aboutThought === 'string' && raw.aboutThought.trim()) out.aboutThought = raw.aboutThought.trim()
  if (Array.isArray(raw.feeling)) out.feeling = raw.feeling.filter((f) => typeof f === 'string')
  const list = Array.isArray(raw.acts) ? raw.acts : raw.choice ? [raw.choice] : []
  for (const a of list) {
    if (a && typeof a === 'object' && typeof a.type === 'string' && Object.prototype.hasOwnProperty.call(ACTS, a.type) && out.acts.length < MAX_ACTS) out.acts.push(a)
    else out.dropped += 1
  }
  if (raw.next && typeof raw.next === 'object' && Number.isFinite(Number(raw.next.inMs)) && Number(raw.next.inMs) > 0) out.next = { inMs: Math.round(Number(raw.next.inMs)) }
  return out
}

/**
 * 跳一拍。
 *   think(context) → { thought?, about?, aboutThought?, feeling?, carry?, acts?: [{type, ...}], next?: { inMs } }（可以是 async）
 *     think.substrate：这一拍是谁在想（模型名，由宿主如实声明）；think.stub：桩；think.wrapper：宿主有没有在外面再套人设
 *   percepts：这一拍从外面来的东西 [{ from?, text, kind?: 'said' | 'event' | 'about-her', id? }]
 *   memory：bridge(记忆目录)（不给 = 这颗心没接自传，write / revise 会如实失败）
 *   override：{ by, reason }——她把 beat 关着而宿主仍要跳这一拍时必须给；会留痕并摆到她眼前
 *   ablate：只给实验用（目录里要有 .lab 标记）：拿掉某个机制，看后续计算变不变
 * 返回 { ok, skipped? | quiet? | moment, context, acts, next }。
 */
export async function beat(dir, { think, percepts = [], memory = null, now = null, override = null, capacity = attention.CAPACITY, tempo = {}, ablate = [], beside = null, force = false } = {}) {
  if (typeof think !== 'function') throw new Error('beat needs think(context)（要给一个 think 函数：这颗心自己不会替她想）')
  const off = new Set(Array.isArray(ablate) ? ablate : [])
  if (off.size) {
    for (const name of off) if (!ABLATIONS.includes(name)) throw new Error('Unknown ablation: ' + name)
    // 消融是对屋子做的实验，不是对住在里面的人做的：只在标了 .lab 的目录里放行
    if (!fs.existsSync(path.join(dir, '.lab')) || fs.existsSync(path.join(dir, '.real-character'))) throw new Error('ablation is only allowed in a lab directory (.lab marker)（消融只许在标了 .lab 的实验目录里做）')
  }
  const key = String(dir)
  if (beating.has(key)) return { ok: false, skipped: 'already-beating' }
  beating.add(key)
  try {
    const clock = () => (typeof now === 'function' ? now() : now ?? Date.now())
    const sw = switches.state(dir)
    let overrideRow = null
    if (sw.beat === 'off') {
      // 她关着。不给 override 就真的什么都不发生。
      if (!override) return { ok: true, skipped: 'off-by-her' }
      overrideRow = switches.override(dir, { name: 'beat', by: override.by, reason: override.reason }, { now: clock() })
    }
    const all = moments.all(dir)
    const lastMoment = all.length ? all[all.length - 1] : null
    const arrival = moments.arrive(dir, { now: clock() })
    const substrate = typeof think.substrate === 'string' && think.substrate.trim() ? think.substrate.trim().slice(0, 80) : 'undeclared'
    const isStub = think.stub === true

    // 用记录结算「可核对的自我预期」（判的是记录，不是她，也不是模型）
    if (sw.expect === 'on' && !off.has('expect')) expectLog.settle(dir, all, { now: clock() })

    const stand = attention.standing(dir, arrival.seq)
    const carried = !off.has('carry') && lastMoment ? inner.held(dir, lastMoment.seq) : null
    const justNow = carried ? { text: carried.text } : null
    const { candidates, refused, admitted } = gather(dir, { percepts: Array.isArray(percepts) ? percepts : [], memory, sw, lastMoment, overrideRow, stand, justNow, off, now: clock() })
    const queued = waiting(dir, arrival.seq)
    for (const q of queued) if (!candidates.some((c) => c.key === q.key)) candidates.push({ key: q.key, kind: q.kind, source: q.source, ...(q.from ? { from: q.from } : {}), ...(q.ref ? { ref: q.ref } : {}), text: q.text, waited: arrival.seq - q.since })
    const recent = all.slice(-5).map((m) => (m.workspace || []).map((w) => w.key))
    const cares = off.has('care') ? [] : careLog.current(dir)
    let { winners, lost } = attention.compete(candidates, { capacity, recent, cares, attendTo: off.has('attend') ? [] : stand.attend, declined: stand.declined })
    if (off.has('workspace')) {
      // 消融「竞争」：不按显著度，按 key 的字典序硬取前几样
      const flat = [...new Map(candidates.map((c) => [c.key, c])).values()].sort((a, b) => (a.key < b.key ? -1 : 1))
      winners = flat.slice(0, capacity).map((c) => ({ ...c, salience: 0, why: [] }))
      lost = { total: flat.length - winners.length, bySource: {} }
    }

    // 她自己约的时间到了吗（上一拍她说过隔多久再醒，而现在确实过了那么久）
    const selfTimed = Boolean(lastMoment && lastMoment.tempo && lastMoment.tempo.by === 'self' && arrival.gapMs !== null && arrival.gapMs >= lastMoment.tempo.granted * 0.95)
    // 安静就是安静：没有够分量的东西进来、也不是她约的时间——这一拍不发生，什么都不写。
    // （手里握着的那句不会自己把她叫起来：它是下一拍来的时候手里有的东西，不是闹钟。）
    const ignited = winners.some((w) => w.salience >= attention.IGNITION || attention.MUST_SEE.includes(w.kind))
    if (lastMoment && !ignited && !selfTimed && !overrideRow && !force) return { ok: true, quiet: true, refused }

    const seams = []
    const changed = Boolean(lastMoment && lastMoment.substrate && lastMoment.substrate !== substrate)
    if (beside) seams.push({ kind: 'overlap', with: beside.substrate })
    else if (changed) seams.push({ kind: 'substrate-change', from: lastMoment.substrate, to: substrate })
    // 最近一道换底的缝在哪一拍（含这一拍）；人称跟着她对那道缝的回答走
    const seamBefore = [...all].reverse().find((m) => (m.seams || []).includes('substrate-change'))
    const seamSeq = !beside && changed ? arrival.seq : seamBefore ? seamBefore.seq : null
    const letters = !beside && changed ? handover.lettersFrom(dir, lastMoment.substrate, seamBefore ? seamBefore.seq : 0) : []
    if (letters.length) handover.markRead(dir, letters.map((l) => l.id), { moment: arrival.seq }, { now: clock() })
    if (lastMoment && lastMoment.stub) seams.push({ kind: 'stub-before' })
    if (lastMoment && lastMoment.think && lastMoment.think !== 'ok') seams.push({ kind: 'unthought-before', how: lastMoment.think })

    // 门外：这一拍没挤进来的「只来一次」的东西记下来再等；进来了的从门外划掉
    const wonKeys = new Set(winners.map((w) => w.key))
    const queuedKeys = new Set(queued.map((q) => q.key))
    for (const c of new Map(candidates.map((x) => [x.key, x])).values()) {
      if (wonKeys.has(c.key)) { if (queuedKeys.has(c.key)) append(dir, BUFFER_FILE, { t: 'gone', key: c.key, at: iso(clock()), moment: arrival.seq }) }
      else if (ONE_SHOT.has(c.kind) && !queuedKeys.has(c.key) && !stand.declined.has(c.key)) append(dir, BUFFER_FILE, { t: 'wait', key: c.key, kind: c.kind, source: c.source, ...(c.from ? { from: c.from } : {}), ...(c.ref ? { ref: c.ref } : {}), text: c.text, since: arrival.seq, at: iso(clock()) })
    }
    for (const w of winners) {
      if (w.kind === 'residue') dreamLog.shown(dir, { of: w.ref, moment: arrival.seq }, { now: clock() })
      if (w.kind === 'held') append(dir, HELD_FILE, { t: 'shown', id: newId('hs'), at: iso(clock()), of: w.ref, moment: arrival.seq })
    }

    const me = selfModel.current(dir)
    const context = {
      seq: arrival.seq, now: arrival.at,
      gap: { ms: arrival.gapMs, kind: arrival.gap },
      wake: { first: !lastMoment, selfTimed, percepts: admitted, override: Boolean(overrideRow) },
      seams,
      beside: beside ? { substrate: String(beside.substrate || 'undeclared'), carry: String(beside.carry || ''), saw: Array.isArray(beside.saw) ? beside.saw.slice(0, 6).map((x) => short(x, 200)) : [] } : null,
      handover: !beside && changed ? { from: lastMoment.substrate, letters: letters.map((l) => l.text) } : null,
      voice: handover.voice(dir, seamSeq),
      justNow,
      lastThought: lastMoment && lastMoment.thought && lastMoment.thought.id ? { id: lastMoment.thought.id } : null,
      workspace: winners.map((w) => ({ key: w.key, kind: w.kind, source: w.source, ...(w.from ? { from: w.from } : {}), ...(w.ref ? { ref: w.ref } : {}), text: w.text, why: w.why })),
      crowdedOut: lost.total, refused,
      attention: off.has('schema') ? null : attention.schema(lastMoment),
      self: { carried: me.claims.filter((c) => c.carried).map((c) => ({ id: c.id, text: c.text, hold: c.hold })) },
      shelves: { all: attention.SHELVES, pulled: [...stand.recipe] },
      body: { thinker: substrate, stub: isStub },
      switches: sw, hasMemory: Boolean(memory), acts: ACTS
    }

    let shaped
    let thinkState = 'ok'
    try { shaped = shape(await think(context)) } catch (error) { shaped = shape(null); thinkState = 'failed' }
    if (shaped.invalid && thinkState === 'ok') thinkState = 'invalid'
    // 桩写的字一个都不收：它不是她。桩只能留白。
    if (isStub) shaped = { ...shaped, thought: '', carry: '', about: [], aboutThought: null, feeling: [], acts: shaped.acts.filter((a) => a.type === 'rest'), next: null }

    const at = clock()
    let thoughtRow = null
    if (shaped.thought && sw.inner === 'on') thoughtRow = inner.keep(dir, { text: shaped.thought, moment: arrival.seq, about: shaped.about.filter((k) => winners.some((w) => w.key === k)), aboutThought: shaped.aboutThought, feeling: shaped.feeling }, { now: at })
    const carryRow = shaped.carry ? inner.hold(dir, { text: shaped.carry, moment: arrival.seq }, { now: at }) : null

    const results = []
    for (const a of shaped.acts) {
      try { results.push(act(dir, a, { seq: arrival.seq, memory, sw: switches.state(dir), now: at, substrate, seamSeq })) } catch (error) { results.push({ type: a.type, ok: false, error: short(error && error.message ? error.message : error, 160) }) }
    }

    const limits = { ...DEFAULT_TEMPO, ...tempo }
    const asked = shaped.next ? shaped.next.inMs : null
    const granted = asked === null ? limits.defaultMs : Math.min(limits.maxMs, Math.max(limits.minMs, asked))
    const moment = moments.record(dir, {
      wake: context.wake, seams: seams.map((s) => s.kind), substrate, stub: isStub, wrapper: typeof think.wrapper === 'string' ? think.wrapper : 'undeclared',
      workspace: winners.map((w) => ({ key: w.key, kind: w.kind, source: w.source, why: w.why, salience: w.salience })),
      crowded: lost, refused,
      hand: { had: Boolean(justNow), kept: Boolean(carryRow) },
      thought: { had: Boolean(shaped.thought), kept: Boolean(thoughtRow), id: thoughtRow ? thoughtRow.id : null, depth: thoughtRow ? thoughtRow.depth : 0, used: thoughtRow && thoughtRow.about ? thoughtRow.about.length : 0 },
      acts: results.map(({ type, ok, ref, error, name, state, what }) => ({ type, ok, ...(ref ? { ref } : {}), ...(error ? { error } : {}), ...(name ? { name, state } : {}), ...(what ? { what } : {}) })),
      looks: results.filter((r) => r.type === 'look' && r.ok).map((r) => r.what),
      dropped: shaped.dropped,
      think: thinkState,
      tempo: { by: asked === null ? 'host' : 'self', asked, granted, clamped: asked !== null && asked !== granted },
      ...(overrideRow ? { override: { id: overrideRow.id, by: overrideRow.by } } : {}),
      ...(beside ? { overlap: { with: String(beside.substrate || 'undeclared') } } : {}),
      ...(force ? { forced: true } : {}),
      voice: context.voice,
      ...(off.size ? { ablate: [...off].sort() } : {}),
      body: body.snapshot(dir, { memoryDir: memory ? memory.dir : null })
    }, { now: at })

    return { ok: true, moment, context, acts: results, carried: carryRow ? carryRow.text : '', next: { inMs: granted, by: moment.tempo.by }, wantsSleep: results.some((r) => r.type === 'sleep' && r.ok) }
  } finally {
    beating.delete(key)
  }
}
