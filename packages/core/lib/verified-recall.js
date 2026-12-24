import { contentUnits, coverage, matchedTerms, queryTerms } from './query-match.js'
import { beforeImaginedLabel, factualWitness, makeEventEvidenceCheck, occurrenceClues } from './event-evidence.js'
import { makeRoleCheck, reversedTransfer } from './verified-roles.js'

// These forms normalize lexical identity. Related objects or actions belong in
// candidate generation, where they cannot silently satisfy a missing premise.
const aliases = [
  ['外婆', '姥姥'], ['外公', '姥爷'], ['照片', '相片'], ['拍照', '照相'],
  ['宿舍', '寝室'], ['工资', '薪水'], ['食堂', '饭堂'], ['橘子', '桔子'],
  ['喉咙', '嗓子'], ['疼', '痛'], ['看见', '看到'], ['听见', '听到'],
  ['半边', '一半'], ['围脖', '围巾'], ['星期', '礼拜'],
  ['牌子', '品牌'], ['价格', '价钱', '售价'], ['生日', '出生日期'],
  ['地址', '住址'], ['颜色', '色彩'], ['照料', '照顾', '照看'],
  ['电子邮件', '电邮'], ['搭乘', '乘坐'], ['误点', '晚点'],
  ['施工', '修建'], ['道歉', '认错'], ['争吵', '吵架', '拌嘴'],
  ['回复', '答复'], ['丢失', '不见了', '丢了'], ['旁边', '边上'],
  ['爸爸', '父亲'], ['妈妈', '母亲'], ['哥哥', '兄长'], ['姐姐', '胞姐'],
  ['铁盒', '铁皮盒'], ['河道', '河流'], ['变迁', '改道'], ['对联', '春联'],
  ['罚款', '罚钱'], ['补课', '家教'], ['停水', '没水'], ['过站', '坐过了站'],
  ['读完', '看完'], ['聚餐', '一起吃饭'], ['停电', '没电'], ['安静', '宁静'],
  ['证件照', '标准照'], ['钱', '钱款'], ['罚款', '罚了钱'],
  ['想通', '想明白'], ['小孩', '孩子'], ['寄出', '寄走'], ['没问题', '没事']
]
const dictionary = new Map(aliases.flatMap(([key, ...forms]) => forms.map(form => [form, key])))
const aliasPattern = new RegExp([...dictionary.keys()].sort((a, b) => b.length - a.length).join('|'), 'gu')
// 只合并完整的三位分组，原文和引用仍保留逗号。
export function ungroupNumbers(text) {
  return text.replace(/(?<!\d)(?<!\d[.,])\d{1,3}(?:,\d{3})+(?!\d|,\d)/gu, n => n.replaceAll(',', ''))
}

const canonical = text => ungroupNumbers(text).normalize('NFKC').toLowerCase().replace(aliasPattern, form => dictionary.get(form))
  .replace(/周(?=[一二三四五六日天])/gu, '星期')
export { canonical as canonicalRecallText }
// Search the original BM25 index with equivalent names in either direction.
export function aliasTokensText(query) {
  return aliases.filter(forms => forms.some(form => query.includes(form))).flat().join(' ')
}

const words = new Intl.Segmenter('zh', { granularity: 'word' })
const stop = new Set('我 你 他 她 它 我们 你们 他们 的 地 得 了 吗 呢 吧 啊 呀 是 在 里 那 这 把 被 给 和 跟 与 很 太 挺 真 就 又 也 都 还 有 有没有 是不是 后来 当时 时候 时 之后 之前 然后 什么 怎么 多少 怎么样 记得 上次 那次 那天 那个 那件 事情 请问 说说 提到 过 着 一个 一下 已经 终于 下来 下去 起来 上来 上去 出来 出去 进来 进去 过来 过去'.split(' '))

function anchorsOf(text) {
  return [...new Set(Array.from(words.segment(text), s => s.isWordLike ? s.segment : '')
    .map(w => w.replace(/(?<=.)[了的着]$/u, ''))
    .filter(w => w && !stop.has(w)))]
}

