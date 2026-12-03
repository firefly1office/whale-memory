import { canonicalRecallText, makePassageVerifier } from './verified-recall.js'
import { coverage, contentUnits } from './query-match.js'

// Normalize register, keeping the surface sentence for the returned citation.
const forms = new Map(Object.entries({
  '我爸': '我爸爸', '我妈': '我妈妈', '老爸': '爸爸', '老妈': '妈妈',
  '闺女': '女儿', '媳妇儿': '妻子', '老婆': '妻子', '老公': '丈夫',
  '头一回': '第一次', '头一次': '第一次', '啥': '什么', '咋': '怎么'
}))
const form = /我爸(?!爸)|我妈(?!妈)|老爸|老妈|闺女|媳妇儿|老婆(?!婆)|老公(?!公)|头一回|头一次|啥|咋/gu
const normalize = s => canonicalRecallText(s.replace(form, m => forms.get(m)))
const words = new Intl.Segmenter('zh', { granularity: 'word' })
const filler = new Set('什么 怎么 多少 时候 那天 那回 以后 后来 最后 自己 大家 事情 一起 结果 记得 那次 当时 还是 开始 然后 一个 东西 那个 已经 到底 原来 发现'.split(' '))
function anchors(s) {
  return [...new Set(Array.from(words.segment(s), x => x.segment)
    .filter(w => /^[\p{Script=Han}]{2,}$/u.test(w) && !filler.has(w)))]
}

// Inviting someone to a meal and teaching a skill have asymmetric roles.
// Compare the participants only within clauses about the same meal or
// skill. Leave questions, reported speech, unknown parties and reciprocity
// to the ordinary ranker.
export function interpersonalConflict(query) {
  const question = query.trim().replace(/[？?。]$/u, '')
  const match = /^(我|[\p{Script=Han}]{2,4}?)(请|教)(我|[\p{Script=Han}]{2,4}?)(吃|喝|换|修|做|写|画|读|用|打|弹)([\p{Script=Han}]{2,12})$/u.exec(question)
  if (!match || (match[1] === '我') === (match[3] === '我')) return null
  const [, giver, verb, receiver, activity, object] = match
  const other = giver === '我' ? receiver : giver
  if (/[不没谁哪想要]/u.test(other) || /过|吗|呢|那次/u.test(object)) return null
  // A bare object is a better source anchor than conversational suffixes.
  const cues = anchors(object)
  if (!cues.length) cues.push(object)
  return source => {
    if (!source.includes(other) || /[“”「」]/u.test(source)) return false
    const sentences = source.split(/[。！？!?；;\n]/u)
    let reversed = false
    for (const sentence of sentences) {
      if (!cues.every(c => sentence.includes(c)) || !sentence.includes(activity)) continue
      for (const clause of sentence.split(/[，,]/u)) {
        if (!clause.includes(verb) || /没|不|打算|计划|如果/u.test(clause)) continue
        if (clause.includes(verb + receiver) || (receiver !== '我' && /[他她]/u.test(clause.slice(clause.indexOf(verb) + 1, clause.indexOf(verb) + 2)) && clause.includes('我'))) return false
        if (giver === '我') {
          if (clause.includes(verb + '我') || (clause.includes(other + verb) && clause.includes(verb + '大家'))) reversed = true
        } else if (/^我/u.test(clause) && (clause.includes(verb + other) || clause.includes(verb + '他') || clause.includes(verb + '她'))) reversed = true
      }
    }
    return reversed
  }
}

// A supplementary event needs clues from different parts of the question
// in the same original sentence. A repeated name carries only one vote.
export function eventClueMatcher(query, context, index) {
  if (context || query.length > 160) return null
  const q = normalize(query), clues = anchors(q)
  const parts = q.split(/[，,；;]/u).map(anchors)
  // With an elliptical follow-up, isolated words may identify the previous
  // event while leaving the requested detail entirely unsupported.
  if (clues.length < 2 || /谁|哪|是否|什么|多少|借给|还给|寄给|送给|交给/u.test(q)) return null
  const location = /(?:在|到|去|从)([\p{Script=Han}]{1,6}?(?:公园|医院|广场|车站|码头|机场|学校|商场))/u.exec(q)?.[1]
  const object = /(?:上门|帮忙|帮我)(?:来|去)?(?:修理|修|换|装|拆)([\p{Script=Han}]{2,6})$/u.exec(q)?.[1]
  const units = contentUnits(q)
  const verify = makePassageVerifier(q)
  return passage => {
    if (passage.question || passage.source !== 'then.text') return false
    const text = normalize(passage.text)
    if ((location && !text.includes(location)) || (object && !text.includes(object))) return false
    const matches = clues.filter(c => text.includes(c))
    if (matches.length < 2 || parts.some(p => p.length && !p.some(w => text.includes(w)))) return false
    // A known named clue from another record cannot be replaced by a
    // strong scene match in this one.
    if (clues.some(c => index.df.has(c) && !text.includes(c) && ![...c].some(ch => text.includes(ch)))) return false
    const cover = coverage(units, text)
    const rare = matches.filter(c => (index.df.get(c) ?? index.n) <= Math.max(1, index.n / 12))
    const separated = rare.some(a => rare.some(b => a !== b && !a.includes(b) && !b.includes(a)))
    const full = matches.length === clues.length && cover >= 0.53
    if (!full && !(separated && cover >= 0.44) &&
        !(matches.length >= 3 && cover >= 0.38 && matches.length >= clues.length / 2)) return false
    return !/假如|假设|本打算|原计划|听说|并非|记错了/u.test(text) &&
      Boolean(verify([{ ...passage, text, adjacent: null }], { direct: true }).passage)
  }
}

// A previous turn consisting of a single name can bind the omitted donor
// in “他寄给我什么书”. Require the name, direction and actual item together.
export function giftFollowUp(query, context, knownPeople) {
  const m = /^[他她](?:当时|以前|曾经)?(送给|寄给|递给|交给|借给|还给|寄|送|递|还)(?:过|了)?我(?:的?是)?(?:什么|啥|哪种)([\p{Script=Han}]{0,4}?)[？?。]*$/u.exec(query.trim())
  const name = context.trim()
  if (!m || !/^[\p{Script=Han}]{2,5}$/u.test(name) ||
      !(knownPeople().includes(name) || /^[老小阿][\p{Script=Han}]$/u.test(name))) return null
  const action = m[1].replace(/给$/u, '')
  // Keep 借给 distinct from the ambiguous double-object 借了我.
  const relation = action === '借' ? '借给(?:了)?' : action + '(?:给了?|了)?'
  const frame = new RegExp(name + '(?:曾经|亲手|当时|还)?' + relation + '我(.+)$', 'u')
  return p => p.source === 'then.text' && !p.question && !/[「“]|计划|本想|打算|准备|如果|据说|听说/u.test(p.text) &&
    p.text.split(/[，,；;。]/u).some(clause => {
      const item = frame.exec(clause)?.[1]
      return item && /^(?:一|两|三|四|几|半|这|那|\d)/u.test(item) &&
        (!m[2] || item.endsWith(m[2])) && !/但|而是|没有|并非/u.test(clause)
    })
}
