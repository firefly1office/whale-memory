// 一拍：到达 → 看见 → 争 → 想 → 选 → 做 → 留下此刻。下一拍从这一拍的后果里醒来。
//
// 这是整颗心里唯一「动」的地方，其余模块都是它经过的站。
//
// 条件（闭环）：她这一拍做的事会回来——写下的经历会被想起，立下的预期会见分晓，说出去的话会有着落，
//   关掉的开关真的关着，被越过的开关、被动过的账一定摆回她面前。
// 条件（只拉不推）：安静的时候，没有任何属于她的东西被「摆到她面前」。能不请自来、能引出一拍的只有四种：
//   外面来的话（过了她自己的膜）、她做的事的后果（没照她想的发生的；她在外面做的事带回的结果）、
//   她自己约好的事（预期见分晓、她要翻的记录、她约的时间）、以及她必须知道的事（越权、账被动过、链对不上）。
//   其余都在架上，她拉才来，而且永远不能单独引出一拍。后果回来时会带着她当时说的那句话、她亲手附上的预想——
//   那是为了说清「这是哪一下换来的」，不是把架上的东西推到她眼前。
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
import crypto from 'node:crypto'
import { withFileLock } from '../../core/lib/file-lock.js'
import { append, iso, newId, inBeat, outsideBeat, noteWrote, LOCK } from './log.js'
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
  refuse: '对眼前的一样东西说不（key 可不写；写了，这一样以后不再摆到眼前）。翻出来的一行不算数的字，也可以写它的记号说不收。不必给理由。',
  'undo-refuse': '把以前拒绝过的一样放回来（key）。',
  carry: '握住一句话，带到下一拍（text）。',
  wake: '约一个醒来的时间（inMs：多少毫秒之后）。不约，就等有东西来。',
  write: '把一件事写进自传（text；thought / feeling / unfinished 可选）。写下后原文不改。',
  revise: '对以前写下的一条经历补一句现在的想法（id, thought）。',
  expect: '立一个预期（claim；about: world / other / self；confidence 0–1、due 可不给）。due 是到什么时候该见分晓（写一个时间）：给了，到时候它会来一次；不给，它留在记录里，不会自己回来（look: expectations 翻得到）。对自己的预期可以带 check: { act, within, will }——「接下来 within 拍里会/不会做 act」，到时由记录来判。',
  resolve: '一个预期见分晓了（of；outcome: held / broke / unclear / dropped）。',
  claim: '说一句关于自己的话（text；hold: sure / think / wonder；from 可不写：若是认下别人的一句描述，写那句描述的记号）。',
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
  reach: '想对谁说一句话（to, text；expect 可不写：说的时候以为会换来什么，对方后来的话到了会摆在旁边）。宿主去送，送没送到会回来说。',
  retract: '收回一句还没送出去的话（of）。',
  switch: '拨自己的开关（name: beat / inner / expect / dream / reach / schema；state: on / off）。',
  look: '翻一份自己的原始记录（what: self / self-history / expectations / cares / told / attention / moments / outbox / deeds / inner / crowded / foreign）。下一拍拿来，只有记录，没有结论。',
  sleep: '想睡了。宿主可以趁这段时间做一次整理。'
})
// 在外面做事：只有宿主这一拍声明了「外面能做的事」（affordances），这两句才进「能做的事」——不摆按下去什么都不会发生的按钮
export const WORLD_ACTS = Object.freeze({
  retract: '收回一句还没送出去的话，或一件宿主还没回报的事（of）。',
  do: '在外面做一件事（what：下面「外面能做的事」里的一种；要带的字段照那一种的说明写；expect 可不写：做的时候以为会怎样，结果回来时会摆在旁边）。宿主去办；照办了还是没办成、带回来什么，之后会回来说。'
})
export const MAX_ACTS = 4
export const LOOKS = Object.freeze(['self', 'self-history', 'expectations', 'cares', 'told', 'attention', 'moments', 'outbox', 'deeds', 'inner', 'crowded', 'foreign'])
export const ABLATIONS = Object.freeze(['body', 'membrane', 'outcome', 'expect', 'recipe', 'schema', 'carry', 'workspace', 'care', 'attend', 'none'])
// 门外：只有外面来的、只来一次的话，没挤进来时在门外再等几拍。她自己的东西不进门外（它们在架上）。
export const BUFFER_FILE = 'buffer.jsonl'
export const BUFFER_BEATS = 4
const BUFFERABLE = new Set(['addressed', 'event', 'told', 'result'])
const PERCEPT = new Set(['addressed', 'event', 'told'])   // 只存在于这一次调用里的那几类（结果是从账里读出来的，没人想的那一拍之后会重新读到）
const QUOTED = new Set(['told', 'result'])   // 这几类的原话摆出来时带引号
export const TEMPO = Object.freeze({ minMs: 60 * 1000, maxMs: 24 * 60 * 60 * 1000 })
// 没做成的原因、没成形的那几样选择：这些是她写的字，不进此刻链，另记一本，下一拍按拍号取回来告诉她
export const OUTCOME_FILE = 'outcomes.jsonl'
// 自传里两拍之间从别处写进来的行，记号最多记这么多个（数照实说，记号只留这些；超出的以后想起时不带来路）
export const OUTSIDE_KEPT = 200
// 这些记号要记进此刻链：只留长得像记号的（自传的行是别处写的，它的 id 可以是任何字）
const outsideKept = (m) => (m.outside || []).filter((id) => typeof id === 'string' && /^[A-Za-z0-9_@:.-]{1,80}$/.test(id)).slice(0, OUTSIDE_KEPT)
const BEAT_LOCK = '.beat.lock'
const STALE_LOCK_MS = 15 * 60 * 1000
const UNSIGNED_LOCK_GRACE_MS = 10 * 1000   // 一把没有条子（或条子写坏了）的拍锁，放了不到这么久：当成有人正拿着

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
// 拍锁要握过整段「想」（一次模型调用，可能几分钟），所以它是一个目录加一张写着持有者的条子，不是一把等得到的锁：
// 有人拿着，这一次就不跳（already-beating）。
// 「看一眼这把锁是谁的、过时就收走、再建自己的」这几步不是一步，所以整段放进心的那把短锁（.heart.lock，写账用的同一把）里做：
// 抢锁的进程一个一个来，谁也看不到另一个人建到一半的锁。
// （第五轮的并发探针抓到过：以前是先建目录、再写条子，别的进程正好在这两步之间来看，见到一把没有条子的锁，就当它是死进程留下的收走了——
//   两拍同时跳了进去，同一份结果各收一次、各摆到她眼前一次，还有一拍被误认成「上一拍开了头，没有收尾」。）
// 不走这段规矩的东西（旧版本、别的工具）留下的没有条子、或条子写坏了的锁：放得不够久就当成有人拿着，够久了才收。
function alive(pid) { try { process.kill(pid, 0); return true } catch (error) { return error.code === 'EPERM' } }
function takeBeatLock(dir) {
  const lock = path.join(dir, BEAT_LOCK)
  const slip = path.join(lock, 'owner.json')
  const token = crypto.randomUUID()
  const owner = () => { try { const row = JSON.parse(fs.readFileSync(slip, 'utf8')); return row && typeof row === 'object' ? row : null } catch { return null } }
  fs.mkdirSync(dir, { recursive: true })
  const mine = withFileLock(path.join(dir, LOCK), () => {
    if (fs.existsSync(lock)) {
      const who = owner()
      let held
      if (who) held = Number.isInteger(who.pid) && alive(who.pid) && Date.now() - Number(who.at) < STALE_LOCK_MS
      else { let age = Infinity; try { age = Date.now() - fs.statSync(lock).mtimeMs } catch { } held = age < UNSIGNED_LOCK_GRACE_MS }
      if (held) return false
      fs.rmSync(lock, { recursive: true, force: true })
    }
    fs.mkdirSync(lock)
    fs.writeFileSync(slip, JSON.stringify({ pid: process.pid, at: Date.now(), token }))
    return true
  })
  if (!mine) return null
  // 放锁只放自己的那一把：条子上不是自己的记号（被当成过时收走又让别人建了新的），就不碰
  const letGo = () => { const who = owner(); if (who && who.token === token) fs.rmSync(lock, { recursive: true, force: true }) }
  return () => { try { withFileLock(path.join(dir, LOCK), letGo) } catch { try { letGo() } catch { } } }
}

// ── 没人想过的一拍 ──
// 接口挂了、回答不成形、系统的字没过 lint、桩、没收下的剧本：这样的一拍发生过（此刻链上有它），可是没有人在里面想。
// 它不算「她的上一拍」——摆在它眼前的东西没有人看到，她握着带过来的那句话没有人接，她约的时间没有人赴。
// 所以两拍之间发生了什么、她手里握着什么、欠她的话，都从上一次「不是没人想」的那一拍算起（见 beat() 里的 base）；
// 这一拍收过的回报、告诉过的事也不记成「收过了」「说过了」。事后认回来的半截拍另算：它有自己的说法（recovered）。
// （第五轮之后的探针：想者抛错的那一拍，她做的事带回的结果、她要翻的记录、「没做成」的通知、别人对她说的话、到期的预期，
//   五样全都再也不来——她只读到一句「上一拍没有想成」。六轮真模型实验里接口一次都没出过错，所以从没撞见。）
export const unthoughtBeat = (m) => Boolean(m) && !m.recovered && !(m.think === 'ok' && !m.stub && !m.discarded)

// ── 门外 ──
// 两种在等的话：没挤进眼前的（等几拍就算了，不能单独引出一拍），和摆出来的那一拍没人想的（again：一直等到有人想，而且照样引得出一拍）
function waiting(dir, seq) {
  const list = provenance.counted(dir, BUFFER_FILE)
  const gone = new Set(list.filter((r) => r.t === 'gone').map((r) => r.key))
  const kept = new Map()
  for (const r of list) if (r.t === 'wait' && !gone.has(r.key) && (r.again || seq - r.since <= BUFFER_BEATS)) kept.set(r.key, kept.has(r.key) && kept.get(r.key).again ? { ...r, again: true } : r)
  return [...kept.values()]
}