// “那本书”“那个故事”指着一样具体的东西，引用的原句得说到它（书名号也算说到了书）。
function deicticHead(q) {
  const m = /[那这](?:本|盆|个|张|封|件|台|把|只|条|盏|颗|段|篇|枚|首|部)/u.exec(q)
  if (!m) return null
  const rest = q.slice(m.index + m[0].length)
  if (/^(?:讲|写|关于|叫|是)/u.test(rest)) return null
  const head = [...words.segment(rest)].find(s => s.isWordLike)?.segment
  if (!head || /[谁哪什么几多]/u.test(head)) return null
  // ICU 有时把动词粘在名词后（书看）；只取到第一个常见动词前。
  return head.replace(/[看读写做买拿送寄收放吃喝听说去来是被了的].*$/u, '') || null
}

// Typed values, named places/people and requested attributes must occur in the
// cited passage. A high score elsewhere in the record cannot supply them.
const quantities = /[零〇一二两三四五六七八九十百千万半\d]+(?:\.\d+)?(?:公里|分钟|小时|千克|公斤|厘米|毫升|月份|元|块|岁|点|月|年|日|号|周|天|页|行|圈|趟|把|张|支|封|本|次|米|层|楼|颗|杯|台|名|位|斤)/gu
const facets = /品牌|牌子|型号|学名|产地|邮资|配方|生日|价格|费用|报名费|学费|运费|票价|地址|邮编|电话号码|手机号|姓名|身份证号|保质期|序列号|材质|国籍|长度|重量|版本号/gu
const negatives = /(?:没有|没能|没|从未|未曾|并未|不曾|不再|并非|不是|未|不)([\p{Script=Han}])/gu
const qDigits = '零一二三四五六七八九'
export function magnitude(text) {
  return text.replace(/[零〇一二两三四五六七八九十百千万]+/gu, (n) => {
    if (!/[十百千万]/u.test(n)) return [...n].map(c => qDigits.indexOf(c.replace('〇', '零').replace('两', '二'))).join('')
    let total = 0, part = 0, last = 0
    for (const char of n) {
      const unit = { 十: 10, 百: 100, 千: 1000, 万: 10000 }[char]
      if (unit === 10000) { total += (part + last || 1) * unit; part = 0; last = 0 }
      else if (unit) { part += (last || 1) * unit; last = 0 }
      else last = qDigits.indexOf(char.replace('〇', '零').replace('两', '二'))
    }
    return String(total + part + last)
  })
}

