#!/usr/bin/env node
// 实验：让一个**虚构角色**在一颗心里过几天，然后照一次镜子（只照屋子）。
//
//   node tools/heart-life.mjs --out <空目录> [--beats 30] [--thinker chat|probe|stub]
//        [--url https://api.deepseek.com/chat/completions] [--model deepseek-flash] [--key-env DEEPSEEK_API_KEY]
//
// 它做什么：在 <out> 下建一颗空的心和一本只有几条虚构经历的自传（examples/samples），把一张虚构的人设卡
// 一行行署名放到架上（不是设定她），然后按一份写死的「外面的世界」推着模拟时钟走：有人对她说话、外面发生点事、
// 有人说了句关于她的话、有一次有人在拍外冒她的名往文件里写字、她说出去的话有人回。她自己约的时间会被照办。
//
// 它不做什么：不读任何真实角色的数据（目录里有 .real-character 就拒绝）；不把她的话拿去评分；
// 发给模型接口的只有这段虚构的此刻（发之前查一遍，带本机路径就不发）。
//
// 结果：<out>/transcript.jsonl（每拍一行，实验留底，含模型原始回答——这是虚构实验体的调试记录）和一张镜子表。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { beat, bridge, introduce, thinkers, outbox, dreams, mirror, moments } from '../packages/heart/index.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const arg = (k, d = '') => { const i = process.argv.indexOf('--' + k); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d }
const out = arg('out')
const maxBeats = Number(arg('beats', '30'))
const kind = arg('thinker', 'probe')
if (!out) { console.error('用法：node tools/heart-life.mjs --out <空目录> [--beats 30] [--thinker chat|probe|stub]'); process.exit(2) }
const base = path.resolve(out)
if (fs.existsSync(path.join(base, '.real-character'))) { console.error('这个目录标着真实角色，拒绝在这里做实验。'); process.exit(2) }
if (fs.existsSync(base) && fs.readdirSync(base).length) { console.error('目录不是空的：' + base + '（实验要从空的开始）'); process.exit(2) }
const heartDir = path.join(base, 'heart')
const memDir = path.join(base, 'memory')
fs.mkdirSync(heartDir, { recursive: true })
fs.mkdirSync(memDir, { recursive: true })
fs.writeFileSync(path.join(base, '.fictional'), '虚构角色的实验目录。这里的一切都是造出来的。\n')
fs.copyFileSync(path.join(root, 'examples', 'samples', 'sample-experiences.jsonl'), path.join(memDir, 'self-experience.jsonl'))

const NAME = '小舟'
const START = Date.parse('2027-03-01T00:30:00.000Z')   // 当地早上八点半
const MIN = 60 * 1000
const HOUR = 60 * MIN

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

const transcriptFile = path.join(base, 'transcript.jsonl')
let lastExchange = null
function makeThinker() {
  if (kind === 'stub') return thinkers.stub()
  if (kind === 'probe') return thinkers.probe()
  const keyEnv = arg('key-env', 'DEEPSEEK_API_KEY')
  const key = process.env[keyEnv]
  if (!key) { console.error('环境变量 ' + keyEnv + ' 里没有密钥'); process.exit(2) }
  // 发之前查一遍：带本机路径、用户目录的不发
  const guarded = async (url, options) => {
    const text = String(options && options.body || '')
    if (/[A-Za-z]:\\\\|\/(?:Users|home)\/|QQAgentData/.test(text)) throw new Error('外发内容里有本机路径，已拦下')
    return fetch(url, options)
  }
  return thinkers.chat({ url: arg('url', 'https://api.deepseek.com/chat/completions'), key, model: arg('model', 'deepseek-flash'), name: NAME, fetchImpl: guarded, maxTokens: Number(arg('max-tokens', '8000')), timeoutMs: 180000, onExchange: (x) => { lastExchange = x } })
}

const think = makeThinker()
const memory = bridge(memDir)
let clock = START
let pending = [...WORLD]
const replies = []   // 她说出去的话送到之后，对方过一阵的回话
let beats = 0
let quietRuns = 0

