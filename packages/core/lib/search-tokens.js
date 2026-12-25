// 主动查询档的独立分词与 BM25。实现照搬 A9a，不依赖主线召回入口。
import { separateEmoji } from './query-match.js'
import { createHash } from 'node:crypto'
import { readEnv } from './env.js'
import { scanLatinTokens, hasLatinLetters } from './latin-tokens.js'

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
const K1 = 1.2
const B = 0.75

// 高频但不携带信息的词：不参与重叠计算，避免「今天/什么/我的」把不相关的东西拉进来
const STOP = new Set([
  '什么', '怎么', '这个', '那个', '我的', '你的', '他的', '她的', '我们', '他们', '她们', '自己',
  '昨天', '今天', '明天', '后天', '前天', '现在', '刚刚', '后来', '以前', '以后', '时候',
  '是不是', '有没有', '一点', '一些', '东西', '事情', '觉得', '知道', '记得', '忘了',
  '可能', '应该', '还是', '就是', '但是', '因为', '所以', '如果', '然后', '已经',
  '没有', '不是', '可以', '一个', '这样', '那样', '真的', '其实', '比较', '非常', '特别',
  '一直', '总是', '大概', '也许', '当然', '而是', '并且', '或者', '不过', '虽然', '只是',
  '还有', '以及', '关于', '对于', '买了', '了什', '说了', '去了', '来了', '看到', '做了',
  'the', 'and', 'for', 'with', 'what', 'did', 'was', 'were', 'you', 'your', 'she', 'her', 'his',
  'him', 'they', 'them', 'this', 'that', 'there', 'then', 'from', 'about', 'have', 'has', 'had',
  'yesterday', 'today', 'tomorrow', 'just', 'some', 'any', 'how', 'why', 'when', 'who', 'are', 'not'
])

// 数量、否定和时间方向仍是内容单位；这里只分功能词，不做冲突判断。
export const ENGLISH_QUALIFIERS = new Set(`not no never without before after first last earlier later since until all none only every both some zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion neither nor`.split(' '))
export const ENGLISH_QUESTION_WORDS = new Set('how many much which what when where who why whom whose'.split(' '))
export const ENGLISH_FUNCTION_WORDS = new Set(`a an the and or but if as at by for from in into of on onto out over under up down to with within about above across against along among around behind below beneath beside besides between beyond despite during except inside near off outside past per round through throughout toward towards under underneath unlike upon via am are be been being can could dare did do does doing had has have having is may might must ought shall should was were will would he her hers herself him himself his i it its itself me mine my myself our ours ourselves she their theirs them themselves they us we you your yours yourself yourselves this that these those there here than then therefore thus also again else ever just own same so still such too very any each either other another both all none some only not no never nor without before after first last earlier later since until every zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen twenty thirty forty fifty sixty seventy eighty ninety hundred thousand million billion`.split(' '))

// 限定词从功能词集合中排除；first/last 另按 NOT_KEY 处理，BM25 仍能看到。
for (const word of ENGLISH_QUALIFIERS) ENGLISH_FUNCTION_WORDS.delete(word)

const FILLER = new Set([
  '怎么样', '怎样', '上次', '之前', '最近', '说说', '讲讲', '聊聊', '说过', '提过', '讲过', '记不记得', '还记得',
  '跟我', '说的', '讲的', '提到', '那件', '那次', '那段', '那天', '那个时候',
  'remember', 'recall', 'tell', 'me', 'do', 'does', 'know', 'talk', 'about'
])

function skipEnglish(word, { ranking = false } = {}) {
  if (ENGLISH_QUALIFIERS.has(word)) return !ranking && (word === 'first' || word === 'last')
  return ENGLISH_FUNCTION_WORDS.has(word) || ENGLISH_QUESTION_WORDS.has(word) || STOP.has(word) || (!ranking && FILLER.has(word))
}

export function skipEnglishRankingToken(word) {
  return skipEnglish(word, { ranking: true })
}

