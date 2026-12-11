import { contentUnits } from './query-match.js'

// Compile explicit relations once per query. Each predicate is checked against
// one source passage. A different field cannot supply a missing action.
const adhesive = /(?:粘|黏|糊)(?:合|上|牢|住|好|紧|回|在|到|了)|胶合|用胶(?:水)?(?:把|将)/u
const joiningMethods = {
  焊: /焊(?:接|牢|好|回|住|上|到|在|起|紧|补|了)|钎接|熔接|用[^，。]{0,6}焊(?:把|将)/u,
  缝: /缝(?:合|补|上|牢|住|好|紧|回|在|到|了)|用针线(?:把|将)/u,
  铆: /铆(?:接|合|牢|好|回|住|上|到|在|紧|了)/u,
  粘: adhesive, 黏: adhesive, 胶: adhesive
}
const slot = /什么|怎么|怎样|如何|为何|哪[个种样]|谁|多少|几[个根把]/u
const nonActual = /(?:本来想|原(?:本)?打算|原计划|本打算|计划要|本应|本该|假如|如果|要是|并非|不是|并没有|没有|没能|没(?=用|拿|跑|做|打|焊|剪|关|拔)|并未|未曾|不曾|禁止|不能)/u
const sentences = /[^。；;！？!?\n]+[。；;！？!?]?/gu
const instrument = /(?:用|拿)([^，,。；;！？!?\n]{1,14}?)(?:去|来)?(剪开|挑开|撬开|割开|敲开|拧开|锯开|剪断|割断|撬起|夹起)/u

// These markers introduce the contents of a wish or dream. Keep noun uses
// such as 希望小学 and 想象力, and the fulfilled 梦想成真, eligible.
export const imaginedEvent = /盼着|但愿|梦见|梦到|要是能|(?<!充满|带着|怀着|抱着|满怀|的)希望(?!小学|工程|的)(?=[\p{Script=Han}，,])|想象(?!力|中|的)(?=[\p{Script=Han}，,])|幻想(?!曲|小说)(?=[\p{Script=Han}，,])|(?<!充满|带着|怀着|满怀|的)憧憬(?=[\p{Script=Han}，,])|(?<![许很更])多想(?=能|再|和|跟|与|一起|去|来|见|回|看|听|让|把|有|陪|[你我他她])/u
// The library's own display label for an entry from the imagined drawer
// (0.40). Unlike the introducers above it is not part of the sentence: it
// marks everything after it, in the same field, as imagined, so it is applied
// to the whole field before any clause or sentence splitting.
export const imaginedLabel = /[（(]\s*(?:想象|imagined)\s*[）)]/iu

// The part of a field that can still witness an event: the text before the
// first imagined label. A field that starts with the label has nothing left.
export function beforeImaginedLabel(text) {
  const value = String(text ?? '')
  const mark = imaginedLabel.exec(value)
  return mark ? value.slice(0, mark.index) : value
}

// Excerpt windows cut from a displayed field (offsets into `text`). A window
// that starts after the label gets the label put back in front of it, so an
// excerpt never shows imagined text without its label. Windows before the
// label, or spanning it, are returned unchanged.
export function relabelWindows(text, windows) {
  const mark = imaginedLabel.exec(String(text ?? ''))
  if (!mark) return windows
  return windows.map((w) => (w.offset > mark.index ? { ...w, text: mark[0] + '…' + w.text } : w))
}

// A comma after a bare introducer (梦见，我们去了海边) still introduces its complement.
export const eventClauseEnd = new RegExp(String.raw`(?<!(?:${imaginedEvent.source})(?:着|了)?)[，,]|[。；;！？!?\n]`, 'u')

// A plain occurrence question may bypass the relation-specific checks below.
// Veto only when its event clues have no factual counterpart in the source.
export function occurrenceClues(query, { dated = false } = {}) {
  const asksOccurrence = /(?:[了过][^，,。！？?]*[吗么]|[了过])[？?。]?$/u.test(query.trim())
  if ((!dated && !asksOccurrence) || imaginedEvent.test(query) || nonActual.test(query) ||
      /打算|计划|准备|明[天年]|下[周月次]/u.test(query)) return []
  return [...new Set(contentUnits(query).map(unit => unit.u))]
}

export function factualWitness(clues, source) {
  if (!clues.length || !imaginedEvent.test(source)) return null
  const imagined = []
  for (const clause of source.split(eventClauseEnd)) {
    const mark = imaginedEvent.exec(clause)
    if (mark) imagined.push(clause.slice(mark.index))
  }
  const shared = clues.filter(clue => imagined.some(part => part.includes(clue)))
  return witness => witness.split(eventClauseEnd).some(clause => {
    const mark = imaginedEvent.exec(clause)
    const actual = mark ? clause.slice(0, mark.index) : clause
    return shared.length ? shared.every(clue => actual.includes(clue)) : clues.some(clue => actual.includes(clue))
  })
}