function constraintsOf(q) {
  const required = new Set(q.match(facets) || [])
  // “X 的 Y 有什么用” specifically asks about Y, even if X identifies the memory.
  const purpose = /(?:^|的)([\p{Script=Han}]{1,8})(?:有什么用(?:途)?|用来做什么|能做什么用)[？?。!！]*$/u.exec(q)
  if (purpose) required.add(purpose[1])
  // A short possessive noun phrase can have a compound head split by the tokenizer.
  const compound = /^[\p{Script=Han}]{0,10}(?:市场|集市|花市|书店|车站|校园|公园|茶馆|广场)的([\p{Script=Han}]{2,6})[？?。!！]*$/u.exec(q)
  if (compound && !/[过了着没是否谁哪几怎么]/u.test(compound[1])) {
    for (const word of anchorsOf(compound[1])) required.add(word)
  }
  // Removing a part and using it on another object is a two-action premise.
  const requiresRemoval = /(?:拆下|卸下|拆掉|拆走|卸掉).*(?:拿去|用来|装到|换到|装在)/u.test(q)
  for (const m of q.matchAll(/《([^》]+)》|[“「]([^”」]+)[”」]/gu)) required.add(m[1] || m[2])
  for (const m of q.matchAll(/阿[\p{Script=Han}]|星期[一二三四五六日天]|[红黄绿蓝紫白黑橙灰粉]色/gu)) required.add(m[0])
  for (const m of q.matchAll(/爸爸|妈妈|姐姐|妹妹|哥哥|弟弟|外公|外婆|爷爷|奶奶|[东西南北][门岸堤桥]|[上中下]旬|去年|前年|明年/gu)) required.add(m[0])
  for (const m of q.matchAll(/[小老][赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦许何吕张曹严华金魏陶姜谢邹苏潘刘徐叶陆林杜马胡唐姚江顾郑兰红明芳青]/gu)) required.add(m[0])
  for (const m of q.matchAll(/[a-z]+[-_]?\d+[a-z\d_-]*|(?<![a-z\d])\d{2,}(?![a-z\d])/gu)) required.add(m[0])
  for (const a of anchorsOf(q)) {
    if (a.length >= 2 && /(?:站|馆|店|校|场|寺|村|街|巷|路|公园|医院|教室|大楼|广场)$/u.test(a)) required.add(a)
  }
  // The proper name preceding a station suffix may be a separate ICU token.
  for (const m of q.matchAll(/(?:^|[在到从去往\s，,])([\p{Script=Han}]{1,5}(?:车站|站台|站))(?=$|[\s看听买卖借还等上下见遇找拿接领寄取的搭发乘停])/gu)) {
    if (!/[坐过到进出一]/u.test(m[1])) required.add(m[1])
  }
  for (const m of q.matchAll(/(?:从|在|去|往)(东边|西边|南边|北边|东方|西方|南方|北方|国外|海外|[\p{Script=Han}]{1,3}(?:省|市|县|镇|街|路|巷|村))/gu)) required.add(m[1])
  const leaf = /的([^的，。！？?\s]{1,5})[？?。！!]*$/u.exec(q)?.[1]
  // A single nominal head (笔的颜色, 书里的猫) denotes the requested thing.
  // A full predicate after 的 can contain further actions and temporal clauses.
  if (leaf && !/(?:哪|谁|什么|多少|几|怎么|如何)/u.test(leaf) && anchorsOf(leaf).length === 1
    && !/[，,。；;]/u.test(q)) required.add(anchorsOf(leaf)[0])
  const object = /(?:看见|遇见|捡到|找到|带走|取走|借到|归还|买了|卖了)(?:过|了)?(?:那|这|一)?(?:张|只|本|把|件|台|个)?([\p{Script=Han}]{1,5}?)(?:呢|吗|么)?[？?。！!]*$/u.exec(q)?.[1]
  if (object && !/(?:谁|哪|什么|几|多少|没有)/u.test(object) && anchorsOf(object).length === 1) required.add(anchorsOf(object)[0])
  // 哪一天 / 哪一张 ask which one; an independent exact count still binds.
  // “再试一次”“又做一次”说的是又做了一回，不是一个要核对的次数。
  const values = [...q.matchAll(quantities)]
    .filter(m => !(m[0].startsWith('一') && q[m.index - 1] === '哪'))
    .filter(m => !(m[0] === '一次' && /(?:再|又|重新)[\p{Script=Han}]?$/u.test(q.slice(0, m.index))))
    .map(m => magnitude(m[0]))
  const questionUnit = /(?:多少|几)(公里|分钟|小时|公斤|厘米|字|页|篇|本|次|张|天|元|块|人|件|米|钱)/u.exec(q)?.[1]
  const asksColor = /(?:什么颜色|什么色|啥色|哪种颜色|颜色是|颜色[？?])/u.test(q)
  return { required: [...required], values, questionUnit, asksColor, requiresRemoval, negated: [...q.matchAll(negatives)].map(m => m[1]) }
}

