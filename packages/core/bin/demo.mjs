#!/usr/bin/env node
// 一分钟演示：写一条经历 → 改主意 → 现在读 → 翻回改主意之前。
// 只用一个临时目录，不读你已有的数据；演示结束就删掉。
// 时间被固定成示例日期（2026-11-14 / 16），所以输出里的“两天后”是真的两天，不是话术。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import * as exp from '../lib/self-experience.js'
import { readEnv } from '../lib/env.js'

const args = process.argv.slice(2)
const lang = (args.find((a) => a.startsWith('--lang='))?.slice(7)
  || (args.includes('--lang') ? args[args.indexOf('--lang') + 1] : '')
  || readEnv('LANG')
  || 'zh') === 'en' ? 'en' : 'zh'
const keep = args.includes('--keep')
const color = process.stdout.isTTY && !process.env.NO_COLOR && !args.includes('--no-color')

const c = (code, text) => color ? `\u001b[${code}m${text}\u001b[0m` : text
const dim = (s) => c('2', s)
const bold = (s) => c('1', s)
const cyan = (s) => c('36', s)
const yellow = (s) => c('33', s)

// 演示用时钟：只在 add / revise 时生效，不改变库的行为。
const RealDate = Date
function at(iso) {
  const fixed = new RealDate(iso)
  globalThis.Date = class extends RealDate {
    constructor(...a) { super(...(a.length ? a : [fixed.getTime()])) }
    static now() { return fixed.getTime() }
  }
}
function restoreClock() { globalThis.Date = RealDate }

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'then-later-demo-'))
const T = lang === 'zh' ? {
  intro: '她写下一段经历（示例时间，不是现在）',
  wrote: '写：',
  thought: '当时的想法：',
  laterIntro: '两天后，她改了主意',
  revised: '后来：',
  nowIntro: '现在问她这件事，两个想法都在',
  then: '当时',
  later: '后来',
  asOfIntro: '翻回 11-15 那天问她，只能看见那天之前的自己',
  asOfNote: '（后来的想法还没发生）',
  footer1: '旧的没被删掉，只往后追加。',
  footer2: '演示数据只存在临时目录，结束就删掉；没有碰你的数据。',
  footer3: '接到你自己的角色：https://github.com/firefly1office/then-later',
  text: '读到守灯人一个人守着灯',
  scene: '晚上十一点多，屋里很静，书摊在桌上',
  t1: '我以为守灯人怕黑。',
  t2: '现在觉得，她是在给晚归的船留灯。',
  query: '守灯人怕黑吗'
} : {
  intro: 'She writes down an experience (demo clock, not now)',
  wrote: 'write: ',
  thought: 'what she thought then: ',
  laterIntro: 'Two days later, she changes her mind',
  revised: 'later: ',
  nowIntro: 'Ask her about it now — both thoughts are still there',
  then: 'then',
  later: 'later',
  asOfIntro: 'Rewind to 11-15 and ask: only the self from before that day',
  asOfNote: '(the later thought has not happened yet)',
  footer1: 'Nothing was deleted; the later thought was appended.',
  footer2: 'Demo data lives in a temp directory and is removed on exit. Your data was not touched.',
  footer3: 'Wire it into your own character: https://github.com/firefly1office/then-later',
  text: 'Read the passage where the lighthouse keeper sits alone with the lamp',
  scene: 'A bit after eleven at night, the room very quiet, the book open on the desk',
  t1: 'I assumed the keeper was afraid of the dark.',
  t2: 'Now I think she was keeping the lamp on for the boats that come back late.',
  query: 'was the keeper afraid of the dark'
}

const line = (s = '') => process.stdout.write(s + '\n')
line()
line(dim('$ npx then-later demo'))
line()
line(bold(T.intro))
at('2026-11-14T20:14:00+08:00')
const e = exp.addExperience(dir, { text: T.text, scene: T.scene, thought: T.t1, at: '2026-11-14T20:14:00+08:00' })
restoreClock()
line('  ' + cyan(T.wrote) + e.then.text)
line('  ' + dim(T.thought) + yellow(e.then.thought))
line()
line(bold(T.laterIntro))
at('2026-11-16T09:03:00+08:00')
exp.reviseExperience(dir, { id: e.id, thought: T.t2, reason: '' })
restoreClock()
line('  ' + cyan(T.revised) + yellow(T.t2))
line()
line(bold(T.nowIntro))
const nowView = exp.currentView(dir, e.id)
line('  ' + dim(nowView.then.text))
line('  ' + dim('[' + T.then + '] ') + nowView.then.thought)
for (const l of nowView.later || []) line('  ' + dim('[' + T.later + '] ') + l.thought + dim('  (' + l.day + ')'))
line()
line(bold(T.asOfIntro))
const oldView = exp.currentView(dir, e.id, { asOf: '2026-11-15T23:59:59+08:00' })
line('  ' + dim(oldView.then.text))
line('  ' + dim('[' + T.then + '] ') + oldView.then.thought)
if ((oldView.later || []).length) line('  ' + dim('[' + T.later + '] ') + oldView.later.map((x) => x.thought).join(' / '))
line('  ' + dim(T.asOfNote))
line()
line(dim(T.footer1))
line(dim(T.footer2))
line(dim(T.footer3))
line()
if (keep) line(dim('kept: ' + dir))
else fs.rmSync(dir, { recursive: true, force: true })
void fileURLToPath