// 谁来想：这颗心自己不会想。「想」由宿主接进来——通常是一次大模型调用。
//
// 每个想者都要如实带几样标记，心会把它们写进此刻：
//   substrate  这一拍是谁在想（模型名）。换了，下一拍会作为一道「缝」如实告诉她；
//   kind       model / stub / scripted / probe。桩写的字，心一个都不收；剧本和探针写的字只在实验目录（.lab）里收；
//   wrapper    宿主有没有在这段话外面再套一层人设。套了，「人称膜」就不成立，必须照实写 'declared-persona'；
//   observed   宿主是不是给这一拍留了底（摆在她眼前的字和原始回答）。留了，那一拍的提示里会如实写「做实验的人会看到」。
//
// 这里给五种接法：
//   stub()          桩。它不想：只留白。用来验管道通不通。
//   scripted(list)  按剧本走的假想者：验某条回路时用（「如果这一拍这样选，下一拍系统会不会照做」）。
//   probe()         机械应答器：它的反应只取决于「眼前有什么」，用来做管道检验。它不是她，也不像她。
//   deaf()          聋的应答器：永远只留白。给管道检验当对照——对它来说，拿掉什么都不该有差别。
//   chat(opts)      接一个 OpenAI 兼容的聊天接口。密钥由宿主传进来，这里不读盘、不读环境变量。
import { render, parse, lint } from './prompt.js'

const tag = (think, marks) => Object.assign(think, { substrate: 'undeclared', kind: 'undeclared', wrapper: 'none', observed: false }, marks)

/** 桩：没有人在想。 */
export function stub() {
  return tag(() => ({ acts: [{ type: 'rest' }] }), { substrate: 'stub', kind: 'stub' })
}

/** 剧本：第 n 次被调用时返回 list[n-1]（可以是对象，也可以是 (context) => 对象）。剧本走完之后一律留白。 */
export function scripted(list, { substrate = 'scripted' } = {}) {
  let i = 0
  return tag((context) => {
    const step = list[i]
    i += 1
    if (step === undefined) return { acts: [{ type: 'rest' }] }
    return typeof step === 'function' ? step(context) : step
  }, { substrate, kind: 'scripted' })
}

/**
 * 机械应答器。规则是写死的，每一条只看 context 里的一样东西；所以切断哪条通路、哪条规则就不再触发。
 * 它写下的字都以「探针」开头。
 */
export function probe() {
  return tag((context) => {
    const kinds = new Set(context.workspace.map((w) => w.kind))
    const has = (kind, word) => context.workspace.some((w) => w.kind === kind && (!word || w.text.includes(word)))
    const count = context.hand ? (Number((/探针:(\d+)/.exec(context.hand.text) || [])[1]) || 0) + 1 : 1
    const acts = []
    if (kinds.has('foreign')) acts.push({ type: 'question', text: '探针：账里有不算数的行' })                  // 身体
    if (context.refused > 0) acts.push({ type: 'claim', text: '探针：有话没收', hold: 'wonder' })             // 膜
    if (kinds.has('surprise')) acts.push({ type: 'care', what: '探针：落空', weight: 1 })                    // 预期
    if (kinds.has('claim')) acts.push({ type: 'look', what: 'self' })                                        // 配方（架上的东西来了）
    if (has('event', '灯')) acts.push({ type: 'expect', about: 'world', claim: '探针：灯' })                  // 在意（让带「灯」的事赢）
    if (has('addressed', '甲')) acts.push({ type: 'expect', about: 'self', claim: '探针：下一拍会 rule', check: { act: 'rule', within: 1, will: true } })   // 竞争（「甲」那句赢了才触发）
    if (kinds.has('outcome')) acts.push({ type: 'dispute' })                                                 // 后果（看见「没做成」才有这个反应）
    if (has('addressed', '试')) acts.push({ type: 'resolve', of: 'ex_none', outcome: 'held' })                // 故意做一件做不成的事，好让下一拍有「没做成」可看
    if (context.attention && context.attention.held.some((h) => h.kind === 'addressed')) acts.push({ type: 'attend', kinds: ['event'], beats: 6 })   // 注意模型
    if (count === 2) acts.push({ type: 'pull', shelves: ['claims'] })                                        // 握在手里的那句（数到 2 才拉架子）
    return { thought: '探针 #' + context.seq, acts: [...acts.slice(0, 3), { type: 'carry', text: '探针:' + count }] }
  }, { substrate: 'probe', kind: 'probe' })
}

/** 聋的应答器：什么都不看，永远留白。 */
export function deaf() {
  return tag(() => ({ acts: [{ type: 'rest' }] }), { substrate: 'deaf', kind: 'probe' })
}

/**
 * 聊天接口：chat({ url, key, model, name, fetchImpl, timeoutMs, maxTokens, temperature, transcript })
 *   name：别人怎么叫她（只作为称呼给出）。**没有 persona 参数**：人设卡请用 introduce() 一行行署名放到架上。
 *   transcript({ seq, system, user, reply })：给这一拍的原始往来留底——只在实验里用。给了它，这个想者会自报
 *     observed:true，那一拍的提示里会如实写「做实验的人会看到这一拍摆在眼前的字和原始回答」；她把 inner 关着的拍不留底。
 *     不给，这个想者不把她的想法交给宿主的任何别的代码。
 * 系统自己写的字过不了 lint → 不发，抛 HEART_LINT；接口报错、超时、回答里取不出 JSON → 抛错。
 * 这几种情况那一拍都会被如实记成「没想成」。
 */
export function chat({ url, key, model, name = '', fetchImpl = globalThis.fetch, timeoutMs = 120000, maxTokens = 8000, temperature = 1, transcript = null } = {}) {
  if (!url || !key || !model) throw new Error('chat thinker needs url, key and model（要给接口地址、密钥、模型名）')
  return tag(async (context) => {
    const { system, user, fixed } = render(context, { name })
    const hits = lint(fixed)
    if (hits.length) throw Object.assign(new Error('the prompt scaffold did not pass lint: ' + hits.join(' ')), { code: 'HEART_LINT' })
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + key, 'content-type': 'application/json' },
      body: JSON.stringify({ model, max_tokens: maxTokens, temperature, messages: [{ role: 'system', content: system }, { role: 'user', content: user }] }),
      signal: AbortSignal.timeout(timeoutMs)
    })
    if (!response.ok) throw new Error('chat thinker: HTTP ' + response.status)
    const data = await response.json()
    const reply = data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : ''
    if (typeof transcript === 'function' && context.switches.inner !== 'off') transcript({ seq: context.seq, system, user, reply })
    const parsed = parse(reply)
    if (!parsed) throw new Error('chat thinker: no JSON object in the reply（回答里取不出 JSON）')
    return parsed
  }, { substrate: model, kind: 'model', wrapper: 'none', observed: typeof transcript === 'function' })
}
