import { imaginedEvent, imaginedLabel } from './event-evidence.js'

// A date at the start of an event question can be supplied by the diary day.
// Keep the date on the original query whenever the narrative's time is ambiguous.
const monthDate = /(?:(\d{4}|[零〇一二三四五六七八九]{4})年)?(\d{1,2}|[一二三四五六七八九十]{1,3})月(?:份)?(?:(\d{1,2}|[一二三四五六七八九十]{1,3})[日号]|(上旬|中旬|下旬|初(?!级|学|中|试|始)|中(?!学|考|午|心|毒|国|间)|末|底))?/u
const relativeTime = /昨[天日晚]|前天|明[天晚]|后天|去年|明年|前年|[上下](?:个?月|周|星期|礼拜)|[数几半一二三四五六七八九十\d]+[年月天周](?:前|后)/u
const otherPeriod = /季度|[上下]半年|[上下]半月/u
const otherDate = /\d{4}[-/]\d{1,2}|(?:\d{4}|[零〇一二三四五六七八九]{4})年|[一二三四五六七八九十\d]+[日号]/u
const displacedEvent = /本来|原定|预计|预定|计划|打算|准备|约定|约好|将要|要去|下次|改天|过几天|曾经|以前|上次|上回|当年|当初|从前|那年|小时候|回忆|回想|想起|记起|忆起/u
const dateRange = /^(?:份|以来|为止|期间|以前|以后|之前|之后|左右|前|后|附近|[至到或、~～—\-]|[和与及][〇零一二三四五六七八九十\d]+[日号]|[0123456789一二三四五六七八九十]+[号日至到])/u
const numerals = '零一二三四五六七八九'

function numberOf(token) {
  if (/^\d+$/u.test(token)) return Number(token)
  const digits = token.replaceAll('〇', '零')
  if (!digits.includes('十')) return Number([...digits].map(c => numerals.indexOf(c)).join(''))
  const parts = digits.split('十')
  const [tens, ones] = parts
  if (parts.length !== 2 || tens.length > 1 || ones.length > 1) return NaN
  return (tens ? numerals.indexOf(tens) : 1) * 10 + (ones ? numerals.indexOf(ones) : 0)
}

function readDate(match) {
  const year = match[1] ? numberOf(match[1]) : null
  const month = numberOf(match[2])
  if (!(month >= 1 && month <= 12)) return null
  const lastDay = new Date(Date.UTC(year ?? 2000, month, 0)).getUTCDate()
  const day = match[3] ? numberOf(match[3]) : null
  if (day !== null && !(day >= 1 && day <= lastDay)) return null
  const band = match[4]
  // 旬 is a calendar interval. 初/中/底 are approximate: these inner days
  // can add a hit; dates outside the inner band remain eligible for lexical recall.
  const approximate = ['初', '中', '末', '底'].includes(band)
  const start = day ?? ({ 上旬: 1, 中旬: 11, 下旬: 21, 初: 1, 中: 13, 末: lastDay - 4, 底: lastDay - 4 }[band] ?? 1)
  const end = day ?? ({ 上旬: 10, 中旬: 20, 初: 7, 中: 17 }[band] ?? lastDay)
  return { year, month, start, end, approximate }
}

function diaryDate(day) {
  const iso = /^(\d{4})-(\d{2})-(\d{2})$/u.exec(day || '')
  return iso && { year: Number(iso[1]), month: Number(iso[2]), start: Number(iso[3]), end: Number(iso[3]) }
}

// true: the date qualifies this event. false: its date contradicts the query.
// null: date belongs to a plan, another clause, or an unresolved reference;
// in that case the unstripped question must stand on its own lexical evidence.
function relation(wanted, row, asksAboutImagined) {
  const source = String(row.then?.text || '').trim()
  if ((!asksAboutImagined && imaginedEvent.test(source)) || imaginedLabel.test(source) || relativeTime.test(source) || displacedEvent.test(source) || otherPeriod.test(source) ||
      /听说|据说|传闻|听闻|听人说|假设|假想|如果|假如|要是|讨论是否/u.test(source)) return null
  const otherFields = [row.then?.scene, row.then?.thought, row.then?.quote?.text, ...(row.then?.feeling || []),
    ...(row.later || []).flatMap(note => [note.thought, ...(Array.isArray(note.feeling) ? note.feeling : [])])]
  if (otherFields.some(field => field && (monthDate.test(field) || otherDate.test(field) || relativeTime.test(field)))) return null
  if ((row.later || []).some(note => {
    if (note.at && !note.day) return true
    const later = diaryDate(note.day)
    return note.day !== row.day && later?.month === wanted.month && (!wanted.year || later.year === wanted.year)
  })) return null
  const mention = monthDate.exec(source)
  let actual = diaryDate(row.day)
  if (mention) {
    const laterText = source.slice(mention.index + mention[0].length)
    if (mention.index !== 0 || monthDate.test(laterText) || otherDate.test(laterText) || dateRange.test(laterText)) return null
    const described = readDate(mention)
    if (!described) return null
    // The diary day refines the explicit date only when the two agree.
    const agrees = actual?.month === described.month && (!described.year || described.year === actual.year) &&
      actual.start >= described.start && actual.end <= described.end
    if (!agrees) actual = described
  } else if (otherDate.test(source)) return null
  if (!actual) return null
  if (actual.month !== wanted.month || (actual.year && wanted.year && actual.year !== wanted.year)) return false
  if (actual.end < wanted.start || actual.start > wanted.end) return (wanted.approximate || actual.approximate) ? null : false
  if (actual.approximate && !wanted.approximate && (wanted.start > 1 || wanted.end < 28)) return null
  if ((wanted.year && !actual.year) || actual.start < wanted.start || actual.end > wanted.end) return null
  return true
}

export function calendarEventQuery(query) {
  const plain = String(query || '').trim().replace(/^在/u, '')
  const mention = monthDate.exec(plain)
  if (!mention || mention.index !== 0) return null
  const wanted = readDate(mention)
  const tail = plain.slice(mention[0].length)
  // A range, a comparative date or another date is not one event instant.
  if (!wanted || dateRange.test(tail) || otherPeriod.test(tail) || otherDate.test(tail) ||
      monthDate.test(tail) || relativeTime.test(tail) || displacedEvent.test(tail)) return null
  const event = tail.replace(/^(?:的)?[，,\s]*/u, '').trim()
  if (!event) return null
  const asksAboutImagined = imaginedEvent.test(event)
  return { event, relation: row => relation(wanted, row, asksAboutImagined) }
}