// 只起语法作用的单字：只由它们组成的 n-gram 不进索引（和 query-match 的口径一致，但这里只是省空间）
export const FUNCTION_CHARS = new Set([...'的了吗呢吧啊呀么着过是在里那这个些次段事就也都还又很把被给跟和与及或是有我你他她它们嘛啦哦呃'])
export const GRAM_STOP = new Set([
  '什么', '怎么', '这个', '那个', '我的', '你的', '我们', '他们', '她们', '自己',
  '今天', '昨天', '明天', '后天', '现在', '刚刚', '后来', '以前', '以后', '时候',
  '是不是', '有没有', '一点', '一些', '东西', '事情', '觉得', '知道', '记得',
  '可能', '应该', '还是', '就是', '但是', '因为', '所以', '如果', '然后', '已经',
  '没有', '不是', '可以', '一个', '这样', '那样', '真的', '其实', '比较', '非常',
  '一直', '总是', '大概', '也许', '当然', '不过', '虽然', '只是', '还有', '以及'
])
export const STOP_EN = new Set([
  'the', 'and', 'for', 'with', 'what', 'did', 'was', 'were', 'you', 'your', 'she', 'her',
  'his', 'him', 'they', 'them', 'this', 'that', 'there', 'then', 'from', 'about', 'have',
  'has', 'had', 'yesterday', 'today', 'tomorrow', 'just', 'some', 'any', 'how', 'why',
  'when', 'who', 'are', 'not'
])

// main 的旧 token 口径单独保留给中文查询；不是公开的新切分 API。
export function legacyTokensOf(text) {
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

// legacyTokensOf 的带位置版本。先整串小写，再把每个小写码元映射回原文码点区间。
// 逐字小写只用于计算映射宽度；切词始终使用整串小写结果，保留 final sigma 等上下文规则。
export function legacyTokenSpans(text) {
  const raw = String(text || '')
  const lowered = separateEmoji(raw.toLowerCase())
  const originalStarts = new Array(lowered.length)
  const originalEnds = new Array(lowered.length)
  let loweredOffset = 0
  for (let originalStart = 0; originalStart < raw.length;) {
    const char = String.fromCodePoint(raw.codePointAt(originalStart))
    const originalEnd = originalStart + char.length
    const folded = char.toLowerCase()
    for (let i = 0; i < folded.length; i++) {
      originalStarts[loweredOffset + i] = originalStart
      originalEnds[loweredOffset + i] = originalEnd
    }
    loweredOffset += folded.length
    originalStart = originalEnd
  }
  const located = (token, start) => ({
    token,
    start: originalStarts[start],
    end: originalEnds[start + token.length - 1]
  })
  const out = []
  for (const match of lowered.matchAll(/[a-z]{2,}/g)) {
    if (!STOP_EN.has(match[0])) out.push(located(match[0], match.index))
  }
  // 把 [a-z]+ 当分隔与下面直接排除它们是同一切段口径；不压缩分隔可避免丢失原文位置。
  for (const match of lowered.matchAll(/[^\sa-z\p{P}\p{S}]+/gu)) {
    const chars = []
    let offset = match.index
    for (const char of match[0]) {
      chars.push({ char, start: offset })
      offset += char.length
    }
    for (let n = 2; n <= 3; n++) {
      for (let i = 0; i + n <= chars.length; i++) {
        const gram = chars.slice(i, i + n).map(item => item.char).join('')
        if (GRAM_STOP.has(gram)) continue
        if (chars.slice(i, i + n).every(item => FUNCTION_CHARS.has(item.char))) continue
        const start = chars[i].start
        const end = chars[i + n - 1].start + chars[i + n - 1].char.length
        out.push({ token: gram, start: originalStarts[start], end: originalEnds[end - 1] })
      }
    }
  }
  return out
}

// 建索引专用：一次算出扩展 token、main token 和旧长度，不在数组上挂文档长度。
export function indexTokensOf(text) {
  const raw = String(text || '')
  const legacyTokens = legacyTokensOf(raw)
  if (!hasLatinLetters(raw)) return { tokens: legacyTokens, legacyTokens, len: legacyTokens.length }
  const out = []
  for (const token of scanLatinTokens(raw)) {
    const gateKey = token.compatibility ? token.folded : token.key
    if (gateKey.length < 2 || skipEnglishRankingToken(gateKey)) continue
    out.push(...token.keys)
  }
  for (const token of legacyTokens) if (!/^[a-z]+$/.test(token)) out.push(token)
  return { tokens: out, legacyTokens, len: legacyTokens.length }
}

// 索引用的词：拉丁整词及等价键 + 中文 2–3 字滑窗；全由虚词组成的 n-gram 丢掉。
export function tokensOf(text) {
  const raw = String(text || '')
  const legacy = !hasLatinLetters(raw)
  const out = legacy ? legacyTokensOf(raw) : indexTokensOf(raw).tokens
  Object.defineProperty(out, 'legacyQuery', { value: legacy, enumerable: false })
  return out
}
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
  if (!max) return indexTokensOf(text)
  const input = String(text || '')
  const key = createHash('sha256').update(input, 'utf16le').digest('hex')
  let tokens = tokenCache.get(key)
  if (tokens) tokenCache.delete(key) // reinsertion moves a hit to the most recent end
  else tokens = indexTokensOf(input)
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
  let allLegacy = true
  const docs = texts.map((text) => {
    const tf = new Map()
    const { tokens, legacyTokens, len } = cachedTokens(text, max)
    for (const token of tokens) tf.set(token, (tf.get(token) || 0) + 1)
    if (tokens === legacyTokens) return { tf, legacyTf: tf, len }
    allLegacy = false
    const legacyTf = new Map()
    for (const token of legacyTokens) legacyTf.set(token, (legacyTf.get(token) || 0) + 1)
    return { tf, legacyTf, len }
  })
  const df = new Map()
  const legacyDf = allLegacy ? df : new Map()
  let total = 0
  for (const d of docs) {
    total += d.len
    for (const token of d.tf.keys()) df.set(token, (df.get(token) || 0) + 1)
    if (!allLegacy) for (const token of d.legacyTf.keys()) legacyDf.set(token, (legacyDf.get(token) || 0) + 1)
  }
  return { docs, df, legacyDf, n: docs.length, avgdl: total / Math.max(1, docs.length) }
}

