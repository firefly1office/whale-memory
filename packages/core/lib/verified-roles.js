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
const plainPeople = /^(?:我|他|她|爸妈|我妈|我爸|家里人)$/u
const cleanName = name => name && name.replace(/[了吗呢么]+$/u, '')
function who(fragment, side) {
  const raw = String(fragment || '').trim()
  // 接收人前面的修饰（寄给在外地的艾洵、交给楼下的保安）去掉再认
  const text = side === 'right' ? raw.replace(/^(?:在)?[^的，。]{1,6}的(?=\p{Script=Han})/u, '') : raw
  const name = actor(text, side) ?? (plainPeople.test(text) ? text : null)
  if (name) return cleanName(name)
  return side === 'left' && /^(?:我|也|就|又|还|先|后来|然后|最后)?$/u.test(raw) ? '我' : null
}
function looseFrames(text) {
  const result = frames(text).map(f => ({ ...f, giver: cleanName(f.giver), receiver: cleanName(f.receiver) }))
  const add = (giver, receiver, verb) => { if (giver && receiver && giver !== receiver) result.push({ giver, receiver, action: relation(verb) }) }
  for (const c of clauses(text)) {
    for (const m of c.matchAll(/给([^给，。]{1,4}?)(寄|送|借|还|带|递|捎)/gu)) add(who(c.slice(0, m.index), 'left'), who(m[1], 'right'), m[2])
    for (const m of c.matchAll(/(借给|还给|送给|寄给|交给|递给)/gu)) {
      const before = c.slice(0, m.index).replace(/[把将][^把将]*$/u, '')
      add(who(before, 'left'), who(c.slice(m.index + m[0].length).replace(/^了/u, ''), 'right'), m[0])
    }
    for (const m of c.matchAll(/(?:从|向|跟|找)([^从向跟找，。]{1,4}?)(?:那里|那儿|那)?(借|要|拿)/gu)) add(who(m[1], 'right'), who(c.slice(0, m.index), 'left'), m[2])
    for (const m of c.matchAll(/([^，。]{0,6}?)把[^，。]{1,10}?(还|送|寄|带|拿)回来/gu)) add(who(m[1], 'left'), '我', m[2])
    // 寄到老家给爸妈、送到楼下给保安
    for (const m of c.matchAll(/(寄|送|带|捎)到[^，。给]{0,8}给([^，。]{1,4}?)(?=$|[了的，。])/gu)) add(who(c.slice(0, m.index).replace(/[把将][^把将]*$/u, '').replace(/(?:直接|已经|顺便|先)$/u, ''), 'left'), who(m[2], 'right'), m[1])
  }
  return result
}

// 只在交接明确反过来时报冲突：原句里同一类交接的交出人、接收人正好是问句的对调
// （问“韩青借给我”，记的是“我借给韩青”）。任何一边解析不出人时不判，留给别的核对。
export function reversedTransfer(query, text) {
  const asked = looseFrames(query)
  if (!asked.length) return false
  const told = looseFrames(text)
  return asked.some(q => told.some(p => p.giver === q.receiver && p.receiver === q.giver
    && (q.action === 'transfer' || p.action === 'transfer' || q.action === p.action)))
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
