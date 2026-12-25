// 混合检索（阶段 2）：BM25（字符 2–3 字 n-gram）+ 一张小同义词表。
//
// 只在 recall({ ranker: 'hybrid' }) 时用；不传 ranker 的字面检索一个字节都没改（默认还是 literal）。
// 零第三方依赖、不调外部 API。
//
// 三条设计取舍（结果见 docs/reports/eval-v2-zh.md）：
//   1. 门禁仍用 query-match.js 的 contentUnits / coverage（防编造那套口径），只是把查询先做
//      同义替换再算覆盖率；所以「灯塔里的猫」这种沾边句不会被放进来 —— 猫不在，覆盖率就上不去。
//   2. BM25 只影响排序，不影响放行。宁可少召回，也不为了分数高就把没根据的东西递回去。
//   3. context（上一轮查询）只影响排序；只有追问句本身几乎没有内容词时，才用它补足门禁
//      —— 纯代词/省略式追问单看自己没法判断在问什么，这是宿主把上下文递进来的那部分责任。
import { createHash } from 'node:crypto'
import { readEnv } from './env.js'
import { contentUnits, coverage, matchedTerms, queryTerms, separateEmoji } from './query-match.js'
import { beforeImaginedLabel, eventClauseEnd, factualWitness, imaginedEvent, occurrenceClues } from './event-evidence.js'
import { calendarEventQuery } from './recall-calendar.js'
import { quantityConflict } from './event-quantity.js'
import { eventClueMatcher, giftFollowUp, interpersonalConflict, otherRelative, plannedOnly, recipientFollowUp } from './event-clues.js'
import { makeNamedTopicCheck } from './recall-topic-constraints.js'
import { dropMarked, sealedSwitch } from './visibility.js'
import { aliasTokensText, canonicalRecallText, directionConflict, explicitEvidenceAllows, familyAlias, knownTitledPeople, magnitude, makePassageVerifier, mentionedIn, namedPeople, stageConflict } from './verified-recall.js'

// 小同义词表：只收「换个说法还是同一件事」的日常词，不做实体消歧。
// 每对 [a, b] 两种方向都试（查询里出现哪一边，就把哪一边换成另一边再算一遍覆盖率）。
// 表小是故意的：同义词放得越宽，误召回的来源就越多；这一版先证明机制，不追求覆盖所有说法。
export const SYNONYMS = [
  ['外婆', '姥姥'], ['外公', '姥爷'],
  ['吵架', '拌嘴'], ['道歉', '认错'],
  ['失眠', '睡不着'], ['日落', '太阳下山'],
  ['买花', '花店'], ['照片', '相片'], ['拍照', '照相'],
  ['明信片', '卡片'], ['收音机', '电台'],
  ['话剧', '戏剧'], ['志愿者', '义工'],
  ['宿舍', '寝室'], ['食堂', '饭堂'],
  ['家教', '补课'], ['工资', '薪水'],
  ['考试周', '期末'], ['关门', '闭馆'], ['误点', '晚点'],
  ['河道', '河流'], ['变迁', '改道'],
  ['罚钱', '罚款'], ['课表', '课程表'], ['招人', '招新'],
  ['对联', '春联'], ['鞭炮', '烟花'], ['讲价', '砍价'],
  ['小鸟', '麻雀'], ['窗沿', '窗台'], ['铁盒', '铁皮盒'],
  ['新芽', '新叶'], ['冬衣', '冬天的衣服'], ['演出结束', '谢幕'],
  ['落选', '没进'], ['橘子', '桔子'], ['粥', '稀饭'],
  ['丢', '不见了'], ['小书', '小册子'], ['旧票', '门票']
]

// 一条查询最多派生出几个变体：表大了以后别让它组合爆炸
const MAX_VARIANTS = 8
const COMPOSABLE_NAMES = new Set(['外婆', '外公', '照片', '拍照', '志愿者', '宿舍', '食堂', '工资', '橘子'])
// 混合检索的覆盖率门槛（字面检索是 0.7）。0.65 仍然拦得住「灯塔里的猫」（0.57）和
// 「明信片的邮资」（0.6）这类沾边句。这个数是看开发集定的；留出集只在最后跑一次（见 docs/reports/eval-v2-zh.md）。
export const HYBRID_MIN_COVER = 0.65
const K1 = 1.2
const B = 0.75
// 重要度只做轻微加权：字面检索是 3 倍乘，BM25 分数量纲不同，照搬会把排序压扁
const WEIGHT_FACTOR = { important: 1.5, normal: 1, minor: 0.75 }

// Word boundaries give independent anchors when Chinese word order changes.
// Keep names, quantities, negation and attributes; skip only conversational glue.
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
const glue = new Set('的 地 得 了 吗 呢 吧 啊 呀 是 在 里 那 这 把 被 给 和 跟 与 我 你 他 她 它 们 很 太 挺 真 就 又 也 都 还 当时 后来 然后 时候 那次 那天 什么 怎么 怎么样 请问 记得 一共 总共 多少'.split(' '))
function wordAnchors(query) {
  if (query.length > 256 || !/^[\p{Script=Han}\s\p{P}]+$/u.test(query)) return []
  const words = []
  let singleEnd = -1
  const plain = query.replace(/是什么意思|怎么办|怎么样|还记得|记不记得/gu, ' ')
    .replace(/(?:多少|几)(?=公里|分钟|小时|[字页篇本次张天元块人件米钱])/gu, ' ')
  for (const { segment, index, isWordLike } of segmenter.segment(plain)) {
    if (!isWordLike) continue
    const word = segment.replace(/^[那这][颗盏条张段件本]/u, '').replace(/(?<=.)[了的]$/u, '')
    if (!word || glue.has(word)) continue
    // ICU can split 橙子 or 绿萝 into two single characters. Keep adjacent
    // singletons together so 橙色桌子 cannot stand in for 橙子.
    if (singleEnd === index && segment.length === 1) words[words.length - 1] += word
    else words.push(word)
    singleEnd = segment.length === 1 ? index + 1 : -1
  }
  return [...new Set(words)].map(word => {
    // Both ends are literal Han characters from the validated question.
    const splitVerb = /^[唱画写寄送借买卖喝吃读翻换修跑打吵拍洗跳]\p{Script=Han}+$/u.test(word)
      ? new RegExp(word[0] + '了(?:一[个场趟张本封架盏把首束段根件只杯份套盘盒双碗颗笔圈]?)?' + word.slice(1), 'u')
      : null
    return { word, splitVerb }
  })
}

