// 测试用（tests/imagined-isolation.test.mjs）：在一个装了打开监视的进程里，把「展示和抽取」那一类读路径
// 全跑一遍，再让 owner 打开一次抽屉做阳性对照。只用虚构数据。
//
//   node --import ./imagined-open-monitor.mjs imagined-battery.mjs <记忆目录>
//   环境变量 WHALE_OPEN_LOG 指向监视日志
//
// 标准输出一行 JSON：{ ran: {入口: true|错误消息}, output: 全部输出拼起来, control: owner 打开抽屉的结果,
//                      judge: 本地模型桩收到的请求体, embedded: 送去算向量的文本 }
import http from 'node:http'
import * as exp from '../../packages/core/lib/self-experience.js'
import * as imagined from '../../packages/core/lib/imagined.js'
import { hybridRank } from '../../packages/core/lib/hybrid-recall.js'
import { recallWithCandidates } from '../../packages/core/lib/recall-candidates.js'
import { recallDetail } from '../../packages/core/lib/detail-recall.js'
import { recallDual } from '../../packages/core/lib/dual-recall.js'
import { createActiveMemory } from '../../packages/core/lib/active-memory.js'
import { readLayers, readRecallLayers, visibleEvents } from '../../packages/core/lib/memory-layers.js'
import * as waking from '../../packages/core/lib/waking.js'
import * as injection from '../../packages/core/lib/injection.js'
import { recap, renderRecap } from '../../packages/core/lib/recap.js'
import { renderBook } from '../../packages/core/lib/book.js'
import { exportMemory } from '../../packages/core/lib/export-memory.js'
import * as selfMemory from '../../packages/core/lib/self-memory.js'
import { changedSince, renderChanged } from '../../packages/core/lib/changed.js'
import { loadFacts } from '../../packages/core/lib/fact-store.js'
import { factsFromExperiences } from '../../packages/core/lib/evidence-from-experience.js'

const [dir] = process.argv.slice(2)
const OWNER = 'local:owner'
const ran = {}
const pieces = []
const judge = []
const embedded = []

// 本地模型桩：记下收到的每个请求体，回一个「都不相关」的答复
const server = http.createServer((req, res) => {
  let body = ''
  req.on('data', (d) => { body += d })
  req.on('end', () => {
    judge.push(body)
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ choices: [{ message: { content: '0' }, logprobs: { content: [{ logprob: 0 }] } }] }))
  })
})
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
const port = server.address().port
const embed = async (texts) => { embedded.push(...texts); return texts.map(() => [1]) }

async function step(name, fn) {
  try {
    const out = await fn()
    pieces.push(typeof out === 'string' ? out : JSON.stringify(out ?? null))
    ran[name] = true
  } catch (error) {
    ran[name] = String(error && error.message ? error.message : error)
  }
}

// 查询只用金丝雀里的词，不带它独有的记号：送去模型、算向量的输入里出现记号，才算从抽屉漏出去
const queries = ['北岬', '看海', '海边', '春天', '坐船', '等春天坐船去北岬看海']
globalThis.__whaleOpenPhase = 'battery'

await step('loadAll', () => exp.loadAll(dir))
await step('currentView', () => exp.currentView(dir, exp.loadAll(dir)[0].id))
for (const ranker of ['literal', 'hybrid', 'verified']) {
  await step('recall:' + ranker, () => queries.map((q) => exp.recall(dir, q, { ranker, mode: 'loose', limit: 10 })))
}
await step('hybridRank', () => queries.map((q) => hybridRank({ rows: exp.loadAll(dir), query: q, passageFallback: true })))
await step('recallWithCandidates', () => queries.map((q) => recallWithCandidates(dir, q)))
await step('recallDetail', () => queries.map((q) => recallDetail(dir, q)))
await step('recallDual', async () => { const out = []; for (const q of queries) out.push(await recallDual(dir, q, { port, embed })); return out })
await step('activeMemory', async () => {
  const onEvent = createActiveMemory(dir, { chatKey: OWNER, port, embed, allows: () => true })
  const out = []
  let turn = 0
  for (const q of queries) out.push(await onEvent({ turn: ++turn, trigger: 'message', text: q }))
  out.push(await onEvent({ turn: ++turn, trigger: 'wake' }))
  return out
})
await step('readLayers', () => readLayers(dir))
await step('readRecallLayers', () => readRecallLayers(dir))
await step('visibleEvents', () => visibleEvents(dir))
await step('waking', () => waking.buildWakingBlock(dir, OWNER))
await step('injection', () => queries.map((q) => injection.surface(dir, { chatKey: OWNER, text: q + '你还记得吗' })))
await step('recap', () => renderRecap(recap(dir, { days: 366 })))
await step('book', () => renderBook(dir))
await step('exportMemory', () => exportMemory(dir))
await step('selfMemory', () => queries.map((q) => selfMemory.renderBlock(selfMemory.recall(dir, q, { includeDiary: true, mode: 'loose' }))))
await step('changed', () => renderChanged(changedSince(dir, { days: 366 })))
await step('facts', () => [loadFacts(dir), factsFromExperiences(exp.loadAll(dir))])

// 阳性对照：同一个进程里 owner 打开一次抽屉，监视必须记到
globalThis.__whaleOpenPhase = 'control'
const control = JSON.stringify(imagined.listImagined(dir, { chatKey: OWNER }))
globalThis.__whaleOpenPhase = 'after'

server.close()
process.stdout.write(JSON.stringify({ ran, output: pieces.join('\n'), control, judge, embedded }) + '\n')
