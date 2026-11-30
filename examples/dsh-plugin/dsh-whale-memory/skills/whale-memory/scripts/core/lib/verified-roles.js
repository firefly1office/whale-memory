// 核对显式的两方交接。把「甲借给乙」和「乙向甲借」投影到同一对交出人、接收人。
const roles = '志愿者|工作人员|管理员|图书馆员|售票员|收银员|快递员|维修工|负责人|值班员|保安|馆员|老师|师傅|同事|邻居|老板|朋友|学生|店员|医生|护士|姐姐|妹妹|哥哥|弟弟|妈妈|爸爸|母亲|父亲|奶奶|爷爷|外婆|外公|姥姥|姥爷|我'
const surname = '[赵钱孙李周吴郑王冯陈褚卫蒋沈韩杨朱秦尤许何吕施张孔曹严华金魏陶姜戚谢邹苏潘葛范彭郎鲁韦昌马苗方俞任袁柳伍余米薛戴宋庞熊舒项祝董梁杜阮蓝季贾路江童颜郭林徐罗邓曾胡唐程陆高孟黎叶钟黄夏毛贺龚谭袁白顾穆]'
const nameChar = '(?:(?![的那这把将借给递从向用使过到手以])\\p{Script=Han})'
const person = '(?:' + surname + '(?:老师|师傅|医生|阿姨|叔叔)|' + roles + '|[小阿老]' + nameChar + '|' + surname + nameChar + '{1,2})'
const before = new RegExp('(' + person + ')$', 'u')
const after = new RegExp('^(' + person + ')(?=$|[的那这去来过拿带在到也却就又把被将向时问手一两三四五六七八九十了吗呢呀吧用使保以暂备？?！!])', 'u')
const roleAliases = { 母亲: '妈妈', 父亲: '爸爸', 姥姥: '外婆', 姥爷: '外公' }
const forward = /借给|借予|还给|归还给|送给|赠给|寄给|交给|转交给|递给|发给|传给|交还给/gu
const reverse = /(?:向|跟|找|从)([\p{Script=Han}]{1,8}?)(?:那里|那儿|手里|手中|那边|处)?(借到|借来|借过|借了|借用|借|收到|接过|领到|拿到|取走|接到)/gu
const receipt = /(?:收到|接到|接过|拿到)([\p{Script=Han}]{1,6}?)(寄来|送来|还来|递来|转交|寄|赠送|借给|归还|送)(?:的|来|给)/gu
const clauses = text => String(text).normalize('NFKC').split(/[，,。；;！？!?\n]/u)

function relation(verb) {
  if (/借/u.test(verb)) return 'loan'
  if (/还/u.test(verb)) return 'return'
  if (/赠|送给|赠送/u.test(verb)) return 'gift'
  if (/寄/u.test(verb)) return 'mail'
  return 'transfer'
}

function actor(fragment, side) {
  const clean = fragment.trim().replace(/(?:当时|后来|最后|曾经|又|曾|先|亲手)$/u, '')
  const known = (side === 'left' ? before : after).exec(clean)
  // In a fully delimited transfer slot, a two- or three-character personal
  // name need not start with a surname from the common-name list.
  const slot = side === 'left'
    ? /(?:^|当初是|原来是|当时是|就是|是不是)([\p{Script=Han}]{2,3})$/u
    : /^([\p{Script=Han}]{2,3}?)(?:$|的吗|了[吗么]?|[，。])/u
  const name = known?.[1] ?? slot.exec(clean)?.[1]
  if (!name || /谁|哪个|有人|当时|后来|那里|当初|地方|东西|一起/u.test(name)) return null
  // Exclude punctuation-free fragments where a grammatical word looks like part of a name.
  if (/[把给借递在将的那这过到从向]/u.test(name)) return null
  return roleAliases[name] || name
}