// Additional ranking signals only corroborate affirmative event descriptions.
const tentativeOrNegative = new RegExp(`没|未|不|拒绝|取消|假如|如果|原计划|打算|可能|${imaginedEvent.source}`, 'u')
const hypotheticalReport = /计划|目标|预计|希望|据说|听说|听闻|听人说|广告|想去|假设|假想|要是|据称|传闻/u

function containsOrderedClues(text, words) {
  const normalized = canonicalRecallText(text)
  let offset = 0
  for (const word of words) {
    const start = normalized.indexOf(word, offset)
    if (start < 0) return false
    offset = start + word.length
  }
  return true
}

// These elliptical questions identify an event. The cited sentence is the
// result; it need not identify which individual card was chosen, for example.
function scoreFollowUp(query, context) {
  if (!/^(?:那|你|我|它|这次|那次|最后|最终|当时|一共|总共|后来)*(?:打|得|考|拿|拿到)(?:了)?(?:多少|几)分[？?。]*$/u.test(query.trim())) return null
  const topic = context.trim().replace(/^(?:[你我](?:们)?的?)?(?:[那这][篇场次份门项张个])?/u, '')
  if (!/^[\p{Script=Han}]{2,24}$/u.test(topic)) return null
  // Bind both the score and its recipient to this activity. A scale or
  // target score is not an attained score. Start at a clause boundary.
  const score = new RegExp('(?:^|[，,])(?:我的|我那[篇场次份门项张个])?' + topic + '(?:的)?(?:考试)?(?:成绩|得分|分数)(?:是|为|有|出来了[，,](?:[\\p{Script=Han}]{0,3}(?:老师|教练|评委))?给(?:我)?了)?\\s*[零〇一二两三四五六七八九十百\\d]+(?:[.点][零一二三四五六七八九\\d]+)?\\s*分(?=[，,。！!]|$)', 'u')
  return p => p.source === 'then.text' && !p.question && !tentativeOrNegative.test(p.text) && !hypotheticalReport.test(p.text) && score.test(p.text)
}

function followUpEvidence(query, context) {
  const q = query.trim().replace(/[。？?！!]+$/u, '')
  const stored = /^([\p{Script=Han}]{1,12})收(?:起来|好)(?:了[吗么]|了没)$/u.exec(q)
  const choice = /^(挑|选)(?:了)?哪(?:一)?([张本件支枚幅把])$/u.exec(q)
  const amount = /^([\p{Script=Han}]{0,8}(?:款|费|押金|租金|定金))(?:交|缴|付)(?:了)?多少(?:钱)?$/u.exec(q)
  let slot
  if (stored) {
    slot = new RegExp('(?:^|[，,])(?:我)?(?:已经|已)?(?:把|将)?' + stored[1] +
      '收(?:起来了?|好了?|进(?:了)?[\\p{Script=Han}]{1,10}(?:里|中|内)?)(?=$|[，,])', 'u')
  } else if (choice) {
    const object = context.trim().replace(/^(?:收拾|整理|翻找|翻看)/u, '')
    if (!/^[\p{Script=Han}]{2,10}$/u.test(object)) return null
    // Bind the classifier to the object in this clause or its direct antecedent.
    const pickedOne = choice[1] + '(?:了)?一' + choice[2]
    const antecedent = '(?:从' + object + '(?:中|里)|把' + object + '从[^，,和与]{1,12}(?:拿|取|翻)出来[，,])'
    slot = new RegExp('(?:^|[，,])(?:我)?(?:' + pickedOne + object + '|' + antecedent + pickedOne +
      '(?:' + object + '|(?=$|[，,]|寄给|送给|留给|带走|收藏|送人|装进|放进|贴在)))', 'u')
  } else if (amount) {
    slot = new RegExp('(?:^|[，,])(?:我)?(?:交了|缴了|付了)?' + amount[1] +
      '(?:是|为|交了|缴了|付了)?[零〇一二两三四五六七八九十百千万半\\d]+(?:\\.\\d{1,2})?(?:元|块钱?|角)(?:钱)?(?=$|[，,])', 'u')
  } else return null

  const units = contentUnits(context)
  const terms = queryTerms(context).terms
  return p => !p.question && slot.test(p.text) && !imaginedEvent.test(p.text) &&
    !/(?:如果|假如|打算|计划|可能|也许|(?:还没|没有|尚未|未|没|待)(?:交|缴|付)|免缴|更正|记错|别把|不要把)/u.test(p.text) &&
    (Boolean(choice) || (coverage(units, p.text) >= HYBRID_MIN_COVER && matchedTerms(terms, p.text).size > 0 &&
      explicitEvidenceAllows(context, [p.text], '', 'literal')))
}

// These frames ask for an event to be recounted without adding a new
// attribute. Keep the event words intact; a specific question about its
// price, author, outcome, etc. cannot use a mere mention as evidence.
function narrativeSubject(query) {
  const plain = query.trim().replace(/[？?。！!]+$/u, '')
  const match = /^(.+?)(?:那件事|那事儿?|那一回|那回)?(?:到底|究竟)?(?:是怎么回事|怎么回事|是咋回事|是怎么一回事|当时是什么情况)$/u.exec(plain)
  return match?.[1].trim()
}

// Require one identifiable event for a request to recount a subject.
// All the topic words must occur together in an actual source sentence.
function narrativeWitness(rows, query, context, passagesFor) {
  const subject = narrativeSubject(query)
  if (!subject) return null
  const topic = context.trim().replace(/^(?:刚才|之前|上次|上回)?(?:你|我|我们)?(?:说到|提到|聊到|谈到|说起|提起)(?:的)?/u, '')
  const clues = [subject, topic].filter(Boolean).map(clue => canonicalRecallText(clue.trim()))
  if (context.trim() && !topic) return null
  if (!clues.length || clues.some(clue => !queryTerms(clue).terms.size || contentUnits(clue).length < 2)) return null
  let match = null
  for (const [i, row] of rows.entries()) {
    const witness = passagesFor(row, { verified: true }).find(p => {
      if (p.question || p.source !== 'then.text') return false
      const sentence = canonicalRecallText(p.text)
      return clues.every(clue => sentence.includes(clue)) && !tentativeOrNegative.test(sentence) && !hypotheticalReport.test(sentence)
    })
    if (!witness) continue
    if (match) return null
    match = { row, i, variant: query, score: 1, cover: coverage(contentUnits(query), witness.text), witness, evidence: witness }
  }
  return match
}