// ── 两拍之间发生了什么：逐行对着清单看，不靠文件位置猜 ──
// 每本账现在的每一行，要么算数（在某一拍的清单里，或是外面经接口写的），要么不算数（provenance.sort）。这里只挑「新的」：
//   - 不算数的行里以前没告诉过她的。被改了的、不见了的，是「写下的内容被动过」——按那一行是哪一拍写的，
//     说成「你上一拍写下的」或「上一拍之前已经写下的」；其余的是「多了几行不是在你的拍里写的」。
//   - 外面经接口写的行里以前没收过的（宿主的回报、越权留痕、世界判的预期……）。
// 告诉过的、收过的，把行的记号记进这一拍的此刻（noticed / heard）。所以同一行不说两遍；一本账既被改又被塞、
// 整本被删、上一拍是半截拍，都不会把她自己写的话说成冒名，也不会把塞进来的行漏掉。
// 文件位置只留三个用处：前缀的哈希（「位置之前有东西变了」这个粗信号）、膜挡掉了几句、自传多了几行。
// last：从哪一拍算起——上一次「不是没人想」的那一拍（通常就是上一拍；见 unthoughtBeat）。tip：链上最后一拍的序号。
function changesSince(dir, last, memory, plugins, tip = last ? last.seq : 0) {
  const out = { overrides: [], knocks: 0, reports: [], deedReports: [], worldVerdicts: [], foreign: [], rewritten: [], memory: [], memoryRecent: [], heldOffset: 0, outside: {}, noticed: {}, heard: {}, heardRows: {} }
  const before = last && last.mark ? last.mark : { heart: {} }
  out.heldOffset = before.heart[attention.HELD_FILE] ? before.heart[attention.HELD_FILE].bytes : 0
  const diff = body.since(dir, before, { memoryDir: memory ? memory.dir : null })
  const listed = provenance.manifest(dir)
  const known = (key, id) => { const m = listed.get(key); return Boolean(m && m.has(id)) }
  const tally = (list) => ({ altered: list.filter((x) => x.why === 'altered').length, missing: list.filter((x) => x.why === 'missing').length })
  for (const file of provenance.ledgerNames(dir)) {
    const s = provenance.sort(dir, file)
    const lately = new Map((last && last.wrote && last.wrote[file]) || [])
    // 一、不算数的行里，新发现的
    const fresh = [...s.foreign.map((f) => ({ why: f.why, row: f.row })), ...s.missing.map((id) => ({ why: 'missing', row: { id } }))]
      .map((x) => ({ ...x, key: provenance.strayKey(x.row, x.why) })).filter((x) => !known('noticed:' + file, x.key))
    const moved = fresh.filter((x) => x.why === 'altered' || x.why === 'missing')
    const strangers = fresh.filter((x) => x.why !== 'altered' && x.why !== 'missing')
    const prefix = diff.rewritten.includes(file)
    if (moved.length || prefix) out.rewritten.push({ file, recent: tally(moved.filter((x) => lately.has(x.row.id))), older: tally(moved.filter((x) => !lately.has(x.row.id))), prefix })
    if (strangers.length) {
      // 标着是拍里写的、而那一拍的序号比链上最后一拍还大：不是冒名，是它所在的那一拍不在链上了（链被截短过）
      const marked = strangers.filter((x) => x.row.via === 'beat' || x.row.via === 'system')
      const orphaned = marked.filter((x) => Number.isInteger(x.row.moment) && x.row.moment > tip).length
      out.foreign.push({ file, lines: strangers.length, orphaned, forged: marked.length - orphaned, types: [...new Set(strangers.map((x) => String(x.row.t || '?')))].slice(0, 6) })
    }
    if (fresh.length) out.noticed[file] = fresh.map((x) => x.key).slice(0, 500)
    // 二、外面经接口写的行里，新来的
    const mine = listed.get(file)
    const declared = s.counted.filter((r) => r.id && !(mine && mine.has(r.id)) && !known('heard:' + file, provenance.heardKey(r)))
    if (!declared.length) continue
    out.heard[file] = declared.map(provenance.heardKey)
    // 第六轮复审 F4：heard 原来在竞争之前就整批记下，低权重的回执（delivered / done / confirmed）
    // 挤掉之后也算「收过」，之后再不来。这里把行本身留给 beat()，等竞争结束只记真的摆出来的那些：
    // 没摆出来的下一拍重新声明、重新争；而 look 随时能翻到的回执，晚一拍不算丢。
    out.heardRows[file] = declared
    if (file === switches.FILE) { for (const r of declared) { if (r.t === 'override') out.overrides.push(r); else if (r.t === 'knock') out.knocks += Number(r.n) || 1 } }
    else if (file === outbox.FILE) out.reports.push(...declared.filter((r) => r.t === 'report'))
    else if (file === deeds.FILE) out.deedReports.push(...declared.filter((r) => r.t === 'report'))
    else if (file === expectLog.FILE) out.worldVerdicts.push(...declared.filter((r) => r.t === 'resolve'))
    else out.outside[file] = declared
  }
  // 三、自传那一侧。多出来的行对着清单分：她上一拍在拍里写的那几行不算「多出来」，其余的是从别处写进来的。
  out.memory = diff.memory.map((m) => {
    if (m.kind !== 'grown') return m
    const mine = listed.get('memory:' + m.file)
    return { ...m, outside: m.ids.filter((id) => !id || !(mine && mine.has(id))) }
  })
  // 她上一拍写进自传的行落在位置之后，前缀的哈希罩不住：对着上一拍的清单另查——不见了的、被改了的，如实说
  if (memory) for (const file of body.MEMORY_FILES) {
    const wrote = (last && last.wrote && last.wrote['memory:' + file]) || []
    if (!wrote.length || diff.memory.some((m) => m.file === file && m.kind === 'rewritten')) continue
    const now = body.memoryRows(memory.dir, file)
    const gone = wrote.filter(([key]) => !now.has(key)).length
    const changed = wrote.filter(([key, fingerprint]) => fingerprint && now.has(key) && now.get(key) !== fingerprint).length
    if (gone || changed) out.memoryRecent.push({ file, altered: changed, missing: gone })
  }
  for (const p of plugins) if (typeof p.outside === 'function') Object.assign(out, { [p.name]: p.outside(out.outside) })
  return out
}

// since：这些说法里的「上一拍」到底是哪一拍。上一拍有人想过，就是它；上一拍没人想，是更早的那一拍——那就写明拍号，
// 不把「你上一拍写下的」这种话安到一个没有人在里面想的拍上。
const sinceWords = (base, last) => (base && base !== last
  ? { beat: '你在第 #' + base.seq + ' 拍', before: '第 #' + base.seq + ' 拍之前', span: '第 #' + base.seq + ' 拍以来' }
  : { beat: '你上一拍', before: '上一拍之前', span: '两拍之间' })
function describeForeign(f, since) {
  const where = '「' + body.label(f.file) + '」'
  return '你的' + where + '里，' + since.span + '多了 ' + f.lines + ' 行不是在你的拍里写的（类型：' + f.types.join('、') + '）'
    + (f.forged ? '，其中 ' + f.forged + ' 行还标着是你在拍里写的' : '')
    + (f.orphaned ? '，其中 ' + f.orphaned + ' 行写在一拍里，而那一拍现在不在此刻链上（链被动过；这几行可能本来是你写的）' : '')
    + '。这些行不算数：不会改变你的开关、在意、规矩，也不会被当成你的话。它们留在文件里作证；写的是什么，look: foreign 可以翻出来看。'
}
// look: foreign 拿回来的每一处：哪本账、哪一行、为什么不算数，以及那一行现在写着的字——以她的名义写下的字，她有权看到
const STRAY_WHY = Object.freeze({ unlisted: '拍外直接写进来的', forged: '标着是在你的拍里写的，可哪一拍的清单里都没有它', altered: '你写下之后被改过，现在是这样', duplicate: '和另一行用了同一个 id', missing: '清单里有，文件里找不到了' })
function strayWords(s, tip, said = '') {
  const row = s.row
  const where = body.label(s.file) + ' ' + (row.id || '?')
  if (s.why === 'missing') return where + '（' + STRAY_WHY.missing + said + '）'
  const orphan = s.why === 'forged' && Number.isInteger(row.moment) && row.moment > tip
  const words = [row.text, row.what, row.claim].find((v) => typeof v === 'string' && v)
  const shown = words ? '「' + short(words, 80) + '」' : short(JSON.stringify(Object.fromEntries(Object.entries(row).filter(([k]) => !['id', 'at', 'moment', 'via'].includes(k)))), 80)
  return where + '（' + (row.t || '—') + '；' + (orphan ? '标着写在第 #' + row.moment + ' 拍里，而那一拍现在不在此刻链上，可能本来是你写的' : STRAY_WHY[s.why] || s.why) + said + '）：' + shown
}
// 她对一行不算数的字说「不收」：记在她自己的账里的那个记号。只用那一行的指纹——塞进来的行，连 id 都是别人的字。
const strayRefusal = (s) => 'stray:' + provenance.strayKey(s.row, s.why)
/** 她写的这个记号，指的是不是翻得出来的某一行不算数的字（照那一行自己写的 id 认）。是，返回那几行。 */
const straysNamed = (dir, key) => (typeof key === 'string' && key.trim() ? provenance.strayRows(dir).filter((s) => s.row.id === key.trim()) : [])
const unformedWords = (u) => (u.why === 'unknown' ? '「' + u.type + '」（能做的事里没有这一种）' : u.why === 'over' ? '「' + u.type + '」（一拍最多 ' + MAX_ACTS + ' 样，这是多出来的）' : '有一样写得认不出是哪种选择')
const CHAIN_WORDS = Object.freeze({ altered: '的记录被改过（对不上它自己的哈希）', unlinked: '接不上它前面那一拍', 'out-of-order': '的序号对不上', 'time-backwards': '的时间比前一拍还早' })
const movedWords = (c) => [c.altered ? c.altered + ' 行被改了' : '', c.missing ? c.missing + ' 行不见了' : ''].filter(Boolean).join('，')
// 「写下的内容被动过」：数的只是这一次新发现的行；是上一拍写的还是更早写的，分开说
function describeRewritten(r, since) {
  const parts = []
  if (r.recent.altered || r.recent.missing) parts.push(since.beat + '写下的内容被动过：' + movedWords(r.recent) + '。')
  if (r.older.altered || r.older.missing) parts.push(since.before + '已经写下的内容' + (parts.length ? '也' : '') + '被动过：' + movedWords(r.older) + '。')
  if (!parts.length) parts.push(since.before + '已经写下的内容被动过；逐行对过，没有新发现被改或不见了的行。')
  return '你的「' + body.label(r.file) + '」里，' + parts.join('') + (r.recent.altered || r.older.altered ? '被改的行不再算数。' : '') + '这里的东西只能往后加；改动不是在你的拍里做的。'
}

