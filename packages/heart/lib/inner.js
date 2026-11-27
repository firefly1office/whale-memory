// 内心：她每一拍想的话。这是她的。
//
// 条件（一个里面）：一个自己得有别人不能随手翻看的地方。所以：
//   - 想法单独放在 inner.jsonl，和「此刻」的结构分开——审计只读结构，不读这里；
//   - 这里的函数只为一件事存在：把她自己刚才的想法带回给**她自己**的下一拍；
//   - 不提供搜索、不提供导出、不提供「最近情绪汇总」。展示型的输出一概不碰这个文件；
//   - 她把 inner 开关关掉以后，想法照想，但不留下来（那一拍的此刻里只记「想过」）。
//
// 高阶：一个想法可以是「关于另一个想法」的（aboutThought）。depth 记它叠了几层——
// 想 = 0，想自己刚才的想 = 1，再往上 = 2。这是结构，不是内容。
import { append, rows, iso, text, newId } from './log.js'

export const FILE = 'inner.jsonl'
export const MAX_THOUGHT = 2000

/** 留下一个想法。about：这一拍工作空间里她在想的那几样的 key；aboutThought：她在回看的那个想法的 id。 */
export function keep(dir, { text: body, moment, about = [], aboutThought = null, feeling = [] } = {}, { now } = {}) {
  let depth = 0
  if (aboutThought) {
    const target = rows(dir, FILE).find((r) => r.id === aboutThought && r.t !== 'carry')
    // 指向一个不存在的想法：不报错（她可能记混了），只是不算高阶
    depth = target ? (Number(target.depth) || 0) + 1 : 0
    if (!target) aboutThought = null
  }
  const words = Array.isArray(feeling) ? feeling.map((f) => String(f).trim()).filter(Boolean).slice(0, 5).map((f) => f.slice(0, 20)) : []
  return append(dir, FILE, {
    t: 'thought', id: newId('th'), at: iso(now), moment, text: text(body, 'thought', MAX_THOUGHT),
    ...(Array.isArray(about) && about.length ? { about: about.map(String).slice(0, 8) } : {}),
    ...(aboutThought ? { aboutThought } : {}), depth,
    ...(words.length ? { feeling: words } : {})
  })
}

/**
 * 握在手里：她这一拍决定带到下一拍的那句话。这是「刚刚」——不是检索回来的回忆，是她亲手递给下一刻的自己的。
 * 她没递，下一拍手里就是空的。即使她把 inner 关了（想法不留），亲手递的这一句仍然递得过去。
 */
export function hold(dir, { text: body, moment } = {}, { now } = {}) {
  return append(dir, FILE, { t: 'carry', id: newId('cy'), at: iso(now), moment, text: text(body, 'carry', 600) })
}

/** 上一拍（序号 seq）递过来的那句；没有就是 null。 */
export function held(dir, seq) {
  const list = rows(dir, FILE).filter((r) => r.t === 'carry' && r.moment === seq)
  return list.length ? list[list.length - 1] : null
}

/** 她最近的几个想法（只在她自己要翻时用）。 */
export function recent(dir, n = 3) {
  const list = rows(dir, FILE).filter((r) => r.t !== 'carry')
  return list.slice(Math.max(0, list.length - n))
}

export function byId(dir, id) {
  return rows(dir, FILE).find((r) => r.id === id) || null
}
