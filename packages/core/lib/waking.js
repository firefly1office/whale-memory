// 醒来块：每天第一次被唤醒时，给她一条自己的时间线
import { clipText } from './text-boundary.js'
import fs from 'node:fs'
import path from 'node:path'
import { appendLine } from './append-line.js'
import { withFileLock } from './file-lock.js'
import * as exp from './self-experience.js'
import { assertSealReadable } from './visibility.js'
import { isPrivateScope } from './scope-key.js'
import { withConsistentRead } from './consistent-read.js'
import { joinLines } from './stored-lines.js'

function readJsonl(file) {
  try {
    return fs.readFileSync(file, 'utf8').trim().split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l) } catch { return null } }).filter(Boolean)
  } catch { return [] }
}

function dayStr(d = new Date()) { return d.toLocaleDateString('sv-SE') }

// 只认得出一对一的会话键（private_* / private:* / local_* / local:*）；认不出的一律当成可能有别人在，宁可不给
// 判断本身在 scope-key.js：带群标记的写法（private:group_123、local_group_1……）也不算私聊，
// 醒来块、注入、未说出口抽屉问的是同一个实现。
function mayShow(key, allowGroup) {
  return Boolean(key) && (allowGroup || isPrivateScope(key))
}

// 给宿主用的同一个判断：注入记忆前先问它，别自己写"不是群就行"
export function isPrivateKey(chatKey) {
  return mayShow(String(chatKey || '').trim(), false)
}

// 只读：算出「今天该给她看什么」，不写任何文件
// 调用方确认真的把这段注入了，再调 consumeWaking 记「已展示」
// 安全默认：没有 chatKey、或不是认得出的一对一会话（未显式 allowGroup）→ 返回空
// 醒来块里可能有昨天私下的话，默认不该流到群里
// 醒来块的文字：zh（默认，原样不变）/ en
const WAKE = {
  zh: { head: (d) => '【醒来】今天是 ' + d + '。', yesterday: '昨天你自己的时候：', none: '昨天你没有留下自己的记录。', note: '昨天睡前你给今天留了一句：', unfinished: '- 你还没弄完：', tail: '（这些是记录，不是别人告诉你的。要不要接着想，你自己定。）' },
  en: { head: (d) => '[Waking up] Today is ' + d + '.', yesterday: 'Yesterday, in your own time:', none: 'You left no record of your own yesterday.', note: 'Before sleeping you left a line for today: ', unfinished: '- Still unfinished: ', tail: '(These are your own records, not something someone told you. Whether to keep thinking about them is up to you.)' }
}

// strict：用户显式要看（CLI、MCP、本机服务）时传 true，封存日志坏行之类的读取错误照实抛出去。
// 不传（自动醒来）：读不出来就保持空白——这是契约 §3.2-7 的明确例外（见 contract-v1-zh.md），
// 但会把错误交给 onError(error)，上层据此知道「空」是因为坏行，不是没东西。
export function buildWakingBlock(dataDir, chatKey, { now = new Date(), allowGroup = false, lang = 'zh', strict = false, onError = null } = {}) {
  const W = WAKE[lang === 'en' ? 'en' : 'zh']
  const key = String(chatKey || '').trim()
  if (!mayShow(key, allowGroup)) return ''

  const dir = path.join(dataDir, 'plugin-data', 'biomimetic-memory')
  // 显式读取（strict）：在「今天已经醒来过」这类业务性提前返回之前，先确认封存状态读得出来
  if (strict) assertSealReadable(dir)
  const today = dayStr(now)
  const flag = path.join(dir, 'waking-flags.json')
  let flags = {}
  try { flags = JSON.parse(fs.readFileSync(flag, 'utf8')) } catch {}
  const dedupeKey = key + '|' + today
  if (flags[dedupeKey]) return ''

  // 整个醒来块只算无副作用的展示计划；自动醒来失败仍照契约保持空白。
  try {
    return withConsistentRead(dir, () => {
      // 用合并后的视图：明确想通/暂放的不再进入未完列表；旧库没有状态事件，行为不变
      // 她封存了的经历不出现在醒来块里，昨天的、没弄完的都一样
      const loaded = exp.loadAll(dir)
      const rows = loaded.filter((r) => !r.sealed).map((r) => ({
        day: r.day,
        text: r.then.text,
        unfinished: r.then.unfinished,
        weight: r.weight,
        later: r.later || [],
        state: r.unfinishedState || null
      })).filter((r) => r.text)
      const y = dayStr(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1))
      const yRows = rows.filter((r) => r.day === y)
      const notes = readJsonl(path.join(dir, 'notes-to-tomorrow.jsonl'))
      const lastNote = [...notes].reverse().find((n) => n.day === y)

      const lines = [W.head(today)]
      if (yRows.length) {
        lines.push(W.yesterday)
        for (const r of yRows.slice(-3)) lines.push('- ' + clipText(String(r.text), 60))
      } else {
        lines.push(W.none)
      }
      if (lastNote && lastNote.text) lines.push(W.note + clipText(String(lastNote.text), 120))
      const unfinished = rows.filter((r) => r.unfinished && !(r.state && (r.state.choice === 'done' || r.state.choice === 'shelved'))).slice(-2)
      for (const r of unfinished) lines.push(W.unfinished + clipText(String(r.unfinished), 50))
      lines.push(W.tail)
      return joinLines(lines)
    })
  } catch (error) {
    if (strict) throw error
    if (typeof onError === 'function') onError(error)
    return ''
  }
}

// 确认已展示：写入 flags，之后同一天同一会话不会再出
export function consumeWaking(dataDir, chatKey, { now = new Date(), allowGroup = false } = {}) {
  const key = String(chatKey || '').trim()
  if (!mayShow(key, allowGroup)) return false

  const dir = path.join(dataDir, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(dir, { recursive: true })
  const flag = path.join(dir, 'waking-flags.json')
  let flags = {}
  try { flags = JSON.parse(fs.readFileSync(flag, 'utf8')) } catch {}
  flags[key + '|' + dayStr(now)] = new Date().toISOString()
  fs.writeFileSync(flag, JSON.stringify(flags), 'utf8')
  return true
}

export function leaveNote(dataDir, text) {
  const dir = path.join(dataDir, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(dir, { recursive: true })
  const row = { at: new Date().toISOString(), day: dayStr(), text: clipText(String(text || ''), 300) }
  const file = path.join(dir, 'notes-to-tomorrow.jsonl')
  try {
    withFileLock(file + '.lock', () => appendLine(file, row))
  } catch (error) {
    throw Object.assign(new Error('Cannot save note.（留言写入失败。）'), { code: error.code })
  }
  return row
}