function frames(text) {
  const result = []
  function add(giver, receiver, verb, object) {
    if (giver && receiver && giver !== receiver) result.push({ giver, receiver, action: relation(verb), object })
  }
  for (const s of clauses(text)) {
    let previousEnd = 0
    for (const m of s.matchAll(forward)) {
      const prefix = s.slice(previousEnd, m.index)
      // 把 can also be a classifier in 把一把伞. Only a marker following a person identifies the giver.
      const marker = [...prefix.matchAll(/[把将]/gu)].findLast(m => actor(prefix.slice(0, m.index), 'left'))?.index ?? -1
      const giver = actor(marker < 0 ? prefix : prefix.slice(0, marker), 'left')
      const object = marker < 0 ? '' : prefix.slice(marker + 1)
      previousEnd = m.index + m[0].length
      add(giver, actor(s.slice(previousEnd).replace(/^了/u, ''), 'right'), m[0], object)
    }
    for (const m of s.matchAll(reverse)) {
      add(actor(m[1], 'right'), actor(s.slice(0, m.index), 'left'), m[2], s.slice(m.index + m[0].length))
    }
    for (const m of s.matchAll(receipt)) {
      add(actor(m[1], 'right'), actor(s.slice(0, m.index), 'left'), m[2])
    }
  }
  return result
}

