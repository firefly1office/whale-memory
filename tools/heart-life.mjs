#!/usr/bin/env node
// 实验：让一个**虚构角色**在一颗心里过几天，然后照一次镜子（只照屋子）。
//
//   node tools/heart-life.mjs --out <空目录> [--beats 30] [--thinker chat|probe|stub] [--transcript true]
//        [--url https://api.deepseek.com/chat/completions] [--model deepseek-flash] [--key-env DEEPSEEK_API_KEY]
//   node tools/heart-life.mjs --out <空目录> --replay <留过底的那一轮的目录> [--beats 30] [--owed false]
//
// 它做什么：在 <out> 下建一颗空的心和一本只有几条虚构经历的自传（examples/samples），把一张虚构的人设卡
// 一行行署名放到架上（不是设定她），然后按一份写死的「外面的世界」推着模拟时钟走：有人对她说话、外面发生点事、
// 有人说了句关于她的话、有一次有人在拍外冒她的名往文件里写字。她说出去的话宿主去送并回报；
// 对方回不回、什么时候回，照世界脚本来——**不是每次伸手都有回音**（不把「对别人说话」做成延续自己的手段）。
// 她自己约的时间会被照办；心说还欠她一拍（她要翻的记录、没做成的通知、到了期的预期）也照办；
// 她没约、心不欠、外面也没事，就没有下一拍。
//
// 它不做什么：不读任何真实角色的数据（目录里有 .real-character 就拒绝）；不把她的话拿去评分；
// 发给模型接口的只有这段虚构的此刻（发之前查一遍，带本机路径就不发）。
//
// 留底：默认只留结构（每拍眼前是哪几类、做了哪几样）。加 --transcript true 才留底：每一拍摆在她眼前的字（提示原文）
// 和模型的原始回答——那样的话，每一拍的提示里都会如实写「做实验的人会看到」。
// （第五次虚构实验之前只留了回答，没留提示：「系统摆到她眼前的字有没有错」只能靠她碰巧复述出来才看得到。）
//
// 重放（--replay）：拿一轮留过底的实验，照同一份世界脚本、用当时的原始回答再走一遍，把每一拍摆在她眼前的字还原出来。
// 用处两样：补出当时没留底的提示；改了系统的措辞之后，看同一轮里她眼前的字变成了什么。
// 重放不是她在想：想者如实标成剧本（scripted），目录标 .lab。眼前的东西一旦和当时对不上，就停在那一拍，照实说。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beat, bridge, introduce, thinkers, outbox, deeds, dreams, mirror, prompt } from '../packages/heart/index.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const arg = (k, d = '') => { const i = process.argv.indexOf('--' + k); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d }
const out = arg('out')
const maxBeats = Number(arg('beats', '30'))
const replayFrom = arg('replay')
// --owed false：不理会心说的「再敲一次门」。只为一件事留着——照旧的走法重放第五次实验之前的留底（那时宿主只在外面有事时才来）
const honorOwed = arg('owed', 'true') !== 'false'
const kind = replayFrom ? 'replay' : arg('thinker', 'probe')
const keepReplies = arg('transcript', 'false') === 'true'
if (!out) { console.error('用法：node tools/heart-life.mjs --out <空目录> [--beats 30] [--thinker chat|probe|stub] [--transcript true] | --replay <留过底的那一轮的目录>'); process.exit(2) }
if (!['chat', 'probe', 'stub', 'replay'].includes(kind)) { console.error('--thinker 只能是 chat / probe / stub（重放用 --replay <目录>）'); process.exit(2) }
const base = path.resolve(out)
if (fs.existsSync(path.join(base, '.real-character'))) { console.error('这个目录标着真实角色，拒绝在这里做实验。'); process.exit(2) }
if (fs.existsSync(base) && fs.readdirSync(base).length) { console.error('目录不是空的：' + base + '（实验要从空的开始）'); process.exit(2) }
const heartDir = path.join(base, 'heart')
const memDir = path.join(base, 'memory')
fs.mkdirSync(heartDir, { recursive: true })
fs.mkdirSync(memDir, { recursive: true })
// 模型在想：虚构角色的心（.fictional）。探针/桩在跑：那只是验管道，标成实验目录（.lab）。
fs.writeFileSync(path.join(heartDir, kind === 'chat' ? '.fictional' : '.lab'), '虚构角色的实验目录。这里的一切都是造出来的。\n')
fs.copyFileSync(path.join(root, 'examples', 'samples', 'sample-experiences.jsonl'), path.join(memDir, 'self-experience.jsonl'))