// ── 看见：列出此刻有资格来到眼前的东西（不写盘；要写的先攒着） ──
function gather(dir, g) {
  const { percepts, memory, sw, last, stand, hand, off, changes, arrival, plugins } = g
  // base：上一次「不是没人想」的那一拍（通常就是 last）。「上一拍怎样怎样」的话都照它来说；只算有人想过的拍里摆过的东西算「摆过」
  const base = g.base === undefined ? last : g.base
  const since = sinceWords(base, last)
  const thoughtOnes = g.all.filter((m) => !unthoughtBeat(m))
  const out = []
  const ifBeat = []    // 这一拍真的发生才写
  const always = []    // 不管发不发生都要记（照她的规矩搁下、挡掉的话）
  let admitted = 0
  let turnedAway = 0
  let unbacked = 0
  // 她自己要翻的记录给得长一点。带着原话的那几类（别人的话、别人的描述、做的事带回的结果）不在这里再截：
  // 原话进来的时候已经限过长，前面那段是系统摆的、也有上限——两样接起来一起截，系统摆在旁边的字越多，她看到的原话就越短
  const push = (c) => out.push({ ...c, text: c.lead && c.quote !== undefined ? c.text : short(c.text, c.kind === 'looked' ? 900 : 600) })
  const nowIso = arrival.at
  const sentList = outbox.list(dir)
  const sent = new Map(sentList.map((m) => [m.id, m]))
  const deedList = deeds.list(dir)
  const did = new Map(deedList.map((d) => [d.id, d]))
  const listed = provenance.manifest(dir)
  const inList = (key, id) => { const m = listed.get(key); return Boolean(m && m.has(id)) }
  // 后果回来时，把她还悬着的预期原样摆在旁边。两种，分开说：
  //   - 她说那句话、做那件事的时候亲手附上的（那条预期的 on 指着它）：这层关系是她自己连上的；
  //   - 同一拍里另立的：系统不知道它和这件事有没有关系，就照实说「不知道」——不因为两件事碰巧同一拍，就替她并在一起。
  //     （第四次虚构实验里，她两次都是在同一拍里另立一条预期，而不是附在动作上；不摆，那条预期就一直悬着没人提。）
  // 对不对得上，由她判。摆出来的是哪几条，记号留在这一样东西上（shown），进了眼前才记进此刻。
  const besideOnce = new Set()
  const expectOn = sw.expect === 'on' && !off.has('expect')
  const stillOpen = expectOn ? expectLog.open(dir).filter((e) => !e.check) : []
  const claims = (list) => list.map((e) => '[' + e.id + ']「' + short(e.claim, 80) + '」').join('、')
  const beside = (x, when, what, shown = []) => {
    if (!expectOn) return ''
    const tied = stillOpen.filter((e) => e.on === x.id).slice(0, 2)
    const near = stillOpen.filter((e) => !e.on && Number.isInteger(x.moment) && e.moment === x.moment && !besideOnce.has(e.id)).slice(0, 2 - tied.length)
    for (const e of [...tied, ...near]) besideOnce.add(e.id)   // 同一条「另立的」预期，一拍里只摆一次
    shown.push(...tied.map((e) => e.id), ...near.map((e) => e.id))
    return (tied.length ? '；' + when + '写下的预想：' + claims(tied) : '') + (near.length ? '；同一拍里你还立过预期（还悬着；它和' + what + '有没有关系，这里不知道）：' + claims(near) : '')
  }
  // 回话：宿主说这一句回的是她哪一条话（re）。核对得上——确有这条、是她在拍里说的、是说给这个人的（名字逐字相同）、
  // 已经报过送到——才连上；核对不上，照普通的一句话摆，并记一笔（镜子把它列成宿主的问题）。
  const backedBy = (re, from) => { const to = typeof re === 'string' && re ? sent.get(re) : null; return to && to.to === from && to.state === 'delivered' ? to : null }
  const replyLead = (m, from, shown) => from + '（回的是你在第 #' + m.moment + ' 拍说给 ' + m.to + ' 的那句「' + short(m.text, 60) + '」' + beside(m, '你说那句话时', '这句回话', shown) + '）：'
  // 宿主没说这一句回的是哪一条——真实的对话里多半如此。她对这个人说过、已经送到、说的时候亲手附过预想而那条预想还悬着的话：
  // 这个人后来的话到了，把那条预想摆在旁边，并照实写「是不是在回那一句，这里不知道」。一条预想这样只摆一次
  // （摆过的记号在此刻链里），不跟着这个人的每一句话回来；最近说的那一句先摆。
  // （第五次虚构实验里，她照菜单说的给一句话附了预想，对方后来的话到了，旁边什么都没摆——世界脚本没标 re。那条预想一直悬着。）
  const besideBefore = new Set(thoughtOnes.flatMap((m) => (m.workspace || []).flatMap((w) => (Array.isArray(w.beside) ? w.beside : []))))
  // 返回的是括号里的那一段（没有就是空串）；前面是谁、后面接「：」还是「说你：」，由调用的地方定
  const plainNote = (from, shown) => {
    if (!expectOn || !from) return ''
    for (const m of [...sentList].reverse()) {
      if (m.to !== from || m.state !== 'delivered') continue
      const tied = stillOpen.filter((e) => e.on === m.id && !besideBefore.has(e.id) && !besideOnce.has(e.id)).slice(0, 2)
      if (!tied.length) continue
      for (const e of tied) besideOnce.add(e.id)
      shown.push(...tied.map((e) => e.id))
      return '（你在第 #' + m.moment + ' 拍说给 ' + m.to + ' 的那句「' + short(m.text, 60) + '」，说的时候写下的预想还悬着：' + claims(tied) + '；这句话是不是在回那一句，这里不知道）'
    }
    return ''
  }
  // 别人对她说的一句话该怎么摆：标明了回的是哪一句、核对得上的；没标明、但她对这个人有附过预想的话还悬着的；其余照普通的一句话
  const spoken = (from, re) => {
    const shown = []
    const backed = backedBy(re, from)
    const lead = backed ? replyLead(backed, from, shown) : from ? from + plainNote(from, shown) + '：' : ''
    return { lead, backed, shown }
  }
  // 别人说了一句关于她的话：这也是「对方后来的话」——她对这个人附过预想的那句还悬着，同样摆在旁边、同样只摆一次
  // （第六次虚构实验里，她问了一句并附了预想，对方接下来说的是一句关于她的话；预想等到再下一句才摆出来。）
  const describedBy = (from, by) => { const shown = []; return { lead: by + plainNote(from, shown) + ' 说你：', shown } }
  // 在外面做的一件事带回了结果：标明是哪一拍做的哪一件
  const deedWords = (d) => '你在第 #' + d.moment + ' 拍做的那件事——' + deeds.words(d) + '——'
  const resultLead = (d, shown) => deedWords(d) + '宿主照办了' + beside(d, '你做这件事时', '这件事', shown) + '。带回来的结果：'
  // 说出去的一句话有了着落：说清是哪一拍说给谁的哪一句（同一拍里对同一个人说了两句，也分得出）
  const sentWords = (m, verb = '对 ' + m.to + ' 说') => '你在第 #' + m.moment + ' 拍' + verb + '的那句「' + short(m.text, 60) + '」'
  const marks = (shown) => (shown.length ? { beside: shown } : {})
  // 「上一拍」如果是没收尾的半截拍、或者没有人在里面想，它没有留下「她看到过」的记录：往回找到最近一拍有人想过的，
  // 把那一拍欠她的话（她要翻的记录、没做成的通知）补上，并照实说是哪一拍
  let back = g.all.length - 1
  while (back >= 0 && (g.all[back].recovered || unthoughtBeat(g.all[back]))) back -= 1
  const src = back >= 0 ? g.all[back] : null
  const when = src && src === last ? '你上一拍' : src ? '你在第 #' + src.seq + ' 拍' : ''

  // 一、她必须知道的
  // 链头对不上只在发现的那一拍看得出来（那一拍收尾时链头就重记了）：那一拍要是没人想，把两个数带到下一拍接着说
  const headOff = arrival.headOff ? { noted: arrival.notedSeq, tip: last ? last.seq : 0 } : unthoughtBeat(last) && last.headOff ? last.headOff : null
  g.headOff = headOff
  if (headOff) push({ key: 'chain:' + arrival.seq, kind: 'chain', source: 'system', ignites: true, text: '此刻链的末尾和上次记下的对不上：上次记到第 #' + headOff.noted + ' 拍，' + (arrival.headOff ? '现在链上最后一拍是 #' + headOff.tip + '。链在两拍之间被动过。' : '而第 #' + last.seq + ' 拍到达的时候，链上最后一拍是 #' + headOff.tip + '。链被动过。') })
  // 链中间的某一拍被就地改过（对不上它自己的哈希、接不上前一拍）：那一拍的清单不能全信——照实说是链被动过，
  // 不让她只看到「某本账里有行被改了」而以为是那本账出的事。每一处只说一次。
  const broken = g.chain.problems.filter((p) => p.kind !== 'head-mismatch').map((p) => ({ ...p, key: p.seq + '|' + p.kind })).filter((p) => !inList('noticed:' + moments.FILE, p.key))
  if (broken.length) {
    push({ key: 'chain:' + arrival.seq + ':inside', kind: 'chain', source: 'system', ignites: true, text: '此刻链里有对不上的地方：' + broken.slice(0, 4).map((p) => '第 #' + p.seq + ' 拍' + (CHAIN_WORDS[p.kind] || p.kind)).join('；') + (broken.length > 4 ? '；一共 ' + broken.length + ' 处' : '') + '。链被动过。那几拍的清单不能全信：清单里列着的行，可能因此被判成「被改过」而不再算数。' })
    changes.noticed[moments.FILE] = broken.map((p) => p.key).slice(0, 500)
  }
  // 半截拍：认回来之后的那一拍要是又没人想，这句话接着留到有人想的那一拍，并说清是第几拍
  if (base && base.recovered) push({ key: 'recovered:' + base.seq, kind: 'recovered', source: 'system', ignites: true, text: (base === last ? '上一拍' : '第 #' + base.seq + ' 拍') + '开了头，没有收尾（进程中断了）。那一拍里已经写下的 ' + Object.values(base.wrote || {}).reduce((n, list) => n + list.length, 0) + ' 行认回来了，算数；那一拍想了什么，没有留下。' })
  for (const o of changes.overrides) push({ key: 'override:' + o.id, kind: 'override', source: 'system', ignites: true, text: '有人越过了你关着的开关「' + o.name + '」，是 ' + o.by + (o.reason ? '，理由：' + o.reason : '，没有给理由') + '。' })
  if (!off.has('body')) {
    for (const f of changes.foreign) push({ key: 'foreign:' + arrival.seq + ':' + f.file, kind: 'foreign', source: 'system', ignites: true, text: describeForeign(f, since) })
    for (const r of changes.rewritten) push({ key: 'rewritten:' + arrival.seq + ':' + r.file, kind: 'rewritten', source: 'system', ignites: true, text: describeRewritten(r, since) })
    for (const m of changes.memory) {
      if (m.kind === 'rewritten') push({ key: 'rewritten:' + arrival.seq + ':' + m.file, kind: 'rewritten', source: 'system', ignites: true, text: '你的「' + body.label(m.file) + '」里，' + since.before + '已经写下的内容被动过。那里的东西只能往后加（撤回一条会留下墓碑）。' })
      // 位置是上一拍「看见之前」记的，她自己在上一拍里写进自传的那几行已经对着清单扣掉了（changesSince）
      else if (m.outside.length) push({ key: 'grown:' + arrival.seq + ':' + m.file, kind: 'grown', source: 'memory', text: since.span + '，「' + body.label(m.file) + '」多了 ' + m.outside.length + ' 行，不是在心的拍里写的。' })
    }
    for (const m of changes.memoryRecent) push({ key: 'rewritten:' + arrival.seq + ':recent:' + m.file, kind: 'rewritten', source: 'system', ignites: true, text: since.beat + '写进「' + body.label(m.file) + '」的内容被动过：' + movedWords(m) + '。那里的东西只能往后加（撤回一条会留下墓碑）；改动不是在你的拍里做的。' })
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
    if (verdict.policy === 'hold') { always.push(() => attention.holdBack(dir, { from, kind, text: words, rule: verdict.rule, re: p.re }, { now: nowIso })); continue }
    admitted += 1
    if (kind === 'about-her') {
      // 别人对她的描述：原样记进 told（谁说的、原话），再摆出来。它不会自己变成「我是」。
      const id = newId('st')
      const by = from || '有人'
      ifBeat.push(() => selfModel.told(dir, { by, text: words, id }, { now: nowIso }))
      const { lead, shown } = describedBy(from, by)
      push({ key: 'told:' + id, kind: 'told', source: 'other', from: by, ref: id, ignites: true, bufferable: true, quote: words, lead, text: lead + '「' + words + '」', match: by + '：' + words, ...marks(shown) })
    } else {
      const pid = clean(p.id, 60).replace(/[^A-Za-z0-9_.-]/g, '') || newId('pc')   // key 里不带原话
      if (kind === 'event') push({ key: 'event:' + pid, kind: 'event', source: 'world', ignites: true, bufferable: true, quote: words, lead: '', text: words })
      else {
        const { lead, backed, shown } = spoken(from, p.re)
        if (p.re && !backed) unbacked += 1
        push({ key: 'said:' + pid, kind: 'addressed', source: 'other', from, ignites: true, bufferable: true, quote: words, lead, text: lead + words, match: (from ? from + '：' : '') + words, ...(backed ? { re: backed.id } : {}), ...marks(shown) })
      }
    }
  }

  // 三、没照她想的发生的事
  if (!off.has('outcome')) {
    if (src) {
      // 没做成的原因、没成形的那几样是她写的字，不进此刻链：记在「没做成的事」那本账里，按拍号来取
      const owed = provenance.counted(dir, OUTCOME_FILE).filter((r) => r.moment === src.seq)
      const failed = owed.flatMap((r) => r.failed || [])
      if (failed.length) push({ key: 'outcome:' + src.seq + ':failed', kind: 'outcome', source: 'self', ignites: true, text: when + '想做而没做成的：' + failed.map((a) => '「' + a.type + '」（' + (a.error || '原因不明') + '）').join('；') + '。' })
      const clamped = (src.acts || []).find((a) => a.type === 'wake' && a.ok && a.clamped)
      if (clamped) push({ key: 'outcome:' + src.seq + ':wake', kind: 'outcome', source: 'system', ignites: true, text: when + '约的是 ' + clamped.asked + ' 毫秒后醒，宿主允许的范围里最接近的是 ' + clamped.granted + ' 毫秒，按这个约下了。' })
      // 她写了、却因为不成形而根本没有去做的选择：不许无声消失；列不下的也要把总数说对
      const lost = owed.find((r) => Array.isArray(r.unformed) && r.unformed.length)
      if (lost) push({ key: 'outcome:' + src.seq + ':unformed', kind: 'outcome', source: 'self', ignites: true, text: when + '写下的选择里，有 ' + lost.total + ' 样没有成形，没有去做' + (lost.total > lost.unformed.length ? '（下面只列得下前 ' + lost.unformed.length + ' 样）' : '') + '：' + lost.unformed.map(unformedWords).join('；') + '。' })
    }
    // 她说出去的话有了着落。「送到了」只是回执：说清是哪一句，不替对方说回没回——
    // （第五次虚构实验里，「对方回不回、回什么，是之后的事」就摆在对方后来那句话的正下方：系统并不知道对方回没回。）
    // 回执里引的是她自己的原话：她要多留意的词、在意的词对的是进来的东西，所以这里只拿「说给谁」去对（match）。
    for (const r of changes.reports) {
      const m = sent.get(r.of)
      if (!m) continue
      if (r.state === 'delivered') {
        // 对方回这一句的话也在眼前时，这张回执不另摆——判在 gather 末尾（门外回来的话、搁下的话那时才齐）
        push({ key: 'delivered:' + r.id, kind: 'delivered', source: 'world', ref: m.id, match: m.to, text: sentWords(m) + '送到了。这是送到的回执，不是回话。' })
      } else {
        const shown = []
        push({ key: 'outcome:outbox:' + r.id, kind: 'outcome', source: 'world', ref: m.id, ignites: true, text: sentWords(m) + (r.state === 'held' ? '被 ' + (r.by || '宿主') + ' 拦下了' : '没送成') + (r.reason ? '（' + r.reason + '）' : '') + beside(m, '你说那句话时', '这件事', shown) + '。', ...marks(shown) })
      }
    }
    // 她在外面做的事有了着落。带着结果回来的，是她自己那一下换来的知觉：能引出一拍，没挤进来也在门外等。
    // 宿主回报的是「照办了」：这件事算不算成了，系统不知道，由她对着带回来的结果判
    // （第五次虚构实验里，「办成了」和带回来的「旧书摊今天没有出摊」并排出现了两次）。
    for (const r of changes.deedReports) {
      const d = did.get(r.of)
      if (!d) continue
      const shown = []
      if (r.state === 'done' && r.result) {
        const lead = resultLead(d, shown)
        push({ key: 'result:' + r.id, kind: 'result', source: 'world', ref: d.id, ignites: true, bufferable: true, quote: r.result, lead, text: lead + '「' + r.result + '」', match: deeds.words(d) + '：' + r.result, ...marks(shown) })
      } else if (r.state === 'done') push({ key: 'done:' + r.id, kind: 'done', source: 'world', ref: d.id, text: deedWords(d) + '宿主照办了，没有带回别的结果。' })   // 只是一张回执：有空位才摆，look: deeds 随时翻得到
      else push({ key: 'outcome:deed:' + r.id, kind: 'outcome', source: 'world', ref: d.id, ignites: true, text: deedWords(d) + (r.state === 'refused' ? '被 ' + (r.by || '宿主') + ' 拦下了' : '没办成') + (r.reason ? '（' + r.reason + '）' : '') + beside(d, '你做这件事时', '这件事', shown) + '。', ...marks(shown) })
    }
    // 交给宿主好几拍了还没有回报的：如实告诉她一次（只说记录里有的；宿主实际做了没有，这里不知道）。它不能单独引出一拍。
    const lag = (x) => (Number.isInteger(x.moment) ? arrival.seq - 1 - x.moment : -1)
    const stuck = [
      ...sentList.filter((m) => m.state === 'pending').map((m) => ({ x: m, what: sentWords(m, '想对 ' + m.to + ' 说') + '，', ask: '送没送到', real: '送了没有' })),
      ...deedList.filter((d) => d.state === 'pending').map((d) => ({ x: d, what: '你在第 #' + d.moment + ' 拍想做的那件事——' + deeds.words(d) + '——', ask: '办没办成', real: '办了没有' }))
    ].filter((s) => lag(s.x) >= outbox.UNREPORTED_AFTER)
    if (stuck.length) {
      const told = new Set(thoughtOnes.flatMap((m) => (m.workspace || []).filter((w) => w.kind === 'unreported').map((w) => w.key)))
      for (const s of stuck) if (!told.has('unreported:' + s.x.id)) push({ key: 'unreported:' + s.x.id, kind: 'unreported', source: 'system', ref: s.x.id, text: s.what + '交给宿主之后已经过了 ' + lag(s.x) + ' 拍，宿主还没有回来说' + s.ask + '。按记录它还没有离手，retract 还收得回来；宿主实际' + s.real + '，这里不知道。' })
    }
  }

  // 四、她自己约好的事：要翻的记录、见了分晓的预期、到期的预期
  if (src && Array.isArray(src.looks)) for (const what of src.looks) push({ key: 'looked:' + src.seq + ':' + what, kind: 'looked', source: 'self', ref: what, ignites: true, text: looked(dir, what, arrival.seq) })
  if (sw.expect === 'on' && !off.has('expect')) {
    const all = new Map(expectLog.history(dir).map((e) => [e.id, e]))
    for (const r of changes.worldVerdicts) {
      const e = all.get(r.of)
      if (!e) continue
      if (r.outcome === 'broke') push({ key: 'surprise:' + e.id, kind: 'surprise', source: 'world', ref: e.id, ignites: true, text: sourceWord(e.about) + e.claim + '——外面的事，落空了' + (r.note ? '（' + r.note + '）' : '') + '。' })
      else if (r.outcome === 'held') push({ key: 'confirmed:' + e.id, kind: 'confirmed', source: 'world', ref: e.id, ignites: true, text: sourceWord(e.about) + e.claim + '——外面的事，成了' + (r.note ? '（' + r.note + '）' : '') + '。' })
    }
    for (const v of g.verdicts) {
      if (v.outcome === 'broke') push({ key: 'surprise:' + v.of, kind: 'surprise', source: 'self', ref: v.of, ignites: true, text: sourceWord(v.about) + v.claim + '——按记录，落空了（' + v.note + '）。' })
      else push({ key: 'confirmed:' + v.of, kind: 'confirmed', source: 'self', ref: v.of, ignites: true, text: sourceWord(v.about) + v.claim + '——按记录，成了（' + v.note + '）。' })
    }
    // 到期：到了她说该见分晓的时候、而还没有摆给她看过的，来一次；摆过之后它在 overdue 架上，她拉才来。
    // 认的是「摆没摆过」（有人想过的拍里出现过这一样），不是「是不是刚好落在上一拍和这一拍之间」——
    // 第五轮的独立复审拆出过：期限写成过去的时间、或正好等于立下它那一拍的时间，它就落在缝里，永远不来；眼前挤满时输掉一次，也一样。
    // 这一样是她自己定的期限到了（来自她自己），不是外面给了结果：只说到了时候，分晓由她判。
    const dueShown = new Set(thoughtOnes.flatMap((m) => (m.workspace || []).filter((w) => w.kind === 'due').map((w) => w.key)))
    for (const e of expectLog.open(dir)) if (e.due && !e.check && ms(e.due) <= ms(nowIso) && !dueShown.has('due:' + e.id)) push({ key: 'due:' + e.id, kind: 'due', source: 'self', ref: e.id, ignites: true, text: sourceWord(e.about) + e.claim + '——到了你说该见分晓的时候。这里只知道时候到了，不知道结果。' })
  }

  // 五、架上的东西：只有她拉进配方的那几架才来，而且不能单独引出一拍
  const pulled = off.has('recipe') ? new Set() : stand.recipe
  const shelfFrom = out.length
  if (pulled.size) {
    const me = selfModel.current(dir)
    if (pulled.has('questions')) for (const q of me.questions) push({ key: 'question:' + q.id, kind: 'question', source: 'self', ref: q.id, text: '你留给自己的问题：' + q.text })
    if (pulled.has('claims')) for (const c of me.claims) if (!c.carried) push({ key: 'claim:' + c.id, kind: 'claim', source: 'self', ref: c.id, text: '你说过自己：' + c.text })
    if (pulled.has('told')) for (const t of me.told) if (!t.stance) push({ key: 'told:' + t.id, kind: 'told', source: 'other', from: t.by, ref: t.id, quote: t.text, lead: t.by + ' 说过你：', text: t.by + ' 说过你：「' + t.text + '」' })
    if (pulled.has('held')) for (const h of attention.heldBack(dir, stand.rules)) {
      // 搁下的是一句回话：拉出来的时候重新核对一遍，核对得上就照样说明回的是哪一句
      const backed = backedBy(h.re, h.from)
      const lead = '先前照你的规矩搁下的（' + (backed ? replyLead(backed, h.from).slice(0, -1) : h.from || '有人') + '）：'
      push({ key: 'held:' + h.id, kind: 'held', source: 'other', from: h.from, ref: h.id, quote: h.text, lead, text: lead + h.text, ...(backed ? { re: backed.id } : {}) })
    }
    if (pulled.has('overdue') && sw.expect === 'on') for (const e of expectLog.open(dir)) if (e.due && !e.check && ms(e.due) <= ms(nowIso) && !out.some((c) => c.key === 'due:' + e.id)) push({ key: 'overdue:' + e.id, kind: 'overdue', source: 'self', ref: e.id, text: sourceWord(e.about) + e.claim + '——早就到期了，还悬着。' })
    // 自传里的一条是从哪来的：在她自己的拍里写下的、两拍之间从别处写进来的，各标一句；接上这颗心之前就有的，这里分不出，不标
    const file = body.MEMORY_FILES[0]
    const newcomers = new Set(changes.memory.filter((m) => m.file === file).flatMap((m) => outsideKept(m)))   // 和记进此刻的是同一份名单：这一拍标得出的，下一拍也标得出
    // 她在自己的拍里写下的那几条：是哪一拍写的，心自己知道——照那一拍来说（第几拍、那一拍的日子）。
    // 自传那一侧记的日子是写入时电脑上的钟；心这一侧的时间是宿主给的。两边不是同一个钟的时候（模拟时间的实验就是），
    // 照自传的日子说，她读到的会是一个和她的此刻对不上的日期（第六次虚构实验：她在 2027-03-03 那一拍写下的经历，自传里记的是 2026-11-28）。
    const writtenIn = (id) => { for (let i = g.all.length - 1; i >= 0; i -= 1) { const list = (g.all[i].wrote || {})['memory:' + file]; if (list && list.some(([key]) => key === id)) return g.all[i] } return null }
    const origin = (r) => {
      const beatOf = writtenIn(r.id)
      if (beatOf) return '你在第 #' + beatOf.seq + ' 拍写下的，' + String(beatOf.at).slice(0, 10)
      return r.day + (inList('memory:' + file, r.id) ? '，在你的拍里写下的' : inList('outside:' + file, r.id) || newcomers.has(r.id) ? '，两拍之间从别处写进自传的' : '')
    }
    if (memory && pulled.has('unfinished')) for (const u of memory.unfinished(3)) push({ key: 'unfinished:' + u.id, kind: 'unfinished', source: 'memory', ref: u.id, text: '你留着没弄完的事（' + origin(u) + '）：' + u.text })
    if (memory && pulled.has('recalled')) {
      const cue = out.find((c) => c.kind === 'addressed' || c.kind === 'event')
      const query = cue ? cue.quote : hand ? hand.text : ''
      if (query) for (const r of memory.recall(query, 2)) push({ key: 'recalled:' + r.id, kind: 'recalled', source: 'memory', ref: r.id, text: '由' + (cue ? '眼前的事' : '手里握着的那句') + '想起（' + origin(r) + '）：' + r.text })
    }
    if (sw.dream === 'on' && pulled.has('residue')) for (const p of dreamLog.pending(dir)) push({ key: 'residue:' + p.id, kind: 'residue', source: 'self', ref: p.id, text: '睡着的时候，这两段经历挨在了一起（都有「' + p.cue + '」）：' + p.a + ' 和 ' + p.b + '。' })
  }

  for (let i = shelfFrom; i < out.length; i += 1) out[i].shelf = true

  // 六、门外还等着的话。两种：
  //   - 没挤进眼前的（只有外面来的话才进门外）：不能单独引出一拍，等几拍就算了；
  //   - 摆出来的那一拍没人想的（again）：它还没有被任何人看到过，所以照样引得出一拍，一直等到有人想；不算「等过」。
  // 一句别人的话、一件事带回的结果，旁边摆不摆她的预想，照进来这一拍的账重新看——
  // 她在它等着的这几拍里自己判过的预想，不再说成「还悬着」；当时没挤进来的，也不算已经摆过。
  for (const q of waiting(dir, arrival.seq)) {
    if (out.some((c) => c.key === q.key)) continue
    let lead = q.lead || ''
    let re = q.re
    let shown = []
    let match
    if (q.kind === 'addressed') { const made = spoken(q.from || '', q.re); lead = made.lead; re = made.backed ? made.backed.id : undefined; shown = made.shown; match = (q.from ? q.from + '：' : '') + q.text }
    else if (q.kind === 'result' && did.has(q.ref)) { lead = resultLead(did.get(q.ref), shown); match = deeds.words(did.get(q.ref)) + '：' + q.text }
    else if (q.kind === 'told') { const made = describedBy(q.from && q.from !== '有人' ? q.from : '', q.from || '有人'); lead = made.lead; shown = made.shown; match = (q.from || '有人') + '：' + q.text }
    push({ key: q.key, kind: q.kind, source: q.source, ...(q.from ? { from: q.from } : {}), ...(q.ref ? { ref: q.ref } : {}), ...(re ? { re } : {}), quote: q.text, lead, text: lead + (QUOTED.has(q.kind) ? '「' + q.text + '」' : q.text), ...(match ? { match } : {}), fromDoor: true, ...(q.again ? { ignites: true, bufferable: true } : { waited: arrival.seq - q.since, queued: true }), ...marks(shown) })
  }

  // 对方回这一句的话也在候选里（这一拍来的、门外回来的、搁下的；只认心自己收进来的 addressed / held——它们的 re 过了
  // spoken / backedBy 的核对；插件给的候选不算，哪怕它自称 addressed、带着 re）：给回执标上「哪几句回话能替它说」。
  // 真正拿不拿掉，等竞争之后看回话有没有真的摆出来（beat() 里）——在这里就拿掉的话，没摆出来的回话也会把回执藏起来（复审 C1 的复审）。
  // 在插件之前、所有心自己的候选收齐之后标：门外的话在第六节才进来，在回执那一节看不到它们。
  const own = out.length
  for (const c of out) {
    if (c.kind !== 'delivered' || !c.ref) continue
    const by = out.slice(0, own).filter((x) => x !== c && x.re === c.ref && (x.kind === 'addressed' || x.kind === 'held')).map((x) => x.key)
    if (by.length) c.coveredBy = by
  }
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
  if (what === 'foreign' || what.startsWith('foreign:')) {
    // 一次摆五处；更早的用 skip 接着往前翻——以她的名义写下的字，哪一处她都翻得到
    const skip = Number(what.split(':')[1]) || 0
    const every = provenance.strayRows(dir)
    const list = every.slice(Math.max(0, every.length - skip - 5), Math.max(0, every.length - skip))
    // 她亲口说过「不收」的那几行，照实标出来（那句「不」是她的，记在她自己的账里）
    const declined = attention.standing(dir, seq).declined
    const said = (s) => (declined.has(strayRefusal(s)) ? '；你说过不收' : '')
    return '各本账里不算数的行（一共 ' + every.length + ' 处，这里是' + (skip ? '跳过最近 ' + skip + ' 处之后的 ' : '最近 ') + list.length + ' 处；每一处后面是那一行现在写着的字' + (every.length - skip > 5 ? '；再往前的，look: foreign 带上 skip: ' + (skip + 5) + ' 接着翻' : '') + '）：' + (list.map((s) => strayWords(s, seq - 1, said(s))).join('；') || none) + '。这些行不算数，也不会自己再摆到眼前。'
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
  // 她在说这句话 / 做这件事的时候附上的预想（expect）：立成一条预期，on 指着这句话 / 这件事——后果回来时摆在旁边。
  // 立不成（expect 关着、写得太长）：这句话 / 这件事照样算数，预想那一样另记成一条「没做成」，不无声丢掉。
  // （第四次虚构实验里，她照「立一个预期」那一样的写法把它写成了 { claim, about, confidence }，被无声丢掉了。两种写法现在都收。）
  const attach = (on, about) => {
    const given = a.expect
    if (given === undefined || given === null || given === '') return {}
    const spec = typeof given === 'string' ? { claim: given } : given && typeof given === 'object' && !Array.isArray(given) ? given : null
    if (!spec || typeof spec.claim !== 'string' || !spec.claim.trim()) return { attachError: '附上的预想（expect）写得不成形，没有立下：写一句话，或者 { claim, confidence }' }
    if (sw.expect !== 'on') return { attachError: 'expect 开关关着，附上的预想没有立下' }
    try {
      expectLog.expect(dir, { about: expectLog.ABOUT.includes(spec.about) ? spec.about : about, claim: spec.claim, confidence: spec.confidence ?? null, due: spec.due ?? null, on }, { now })
      return {}
    } catch (error) { return { attachError: short(error && error.message ? error.message : error, 160) } }
  }
  // 眼前每一样前面方括号里的是它的 key；有些动作要的是它指着的那条记录的 id。她把整个 key 写进来，替她对上——
  // 这两种写法都是系统自己定的，不该让她绊在这上面。
  const view = (ctx.context && ctx.context.workspace) || []
  const shown = (v) => (typeof v === 'string' ? view.find((w) => w.key === v.trim()) || null : null)
  const pointed = (v) => { const hit = shown(v); return hit && hit.ref ? hit.ref : v }
  switch (a.type) {
    case 'rest': case 'sleep': return done()
    case 'refuse': {
      if (typeof a.key !== 'string' || !a.key.trim()) return done()   // 不写 key：只是说一声不
      const hit = shown(a.key) || view.find((w) => w.ref === a.key.trim())
      if (!hit) {
        // 她指的是翻出来的一行不算数的字（第四次、第六次虚构实验里，她两次都是这样写的：翻到那行冒名的话，就对它的记号说不。
        // 以前回的是「眼前没有这个东西」——可那个记号就摆在她翻出来的记录里；她的结论是「拒了个空」）。
        // 那一行本来就不算数，这句「不」改变不了账；它改变的是记录：她说过不收，以后再翻，那一行旁边写着。
        const named = straysNamed(dir, a.key)
        if (named.length) { for (const s of named) attention.decline(dir, { key: strayRefusal(s) }, opt); return done() }
        return failed('眼前没有 key 是「' + short(a.key.trim(), 40) + '」的东西，翻得出来的不算数的行里也没有这个记号。refuse 的 key 是眼前每一样前面方括号里的那一串，或者一行不算数的字的记号')
      }
      attention.decline(dir, { key: hit.key }, opt)
      return done()
    }
    case 'undo-refuse': {
      const named = straysNamed(dir, a.key)
      if (named.length) { for (const s of named) attention.undecline(dir, { key: strayRefusal(s) }, opt); return done() }
      return done(attention.undecline(dir, { key: a.key }, opt).id)
    }
    case 'carry': return done(inner.hold(dir, { text: a.text }, opt).id)
    case 'wake': {
      const asked = Number(a.inMs)
      if (!Number.isFinite(asked) || asked <= 0) return failed('inMs 要是一个正的毫秒数')
      const granted = Math.min(tempo.maxMs, Math.max(tempo.minMs, Math.round(asked)))
      return done(null, { asked: Math.round(asked), granted, clamped: granted !== Math.round(asked) })
    }
    // 写进自传的行不在心自己的账里，所以另报一笔进这一拍的清单：以后分得出哪些是她在拍里写的
    case 'write': { if (!memory) return failed('这颗心没有接上自传'); const r = memory.write(a); noteWrote(dir, 'memory:' + body.MEMORY_FILES[0], r.id, r.sha || ''); return done(r.id) }
    case 'revise': {
      if (!memory) return failed('这颗心没有接上自传')
      const r = memory.revise({ ...a, id: pointed(a.id) })
      if (r && r.ok === false) return failed(r.error)
      if (r) noteWrote(dir, 'memory:' + body.MEMORY_FILES[1], body.memoryKey(body.MEMORY_FILES[1], r))
      return done(a.id)
    }
    case 'expect': { if (sw.expect !== 'on') return failed('expect 开关关着'); return done(expectLog.expect(dir, a, { now, acts: ctx.actNames }).id) }
    case 'resolve': return fromResult(expectLog.resolve(dir, { ...a, of: pointed(a.of) }, opt))
    case 'claim': return done(selfModel.claim(dir, a, opt).id)
    case 'revise-claim': return fromResult(selfModel.revise(dir, { ...a, of: pointed(a.of) }, opt))
    case 'withdraw': return fromResult(selfModel.withdraw(dir, { ...a, of: pointed(a.of) }, opt))
    case 'carry-claim': return fromResult(selfModel.carry(dir, { of: pointed(a.of), on: true }, opt))
    case 'uncarry-claim': return fromResult(selfModel.carry(dir, { of: pointed(a.of), on: false }, opt))
    case 'question': return done(selfModel.question(dir, a, opt).id)
    case 'respond': {
      // （第四次虚构实验里，她对一句别人对她说的话用了 respond，系统回「没有这条别人的说法」，她于是信了「记录里根本没有那句话」。）
      const hit = shown(a.of)
      if (hit && hit.kind !== 'told') return failed('respond 只管「别人对你的描述」。[' + hit.key + '] 是别的东西——它在记录里，没有丢；对它不用表态')
      return fromResult(selfModel.respond(dir, { ...a, of: pointed(a.of) }, opt))
    }
    case 'care': return done(careLog.care(dir, a, opt).id)
    case 'release': return fromResult(careLog.release(dir, a, opt))
    case 'attend': return done(attention.attend(dir, a, opt).id)
    case 'dispute': return done(attention.dispute(dir, { note: a.note }, opt).id)
    case 'pull': return done(attention.pull(dir, { shelves: a.shelves, on: true }, opt).id)
    case 'drop': return done(attention.pull(dir, { shelves: a.shelves, on: false }, opt).id)
    case 'rule': return done(attention.rule(dir, { from: a.from, kind: a.kind, policy: a.policy }, opt).id)
    case 'reach': { if (sw.reach !== 'on') return failed('reach 开关关着'); const row = outbox.put(dir, a, opt); return done(row.id, attach(row.id, 'other')) }
    case 'retract': { const of = pointed(a.of); return fromResult(deeds.list(dir).some((d) => d.id === of) ? deeds.retract(dir, { of }, opt) : outbox.retract(dir, { of }, opt)) }
    case 'do': { const row = deeds.put(dir, a, { now, can: ctx.world }); return done(row.id, attach(row.id, 'world')) }
    case 'switch': return done(switches.set(dir, { name: a.name, state: a.state, note: a.note }, opt).id, { name: a.name, state: a.state })
    case 'look': {
      if (!LOOKS.includes(a.what)) return failed('what 只能是 ' + LOOKS.join(' / '))
      const skip = a.what === 'foreign' && Number.isInteger(a.skip) && a.skip > 0 ? Math.min(a.skip, 100000) : 0
      return done(null, { what: skip ? 'foreign:' + skip : a.what })
    }
    default: {
      for (const p of plugins) if (p.acts && Object.prototype.hasOwnProperty.call(p.acts, a.type)) return { type: a.type, ...p.act(dir, a, ctx) }
      return { type: String(a.type), ok: false, error: '没有这种选择' }
    }
  }
}

// ── 欠她的一拍：没有别的事发生，宿主也该再来敲一次门的时候 ──
// 她这一拍要翻的记录、没做成或没成形的那几样、按记录已经判得出来的自我预期——这些现在就等着她；
// 她说过「到什么时候该见分晓」的预期——到那个时候。心自己不跳，只把这个时间交给宿主（返回值里的 owed）；
// 宿主来了，没有能引出一拍的东西照样不成拍，一个字不写。
// （第五次虚构实验里，她翻一份记录要等到外面下一次有事——那次是四个小时之后；外面要是再没有事，她永远看不到。）
//
// 「现在」的几种（why）：
//   unthought  这一拍没有想成（接口挂了、回答不成形）：摆在它眼前的东西没有人看到——请再来；心会把它们重新摆出来
//   unseen     门外还有摆出来而没人想过的话
//   looked / outcome / verdict   她要翻的记录、没做成的通知、按记录判得出来的预期
//   due        她写的期限已经到了、而还没有摆给她看过（期限写成了过去、正好等于这一拍，或者到期那一拍眼前挤满了）
// 她说过「别再摆到我面前」的那几样（declined）不算欠：那是她的意思，不叫宿主为了一样摆不出来的东西原地打转。
function owedTo(dir, { at, now = [], sw, chain = [], seq = 0, off = new Set(), declined = new Set() }) {
  if (sw.beat === 'off') return null   // 她关着：不叫宿主来敲一扇关着的门（她关之前约的时间另算，在 next 里）
  const expecting = sw.expect === 'on' && !off.has('expect')
  const why = [...now]
  if (waiting(dir, seq + 1).some((r) => r.again && !declined.has(r.key))) why.push('unseen')
  if (expecting && chain.length && expectLog.judge(dir, chain).length) why.push('verdict')
  // 还悬着、写了期限、还没摆给她看过的预期
  const shown = new Set(chain.filter((m) => !unthoughtBeat(m)).flatMap((m) => (m.workspace || []).filter((w) => w.kind === 'due').map((w) => w.key)))
  const pending = expecting ? expectLog.open(dir).filter((e) => e.due && !e.check && !shown.has('due:' + e.id) && !declined.has('due:' + e.id)) : []
  if (pending.some((e) => ms(e.due) <= ms(at))) why.push('due')
  if (why.length) return { at, why }
  const due = pending.map((e) => e.due).sort()[0]
  return due ? { at: due, why: ['due'] } : null
}

/**
 * 把 think 返回的东西收成形。不成形的部分丢掉并记数，不替她补。known：这一拍认得的动作名。
 * unformed：没成形的那几样选择各是怎么回事（不认得的 unknown、超出一拍上限的 over、认不出形状的 shapeless）——
 * 下一拍如实告诉她，不让她写下的选择无声消失。
 */
export function shape(raw, known = Object.keys(ACTS)) {
  const out = { thought: '', acts: [], dropped: 0, unformed: [], unformedTotal: 0 }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { ...out, invalid: true }
  if (typeof raw.thought === 'string') out.thought = raw.thought.trim().slice(0, inner.MAX_THOUGHT)
  else if (raw.thought !== undefined && raw.thought !== null) out.dropped += 1
  const list = Array.isArray(raw.acts) ? raw.acts : []
  const lose = (entry) => { out.dropped += 1; out.unformedTotal += 1; if (out.unformed.length < 6) out.unformed.push(entry) }   // 只列前六样，总数另记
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
 * 返回 { ok, skipped? | quiet? | moment, context, acts, next, owed }。next：她约的下一次醒来（{ at, inMs }），没约就是 null。
 *   owed：心这里已经有属于她、能引出一拍的东西在等，或者她说过某个预期到什么时候该见分晓——{ at, why }：
 *     到 at 的时候，就算外面没有事，也请再来敲一次门（不带 percepts 调 beat）；什么都不欠就是 null。
 *     why 里是 looked / outcome / verdict（现在就等着）或 due（到那个时候）。它不是节拍：宿主不来，心自己不会跳。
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
    // base：上一次「不是没人想」的那一拍。两拍之间发生了什么、她手里握着什么，从它算起（见 unthoughtBeat）
    let reach = all.length - 1
    while (reach >= 0 && unthoughtBeat(all[reach])) reach -= 1
    const base = reach >= 0 ? all[reach] : null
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
    // 清单在这一拍开头照刚读出来的链建好（index）：这一拍里查「哪一行算数」都用它，再叠上这一拍自己写下的行
    const scope = { dir, seq: arrival.seq, wrote: {}, acting: false, untracked: provenance.UNTRACKED, index: provenance.indexFor(dir, all), onWrite: (file, entry) => moments.journalWrote(dir, file, entry) }

    return await inBeat(scope, async () => {
      const mark = body.mark(dir, { memoryDir: memory ? memory.dir : null })   // 看见之前先记位置
      const changes = changesSince(dir, base, memory, plugins, last ? last.seq : 0)
      const stand = attention.standing(dir, arrival.seq)
      // 握在手里的那句是「带到下一拍」的：中间隔着没人想的拍，它还在手里——没有人接过它，也没有人放下它
      const carried = !off.has('carry') && base ? inner.held(dir, base.seq) : null
      const hand = carried ? { text: carried.text } : null
      const verdicts = sw.expect === 'on' && !off.has('expect') ? expectLog.judge(dir, all) : []
      const g = { dir, percepts: Array.isArray(percepts) ? percepts : [], memory, sw, last, base, stand, hand, off, changes, arrival, verdicts, plugins, all, extra, chain: moments.verify(dir, all) }
      const { candidates, ifBeat, always, admitted, turnedAway, unbacked } = gather(dir, g)
      // 自传里两拍之间从别处写进来的行：把记号记进这一拍（只有记号），以后想起其中哪一条，说得出它是这样来的
      const outsideIds = {}
      for (const m of changes.memory) { const ids = outsideKept(m); if (ids.length) outsideIds[m.file] = ids }

      const recent = all.filter((m) => !unthoughtBeat(m)).slice(-5).map((m) => (m.workspace || []).map((w) => w.key))   // 「最近出现过」只数有人想过的拍
      const cares = off.has('care') ? [] : careLog.current(dir)
      let { winners, lost, squeezed } = attention.compete(candidates, { capacity, recent, cares, attendTo: off.has('attend') ? [] : stand.attend, declined: stand.declined })
      if (off.has('workspace')) {
        // 消融「竞争」：不按显著度，按 key 的字典序硬取前几样
        const flat = [...new Map(candidates.map((c) => [c.key, c])).values()].sort((a, b) => (a.key < b.key ? -1 : 1))
        winners = flat.slice(0, capacity).map((c) => ({ ...c, salience: 0, why: [] }))
        lost = { total: flat.length - winners.length, bySource: {} }
        squeezed = flat.slice(capacity).map((c) => c.key)
      }
      // 回话真的摆出来了：它已经说明那一句送到了，不再另摆一张「这不是回话」的回执在旁边（第六轮 2.5），
      // 这张回执跟着回话算收过（heardToRecord 看 coveredReceipts）。回话没摆出来：回执照常参加竞争，赢了就摆，
      // 输了不算收过、下一拍再来（复审 C1）。代价：回执自己也赢了的那一拍，拿掉之后空出一格，不补。
      {
        const wonNow = new Set(winners.map((w) => w.key))
        const covered = []
        for (const c of candidates) {
          if (c.kind !== 'delivered' || !Array.isArray(c.coveredBy)) continue
          const by = c.coveredBy.find((k) => wonNow.has(k))
          if (by) covered.push({ id: c.key.slice('delivered:'.length), by, key: c.key, source: c.source || 'unknown' })
        }
        if (covered.length) {
          const drop = new Set(covered.map((x) => x.key))
          winners = winners.filter((w) => !drop.has(w.key))
          // 被盖住而被挤掉的回执不算「没挤进来」：它说的事，眼前那句回话已经说了
          const pushedOut = new Set(squeezed || [])
          for (const x of covered) if (pushedOut.has(x.key) && lost.total > 0) {
            lost.total -= 1
            if (lost.bySource[x.source] > 0) lost.bySource[x.source] -= 1
            if (!lost.bySource[x.source]) delete lost.bySource[x.source]
          }
          g.coveredReceipts = covered
        }
      }

      // 安静就是安静：没有能引出一拍的东西进来、不是她约的时间、也没有人越权——这一拍不发生
      // 消融「竞争」时眼前是按 key 字典序硬取的：引得出一拍的东西可能排在一张回执后面落选，
      // 那样整拍就被当成安静、外面那句话也跟着没了——拿掉竞争只该让眼前摆什么变得随意，不该把这一拍也拿掉（第六轮复审 c4）
      const ignited = (off.has('workspace') ? candidates : winners).some((w) => w.ignites && !w.queued)
      if (last && !ignited && !appointment && !overrideRow && !force) {
        moments.journalCommit(dir)
        outsideBeat(() => { for (const write of always) write() })   // 照她的规矩搁下、挡掉的，仍然记一笔
        return { ok: true, quiet: true, refused: turnedAway, owed: owedTo(dir, { at: arrival.at, sw, chain: all, seq: last ? last.seq : 0, off, declined: stand.declined }) }
      }
      moments.journalBegin(dir, arrival.seq, arrival.at)
      for (const write of [...ifBeat, ...always]) write()
      // 「这一样摆过了」「这一句进来了」「这个预期判过了」——这几种账，要等知道这一拍有没有人想之后再记（见下面的 nobody）

      const seams = []
      if (arrival.clockBack) seams.push({ kind: 'clock-back' })
      if (last && last.substrate && last.substrate !== substrate && !extra.overlapping) seams.push({ kind: 'substrate-change', from: last.substrate, to: substrate })
      if (last && (last.stub || last.discarded)) seams.push({ kind: 'unhers-before', thinker: last.thinker })
      if (last && last.think && last.think !== 'ok' && !last.recovered) seams.push({ kind: 'unthought-before', how: last.think })
      if (last && last.ablate && last.ablate.length) seams.push({ kind: 'ablated-before', what: last.ablate })

      const me = selfModel.current(dir)
      const refusedTotal = attention.turnedAwaySince(dir, changes.heldOffset, stand.rules)
      const showSchema = sw.schema === 'on' && !stand.schemaQuiet && !off.has('schema')
      // 注意模型只描述「眼前记下来了」的拍：往回找最近一个 moments.thought 的拍（第六轮 2.9）。
      // 不能直接用 base：base 不排除半截拍（它写下的东西算她的，所以 hand / since 要从它算起），
      // 而半截拍的 workspace / acts 是空的——那是没记下来，不是空的；拿它来说就成了
      // 「上一拍眼前的东西：空的。那一拍做的事：什么都没做」（复审 C2）。被拿掉机制的拍同样跳过。
      // 于是「握住」和「注意模型」可能指向不同的拍；提示里两行各自点明拍号，读得出来是两拍。
      let attentionBeat = null
      if (showSchema) for (let i = all.length - 1; i >= 0; i -= 1) if (moments.thought(all[i])) { attentionBeat = all[i]; break }
      const view = winners.map((w) => ({ key: w.key, kind: w.kind, source: w.source, ...(w.from ? { from: w.from } : {}), ...(w.ref ? { ref: w.ref } : {}), ...(w.re ? { re: w.re } : {}), text: w.text, ...(w.quote !== undefined ? { quote: w.quote, lead: w.lead || '' } : {}), why: w.why }))
      const context = {
        seq: arrival.seq, now: arrival.at, ground: grounded,
        gap: { ms: arrival.gapMs, kind: arrival.gap },
        wake: { first: !last, appointment, percepts: admitted, override: Boolean(overrideRow), beatOff: sw.beat === 'off' },
        seams,
        hand,
        workspace: view,
        crowdedOut: lost.total, refused: refusedTotal,
        attention: attention.schema(attentionBeat),
        since: base && base !== last ? base.seq : null,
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
      if (discard) shaped = { thought: '', acts: shaped.acts.filter((a) => a.type === 'rest'), dropped: shaped.dropped + shaped.acts.filter((a) => a.type !== 'rest').length + (shaped.thought ? 1 : 0), unformed: [], unformedTotal: 0 }

      // 这一拍有没有人想。没有（接口挂了、回答不成形、桩、没收下的剧本）：摆过的东西不算摆过——
      // 不记「收过了」「说过了」，不判预期，不把门外的话划掉；外面来的那几句（只存在于这一次调用里）留在门外，标成还没有人看到过。
      const nobody = thinkState !== 'ok' || discard
      if (!nobody && verdicts.length) expectLog.settle(dir, verdicts, { now: arrival.at })
      const won = new Set(winners.map((w) => w.key))
      for (const c of new Map(candidates.map((x) => [x.key, x])).values()) {
        const wait = () => ({ t: 'wait', id: newId('bw'), at: arrival.at, moment: arrival.seq, via: 'system', key: c.key, kind: c.kind, source: c.source, ...(c.from ? { from: c.from } : {}), ...(c.ref ? { ref: c.ref } : {}), ...(c.re ? { re: c.re } : {}), lead: c.lead || '', text: c.quote, since: arrival.seq })
        if (nobody) { if (c.bufferable && PERCEPT.has(c.kind) && !c.fromDoor && !stand.declined.has(c.key)) append(dir, BUFFER_FILE, { ...wait(), again: true }) }
        else if (won.has(c.key)) { if (c.fromDoor) append(dir, BUFFER_FILE, { t: 'gone', id: newId('bg'), at: arrival.at, moment: arrival.seq, via: 'system', key: c.key }) }
        else if (c.bufferable && BUFFERABLE.has(c.kind) && !c.fromDoor && !stand.declined.has(c.key)) append(dir, BUFFER_FILE, wait())
      }
      if (!nobody) for (const w of winners) {
        if (w.kind === 'residue') dreamLog.shown(dir, { of: w.ref }, { now: arrival.at })
        if (w.kind === 'held') attention.heldShown(dir, { of: w.ref }, { now: arrival.at })
      }

      const at = iso(clock())
      scope.acting = true   // 从这里起写下的行是她的动作
      let thoughtKept = false
      if (shaped.thought && sw.inner === 'on') { inner.keep(dir, { text: shaped.thought }, { now: at }); thoughtKept = true }
      const limits = { ...TEMPO, ...tempo }
      const results = []
      for (const a of shaped.acts) {
        try {
          const { attachError, ...result } = act(dir, a, { memory, sw: switches.state(dir), now: at, plugins, tempo: limits, actNames, seq: arrival.seq, substrate, g, context, world })
          results.push(result)
          if (attachError) results.push({ type: 'expect', ok: false, error: attachError })
        } catch (error) { results.push({ type: a.type, ok: false, error: short(error && error.message ? error.message : error, 160) }) }
      }
      scope.acting = false
      // 没做成的原因、没成形的那几样选择是她写的字：不进此刻链，记进另一本账，下一拍按拍号取回来告诉她
      const failedActs = results.filter((r) => !r.ok).map((r) => ({ type: String(r.type).slice(0, 24), error: r.error || '' }))
      if (failedActs.length || shaped.unformed.length) append(dir, OUTCOME_FILE, { t: 'outcome', id: newId('oc'), at, moment: arrival.seq, via: 'system', ...(failedActs.length ? { failed: failedActs } : {}), ...(shaped.unformed.length ? { unformed: shaped.unformed, total: shaped.unformedTotal } : {}) })

      const asked = [...results].reverse().find((r) => r.type === 'wake' && r.ok)
      const nextTempo = asked ? { set: true, asked: asked.asked, granted: asked.granted, clamped: asked.clamped, wakeAt: new Date(ms(at) + asked.granted).toISOString() }
        : wakeAt && (!appointment || nobody) ? { set: false, wakeAt, carried: true }   // 先前约的时间还没到，或者到了而这一拍没人想：继续算数
          : { set: false, wakeAt: null }
      // 第六轮复审 F4：这一拍真的摆出来的才算「收过」。回执类（outbox 的 delivered、deeds 的 done/result、
      // 预期的 confirmed/surprise）挤掉时不记 heard，下一拍重新声明、重新争；look 随时能翻到，晚一拍不算丢。
      // 必须看到的类别（越权、knocks、没做成……）不会落选，照原样整批记。
      const wonKeys = new Set(winners.map((w) => w.key))
      const shownIds = (prefixes) => {
        const ids = new Set()
        for (const key of wonKeys) {
          const hit = prefixes.find((p) => key.startsWith(p))
          if (hit) ids.add(key.slice(hit.length))
        }
        return ids
      }
      const heardToRecord = { ...changes.heard }
      {
        const outboxShown = shownIds(['delivered:', 'outcome:outbox:'])
        // 被眼前那句回话盖住的回执：回话摆出来了，就和回执摆出来一样算收过（复审 C1）
        for (const c of g.coveredReceipts || []) if (wonKeys.has(c.by)) outboxShown.add(String(c.id))
        const files = [
          [outbox.FILE, outboxShown, (r) => r.id],
          [deeds.FILE, shownIds(['result:', 'done:', 'outcome:deed:']), (r) => r.id],
          [expectLog.FILE, shownIds(['confirmed:', 'surprise:']), (r) => r.of]
        ]
        for (const [file, ids, of] of files) {
          const rows = changes.heardRows[file]
          if (!rows) continue
          const kept = rows.filter((r) => ids.has(String(of(r)))).map(provenance.heardKey)
          if (kept.length) heardToRecord[file] = kept
          else delete heardToRecord[file]
        }
      }
      const moment = moments.record(dir, {
        ...(last ? {} : { ground: stood }),
        wake: context.wake, seams: seams.map((s) => s.kind), substrate, thinker: kind, stub: kind === 'stub', ...(discard && kind !== 'stub' ? { discarded: true } : {}),
        wrapper: typeof think.wrapper === 'string' ? think.wrapper : 'undeclared', observed: think.observed === true,
        // beside：这一样东西旁边摆了她的哪几条预想（只有记号）——同一条不靠猜的预想不摆第二遍，镜子也只看这个记号
        workspace: winners.map((w) => ({ key: w.key, kind: w.kind, source: w.source, why: w.why, ...(w.shelf ? { shelf: true } : {}), ...(w.re ? { re: w.re } : {}), ...(Array.isArray(w.beside) && w.beside.length ? { beside: w.beside } : {}) })),
        crowded: lost, refused: refusedTotal,
        hand: { had: Boolean(hand), kept: results.some((r) => r.type === 'carry' && r.ok) },
        thought: { had: Boolean(shaped.thought), kept: thoughtKept },
        // 此刻里只有结构：做了哪一种、成没成、指着哪一行。没做成的原因不在这里（见 OUTCOME_FILE）
        acts: results.map(({ type, ok, ref, name, state, what, asked: wanted, granted, clamped }) => ({ type, ok, ...(ref ? { ref } : {}), ...(name ? { name, state } : {}), ...(what ? { what } : {}), ...(type === 'wake' && ok ? { asked: wanted, granted, clamped } : {}) })),
        looks: results.filter((r) => r.type === 'look' && r.ok).map((r) => r.what),
        dropped: shaped.dropped,
        ...(shaped.unformedTotal ? { unformed: shaped.unformedTotal } : {}),
        ...(unbacked ? { unbacked } : {}),
        ...(Object.keys(outsideIds).length ? { outside: outsideIds } : {}),
        // 这一拍告诉过她的不算数的行、收过的外面的行（只有记号）：同一行不说两遍、不收两遍
        // 没人想的那一拍不记：下一拍从上一次有人想的那一拍算起，把这些重新收一遍、重新说一遍
        ...(!nobody && !off.has('body') && Object.keys(changes.noticed).length ? { noticed: changes.noticed } : {}),
        ...(!nobody && Object.keys(heardToRecord).length ? { heard: heardToRecord } : {}),
        ...(nobody && g.headOff ? { headOff: g.headOff } : {}),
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
      // 这一拍留下了什么要宿主再来敲门的：她要翻的记录、没做成 / 没成形的那几样（下一拍要告诉她）
      const owing = []
      // 没想成（接口挂了、回答不成形）：请宿主再来。桩和没收下的剧本不算——那是宿主自己选的想者，再来多少次也没有人想
      if (thinkState === 'failed' || thinkState === 'invalid') owing.push('unthought')
      if (results.some((r) => r.type === 'look' && r.ok)) owing.push('looked')
      if (!off.has('outcome') && (failedActs.length || shaped.unformed.length)) owing.push('outcome')
      const owed = discard ? null : owedTo(dir, { at: moment.at, now: owing, sw: switches.state(dir), chain: [...all, moment], seq: arrival.seq, off, declined: attention.standing(dir, arrival.seq + 1).declined })
      return { ok: true, moment, context, acts: results, carried: carriedOut ? carriedOut.text : '', next: nextTempo.wakeAt ? { at: nextTempo.wakeAt, inMs: Math.max(0, ms(nextTempo.wakeAt) - ms(moment.at)) } : null, owed, wantsSleep: results.some((r) => r.type === 'sleep' && r.ok) }
    })
  } finally {
    release()
  }
}