export function idfOf(index, token) {
  const df = index.df.get(token) || 0
  return Math.log(1 + (index.n - df + 0.5) / (df + 0.5))
}

// BM25：查询词里的重复只算一次（qtf 忽略），文档内外都按字符 n-gram 计
export function bm25Scores(index, tokens, { legacy: forceLegacy = null } = {}) {
  const scores = new Array(index.docs.length).fill(0)
  const seen = new Set(tokens)
  const legacy = forceLegacy ?? (tokens?.legacyQuery === true || ![...seen].some(token => hasLatinLetters(token)))
  const df = legacy && index.legacyDf ? index.legacyDf : index.df
  for (const token of seen) {
    if (!df.has(token)) continue
    const documentFrequency = df.get(token) || 0
    const idf = Math.log(1 + (index.n - documentFrequency + 0.5) / (documentFrequency + 0.5))
    for (let i = 0; i < index.docs.length; i++) {
      const doc = index.docs[i]
      const tf = (legacy && doc.legacyTf ? doc.legacyTf : doc.tf).get(token)
      if (!tf) continue
      // 全部旧长度为 0 时 avgdl 也是 0；扩展倒排仍可能有 tf，不能做 0/0。
      const denominator = index.avgdl > 0
        ? tf + K1 * (1 - B + (B * doc.len) / index.avgdl)
        : tf + K1 * (1 - B)
      scores[i] += idf * ((tf * (K1 + 1)) / denominator)
    }
  }
  return scores
}