function requestedQuantity(query) {
  const match = /(?:多少|几)(公里|分钟|小时|[字页篇本次张天元块人件米钱])/u.exec(query)
  if (!match && !query.includes('多少')) return null
  const unit = match?.[1] || ''
  return new RegExp('[零〇一二两三四五六七八九十百千万亿半0-9]+' + (unit === '钱' ? '[元块]' : unit), 'u')
}

// In reading memories, “书里写的…” identifies the source of a clue.
// Only remove the frame if the record itself has that kind.
function readingTopic(query) {
  const plain = query.trim().replace(/[？?。！!]+$/u, '')
  return /^书[里中](?:写|讲|提)(?:到的|到|的)?(.+)$/u.exec(plain)?.[1]
    || /^(?:读(?:了)?(?:一本|那本)?|一本|那本)(?:讲述|关于|讲|写)(.+)的书$/u.exec(plain)?.[1]
    || /^(?:(?:开始|重新)?[读看](?:完|了)?(?:一本|那本)|那本)(?:讲述|关于|讲|写)(.+?)的书(?:[读看](?:完|了一半)了?)?$/u.exec(plain)?.[1]
}

// 读书题里问的阶段（读完 / 开始读 / 读到一半）也是要在原句里核对的条件。
function readingStage(query) {
  return /[读看]完/u.test(query) ? '读完' : /开始[读看]/u.test(query) ? '开始读' : /一半/u.test(query) ? '一半' : ''
}

// Keep fields and dated notes separate: two different revisions cannot
// jointly witness one phrase. The label accompanies a supplemental hit.
function passagesOf(row, { verified = false } = {}) {
  const t = row.then || {}
  const fields = [
    ['then', 'then.text', t.text], ['then', 'then.scene', t.scene], ['then', 'then.thought', t.thought],
    ...(t.feeling || []).map((value, i) => ['then', 'then.feeling[' + i + ']', value]),
    ['quote', 'then.quote.text', t.quote?.text], ['quote', 'then.quote.source', t.quote?.source],
    ...(row.later || []).flatMap((note, i) => {
      const path = 'later[' + i + ']'
      return [['later', path + '.thought', note.thought, note],
        ...(Array.isArray(note.feeling) ? note.feeling : []).map((v, j) => ['later', path + '.feeling[' + j + ']', v, note])]
    })
  ]
  return fields.flatMap(([field, source, raw, note]) => {
    // An imagined label covers the rest of its field, whatever the sentence
    // splitting below would make of it (0.40).
    const value = raw && beforeImaginedLabel(raw)
    if (!value) return []
    if (!verified) return value.split(/[。！？!?；;\n]/u).filter(Boolean).map(text => ({ field, source, text, note }))
    const sentences = [...value.matchAll(/[^。！？!?；;\r\n]+/gu)]
    return sentences.map((match, i) => {
      const next = sentences[i + 1]
      const separator = next && value.slice(match.index + match[0].length, next.index)
      const adjacent = separator === '。' ? next[0] : null
      const question = /[？?]/u.test(value.charAt(match.index + match[0].length))
      return { field, source, text: match[0], note, adjacent, question }
    })
  })
}

// 只起语法作用的单字：只由它们组成的 n-gram 不进索引（和 query-match 的口径一致，但这里只是省空间）
const FUNCTION_CHARS = new Set([...'的了吗呢吧啊呀么着过是在里那这个些次段事就也都还又很把被给跟和与及或是有我你他她它们嘛啦哦呃'])
const GRAM_STOP = new Set([
  '什么', '怎么', '这个', '那个', '我的', '你的', '我们', '他们', '她们', '自己',
  '今天', '昨天', '明天', '后天', '现在', '刚刚', '后来', '以前', '以后', '时候',
  '是不是', '有没有', '一点', '一些', '东西', '事情', '觉得', '知道', '记得',
  '可能', '应该', '还是', '就是', '但是', '因为', '所以', '如果', '然后', '已经',
  '没有', '不是', '可以', '一个', '这样', '那样', '真的', '其实', '比较', '非常',
  '一直', '总是', '大概', '也许', '当然', '不过', '虽然', '只是', '还有', '以及'
])
const STOP_EN = new Set([
  'the', 'and', 'for', 'with', 'what', 'did', 'was', 'were', 'you', 'your', 'she', 'her',
  'his', 'him', 'they', 'them', 'this', 'that', 'there', 'then', 'from', 'about', 'have',
  'has', 'had', 'yesterday', 'today', 'tomorrow', 'just', 'some', 'any', 'how', 'why',
  'when', 'who', 'are', 'not'
])

// 索引用的词：拉丁整词 + 中文 2–3 字滑窗；全由虚词组成的 n-gram 丢掉
export function tokensOf(text) {
  const s = String(text || '').toLowerCase()
  const out = []
  for (const w of s.match(/[a-z]{2,}/g) || []) if (!STOP_EN.has(w)) out.push(w)
  for (const run of separateEmoji(s).replace(/[a-z]+/g, ' ').split(/[\s\p{P}\p{S}]+/u)) {
    const chars = [...run]
    for (let n = 2; n <= 3; n++) {
      for (let i = 0; i + n <= chars.length; i++) {
        const g = chars.slice(i, i + n).join('')
        if (GRAM_STOP.has(g)) continue
        if ([...g].every((c) => FUNCTION_CHARS.has(c))) continue
        out.push(g)
      }
    }
  }
  return out
}

// 查询 → 同义替换的变体（原句永远在第一个）
export function variantsOf(query) {
  const q = String(query || '')
  const out = [q]
  const composable = []
  for (const [a, b] of SYNONYMS) {
    for (const [from, to] of [[a, b], [b, a]]) {
      if (!from || !q.includes(from)) continue
      const v = q.split(from).join(to)
      if (v !== q && !out.includes(v)) out.push(v)
      // Only combine alternate names for the same thing. Pairs such as
      // 买花/花店 are retrieval clues and must not chain into further guesses.
      if (COMPOSABLE_NAMES.has(a)) composable.push([from, to])
      if (out.length >= MAX_VARIANTS) return out
    }
  }
  for (let i = 0; i < composable.length; i++) {
    const [from, to] = composable[i]
    for (const [other, replacement] of composable.slice(i + 1)) {
      if (other === to) continue
      const combined = q.replaceAll(from, to).replaceAll(other, replacement)
      if (!out.includes(combined)) out.push(combined)
      if (out.length >= MAX_VARIANTS) return out
    }
  }
  return out
}

