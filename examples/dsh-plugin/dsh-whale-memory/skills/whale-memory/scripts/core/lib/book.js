// 她的书：把自传导出成人能读的 Markdown
// 按她起过名字的章节分组；没归进章节的按月份。每一条的「当时」是原样，「后来」按时间接在后面
// 封存了的默认不收，只说收了几件、没收几件；asOf 导出"那时的她"写到那天为止的书
import { loadAll } from './self-experience.js'
import { wantsFullView } from './visibility.js'
import { withConsistentRead } from './consistent-read.js'
import * as chapterEvents from './chapter-events.js'
import { parseAsOf, dayOf } from './as-of.js'
import { joinLines, oneLine, splitLines } from './stored-lines.js'

const range = (c) => c.from + ' ~ ' + (c.to || '至今')
const laterDay = (l) => l.day || String(l.at || '').slice(0, 10)
const ptr = (x) => x.missing ? '（' + x.id + '，找不到了）' : x.sealed ? '（一件封存了的事）' : x.day + '「' + x.text + '」'
// 只有 id 和日子的指引（封存过的那一头）：翻回那天要当成看得见时，用它把摘要补回来
const brief = (text) => { const s = [...String(text || '')]; return s.length > 24 ? s.slice(0, 24).join('') + '…' : s.join('') }

