import { renderTwoPart } from './self-experience.js'
import { dropMarked, sealedSwitch } from './visibility.js'
import { oneLine } from './stored-lines.js'
import { withoutRefsUpdated } from './refs-updated.js'

export function renderHitsForContext(hits, { query = '', budgetChars, excerptChars = 1200, lang = 'zh', now = null, includeSealed = false } = {}) {
  if (sealedSwitch(includeSealed)) throw new Error('includeSealed is unavailable in context')
  if (!Number.isSafeInteger(budgetChars) || budgetChars < 0) throw new RangeError('budgetChars must be a non-negative integer')
  if (!Number.isSafeInteger(excerptChars) || excerptChars < 80) throw new RangeError('excerptChars must be an integer >= 80')
  let text = ''
  const included = [], omitted = [], parts = []
  for (const hit of dropMarked(hits)) {
    const prefix = (text ? '\n\n' : '') + '[id: ' + oneLine(hit.id) + ']\n'
    const room = budgetChars - text.length
    const plain = withoutRefsUpdated(hit)
    const view = (size, row = plain) => prefix + renderTwoPart(row, { lang, now, excerpt: { query, maxChars: size } })
    // At a field's full length its excerpt label disappears. Search each monotone interval separately.
    const boundaries = [...new Set([80, hit.then.text.length, hit.then.quote?.text?.length])]
      .filter(n => n >= 80 && n <= excerptChars).sort((a,b) => b-a)
    let high = excerptChars
    let best = ''
    let size = 0
    for (let low of boundaries) {
      const largest = view(high)
      if (largest.length <= room) { best = largest; size = high; break }
      const nextHigh = low - 1
      while (low <= high) {
        const mid = low + Math.floor((high - low) / 2)
        const attempt = view(mid)
        if (attempt.length <= room) { best = attempt; size = mid; low = mid + 1 }
        else high = mid - 1
      }
      if (best) break
      high = nextHigh
    }
    if (best) { included.push(hit.id); text += best; parts.push({ text: best, updated: plain === hit ? null : () => view(size, hit) }) }
    else omitted.push({ id: hit.id, reason: 'budget' })
  }
  // 「依据后来有更新」最后才加，只用剩下的字数：不缩短节选，也不挤掉后面的记录
  let room = budgetChars - text.length
  for (const part of parts) {
    const next = part.updated?.()
    if (!next || next.length - part.text.length > room) continue
    room -= next.length - part.text.length
    part.text = next
  }
  return { text: parts.map((part) => part.text).join(''), included, omitted }
}
