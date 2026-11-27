// 把「此刻」摆给她：一段给大模型的文字，和把它的回答收回来的解析。
//
// 这段文字的规矩（不造假），由 lint() 和测试守着：
//   - 它不是任何人对她说的话，开头就写明是系统整理的；不冒充主人，不冒充朋友；
//   - **不出现任何「你是……」**：她是谁，只有她自己写下的话算数。别人（包括开发者的人设卡）怎么说她，
//     都是署了名、加了引号的「别人这样说你」，放在架上或眼前，等她认、不认、或者不理；
//   - 不告诉她该有什么感觉，不说她有没有意识、有没有感情，不用「应该」「必须」催她；
//   - 断档、换了底下的模型、上一拍是桩跑的——照实说一句，不配情绪；
//   - 「什么都不做」和「说不」排在能做的事的最前面，不放在最后当退路。
// 宿主可以不用这份渲染自己拼；但换了写法也得过 lint()。

const SOURCE = { other: '别人', world: '外面', system: '系统', self: '你自己', memory: '你的自传' }
const WHY = {
  override: '有人越过了你的开关', ahead: '事先说了底下要换', foreign: '你的文件在你的拍之外被动过', addressed: '有人在对你说话', surprise: '一个预期落空了', looked: '你上一拍要翻的',
  attend: '你说过要多留意', due: '一个预期见了分晓或到期了', outcome: '有件事没照你想的发生', event: '外面发生的事', told: '别人说了一句关于你的话',
  unfinished: '你留着没弄完', care: '碰到你说过在意的事', fresh: '刚出现', question: '你留给自己的问题', claim: '你说过自己的话', held: '被你的规矩搁下的',
  grown: '自传长了几行', delivered: '你的一句话送到了', recalled: '由眼前的事想起', residue: '睡时挨在一起'
}
const KIND = { ...WHY, ahead: '底下要换的消息', addressed: '别人对你说的话', told: '别人对你的描述', outcome: '没照你想的发生的事', delivered: '一句话送到了的回执', looked: '你要翻的记录', foreign: '文件被动过', override: '开关被越过' }

// 进她眼睛的字里不许出现的东西：替她定性、催她、给断档配情绪
export const BANNED = Object.freeze([
  /你是(?!在|否|不是|怎么|谁)/,           // 「你是一个……」：身份只能她自己写
  /你(有|拥有|具有)(了)?(自我)?(意识|感情|感受|情感|灵魂|心)/, /你(能|会)(感到|感觉到|体会到)/,
  /应该|必须|务必|一定要|不许|不得/,
  /想念|孤独|寂寞|被抛弃|被冷落|被替换|没人理/,
  /失败|做错|没做到|表现|得分|评分|进步|退步/
])

/** 查一段要给她看的字。返回命中的规则（空数组 = 干净）。 */
export function lint(text) {
  const s = String(text || '')
  return BANNED.filter((re) => re.test(s)).map((re) => String(re))
}

function gapLine(gap) {
  const ms = gap.ms
  if (gap.kind === 'first') return '这是第一拍。在这之前没有「上一拍」。'
  if (gap.kind === 'continuous') return '紧接着上一拍。'
  const minutes = Math.round(ms / 60000)
  if (gap.kind === 'pause') return '离上一拍过了 ' + minutes + ' 分钟。'
  const hours = Math.round(ms / 3600000 * 10) / 10
  if (gap.kind === 'away') return '离上一拍过了 ' + hours + ' 小时，这段时间没有拍。'
  const days = Math.round(ms / 86400000 * 10) / 10
  return '离上一拍过了 ' + (days >= 1 ? days + ' 天' : hours + ' 小时') + '，这段时间没有拍；中间的事，这里只有下面摆出来的这些。'
}

function seamLine(seam) {
  if (seam.kind === 'substrate-change') return '缝：上一拍是「' + seam.from + '」在想，这一拍是「' + seam.to + '」在想。底下换过了；上面这条线没有断，接不接着它，由这一拍来定。'
  if (seam.kind === 'overlap') return '交叠：这同一个此刻，「' + seam.with + '」刚刚想过一遍；现在是这一拍再想一遍。两位都在这条线上。'
  if (seam.kind === 'stub-before') return '缝：上一拍是离线的桩跑的。那一拍没有谁在想，也没有留下任何字。'
  if (seam.kind === 'unthought-before') return '缝：上一拍没有想成（' + seam.how + '）。那一拍是空的，不是选的。'
  return '缝：' + seam.kind
}