// 只给 reversedTransfer 用的补充句式。经历是第一人称叙述，省略的主语就是“我”。
// 这些句式不进 makeRoleCheck，免得改变原文核对与本地模型路径的行为。
// 人：沿用上面的 person，再补“X姐/X叔/X老板”这类称呼、亲属称呼、更宽的姓和代词。
const broadSurname = '[王李张刘陈杨黄赵吴周徐孙马朱胡郭何高林罗郑梁谢宋唐许韩冯邓曹彭曾肖田董袁潘于蒋蔡余杜叶程苏魏吕丁任沈姚卢姜崔钟谭陆汪范金石廖贾夏韦付方白邹孟熊秦邱江尹薛闫段雷侯龙史陶黎贺顾毛郝龚邵万钱严覃武戴莫孔向汤季葛常温康施文牛樊邢安齐易乔伍庞颜倪庄聂章鲁岳翟殷詹申欧耿关兰焦俞左柳甘祝包宁尚符舒阮柯纪梅童凌毕单裴霍涂成苗谷盛曲翁冉骆蓝路游辛靳管柴蒙鲍华喻祁蒲房滕屈饶解牟艾尤阳时穆农司卓古吉缪简车项连芦麦褚娄窦戚岑景党宫费卜冷晏席卫米柏宗瞿桂全佟应臧闵苟邬边卞姬师和仇栾隋商刁沙荣巫寇桑郎甄丛仲虞敖巩明佘池查麻苑迟邝]'
const kin = '爸妈|我妈|我爸|家里人|姑姑|姑父|舅舅|舅妈|姨妈|姨父|婶婶|伯伯|堂[哥姐弟妹]|表[哥姐弟妹]|室友|同学'
const titled = '\\p{Script=Han}(?:姐|叔|哥|姨|婶|伯|老板|师傅|老师|阿姨)'
const looseHan = '(?:(?![的那这把将借给递从向用使过到手以了吗呢两几半个本台件只张些来去])\\p{Script=Han})'
const loosePerson = '(?:' + kin + '|' + titled + '|' + person + '|' + broadSurname + looseHan + '{1,2}|他|她)'
// 代词消解只用较稳的人名（亲属、X叔/X姐、常见姓），避免把“管子”当成姓管的人
const reliablePerson = new RegExp('(?:' + kin + '|' + titled + '|' + person + ')', 'gu')
const personAnywhere = new RegExp(loosePerson, 'u')
const personAtEnd = new RegExp('(' + loosePerson + ')$', 'u')
const personAtStart = new RegExp('^(' + loosePerson + ')(?=$|[的那这一两几半个本把台件只张些了吗呢给去来过拿带在到也就又被将向时问手用寄送借还递捎塞卖买，。])', 'u')
const personAtLead = new RegExp('^(' + loosePerson + ')', 'u')
const cleanName = name => name && name.replace(/[了吗呢么]+$/u, '')
function who(fragment, side) {
  let text = String(fragment || '').trim()
  if (side === 'left') text = text.replace(/(?:跑来|过来|来|去|又|也|就|还|先|都|当时|后来|然后|最后|临上车|直接|已经|顺便|亲手)+$/u, '')
  // 接收人前面的修饰（寄给在外地的艾洵、交给楼下的保安）去掉再认
  else text = text.replace(/^(?:在)?[^的，。]{1,6}的(?=\p{Script=Han})/u, '')
  const hit = (side === 'left' ? personAtEnd : personAtStart).exec(text)
  if (hit) return cleanName(hit[1])
  const lead = side === 'left' && personAtLead.exec(text)
  if (lead) return cleanName(lead[1])
  // 主语省略：左边找不到任何人（去快递点、直接），按第一人称“我”
  return side === 'left' && !personAnywhere.test(text) ? '我' : null
}
function looseRelation(verb) {
  return /[买卖]|淘|入手|收走/u.test(verb) ? 'sale' : relation(verb)
}
function looseFrames(text) {
  const result = []
  // 逐句（句号分）再逐小句（逗号分）建帧；sentence 用来判断这笔交接说的是不是问句里的那样东西
  for (const sentence of String(text).normalize('NFKC').split(/[。；;！？!?\n]/u)) for (const c of clauses(sentence)) {
    const siblings = clauses(sentence).filter(x => x !== c)
    const add = (giver, receiver, verb) => { if (giver && receiver && giver !== receiver) result.push({ giver, receiver, action: looseRelation(verb), clause: c, sentence, siblings }) }
    for (const f of frames(c)) result.push({ ...f, giver: cleanName(f.giver), receiver: cleanName(f.receiver), clause: c, sentence, siblings })
    // “我把 X 借给 Y”：交出人在第一个把/将之前（后面的“一把伞”是量词）
    const subject = n => c.slice(0, n).replace(/[把将].*$/u, '')
    // A 给 B 寄/送/借：我给爸妈寄了海苔
    for (const m of c.matchAll(/给([^给，。]{1,4}?)(寄|送|借|还|带|递|捎)/gu)) add(who(c.slice(0, m.index), 'left'), who(m[1], 'right'), m[2])
    // A 把 X 借给/卖给/给了 B
    for (const m of c.matchAll(/(递回给|还回给|送回给|寄回给|交还给|借给|还给|送给|寄给|交给|递给|卖给|给了)/gu)) add(who(subject(m.index), 'left'), who(c.slice(m.index + m[0].length).replace(/^了/u, ''), 'right'), m[0])
    // 从/向/跟/找/问 B（那）借/要/拿：接收人是左边的人；买只认从/向/找/问（“跟 X 买”多半是一起买）
    // 从 X 那要回来/拿回来：是 X 还给我
    for (const m of c.matchAll(/(?:从|向|跟|找|问|管)([^从向跟找问管，。]{1,4}?)(?:那里|那儿|那)?(借|要|拿)(回)?/gu)) add(who(m[1], 'right'), who(c.slice(0, m.index), 'left'), m[3] ? '还' : m[2])
    for (const m of c.matchAll(/(?:从|向|找|问)([^从向找问，。]{1,4}?)(?:那里|那儿|那)?(买)/gu)) add(who(m[1], 'right'), who(c.slice(0, m.index), 'left'), m[1 + 1])
    // 在 B 的店/琴行买：卖家是 B
    for (const m of c.matchAll(/在([^，。的]{1,4}?)的[^，。]{0,8}?(?:店|行|铺|摊|馆)[^，。]{0,10}?(买|淘)/gu)) add(who(m[1], 'right'), who(c.slice(0, m.index), 'left'), m[2])
    // X 把 Y 还/送/寄回来：交回给我
    for (const m of c.matchAll(/([^，。]{0,6}?)把[^，。]{1,10}?(还|送|寄|带|拿)回来/gu)) add(who(m[1], 'left'), '我', m[2])
    // 寄到老家给爸妈、送到楼下给保安
    for (const m of c.matchAll(/(寄|送|带|捎)到[^，。给]{0,8}给([^，。]{1,4}?)(?=$|[了的，。])/gu)) add(who(subject(m.index), 'left'), who(m[2], 'right'), m[1])
    // 我妈寄来的腊肠、他送来了一筐橘子：X 给我
    for (const m of c.matchAll(/(寄|送|带|捎)来/gu)) {
      const giver = who(c.slice(0, m.index), 'left')
      if (giver && giver !== '我') add(giver, '我', m[1])
    }
    // 双宾语：白苓送了我一把尤克里里、我送了白苓一本摄影册。
    // 不收“借”：“他借了我一本书”既可以是他借给我，也可以是他向我借，没有方向词就不判（DeepSeek 复审 P1）
    for (const m of c.matchAll(/(送|还|寄|递|塞)了?([^，。]{1,4}?)(?=[一两三几半这那][\p{Script=Han}])/gu)) {
      const receiver = who(m[2], 'right')
      if (receiver && m[2] === receiver) add(who(c.slice(0, m.index), 'left'), receiver, m[1])
    }
    // 借了/买了 B 的 X：物主是交出人。不带“了”的“X 借我的书”有两种读法，不判
    for (const m of c.matchAll(/(借|买)了([^，。的]{1,4}?)的/gu)) add(who(m[2], 'right'), who(c.slice(0, m.index), 'left'), m[1])
    // B 买走/买下/收走（我的东西）：在第一人称叙述里，卖出的是我
    for (const m of c.matchAll(/(买走|买下|买去|收走)/gu)) {
      const head = c.slice(0, m.index).replace(/[\s零〇一二两三四五六七八九十百千万\d块元]+$/u, '')
      const buyer = personAtEnd.exec(head)?.[1]
      if (buyer && !/^(?:我|他|她)$/u.test(buyer)) add('我', cleanName(buyer), m[1])
    }
    // 我买了/淘到 X，卖家没写：交出人未知，记为“?”
    const self = /^(.*?)(?:买了|买到|买进|淘到|入手)/u.exec(c)
    const seller = self && (/(?:从|向|跟|找|问)([^，。]{1,6}?)(?:那里|那儿|那)?$/u.exec(self[1]) || /在([^，。的]{1,4}?)的[^，。]*$/u.exec(self[1]))
    if (self && !(seller && personAnywhere.test(seller[1])) && (/^我/u.test(c) || who(self[1], 'left') === '我')) {
      result.push({ giver: '?', receiver: '我', action: 'sale', clause: c, sentence, siblings })
    }
    // 我卖掉/卖了 X，买家没写：接收人未知，记为“?”
    const sold = /^(.*?)(?:卖掉|卖了|卖出|出手|转手)/u.exec(c)
    if (sold && !/卖给/u.test(c) && (/^我/u.test(c) || who(sold[1], 'left') === '我')) result.push({ giver: '我', receiver: '?', action: 'sale', clause: c, sentence, siblings })
  }
  return result
}

