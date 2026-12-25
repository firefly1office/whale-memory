// 告诉它一件事，关掉，再打开：它得记得。两个假模型各走一遍，不联网，谁跑都一样。跑它：node my-ai.test.mjs
// Tell it something, close it, open it again: it must remember. Two pretend models, no network. Run: node my-ai.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// 样本。人和事都是编的。The sample; nobody in it is real.
const SAMPLES = [
  { file: 'my-ai.mjs', tell: '今天在海边捡到一块蓝色的石头，放在窗台上了。', ask: '那块石头是什么颜色的？', colour: '蓝色', later: '现在觉得，那可能是一块磨圆的玻璃。' },
  { file: 'my-ai.en.mjs', tell: 'I found a blue stone on the beach today and put it on the windowsill.', ask: 'What colour was that stone?', colour: 'blue', later: 'Now I think it may be a piece of sea glass.' }
].filter(({ file }) => fs.existsSync(new URL(file, import.meta.url)))

// 打开一次程序，把这几句话打进去，等它关掉，交回屏幕上的字。Open it once, type the lines, wait until it closes, return the screen.
function chat(file, lines, env) {
  return new Promise((resolve, reject) => {
    const program = spawn(process.execPath, [fileURLToPath(new URL(file, import.meta.url))], { env: { ...process.env, MY_AI_URL: '', ...env } })
    let screen = ''
    for (const output of [program.stdout, program.stderr]) output.setEncoding('utf8').on('data', (text) => { screen += text })
    program.on('error', reject).on('close', () => resolve(screen))
    program.stdin.on('error', () => {}) // 程序提前退出时，屏幕上的字会说清原因。If it stops early, the screen says why.
    program.stdin.end(lines.join('\n') + '\n')
  })
}

// 第二个假模型：本机的一个小服务，接口跟 OpenAI 的一样。它把收到的第一条消息（性格和翻到的记忆）原样念出来。
// The second pretend model: a small local server with the OpenAI interface. It reads back the first message: the character and the memory found.
async function serve(t) {
  const server = http.createServer(async (req, res) => {
    let body = ''
    for await (const part of req) body += part
    if (req.url !== '/v1/chat/completions') return res.writeHead(404).end('not found')
    res.end(JSON.stringify({ choices: [{ message: { content: JSON.parse(body).messages[0].content } }] }))
  })
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise((resolve) => { server.close(resolve); server.closeAllConnections() }))
  return `http://127.0.0.1:${server.address().port}/v1`
}

for (const { file, tell, ask, colour, later } of SAMPLES) {
  for (const second of [false, true]) {
    test(`${file}: ${second ? 'pretend model over HTTP' : 'built-in pretend model'}`, async (t) => {
      const data = fs.mkdtempSync(path.join(os.tmpdir(), 'my-ai-'))
      t.after(() => fs.rmSync(data, { recursive: true, force: true }))
      const env = { WHALE_DATA_DIR: data, ...(second && { MY_AI_URL: await serve(t), MY_AI_MODEL: 'pretend' }) }

      // 第一次打开：还没告诉它，它说不出颜色；然后告诉它。First time: it cannot know the colour yet. Then tell it.
      const first = await chat(file, [ask, tell, '/quit'], env)
      assert.ok(!first.includes(colour), first)
      // 第二次打开：问它，再添一句今天的看法。Second time: ask, then add what you think today.
      await chat(file, [ask, '/later ' + later, '/quit'], env)
      // 第三次打开：当时的话和后来的看法都在。Third time: both the first words and the later thought are there.
      const third = await chat(file, [ask, '/quit'], env)
      assert.ok(third.includes(tell), third)
      assert.ok(third.includes(later), third)
    })
  }
}
