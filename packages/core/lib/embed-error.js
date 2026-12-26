// 算向量的服务报错，是不是嫌这段字太长。单独一个文件，是因为 dual-recall.js 也要认，而它连着主动提起那条线，不能牵上 memory-search.js。

/** 这些话是嫌字太长。光看状态码不够：有的回 400、413，有的回 500 */
const SAYS_TOO_LONG = /too.?(long|large|many.?tokens)|(context|sequence|input).?(length|size|window)/i
// 这些话是嫌问得太勤。「too many tokens per minute」两样都沾，算这一样；状态码也说不准，有的回 400、503
const SAYS_BUSY = /per.?(second|minute|min\b|hour|day)|rate.?limit|quota|overloaded|\b[rt]p[smd]\b/i

/** 回来的正文里说的是哪一样：{ busy, tooLong } */
export const reasonOf = (text) => {
  const busy = SAYS_BUSY.test(text)
  return { busy, tooLong: !busy && SAYS_TOO_LONG.test(text) }
}

const NOT_LENGTH = new Set([401, 402, 403, 404, 407, 408, 429])

/**
 * 单独一段算不出，能不能当它是太长、截短了再问。连不上、超时、服务自己出错（5xx）的不能，截短了也没用；
 * 钥匙不对、地址不对、忙不过来（NOT_LENGTH、busy）的也不能；
 * 答了、可给的东西不能用（malformed）的也不能：那是它这会儿不对劲，过一阵再试。别的不肯收、又没说为什么的，当它是。
 */
export function maybeTooLong(error) {
  const { malformed, busy, tooLong, status, name, code, message } = Object(error)
  const said = reasonOf(message)
  if (malformed || busy || said.busy || NOT_LENGTH.has(status)) return false
  if (tooLong || said.tooLong) return true
  if (status) return status < 500
  return !/time.{0,2}out|abort|conn|socket|fetch failed|terminated/i.test([name, code, message].join(' '))
}

/** 服务答了，给的却不是能用的向量：少给了、长短不一、不是数 */
export const malformed = (message) => Object.assign(Error(message), { malformed: true })

/** 问一次；连接断在半路的，当场再问一次。服务常把闲着的连接关掉，下一个请求正好撞上就是这样，不是服务没开 */
export async function askTwice(ask) {
  try { return await ask() } catch (error) {
    if (!/ECONNRESET|EPIPE|UND_ERR_SOCKET/.test([error?.code, error?.cause?.code].join(' '))) throw error
    return ask()
  }
}
