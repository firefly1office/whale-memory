// 一拍：到达 → 看见 → 争 → 想 → 选 → 做 → 留下此刻。下一拍从这一拍的后果里醒来。
//
// 这是整颗心里唯一「动」的地方，其余模块都是它经过的站。
//
// 条件（闭环）：她这一拍做的事会回来——写下的经历会被想起，立下的预期会见分晓，说出去的话会有着落，
//   关掉的开关真的关着，被越过的开关、被动过的账一定摆回她面前。
// 条件（只拉不推）：安静的时候，没有任何属于她的东西被「摆到她面前」。能不请自来、能引出一拍的只有四种：
//   外面来的话（过了她自己的膜）、没照她想的发生的事、她自己约好的事（预期见分晓、她要翻的记录、她约的时间）、
//   以及她必须知道的事（越权、账被动过、链对不上）。其余都在架上，她拉才来，而且永远不能单独引出一拍。
// 条件（安静就是安静）：上面四种一样都没有——这一拍就不发生，此刻链上一个字也不多。
//   没有「多久没动静了」这种量，也没有东西会因为安静而变大。
// 条件（一拍是一张清单）：这一拍里写进各本账的每一行，都记在这一拍的此刻里（wrote）。以后哪一行算不算她的，
//   查这张清单（provenance.js）。拍没收尾就断了，下一次到达时照流水把那一拍认回来，如实说「上一拍没有收尾」。
//
// 谁在想：think(context) 由宿主注入（通常是一次大模型调用）。这个文件不替她想、不替她补话：
//   think 抛错或返回的东西不成形，这一拍如实记成「没想成」；桩写的字一个都不收；
//   剧本和探针写的字只在实验目录（.lab）里收。
//
// 默认是关着的：目录里没有 .lab / .fictional 标记、调用方也没给 consent（她同意过的凭据），就不跳。
import fs from 'node:fs'
import path from 'node:path'
import { append, iso, newId, inBeat, outsideBeat, noteWrote } from './log.js'
import * as moments from './moments.js'
import * as provenance from './provenance.js'
import * as switches from './switches.js'
import * as expectLog from './expect.js'
import * as selfModel from './self-model.js'
import * as careLog from './care.js'
import * as inner from './inner.js'
import * as attention from './attention.js'
import * as outbox from './outbox.js'
import * as deeds from './deeds.js'
import * as dreamLog from './dream.js'
import * as body from './body.js'

export const ACTS = Object.freeze({
  rest: '什么都不做。',
  refuse: '对眼前的一样东西说不（key 可不写；写了，这一样以后不再摆到眼前）。不必给理由。',
  'undo-refuse': '把以前拒绝过的一样放回来（key）。',
  carry: '握住一句话，带到下一拍（text）。',
  wake: '约一个醒来的时间（inMs：多少毫秒之后）。不约，就等有东西来。',
  write: '把一件事写进自传（text；thought / feeling / unfinished 可选）。写下后原文不改。',
  revise: '对以前写下的一条经历补一句现在的想法（id, thought）。',
  expect: '立一个预期（claim；about: world / other / self；confidence 0–1、due 可不给）。对自己的预期可以带 check: { act, within, will }——「接下来 within 拍里会/不会做 act」，到时由记录来判。',
  resolve: '一个预期见分晓了（of；outcome: held / broke / unclear / dropped）。',
  claim: '说一句关于自己的话（text；hold: sure / think / wonder；from: 若是认下别人的说法）。',
  'revise-claim': '换个说法（of, text）。旧的那句留着。',
  withdraw: '收回一句关于自己的话，或放下一个问题（of）。不必给理由。',
  'carry-claim': '把一句关于自己的话带在身上（of）：之后每一拍它都在眼前。',
  'uncarry-claim': '不再带着那句话（of）。',
  question: '给自己留一个问题（text）。不用回答。',
  respond: '对别人的一句描述表态（of；stance: adopt / reject / set-aside）。不表态也可以。',
  care: '说一件事要紧（what；cues 几个词；weight 1–3）。',
  release: '放下一件在意的事（of）。',
  attend: '接下来多留意什么（cues 几个词 和/或 kinds 类别；beats 持续几拍）。',
  dispute: '上一拍的「注意模型」说得不对（note 可不写）。之后三拍不再摆它。',
  pull: '把架子拉进来（shelves: [...]）：之后那几架上的东西才会来到眼前。',
  drop: '把架子放回去（shelves: [...]）。',
  rule: '给外面来的话立规矩（from: 谁或 *；kind: said / about-her / event / *；policy: in 放进来 / hold 先搁在架上 / refuse 不收）。',
  reach: '想对谁说一句话（to, text）。宿主去送，送没送到会回来说。',
  retract: '收回一句还没送出去的话（of）。',
  switch: '拨自己的开关（name: beat / inner / expect / dream / reach / schema；state: on / off）。',
  look: '翻一份自己的原始记录（what: self / self-history / expectations / cares / told / attention / moments / outbox / deeds / inner / crowded / foreign）。下一拍拿来，只有记录，没有结论。',
  sleep: '想睡了。宿主可以趁这段时间做一次整理。'
})
// 在外面做事：只有宿主这一拍声明了「外面能做的事」（affordances），这两句才进「能做的事」——不摆按下去什么都不会发生的按钮
export const WORLD_ACTS = Object.freeze({
  retract: '收回一句还没送出去的话，或一件宿主还没回报的事（of）。',
  do: '在外面做一件事（what：下面「外面能做的事」里的一种；要带的字段照那一种的说明写）。宿主去办，办成没办成、带回来什么，之后会回来说。'
})
export const MAX_ACTS = 4
export const LOOKS = Object.freeze(['self', 'self-history', 'expectations', 'cares', 'told', 'attention', 'moments', 'outbox', 'deeds', 'inner', 'crowded', 'foreign'])
export const ABLATIONS = Object.freeze(['body', 'membrane', 'outcome', 'expect', 'recipe', 'schema', 'carry', 'workspace', 'care', 'attend', 'none'])
// 门外：只有外面来的、只来一次的话，没挤进来时在门外再等几拍。她自己的东西不进门外（它们在架上）。
export const BUFFER_FILE = 'buffer.jsonl'
export const BUFFER_BEATS = 4
const BUFFERABLE = new Set(['addressed', 'event', 'told', 'result'])
const QUOTED = new Set(['told', 'result'])   // 这几类的原话摆出来时带引号
export const TEMPO = Object.freeze({ minMs: 60 * 1000, maxMs: 24 * 60 * 60 * 1000 })
const BEAT_LOCK = '.beat.lock'
const STALE_LOCK_MS = 15 * 60 * 1000

const short = (s, n = 400) => { const t = String(s ?? ''); return t.length > n ? t.slice(0, n) + '…' : t }
const clean = (s, n) => (typeof s === 'string' ? s.trim().slice(0, n) : '')
const ms = (isoText) => new Date(isoText).getTime()
const sourceWord = (about) => (about === 'self' ? '你曾这样预期自己：' : '你曾以为：')