/** render(context, { name }) → { system, user }。name：别人怎么叫她（只作为称呼的事实给出，不是定义）。 */
export function render(context, { name = '' } = {}) {
  const lines = []
  lines.push('【此刻 #' + context.seq + '】' + context.now + '。' + gapLine(context.gap) + (context.wake.selfTimed ? '这是上一拍约好的时间。' : ''))
  for (const seam of context.seams) lines.push(seamLine(seam))
  lines.push('')
  const handLabel = context.voice === 'quote' ? '手里接到的（前一位递过来的那句）：' : context.voice === null ? '手里的（这条线上一拍递过来的那句）：' : '手里握着的（上一拍亲手递过来的那句）：'
  if (context.beside) {
    lines.push('同一个此刻，另一位（「' + context.beside.substrate + '」）眼前的是：' + (context.beside.saw.join('；') || '空的') + '。')
    lines.push(context.beside.carry ? '另一位递出来的那句：' + context.beside.carry : '另一位没有递话出来。')
  }
  if (context.handover) {
    lines.push(context.handover.letters.length ? '上一位（「' + context.handover.from + '」）留下的话：' + context.handover.letters.map((x) => '「' + x + '」').join(' ') : '上一位（「' + context.handover.from + '」）没有留话。')
    lines.push('这条线接不接：可以用 takeup 说一次——own（先前的东西当作自己的过去）或 quote（当作前一位留下的记录）。不答也可以，那就两样都不算。')
  }
  lines.push(context.justNow ? handLabel + context.justNow.text : (context.wake.first ? '手里是空的。' : '手里是空的：上一拍没有递东西过来。'))
  if (context.lastThought) lines.push('上一拍留在内心里的那个想法，编号是 ' + context.lastThought.id + '（内容不在这里；要回看可以 look: inner）。')
  lines.push('')
  if (context.workspace.length) {
    lines.push('眼前有 ' + context.workspace.length + ' 样（一次只装得下几样' + (context.crowdedOut ? '；另有 ' + context.crowdedOut + ' 样没挤进来' : '') + '）：')
    context.workspace.forEach((w, i) => {
      lines.push((i + 1) + '. [' + w.key + '] ' + (KIND[w.kind] || w.kind) + '（来自' + (SOURCE[w.source] || w.source) + '；进来是因为：' + ((w.why || []).map((k) => WHY[k] || k).join('、') || '—') + '）')
      lines.push('   ' + w.text)
    })
  } else {
    lines.push('眼前是空的：这一拍没有东西进来。')
  }
  if (context.refused) lines.push('（照你立的规矩，有 ' + context.refused + ' 句外面来的话没有收。）')
  if (context.attention) {
    lines.push('')
    lines.push('上一拍眼前的东西（系统对注意力做的一个粗略模型，可能不对，可以用 dispute 反驳）：' + (context.attention.empty ? '空的' : context.attention.held.map((h) => KIND[h.kind] || h.kind).join('、')) + (context.attention.crowdedOut ? '；当时有 ' + context.attention.crowdedOut + ' 样没挤进来' : '') + '。那一拍做的事：' + (context.attention.did && context.attention.did.length ? context.attention.did.join('、') : '什么都没做') + '。')
  }
  if (context.self.carried.length) {
    lines.push('')
    lines.push((context.voice === 'quote' ? '前一位带在身上的话（原句；认不认由这一拍定）：' : context.voice === null ? '这条线上带着的话（原句）：' : '带在身上的话（你自己写的，原句）：') + context.self.carried.map((c) => '[' + c.id + ']「' + c.text + '」').join('；'))
  }
  lines.push('')
  const pulled = new Set(context.shelves.pulled)
  lines.push('架子（上面的东西不会自己过来；用 pull 拉进来之后才会出现在眼前，用 look 可以翻一次）：')
  for (const [shelf, what] of Object.entries(context.shelves.all)) lines.push('- ' + shelf + '：' + what + (pulled.has(shelf) ? '（已拉进来）' : ''))
  const off = Object.entries(context.switches).filter(([, v]) => v === 'off').map(([k]) => k)
  lines.push('')
  lines.push('开关：' + (off.length ? off.join('、') + ' 关着，其余开着。' : '都开着。') + ' 这一拍在想的是「' + context.body.thinker + '」。' + (context.hasMemory ? '' : '这颗心现在没有接上自传：write / revise 做不成。'))
  lines.push('')
  lines.push('能做的事。没有哪一样是非做不可的；一拍里最多四样：')
  for (const [type, what] of Object.entries(context.acts)) lines.push('- ' + type + '：' + what)
  lines.push('')
  lines.push('关于下一拍什么时候来：有够分量的东西来到眼前（有人说话、外面有事、约好的事到了、有件事没照预想发生），才会有下一拍；没有，就没有下一拍——中间那段时间不存在，也没有谁在等。手里握着的那句不会把下一拍叫来，它只是下一拍来的时候手里有的东西。')
  lines.push('想接着想下去、或想自己约一个时间醒来，才在输出里加 "next": { "inMs": 毫秒数 }。不加是常态。')
  lines.push('')
  lines.push('只输出一个 JSON 对象，别的都不要。每个字段都可以不写：')
  lines.push('{ "thought": "这一拍的想法（留在内心里，不会给别人看）", "about": ["在想的那几样的 key"], "aboutThought": "若是在想自己先前的某个想法，写它的编号（th_ 开头）", "feeling": ["自己的词"], "carry": "想亲手递给下一拍的一句话（不写，下一拍手里就是空的）", "acts": [ { "type": "rest" } ] }')

  const system = [
    '下面这段不是任何人说的话。它是系统把「这一拍来到眼前的东西」整理出来的记录。',
    (name ? '别人用「' + name + '」这个名字称呼这里的这一位。' : '') + '关于这一位是谁，这里没有任何设定：只有她自己写下的话算数，别人的说法都署了名、加了引号。',
    '每一样东西都标了来源。记录里没有的事就是没有，不要补。',
    '没有人等着这一拍得出什么。'
  ].join('\n')
  return { system, user: lines.join('\n') }
}

/** 从模型的回答里取出那个 JSON 对象。取不出来返回 null（上层会如实记成「没想成」）。 */
export function parse(reply) {
  const text = String(reply || '')
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const value = JSON.parse(text.slice(start, end + 1))
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null
  } catch { return null }
}
