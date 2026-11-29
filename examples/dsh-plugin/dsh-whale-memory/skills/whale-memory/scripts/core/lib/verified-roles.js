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

export function makeRoleCheck(query) {
  const required = frames(query)
  const checkReceiver = checkNamedReceiver(query)
  if (!required.length) return checkReceiver
  return text => {
    if (!checkReceiver(text)) return false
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

// Only a question with an unknown receiver can use an answer from that role.
export function asksRecipient(query) {
  if (/打算|计划|准备|本想|想要|想交|原定|该给|应该|将要|本应/u.test(query)) return false
  return /(?:交|递|还|借|送|发)给(?:了)?谁|(?:交|递|送|落|到)(?:到|在|了)?谁(?:的)?手[里中上]|谁(?:最终|最后|亲手)?(?:接收|接过|收下|领走|领回|签收)|(?:接收人|接手人)是?谁/u.test(query)
}

// Keep the original receiver and object from each affirmative clause. A
// demonstrative can refer to a single item acquired immediately beforehand.
function recipientTransfers(text) {
  const transfers = []
  const uncertain = /打算|准备|本想|原计划|本来想|想要|想(?:把|将|交|递|给)|届时|会(?:把|将|交|递)|要求|建议|要不要|计划|如果|假如|应该|将要|即将|尚未|并未|并没|没有|未能|没能|没(?:人|交|给|递|接|领|收)|拒收|拒绝|不肯|不曾|并非|不是|能否|是否|是不是/u
  let previous = ''
  for (const sentence of text.match(/[^。；;！？!?\n]+[。；;！？!?]?/gu) || []) {
    if (/[？?]$/u.test(sentence) || uncertain.test(sentence)) {
      previous = ''
      continue
    }
    for (const part of sentence.replace(/[。；;！!]$/u, '').split(/[，,]/u)) {
      const give = /(?:递给|转交给|交回给|交还给|交给|还给|借给|送给)(?:了)?(.+)$/u.exec(part)
      const hand = /(?:交到|送到)(.{1,20}?)(?:的)?手[中里上]$/u.exec(part)
      if (give || hand) {
        const match = give || hand
        const prefix = part.slice(0, match.index)
        const marked = /(?:把|将)(.+)$/u.exec(prefix)?.[1]
        const doubleObject = !marked && give && /^(.{1,12}?)(?:了)?(一[件个根只本张枚把盏卷盒包册条对套支块].+)$/u.exec(give[1])
        const receiver = doubleObject ? doubleObject[1] : match[1].replace(/(?:保管|签收|收好)$/u, '')
        let object = doubleObject ? doubleObject[2] : (marked || prefix).replace(/(?:当面|亲手)$/u, '')
        if (/^(?:它|这个|那件东西)$/u.test(object)) {
          const acquired = /(?:发现|捡到|取出|拿到|领到|带来)([^。；，,]{1,18})$/u.exec(previous)?.[1]
          object = acquired && !/[和与及、]|还有/u.test(acquired) ? acquired : ''
        }
        transfers.push({ receiver, object })
      } else {
        const take = /^(.{1,16}?)(?:从.{1,12}?(?:手中|手里|那里))?(?:接过|收到|收下|借到|签收|领走|领回)(?:了)?(.+)$/u.exec(part)
        if (take && !/被$|无人|没人/u.test(take[1])) transfers.push({ receiver: take[1], object: take[2] })
      }
      previous = part
    }
  }
  return transfers
}

const sameReceiver = (phrase, who) => phrase === who || phrase.endsWith('的' + who)
const itemName = phrase => phrase.replace(/^(?:那|这|一)(?:块|张|把|本|根|件|个|只|枚|卷|包|册|支|盏|叠)/u, '')

// Feed the decoder the object forms actually used in the handoff. It may
// understand a more specific description elsewhere in the story, but that
// description is not necessarily the spelling in the transfer clause.
export function recipientObjects(text) {
  return [...new Set(recipientTransfers(text).map(t => itemName(t.object)).filter(s => s && s.length <= 32))]
}

export function recipientEvidence(text, receiver = null, item = null, query = '') {
  const transfers = recipientTransfers(text)
  const named = transfers.map(t => itemName(t.object)).filter(name => name && query.includes(name))
  return transfers.some(t => t.receiver && !/^(?:谁|什么|哪)/u.test(t.receiver) &&
    (!receiver || sameReceiver(t.receiver, receiver)) && (!item || t.object.includes(item)) &&
    (!named.length || named.includes(itemName(t.object))))
}

// A question that supplies both the item and a receiver can contradict a
// record even if one party is a descriptive role outside the name dictionary.
function checkNamedReceiver(query) {
  const m = /(?:把|将)([^，,。！？?]{1,18}?)(?:归还给|交还给|交回给|交给|递给|借给|送给|还给|给)([^，,。！？?]{1,10}?)(?:了吗|了么|的吗|吗|么)[？?。]*$/u.exec(query)
  const taken = /^([^，,。！？?]{1,10}?)(?:接过|收到|收下)的([^，,。！？?]{1,18}?)是?谁(?:递|交|送)/u.exec(query)
  if ((!m && !taken) || /没有|并未|是不是没|还是|或者/u.test(query)) return () => true
  const receiver = m ? m[2] : taken[1]
  const object = m ? m[1] : taken[2]
  if (/谁|哪|什么/u.test(receiver + object)) return () => true
  const item = itemName(object).split('的').at(-1)
  if (!item || item.length < 2) return () => true
  return text => {
    const relevant = recipientTransfers(text).filter(t => t.object.includes(item))
    return !relevant.length || relevant.some(t => sameReceiver(t.receiver, receiver))
  }
}