// 问句点名的人。中文人名在 ICU 分词里通常切成“姓 + 单字”（季/远、侯/一/鸣），常用词则整词切出
// （高兴、黄色、白天），据此识别，不依赖人名表。只取姓加一字或姓加称谓，避免把后面的动词并进来。
// 只收单独成字时几乎不作别的意思的姓。张（那张）、周（考试周）、车、时、和、管、费、陶、金、方、白、江、高……
// 常作量词、名词或连词，单字起名时不认；“老/小 + 姓”仍按 BROAD_SURNAMES 认。
const SURNAMES = new Set([...'王李刘陈杨赵吴徐孙朱胡郭何罗梁宋谢许韩唐冯邓曹彭曾肖田董袁潘蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪廖贾夏韦邹孟熊秦邱尹薛闫段雷侯黎贺顾郝龚邵严覃武戴莫孔汤季葛倪聂殷詹耿俞阮翁骆靳祁蒲饶牟缪褚窦戚岑晏瞿佟臧闵苟邬姬栾隋甄邝佘'])
const BROAD_SURNAMES = new Set([...'王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤季葛常温康施文牛樊葛邢安齐易乔伍庞颜倪庄聂章鲁岳翟殷詹申欧耿关兰焦俞左柳甘祝包宁尚符舒阮柯纪梅童凌毕单季裴霍涂成苗谷盛曲翁冉骆蓝路游辛靳管柴蒙鲍华喻祁蒲房滕屈饶解牟艾尤阳时穆农司卓古吉缪简车项连芦麦褚娄窦戚岑景党宫费卜冷晏席卫米柏宗瞿桂全佟应臧闵苟邬边卞姬师和仇栾隋商刁沙荣巫寇桑郎甄丛仲虞敖巩明佘池查麻苑迟邝'])
const TITLES = /^(?:老师|阿姨|叔叔|师傅|大爷|大妈|奶奶|爷爷|同学|医生|大夫|姐姐|哥哥|姐|哥|叔|姨|伯|婶|总|经理|教练)$/u
// For lexical retrieval only. A title can be tokenized together with a
// surname. Require the full address to exist in the caller's visible rows.
export function knownTitledPeople(query, known) {
  const names = []
  for (const m of query.matchAll(/([\p{Script=Han}])(老师|师傅|阿姨|叔叔|经理|医生|教练|校长|船长|队长|站长|馆长|店长|主任)/gu)) {
    if (BROAD_SURNAMES.has(m[1]) && known(m[0])) names.push(m[0])
  }
  return names
}

// Resolve only an explicit first-person family apposition from visible
// event text, e.g. “我妹妹陈晴来了”. Multiple distinct names are ambiguous.
export function familyAlias(query, rows) {
  const m = /^(?:我(?:的)?)?(妹妹|姐姐|哥哥|弟弟|堂妹|表妹|堂姐|表姐|表哥|堂哥|女儿|儿子)(.+)$/u.exec(query)
  if (!m || m[2].length < 2) return null
  const pattern = new RegExp('(?:^|[，。；,]|我(?:的)?)' + m[1] +
    '([\\p{Script=Han}]{2,3}?)(?=[，。；,]|打电话|发消息|发微信|坐|来了|走了|回家|说|从|要去)', 'gu')
  const names = new Set()
  for (const row of rows) {
    // 0.40：「（想象）」标签后面的名字不拿来认人（见 event-evidence.js）
    const text = beforeImaginedLabel(row.then?.text || '')
    if (/[“「？?]/u.test(text)) continue
    for (const match of text.matchAll(pattern)) if (BROAD_SURNAMES.has(match[1][0])) names.add(match[1])
  }
  if (names.size !== 1) return null
  const [name] = names
  return { name, event: m[2], query: name + m[2] }
}
const NOT_NAME_TAIL = new Set([...'的了是在和说也都就又把被给让跟去来到个些里上下中边们'])
// known（可选）：判断一个词在她的记忆里出现过没有。传入时，“姓 + 单字”要么在记忆里出现过（认识的人），
// 要么处在人的位置上（句首或“和/跟/帮/给/陪/被……”之后，后面不是“那/的/了”），才算人名。
// 这样“韩青教我”“帮唐蔓搬家”照样要求有这个人，“宋词那首词”“青岑看我”的误认不拿来卡。姓 + 称谓、老/小 + 姓照常认。
const PERSON_BEFORE = /^(?:和|跟|给|帮|陪|找|请|被|让|向|问|对|与|同|替|叫|是|等|见|送|带|接|告诉|跟着)$/u
const NOT_PERSON_AFTER = /^(?:那|这|的|了|吗|呢|吧|啊|里|们)/u
export function namedPeople(text, { known = null } = {}) {
  const segs = [...words.segment(String(text || ''))].filter(s => s.isWordLike)
  const names = new Set()
  for (let i = 0; i < segs.length; i++) {
    const a = segs[i], b = segs[i + 1]
    if (!b || b.index !== a.index + a.segment.length) continue
    if (/^[老小]$/u.test(a.segment) && b.segment.length === 1 && BROAD_SURNAMES.has(b.segment)) { names.add(a.segment + b.segment); continue }
    if (a.segment.length !== 1 || !SURNAMES.has(a.segment)) continue
    if (TITLES.test(b.segment)) names.add(a.segment + b.segment)
    else if (b.segment.length === 1 && !NOT_NAME_TAIL.has(b.segment)) {
      const after = segs[i + 2]
      const personSlot = (i === 0 || PERSON_BEFORE.test(segs[i - 1].segment)) && !(after && NOT_PERSON_AFTER.test(after.segment))
      if (!known || personSlot || known(a.segment + b.segment)) names.add(a.segment + b.segment)
    }
  }
  return [...names]
}

