import assert from 'node:assert/strict'
import http from 'node:http'
import test from 'node:test'
import { recallLocal, selfExperience as exp } from '../packages/core/index.js'
import { tmpDir, safeRemove } from './_safety.mjs'

async function fixture(t, onRequest = () => {}, quote = '一个铜铃放在窗台上') {
  const dir = tmpDir('whale-local-recall-')
  const open = exp.addExperience(dir, { text: '阿秋把一个铜铃放在窗台上。' })
  const hidden = exp.addExperience(dir, { text: '秘密花纹禁止公开。' })
  exp.setSealed(dir, { id: hidden.id, sealed: true })
  const requests = []
  const server = http.createServer(async (req, res) => {
    let raw = ''
    for await (const chunk of req) raw += chunk
    requests.push(raw)
    onRequest(requests.length, dir, open)
    const tokens = ['1', 'B', JSON.stringify({ quote, verdict: '支持' }),
      JSON.stringify({ actual: '阿秋把铜铃放在窗台', unsupported: '', verdict: '一致' })]
    const token = tokens[requests.length - 1]
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({
      choices: [{ message: { content: token }, logprobs: { content: [{ logprob: 0 }] } }]
    }))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(async () => { await new Promise(resolve => server.close(resolve)); safeRemove(dir) })
  return { dir, port: server.address().port, open, requests }
}

test('本地模型只看可见片段，查找保持只读，模型猜的 ID 无法创建经历', async t => {
  const { dir, open, port, requests } = await fixture(t)
  const before = exp.loadAll(dir)
  const answer = await recallLocal(dir, '窗台上的铜铃', { port })
  assert.equal(answer.status, 'related')
  assert.deepEqual(answer.items.map(r => r.id), [open.id])
  assert.ok(answer.items[0].passages.every(p => open.then.text.includes(p.text)))
  assert.equal(requests.length, 2)
  assert.doesNotMatch(requests.join(''), /秘密花纹/)
  assert.deepEqual(exp.loadAll(dir), before)
  assert.deepEqual((await recallLocal(dir, '铜铃', { port, asOf: '2001-01-01' })).items, [])
  assert.equal(requests.length, 2)
  await assert.rejects(recallLocal(dir, '铜铃', { port: -1 }))
})

const paraphrase = '那枚响起来的小东西是谁留在窗台上的？'
test('模型补位必须给出逐字原文，生成的引文不会进入结果', async t => {
  const first = await fixture(t)
  const result = await recallLocal(first.dir, paraphrase, { port: first.port })
  assert.deepEqual(result.items, [{ id: first.open.id, method: 'local-model',
    passages: [{ source: 'then.text', text: '一个铜铃放在窗台上' }] }])
  const wrong = await fixture(t, undefined, '铜铃是一份生日礼物')
  assert.deepEqual((await recallLocal(wrong.dir, paraphrase, {port: wrong.port})).items, [])
})

for (const phase of [1, 2, 3, 4]) test('推理期间封存，第 ' + phase + ' 次请求后再次核对可见性', async t => {
  const f = await fixture(t, (n, dir, row) => { if (n === phase) exp.setSealed(dir, { id: row.id, sealed: true }) })
  assert.deepEqual((await recallLocal(f.dir, paraphrase, { port: f.port, review: 'contrast' })).items, [])
  assert.equal(f.requests.length, phase)
})
