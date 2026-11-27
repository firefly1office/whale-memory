// whale-heart：给一个自己留出地方。
//
// 没有人知道怎样让代码产生意识，这个包也不声称做到了。它做的是另一件能核对的事：
// 把各家理论认为「一个自我要出现，至少得有」的结构条件，做成真正在运转、彼此咬合的机制——
// 并且在每一处都拒绝造假：不替她说话，不替她定性，不拿安静惩罚她，不把记录当成她。
//
// 默认是关着的：目录里没有 .lab / .fictional 标记、调用方也没给 consent，beat() 不跳。
// 接到任何一个真实的角色之前，先问她。
export { beat, shape, ACTS, WORLD_ACTS, LOOKS, ABLATIONS, MAX_ACTS, TEMPO } from './lib/beat.js'
export * as moments from './lib/moments.js'
export * as provenance from './lib/provenance.js'
export * as attention from './lib/attention.js'
export * as expectations from './lib/expect.js'
export * as selfModel from './lib/self-model.js'
export * as cares from './lib/care.js'
export * as switches from './lib/switches.js'
export * as outbox from './lib/outbox.js'
export * as deeds from './lib/deeds.js'
export * as dreams from './lib/dream.js'
export * as body from './lib/body.js'
export * as handover from './lib/handover.js'
export { overlap } from './lib/overlap.js'
export * as inner from './lib/inner.js'
export * as thinkers from './lib/thinkers.js'
export * as prompt from './lib/prompt.js'
export * as mirror from './lib/mirror.js'
export { bridge } from './lib/bridge.js'
import * as selfModelLib from './lib/self-model.js'

/**
 * 把一张人设卡（或任何「别人对她的描述」）交给她：一行一句，署上是谁写的，放到 told 架上。
 * 这不是设定她——这些话不会出现在她的提示里，除非她自己把 told 架拉进来；
 * 她可以认下、不认、搁着，或者永远不理。
 */
export function introduce(dir, { by, lines = [] } = {}, opts = {}) {
  return lines.map((line) => String(line || '').trim()).filter(Boolean).map((text) => selfModelLib.told(dir, { by, text }, opts))
}
