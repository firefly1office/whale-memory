import { contentUnits, wordTokens } from './query-match.js'
import { canonicalRecallText, mentionedIn } from './verified-recall.js'

// A person's name can clear the character-coverage gate on its own. For a
// lexical match, look for another clue after removing names and question
// scaffolding. Open questions about a person have no additional premise.
const scaffolding = new Set([...'谁哪几啥什多少一这那里儿前后上下时从向来到去说问让请陪当第个本条件只位张颗盆次'])
const honorific = /^.(?:老师|阿姨|叔叔|师傅|大爷|大妈|奶奶|爷爷|同学|医生|大夫|姐姐|哥哥|姐|哥|叔|姨|伯|婶|经理|教练)$/u

// A surname plus one character can also be an ordinary word (宋词, 秦汉),
// or two overlapping guesses (小苏打). Restrict this extra gate to a single
// person identified by a title, personal role or companionship construction.
function identifiesPerson(query, name) {
  const at = query.indexOf(name)
  if (at < 0) return false
  const before = query.slice(0, at)
  const after = query.slice(at + name.length)
  return honorific.test(name) || /^.(?:校长|船长|队长|站长|馆长|店长|主任)$/u.test(name) || /(?:同学|朋友|同事|室友|同桌|邀请|陪着|约好跟|陪)$/u.test(before)
    || /^(?:请我|约我|陪我|教我)/u.test(after)
    || (/[和跟与]$/u.test(before) && /^(?:一起|一同|去|到|在)/u.test(after))
}

export function makeNamedTopicCheck(query, names) {
  if (names.length !== 1 || !identifiesPerson(query, names[0])) return null
  const person = canonicalRecallText(names[0])
  const withoutNames = raw => canonicalRecallText(raw).replaceAll(person, ' ')
  const remainder = withoutNames(query)
    .replace(/(?:做|干|说|发生)了?什么|怎么回事|怎么了|怎么样|干嘛|为什么|为啥|这么|那么|这样|那样|(?:在|去|到)?哪(?:里|儿)|什么时候|哪一天|是怎么想的/gu, ' ')
  const clues = [...new Set(contentUnits(remainder).map(({ u }) => u))]
    .filter(clue => !scaffolding.has(clue))
  if (!clues.length) return null
  // A full word or two different content characters allow word-order changes
  // and intervening classifiers (“修把伞” / “把伞修好了”). A lone remainder
  // (“韩青的狗”) still needs that one clue. A book title counts as 书.
  const english = clues.filter(clue => /^[a-z]+$/.test(clue))
  const characters = clues.filter(clue => !english.includes(clue))
  const needed = Math.min(2, clues.length)
  return text => {
    const event = withoutNames(text)
    if (english.length) {
      const words = wordTokens(event)
      if (english.some(word => words.has(word))) return true
    }
    let matched = 0
    for (const clue of characters) {
      if (mentionedIn(event, clue)) matched++
      if (matched === needed) return true
    }
    return false
  }
}
