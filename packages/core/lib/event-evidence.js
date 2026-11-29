import { asksRecipient, recipientEvidence } from './verified-roles.js'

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
const clauseEnd = /[，,。；;！？!?\n]/u
const sentences = /[^。；;！？!?\n]+[。；;！？!?]?/gu
const instrument = /(?:用|拿)([^，,。；;！？!?\n]{1,14}?)(?:去|来)?(剪开|挑开|撬开|割开|敲开|拧开|锯开|剪断|割断|撬起|夹起)/u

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
  if (asksRecipient(query)) checks.push(sentence => recipientEvidence(sentence))
  const alternative = /或者|抑或|是.+还是|还是.+[？?]/u.test(query)
  const verb = /(?:把|将)[^，。！？?]{1,36}?(焊|缝|粘|黏|胶|铆)(?:接|合)?(?:牢|上|好|回|到|住|紧|在)/u.exec(query)?.[1]
  if (verb && !alternative && !/没有|并非|不是|没用|不用|除了|没把/u.test(query)) {
    checks.push(text => text.split(clauseEnd).some(clause => !nonActual.test(clause) && joiningMethods[verb].test(clause)))
  }

  const tool = instrument.exec(query)
  if (tool && !alternative && !slot.test(tool[1]) && !nonActual.test(query)) {
    const name = toolName(tool[1])
    checks.push(text => text.split(clauseEnd).some(clause => {
      const used = instrument.exec(clause)
      return used && !nonActual.test(clause) && toolName(used[1]).endsWith(name) && used[2] === tool[2]
    }))
  }

  const order = sequence(query)
  if (order && !alternative && !slot.test(order[1] + order[2]) && !nonActual.test(query)) {
    const first = actionText(order[1]), second = actionText(order[2])
    checks.push(sentence => {
      if (nonActual.test(sentence)) return false
      const noted = sequence(sentence) ||
        /([^，,]{1,32}?)(?:之|以)?后[，,]?\s*(?:才|再|随后)?([^，,]{1,32})/u.exec(sentence)
      return noted && supportsAction(noted[1], first) && supportsAction(noted[2], second)
    })
  }

  const nonstop = /(?:一直|从头到尾|全程|中途|一刻)(?:都|也)?(?:没(?:有)?(?:停|中断)|不停)|全程(?:连续|无间断)|一刻不停/u
  if (!alternative && nonstop.test(query)) checks.push(text => text.split(clauseEnd).some(clause => nonstop.test(clause) && !/本来想|打算|计划|并非|不是/u.test(clause)))

  const result = /(?:仍然|仍旧|仍)([^，,。；;！？!?\n]+)/u.exec(query)?.[1]
  if (result && !alternative && !slot.test(result) && !nonActual.test(result)) {
    // In “仍...跑完...” it is the completed action, not just the preceding
    // obstacle or the subject, that must occur in the evidence.
    const asserted = actionText(result)
    checks.push(text => text.split(clauseEnd).some(clause => !nonActual.test(clause) && actionText(clause).includes(asserted)))
  }
  if (!checks.length) return () => true
  return text => (text.match(sentences) || []).some(sentence =>
    !/[？?]$/u.test(sentence) && checks.every(check => check(sentence.replace(/[。；;！!]$/u, ''))))
}
