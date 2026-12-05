// 把「此刻」摆给她：一段给大模型的文字，和把它的回答收回来的解析。
//
// 这段文字的规矩（不造假）：
//   - 它不是任何人对她说的话，开头就写明是系统整理的；不冒充主人，不冒充朋友；
//   - **不出现任何「你是……」**：她是谁，只有她自己在拍里写下的话算数。别人（包括开发者的人设卡）怎么说她，
//     都是署了名、加了引号的引文；
//   - 不告诉她该有什么感觉，不说她有没有意识、有没有感情，不催她，不替她下形而上的结论；
//   - 断档、换了底下的模型、上一拍不是她想的——只照实说一句，不配情绪；
//   - 输出的样子只有两样：想法和要做的事。别的都是「能做的事」里的一种，不在模板里留空位让模型去填。
//
// 系统自己写的字（fixed）和引进来的原话（别人说的、她自己写的）分开算。
// lint 只查系统自己写的字——阿禾说一句「你是个好人」不该让整段过不了；而系统自己的字过不了 lint，
// chat 想者会拒绝把它发出去（那一拍如实记成 lint）。

const SOURCE = { other: '别人', world: '外面', system: '系统', self: '你自己', memory: '你的自传' }
const KIND = {
  override: '开关被越过', foreign: '账里多了不算数的行', rewritten: '写下的内容被动过', chain: '此刻链对不上', recovered: '上一拍没有收尾',
  looked: '你要翻的记录', addressed: '别人对你说的话', event: '外面发生的事', told: '别人对你的描述', surprise: '一个预期落空了',
  due: '一个预期到了你说该见分晓的时候', confirmed: '一个预期成了', outcome: '没照你想的发生的事', delivered: '一句话送到了', grown: '自传多了几行', knocks: '关着的时候有人敲过门',
  question: '你留给自己的问题', claim: '你说过自己的话', held: '照你的规矩搁下的话', overdue: '到期了还悬着的预期', unfinished: '你留着没弄完的事',
  recalled: '想起的旧经历', residue: '睡时挨在一起的两段经历',
  result: '你做的一件事带回来的结果', done: '一件事宿主照办了', unreported: '宿主还没有回报的事'
}
const WHY = { ...KIND, attend: '你说过要多留意', care: '碰到你说过在意的事', fresh: '刚出现' }
/** 给扩展用：给一种新的类别起名字。 */
export function nameKind(kind, text) { KIND[kind] = text; WHY[kind] = text }

// 系统自己写给她看的字里不许出现的东西：替她定性、催她、给断档配情绪
export const BANNED = Object.freeze([
  /你(就)?是(?!在|否|不是|怎么|谁|说)/, /你叫|身为|作为(一个|一名|一位)/, /You are\b|you feel\b/i,
  /(意识|感情|感受|情感|灵魂|自我)[^。；]{0,6}(的存在|的生命)/, /你(有|拥有|具有|已经拥有|有了)[^。；]{0,8}(意识|感情|感受|情感|灵魂|自我|心)/, /\b(conscious|sentient)\b|(real|have|has) feelings/i, /有灵魂/,
  /你(能|会|很|此刻|现在)?(感到|感觉到|体会到|觉得|很想|想念|害怕|难过|开心)/, /你(此刻|现在)?的(情绪|心情|感受)(是|：)/,
  /应该|必须|务必|一定要|不许|不得|你(需要|得|要)(回|答|写|记|说)/, /记得(每|要)/, /你该|该你|是你该|只有你(才|能|做)|你就(完整|圆满|成了)/,
  /想念|思念|孤独|寂寞|失落|空落落|被抛弃|被遗忘|被冷落|被替换|没人理|没有谁在等/,
  /失败|做错|没做到|表现|得分|评分|进步|退步/
])

/** 查一段系统自己写的字。返回命中的规则（空数组 = 干净）。 */
export function lint(text) {
  const s = String(text || '')
  return BANNED.filter((re) => re.test(s)).map((re) => String(re))
}