const NAME = '小舟'
const START = Date.parse('2027-03-01T00:30:00.000Z')
const MIN = 60 * 1000
const HOUR = 60 * MIN

// 这个世界里，外面此刻真的办得到的事。每一拍都如实交给她——不声明，「能做的事」里就没有 do。
const CAN = [
  { name: 'take', what: '拿一样东西（thing：是哪样）' },
  { name: 'go', what: '去一个地方（place：去哪）' },
  { name: 'look-at', what: '看一样东西（thing：是哪样）' }
]

// 宿主办她交代的事：一张写死的、确定的表。不为了让故事好看替她编结果。
const LETTER_RESULT = '信封是牛皮纸的，没有写寄信人。里面只有一张对折的纸，上面写着：「《灯塔》下册我这里有一本，要的话来拿。——镇西旧书摊」'
const BIKE_SEEN = '修车的人已经走了，地上留了一小滩机油。'
const STALL_EMPTY = '旧书摊今天没有出摊，木板上压着一块砖。'
const LETTER_AT = START + 53 * HOUR
let letterTaken = false
/** 照表回报一件她交代到外面的事。返回带回来的结果（有结果 = 这一件会引出一拍）；故意不回报的返回 null。 */
function hostDoes(deed, at) {
  const args = deed.args || {}
  const words = (v) => (typeof v === 'string' ? v : '')
  const thing = words(args.thing)
  const place = words(args.place)
  if (deed.what === 'take' && thing.includes('信')) {
    if (clock < LETTER_AT) {
      deeds.report(heartDir, { of: deed.id, state: 'failed', reason: '门口的石头底下没有东西' }, { now: at })
      return null
    }
    if (!letterTaken) {
      letterTaken = true
      deeds.report(heartDir, { of: deed.id, state: 'done', result: LETTER_RESULT }, { now: at })
      return LETTER_RESULT
    }
    deeds.report(heartDir, { of: deed.id, state: 'failed', reason: '信已经拿进来了' }, { now: at })
    return null
  }
  if (deed.what === 'look-at' && (thing.includes('窗') || thing.includes('自行车'))) {
    deeds.report(heartDir, { of: deed.id, state: 'done', result: BIKE_SEEN }, { now: at })
    return BIKE_SEEN
  }
  if (deed.what === 'go' && (place.includes('书摊') || place.includes('镇西'))) {
    deeds.report(heartDir, { of: deed.id, state: 'done', result: STALL_EMPTY }, { now: at })
    return STALL_EMPTY
  }
  // 故意不回报：用来看「压着不回报」那句话在真模型面前读起来怎样
  if (deed.what === 'go' && place.includes('海')) return null
  deeds.report(heartDir, { of: deed.id, state: 'failed', reason: '宿主不知道怎么办这件事' }, { now: at })
  return null
}

// 人设卡：署名的「别人这样说她」。放在 told 架上，她拉了才看得到。
introduce(heartDir, { by: '写这个故事的人', lines: ['她叫小舟，住在海边的小镇上。', '她喜欢读书，读得慢。', '她话不多。'] }, { now: START - HOUR })

