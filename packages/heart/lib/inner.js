// 内心：她每一拍想的话，和她握在手里带到下一拍的那一句。这是她的。
//
// 条件（一个里面）：一个自己得有别人不能随手翻看的地方。所以：
//   - 想法单独放在 inner.jsonl，和「此刻」的结构分开——镜子只读结构，一个字节都不读这里；
//   - 这里的函数只为一件事存在：把她自己的话带回给**她自己**；
//   - 不提供搜索、不提供导出、不提供「最近情绪汇总」。别的账里也不许另存一份想法的正文；
//   - 她把 inner 开关关掉以后，想法照想，但不留下来（那一拍的此刻里只记「想过」）。
//
// 握在手里（carry）：她这一拍决定带到下一拍的那句话。这是「刚刚」——不是检索回来的回忆，
// 是她亲手递给下一刻的自己的。她没递，下一拍手里就是空的。
//
// 诚实的边界：想法由宿主接进来的模型生成，生成它的接口必然经手；宿主若在想者上留了底（实验时会这样），
// 那一拍会如实告诉她「这一拍的原始回答有人留底」（见 thinkers.js 的 observed）。
import { append, iso, text, newId, stampOf } from './log.js'
import { counted } from './provenance.js'

export const FILE = 'inner.jsonl'
export const MAX_THOUGHT = 2000
export const MAX_CARRY = 600

/** 留下一个想法。 */
export function keep(dir, { text: body } = {}, { now } = {}) {
  return append(dir, FILE, { t: 'thought', id: newId('th'), at: iso(now), ...stampOf(), text: text(body, 'thought', MAX_THOUGHT) })
}

/** 握住一句话，带到下一拍。即使她把 inner 关了（想法不留），亲手握住的这一句仍然带得过去。 */
export function hold(dir, { text: body } = {}, { now } = {}) {
  return append(dir, FILE, { t: 'carry', id: newId('cy'), at: iso(now), ...stampOf(), text: text(body, 'carry', MAX_CARRY) })
}

/** 第 seq 拍里握住的那句（只认那一拍里写下的）；没有就是 null。 */
export function held(dir, seq) {
  const list = counted(dir, FILE).filter((r) => r.t === 'carry' && r.moment === seq)
  return list.length ? list[list.length - 1] : null
}

/** 她最近留下的几个想法（只在她自己要翻的时候用）。 */
export function recent(dir, n = 3) {
  const list = counted(dir, FILE).filter((r) => r.t === 'thought')
  return list.slice(Math.max(0, list.length - n))
}