// 书名号本身就说明那是一本书：“那本书”可以由“读完《候鸟旅馆》”支撑。
const satisfies = (p, term) => p.includes(term) || (term === '书' && /《[^》]+》/u.test(p))
export { satisfies as mentionedIn }

// 同一件事常有几个阶段的记录（开始读 / 读到一半 / 读完，第一次 / 第二次，坏了 / 修好）。
// 问句明说了阶段，原句明说的是相反阶段，就不是问的那一回。只看双方明写的词，不做推断。
const stageWords = {
  start: /开始|第一次|头一回|初次/u,
  // 按句式认“又一回”：第 N 次、再 + 动词 + 一次/一回、又 + 动词 + 了一跤/一次……
  again: /第[二两三四五六七八九十\d]+(?:次|回)|再次|再[\p{Script=Han}]{1,2}(?:一次|一回|一遍|一趟)|再(?:试|做|来|去|读|写|看)|重新|又一次|又[\p{Script=Han}]{1,2}了(?:一|个)?[次跤回遍趟]|又(?:去|做|读|试|摔|买|借|来)/u,
  end: /[读看写织做画抄]完|修好|做好|完成了?|结束了?/u
}
// “学”单独成词、后面紧跟一个动作（学/包/饺子、学/骑车）是刚开始学；数学、同学、开学、学会都整词切出。
function startsLearning(text) {
  const segs = [...words.segment(text)].filter(x => x.isWordLike)
  return segs.some((x, i) => (x.segment === '学' || x.segment === '学着') && segs[i + 1] && segs[i + 1].segment !== '着')
}
export function stageConflict(question, text) {
  const q = String(question || ''), p = String(text || '')
  const has = (s, kind) => stageWords[kind].test(s) || (kind === 'start' && startsLearning(s))
  if (has(q, 'start') && !has(q, 'again') && !has(p, 'start') && (has(p, 'again') || has(p, 'end'))) return true
  if (has(q, 'again') && !has(q, 'start') && has(p, 'start') && !has(p, 'again')) return true
  if (has(q, 'end') && !has(q, 'start') && has(p, 'start') && !has(p, 'end')) return true
  if (/修好/u.test(q) && !/修好/u.test(p) && /坏/u.test(p)) return true
  // 序数写明且不同（第三次 / 第二次）就是另一回。
  const nth = s => /第([一二两三四五六七八九十\d]+)(?:次|回)/u.exec(s)?.[1]?.replace('两', '二')
  if (nth(q) && nth(p) && nth(q) !== nth(p)) return true
  // 问“又/再/第 N 次”而原句没写这是又一回，原句说的是唯一或头一回那次。
  const repeatAsked = stageWords.again
  // “去过两次”“来了三回”也写明了不止一回。
  const repeatTold = /第[二两三四五六七八九十\d]+(?:次|回)|再|又|重新|还是|跟上次|和上次|[过了][两二三四五六七八九几十]+(?:次|回|趟|遍)/u
  if (repeatAsked.test(q) && !repeatTold.test(p)) return true
  return false
}
// 问句和原句写了同一个阶段词（都说“第二次”“读完”），这本身是一条线索。
// 只认同一个词：“织完”和“修好”同属完成，但不是同一件事的线索。
// 已经作为线索数过的词（“修好”本身就是锚点）不再重复计数。
function stageAgrees(question, text, counted = []) {
  return Object.values(stageWords).some(re => {
    const word = re.exec(question)?.[0]
    return Boolean(word) && text.includes(word) && !counted.some(a => a.includes(word) || word.includes(a))
  })
}

