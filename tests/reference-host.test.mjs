// 参考宿主：能不能真的跑起来（子进程 + 管道输入）。
import assert from 'node:assert/strict'
import { execFile, spawnSync } from 'node:child_process'
import { createServer } from 'node:http'
import { promisify } from 'node:util'
import fs from 'node:fs'
import { safeRemove, tmpDir } from './_safety.mjs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { addExperience, setSealed } from '../packages/core/lib/self-experience.js'

const host = new URL('../examples/reference-host/host.mjs', import.meta.url).pathname.replace(/^\/(\w:)/, '$1')

test('主动宿主在读第一条消息前就能提醒；封存来源会同时遮住引用它的未完事项', t => {
  const data = tmpDir('refhost-active-')
  t.after(() => safeRemove(data))
  const dir = path.join(data, 'plugin-data', 'biomimetic-memory')
  const parent = addExperience(dir, { text: '预约校色' })
  addExperience(dir, { text: '带打印样张', unfinished: '核对青色墨水编号', refs: [parent.id] })
  const wake = () => spawnSync(process.execPath, [decodeURIComponent(host), '--active', '--data', data],
    { input: '/quit\n', encoding: 'utf8', timeout: 15000 })
  const initial = wake()
  assert.equal(initial.status, 0, initial.stderr)
  assert.match(initial.stdout, /核对青色墨水编号/)
  setSealed(dir, { id: parent.id, sealed: true })
  const sealed = wake()
  assert.equal(sealed.status, 0, sealed.stderr)
  assert.doesNotMatch(sealed.stdout, /青色墨水/)
})

test('主动宿主：管道输入结束后，仍能处理完异步召回再退出', async t => {
  const data = tmpDir('refhost-pipe-')
  t.after(() => safeRemove(data))
  addExperience(path.join(data, 'plugin-data', 'biomimetic-memory'), { text: '读了灯塔的故事' })
  let requests = 0
  const server = createServer((req, res) => {
    requests++
    req.resume()
    res.end(JSON.stringify({ choices: [{ message: { content: '0' }, logprobs: { content: [{ logprob: 0 }] } }] }))
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  t.after(() => server.close())
  const result = promisify(execFile)(process.execPath, [decodeURIComponent(host), '--active', '--data', data], {
    timeout: 15000,
    env: { ...process.env, THEN_LATER_LOCAL_RECALL_PORT: String(server.address().port),
      THEN_LATER_LOCAL_RECALL_TOKEN: '', THEN_LATER_EMBED_PORT: '', THEN_LATER_EMBED_MODEL: '' }
  })
  result.child.stdin.end('灯塔的故事\n/quit\n')
  const { stdout, stderr } = await result
  assert.ok(requests > 0)
  assert.doesNotMatch(stderr, /本轮记忆处理失败/)
  assert.match(stdout, /结束。/)
})

test('写下两条、问一句命中、最后能看到自己改过的主意', () => {
  const dir = tmpDir('refhost-')
  const input = ['/write 夜里翻完灯塔那章，守灯人整晚没睡', '/changed', '灯塔那章你记得吗', '/quit'].join('\n')
  const r = spawnSync(process.execPath, [decodeURIComponent(host), '--data', dir], { input, encoding: 'utf8' })
  const out = (r.stdout || '') + (r.stderr || '')
  assert.equal(r.status, 0, out)
  assert.ok(out.includes('已写下'), out)
  assert.ok(out.includes('灯塔'))
  assert.ok(out.includes('会把这一段递进上下文'), out)
  safeRemove(dir)
})

test('群聊会话不递记忆', () => {
  const dir = tmpDir('refhost-group-')
  const input = ['/write 夜里翻完灯塔那章', '灯塔那章你记得吗', '/quit'].join('\n')
  const r = spawnSync(process.execPath, [decodeURIComponent(host), '--data', dir, '--chat', 'group:10001'], { input, encoding: 'utf8' })
  const out = (r.stdout || '') + (r.stderr || '')
  assert.equal(r.status, 0, out)
  assert.ok(out.includes('not-private'), out)
  assert.ok(!out.includes('会把这一段递进上下文'))
  safeRemove(dir)
})

test('群聊里 /changed 不打印任何原文', () => {
  const dir = tmpDir('refhost-group-changed-')
  // 先造一条改过主意的经历，再进群聊模式敲 /changed
  const input = ['/write 夜里翻完灯塔那章', '/changed', '/quit'].join('\n')
  const r = spawnSync(process.execPath, [decodeURIComponent(host), '--data', dir, '--chat', 'group:10001'], { input, encoding: 'utf8' })
  const out = (r.stdout || '') + (r.stderr || '')
  assert.equal(r.status, 0, out)
  assert.ok(out.includes('群聊里不列这些'), out)
  assert.ok(!out.includes('你改过主意的事'), '群聊里不该出现改主意列表：' + out)
  assert.ok(!out.includes('灯塔'), '群聊里不该出现原文：' + out)
  safeRemove(dir)
})