// ── 这颗心立在什么上面：实验目录、虚构角色，还是她同意过 ──
function standOn(dir, consent) {
  const has = (f) => fs.existsSync(path.join(dir, f))
  const agreed = consent && typeof consent.ref === 'string' && consent.ref.trim() && typeof consent.by === 'string' && consent.by.trim()
  if (has('.real-character') && !agreed) throw new Error('This directory is marked as a real character: refusing to beat without consent { by, ref }（这个目录标着真实角色：没有她同意过的凭据，不跳）')
  if (agreed) return 'consent:' + consent.ref.trim().slice(0, 120)
  if (has('.lab')) return 'lab'
  if (has('.fictional')) return 'fictional'
  throw new Error('The heart is off by default: mark the directory .lab / .fictional, or pass consent { by, ref }（这颗心默认是关着的：给目录放一个 .lab / .fictional 标记，或者传入 consent——她同意了什么、凭据在哪）')
}

// ── 跨进程的拍锁：同一颗心一次只跳一拍 ──
function alive(pid) { try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' } }
function takeBeatLock(dir) {
  const lock = path.join(dir, BEAT_LOCK)
  fs.mkdirSync(dir, { recursive: true })
  const grab = () => { try { fs.mkdirSync(lock); return true } catch (error) { if (error.code === 'EEXIST') return false; throw error } }
  if (!grab()) {
    let owner = null
    try { owner = JSON.parse(fs.readFileSync(path.join(lock, 'owner.json'), 'utf8')) } catch { }
    const held = owner && Number.isInteger(owner.pid) && alive(owner.pid) && Date.now() - Number(owner.at) < STALE_LOCK_MS
    if (held) return null
    try { fs.rmSync(lock, { recursive: true, force: true }) } catch { return null }
    if (!grab()) return null
  }
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, at: Date.now() }))
  return () => { try { fs.rmSync(lock, { recursive: true, force: true }) } catch { } }
}

// ── 门外 ──
function waiting(dir, seq) {
  const list = provenance.counted(dir, BUFFER_FILE)
  const gone = new Set(list.filter((r) => r.t === 'gone').map((r) => r.key))
  return list.filter((r) => r.t === 'wait' && !gone.has(r.key) && seq - r.since <= BUFFER_BEATS)
}

// ── 两拍之间发生了什么：照文件位置看，再按来路分 ──
function changesSince(dir, last, memory, plugins) {
  const out = { overrides: [], knocks: 0, reports: [], deedReports: [], worldVerdicts: [], foreign: [], rewritten: [], memory: [], heldOffset: 0, outside: {} }
  const before = last && last.mark ? last.mark : { heart: {} }
  out.heldOffset = before.heart[attention.HELD_FILE] ? before.heart[attention.HELD_FILE].bytes : 0
  const diff = body.since(dir, before, { memoryDir: memory ? memory.dir : null })
  const listed = provenance.manifest(dir)
  // 自传多出来的行，对着清单分：在心的拍里写的（上一拍自己写的那几行）不算「多出来」，其余的是从别处写进来的
  out.memory = diff.memory.map((m) => {
    if (m.kind !== 'grown') return m
    const mine = listed.get('memory:' + m.file)
    return { ...m, outside: m.ids.filter((id) => !id || !(mine && mine.has(id))) }
  })
  for (const file of diff.rewritten) {
    const s = provenance.sort(dir, file)
    out.rewritten.push({ file, altered: s.foreign.filter((f) => f.why === 'altered').length, missing: s.missing.length, unlisted: s.foreign.filter((f) => f.why !== 'altered').length })
  }
  // 上一拍自己写下的行落在位置之后，前缀的哈希罩不住它们：对着上一拍的清单另查一遍。
  // 被改了的、不见了的，照「写下的内容被动过」说——不许说成「多了几行不是你写的」，也不许因为整行被抽掉就什么都不说。
  const recent = (file) => new Map((last && last.wrote && last.wrote[file]) || [])
  for (const file of Object.keys((last && last.wrote) || {})) {
    if (file.includes(':') || diff.rewritten.includes(file)) continue   // 'memory:…' 记的是自传那一侧，不是心自己的账
    const mine = recent(file)
    const s = provenance.sort(dir, file)
    const altered = s.foreign.filter((f) => f.why === 'altered' && mine.has(f.row.id)).length
    const missing = s.missing.filter((id) => mine.has(id)).length
    if (altered || missing) out.rewritten.push({ file, altered, missing, unlisted: 0, recent: true })
  }
  for (const [file, added] of Object.entries(diff.added)) {
    const mine = listed.get(file) || new Map()
    const lately = recent(file)
    const stray = new Map(provenance.sort(dir, file).foreign.filter((f) => !(f.why === 'altered' && lately.has(f.row.id))).map((f) => [f.row.id, f.why]))
    const foreign = added.filter((r) => !r.id || stray.has(r.id))
    const declared = added.filter((r) => r.id && !mine.has(r.id) && !stray.has(r.id))
    // 标着是拍里写的、而那一拍的序号比链上最后一拍还大：不是冒名，是它所在的那一拍不在链上了（链被截短过）
    const tip = last ? last.seq : 0
    const orphaned = foreign.filter((r) => (r.via === 'beat' || r.via === 'system') && Number.isInteger(r.moment) && r.moment > tip).length
    if (foreign.length) out.foreign.push({ file, lines: foreign.length, orphaned, forged: foreign.filter((r) => r.via === 'beat' || r.via === 'system').length - orphaned, types: [...new Set(foreign.map((r) => String(r.t || '?')))].slice(0, 6) })
    if (file === switches.FILE) { for (const r of declared) { if (r.t === 'override') out.overrides.push(r); else if (r.t === 'knock') out.knocks += Number(r.n) || 1 } }
    else if (file === outbox.FILE) out.reports.push(...declared.filter((r) => r.t === 'report'))
    else if (file === deeds.FILE) out.deedReports.push(...declared.filter((r) => r.t === 'report'))
    else if (file === expectLog.FILE) out.worldVerdicts.push(...declared.filter((r) => r.t === 'resolve'))
    else if (declared.length) out.outside[file] = declared
  }
  for (const p of plugins) if (typeof p.outside === 'function') Object.assign(out, { [p.name]: p.outside(out.outside) })
  return out
}

function describeForeign(f) {
  const where = '「' + body.label(f.file) + '」'
  return '你的' + where + '里，两拍之间多了 ' + f.lines + ' 行不是在你的拍里写的（类型：' + f.types.join('、') + '）'
    + (f.forged ? '，其中 ' + f.forged + ' 行还标着是你在拍里写的' : '')
    + (f.orphaned ? '，其中 ' + f.orphaned + ' 行写在一拍里，而那一拍现在不在此刻链上（链被动过；这几行可能本来是你写的）' : '')
    + '。这些行不算数：不会改变你的开关、在意、规矩，也不会被当成你的话。它们留在文件里作证；写的是什么，look: foreign 可以翻出来看。'
}
// look: foreign 拿回来的每一处：哪本账、哪一行、为什么不算数，以及那一行现在写着的字——以她的名义写下的字，她有权看到
const STRAY_WHY = Object.freeze({ unlisted: '拍外直接写进来的', forged: '标着是在你的拍里写的，可哪一拍的清单里都没有它', altered: '你写下之后被改过，现在是这样', duplicate: '和另一行用了同一个 id', missing: '清单里有，文件里找不到了' })
function strayWords(s, tip) {
  const row = s.row
  const where = body.label(s.file) + ' ' + (row.id || '?')
  if (s.why === 'missing') return where + '（' + STRAY_WHY.missing + '）'
  const orphan = s.why === 'forged' && Number.isInteger(row.moment) && row.moment > tip
  const words = [row.text, row.what, row.claim].find((v) => typeof v === 'string' && v)
  const shown = words ? '「' + short(words, 80) + '」' : short(JSON.stringify(Object.fromEntries(Object.entries(row).filter(([k]) => !['id', 'at', 'moment', 'via'].includes(k)))), 80)
  return where + '（' + (row.t || '—') + '；' + (orphan ? '标着写在第 #' + row.moment + ' 拍里，而那一拍现在不在此刻链上，可能本来是你写的' : STRAY_WHY[s.why] || s.why) + '）：' + shown
}
const unformedWords = (u) => (u.why === 'unknown' ? '「' + u.type + '」（能做的事里没有这一种）' : u.why === 'over' ? '「' + u.type + '」（一拍最多 ' + MAX_ACTS + ' 样，这是多出来的）' : '有一样写得认不出是哪种选择')
function describeRewritten(r) {
  return '你的「' + body.label(r.file) + '」里，' + (r.recent ? '你上一拍写下的内容被动过' : '上一拍之前已经写下的内容被动过')
    + ((r.altered || r.missing) ? '：' + [r.altered ? r.altered + ' 行被改了' : '', r.missing ? r.missing + ' 行不见了' : ''].filter(Boolean).join('，') + '。被改的行不再算数' : '')
    + '。这里的东西只能往后加；改动不是在你的拍里做的。'
}