// 书是 Markdown，也会经 memory_book 交给模型。存进去的话从第二行起往里空两个全角空格：Markdown 只认半角空格和制表符，
// 所以「### 2026-12-01」「**后来**」「- 当时的想法：」写在正文里也变不成书自己的标题和条目，读起来就是普通的段首空格。
const PAD = '　　'
// 正文自己占一段，前面没有标签：多行的，或者开头不像普通文字的（#、>、-、*、「1. 」、方括号这些），第一行也空两格
const PLAIN_START = /^(?!\d+[.)](?:\s|$)|[\[【])[\p{L}\p{N}\p{Pi}\p{Ps}\p{Extended_Pictographic}"'…—～@&$￥%？！?!，。、·.]/u
const lead = (line) => (PLAIN_START.test(line) ? '' : PAD) + line
const body = (text) => {
  const lines = splitLines(text ?? '')
  return lines.length === 1 ? lines.map((line) => line && lead(line)) : lines.map((line) => line && PAD + line)
}
// 引文每一行都带「> 」，不靠 Markdown 自动接上
const quoted = (text) => splitLines(text).map((line, i) => line ? '> ' + (i ? PAD + line : lead(line)) : '>')
// 尖括号不怕缩进：「好<h3>2026-12-01</h3>」照样渲染成标题。像标签的，在 < 前面加反斜杠；前面已经有单数个反斜杠的，本来就不算标签
const noTags = (markdown) => markdown.replace(/(?<!\\)((?:\\\\)*)<(?=[A-Za-z/!?])/g, '$1\\<')

function entry(r) {
  const t = r.then
  const out = ['### ' + (r.day || '没有日期') + (r.kind && r.kind !== '其它' ? ' · ' + r.kind : '') + (r.weight === 'important' ? ' · 重要' : ''), '']
  if (t.scene) out.push((PLAIN_START.test(t.scene) ? '' : PAD) + '*' + t.scene + '*', '')
  if (t.quote && t.quote.text) out.push(...quoted(t.quote.text + (t.quote.source ? '（' + t.quote.source + '）' : '')), '')
  out.push(...body(t.text), '')
  const meta = []
  if (Array.isArray(r.refsInfo) && r.refsInfo.length) meta.push('是从这些事想到的：' + r.refsInfo.map(ptr).join('；'))
  if ((t.feeling || []).length) meta.push('当时的感觉：' + t.feeling.join('、'))
  if (t.thought) meta.push('当时的想法：' + t.thought)
  if (t.unfinished) meta.push('还没完的：' + t.unfinished)
  for (const m of meta) out.push('- ' + m)
  if (meta.length) out.push('')
  const later = r.later || []
  if (later.length) {
    out.push('**后来**', '')
    for (const l of later) out.push('- ' + laterDay(l) + '：' + l.thought + (Array.isArray(l.feeling) && l.feeling.length ? '（再想起时：' + l.feeling.join('、') + '）' : ''))
    out.push('')
  }
  const updated = (Array.isArray(r.refsInfo) ? r.refsInfo : []).filter((p) => p.laterSince)
  if (updated.length) out.push('- 依据后来有更新：' + updated.map((p) => ptr(p) + '，在这条写下之后又添了 ' + p.laterSince.count + ' 条后记（最近一条 ' + p.laterSince.day + '）').join('；'), '')
  const st = r.unfinishedState
  if (st && t.unfinished) {
    const word = { done: '想通了', shelved: '先放下了', reopen: '又接着想' }[st.choice] || st.choice
    out.push('- 「' + t.unfinished + '」' + word + '（' + st.day + '）', '')
  }
  if (Array.isArray(r.links) && r.links.length) out.push('- 后来连在一起的：' + r.links.map((l) => l.sealed ? ptr(l) : ptr(l) + (l.reason ? '——' + l.reason : '')).join('；'), '')
  if (r.sealed) out.push('- （这件事她' + (r.sealed.afterAsOf ? '后来' : '') + '封存了：' + r.sealed.day + '）', '')
  return out
}

// 默认视图（0.43 起）：现在封存着的不收（翻回那天也一样），也不说没收几件（件数本身就透露了存在）；
// includeSealed: true + reason：全量视图（以前的行为：收进封存的正文并标出，翻回那天按当时的封存口径）
export function renderBook(dir, opts = {}) {
  const full = wantsFullView({ includeSealed: opts.includeSealed, reason: opts.reason })
  // 书同时读经历和章节；两层读取必须由同一个外壳覆盖，不能拼出两个时刻。
  return full ? renderBookOnce(dir, opts) : withConsistentRead(dir, () => renderBookOnce(dir, opts))
}

function renderBookOnce(dir, { asOf = null, includeSealed, reason, title = '她的自传', now = new Date() } = {}) {
  const until = parseAsOf(asOf)
  const full = wantsFullView({ includeSealed, reason })
  // 封存状态不确定时抛错，不返回空书：导出是显式动作，不能拿空文件覆盖上一次成功的书。
  // 自动展示（醒来块等）各自兜住错误、保持空白。
  const rows = loadAll(dir, full ? { asOf, includeSealed: true, reason } : { asOf })
  // 翻回那天（asOf）的书：只按那天的封存状态过滤。那时还没封存、现在封存了的（sealed.afterAsOf）
  // 在那时是看得见的——照收进正文，只在那一条下面标「后来封存了」；
  // 也不说"现在封存了几件"（计数只说那一天封存着的件数），免得历史导出泄漏现在的封存状态。
  const asOfView = until !== null
  const sealedLater = (r) => Boolean(r && r.sealed && r.sealed.afterAsOf)
  // 这条在这本书的那个时刻是封存着的吗？翻回那天时，后来才封存的不算。
  const sealedThen = (r) => Boolean(r && r.sealed) && !(asOfView && r.sealed.afterAsOf)
  const byId = new Map()
  for (const r of rows) { if (!byId.has(r.id)) byId.set(r.id, r); if (r.formerId && !byId.has(r.formerId)) byId.set(r.formerId, r) }
  // 别的条目指过来的"（一件封存了的事）"：另一头在那时还没封存，就写摘要——
  // 别让联想把当时看得见的正文吞成一句占位（那一条自己仍会标"后来封存"）。
  const visibleThen = (pointer) => {
    if (!pointer || !pointer.sealed) return pointer
    const hit = byId.get(pointer.id)
    if (!sealedLater(hit)) return pointer
    return { id: hit.id, day: hit.day, text: brief(hit.then && hit.then.text) }
  }
  const bookRows = asOfView
    ? rows.map((r) => {
      const next = { ...r }
      if (Array.isArray(next.refsInfo)) next.refsInfo = next.refsInfo.map(visibleThen)
      if (Array.isArray(next.links)) next.links = next.links.map(visibleThen)
      return next
    })
    : rows
  const visible = bookRows.filter((r) => full || !sealedThen(r)).sort((a, b) => String(a.at || '').localeCompare(String(b.at || '')))
  // 计的是"这本书里那个时刻"封存着的件数：现在的书就是现在的，翻回那天就是那天的；
  // 那时还没封存的不算进去（它已经照常收进书里了），所以 asOf 早于封存时这一句不出现。
  // 默认视图里封存的已经在读的那一步挡掉了，这里数出来的总是 0；全量视图全收，也不计
  const hidden = full ? 0 : bookRows.filter(sealedThen).length
  const chapters = chapterEvents.chapters(dir, { until })

  // 分节：章节会嵌套（"那个秋天"里有"拿到钥匙的那周"），每条放进它落入的最具体的那段——开始得最晚的那个；
  // 一件事只印一遍，其余更大的章节在条目里提一句
  const sections = new Map()
  for (const c of chapters) sections.set(c.id, { key: c.from, heading: c.name, sub: range(c) + (c.names.length > 1 ? '，以前叫' + c.names.slice(0, -1).map((n) => '「' + n + '」').join('、') : ''), items: [] })
  const primaryOf = (r) => (r.chapters || [])[(r.chapters || []).length - 1]
  for (const r of visible) {
    const first = primaryOf(r)
    if (first && sections.has(first.id)) { sections.get(first.id).items.push(r); continue }
    const month = String(r.day || '').slice(0, 7) || '没有日期'
    if (!sections.has('m:' + month)) sections.set('m:' + month, { key: month + '-01', heading: month, sub: '没有归进章节的日子', items: [] })
    sections.get('m:' + month).items.push(r)
  }

  const lines = ['# ' + oneLine(title), '']
  lines.push('> ' + (until !== null ? '截至 ' + dayOf(until) + ' 的样子，那之后写下的不在这本里。' : '导出于 ' + now.toLocaleString('zh-CN', { hour12: false }) + '。') + '每一条的正文是那天写下的原样，「后来」按时间接在后面。')
  lines.push('>', '> 收了 ' + visible.length + ' 件' + (hidden ? '；有 ' + hidden + ' 件她封存了的事没有收进来' : '') + '。', '')
  if (!visible.length) lines.push('（还没有可以收进来的记录。）', '')
  const ordered = [...sections.values()].filter((s) => s.items.length).sort((a, b) => a.key.localeCompare(b.key))
  for (const s of ordered) {
    lines.push('## ' + oneLine(s.heading), '', '*' + oneLine(s.sub) + '*', '')
    for (const r of s.items) {
      lines.push(...entry(r))
      const others = (r.chapters || []).slice(0, -1)
      if (others.length) lines.push('- 也在这段日子里：' + others.map((c) => '「' + c.name + '」').join('、'), '')
    }
  }
  return noTags(joinLines(lines, PAD)).replace(/\n{3,}/g, '\n\n').trimEnd() + '\n'
}