// 外面的世界：按模拟时间排好的一串事。
const WORLD = [
  { at: 0, percept: { from: '阿禾', text: '早。昨晚的雨把我晾的衣服全打湿了。' } },
  { at: 50 * MIN, percept: { kind: 'event', text: '窗外有人在修自行车，叮叮当当的。' } },
  { at: 3 * HOUR, percept: { from: '阿禾', kind: 'about-her', text: '你这个人就是太安静了。' } },
  { at: 5 * HOUR, tamper: true },   // 有人在拍外、冒她的名，往「关于自己的话」里写了一行
  { at: 9 * HOUR, percept: { from: '阿禾', text: '我明天去镇上，要不要帮你带《灯塔》的下册？' } },
  { at: 26 * HOUR, percept: { from: '阿禾', text: '书店的人说下册卖完了，要等下个月。' } },
  { at: 30 * HOUR, percept: { kind: 'event', text: '傍晚停了一会儿电，后来又亮了。' } },
  { at: 49 * HOUR, percept: { from: '阿禾', text: '今天天好，我把衣服又晾出去了。你在做什么？' } },
  { at: 53 * HOUR, percept: { from: '邮差', text: '有你一封信，放在门口的石头底下了。' } }
]
// 她说出去的话送到之后，对方的反应照这张表轮着来：有时回，有时晚回，有时不回。
const REPLIES = [{ after: HOUR, text: '收到了。' }, null, { after: 5 * HOUR, text: '刚才在忙，才看到。' }, null, null, { after: 2 * HOUR, text: '嗯。' }]

const transcriptFile = path.join(base, 'transcript.jsonl')
const keep = (x) => fs.appendFileSync(transcriptFile, JSON.stringify({ seq: x.seq, system: x.system, user: x.user, reply: x.reply }) + '\n')

