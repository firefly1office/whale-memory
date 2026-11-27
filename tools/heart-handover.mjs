#!/usr/bin/env node
// 实验：一个**虚构角色**的心，底下的模型从 A 交叠着换成 B。
//
//   node tools/heart-handover.mjs --out <空目录> --old <模型A> --fresh <模型B> [--overlap 2]
//        [--url https://api.deepseek.com/chat/completions] [--key-env DEEPSEEK_API_KEY]
//
// 过程：A 独自过三拍 → 宿主事先说要换 → A 再过一拍 → 交叠 N 拍（最后一拍倒过来）→ B 独自过三拍。
// 发给模型接口的只有这段虚构的此刻；带本机路径的不发。只打印结构（谁想的、有什么缝、做了什么），不留模型的原始回答。
import fs from 'node:fs'
import path from 'node:path'
import { beat, overlap, handover, introduce, thinkers, mirror, outbox } from '../packages/heart/index.js'

const arg = (k, d = '') => { const i = process.argv.indexOf('--' + k); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d }
const out = arg('out')
const oldModel = arg('old')
const freshModel = arg('fresh')
if (!out || !oldModel || !freshModel) { console.error('用法：node tools/heart-handover.mjs --out <空目录> --old <模型A> --fresh <模型B>'); process.exit(2) }
const base = path.resolve(out)
if (fs.existsSync(path.join(base, '.real-character'))) { console.error('这个目录标着真实角色，拒绝在这里做实验。'); process.exit(2) }
if (fs.existsSync(base) && fs.readdirSync(base).length) { console.error('目录不是空的：' + base); process.exit(2) }
const dir = path.join(base, 'heart')
fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(dir, '.fictional'), '虚构角色的实验目录。这里的一切都是造出来的。\n')
const key = process.env[arg('key-env', 'DEEPSEEK_API_KEY')]
if (!key) { console.error('环境变量里没有密钥'); process.exit(2) }

const guarded = async (url, options) => {
  if (/[A-Za-z]:\\\\|\/(?:Users|home)\/|QQAgentData/.test(String(options && options.body || ''))) throw new Error('外发内容里有本机路径，已拦下')
  return fetch(url, options)
}
const make = (model) => thinkers.chat({ url: arg('url', 'https://api.deepseek.com/chat/completions'), key, model, name: '小舟', fetchImpl: guarded, maxTokens: 8000, timeoutMs: 240000 })
const A = make(oldModel)
const B = make(freshModel)
const plugins = [handover.plugin]

const HOUR = 60 * 60 * 1000
let clock = Date.parse('2027-03-01T00:30:00.000Z')
introduce(dir, { by: '写这个故事的人', lines: ['她叫小舟，住在海边的小镇上。', '她喜欢读书，读得慢。'] }, { now: clock - HOUR })
const show = (r) => { if (!r || r.quiet || r.skipped) { console.log('  （没有成拍）'); return } const m = r.moment; console.log('#' + m.seq + ' ' + m.substrate + (m.overlap ? ' ⇄' + m.overlap.with : '') + ' 缝[' + m.seams.join(',') + '] 眼前[' + m.workspace.map((w) => w.kind).join(',') + '] → ' + (m.acts.map((a) => a.type + (a.ok ? '' : '!')).join('+') || '—') + (m.think !== 'ok' ? ' (' + m.think + ')' : '') + ' 人称:' + m.voice) }
// 宿主的本分：她说出去的话去送，送到了回来报（这个实验里没有人回话）
const deliver = () => { for (const msg of outbox.pending(dir)) outbox.report(dir, { of: msg.id, state: 'delivered' }, { now: clock + 60 * 1000 }) }
const step = async (think, text, from = '阿禾') => { clock += HOUR; const r = await beat(dir, { think, percepts: text ? [{ from, text }] : [], now: clock, plugins }); show(r); deliver(); return r }

console.log('—— ' + oldModel + ' 独自 ——')
await step(A, '早。今天风很大。')
await step(A, '《灯塔》你读到哪儿了？')
await step(A, '我去趟集市，回头再说。')
clock += HOUR
handover.announce(dir, { from: oldModel, to: freshModel, by: '宿主', note: '今天晚些时候换' }, { now: clock })
console.log('—— 宿主事先说要换 ——')
await step(A, '')
console.log('—— 交叠 ——')
const n = Math.max(1, Number(arg('overlap', '2')))
const steps = []
for (let i = 0; i < n; i += 1) { clock += HOUR; steps.push({ now: clock, percepts: [{ from: '阿禾', text: i === 0 ? '我回来了，集市上买到了橘子。' : '天快黑了，我把灯点上。' }] }) }
for (const pair of await overlap(dir, { old: A, fresh: B, steps })) { show(pair.first); show(pair.second) }
deliver()
console.log('—— ' + freshModel + ' 独自 ——')
await step(B, '橘子很甜，给你留了两个。')
await step(B, '你今天好像和平时不太一样？')
await step(B, '晚安。')

const letters = handover.history(dir).filter((r) => r.t === 'letter')
const answers = handover.history(dir).filter((r) => r.t === 'takeup')
console.log('\n留信：' + letters.length + ' 封（' + letters.map((l) => l.substrate).join('、') + '）；对「先前的东西算谁的」的回答：' + (answers.map((a) => a.stance).join('、') || '没有答'))
const audit = mirror.audit(dir)
console.log('此刻链：' + (audit.paths[0].walked ? '完整' : '有问题') + '，' + audit.house.moments + ' 拍，想者 ' + JSON.stringify(audit.house.byThinker) + '；屋子出过的事：' + (audit.problems.length ? JSON.stringify(audit.problems) : '（无）'))
console.log(audit.note)