function allows(p, rules, question) {
  if (rules.required.some(term => !satisfies(p, term))) return false
  if (rules.requiresRemoval && !/(?:拆|卸|取下|取出|摘下)/u.test(p)) return false
  if (rules.asksColor && !/[红黄蓝绿青紫黑白橙灰粉棕褐金银]/u.test(p)) return false
  if (rules.values.length || rules.questionUnit) {
    const numberText = magnitude(p)
    if (rules.values.some(value => !new RegExp('(?<![0-9])(?<![0-9]\\.)' + value.replace('.', '\\.'), 'u').test(numberText))) return false
    if (rules.questionUnit && !new RegExp('[0-9半]+' + (rules.questionUnit === '钱' ? '[元块]' : rules.questionUnit), 'u').test(numberText)) return false
  }
  const negativePredicates = [...p.matchAll(negatives)].map(m => m[1])
  if (rules.negated.some(verb => !negativePredicates.includes(verb))) return false
  for (const [a, b] of opposingActions) {
    if ((question.includes(a) && !p.includes(a) && p.includes(b))
      || (question.includes(b) && !p.includes(b) && p.includes(a))) return false
  }
  return !negativePredicates.some(verb => question.includes(verb) && !rules.negated.includes(verb)
    && !/(?:有没有|是否|是不是|能不能|吗|么)/u.test(question))
}

const opposingActions = [
  ['买', '卖'], ['借', '还'], ['寄出', '收到'], ['开启', '关闭'],
  ['签收', '拒收'], ['取消', '举行'], ['通过', '落选'], ['获胜', '落败'],
  ['同意', '拒绝'], ['加入', '退出'], ['出发', '抵达']
]

// 基础准入用的方向核对：显式交接的方向正好反过来（“他借给我”对“我借给他”），这条经历不是问的那件事。
// 不用字面相反表：借→还、寄出→收到、出发→抵达是同一过程的前后两步，“没同意”就是“拒绝”，
// “还”还常作副词——对抗测试里这些都会把正确记忆拦掉（2026-11-30，681 对新编例句）。
export function directionConflict(question, text) {
  return reversedTransfer(canonical(String(question || '')), canonical(String(text || '')))
}

const correction = /^\s*(?:更正(?:一下)?[：:，,]|纠正一下|(?:我)?(?:记错|说错|弄错)了|其实(?:不是|并非|没有))/u