function actionText(text) {
  return text.replace(/(?:了吗|了么|的吗|吗|呢|吧|的)[？?！!。]*$/u, '')
    .replace(/(?:把|将)([^，,。]{1,12}?)([\p{Script=Han}](?:掉|下|好|紧|牢|开|上))$/u, '$2$1')
    .replace(/拔掉|拔下/gu, '拔').replace(/(?:已经|重新|然后|了|着)/gu, '').trim()
}

function supportsAction(phrase, action) {
  const actual = actionText(phrase)
  const at = actual.indexOf(action)
  return at >= 0 && !/(?:不|未|没|别|无需|不必|无须)$/u.test(actual.slice(0, at))
}

function toolName(text) {
  return text.replace(/^(?:了)?(?:那|这|一)?(?:把|支|根|柄|个)/u, '').replace(/扫把/gu, '扫帚')
}

// Parse explicit sequencing in a sentence. An earlier mention of an object
// alone does not establish that the corresponding action happened first.
function sequence(text) {
  return /(?:先(?!生|前|天)|等(?:到)?|继续)([^，,。；;！？!?\n]{1,32}?)[，,]?\s*(?:然后|随后|再(?!次)|才)([^，,。；;！？!?\n]{1,32})/u.exec(text)
}

export function makeEventEvidenceCheck(query) {
  const checks = []
  const asksAboutImagination = imaginedEvent.test(query)
  const imagined = text => !asksAboutImagination && imaginedEvent.test(text)
  const actual = clause => !nonActual.test(clause) && !imagined(clause)
  const clues = occurrenceClues(query)
  const alternative = /或者|抑或|是.+还是|还是.+[？?]/u.test(query)
  const verb = /(?:把|将)[^，。！？?]{1,36}?(焊|缝|粘|黏|胶|铆)(?:接|合)?(?:牢|上|好|回|到|住|紧|在)/u.exec(query)?.[1]
  if (verb && !alternative && !/没有|并非|不是|没用|不用|除了|没把/u.test(query)) {
    checks.push(text => text.split(eventClauseEnd).some(clause => actual(clause) && joiningMethods[verb].test(clause)))
  }

  const tool = instrument.exec(query)
  if (tool && !alternative && !slot.test(tool[1]) && !nonActual.test(query)) {
    const name = toolName(tool[1])
    checks.push(text => text.split(eventClauseEnd).some(clause => {
      const used = instrument.exec(clause)
      return used && actual(clause) && toolName(used[1]).endsWith(name) && used[2] === tool[2]
    }))
  }

  const order = sequence(query)
  if (order && !alternative && !slot.test(order[1] + order[2]) && !nonActual.test(query)) {
    const first = actionText(order[1]), second = actionText(order[2])
    checks.push(sentence => {
      if (nonActual.test(sentence)) return false
      const noted = sequence(sentence) ||
        /([^，,]{1,32}?)(?:之|以)?后[，,]?\s*(?:才|再|随后)?([^，,]{1,32})/u.exec(sentence)
      if (!noted) return false
      const lead = sentence.slice(0, noted.index).split(eventClauseEnd).at(-1)
      return !imagined(lead + noted[0]) && supportsAction(noted[1], first) && supportsAction(noted[2], second)
    })
  }

  const nonstop = /(?:一直|从头到尾|全程|中途|一刻)(?:都|也)?(?:没(?:有)?(?:停|中断)|不停)|全程(?:连续|无间断)|一刻不停/u
  if (!alternative && nonstop.test(query)) checks.push(text => text.split(eventClauseEnd).some(clause => nonstop.test(clause) && !imagined(clause) && !/本来想|打算|计划|并非|不是/u.test(clause)))

  const result = /(?:仍然|仍旧|仍)([^，,。；;！？!?\n]+)/u.exec(query)?.[1]
  if (result && !alternative && !slot.test(result) && !nonActual.test(result)) {
    // In “仍...跑完...” it is the completed action, not just the preceding
    // obstacle or the subject, that must occur in the evidence.
    const asserted = actionText(result)
    checks.push(text => text.split(eventClauseEnd).some(clause => actual(clause) && actionText(clause).includes(asserted)))
  }
  if (!clues.length && !checks.length) return () => true
  return text => {
    const accepts = factualWitness(clues, text)
    if (accepts && !accepts(text)) return false
    return !checks.length || (text.match(sentences) || []).some(sentence =>
      !/[？?]$/u.test(sentence) && checks.every(check => check(sentence.replace(/[。；;！!]$/u, ''))))
  }
}
