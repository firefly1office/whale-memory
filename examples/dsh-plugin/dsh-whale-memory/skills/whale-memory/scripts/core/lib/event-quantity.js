import { magnitude, ungroupNumbers } from './verified-recall.js'

// Distinguish a quantity from an ordinal, time of day, range, minimum, or
// approximate value. Unknown values do not establish a contradiction.
const quantities = /(?<![第点.\d零〇一二两三四五六七八九十百千万])([\d零〇一二两三四五六七八九十百千万]+(?:\.\d+)?)\s*(公里|千米|公斤|千克|分钟|小时|毫升|厘米|元|趟|分(?!钟|贝|米|钱|期|之)|页|圈|个)/gu
function values(input) {
  const text = ungroupNumbers(input)
  const result = new Map()
  for (const m of text.matchAll(quantities)) {
    const left = text.slice(0, m.index), tail = text.slice(m.index + m[0].length)
    if (/(?:至少|不到|大约|超过|近|约|[至到～~\-])$/u.test(left) ||
        /^(?:多|半|左右|以上|以下|[至到～~\-][\d一二三四五六七八九十])/u.test(tail)) continue
    let unit = m[2]
    if (unit === '个') {
      const head = /^([\p{Script=Han}]{2})/u.exec(tail)?.[1]
      if (!head) continue
      unit += head
    }
    if (unit === '分' && /[点时]\s*$/u.test(left)) continue
    const numbers = result.get(unit) || new Set()
    numbers.add(Number(magnitude(m[1])))
    result.set(unit, numbers)
  }
  return result
}

export function quantityConflict(query) {
  if (!/[趟分元页圈个里米克斤时升]/u.test(query)) return null
  const asked = values(query)
  if (!asked.size) return null
  return text => {
    const written = values(text)
    for (const [unit, set] of asked) {
      const alternatives = written.get(unit)
      if (set.size === 1 && alternatives?.size === 1 && !alternatives.has([...set][0])) return true
    }
    return false
  }
}