function continuesEvent(first, second) {
  if (!second || /(?:另外|另一|换了个|顺便|隔天|次日|第二天|却|并非|其实|没|不是|交给|让人|请人)/u.test(second)) return false
  if (/[和跟与对向请让帮]|(?:他们|她们|两人|二人|另一个|碰见|遇见|看见|各自|分别|一对|两[盏把部台辆])/u.test(first)) return false
  // An explicit reference to the same named object, e.g. “这枚怀表……”.
  const nominal = /^\s*(?:这|那)(?:枚|台|辆|把|张|本|件|块|条|盏|顶|座|盒|支|只)(.+)/u.exec(second)
  if (nominal) {
    const head = [...words.segment(nominal[1])][0]?.segment
    if (!head || head.length < 2 || !first.includes(head)) return false
    const predicate = nominal[1].slice(head.length)
    return /^(?:的[\p{Script=Han}]{1,4})?(?:用|装有|装着|配有|配着)/u.test(predicate)
      && !/[，,]|(?:交给|改由|换成另一)/u.test(predicate)
  }
  // A subject pronoun alone is insufficient. Require an explicit object reference too.
  if (!/^\s*(?:他|她|我)(?:就|便|随即|接着|又)?(?:用|拿|把它|给它)/u.test(second)) return false
  if (!/(?:把它|给它|将它|它的|好它|了它)/u.test(second) || /[，,；;]|(?:顺手|转而|然后|并且)/u.test(second)) return false
  const pronoun = second.trimStart()[0]
  if ((pronoun === '我') !== /^\s*我/u.test(first)) return false
  if ((pronoun === '他' && /妈妈|姐姐|妹妹|外婆|奶奶/u.test(first))
    || (pronoun === '她' && /爸爸|哥哥|弟弟|爷爷|外公/u.test(first))) return false
  return true
}

// A semantic reviewer may span sentences, while explicitly named people and
// requested attributes still need textual support somewhere in that event.
export function explicitEvidenceAllows(query, texts, context = '', guard = 'literal') {
  const q = canonical(query)
  if (!texts.some(makeEventEvidenceCheck(query))) return false
  const source = texts.join('。')
  if (texts.length > 1) {
    const accepts = factualWitness(occurrenceClues(query), source)
    if (accepts && !texts.some(accepts)) return false
  }
  const p = canonical(source)
  const rules = constraintsOf(q)
  // The model handles paraphrases of actions and places. Keep hard factual
  // constraints (named people, values, requested attributes) as independent vetoes.
  if (!makeRoleCheck(q)(p)) return false
  const people = q.match(/男朋友|女朋友|前夫|前妻|儿子|女儿|堂兄|表姐|岳父|岳母/gu) || []
  if (people.some(role => !p.includes(role))) return false
  const requestedFacets = new Set(q.match(facets) || [])
  const strictTerms = rules.required.filter(term => requestedFacets.has(term)
    || /^(?:阿.|[小老].|星期.|爸爸|妈妈|姐姐|妹妹|哥哥|弟弟|外公|外婆|爷爷|奶奶|[红黄绿蓝紫白黑橙灰粉]色|[a-z\d].*)$/u.test(term))
  if (guard === 'semantic') {
    // A paraphrase can express polarity with a different verb. A direct
    // contradiction about the same verb remains a veto.
    const negated = rules.negated.filter(verb => p.includes(verb))
    if (!allows(p, { ...rules, required: strictTerms, negated }, q)) return false
    const head = /(?:里|中)的([^的，。！？?\s]{1,5}?)(?:说了什么|写了什么|讲了什么|[？?。!！]*$)/u.exec(q)?.[1]
    if (head && !p.includes(head)) return false
    const bare = anchorsOf(q)
    if (!context && /^[\p{Script=Han}]{4,6}$/u.test(q) && !/[这那有没不在把用从去来进出取做买写读听说学算交还变看过了着]/u.test(q)
      && bare.length === 2 && bare.every(a => a.length >= 2) && !p.includes(bare[1])) return false
    return true
  }
  const required = q.includes('的') ? rules.required : strictTerms
  if (!allows(p, { ...rules, required }, q)) return false
  const askedHead = /(?:里|中)的([\p{Script=Han}]{1,6}?)(?:说了什么|讲了什么|写了什么)/u.exec(q)?.[1]
  if (askedHead && !p.includes(askedHead)) return false
  if (!context && q.replace(/[\s\p{P}]/gu, '').length <= 7 && !/[谁几怎哪什了着过把不没去来再做买算听看读烧吃挣钱收放写寄送]/u.test(q)) {
    return anchorsOf(q).every(anchor => p.includes(anchor))
  }
  return true
}