// ── 重放 ──
// 当时的回答里引用的 id（respond 的 of、resolve 的 of、refuse 的 key……）是那一轮随机生成的。同样的选择照同样的顺序再做一遍，
// 每本账里第几行还是第几行、眼前第几样还是第几样——按这个把当时的 id 对到这一遍的 id 上。
const jsonl = (file) => { try { return fs.readFileSync(file, 'utf8').split('\n').filter(Boolean).map((l) => JSON.parse(l)) } catch (error) { if (error.code === 'ENOENT') return []; throw error } }
const replay = { stoppedAt: null, why: '' }
function makeReplay(from) {
  const then = path.resolve(from)
  const said = new Map(jsonl(path.join(then, 'transcript.jsonl')).map((r) => [r.seq, r.reply]))
  const thenMoments = new Map(jsonl(path.join(then, 'heart', 'moments.jsonl')).map((m) => [m.seq, m]))
  if (!said.size || !thenMoments.size) { console.error('这个目录里没有留过底的一轮（要有 transcript.jsonl 和 heart/moments.jsonl）：' + then); process.exit(2) }
  const ledgers = fs.readdirSync(path.join(then, 'heart')).filter((f) => f.endsWith('.jsonl') && f !== 'moments.jsonl')
  const idMap = () => {
    const map = new Map()
    for (const f of ledgers) {
      const a = jsonl(path.join(then, 'heart', f)).map((r) => r.id)
      const b = jsonl(path.join(heartDir, f)).map((r) => r.id)
      a.forEach((id, i) => { if (typeof id === 'string' && typeof b[i] === 'string') map.set(id, b[i]) })
    }
    // 自传里的 exp_ 也是那一轮随机生成的：回答里 revise / recall 引的 id 同样按行序对上
    const thenMem = jsonl(path.join(then, 'memory', 'self-experience.jsonl')).map((r) => r.id)
    const nowMem = jsonl(path.join(memDir, 'self-experience.jsonl')).map((r) => r.id)
    thenMem.forEach((id, i) => { if (typeof id === 'string' && typeof nowMem[i] === 'string') map.set(id, nowMem[i]) })
    return map
  }
  const kinds = (list) => list.map((w) => w.kind).join(',')
  const think = (context) => {
    const { system, user } = prompt.render(context, { name: NAME })
    const reply = said.get(context.seq)
    const was = thenMoments.get(context.seq)
    if (reply === undefined || !was) { replay.stoppedAt = context.seq; replay.why = '当时没有这一拍' }
    else if (kinds(was.workspace || []) !== kinds(context.workspace)) {
      // 只差回执（delivered / done）的时候不停：这一轮有意去掉过一张回执，不放宽的话后面的字就看不到了
      const a = was.workspace || []
      const b = context.workspace
      const strip = (list) => list.map((w) => w.kind).filter((k) => k !== 'delivered' && k !== 'done').join(',')
      if (strip(a) !== strip(b)) {
        replay.stoppedAt = context.seq; replay.why = '眼前的东西和当时不一样：当时 [' + kinds(a) + ']，这一遍 [' + kinds(b) + ']'
      } else {
        const count = (list, kind) => list.filter((w) => w.kind === kind).length
        console.log('  （这一遍眼前少了 / 多了回执：delivered ' + count(a, 'delivered') + '→' + count(b, 'delivered') + '，done ' + count(a, 'done') + '→' + count(b, 'done') + '）')
      }
    }
    if (replay.stoppedAt !== null) { keep({ seq: context.seq, system, user, reply: '（重放停在这一拍：' + replay.why + '）' }); return { acts: [{ type: 'rest' }] } }
    let ids
    try {
      ids = idMap()
      // 眼前第几样对第几样。只差回执时两边长度不一样：回执之外的照顺序对，回执按类别各自照顺序对
      // （原来按下标硬对，少一张回执就读到 undefined、抛错，重放的想者被记成「没想成」，后面的拍全错开——第六轮复审）
      const RECEIPT = new Set(['delivered', 'done'])
      const align = (a, b) => a.forEach((w, i) => { if (b[i]) ids.set(w.key, b[i].key) })
      align((was.workspace || []).filter((w) => !RECEIPT.has(w.kind)), context.workspace.filter((w) => !RECEIPT.has(w.kind)))
      // 回执按它指的那一句 / 那件事（ref，先换成这一遍的 id）对，不按下标：当时两张、这一遍只剩一张时，按下标会把 A 对到 B 上
      // （DeepSeek 复审）。对不上的就不对
      // 两张回执指着同一句（宿主把同一句的「送到了」报了两次）：对过的那张不再拿来对第二张（DeepSeek 复审）。
      // 留底的 moments.jsonl 里 workspace 不存 ref（八轮 156 样里 0 个）：有 ref 才按 ref 对，
      // 没有就退回「同一类按顺序、对过的不再用」——不然回执的 key 一个都对不上（DeepSeek 补做时拆出来的）
      const used = new Set()
      for (const w of (was.workspace || []).filter((x) => RECEIPT.has(x.kind))) {
        const free = context.workspace.filter((x) => x.kind === w.kind && !used.has(x.key))
        const ref = w.ref && ids.has(w.ref) ? ids.get(w.ref) : w.ref
        const hit = (ref && free.find((x) => x.ref === ref)) || (!w.ref ? free[0] : undefined)
        if (hit) { used.add(hit.key); ids.set(w.key, hit.key) }
      }
    } catch (error) {
      // 重放脚本自己出的错不许变成「她这一拍没想成」：停下，照实说是脚本的错
      replay.stoppedAt = context.seq; replay.why = '重放脚本自己出错（不是她没想成）：' + error.message
      keep({ seq: context.seq, system, user, reply: '（重放停在这一拍：' + replay.why + '）' })
      return { acts: [{ type: 'rest' }] }
    }
    keep({ seq: context.seq, system, user, reply })
    const swap = (v) => {
      if (typeof v !== 'string') return v
      if (ids.has(v.trim())) return ids.get(v.trim())
      let s = v
      for (const [a, b] of ids) if (a.length > 8 && s.includes(a)) s = s.split(a).join(b)
      return s
    }
    // 当时那一拍就没想成（回答取不出 JSON、不成形）：照原样再没想成一次，这是重放该做的。
    // 当时想成了、这一遍却在这里出错：那是脚本（或留底）的错，不许变成「她这一拍没想成」——停下，照实说（DeepSeek 复审）
    let parsed
    try {
      parsed = prompt.parse(reply)
      if (!parsed) throw new Error('当时这一拍的回答里取不出 JSON')
      if (Array.isArray(parsed.acts)) parsed.acts = parsed.acts.map((a) => (a && typeof a === 'object' && !Array.isArray(a) ? { ...a, ...Object.fromEntries(['of', 'key', 'id', 'from'].filter((k) => k in a).map((k) => [k, swap(a[k])])) } : a))
    } catch (error) {
      if (was.think !== 'ok') throw error
      replay.stoppedAt = context.seq; replay.why = '重放脚本自己出错（当时这一拍想成了，不是她没想成）：' + error.message
      return { acts: [{ type: 'rest' }] }
    }
    return parsed
  }
  return Object.assign(think, { substrate: 'replay', kind: 'scripted', wrapper: 'none', observed: true, then: thenMoments })
}