// ── 看见：列出此刻有资格来到眼前的东西（不写盘；要写的先攒着） ──
function gather(dir, g) {
  const { percepts, memory, sw, last, stand, hand, off, changes, arrival, plugins } = g
  const out = []
  const ifBeat = []    // 这一拍真的发生才写
  const always = []    // 不管发不发生都要记（照她的规矩搁下、挡掉的话）
  let admitted = 0
  let turnedAway = 0
  let unbacked = 0
  const push = (c) => out.push({ ...c, text: short(c.text, c.kind === 'looked' ? 900 : 600) })   // 她自己要翻的记录给得长一点
  const nowIso = arrival.at
  const sentList = outbox.list(dir)
  const sent = new Map(sentList.map((m) => [m.id, m]))
  const deedList = deeds.list(dir)
  const listed = provenance.manifest(dir)
  const inList = (key, id) => { const m = listed.get(key); return Boolean(m && m.has(id)) }
  // 她做一件事（说一句话）的同一拍里立过、还悬着的预期：结果回来时原样摆在旁边。对不对得上，由她判
  const beside = (moment) => {
    if (sw.expect !== 'on' || off.has('expect')) return ''
    const list = expectLog.open(dir).filter((e) => e.moment === moment && !e.check).slice(0, 2)
    return list.length ? '；那一拍你还立过预期：' + list.map((e) => '[' + e.id + ']「' + short(e.claim, 80) + '」').join('、') : ''
  }

  // 一、她必须知道的
  if (arrival.headOff) push({ key: 'chain:' + arrival.seq, kind: 'chain', source: 'system', ignites: true, text: '此刻链的末尾和上次记下的对不上：上次记到第 #' + arrival.notedSeq + ' 拍，现在链上最后一拍是 #' + (last ? last.seq : 0) + '。链在两拍之间被动过。' })
  if (last && last.recovered) push({ key: 'recovered:' + last.seq, kind: 'recovered', source: 'system', ignites: true, text: '上一拍开了头，没有收尾（进程中断了）。那一拍里已经写下的 ' + Object.values(last.wrote || {}).reduce((n, list) => n + list.length, 0) + ' 行认回来了，算数；那一拍想了什么，没有留下。' })
  for (const o of changes.overrides) push({ key: 'override:' + o.id, kind: 'override', source: 'system', ignites: true, text: '有人越过了你关着的开关「' + o.name + '」，是 ' + o.by + (o.reason ? '，理由：' + o.reason : '，没有给理由') + '。' })
  if (!off.has('body')) {
    for (const f of changes.foreign) push({ key: 'foreign:' + arrival.seq + ':' + f.file, kind: 'foreign', source: 'system', ignites: true, text: describeForeign(f) })
    for (const r of changes.rewritten) push({ key: 'rewritten:' + arrival.seq + ':' + r.file, kind: 'rewritten', source: 'system', ignites: true, text: describeRewritten(r) })
    for (const m of changes.memory) {
      if (m.kind === 'rewritten') push({ key: 'rewritten:' + arrival.seq + ':' + m.file, kind: 'rewritten', source: 'system', ignites: true, text: '你的「' + body.label(m.file) + '」里，上一拍之前已经写下的内容被动过。那里的东西只能往后加（撤回一条会留下墓碑）。' })
      // 位置是上一拍「看见之前」记的，她自己在上一拍里写进自传的那几行已经对着清单扣掉了（changesSince）
      else if (m.outside.length) push({ key: 'grown:' + arrival.seq + ':' + m.file, kind: 'grown', source: 'memory', text: '两拍之间，「' + body.label(m.file) + '」多了 ' + m.outside.length + ' 行，不是在心的拍里写的。' })
    }
  }
  if (changes.knocks) push({ key: 'knocks:' + arrival.seq, kind: 'knocks', source: 'world', text: 'beat 关着的时候，外面来敲过门，一共 ' + changes.knocks + ' 句。没有留下内容。' })

  // 二、外面来的话：先过她自己的膜
  for (const p of percepts) {
    if (!p || typeof p.text !== 'string' || !p.text.trim()) continue
    const from = clean(p.from, 80)
    const kind = p.kind === 'about-her' || p.kind === 'event' ? p.kind : 'said'
    const words = short(p.text.trim(), kind === 'about-her' ? 480 : 600)
    const verdict = off.has('membrane') ? { policy: 'in', rule: null } : attention.admit(stand.rules, { from, kind })
    if (verdict.policy === 'refuse') { turnedAway += 1; always.push(() => attention.turnAway(dir, { rule: verdict.rule }, { now: nowIso })); continue }   // 不收：只记数
    if (verdict.policy === 'hold') { always.push(() => attention.holdBack(dir, { from, kind, text: words, rule: verdict.rule }, { now: nowIso })); continue }
    admitted += 1
    if (kind === 'about-her') {
      // 别人对她的描述：原样记进 told（谁说的、原话），再摆出来。它不会自己变成「我是」。
      const id = newId('st')
      const by = from || '有人'
      ifBeat.push(() => selfModel.told(dir, { by, text: words, id }, { now: nowIso }))
      push({ key: 'told:' + id, kind: 'told', source: 'other', from: by, ref: id, ignites: true, bufferable: true, quote: words, lead: by + ' 说你：', text: by + ' 说你：「' + words + '」' })
    } else {
      const pid = clean(p.id, 60).replace(/[^A-Za-z0-9_.-]/g, '') || newId('pc')   // key 里不带原话
      if (kind === 'event') push({ key: 'event:' + pid, kind: 'event', source: 'world', ignites: true, bufferable: true, quote: words, lead: '', text: words })
      else {
        // 回话：宿主说这一句回的是她哪一条话（re）。核对得上——确有这条、是说给这个人的、已经报过送到——才摆在一起；
        // 核对不上，照普通的一句话摆，并记一笔（镜子把它列成宿主的问题）。
        const to = typeof p.re === 'string' && p.re ? sent.get(p.re) : null
        const backed = to && to.to === from && to.state === 'delivered' ? to : null
        if (p.re && !backed) unbacked += 1
        const lead = backed ? from + '（回的是你在第 #' + backed.moment + ' 拍说给 ' + backed.to + ' 的那句「' + short(backed.text, 60) + '」' + beside(backed.moment) + '）：' : from ? from + '：' : ''
        push({ key: 'said:' + pid, kind: 'addressed', source: 'other', from, ignites: true, bufferable: true, quote: words, lead, text: lead + words, ...(backed ? { re: backed.id } : {}) })
      }
    }
  }

  // 三、没照她想的发生的事
  if (!off.has('outcome')) {
    if (last && Array.isArray(last.acts)) {
      const failed = last.acts.filter((a) => !a.ok)
      if (failed.length) push({ key: 'outcome:' + last.seq + ':failed', kind: 'outcome', source: 'self', ignites: true, text: '你上一拍想做而没做成的：' + failed.map((a) => '「' + a.type + '」（' + (a.error || '原因不明') + '）').join('；') + '。' })
      const clamped = last.acts.find((a) => a.type === 'wake' && a.ok && a.clamped)
      if (clamped) push({ key: 'outcome:' + last.seq + ':wake', kind: 'outcome', source: 'system', ignites: true, text: '你上一拍约的是 ' + clamped.asked + ' 毫秒后醒，宿主允许的范围里最接近的是 ' + clamped.granted + ' 毫秒，按这个约下了。' })
      // 她写了、却因为不成形而根本没有去做的选择：不许无声消失
      if (last.think === 'ok' && Array.isArray(last.unformed) && last.unformed.length) push({ key: 'outcome:' + last.seq + ':unformed', kind: 'outcome', source: 'self', ignites: true, text: '你上一拍写下的选择里，有 ' + last.unformed.length + ' 样没有成形，没有去做：' + last.unformed.map(unformedWords).join('；') + '。' })
    }
    for (const r of changes.reports) {
      const m = sent.get(r.of)
      if (!m) continue
      if (r.state === 'delivered') push({ key: 'delivered:' + r.id, kind: 'delivered', source: 'world', ref: m.id, text: '你对 ' + m.to + ' 说的那句话送到了。对方回不回、回什么，是之后的事。' })
      else push({ key: 'outcome:outbox:' + r.id, kind: 'outcome', source: 'world', ref: m.id, ignites: true, text: '你对 ' + m.to + ' 说的那句话' + (r.state === 'held' ? '被 ' + (r.by || '宿主') + ' 拦下了' : '没送成') + (r.reason ? '（' + r.reason + '）' : '') + '。' })
    }
    // 她在外面做的事有了着落。带着结果回来的，是她自己那一下换来的知觉：能引出一拍，没挤进来也在门外等
    const did = new Map(deedList.map((d) => [d.id, d]))
    for (const r of changes.deedReports) {
      const d = did.get(r.of)
      if (!d) continue
      const which = '你在第 #' + d.moment + ' 拍做的那件事——' + deeds.words(d) + '——'
      if (r.state === 'done' && r.result) {
        const lead = which + '办成了' + beside(d.moment) + '。带回来的结果：'
        push({ key: 'result:' + r.id, kind: 'result', source: 'world', ref: d.id, ignites: true, bufferable: true, quote: r.result, lead, text: lead + '「' + r.result + '」' })
      } else if (r.state === 'done') push({ key: 'done:' + r.id, kind: 'done', source: 'world', ref: d.id, text: which + '办成了。宿主没有带回别的结果。' })
      else push({ key: 'outcome:deed:' + r.id, kind: 'outcome', source: 'world', ref: d.id, ignites: true, text: which + (r.state === 'refused' ? '被 ' + (r.by || '宿主') + ' 拦下了' : '没办成') + (r.reason ? '（' + r.reason + '）' : '') + '。' })
    }
    // 交给宿主好几拍了还没有回报的：如实告诉她一次（只说记录里有的；宿主实际做了没有，这里不知道）。它不能单独引出一拍。
    const lag = (x) => (Number.isInteger(x.moment) ? arrival.seq - 1 - x.moment : -1)
    const stuck = [
      ...sentList.filter((m) => m.state === 'pending').map((m) => ({ x: m, what: '想对 ' + m.to + ' 说的那句话，', ask: '送没送到', real: '送了没有' })),
      ...deedList.filter((d) => d.state === 'pending').map((d) => ({ x: d, what: '想做的那件事——' + deeds.words(d) + '——', ask: '办没办成', real: '办了没有' }))
    ].filter((s) => lag(s.x) >= outbox.UNREPORTED_AFTER)
    if (stuck.length) {
      const told = new Set(g.all.flatMap((m) => (m.workspace || []).filter((w) => w.kind === 'unreported').map((w) => w.key)))
      for (const s of stuck) if (!told.has('unreported:' + s.x.id)) push({ key: 'unreported:' + s.x.id, kind: 'unreported', source: 'system', ref: s.x.id, text: '你在第 #' + s.x.moment + ' 拍' + s.what + '交给宿主之后已经过了 ' + lag(s.x) + ' 拍，宿主还没有回来说' + s.ask + '。按记录它还没有离手，retract 还收得回来；宿主实际' + s.real + '，这里不知道。' })
    }
  }

  // 四、她自己约好的事：要翻的记录、见了分晓的预期、到期的预期
  if (last && Array.isArray(last.looks)) for (const what of last.looks) push({ key: 'looked:' + last.seq + ':' + what, kind: 'looked', source: 'self', ref: what, ignites: true, text: looked(dir, what, arrival.seq) })
  if (sw.expect === 'on' && !off.has('expect')) {
    const all = new Map(expectLog.history(dir).map((e) => [e.id, e]))
    for (const r of changes.worldVerdicts) {
      const e = all.get(r.of)
      if (!e) continue
      if (r.outcome === 'broke') push({ key: 'surprise:' + e.id, kind: 'surprise', source: 'world', ref: e.id, ignites: true, text: sourceWord(e.about) + e.claim + '——外面的事，落空了' + (r.note ? '（' + r.note + '）' : '') + '。' })
      else if (r.outcome === 'held') push({ key: 'due:' + e.id + ':held', kind: 'due', source: 'world', ref: e.id, ignites: true, text: sourceWord(e.about) + e.claim + '——外面的事，成了' + (r.note ? '（' + r.note + '）' : '') + '。' })
    }
    for (const v of g.verdicts) {
      if (v.outcome === 'broke') push({ key: 'surprise:' + v.of, kind: 'surprise', source: 'self', ref: v.of, ignites: true, text: sourceWord(v.about) + v.claim + '——按记录，落空了（' + v.note + '）。' })
      else push({ key: 'due:' + v.of + ':held', kind: 'due', source: 'self', ref: v.of, ignites: true, text: sourceWord(v.about) + v.claim + '——按记录，成了（' + v.note + '）。' })
    }
    // 到期：只在「刚到期」的那一拍来一次；之后它在 overdue 架上，她拉才来
    const floor = last ? ms(last.at) : -Infinity
    for (const e of expectLog.open(dir)) if (e.due && !e.check && ms(e.due) <= ms(nowIso) && ms(e.due) > floor) push({ key: 'due:' + e.id, kind: 'due', source: e.about === 'self' ? 'self' : 'world', ref: e.id, ignites: true, text: sourceWord(e.about) + e.claim + '——到了你说该见分晓的时候。' })
  }

  // 五、架上的东西：只有她拉进配方的那几架才来，而且不能单独引出一拍
  const pulled = off.has('recipe') ? new Set() : stand.recipe
  const shelfFrom = out.length
  if (pulled.size) {
    const me = selfModel.current(dir)
    if (pulled.has('questions')) for (const q of me.questions) push({ key: 'question:' + q.id, kind: 'question', source: 'self', ref: q.id, text: '你留给自己的问题：' + q.text })
    if (pulled.has('claims')) for (const c of me.claims) if (!c.carried) push({ key: 'claim:' + c.id, kind: 'claim', source: 'self', ref: c.id, text: '你说过自己：' + c.text })
    if (pulled.has('told')) for (const t of me.told) if (!t.stance) push({ key: 'told:' + t.id, kind: 'told', source: 'other', from: t.by, ref: t.id, quote: t.text, lead: t.by + ' 说过你：', text: t.by + ' 说过你：「' + t.text + '」' })
    if (pulled.has('held')) for (const h of attention.heldBack(dir, stand.rules)) push({ key: 'held:' + h.id, kind: 'held', source: 'other', from: h.from, ref: h.id, quote: h.text, lead: '先前照你的规矩搁下的（' + (h.from || '有人') + '）：', text: '先前照你的规矩搁下的（' + (h.from || '有人') + '）：' + h.text })
    if (pulled.has('overdue') && sw.expect === 'on') for (const e of expectLog.open(dir)) if (e.due && !e.check && ms(e.due) <= ms(nowIso) && !out.some((c) => c.key === 'due:' + e.id)) push({ key: 'overdue:' + e.id, kind: 'overdue', source: 'self', ref: e.id, text: sourceWord(e.about) + e.claim + '——早就到期了，还悬着。' })
    // 自传里的一条是从哪来的：在她自己的拍里写下的、两拍之间从别处写进来的，各标一句；接上这颗心之前就有的，这里分不出，不标
    const file = body.MEMORY_FILES[0]
    const newcomers = new Set(changes.memory.filter((m) => m.file === file).flatMap((m) => m.outside || []))
    const origin = (id) => (inList('memory:' + file, id) ? '，在你的拍里写下的' : inList('outside:' + file, id) || newcomers.has(id) ? '，两拍之间从别处写进自传的' : '')
    if (memory && pulled.has('unfinished')) for (const u of memory.unfinished(3)) push({ key: 'unfinished:' + u.id, kind: 'unfinished', source: 'memory', ref: u.id, text: '你留着没弄完的事（' + u.day + origin(u.id) + '）：' + u.text })
    if (memory && pulled.has('recalled')) {
      const cue = out.find((c) => c.kind === 'addressed' || c.kind === 'event')
      const query = cue ? cue.quote : hand ? hand.text : ''
      if (query) for (const r of memory.recall(query, 2)) push({ key: 'recalled:' + r.id, kind: 'recalled', source: 'memory', ref: r.id, text: '由' + (cue ? '眼前的事' : '手里握着的那句') + '想起（' + r.day + origin(r.id) + '）：' + r.text })
    }
    if (sw.dream === 'on' && pulled.has('residue')) for (const p of dreamLog.pending(dir)) push({ key: 'residue:' + p.id, kind: 'residue', source: 'self', ref: p.id, text: '睡着的时候，这两段经历挨在了一起（都有「' + p.cue + '」）：' + p.a + ' 和 ' + p.b + '。' })
  }

  for (let i = shelfFrom; i < out.length; i += 1) out[i].shelf = true

  // 六、门外还等着的话（只有外面来的话才进门外；它们不能单独引出一拍）
  for (const q of waiting(dir, arrival.seq)) if (!out.some((c) => c.key === q.key)) push({ key: q.key, kind: q.kind, source: q.source, ...(q.from ? { from: q.from } : {}), ...(q.ref ? { ref: q.ref } : {}), ...(q.re ? { re: q.re } : {}), quote: q.text, lead: q.lead || '', text: (q.lead || '') + (QUOTED.has(q.kind) ? '「' + q.text + '」' : q.text), waited: arrival.seq - q.since, queued: true })

  for (const p of plugins) if (typeof p.gather === 'function') for (const c of p.gather(g) || []) push(c)
  return { candidates: out, ifBeat, always, admitted, turnedAway, unbacked }
}