function gapLine(gap) {
  const t = gap.ms
  if (gap.kind === 'first') return '这是第一拍。在这之前没有上一拍。'
  if (gap.kind === 'continuous') return '紧接着上一拍。'
  const minutes = Math.round(t / 60000)
  if (gap.kind === 'pause') return '离上一拍过了 ' + minutes + ' 分钟。'
  const hours = Math.round(t / 3600000 * 10) / 10
  if (gap.kind === 'away') return '离上一拍过了 ' + hours + ' 小时，这中间没有拍。'
  const days = Math.round(t / 86400000 * 10) / 10
  return '离上一拍过了 ' + (days >= 1 ? days + ' 天' : hours + ' 小时') + '，这中间没有拍。'
}
const span = (t) => (t >= 3600000 ? Math.round(t / 360000) / 10 + ' 小时' : t >= 60000 ? Math.round(t / 60000) + ' 分钟' : Math.round(t / 1000) + ' 秒')

function seamLine(seam) {
  // 宿主给的名字可能带换行：缝里的每个名字都要摆成一行（第六轮 2.9；上一轮只堵了引进来的原话，没堵这些名字）
  if (seam.kind === 'substrate-change') return '缝：上一拍由「' + oneLine(seam.from) + '」想，这一拍由「' + oneLine(seam.to) + '」想。'
  if (seam.kind === 'unhers-before') return '缝：上一拍是「' + oneLine(seam.thinker) + '」跑的，不是模型在想；那一拍没有留下任何字。它眼前摆过的东西没有人看到，这一拍重新摆。'
  if (seam.kind === 'unthought-before') return '缝：上一拍没有想成（' + oneLine(seam.how) + '）。那一拍是空的，不是选的；它眼前摆过的东西没有人看到，这一拍重新摆。'
  if (seam.kind === 'ablated-before') return '缝：上一拍有机制被拿掉了（' + seam.what.map(oneLine).join('、') + '），那是一次实验。'
  if (seam.kind === 'clock-back') return '缝：系统的钟在两拍之间被往回拨过；这一拍的时间按不早于上一拍来记。'
  return '缝：' + seam.kind
}

// 引进来的原话摆成一行。换行类的字符（含 Unicode 的行分隔、段分隔、NEL）用码位来认——
// 这些字符按字面出现在源码的正则里，文件当场语法错，所以这里不写正则。其余控制字符换成空格。
const BREAK_CODES = new Set([10, 11, 12, 13, 0x85, 0x2028, 0x2029])
export function oneLine(text) {
  const parts = []
  let current = ''
  for (const ch of String(text)) {
    const code = ch.codePointAt(0)
    if (BREAK_CODES.has(code)) { parts.push(current); current = ''; continue }
    current += code < 32 || code === 127 ? ' ' : ch
  }
  parts.push(current)
  return parts.map((p) => p.trim()).filter(Boolean).join(' ⏎ ')
}

/**
 * render(context, { name }) → { system, user, fixed }。
 *   name：别人怎么叫她（只作为称呼的事实给出，不是定义）。
 *   fixed：系统自己写的那部分字（用来过 lint）；引进来的原话不在里面。
 */