// Cache only the tokenization of exact document text. Corpus statistics still
// belong to this query's visible rows, even when several stores share a process.
const tokenCache = new Map()

function cachedTokens(text, max) {
  if (!max) return tokensOf(text)
  const input = String(text || '')
  const key = createHash('sha256').update(input, 'utf16le').digest('hex')
  let tokens = tokenCache.get(key)
  if (tokens) tokenCache.delete(key) // reinsertion moves a hit to the most recent end
  else tokens = tokensOf(input)
  tokenCache.set(key, tokens)
  if (tokenCache.size > max) tokenCache.delete(tokenCache.keys().next().value)
  return tokens
}

// 倒排索引：每条文本的 tf、长度、df、平均长度
export function buildIndex(texts) {
  const setting = readEnv('TOKEN_CACHE_MAX')
  const n = setting?.trim() ? Number(setting) : NaN
  const max = Number.isSafeInteger(n) && n >= 0 ? n : 20000
  if (!max) tokenCache.clear()
  else while (tokenCache.size > max) tokenCache.delete(tokenCache.keys().next().value)
  const docs = texts.map((text) => {
    const tf = new Map()
    for (const token of cachedTokens(text, max)) tf.set(token, (tf.get(token) || 0) + 1)
    let len = 0
    for (const n of tf.values()) len += n
    return { tf, len }
  })
  const df = new Map()
  let total = 0
  for (const d of docs) {
    total += d.len
    for (const token of d.tf.keys()) df.set(token, (df.get(token) || 0) + 1)
  }
  return { docs, df, n: docs.length, avgdl: total / Math.max(1, docs.length) }
}

export function idfOf(index, token) {
  const df = index.df.get(token) || 0
  return Math.log(1 + (index.n - df + 0.5) / (df + 0.5))
}

// BM25：查询词里的重复只算一次（qtf 忽略），文档内外都按字符 n-gram 计
export function bm25Scores(index, tokens) {
  const scores = new Array(index.docs.length).fill(0)
  const seen = new Set(tokens)
  for (const token of seen) {
    if (!index.df.has(token)) continue
    const idf = idfOf(index, token)
    for (let i = 0; i < index.docs.length; i++) {
      const tf = index.docs[i].tf.get(token)
      if (!tf) continue
      const dl = index.docs[i].len
      scores[i] += idf * ((tf * (K1 + 1)) / (tf + K1 * (1 - B + (B * dl) / index.avgdl)))
    }
  }
  return scores
}

// 一条经历的可检索文本，按字段拆开（用来标 matchedIn / matchedLater）
// 每个字段先去掉「（想象）」标签及其后面的部分（0.40）：标签后面是想象，不参与检索和打分
function partsOf(row) {
  const t = (row && row.then) || {}
  // 没有标签的文本逐字节不变（拼接方式和 0.39 一样）
  const f = (v) => (typeof v === 'string' && v ? beforeImaginedLabel(v) : v)
  return {
    then: [f(t.text), f(t.thought), f(t.scene), (t.feeling || []).map(f).join(' ')].filter(Boolean).join(' '),
    quote: t.quote ? [f(t.quote.text), f(t.quote.source)].filter(Boolean).join(' ') : '',
    later: (row.later || []).map((l) => [f(l.thought), Array.isArray(l.feeling) ? l.feeling.map(f).join(' ') : ''].filter(Boolean).join(' ')).join(' ')
  }
}

// An explicit follow-up can only refer to an event supported by the previous
// topic. A new self-contained query keeps the usual ranking.
// Input should come from the default view; ids of rows carrying a sealed mark are
// never returned unless includeSealed is true.
export function topicFocus(rows, query, context, index, { includeSealed } = {}) {
  if (sealedSwitch(includeSealed)) return focusOf(rows, query, context, index)
  // 打分之前先剔掉带封存标记的行（它们不该影响 BM25 和最高分门槛）；剔掉了就按剩下的行重建索引
  const visible = dropMarked(rows)
  return focusOf(visible, query, context, visible === rows ? index : undefined)
}

function focusOf(rows, query, context, index) {
  if (!context?.trim() || !/^\s*(?:[他她它](?!人|乡|国|处)|当时|后来|最后|那(?:天|回|时|封|盏|根|个|件|里)|换进去的)/u.test(query)) return null
  const corpusIndex = index ?? buildIndex(rows.map(r => Object.values(partsOf(r)).join(' ')))
  const scores = bm25Scores(corpusIndex, tokensOf(variantsOf(context).join(' ')))
  let best = 0
  for (const score of scores) best = Math.max(best, score)
  return new Set(rows.filter((_, i) => scores[i] > 0 && scores[i] >= best * 0.65).map(row => row.id))
}

function markMatched(row, variants) {
  const parts = partsOf(row)
  const matchedIn = []
  const terms = [...new Set(variants.flatMap((v) => [...queryTerms(v).terms]))]
  for (const [label, text] of [['then', parts.then], ['quote', parts.quote], ['later', parts.later]]) {
    if (text && matchedTerms(new Set(terms), text).size) matchedIn.push(label)
  }
  const matchedLater = (row.later || []).filter((l) => {
    const text = [l.thought, Array.isArray(l.feeling) ? l.feeling.join(' ') : ''].filter(Boolean).join(' ')
    return text && matchedTerms(new Set(terms), text).size
  })
  return { matchedIn, matchedLater }
}

