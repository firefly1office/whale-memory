// 告诉它一件事，关掉，再打开：它得记得；说错的那句收起来，它就翻不到了。两个假模型各走一遍，不联网，谁跑都一样。
// Tell it something, close it, open it again: it must remember. A line you hide must not come back. Two pretend models, no network.
// 跑它 Run it: node my-ai.test.mjs
import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import http from 'node:http'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

// 样本。人和事都是编的。The samples; nobody in them is real.
const CHINESE = {
  quit: '/退出', later: '/后来 现在觉得，那可能是一块磨圆的玻璃。', hide: '/收起',
  tell: '今天在海边捡到一块蓝色的石头，放在窗台上了。', ask: '那块石头是什么颜色的？', colour: '蓝色',
  mistake: '备用钥匙在红色的盒子里。', askMistake: '备用钥匙在哪？', hidden: '红色'
}
const ENGLISH = {
  quit: '/quit', later: '/later Now I think it may be a piece of sea glass.', hide: '/hide',
  tell: 'I found a blue stone on the beach today and put it on the windowsill.', ask: 'What colour was that stone?', colour: 'blue',
  mistake: 'The spare key is in the red box.', askMistake: 'Where is the spare key?', hidden: 'red box'
}

// 打开一次程序，把这几句话打进去，等它关掉，交回屏幕上的字。Open it once, type the lines, wait until it closes, return the screen.
function chat(program, lines, env) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [program], { env: { ...process.env, MY_AI_URL: '', ...env } })
    let screen = ''
    for (const output of [child.stdout, child.stderr]) output.setEncoding('utf8').on('data', (text) => { screen += text })
    child.on('error', reject).on('close', () => resolve(screen))
    child.stdin.on('error', () => {}) // 程序提前退出时，屏幕上的字会说清原因。If it stops early, the screen says why.
    child.stdin.end(lines.join('\n') + '\n')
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

for (const name of ['my-ai.mjs', 'my-ai.en.mjs']) {
  const program = fileURLToPath(new URL(name, import.meta.url))
  if (!fs.existsSync(program)) continue
  const { quit, later, hide, tell, ask, colour, mistake, askMistake, hidden } = fs.readFileSync(program, 'utf8').includes(CHINESE.quit) ? CHINESE : ENGLISH

  for (const second of [false, true]) {
    test(`${name}: ${second ? 'pretend model over HTTP' : 'built-in pretend model'}`, async (t) => {
      const data = fs.mkdtempSync(path.join(os.tmpdir(), 'my-ai-'))
      t.after(() => fs.rmSync(data, { recursive: true, force: true }))
      // 只用上面那个临时文件夹，以前设过 WHALE_DATA_DIR 的也不碰。Only the folder above, even if you once set WHALE_DATA_DIR.
      const env = { THEN_LATER_DATA_DIR: data, WHALE_DATA_DIR: '', ...(second && { MY_AI_URL: await serve(t), MY_AI_MODEL: 'pretend' }) }

      // 第一次打开：还没告诉它，它说不出颜色；然后告诉它。First time: it cannot know the colour yet. Then tell it.
      const first = await chat(program, [ask, tell, quit], env)
      assert.ok(!first.includes(colour), first)
      // 第二次打开：问它，添一句今天的看法；再说错一句，收起来。Second time: ask, add what you think today; then say something wrong and hide it.
      await chat(program, [ask, later, mistake, hide, quit], env)
      // 第三次打开：当时的话和后来的看法都在，收起来的翻不到。Third time: both the first words and the later thought are there; the hidden line is not.
      const third = await chat(program, [ask, askMistake, quit], env)
      assert.ok(third.includes(tell), third)
      assert.ok(third.includes(later.slice(later.indexOf(' ') + 1)), third)
      assert.ok(!third.includes(hidden), third)
    })
  }
}