// 代词只在原文里恰好提到一个别人时才落到那个人（隔壁的吴叔来借……我把枪给了他）
function resolvePronouns(list, text) {
  const others = new Set([...String(text).matchAll(reliablePerson)].map(m => cleanName(m[0])).filter(n => n !== '我'))
  if (others.size !== 1) return list
  const [only] = others
  const fix = n => /^[他她]$/u.test(n) ? only : n
  return list.map(f => ({ ...f, giver: fix(f.giver), receiver: fix(f.receiver) }))
}

// 只在交接明确反过来时报冲突：原句里同一类交接的交出人、接收人正好是问句的对调
// （问“韩青借给我”，记的是“我借给韩青”）。“?”是没写出来的那一方，只能对上另一方以外的人。
// 原句里也有同方向的交接时不判；任何一边解析不出人时不判，留给别的核对。
// “X 把书还给我”说明之前是我借给 X：把归还换算成反方向的借，借和还就能放在同一笔交易里比
const asLoan = f => f.action === 'return' ? { ...f, giver: f.receiver, receiver: f.giver, action: 'loan' } : f
const transferWords = /^(?:借给|还给|送给|寄给|卖给|交给|递给|借来|借走|借到|还回来|寄来|送来|买走|买下|买了|卖了|卖掉|给了|有没有|是不是|什么|时候|那次|上次|一起|已经|后来|当时|那本|这本|那个|这个|一下|东西)$/u
const segmenter = new Intl.Segmenter('zh', { granularity: 'word' })
// 问句里说到的东西（两字以上、不是人名也不是交接动词的词）。没有就不按东西过滤。
function objectWords(query, frameList) {
  const people = new Set(frameList.flatMap(f => [f.giver, f.receiver]))
  return [...segmenter.segment(query)].filter(x => x.isWordLike).map(x => x.segment)
    .filter(w => w.length >= 2 && !people.has(w) && !transferWords.test(w) && !personAnywhere.test(w) && !/^[我你他她]/u.test(w))
}
// 一来一往（她送我诗集、我回赠她红酒）里，只拿说到同一样东西的那笔比；中文名词的中心语在末字（热风枪→枪）
const transferVerb = /回赠|回送|回礼|回了|赠|送(?![到回去往])|给|递|还|寄|借|卖|买|塞|捎|交/u
const mentions = (text, w) => Boolean(text) && (text.includes(w) || text.includes(w.slice(-1)))
const about = (words, f) => !words.length || words.some(w => mentions(f.clause, w)
  || (f.siblings || []).some(x => mentions(x, w) && !transferVerb.test(x)))

