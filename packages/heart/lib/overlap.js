// 交叠着换底：像接力，不像剪断再粘。
//
// 一刀切的换法是：这一拍是 A 想的，下一拍是 B 想的，中间只有一行「换过了」。B 手里握着的是 A 递的话，
// 可 A 从来不知道 B，B 也从没和 A 待在同一个此刻里。
// 交叠的换法是：有几拍，同一个此刻由两位各想一遍。
//   前几拍：A 先想，B 后想——B 的此刻里多一节「同一个此刻，那一位刚刚想过」，放着 A 眼前有什么、A 握住递出来的那句；
//   最后一拍倒过来：B 先想，A 后想——A 是读过 B 之后，才留下交接的话（letter）。
// 于是整条线上没有任何一个此刻，是和另一位毫无直接接续的。
//
// 交接本身不藏：交叠的每一拍都记下是谁想的、和谁交叠（moment.overlap），并且标着是宿主硬跳的（forced）。
// 交叠结束后，线由 B 接着走；B 的第一拍会看到那道缝、A 留的信，和那个只问一次的问题（takeup）。
// 代价：这几拍的调用翻倍。交叠几拍由调用方定（steps 的长度；1 = 只有倒过来的那一拍）。
import { beat } from './beat.js'
import { plugin } from './handover.js'

const besideOf = (result, think) => ({
  substrate: typeof think.substrate === 'string' ? think.substrate : 'undeclared',
  carry: result && result.carried ? result.carried : '',
  saw: result && result.context ? result.context.workspace.map((w) => w.text).slice(0, 6) : []
})

/**
 * overlap(dir, { old, fresh, steps, memory, capacity, consent })
 *   old / fresh：旧的与新的想者（各自带着如实的 substrate）
 *   steps：[{ percepts, now }]——每一步是一个此刻；最后一步倒过来（新的先想）
 * 返回每一步两位各自那一拍的结果：[{ first, second }]
 */
export async function overlap(dir, { old, fresh, steps = [], memory = null, capacity, consent = null, plugins = [] } = {}) {
  if (typeof old !== 'function' || typeof fresh !== 'function') throw new Error('overlap needs both thinkers: old and fresh（交叠要两位想者都在）')
  if (!steps.length) throw new Error('overlap needs at least one step（至少要一拍）')
  const all = [plugin, ...plugins.filter((p) => p !== plugin)]
  const out = []
  const latest = new Map()   // 每一位最近想的那一拍：「旁边那位」永远是另一位，不是自己
  const go = (think, percepts, now, beside) => beat(dir, { think, percepts, memory, now, capacity, consent, plugins: all, force: true, extra: { overlapping: Boolean(beside), beside, moment: beside ? { overlap: { with: beside.substrate } } : {} } })
  for (let i = 0; i < steps.length; i += 1) {
    const last = i === steps.length - 1
    const [one, two] = last ? [fresh, old] : [old, fresh]
    const at = steps[i].now
    const first = await go(one, steps[i].percepts || [], at, latest.get(two) || null)
    latest.set(one, besideOf(first, one))
    const second = await go(two, [], typeof at === 'number' ? at + 1000 : at, latest.get(one))
    latest.set(two, besideOf(second, two))
    out.push({ first, second })
  }
  return out
}
