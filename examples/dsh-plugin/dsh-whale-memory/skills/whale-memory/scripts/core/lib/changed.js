// 「我改过主意」：列出当时和后来想法不一样的那些经历。
//
// 这是 then/later 这套数据模型唯一别的记忆系统给不出的东西：不是"相似段落"，
// 而是"我哪天怎么想、后来怎么想"的差。宿主可以把它递给她，让她发现自己变过。
//
// 纯读取，不改任何文件。
import { dayDiff } from './time-sense.js'
import { loadAll } from './self-experience.js'
import { wantsFullView, sealedSwitch, dropMarked } from './visibility.js'
import { joinLines } from './stored-lines.js'

const DAY = 24 * 3600 * 1000

function tsOf(value) {
  if (value == null) return 0
  if (value instanceof Date) return value.getTime()
  if (typeof value === 'number') return value >= 1e11 ? value : value * 1000
  const t = Date.parse(String(value))
  return Number.isFinite(t) ? t : 0
}

function norm(text) {
  return String(text || '').replace(/\s+/g, '').trim()
}

/**
 * 找出「后来改过想法」的经历。
 *
 * @param {string} dir 记忆目录
 * @param {object} [options]
 * @param {number} [options.days=30] 只看这段时间内改的
 * @param {number} [options.limit=5] 最多几条
 * @param {number} [options.now=Date.now()] 当前时间（测试用）
 * @param {boolean} [options.includeSealed=false] 封存的是否算（0.43 起要同时给 reason）
 * @param {string} [options.reason] includeSealed 时写明用途
 * @returns {Array<{id:string, day:string, then:string, now:string, at:number, daysAgo:number}>}
 */
export function changedSince(dir, { days = 30, limit = 5, now = Date.now(), includeSealed, reason } = {}) {
  const horizon = now - Number(days) * DAY
  const out = []
  const full = wantsFullView({ includeSealed, reason })
  const loaded = loadAll(dir, full ? { includeSealed: true, reason } : {})
  for (const entry of (full ? loaded : dropMarked(loaded))) {
    if (!entry) continue
    const later = Array.isArray(entry.later) ? entry.later : []
    if (!later.length) continue
    const latest = later[later.length - 1]
    const nowText = String(latest?.thought || '').trim()
    const thenText = String(entry.then?.thought || '').trim()
    if (!nowText) continue
    // 和当时一样就只是"又写了一遍"，不算改主意
    if (norm(nowText) === norm(thenText)) continue
    const at = tsOf(latest.at) || tsOf(entry.then?.at) || tsOf(entry.day)
    if (!at || at < horizon) continue
    out.push({
      id: String(entry.id || ''),
      day: String(entry.day || ''),
      then: thenText,
      now: nowText,
      at,
      daysAgo: dayDiff(at, now) ?? Math.floor((now - at) / DAY),
      // 全量视图里封存的那条带上标记，renderChanged 默认不渲染它
      ...(entry.sealed ? { sealed: true } : {})
    })
  }
  out.sort((a, b) => b.at - a.at)
  return out.slice(0, Math.max(0, Number(limit) || 0))
}

/** 把改主意渲染成给模型看的一段话；没有就返回空串。 */
// 带 sealed 标记的项（全量视图读出来的）默认不渲染；includeSealed: true 才放进去
export function renderChanged(items, { lang = 'zh', includeSealed } = {}) {
  const keep = sealedSwitch(includeSealed)
  const list = (keep ? (Array.isArray(items) ? items : []) : dropMarked(items)).filter(Boolean)
  if (!list.length) return ''
  if (lang === 'en') {
    const lines = list.map((x) => `- ${x.daysAgo === 0 ? 'today' : x.daysAgo + ' days ago'}: you thought ${JSON.stringify(x.then)}, later ${JSON.stringify(x.now)}`)
    return joinLines(['【Things you changed your mind about】', ...lines, '（These are your own notes, not something the user said.）'])
  }
  const ago = (n) => (n <= 0 ? '今天' : `${n} 天前`)
  const lines = list.map((x) => `- ${ago(x.daysAgo)}：你当时想「${x.then}」，后来想「${x.now}」`)
  return joinLines(['【你改过主意的事】', ...lines, '（这是你自己写下的，不是用户说的。）'])
}