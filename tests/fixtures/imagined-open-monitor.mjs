// 测试用预加载（tests/imagined-isolation.test.mjs）：记下本进程每一次读「想象抽屉」文件。
// 只记阶段名、读法和进程号，不记内容。
//
//   node --import <本文件的 file:// URL> …    环境变量 WHALE_OPEN_LOG=<日志文件>
//   阶段名：进程内可改 globalThis.__whaleOpenPhase；没改就用环境变量 WHALE_OPEN_PHASE，再没有就是 default
//
// 盯的是「读内容」和「拷走」的入口：openSync / readFileSync / open / readFile / createReadStream / openAsBlob，
// copyFile(Sync) / cp(Sync)，以及 fs.promises 的 open / readFile / copyFile / cp。stat、exists 这类只看在不在的不算。
// 文件名不分大小写比较（Windows 上换个大小写读的是同一个文件）。用 syncBuiltinESMExports 让
// `import { readFileSync } from 'node:fs'` 这种具名导入也走到这里。
// 记不到的（已知局限）：worker 线程里的读取（这个预加载只装在主线程）；先用别的进程改名再读。
// 现在库里读抽屉只有 imagined.js 一处，0.41 起用 openSync + readSync 按块读；测试里另有自检逐个读法核过这些钩子都装上了。
import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'

const LOG = process.env.WHALE_OPEN_LOG
// 抽屉文件和它的索引（0.41 起；索引里没有正文，但也只许抽屉自己读）
const NAMES = ['/imagined-events.jsonl', '/imagined-index.json']
const append = fs.appendFileSync
const phase = () => globalThis.__whaleOpenPhase || process.env.WHALE_OPEN_PHASE || 'default'
let busy = false

function note(target, how) {
  if (!LOG || busy) return
  busy = true
  try {
    const s = target instanceof URL ? decodeURIComponent(target.pathname) : typeof target === 'string' ? target : Buffer.isBuffer(target) ? target.toString() : ''
    const p = s ? s.replace(/\\/g, '/').toLowerCase() : ''
    // 第四列记是哪个文件：events（抽屉本身）或 index（索引），测试分开数
    if (p && NAMES.some((n) => p.endsWith(n))) append(LOG, phase() + '\t' + how + '\t' + process.pid + '\t' + (p.endsWith(NAMES[1]) ? 'index' : 'events') + '\n')
  } catch { } finally {
    busy = false
  }
}

for (const name of ['openSync', 'readFileSync', 'open', 'readFile', 'createReadStream', 'openAsBlob', 'copyFile', 'copyFileSync', 'cp', 'cpSync']) {
  const original = fs[name]
  if (typeof original !== 'function') continue
  fs[name] = function (target, ...rest) { note(target, name); return original.call(this, target, ...rest) }
}
for (const name of ['open', 'readFile', 'copyFile', 'cp']) {
  const original = fs.promises[name]
  if (typeof original !== 'function') continue
  fs.promises[name] = function (target, ...rest) { note(target, 'promises.' + name); return original.call(this, target, ...rest) }
}
syncBuiltinESMExports()