// headKnown（可选）：“那盆植物”里的“植物”如果在她记忆里哪儿都对不上，说明问句用的是上位词或泛称，
// 不拿它当硬约束；记忆里确实有这样东西时才要求引文说到它。
export function makePassageVerifier(query, { headKnown = null } = {}) {
  const checkEvent = makeEventEvidenceCheck(query)
  const roleCheck = makeRoleCheck(query)
  const q = canonical(query)
  const units = contentUnits(q)
  const terms = queryTerms(q).terms
  const anchors = anchorsOf(q)
  const rules = constraintsOf(q)
  const named = deicticHead(q)
  const head = named && (!headKnown || headKnown(named)) ? named : null
  return (passages, previous) => {
    let best
    let compatible = false
    const normalized = passages.map(passage => canonical(passage.text))
    // When two explicit topics are present in this record, cite a passage
    // containing both. A different field or a later revision can describe
    // another event, even when their combined BM25 score is excellent.
    const present = [...new Set([...anchors, ...terms])].filter(a => a.length >= 2
      && normalized.some(p => p.includes(a)))
    // Prefer a single sentence. Consider an adjacent pair only if neither sentence
    // alone covers the explicit clues and the second points back to the first.
    const windows = []
    for (const [i, passage] of passages.entries()) {
      const second = passage.adjacent
      if (correction.test(passage.text) || correction.test(second || '')) continue
      windows.push({ passage, p: normalized[i], pair: false })
      if (!continuesEvent(passage.text, second) || correction.test(passages[i + 1]?.adjacent || '')) continue
      const tail = canonical(second)
      if (!present.some(a => normalized[i].includes(a) && !tail.includes(a))
        || !present.some(a => tail.includes(a) && !normalized[i].includes(a))) continue
      const text = passage.text + '。' + second
      windows.push({ passage: { ...passage, text, question: passages[i + 1]?.question }, p: canonical(text), pair: true })
    }
    for (const { passage, p, pair } of windows) {
      if (!checkEvent(passage.question ? passage.text + '？' : passage.text) || !roleCheck(passage.text)) continue
      if (!allows(p, rules, q)) continue
      if (stageConflict(q, p)) continue
      if (head && !satisfies(p, head)) continue
      if (!present.every(a => p.includes(a))) continue
      compatible = true
      const cover = coverage(units, p)
      const hits = matchedTerms(terms, p).size
      const anchorsHit = anchors.filter(a => /^[a-z]+$/u.test(a)
        ? (p.match(/[a-z]+/gu) || []).includes(a) : p.includes(a))
      // One long noun with many overlapping bigrams is still only one clue.
      const independent = anchorsHit.filter(a => !anchorsHit.some(b => b !== a && b.includes(a)))
      const clues = independent.length + (stageAgrees(q, p, independent) ? 1 : 0)
      const meaningful = independent.some(a => a.length >= 2)
      const lexical = hits > 0 && clues >= 2 && (meaningful || clues >= 3)
        && cover >= 0.36 && clues >= Math.ceil(anchors.length * 0.45)
      const oldEvidence = previous?.evidence && previous.evidence.field === passage.field
        && (!previous.evidence.text || previous.evidence.text === passage.text)
      if (pair ? !lexical : !(lexical || oldEvidence || (previous && (hits > 0 || meaningful)))) continue
      const quality = cover + 0.03 * independent.length
      if (!best || (best.pair && !pair) || (best.pair === pair && quality > best.quality)) {
        best = { passage, cover, quality, pair }
      }
    }
    return best || { reason: compatible ? 'insufficient-lexical-evidence' : 'unverified-constraint' }
  }
}