// 对一个已经筛好的 rows（封存 / asOf / backend 都由 recall 处理完）做混合排序
// 语义补查（可选）：只有调用方注入 embed（文本 → 单位向量，同步）时才启用。
// 字面门槛和原文核对都查空以后，才按句子向量找最像的一句；要过三道关：
// 相似度够高、明显领先第二名、问句里的人名/数值/否定/阶段等硬约束在这条经历里有原文支撑。
// 不传 embed 时这一段不执行，结果与之前逐字相同。
// 阈值按 bge-m3（gpustack Q8_0，CLS 池化、单位向量）在已公开的 v2/v3/v4/smoke 上校准：零新增误召、零答错。
// 换模型必须重新校准；相似度量纲在模型之间不通用。
export const SEMANTIC_MIN = 0.81
export const SEMANTIC_MARGIN = 0.07
function cosine(a, b) {
  let dot = 0, na = 0, nb = 0
  for (let i = 0; i < a.length; i++) { dot += a[i] * b[i]; na += a[i] * a[i]; nb += b[i] * b[i] }
  return na && nb ? dot / Math.sqrt(na * nb) : 0
}
function semanticPick({ rows, texts, query, context, embed, min, margin, onScores, passagesFor }) {
  const own = embed(query)
  const joint = context ? embed(context + '，' + query) : own
  const scored = []
  for (let i = 0; i < rows.length; i++) {
    let best = null
    for (const passage of passagesFor(rows[i], { verified: true })) {
      if (passage.question || !passage.text?.trim()) continue
      const v = embed(passage.text)
      const sim = cosine(joint, v)
      // 追问时问句本身也得和这句沾边，不能全靠上一轮话题把它带进来。
      const self = context ? cosine(own, v) : sim
      if (!best || sim > best.sim) best = { sim, self, passage }
    }
    if (best) scored.push({ i, ...best })
  }
  scored.sort((a, b) => b.sim - a.sim)
  onScores?.(scored.slice(0, 3).map(x => ({ id: rows[x.i].id, sim: Number(x.sim.toFixed(4)), self: Number(x.self.toFixed(4)), text: x.passage.text, thenText: rows[x.i].then?.text })))
  const [top, second] = scored
  if (!top || top.sim < min || (second && top.sim - second.sim < margin)) return null
  if (context && top.self < min - 0.1) return null
  const row = rows[top.i]
  const known = term => texts.some(t => mentionedIn(t, term))
  if (stageConflict(query, row.then?.text) || missingPerson(namedPeople(query, { known }), texts[top.i])) return null
  const support = [...new Set([row.then?.text, top.passage.text].filter(Boolean))]
  if (!explicitEvidenceAllows(query, support, context, 'semantic')) return null
  return { i: top.i, row, score: top.sim, cover: 0, witness: top.passage, semantic: true }
}

// 问句点了谁的名，这条经历里就得有这个人；写的是别人的事，不是问的那件。
function missingPerson(names, text) {
  return names.some(name => !text.includes(name))
}

// BM25 need not see an isolated character from a compressed verb phrase.
// Within the already accepted shortlist, prefer a passage supporting all
// the same clues and at least one more. Preserve the original order on ties.
function preferMoreClues(ranked, query) {
  if (ranked.length < 2) return ranked
  const units = contentUnits(query.replace(/那(?:一)?(?:回|天|次)$/u, ''))
  if (units.length < 3 || units.length > 64 || units.some(u => u.word)) return ranked
  const chars = [...new Set(units.map(u => u.u))]
  const head = ranked.slice(0, 10).map(hit => {
    const text = hit.witness?.text || hit.row.then?.text || ''
    return { hit, matched: chars.filter(c => text.includes(c)), dominated: 0 }
  })
  for (const current of head) {
    current.dominated = head.filter(other => other.matched.length > current.matched.length &&
      current.matched.every(c => other.matched.includes(c))).length
  }
  return head.sort((a, b) => a.dominated - b.dominated).map(item => item.hit).concat(ranked.slice(head.length))
}

const laterProposal = new RegExp(String.raw`[，,。！；;](?=[^，,。！？；;\n]*(?:明年|明天|下次|下个月|下周|打算|计划|到时候|[一二三四五六七八九十\d]+月(?:就|将|要)|${imaginedEvent.source}))`, 'u')

// Input should come from the default view. Rows carrying a sealed mark (and pointers
// to them) are dropped here as well, unless the caller passes includeSealed: true.
export function hybridRank(options = {}) {
  if (!sealedSwitch(options.includeSealed) && Array.isArray(options.rows)) {
    const rows = dropMarked(options.rows)
    if (rows !== options.rows) options = { ...options, rows }
  }
  if (options.passageFallback && !options.verified && !options.onAudit && !options.context) {
    const calendar = calendarEventQuery(options.query)
    if (calendar && contentUnits(calendar.event).length >= 2) {
      const confirmed = [], uncertain = []
      for (const row of options.rows) {
        const match = calendar.relation(row)
        if (match === true) confirmed.push(row)
        if (match === null) uncertain.push(row)
      }
      const limit = options.limit ?? 3
      const hits = confirmed.length ? rankHybridRows({ ...options, rows: confirmed, query: calendar.event }) : []
      if (!uncertain.length || hits.length >= limit) return hits
      // Repeating the requested month inside a dream cannot date the event itself.
      const datedClues = occurrenceClues(options.query, { dated: true })
      const fullRows = uncertain.filter(row => {
        const body = row.then?.text || ''
        const accepts = factualWitness(datedClues, body)
        return !accepts || accepts(body)
      })
      const fullQuery = fullRows.length ? rankHybridRows({ ...options, rows: fullRows, limit: limit - hits.length }) : []
      if (fullQuery.length || hits.length || options.embed || options.minCover != null) return hits.concat(fullQuery)
      // A dated diary entry may end with a separate plan for another day.
      // Only the opening statement may borrow the diary date; rank its own
      // words and return an intact citation from the original visible row.
      const openings = []
      const originals = new Map()
      for (const row of uncertain) {
        const body = row.then?.text || ''
        const future = laterProposal.exec(body)
        if (!future || /其实|记错|更正|原来|并非|不是/u.test(body.slice(future.index))) continue
        const first = body.slice(0, future.index)
        if (!first || /[？?]/u.test(first)) continue
        if (calendar.relation({ ...row, then: { ...row.then, text: first } }) !== true) continue
        const opening = { id: row.id, day: row.day, at: row.at, weight: row.weight, then: { text: first }, later: [] }
        openings.push(opening)
        originals.set(row.id, row)
      }
      if (!openings.length) return []
      return rankHybridRows({ ...options, rows: openings, query: calendar.event }).map(hit => {
        const original = originals.get(hit.id)
        return { ...original, matchedIn: ['then'], matchedLater: [], hybridMatch: 'passage',
          hybridCover: hit.hybridCover, hybridScore: hit.hybridScore,
          hybridEvidence: { field: 'then', source: 'then.text', text: hit.then.text } }
      })
    }
  }
  const found = rankHybridRows(options)
  if (found.length || !options.passageFallback || options.verified || options.context || options.embed || options.onAudit) return found
  const recap = /^(.{2,80}?)(?:的那件事|那件事|那一回|的那回|那回|的事儿?)[。？?]*$/u.exec(String(options.query || '').trim())
  if (recap) {
    const hits = rankHybridRows({ ...options, query: recap[1], limit: 2 })
    if (hits.length === 1) return hits.slice(0, options.limit ?? 3)
  }
  const alias = familyAlias(String(options.query || ''), options.rows)
  if (!alias) return found
  const event = makePassageVerifier(alias.event)
  return rankHybridRows({ ...options, query: alias.query }).flatMap(hit => {
    const witness = passagesOf(hit, { verified: true }).find(p => p.source === 'then.text' && !p.question &&
      p.text.includes(alias.name) && event([p]).passage)
    return witness ? [{ ...hit, matchedIn: ['then'], matchedLater: [], hybridMatch: 'passage',
      hybridEvidence: { field: 'then', source: witness.source, text: witness.text } }] : []
  })
}