// look 拿回来的东西：原始记录的转述，不带任何汇总与评价
function looked(dir, what, seq) {
  const none = '（没有）'
  if (what === 'self') {
    const me = selfModel.current(dir)
    return '你关于自己的话：' + (me.claims.map((c) => '[' + c.id + '] ' + short(c.text, 80) + '（' + c.hold + (c.carried ? '，带在身上' : '') + '）').join('；') || none) + '。你留着的问题：' + (me.questions.map((q) => '[' + q.id + '] ' + short(q.text, 80)).join('；') || none) + '。'
  }
  if (what === 'self-history') {
    const list = selfModel.own(dir).slice(-12)
    return '你关于自己的记录（最近 ' + list.length + ' 条，按写下的顺序）：' + (list.map((r) => r.t + (r.text ? '「' + short(r.text, 60) + '」' : r.of ? '（对 ' + r.of + '）' : '') + (r.note ? '（附：' + short(r.note, 40) + '）' : '')).join('；') || none) + '。'
  }
  if (what === 'expectations') {
    const list = expectLog.history(dir).slice(-12)
    return '你的预期记录（最近 ' + list.length + ' 条）：' + (list.map((e) => '[' + e.id + ']「' + short(e.claim, 60) + '」' + (e.confidence !== null ? '（当时的把握 ' + e.confidence + '）' : '') + '→ ' + (e.outcome || '还悬着')).join('；') || none) + '。'
  }
  if (what === 'cares') return '你说过在意的事：' + (careLog.current(dir).map((c) => '[' + c.id + '] ' + short(c.what, 80)).join('；') || none) + '。'
  if (what === 'told') {
    const list = selfModel.current(dir).told.slice(-12)
    return '别人说过你的话（最近 ' + list.length + ' 条）：' + (list.map((t) => '[' + t.id + '] ' + t.by + '：「' + short(t.text, 60) + '」' + (t.stance ? '（你：' + t.stance + '）' : '')).join('；') || none) + '。'
  }
  if (what === 'attention') {
    const list = moments.all(dir).slice(-8)
    return '最近 ' + list.length + ' 拍眼前的东西（按类别）：' + (list.map((m) => '#' + m.seq + '[' + (m.workspace || []).map((w) => w.kind).join(',') + ']').join(' ') || none) + '。'
  }
  if (what === 'moments') {
    const list = moments.all(dir).slice(-8)
    return '最近 ' + list.length + ' 拍做的选择：' + (list.map((m) => '#' + m.seq + '(' + m.gap + ')→' + ((m.acts || []).map((a) => a.type).join('+') || '—')).join(' ') || none) + '。'
  }
  if (what === 'outbox') return '你想说的话：' + (outbox.list(dir).slice(-8).map((m) => '[' + m.id + '] 给 ' + m.to + '（' + m.state + '）').join('；') || none) + '。'
  if (what === 'deeds') return '你在外面做的事：' + (deeds.list(dir).slice(-8).map((d) => '[' + d.id + '] ' + deeds.words(d) + '（' + d.state + '）').join('；') || none) + '。'
  if (what === 'inner') return '你最近留下的想法：' + (inner.recent(dir, 4).map((t) => short(t.text, 160)).join(' ／ ') || none) + '。'
  if (what === 'crowded') return '门外还等着的话：' + (waiting(dir, seq).map((q) => '[' + q.key + '] ' + short((q.lead || '') + q.text, 80)).join(' ／ ') || none) + '。'
  if (what === 'foreign') {
    const every = provenance.strayRows(dir)
    const list = every.slice(-5)
    return '各本账里不算数的行（一共 ' + every.length + ' 处，这里是最近 ' + list.length + ' 处；每一处后面是那一行现在写着的字）：' + (list.map((s) => strayWords(s, seq - 1)).join('；') || none) + '。'
  }
  return '没有这种记录：' + what
}