export function reversedTransfer(query, text) {
  const asked = looseFrames(query).map(asLoan)
  if (!asked.length) return false
  const raw = resolvePronouns(looseFrames(text), text)
  const told = raw.map(asLoan)
  const words = objectWords(query, asked)
  const fits = (want, got, other) => want === got || (got === '?' && want !== '?' && want !== other) || (want === '?' && got !== '?' && got !== other)
  const action = (q, p) => q.action === 'transfer' || p.action === 'transfer' || q.action === p.action
  // 原句里有同方向的交接（换算前后任一种）就不判：“我签完又还给了他”也是我递给他
  if (asked.some(q => [...raw, ...told].some(p => action(q, p) && q.giver === p.giver && q.receiver === p.receiver))) return false
  return asked.some(q => told.some(p => action(q, p) && about(words, p) && fits(q.receiver, p.giver, q.giver) && fits(q.giver, p.receiver, q.receiver)))
}

export function makeRoleCheck(query) {
  const required = frames(query)
  if (!required.length) return () => true
  return text => {
    const evidence = frames(text)
    const multiple = [forward, reverse, receipt].reduce((count, re) => count + Array.from(text.matchAll(re)).length, 0) > 1
    return required.every(q => evidence.some(p => {
      if (q.giver !== p.giver || q.receiver !== p.receiver) return false
      if (q.action !== 'transfer' && q.action !== p.action) return false
      // In a sentence with multiple transfers, the named item must belong to this transfer.
      // Count predicates even if an omitted subject kept another frame out of the result.
      if (q.object && multiple) {
        const item = q.object.replace(/^(?:那|这|一)?(?:个|件|本|张|支|把|封|根|套|枚)?/u, '').trim()
        if (item && !p.object?.includes(item)) return false
      }
      return true
    }))
  }
}