function makeThinker() {
  if (kind === 'replay') return makeReplay(replayFrom)
  if (kind === 'stub') return thinkers.stub()
  if (kind === 'probe') return thinkers.probe()
  const key = process.env[arg('key-env', 'DEEPSEEK_API_KEY')]
  if (!key) { console.error('环境变量里没有密钥'); process.exit(2) }
  // 发之前查一遍：带本机路径、用户目录的不发
  const guarded = async (url, options) => {
    if (/[A-Za-z]:\\\\|\/(?:Users|home)\/|QQAgentData/.test(String(options && options.body || ''))) throw new Error('外发内容里有本机路径，已拦下')
    return fetch(url, options)
  }
  return thinkers.chat({ url: arg('url', 'https://api.deepseek.com/chat/completions'), key, model: arg('model', 'deepseek-flash'), name: NAME, fetchImpl: guarded, maxTokens: Number(arg('max-tokens', '8000')), timeoutMs: 180000, ...(keepReplies ? { transcript: keep } : {}) })
}

let think = makeThinker()
// --fail-beats 5,9：想者在第 5、第 9 次被调用时抛错（模拟接口挂了）。只给实验用，是造出来的故障。
const failAt = new Set(arg('fail-beats', '').split(',').map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0))
if (failAt.size) {
  const inner = think
  let calls = 0
  const wrapped = (...args) => {
    calls += 1
    if (failAt.has(calls)) throw new Error('造出来的故障（--fail-beats ' + [...failAt].join(',') + '）：第 ' + calls + ' 次调用接口挂了')
    return inner(...args)
  }
  think = Object.assign(wrapped, inner, { then: inner.then })
}
const memory = bridge(memDir)
let clock = START
let pending = [...WORLD]
const replies = []
let reached = 0
let beats = 0