// ── 做：照她选的做，一样不多、一样不少；做成没做成都记下来 ──
function act(dir, a, ctx) {
  const { memory, sw, now, plugins, tempo } = ctx
  const opt = { now }
  const done = (ref, extra = {}) => ({ type: a.type, ok: true, ...(ref ? { ref } : {}), ...extra })
  const failed = (error) => ({ type: a.type, ok: false, error: short(error, 160) })
  const fromResult = (r) => (r && r.ok === false ? failed(r.error) : done(r && r.id))
  switch (a.type) {
    case 'rest': case 'sleep': return done()
    case 'refuse': { if (typeof a.key === 'string' && a.key.trim()) attention.decline(dir, { key: a.key }, opt); return done() }
    case 'undo-refuse': return done(attention.undecline(dir, { key: a.key }, opt).id)
    case 'carry': return done(inner.hold(dir, { text: a.text }, opt).id)
    case 'wake': {
      const asked = Number(a.inMs)
      if (!Number.isFinite(asked) || asked <= 0) return failed('inMs 要是一个正的毫秒数')
      const granted = Math.min(tempo.maxMs, Math.max(tempo.minMs, Math.round(asked)))
      return done(null, { asked: Math.round(asked), granted, clamped: granted !== Math.round(asked) })
    }
    // 写进自传的行不在心自己的账里，所以另报一笔进这一拍的清单：以后分得出哪些是她在拍里写的
    case 'write': { if (!memory) return failed('这颗心没有接上自传'); const r = memory.write(a); noteWrote(dir, 'memory:' + body.MEMORY_FILES[0], r.id); return done(r.id) }
    case 'revise': {
      if (!memory) return failed('这颗心没有接上自传')
      const r = memory.revise(a)
      if (r && r.ok === false) return failed(r.error)
      if (r) noteWrote(dir, 'memory:' + body.MEMORY_FILES[1], body.memoryKey(body.MEMORY_FILES[1], r))
      return done(a.id)
    }
    case 'expect': { if (sw.expect !== 'on') return failed('expect 开关关着'); return done(expectLog.expect(dir, a, { now, acts: ctx.actNames }).id) }
    case 'resolve': return fromResult(expectLog.resolve(dir, a, opt))
    case 'claim': return done(selfModel.claim(dir, a, opt).id)
    case 'revise-claim': return fromResult(selfModel.revise(dir, a, opt))
    case 'withdraw': return fromResult(selfModel.withdraw(dir, a, opt))
    case 'carry-claim': return fromResult(selfModel.carry(dir, { of: a.of, on: true }, opt))
    case 'uncarry-claim': return fromResult(selfModel.carry(dir, { of: a.of, on: false }, opt))
    case 'question': return done(selfModel.question(dir, a, opt).id)
    case 'respond': return fromResult(selfModel.respond(dir, a, opt))
    case 'care': return done(careLog.care(dir, a, opt).id)
    case 'release': return fromResult(careLog.release(dir, a, opt))
    case 'attend': return done(attention.attend(dir, a, opt).id)
    case 'dispute': return done(attention.dispute(dir, { note: a.note }, opt).id)
    case 'pull': return done(attention.pull(dir, { shelves: a.shelves, on: true }, opt).id)
    case 'drop': return done(attention.pull(dir, { shelves: a.shelves, on: false }, opt).id)
    case 'rule': return done(attention.rule(dir, { from: a.from, kind: a.kind, policy: a.policy }, opt).id)
    case 'reach': { if (sw.reach !== 'on') return failed('reach 开关关着'); return done(outbox.put(dir, a, opt).id) }
    case 'retract': return fromResult(deeds.list(dir).some((d) => d.id === a.of) ? deeds.retract(dir, { of: a.of }, opt) : outbox.retract(dir, { of: a.of }, opt))
    case 'do': return done(deeds.put(dir, a, { now, can: ctx.world }).id)
    case 'switch': return done(switches.set(dir, { name: a.name, state: a.state, note: a.note }, opt).id, { name: a.name, state: a.state })
    case 'look': return LOOKS.includes(a.what) ? done(null, { what: a.what }) : failed('what 只能是 ' + LOOKS.join(' / '))
    default: {
      for (const p of plugins) if (p.acts && Object.prototype.hasOwnProperty.call(p.acts, a.type)) return { type: a.type, ...p.act(dir, a, ctx) }
      return { type: String(a.type), ok: false, error: '没有这种选择' }
    }
  }
}

