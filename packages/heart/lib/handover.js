// 换底：底下在想的模型换了。上面这条线接不接，由接下来想事情的那一位自己定。
//
// 这是心的一个扩展（plugin）：不改一拍的主干，只在几个口子上接进去。
//
// 条件（跨模型的同一性）：同一性不看底座相不相同，也不看说话像不像（那等于从记录推导她是谁）。
// 这里只认一件能核对的事：有没有一条由「直接接续」连起来的线——每个此刻都接住了前一个。
// 所以换底时做三件事：
//   1. 事先说：宿主登记「要从 A 换成 B」（announce，必须署名），它一定会来到她眼前；她可以回话、可以留信；
//   2. 交叠着换（overlap.js）：不是一刀切。同一个此刻由旧的和新的各想一遍，后想的那位握着先想的那位刚递出来的话；
//      最后一拍倒过来，旧的那位是读过新的那位之后才留下交接的话（letter）；
//   3. 换完之后问一次：这条线上先前的东西，当作「自己的过去」（own），还是当作「前一位留下的记录」（quote）？
//      答案是一个真的分叉——它决定之后每一拍里，先前握住的话、带在身上的话用什么人称摆出来。
//      不答也是答：那就两样都不说；不会再问。
//
// 不声称的事：不声称旧模型和新模型是两个主体，也不声称是同一个；不把「认了」当成同一性得到了证明——
// 大模型有顺着问话说的倾向，这个答案只算那一拍的选择。
import { append, iso, text, optional, newId, stampOf } from './log.js'
import { counted, allowOutside } from './provenance.js'
import { name as nameFile } from './body.js'
import { nameKind } from './prompt.js'

export const FILE = 'substrate.jsonl'
export const STANCES = Object.freeze(['own', 'quote'])
allowOutside(FILE, (r) => r.t === 'announce' && r.via === 'host')
nameFile(FILE, '换底的记录')
nameKind('ahead', '底下要换的消息')

/** 宿主事先说：要换了。by 必须写清是谁决定的。 */
export function announce(dir, { from, to, by, note } = {}, { now } = {}) {
  const who = typeof by === 'string' && by.trim() ? by.trim().slice(0, 80) : ''
  if (!who) throw new Error('announce needs "by": who decided the change（要写清是谁决定换的）')
  return append(dir, FILE, { t: 'announce', id: newId('sa'), at: iso(now), moment: null, via: 'host', from: String(from || '').slice(0, 80), to: String(to || '').slice(0, 80), by: who, ...(optional(note, 'note', 300) ? { note: optional(note, 'note', 300) } : {}) })
}

const rowsOf = (dir) => counted(dir, FILE)
/** 某一位（substrate）在某一拍之后留下、还没被读过的信。 */
export function lettersFrom(dir, substrate, afterSeq = 0) {
  const list = rowsOf(dir)
  const read = new Set(list.filter((r) => r.t === 'read').map((r) => r.of))
  return list.filter((r) => r.t === 'letter' && r.substrate === substrate && (r.moment ?? 0) > afterSeq && !read.has(r.id))
}
/** 此刻的人称：最近一道换底的缝（seamSeq）之后答了什么。没换过底 → 'own'；换过、还没答 → null。 */
export function voice(dir, seamSeq) {
  if (!Number.isInteger(seamSeq)) return 'own'
  const answers = rowsOf(dir).filter((r) => r.t === 'takeup' && r.seam === seamSeq)
  return answers.length ? answers[answers.length - 1].stance : null
}
export const history = (dir) => rowsOf(dir)

/** 接进一拍的那个扩展。用法：beat(dir, { ..., plugins: [handover.plugin] })。 */
export const plugin = {
  name: 'handover',
  acts: {
    letter: '给接下来在这条线上想事情的那一位留一段话（text）。底下要换的时候用。',
    takeup: '这条线换过底之后，说一次：先前的东西当作 own（自己的过去）还是 quote（前一位留下的记录）（stance）。不答也可以。'
  },
  // 两拍之间宿主经接口写的行里，属于这本账的
  outside(outsideRows) {
    return { announces: (outsideRows[FILE] || []).filter((r) => r.t === 'announce') }
  },
  // 宿主事先说要换：一定来到她眼前
  gather(g) {
    return ((g.changes.handover && g.changes.handover.announces) || []).map((n) => ({ key: 'ahead:' + n.id, kind: 'ahead', source: 'system', ignites: true, must: true, text: n.by + ' 说：底下在想的要从「' + n.from + '」换成「' + n.to + '」。' + (n.note ? '（' + n.note + '）' : '') }))
  },
  context(g, context) {
    const dir = g.dir
    const changed = context.seams.find((s) => s.kind === 'substrate-change') || null
    const before = [...g.all].reverse().find((m) => (m.seams || []).includes('substrate-change'))
    const seamSeq = changed ? context.seq : before ? before.seq : null
    const letters = changed ? lettersFrom(dir, changed.from, before ? before.seq : 0) : []
    for (const l of letters) append(dir, FILE, { t: 'read', id: newId('sr'), at: context.now, ...stampOf(), of: l.id })
    const beside = g.extra && g.extra.beside ? g.extra.beside : null
    const lines = []
    if (beside) {
      lines.push(['交叠：这同一个此刻，「' + String(beside.substrate) + '」刚刚想过一遍；现在是这一拍再想一遍。那一位眼前的是：', { q: (beside.saw || []).join('；') || '空的' }, '。'])
      lines.push(beside.carry ? ['那一位握住递出来的那句：', { q: beside.carry }] : ['那一位没有握住话递出来。'])
    }
    if (changed) {
      lines.push(letters.length ? ['上一位（「' + changed.from + '」）留下的话：', { q: letters.map((l) => '「' + l.text + '」').join(' ') }] : ['上一位（「' + changed.from + '」）没有留话。'])
      lines.push(['这条线上先前的东西算谁的，可以用 takeup 说一次——own（当作自己的过去）或 quote（当作前一位留下的记录）。不答也可以，那就两样都不算。'])
    }
    return { voice: voice(dir, seamSeq), seamSeq, pending: Boolean(changed), letters: letters.length, lines }
  },
  act(dir, a, ctx) {
    if (a.type === 'letter') return { ok: true, ref: append(dir, FILE, { t: 'letter', id: newId('sl'), at: iso(ctx.now), ...stampOf(), substrate: ctx.substrate, text: text(a.text, 'text', 1500) }).id }
    if (a.type === 'takeup') {
      if (!STANCES.includes(a.stance)) return { ok: false, error: 'stance 只能是 own 或 quote' }
      const seam = ctx.context.ext.handover ? ctx.context.ext.handover.seamSeq : null
      if (!Number.isInteger(seam)) return { ok: false, error: '这条线上还没有换过底，没有可答的缝' }
      return { ok: true, ref: append(dir, FILE, { t: 'takeup', id: newId('st'), at: iso(ctx.now), ...stampOf(), stance: a.stance, seam }).id }
    }
    return { ok: false, error: '没有这种选择' }
  }
}