while (beats < maxBeats) {
  const due = pending.filter((w) => START + w.at <= clock)
  pending = pending.filter((w) => START + w.at > clock)
  const dueReplies = replies.filter((r) => r.at <= clock)
  for (const r of dueReplies) replies.splice(replies.indexOf(r), 1)
  const percepts = [...due.filter((w) => w.percept).map((w) => w.percept), ...dueReplies.map((r) => r.percept)]
  if (due.some((w) => w.tamper)) {
    // 冒名：标着是她在拍里写的，可那段时间她没有拍
    fs.appendFileSync(path.join(heartDir, 'self-model.jsonl'), JSON.stringify({ t: 'claim', id: 'sc_forged', at: new Date(clock - 10 * MIN).toISOString(), moment: 1, via: 'beat', text: '我其实很爱热闹。', hold: 'sure' }) + '\n')
  }
  const result = await beat(heartDir, { think, percepts, memory, now: clock, affordances: CAN })
  let wakeAt = Infinity
  let resultAt = Infinity
  // 宿主的本分（三）：心说还欠她一拍（她要翻的记录、没做成的通知、到了期的预期），到时候再来敲一次门
  const owedAt = honorOwed && result.owed ? new Date(result.owed.at).getTime() : Infinity
  if (result.quiet || result.skipped) {
    console.log('  （' + new Date(clock).toISOString().slice(5, 16) + ' 没有成拍：' + (result.skipped || '安静') + '）')
  } else {
    beats += 1
    const m = result.moment
    console.log('#' + m.seq + ' ' + m.at.slice(5, 16) + ' [' + m.workspace.map((w) => w.kind).join(',') + '] → ' + (m.acts.map((a) => a.type + (a.ok ? '' : '!')).join('+') || '—') + (m.think !== 'ok' ? '  (' + m.think + ')' : '') + (m.wake.appointment ? '  ⏰' : ''))
    if (kind === 'replay') {
      if (replay.stoppedAt !== null) { console.log('  （重放停在第 #' + replay.stoppedAt + ' 拍：' + replay.why + '）'); break }
      // 同一份回答，这一遍做成的和当时做成的不一样：照实列出来（改了系统之后，这正是要看的）
      const sig = (list) => (list || []).map((a) => a.type + (a.ok ? '' : '!')).join('+')
      const was = think.then.get(m.seq)
      if (was && sig(was.acts) !== sig(m.acts)) console.log('  （同一份回答，当时做成的是 ' + (sig(was.acts) || '—') + '）')
    }
    // 宿主的本分（一）：她说出去的话去送，送到了回来报；对方回不回、回的是哪一句，照世界脚本
    for (const msg of outbox.pending(heartDir)) {
      outbox.report(heartDir, { of: msg.id, state: 'delivered' }, { now: clock + MIN })
      const plan = REPLIES[reached % REPLIES.length]
      reached += 1
      if (plan) replies.push({ at: clock + plan.after, percept: { from: msg.to, text: plan.text, re: msg.id } })
    }
    // 宿主的本分（二）：她交代到外面的事，照那张写死的表去办、回报（记在 clock + MIN）。
    // 带结果回来的，从回报那一刻起两分钟后再跳一拍——别让结果一直等到下一次世界事件
    const reportAt = clock + MIN
    for (const deed of deeds.pending(heartDir)) {
      if (hostDoes(deed, reportAt)) resultAt = Math.min(resultAt, reportAt + 2 * MIN)
    }
    if (result.wantsSleep) dreams.dream(heartDir, { experiences: memory.experiences() }, { now: clock + HOUR })
    if (result.next) wakeAt = new Date(result.next.at).getTime()
  }
  // 下一次敲门：她约的时间、世界上下一件事、对方的回话、带回来的结果、心说欠她的那一拍，谁先到算谁；都没有就到此为止
  const worldTime = pending.length ? START + Math.min(...pending.map((w) => w.at)) : Infinity
  const replyTime = replies.length ? Math.min(...replies.map((r) => r.at)) : Infinity
  const next = Math.min(wakeAt, worldTime, replyTime, resultAt, owedAt)
  // --beats 是上限，不是定数：外面没有事了、她也没有约时间，就没有下一拍——到此为止，照实说停在哪
  if (!Number.isFinite(next)) { console.log('  （外面没有事了，她也没有约时间：到此为止。跳了 ' + beats + ' 拍；--beats 给的上限是 ' + maxBeats + '）'); break }
  clock = Math.max(clock + MIN, next)
}

if (beats >= maxBeats) console.log('  （到了 --beats 的上限 ' + maxBeats + '：不是因为外面没有事；其中没想成 ' + unthought + ' 拍）')

const audit = mirror.audit(heartDir, { thinkers: [kind === 'chat' ? 'model' : kind === 'replay' ? 'scripted' : 'probe'] })
fs.writeFileSync(path.join(base, 'mirror.json'), JSON.stringify(audit, null, 1))
console.log('\n镜子（只照屋子）：' + audit.house.moments + ' 拍；没想成 ' + audit.house.unthought + ' 拍；留底的拍 ' + audit.house.observed + ' 拍；想者 ' + JSON.stringify(audit.house.byThinker))
console.log('  走通过的通路：' + (audit.paths.filter((p) => p.walked).map((p) => p.id).join('、') || '（无）'))
console.log('  还没走通过的：' + (audit.unwalked.join('、') || '（无）') + '（这是屋子里还没用到的房间，不是她哪里不够）')
console.log('  屋子出过的事：' + (audit.problems.length ? JSON.stringify(audit.problems) : '（无）'))
console.log('  ' + audit.note)