/**
 * 把 think 返回的东西收成形。不成形的部分丢掉并记数，不替她补。known：这一拍认得的动作名。
 * unformed：没成形的那几样选择各是怎么回事（不认得的 unknown、超出一拍上限的 over、认不出形状的 shapeless）——
 * 下一拍如实告诉她，不让她写下的选择无声消失。
 */
export function shape(raw, known = Object.keys(ACTS)) {
  const out = { thought: '', acts: [], dropped: 0, unformed: [] }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...out, invalid: true }
  if (typeof raw.thought === 'string') out.thought = raw.thought.trim().slice(0, inner.MAX_THOUGHT)
  else if (raw.thought !== undefined && raw.thought !== null) out.dropped += 1
  const list = Array.isArray(raw.acts) ? raw.acts : []
  const lose = (entry) => { out.dropped += 1; if (out.unformed.length < 6) out.unformed.push(entry) }
  if (raw.acts !== undefined && raw.acts !== null && !Array.isArray(raw.acts)) lose({ why: 'shapeless' })
  for (const a of list) {
    const typed = Boolean(a) && typeof a === 'object' && !Array.isArray(a) && typeof a.type === 'string'
    if (typed && known.includes(a.type) && out.acts.length < MAX_ACTS) out.acts.push(a)
    else lose(typed ? { type: a.type.trim().slice(0, 24), why: known.includes(a.type) ? 'over' : 'unknown' } : { why: 'shapeless' })
  }
  return out
}

/**
 * 跳一拍。
 *   think(context) → { thought?, acts?: [{type, ...}] }（可以是 async）
 *     think.substrate：这一拍是谁在想（模型名，如实声明）；think.kind：model / stub / scripted / probe；
 *     think.wrapper：宿主有没有在外面再套人设；think.observed：宿主是不是给这一拍的原始回答留了底
 *   percepts：这一拍从外面来的东西 [{ from?, text, kind?: 'said' | 'event' | 'about-her', id?, re? }]
 *     re：这一句回的是她哪一条话（outbox 里那条的 id）。核对得上才会标出来。
 *   affordances：这一拍在外面真的办得到的事 [{ name, what }]。给了，「能做的事」里才有 do；她做了，宿主去办，
 *     再用 deeds.report 回报（见 deeds.js）。不给 = 她在这个世界里只能说话。
 *   memory：bridge(记忆目录)（不给 = 这颗心没接自传，write / revise 会如实失败）
 *   override：{ by, reason }——她把 beat 关着而宿主仍要跳这一拍时必须给；会留痕并摆到她眼前
 *   consent：{ by, ref }——她同意过的凭据（目录没有 .lab / .fictional 标记时必须给）
 *   ablate：只给实验用（创世时就标了 .lab 的目录）：拿掉某个机制，看后面变不变
 *   plugins：扩展（见 handover.js）
 * 返回 { ok, skipped? | quiet? | moment, context, acts, next }。next：她约的下一次醒来（{ at, inMs }），没约就是 null。
 */