function rankHybridRows({ rows, query, context = '', limit = 3, minCover = HYBRID_MIN_COVER, verified = false, passageFallback = false, onAudit, embed = null, semanticMin = SEMANTIC_MIN, semanticMargin = SEMANTIC_MARGIN, onSemantic }) {
  const q = String(query || '')
  if (!q.trim()) {
    onAudit?.({ bm25Ids: [], acceptedIds: [], candidates: [] })
    return []
  }
  const ctx = String(context || '')
  const texts = rows.map((row) => Object.values(partsOf(row)).filter(Boolean).join(' '))
  const index = buildIndex(texts)
  // 她记忆里有没有这个词（人名、那盆X 的 X 是否真能对上什么）
  const known = term => texts.some(t => mentionedIn(t, term))

  // 门禁：查询本身内容词太少（纯代词 / 省略式追问）时，用「上下文 + 追问」补足；
  // 否则只按这一轮问的话算覆盖率 —— 上下文不替它放行。
  const ownUnits = contentUnits(q)
  // 内容单元 ≤3 的问句按字面检索的门槛（0.7）：三个词里对上两个是 0.667，
  // 0.65 会放行「桂花糕」「灯塔猫」「去北京」这类少了关键字的句子（独立复审抓到的）。
  const gateCover = ownUnits.length <= 3 ? Math.max(minCover, 0.7) : minCover
  const gateText = ownUnits.length <= 1 && ctx ? ctx + ' ' + q : q
  const gateVariants = variantsOf(gateText)
  const canonicalQuery = passageFallback && !verified ? canonicalRecallText(gateText) : gateText
  const unboundAmount = /(?:多[高重长宽深远厚大快久贵]|多少(?!公里|分钟|小时|公斤|厘米|[字页篇本次张天元块人件米钱]))/u.test(q)
  const alternate = minCover !== HYBRID_MIN_COVER || unboundAmount || gateVariants.includes(canonicalQuery) ? null : {
    units: contentUnits(canonicalQuery), terms: queryTerms(canonicalQuery).terms,
    verify: makePassageVerifier(gateText, { headKnown: known })
  }
  const prepared = gateVariants.map(variant => {
    const anchors = wordAnchors(variant)
    return { variant, units: contentUnits(variant), terms: queryTerms(variant).terms, anchors }
  })
  const contextUnits = ctx ? contentUnits(ctx) : []
  const contextTerms = queryTerms(ctx).terms
  const quantity = requestedQuantity(q)
  const topic = readingTopic(q)
  const readingWords = topic ? wordAnchors(topic) : []
  const rankTokens = [...tokensOf(gateVariants.join(' ')), ...(alternate ? tokensOf(canonicalQuery) : []), ...tokensOf(ctx)]
  const bm = bm25Scores(index, rankTokens)
  let maxBm = 1e-9
  for (const score of bm) if (score > maxBm) maxBm = score

  // “最后去了吗” has no destination of its own. Require the previous event
  // even on the direct path; a different record mentioning 去 cannot answer.
  const attendanceFocus = passageFallback && !verified && ctx && /^(?:最后|后来)去了吗[？?]?$/u.test(q.trim())
    ? focusOf(rows, q, ctx, index) : null
  const scoreEvidence = passageFallback && !verified && ctx && minCover === HYBRID_MIN_COVER ? scoreFollowUp(q, ctx) : null
  const occurrence = (passageFallback || verified) ? occurrenceClues(q) : []
  const factualByRow = new Map()
  if (occurrence.length) {
    for (const [i, row] of rows.entries()) {
      if (!imaginedEvent.test(texts[i])) continue
      const passages = passagesOf(row, { verified: true })
      // A later note can confirm an earlier wish. Each candidate must carry
      // the actual action and object in its own field, including on fallback.
      const source = passages.map(p => p.text).join('。')
      const accepts = factualWitness(occurrence, source)
      if (!accepts) continue
      const factual = passages.filter(p => !p.question).flatMap(p => {
        const clauses = imaginedEvent.test(p.text) ? p.text.split(eventClauseEnd) : [p.text]
        return clauses.flatMap(clause => {
          const mark = imaginedEvent.exec(clause)
          const text = mark ? clause.slice(0, mark.index) : clause
          return text.trim() && accepts(text) ? [{ ...p, text, adjacent: null }] : []
        })
      })
      factualByRow.set(row, factual)
    }
  }
  const passagesFor = (row, options) => factualByRow.get(row) ?? passagesOf(row, options)
  const picked = []
  for (let i = 0; i < rows.length; i++) {
    const factual = factualByRow.get(rows[i])
    if (factual && !factual.length) continue
    if (attendanceFocus && !attendanceFocus.has(rows[i].id)) continue
    if (scoreEvidence && !/[零〇一二两三四五六七八九十百\d]\s*分(?!钟|贝|米|钱|期|之)/u.test(texts[i])) continue
    // “猫呢？” still asks about a cat, even when the previous topic matches perfectly.
    if (ctx && ownUnits.length === 1 && !coverage(ownUnits, texts[i])) continue
    let best = { cover: 0, hits: 0, variant: gateText }
    for (const { variant, units, terms } of prepared) {
      const cover = coverage(units, texts[i])
      const hits = matchedTerms(terms, texts[i]).size
      if (cover > best.cover || (cover === best.cover && hits > best.hits)) best = { cover, hits, variant }
    }
    let direct = best.hits >= 1 && best.cover >= gateCover
    let evidence
    if (direct && factual) {
      evidence = factual.find(p => prepared.some(({ units, terms }) =>
        matchedTerms(terms, p.text).size && coverage(units, p.text) >= gateCover))
      direct = Boolean(evidence)
    }
    if (!direct && alternate && matchedTerms(alternate.terms, texts[i]).size && coverage(alternate.units, texts[i]) >= gateCover) {
      const hit = alternate.verify(passagesFor(rows[i], { verified: true }), { direct: true })
      if (hit?.passage && !hit.passage.question && (!quantity || quantity.test(hit.passage.text))
        && !tentativeOrNegative.test(hit.passage.text)
        && matchedTerms(alternate.terms, hit.passage.text).size && coverage(alternate.units, hit.passage.text) >= gateCover) {
        direct = true
        evidence = hit.passage
        best = { variant: canonicalQuery, cover: coverage(alternate.units, evidence.text) }
      }
    }
    if (!direct) {
      if (minCover !== HYBRID_MIN_COVER) continue
      const hasContext = Boolean(ctx && coverage(contextUnits, texts[i]) >= gateCover && matchedTerms(contextTerms, texts[i]).size)
      let passages
      for (const { variant, units, anchors } of prepared) {
        if (!anchors.length || !anchors.every(({ word }) => [...word].every(ch => texts[i].includes(ch)))) continue
        passages ??= passagesFor(rows[i])
        evidence = passages.find(p => {
          if (quantity && !quantity.test(p.text)) return false
          if (!hasContext && anchors.length === 1) return Boolean(anchors[0].splitVerb?.test(p.text))
          if (!hasContext && !anchors.some(({ word }) => word.length >= 2)) return false
          return anchors.every(({ word, splitVerb }) => p.text.includes(word) || splitVerb?.test(p.text))
        })
        if (evidence) {
          best = { variant, cover: coverage(units, texts[i]) }
          break
        }
      }
      if (!evidence && !factual && rows[i].kind === '读书' && readingWords.some(({ word }) => word.length >= 2)) {
        const t = rows[i].then
        for (const [field, raw] of [['then', t.text], ['quote', t.quote?.text]]) {
          if (raw?.split(/[。！？!?；;\n]/u).some(p => readingWords.every(({ word }) => p.includes(word)) && (!quantity || quantity.test(p)))) {
            evidence = { field }
            break
          }
        }
      }
      if (!evidence) continue
    }
    const score = (0.75 * (bm[i] / maxBm) + 0.25 * best.cover) * (WEIGHT_FACTOR[rows[i].weight] || 1)
    picked.push({ i, row: rows[i], score, cover: best.cover, variant: best.variant, direct, evidence,
      ...((direct || factual) && evidence ? { witness: evidence } : {}) })
  }

  // A remembered quotation or a short list of clues in their original order
  // can distinguish two candidates with similar bag-of-words scores.
  if (passageFallback && !verified && picked.length > 1 && !ctx) {
    const words = (canonicalQuery === q ? prepared[0].anchors : wordAnchors(canonicalQuery)).map(a => a.word)
    if (words.length >= 2) {
      let verify = alternate?.verify
      for (const hit of picked) {
        const samePassage = passagesFor(hit.row, { verified: true }).some(p => {
          if (p.question || !containsOrderedClues(p.text, words)) return false
          verify ??= makePassageVerifier(q, { headKnown: known })
          return Boolean(verify([p], hit).passage)
        })
        if (samePassage) hit.score += 0.25
      }
    }
  }
  // 问句明写了阶段（再试一次 / 读完 / 修好），原句明写相反阶段的候选不是问的那一回。
  // 全部冲突时按查空处理，交给下面有原文核对的补查。
  for (let k = picked.length - 1; k >= 0; k--) {
    if (stageConflict(q, picked[k].row.then?.text)) picked.splice(k, 1)
  }
  picked.sort((a, b) => Number(b.direct) - Number(a.direct) || b.score - a.score || String(b.row.at).localeCompare(String(a.row.at)))
  // If the coverage gate abstains, check the bounded BM25 pool for independent
  // clues in one source passage. Keep the candidate audit and explicit model
  // route unchanged; their callers already perform their own verification.
  // Without a unit, a matched topic or incidental number cannot establish
  // a requested measurement. Keep these questions on the original gate.
  const fallback = !verified && passageFallback && !picked.length && !unboundAmount && minCover === HYBRID_MIN_COVER
  const checkPassages = verified || fallback
  let ranked = picked
  const followUp = passageFallback && !verified && ctx.trim() && !picked.length && minCover === HYBRID_MIN_COVER
    ? scoreEvidence || followUpEvidence(q, ctx) || recipientFollowUp(q, ctx) || giftFollowUp(q, ctx, () => namedPeople(ctx, { known })) : null
  if (checkPassages || followUp || onAudit) {
    let poolScores = bm
    if (fallback) {
      const alternate = aliasTokensText(gateText)
      if (alternate) poolScores = bm25Scores(index, [...rankTokens, ...tokensOf(alternate)])
    }
    const bmPool = poolScores.map((score, i) => ({ score, i })).filter(p => p.score > 0)
      .sort((a, b) => b.score - a.score || a.i - b.i).slice(0, 10)
    const previous = new Map(picked.map(p => [p.i, p]))
    const pool = new Set([...previous.keys(), ...bmPool.map(p => p.i)])
    // Compounds in a compressed query may be written with intervening
    // modifiers. Add a bounded character-IDF channel for passage review.
    if (fallback && !ctx && ownUnits.length >= 3 && ownUnits.length <= 48) {
      const chars = [...new Set(ownUnits.filter(u => !u.word).map(u => u.u))]
      const scores = new Float64Array(texts.length)
      for (const c of chars) {
        const matched = []
        for (let i = 0; i < texts.length; i++) if (texts[i].includes(c)) matched.push(i)
        const weight = Math.log((1 + texts.length) / (1 + matched.length))
        for (const i of matched) scores[i] += weight
      }
      const extra = Array.from(scores, (score, i) => ({ score, i })).filter(p => p.score > 0 && !pool.has(p.i))
        .sort((a,b) => b.score - a.score).slice(0, 6)
      for (const { i } of extra) pool.add(i)
    }
    const verify = checkPassages ? makePassageVerifier(topic ? [topic, readingStage(q)].filter(Boolean).join(' ') : gateText, { headKnown: known }) : null
    const focus = checkPassages ? focusOf(rows, q, ctx, index) : null
    const candidates = []
    if (checkPassages) ranked = []
    for (const i of pool) {
      const old = previous.get(i)
      let reason = old ? 'hybrid-gate' : 'bm25-only'
      let accepted = Boolean(old)
      if (checkPassages) {
        const row = rows[i]
        if (focus && !focus.has(row.id)) {
          if (onAudit) candidates.push({ id: row.id, decision: 'rejected', reason: 'different-context' })
          continue
        }
        const allowNew = minCover === HYBRID_MIN_COVER && (!ctx || ownUnits.length !== 1 || coverage(ownUnits, texts[i]) > 0)
        let passages = passagesFor(row, { verified: true })
        if (topic) passages = row.kind === '读书' ? passages.filter(p => p.source === 'then.text' || p.source === 'then.quote.text') : []
        const hit = (old || allowNew) && !stageConflict(q, row.then?.text) && verify(passages, old)
        accepted = Boolean(hit?.passage)
        if (accepted) {
          const base = old || { i, row, variant: gateText, cover: hit.cover,
            score: fallback ? hit.quality : bm[i] / maxBm, supplemental: true }
          ranked.push({ ...base, witness: hit.passage })
          reason = old ? 'hybrid-with-passage' : 'bm25-with-passage'
        } else reason = hit?.reason || 'hybrid-gate'
      }
      if (onAudit) candidates.push({ id: rows[i].id, decision: accepted ? 'accepted' : 'rejected', reason })
    }
    if (followUp && !ranked.length) {
      for (const { i } of bmPool) {
        const witness = passagesFor(rows[i], { verified: true }).find(followUp)
        if (!witness) continue
        ranked.push({ row: rows[i], variant: q, cover: coverage(ownUnits, witness.text),
          score: bm[i] / maxBm, evidence: witness, witness, i })
        if (onAudit) Object.assign(candidates.find(c => c.id === rows[i].id),
          { decision: 'accepted', reason: 'context-with-passage' })
      }
    }
    if (fallback && !ranked.length && !quantity) {
      const match = eventClueMatcher(q, ctx, index)
      if (match) {
        const hits = []
        for (const { i } of bmPool) {
          const row = rows[i]
          if (stageConflict(q, row.then?.text)) continue
          const witness = passagesFor(row, { verified: true }).find(match)
          if (witness) hits.push({ row, i, witness, supplemental: true,
            cover: coverage(ownUnits, witness.text), score: bm[i] / maxBm })
          if (hits.length > 1) break
        }
        if (hits.length === 1) {
          ranked = hits
          if (onAudit) Object.assign(candidates.find(c => c.id === hits[0].row.id),
            { decision: 'accepted', reason: 'event-clues-with-passage' })
        }
      }
    }
    if (fallback) ranked.sort((a, b) => b.score - a.score || bm[b.i] - bm[a.i])
    onAudit?.({ bm25Ids: bmPool.map(p => rows[p.i].id), acceptedIds: ranked.map(p => p.row.id), candidates })
  }
  if (!verified && passageFallback && minCover === HYBRID_MIN_COVER) {
    if (!ranked.length) {
      const hit = narrativeWitness(rows, q, ctx, passagesFor)
      if (hit && !stageConflict(q, hit.witness.text)) ranked = [hit]
    }
    const names = [...new Set([...namedPeople(q, { known }), ...knownTitledPeople(q, known)])]
    if (names.length) {
      const checkTopic = makeNamedTopicCheck(q, names)
      ranked = ranked.filter(p => !missingPerson(names, texts[p.i]) && (!checkTopic || checkTopic(texts[p.i])))
    }
    // 不管候选从哪条路径来，动作或交接方向与问句相反的都不返回（只比“当时”这段叙述，不看后记）
    ranked = ranked.filter(p => !directionConflict(q, [p.row.then?.text, p.row.then?.scene].filter(Boolean).join('。')))
    const opposite = interpersonalConflict(q)
    if (opposite) ranked = ranked.filter(p => !opposite(p.row.then?.text || ''))
    const wrongQuantity = quantityConflict(q)
    if (wrongQuantity) ranked = ranked.filter(p => !wrongQuantity(texts[p.i]))
    const futureOnly = ranked.length && plannedOnly(q, index)
    if (futureOnly) ranked = ranked.filter(p => !futureOnly(factualByRow.has(p.row) ? p.witness.text : texts[p.i]))
    const relative = ranked.length && otherRelative(q)
    if (relative) ranked = ranked.filter(p => !relative(texts[p.i]))
    // Lending establishes possession, but does not establish a later return.
    if (/(?:还给|还了回去|归还|退还|还回去|还回来)/u.test(q)) {
      ranked = ranked.filter(p => !/借给|借出|借走|借来|借了/u.test(p.row.then?.text || '') ||
        /还给|归还|退还|还[了回到]|送回|交回|拿回|收回|取回/u.test(texts[p.i]))
    }
  }
  if (embed && !ranked.length && !verified && passageFallback && minCover === HYBRID_MIN_COVER) {
    const hit = semanticPick({ rows, texts, query: q, context: ctx, embed, min: semanticMin, margin: semanticMargin, onScores: onSemantic, passagesFor })
    if (hit) ranked = [hit]
  }
  if (!verified && passageFallback && minCover === HYBRID_MIN_COVER) ranked = preferMoreClues(ranked, q)
  if (ranked.length > 1 && passageFallback && !verified) {
    const lesson = /(?:第([一二三四五六七八九十\d]+)(?:次上|节)|头一回上).*课/u.exec(q)
    if (lesson) {
      const number = magnitude(lesson[1] || '一')
      const same = new RegExp('第' + number + '节(?:课|[^，。]{1,8}课)', 'u')
      const shortlist = ranked.slice(0, 10).map(hit => ({ hit, confirmed: same.test(magnitude(hit.row.then?.text || '')) }))
      ranked = shortlist.sort((a, b) => Number(b.confirmed) - Number(a.confirmed)).map(x => x.hit).concat(ranked.slice(shortlist.length))
    }
  }
  return ranked.slice(0, limit).map((p) => {
    if (p.witness) {
      const { field, text, source, note } = p.witness
      return { ...p.row, matchedIn: [field], matchedLater: note ? [note] : [],
        ...(p.semantic ? { hybridMatch: 'semantic' } : p.supplemental ? { hybridMatch: 'verified' } : p.evidence ? { hybridMatch: 'passage' } : {}),
        hybridEvidence: { field, text, source },
        hybridScore: Number(p.score.toFixed(6)), hybridCover: Number(p.cover.toFixed(6)) }
    }
    const matched = p.evidence
      ? { matchedIn: [p.evidence.field], matchedLater: p.evidence.note ? [p.evidence.note] : [] }
      : markMatched(p.row, [p.variant])
    return { ...p.row, ...matched, ...(p.evidence ? { hybridMatch: 'passage' } : {}), hybridScore: Number(p.score.toFixed(6)), hybridCover: Number(p.cover.toFixed(6)) }
  })
}