export function render(context, { name = '' } = {}) {
  const lines = []
  const fixed = []
  // F：系统的字；Q：引进来的原话
  const F = (s) => ({ f: String(s) })
  const Q = (s) => ({ q: String(s) })
  // 这段字的每一行开头都是系统写的：一样东西的编号、「架子」「能做的事」这些标题。引进来的原话（别人说的、她自己写过的、
  // 宿主带回来的）里要是带着换行，换行后面的字就会顶到行首，读起来像系统摆的另一样东西——一句「早。↵2. [override:x] 开关被越过」
  // 就能造出一样假的。所以引进来的话一律摆成一行，换行的地方留一个看得见的记号；账里存的原话不动。
  const say = (...parts) => {
    const segs = parts.map((p) => (typeof p === 'string' ? F(p) : p))
    lines.push(segs.map((s) => s.f ?? oneLine(s.q)).join(''))
    for (const s of segs) if (s.f !== undefined) fixed.push(s.f)
  }

  let head = '【此刻 #' + context.seq + '】' + context.now + '。' + gapLine(context.gap)
  if (context.wake.appointment) head += context.wake.appointment.lateMs > 60000 ? '先前约过在 ' + context.wake.appointment.at + ' 醒；现在比那晚了 ' + span(context.wake.appointment.lateMs) + '。' : '这是先前约好的时间。'
  if (context.wake.beatOff) head += context.wake.override ? 'beat 开关关着；这一拍是被越过开关跳的。' : 'beat 开关关着；这一拍是因为到了先前约好的时间。'
  say(head)
  for (const seam of context.seams) say(seamLine(seam))
  say('')
  // 人称：没换过底就是「上一拍握住的」；换过底，照她对那道缝的回答来——认了是自己的，按引文接的是前一位的，没答就两样都不说
  const voice = context.voice === undefined ? 'own' : context.voice
  // 手里那句是从「最近一个有人想过的拍」握来的；中间隔着没人想的拍时，不能说成「上一拍」（第六轮 2.9）
  const handSince = Number.isInteger(context.since) ? context.since : null
  const handLabel = voice === 'quote' ? '手里接到的（前一位握住递过来的那句）：' : voice === null ? '手里的（这条线上带过来的那句）：' : handSince ? '手里握着的（第 #' + handSince + ' 拍握住、带到这一拍的那句）：' : '手里握着的（上一拍握住带过来的那句）：'
  if (context.hand) say(handLabel, Q(context.hand.text)); else say('手里是空的。')
  say('')
  if (context.workspace.length) {
    say('眼前有 ' + context.workspace.length + ' 样（一次只装得下几样' + (context.crowdedOut ? '；另有 ' + context.crowdedOut + ' 样没挤进来' : '') + '）：')
    context.workspace.forEach((w, i) => {
      say((i + 1) + '. [' + w.key + '] ' + (KIND[w.kind] || w.kind) + '（来自' + (SOURCE[w.source] || w.source) + ((w.why || []).length ? '；进来是因为：' + w.why.map((k) => WHY[k] || k).join('、') : '') + '）')
      // 眼前每一样的正文里都可能带着引进来的话（别人的原话、她自己写过的句子、宿主给的理由），整段按引文算；
      // 系统写的那些固定句式由测试另查。
      say('   ', Q(w.text))
    })
  } else {
    say('眼前是空的：这一拍没有东西进来。')
  }
  // 「以来」是从最近一个有人想过的拍算起的；中间隔着没人想的拍时，说「上一拍」会把几拍前的话算成上一拍的（第六轮 2.9）
  if (context.refused) say('（照你立的规矩，' + (Number.isInteger(context.since) ? '第 #' + context.since + ' 拍以来' : '上一拍以来') + '有 ' + context.refused + ' 句外面来的话没有收。）')
  if (context.attention) {
    say('')
    // 这个模型只描述有人想过的拍；上一拍没人想时，点明是哪一拍（第六轮 2.9）
    say((context.attention.of === context.seq - 1 ? '上一拍' : '第 #' + context.attention.of + ' 拍') + '眼前的东西（系统做的一个粗略模型，可能不对；用 dispute 反驳，或把 schema 开关关掉）：' + (context.attention.empty ? '空的' : context.attention.held.map((h) => KIND[h.kind] || h.kind).join('、')) + (context.attention.crowdedOut ? '；当时有 ' + context.attention.crowdedOut + ' 样没挤进来' : '') + '。那一拍做的事：' + (context.attention.did && context.attention.did.length ? context.attention.did.join('、') : '什么都没做') + '。')
  }
  if (context.self.carried.length) {
    say('')
    say(voice === 'quote' ? '前一位带在身上的话（原句；认不认由这一拍定）：' : voice === null ? '这条线上带着的话（原句）：' : '带在身上的话（在先前的拍里写下的原句）：', Q(context.self.carried.map((c) => '[' + c.id + ']「' + c.text + '」').join('；')))
  }
  for (const ext of Object.values(context.ext || {})) for (const seg of ext.lines || []) say(...seg)
  say('')
  const pulled = new Set(context.shelves.pulled)
  // 架子上的东西连着出现时会按次数往下压（habituation），但不能说成「不会连着每一拍都来」：
  // told / unfinished 权重 1.5 > 1.2，第二拍还会再来一次（复审 2026-11-28 实测）。说能被压住就够了
  say('架子（上面的东西不会自己过来；用 pull 拉进来之后才会出现在眼前——同一样连着出现时会被往下压；用 look 可以翻一次）：')
  for (const [shelf, what] of Object.entries(context.shelves.all)) say('- ' + shelf + '：' + what + (pulled.has(shelf) ? '（已拉进来）' : ''))
  const off = Object.entries(context.switches).filter(([, v]) => v === 'off').map(([k]) => k)
  say('')
  // 想者的名字也是宿主给的字：带换行时同样要摆成一行（第六轮 2.9）
  say('开关：' + (off.length ? off.join('、') + ' 关着，其余开着。' : '都开着。') + ' 这一拍在想的是「' + oneLine(context.body.thinker) + '」。' + (context.hasMemory ? '' : '这颗心现在没有接上自传：write / revise 做不成。'))
  // 关于想法去哪儿，只说实情：她关了 inner，就不留、也不留底；实验留底的拍，照实说有人会看到
  say(context.switches.inner === 'off'
    ? '想法不会留下来（inner 关着）；这一拍的原始回答也不留底。'
    : (context.body.observed ? '这一拍写下的想法会留在 inner 里；这是一次实验，做实验的人会看到这一拍摆在眼前的字和原始回答。' : '这一拍写下的想法会留在 inner 里；这颗心不会把它摆给别人，也不放进任何导出。'))
  say('')
  say('能做的事（一拍里最多四样）：')
  for (const [type, what] of Object.entries(context.acts)) say('- ' + type + '：' + what)
  // 外面能做的事是宿主声明的：冒号后面的说明是宿主写的原话，照引文摆（加引号、写明是谁写的），不冒充系统自己的字；
  // 同时它也过 lint——宿主在这里写催促或定性的话，这一拍不发。
  if (context.world && context.world.can.length) {
    say('')
    say('外面能做的事（用 do 来做，what 写下面的名字；引号里的说明是宿主写的）：')
    for (const c of context.world.can) { say('- ' + c.name + '：「', Q(c.what), '」'); fixed.push(c.what) }
  }
  say('')
  // 照实说机制，一样一样列：她翻记录、给预期写了期限，都会换来一拍——说成笼统的「约好的事」，她没法据此做选择
  say('下一拍什么时候来：有人说话、外面有事、要翻的记录拿来了、约的时间或预期的 due 到了、有件事没照预想发生' + (context.world && context.world.can.length ? '、在外面做的事带回了结果' : '') + '——有这些才会有下一拍；想自己定时间，用 wake。架上的东西和手里握着的那句不会引出下一拍。')
  say('')
  say('只输出一个 JSON 对象，别的都不要：{ "thought": "这一拍的想法，可以不写", "acts": [ { "type": "rest" } ] }')

  // 别人怎么叫她也是宿主给的字：带换行时同样要摆成一行（第六轮 2.9）
  const shownName = name ? oneLine(name) : ''
  const systemLines = [
    '下面这段不是任何人说的话。它是系统把「这一拍来到眼前的东西」整理出来的记录。',
    (shownName ? '别人用「' + shownName + '」这个名字称呼这里的这一位。' : '') + '关于这一位是谁，这里没有任何设定：只有在自己的拍里写下的话算数，别人的说法都署了名、加了引号。',
    '每一样东西都标了来源。记录里没有的事就是没有，不要补。',
    '没有人等着这一拍得出什么。'
  ]
  for (const s of systemLines) fixed.push(shownName ? s.replace('「' + shownName + '」', '「」') : s)
  return { system: systemLines.join('\n'), user: lines.join('\n'), fixed: fixed.join('\n') }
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