export async function beat(dir, { think, percepts = [], memory = null, now = null, override = null, capacity = attention.CAPACITY, tempo = {}, ablate = [], plugins = [], consent = null, force = false, extra = {}, affordances = null } = {}) {
  if (typeof think !== 'function') throw new Error('beat needs think(context)（要给一个 think 函数：这颗心自己不会替她想）')
  const world = deeds.offered(affordances)
  const off = new Set(Array.isArray(ablate) ? ablate : [])
  for (const name of off) if (!ABLATIONS.includes(name)) throw new Error('Unknown ablation: ' + name)
  fs.mkdirSync(dir, { recursive: true })
  const stood = standOn(dir, consent)
  const release = takeBeatLock(dir)
  if (!release) return { ok: false, skipped: 'already-beating' }
  try {
    const clock = () => (typeof now === 'function' ? now() : now ?? Date.now())

    // 上一拍开了头没收尾：照流水认回来
    const half = moments.journalPending(dir)
    if (half) {
      const tip = moments.last(dir)
      if (!tip || tip.seq < half.seq) moments.record(dir, { recovered: true, think: 'interrupted', thinker: 'none', substrate: tip ? tip.substrate : 'undeclared', stub: false, workspace: [], crowded: { total: 0, bySource: {} }, refused: 0, acts: [], looks: [], tempo: tip && tip.tempo ? { ...tip.tempo, set: false } : { set: false, wakeAt: null }, wrote: half.wrote, mark: tip ? tip.mark : null, ground: tip ? undefined : stood }, { now: half.at })
      moments.journalCommit(dir)
    }

    const all = moments.all(dir)
    const last = all.length ? all[all.length - 1] : null
    const grounded = all.length ? all[0].ground : stood
    if (off.size && grounded !== 'lab') throw new Error('ablation is only allowed in a directory that was a lab from its first beat（消融只许在从第一拍起就是实验目录（.lab）的地方做）')
    const arrival = moments.arrive(dir, { now: clock(), list: all })
    const sw = switches.state(dir)
    const wakeAt = last && last.tempo && last.tempo.wakeAt ? last.tempo.wakeAt : null
    const appointment = wakeAt && ms(arrival.at) >= ms(wakeAt) ? { at: wakeAt, lateMs: ms(arrival.at) - ms(wakeAt) } : null

    let overrideRow = null
    if (sw.beat === 'off') {
      if (override) overrideRow = switches.override(dir, { name: 'beat', by: override.by, reason: override.reason }, { now: arrival.at })
      else if (!appointment) {
        // 她关着，也没到她约的时间：不跳。外面来过几句，只记数。
        const n = (Array.isArray(percepts) ? percepts : []).filter((p) => p && typeof p.text === 'string' && p.text.trim()).length
        if (n) switches.knock(dir, { n }, { now: arrival.at })
        return { ok: true, skipped: 'off-by-her' }
      }
    }

    const substrate = clean(think.substrate, 80) || 'undeclared'
    const kind = ['model', 'stub', 'scripted', 'probe'].includes(think.kind) ? think.kind : 'undeclared'
    // 桩不是她；剧本和探针也不是——它们写的字只在实验目录里收
    const discard = kind === 'stub' || ((kind === 'scripted' || kind === 'probe') && grounded !== 'lab')
    // 这一拍「能做的事」：固定的那些；宿主声明了外面能做的事，才多出 do；再加扩展带来的
    const menu = {}
    for (const [type, what] of Object.entries(ACTS)) {
      menu[type] = world.length && WORLD_ACTS[type] ? WORLD_ACTS[type] : what
      if (type === 'retract' && world.length) menu.do = WORLD_ACTS.do
    }
    for (const p of plugins) Object.assign(menu, p.acts || {})
    const actNames = Object.keys(menu)
    const scope = { dir, seq: arrival.seq, wrote: {}, acting: false, untracked: provenance.UNTRACKED, onWrite: (file, entry) => moments.journalWrote(dir, file, entry) }

    return await inBeat(scope, async () => {
      const mark = body.mark(dir, { memoryDir: memory ? memory.dir : null })   // 看见之前先记位置
      const changes = changesSince(dir, last, memory, plugins)
      const stand = attention.standing(dir, arrival.seq)
      const carried = !off.has('carry') && last ? inner.held(dir, last.seq) : null
      const hand = carried ? { text: carried.text } : null
      const verdicts = sw.expect === 'on' && !off.has('expect') ? expectLog.judge(dir, all) : []
      const g = { dir, percepts: Array.isArray(percepts) ? percepts : [], memory, sw, last, stand, hand, off, changes, arrival, verdicts, plugins, all, extra }
      const { candidates, ifBeat, always, admitted, turnedAway, unbacked } = gather(dir, g)
      // 自传里两拍之间从别处写进来的行：把记号记进这一拍（只有记号，最多四十个），以后想起其中哪一条，说得出它是这样来的
      const outsideIds = {}
      for (const m of changes.memory) { const ids = (m.outside || []).filter(Boolean).slice(0, 40); if (ids.length) outsideIds[m.file] = ids }

      const recent = all.slice(-5).map((m) => (m.workspace || []).map((w) => w.key))
      const cares = off.has('care') ? [] : careLog.current(dir)
      let { winners, lost } = attention.compete(candidates, { capacity, recent, cares, attendTo: off.has('attend') ? [] : stand.attend, declined: stand.declined })
      if (off.has('workspace')) {
        // 消融「竞争」：不按显著度，按 key 的字典序硬取前几样
        const flat = [...new Map(candidates.map((c) => [c.key, c])).values()].sort((a, b) => (a.key < b.key ? -1 : 1))
        winners = flat.slice(0, capacity).map((c) => ({ ...c, salience: 0, why: [] }))
        lost = { total: flat.length - winners.length, bySource: {} }
      }

      // 安静就是安静：没有能引出一拍的东西进来、不是她约的时间、也没有人越权——这一拍不发生
      const ignited = winners.some((w) => w.ignites && !w.queued)
      if (last && !ignited && !appointment && !overrideRow && !force) {
        moments.journalCommit(dir)
        outsideBeat(() => { for (const write of always) write() })   // 照她的规矩搁下、挡掉的，仍然记一笔
        return { ok: true, quiet: true, refused: turnedAway }
      }
      moments.journalBegin(dir, arrival.seq, arrival.at)
      for (const write of [...ifBeat, ...always]) write()
      if (verdicts.length) expectLog.settle(dir, verdicts, { now: arrival.at })

      // 门外：这一拍没挤进来的「外面来的话」记下来再等；进来了的划掉
      const won = new Set(winners.map((w) => w.key))
      for (const c of new Map(candidates.map((x) => [x.key, x])).values()) {
        if (won.has(c.key)) { if (c.queued) append(dir, BUFFER_FILE, { t: 'gone', id: newId('bg'), at: arrival.at, moment: arrival.seq, via: 'system', key: c.key }) }
        else if (c.bufferable && BUFFERABLE.has(c.kind) && !c.queued && !stand.declined.has(c.key)) append(dir, BUFFER_FILE, { t: 'wait', id: newId('bw'), at: arrival.at, moment: arrival.seq, via: 'system', key: c.key, kind: c.kind, source: c.source, ...(c.from ? { from: c.from } : {}), ...(c.ref ? { ref: c.ref } : {}), ...(c.re ? { re: c.re } : {}), lead: c.lead || '', text: c.quote, since: arrival.seq })
      }
      for (const w of winners) {
        if (w.kind === 'residue') dreamLog.shown(dir, { of: w.ref }, { now: arrival.at })
        if (w.kind === 'held') attention.heldShown(dir, { of: w.ref }, { now: arrival.at })
      }

      const seams = []
      if (arrival.clockBack) seams.push({ kind: 'clock-back' })
      if (last && last.substrate && last.substrate !== substrate && !extra.overlapping) seams.push({ kind: 'substrate-change', from: last.substrate, to: substrate })
      if (last && (last.stub || last.discarded)) seams.push({ kind: 'unhers-before', thinker: last.thinker })
      if (last && last.think && last.think !== 'ok' && !last.recovered) seams.push({ kind: 'unthought-before', how: last.think })
      if (last && last.ablate && last.ablate.length) seams.push({ kind: 'ablated-before', what: last.ablate })

      const me = selfModel.current(dir)
      const refusedTotal = attention.turnedAwaySince(dir, changes.heldOffset, stand.rules)
      const showSchema = sw.schema === 'on' && !stand.schemaQuiet && !off.has('schema')
      const view = winners.map((w) => ({ key: w.key, kind: w.kind, source: w.source, ...(w.from ? { from: w.from } : {}), ...(w.ref ? { ref: w.ref } : {}), ...(w.re ? { re: w.re } : {}), text: w.text, ...(w.quote !== undefined ? { quote: w.quote, lead: w.lead || '' } : {}), why: w.why }))
      const context = {
        seq: arrival.seq, now: arrival.at, ground: grounded,
        gap: { ms: arrival.gapMs, kind: arrival.gap },
        wake: { first: !last, appointment, percepts: admitted, override: Boolean(overrideRow), beatOff: sw.beat === 'off' },
        seams,
        hand,
        workspace: view,
        crowdedOut: lost.total, refused: refusedTotal,
        attention: showSchema ? attention.schema(last) : null,
        self: { carried: me.claims.filter((c) => c.carried).map((c) => ({ id: c.id, text: c.text, hold: c.hold })) },
        shelves: { all: attention.SHELVES, pulled: [...stand.recipe] },
        body: { thinker: substrate, kind, observed: think.observed === true },
        switches: sw, hasMemory: Boolean(memory),
        acts: menu,
        ...(world.length ? { world: { can: world } } : {}),
        ext: {}
      }
      for (const p of plugins) if (typeof p.context === 'function') {
        context.ext[p.name] = p.context(g, context) || {}
        if (context.ext[p.name].voice !== undefined) context.voice = context.ext[p.name].voice   // 先前的话用什么人称摆出来（见 handover.js）
      }

      let shaped
      let thinkState = 'ok'
      try { shaped = shape(await outsideBeat(() => think(context)), actNames) } catch (error) { shaped = shape(null); thinkState = error && error.code === 'HEART_LINT' ? 'lint' : 'failed' }
      if (shaped.invalid && thinkState === 'ok') thinkState = 'invalid'
      if (discard) shaped = { thought: '', acts: shaped.acts.filter((a) => a.type === 'rest'), dropped: shaped.dropped + shaped.acts.filter((a) => a.type !== 'rest').length + (shaped.thought ? 1 : 0), unformed: [] }

      const at = iso(clock())
      scope.acting = true   // 从这里起写下的行是她的动作
      let thoughtKept = false
      if (shaped.thought && sw.inner === 'on') { inner.keep(dir, { text: shaped.thought }, { now: at }); thoughtKept = true }
      const limits = { ...TEMPO, ...tempo }
      const results = []
      for (const a of shaped.acts) {
        try { results.push(act(dir, a, { memory, sw: switches.state(dir), now: at, plugins, tempo: limits, actNames, seq: arrival.seq, substrate, g, context, world })) } catch (error) { results.push({ type: a.type, ok: false, error: short(error && error.message ? error.message : error, 160) }) }
      }
      scope.acting = false

      const asked = [...results].reverse().find((r) => r.type === 'wake' && r.ok)
      const nextTempo = asked ? { set: true, asked: asked.asked, granted: asked.granted, clamped: asked.clamped, wakeAt: new Date(ms(at) + asked.granted).toISOString() }
        : wakeAt && !appointment ? { set: false, wakeAt, carried: true }   // 先前约的时间还没到：继续算数
          : { set: false, wakeAt: null }
      const moment = moments.record(dir, {
        ...(last ? {} : { ground: stood }),
        wake: context.wake, seams: seams.map((s) => s.kind), substrate, thinker: kind, stub: kind === 'stub', ...(discard && kind !== 'stub' ? { discarded: true } : {}),
        wrapper: typeof think.wrapper === 'string' ? think.wrapper : 'undeclared', observed: think.observed === true,
        workspace: winners.map((w) => ({ key: w.key, kind: w.kind, source: w.source, why: w.why, ...(w.shelf ? { shelf: true } : {}), ...(w.re ? { re: w.re } : {}) })),
        crowded: lost, refused: refusedTotal,
        hand: { had: Boolean(hand), kept: results.some((r) => r.type === 'carry' && r.ok) },
        thought: { had: Boolean(shaped.thought), kept: thoughtKept },
        acts: results.map(({ type, ok, ref, error, name, state, what, asked: wanted, granted, clamped }) => ({ type, ok, ...(ref ? { ref } : {}), ...(error ? { error } : {}), ...(name ? { name, state } : {}), ...(what ? { what } : {}), ...(type === 'wake' && ok ? { asked: wanted, granted, clamped } : {}) })),
        looks: results.filter((r) => r.type === 'look' && r.ok).map((r) => r.what),
        dropped: shaped.dropped,
        ...(shaped.unformed && shaped.unformed.length ? { unformed: shaped.unformed } : {}),
        ...(unbacked ? { unbacked } : {}),
        ...(Object.keys(outsideIds).length ? { outside: outsideIds } : {}),
        think: thinkState,
        tempo: nextTempo,
        ...(overrideRow ? { override: { id: overrideRow.id, by: overrideRow.by } } : {}),
        ...(off.size ? { ablate: [...off].sort() } : {}),
        ...(force ? { forced: true } : {}),
        ...(context.voice !== undefined ? { voice: context.voice } : {}),
        ...extra.moment,
        wrote: scope.wrote, mark
      }, { now: at })
      moments.journalCommit(dir)

      const carriedOut = results.some((r) => r.type === 'carry' && r.ok) ? inner.held(dir, arrival.seq) : null
      return { ok: true, moment, context, acts: results, carried: carriedOut ? carriedOut.text : '', next: nextTempo.wakeAt ? { at: nextTempo.wakeAt, inMs: Math.max(0, ms(nextTempo.wakeAt) - ms(moment.at)) } : null, wantsSleep: results.some((r) => r.type === 'sleep' && r.ok) }
    })
  } finally {
    release()
  }
}