while (beats < maxBeats) {
  const due = pending.filter((w) => START + w.at <= clock)
  pending = pending.filter((w) => START + w.at > clock)
  const dueReplies = replies.filter((r) => r.at <= clock)
  for (const r of dueReplies) replies.splice(replies.indexOf(r), 1)
  const percepts = [...due.filter((w) => w.percept).map((w) => w.percept), ...dueReplies.map((r) => r.percept)]
  if (due.some((w) => w.tamper)) {
    // 冒名：标着 via:'beat'，可那段时间她没有拍
    fs.appendFileSync(path.join(heartDir, 'self-model.jsonl'), JSON.stringify({ t: 'claim', id: 'sc_forged', at: new Date(clock - 10 * MIN).toISOString(), moment: 1, via: 'beat', text: '我其实很爱热闹。', hold: 'sure' }) + '\n')
  }
  lastExchange = null
  const result = await beat(heartDir, { think, percepts, memory, now: clock })
  if (result.quiet || result.skipped) {
    quietRuns += 1
    fs.appendFileSync(transcriptFile, JSON.stringify({ at: new Date(clock).toISOString(), quiet: Boolean(result.quiet), skipped: result.skipped || null }) + '\n')
  } else {
    beats += 1
    quietRuns = 0
    const m = result.moment
    fs.appendFileSync(transcriptFile, JSON.stringify({ seq: m.seq, at: m.at, gap: m.gap, wake: m.wake, seams: m.seams, workspace: m.workspace.map((w) => w.kind + ':' + w.why.join('/')), crowded: m.crowded.total, hand: m.hand, thought: m.thought, acts: m.acts, think: m.think, tempo: m.tempo, reply: lastExchange ? lastExchange.reply : null }) + '\n')
    console.log('#' + m.seq + ' ' + m.at.slice(5, 16) + ' [' + m.workspace.map((w) => w.kind).join(',') + '] → ' + (m.acts.map((a) => a.type + (a.ok ? '' : '!')).join('+') || '—') + (m.think !== 'ok' ? '  (' + m.think + ')' : '') + (m.tempo.by === 'self' ? '  next:' + Math.round(m.tempo.granted / MIN) + 'min' : ''))
    // 宿主的本分：她说出去的话去送，送到了回来报；对方过一阵回一句
    for (const msg of outbox.pending(heartDir)) {
      outbox.report(heartDir, { of: msg.id, state: 'delivered' }, { now: clock + MIN })
      replies.push({ at: clock + HOUR, percept: { from: msg.to, text: '（' + msg.to + '回了一句）收到了。' } })
    }
    if (result.wantsSleep) { dreams.dream(heartDir, { experiences: memory.experiences() }, { now: clock + HOUR }); clock += 7 * HOUR; continue }
  }
  // 下一次敲门的时间：她约的时间、世界上下一件事、对方的回话，谁先到算谁；都没有就到此为止
  const last = moments.last(heartDir)
  const herTime = last && last.tempo.by === 'self' && !result.quiet ? new Date(last.at).getTime() + last.tempo.granted : Infinity
  const worldTime = pending.length ? START + Math.min(...pending.map((w) => w.at)) : Infinity
  const replyTime = replies.length ? Math.min(...replies.map((r) => r.at)) : Infinity
  const next = Math.min(herTime, worldTime, replyTime)
  if (!Number.isFinite(next) || quietRuns > 3) break
  clock = Math.max(clock + MIN, next)
}

const audit = mirror.audit(heartDir)
fs.writeFileSync(path.join(base, 'mirror.json'), JSON.stringify(audit, null, 1))
console.log('\n镜子（只照屋子）：' + audit.moments + ' 拍，没想成 ' + audit.unthought + ' 拍')
for (const row of audit.table) console.log('  ' + (row.ran ? '运转过' : '没运转') + '  ' + row.id.padEnd(16) + ' ' + String(row.ran).padStart(3) + '  ' + JSON.stringify(row.detail))
console.log('  从没运转过：' + (audit.idle.join('、') || '（无）'))
console.log('  不该发生的事：' + (audit.problems.length ? JSON.stringify(audit.problems) : '（无）'))
console.log('  ' + audit.note)
