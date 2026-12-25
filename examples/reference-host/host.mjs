#!/usr/bin/env node
// 参考宿主：80 行，把「她的记忆」接到任何聊天循环里。
//   node examples/reference-host/host.mjs --data ./xiaozhou
// 它不做对话，只演示三件宿主必须做的事：何时递、递了记、以及让她看见自己变过。
import readline from 'node:readline'
import { parseArgs } from 'node:util'
import { addExperience, loadAll } from '../../packages/core/lib/self-experience.js'
import { changedSince, renderChanged } from '../../packages/core/lib/changed.js'
import { surface } from '../../packages/core/lib/injection.js'
import { isPrivateKey } from '../../packages/core/lib/waking.js'
import { createActiveMemory } from '../../packages/core/lib/active-memory.js'
import { localEmbedder } from '../../packages/core/lib/dual-recall.js'
import { readEnv } from '../../packages/core/lib/env.js'
import { recordInScope } from '../../packages/core/lib/scope-key.js'

const { values } = parseArgs({ options: { data: { type: 'string', default: './xiaozhou' }, chat: { type: 'string', default: 'local:owner' }, active: { type: 'boolean' } } })
const dir = values.data + '/plugin-data/biomimetic-memory'
const chatKey = values.chat
let turn = 0
const attention = values.active ? createActiveMemory(dir, {
  chatKey, port: Number(readEnv('LOCAL_RECALL_PORT')),
  embed: localEmbedder(Number(readEnv('EMBED_PORT')), readEnv('EMBED_MODEL')),
  allows: row => row.chatKey ? recordInScope(row.chatKey, chatKey) : chatKey === 'local:owner'
}) : null
const seen = {}   // 宿主自己保存：这条 24 小时内递过没有

console.log(`参考宿主 · 数据 ${dir} · 会话 ${chatKey}`)
console.log(attention ? '主动记忆演示：输入消息，或用 /quit 退出。\n' : '输入一句话（会先看她的记忆），或用 /write、/changed、/quit\n')

const rl = readline.createInterface({ input: process.stdin, output: process.stdout, prompt: '你> ' })
// 等待本机召回时，管道可能已经读到结尾。
function prompt() {
  if (!rl.closed) rl.prompt()
}

async function handle(line) {
  const text = line.trim()
  if (!text) return prompt()
  if (attention && text.startsWith('/')) {
    console.log('主动记忆演示接收普通消息；/quit 退出。')
    return prompt()
  }
  if (text.startsWith('/write ')) {
    const body = text.slice(7)
    const row = addExperience(dir, { text: body, thought: '记下了' })
    console.log(`  已写下 ${row.id}（${row.day}）\n`)
    return prompt()
  }

  if (text === '/changed') {
    // 和普通输入走同一道会话门：改主意是私下的事，群聊里不列。
    if (!isPrivateKey(chatKey)) {
      console.log('  群聊里不列这些（改主意是私下的事）。\n')
      return prompt()
    }
    const block = renderChanged(changedSince(dir, { days: 30, limit: 5 }))
    console.log(block ? block + '\n' : '  这一个月没有改过主意。\n')
    return prompt()
  }

  // 1) 该不该递：不递就什么都不加（群聊、没命中、24 小时内重复都会返回空）
  const r = attention ? await attention({ turn: ++turn, trigger: 'message', text }) : surface(dir, { chatKey, text, seen })
  if (r.block) {
    console.log('\n--- 会把这一段递进上下文 ---')
    console.log(r.block)
    console.log('--- 结束 ---\n')
    r.confirm?.()   // 传统递回会记一次想起；主动入口只更新会话展示预算。
  } else {
    console.log(`\n  （这一轮不递记忆：${r.reason}）\n`)
  }

  // 3) 真实宿主在这里调用模型；这里只说明提示词里该写什么
  console.log('  提示词里要写明：这段是她自己记得的事，不是用户说的；没写到的细节不要补。\n')
  prompt()
}

const lines = rl[Symbol.asyncIterator]()
try {
  if (attention) {
    const wake = await attention({ turn, trigger: 'wake' })
    if (wake.block) console.log(wake.block)
  }
  prompt()
  for await (const line of lines) {
    if (line.trim() === '/quit') break
    try { await handle(line) } catch (error) {
      console.error('本轮记忆处理失败：' + error.message)
      prompt()
    }
  }
} finally {
  rl.close()
}
if (attention) console.log('\n结束。')
else console.log(`\n结束。这份记忆里有 ${loadAll(dir).length} 条经历。`)
