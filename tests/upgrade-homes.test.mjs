import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { homeDataDir, otherHomeWithMemories } from '../packages/core/lib/env.js'
import { addExperience, setSealed, loadAll } from '../packages/core/lib/self-experience.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { exportArchive, importArchive } from '../packages/core/lib/archive.js'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { sqliteAvailable, openDatabase } from '../packages/core/lib/sqlite-store.js'
import { tmpDir, safeRemove } from './_safety.mjs'

const mem = (data) => path.join(data, 'plugin-data', 'biomimetic-memory')
function homes(t) {
  const root = tmpDir('upgrade-homes-')
  t.after(() => safeRemove(root))
  t.mock.method(os, 'homedir', () => root)
  return { root, old: path.join(root, '.whale-memory', 'data'), now: path.join(root, '.then-later', 'data') }
}

test('只有大写文件名的旧库，按磁盘是否认得标准文件名选库', (t) => {
  const { old, now } = homes(t)
  fs.mkdirSync(now, { recursive: true })
  addExperience(mem(old), { text: '旧纸船' })
  const file = path.join(mem(old), 'self-experience.jsonl')
  fs.renameSync(file, path.join(mem(old), 'SELF-EXPERIENCE.JSONL'))
  const readable = fs.existsSync(file)
  assert.equal(homeDataDir(), readable ? old : now)
  assert.equal(otherHomeWithMemories(now), readable ? old : undefined)
})

test('另一库有 SQLite 时只读预检，不留下旁文件', { skip: !sqliteAvailable() }, (t) => {
  const { root, old, now } = homes(t)
  const { id } = addExperience(mem(old), { text: '银湾' })
  const pack = exportArchive(mem(old), path.join(root, '包')).dir
  setSealed(mem(old), { id })
  openDatabase(mem(old), { create: true }).close()
  const files = fs.readdirSync(mem(old))
  assert.throws(() => importArchive(pack, mem(now)), /撤回 0 条.*封存 1 条/)
  assert.deepEqual(fs.readdirSync(mem(old)), files)
})

const flag = '--allow-restoring-withdrawn-or-sealed'
for (const reverse of [false, true]) test('默认目录之间导入先核撤回和当前封存，反向=' + reverse, (t) => {
  const { root, old, now } = homes(t)
  const from = mem(reverse ? now : old), data = reverse ? old : now
  const gone = addExperience(from, { text: '青灯' }).id
  const sealed = addExperience(from, { text: '红船' }).id
  const open = addExperience(from, { text: '白帆' }).id
  const pack = exportArchive(from, path.join(root, '包')).dir
  const plain = importArchive(pack, mem(data))
  const reference = importArchive(pack, path.join(root, '普通目录'))
  assert.equal(JSON.stringify(plain), JSON.stringify({ ...reference, restoreTo: mem(data) }))
  safeRemove(data)
  assert.ok(eraseExperience(from, { id: gone, actor: '本人', reason: '撤回青灯' }).ok)
  setSealed(from, { id: sealed })
  setSealed(from, { id: open })
  setSealed(from, { id: open, sealed: false })
  const mkdir = t.mock.method(fs, 'mkdirSync')
  const check = (message) => {
    assert.match(message, /撤回 1 条.*封存 1 条/)
    assert.match(message, /1 withdrawn.*1 sealed/)
    assert.ok(message.includes(flag))
    for (const word of [gone, sealed, '青灯', '红船', root]) assert.ok(!message.includes(word))
    return true
  }
  assert.throws(() => importArchive(pack, mem(data), { force: true }), (e) => check(e.message))
  assert.equal(mkdir.mock.callCount(), 0)
  mkdir.mock.restore()
  const cli = (...extra) => {
    const file = fileURLToPath(new URL('../packages/core/bin/cli.mjs', import.meta.url))
    const r = spawnSync(process.execPath, [file, 'import', '--data', data, '--from', pack, ...extra],
      { encoding: 'utf8', env: { ...process.env, HOME: root, USERPROFILE: root } })
    return JSON.parse(r.stdout)
  }
  check(cli().error)
  assert.equal(fs.existsSync(data), false)
  assert.equal(cli(flag, 'true').allowRestoringWithdrawnOrSealed, true)
  assert.equal(loadAll(mem(data)).length, 3)
  assert.equal(loadAll(from).length, 1)
})

for (const name of ['tombstones.jsonl', 'seal-events.jsonl', 'self-experience.jsonl', 'memory.sqlite']) {
  test('另一库读不清就拒绝，明确允许后才导入 ' + name, (t) => {
    const { root, old, now } = homes(t)
    addExperience(mem(old), { text: '星桥' })
    const pack = exportArchive(mem(old), path.join(root, '包')).dir
    fs.writeFileSync(path.join(mem(old), name), '坏行星桥')
    assert.throws(() => importArchive(pack, mem(now)), (e) =>
      e.message.includes(flag) && !e.message.includes(root) && !e.message.includes('星桥') && /无法核对/.test(e.message))
    assert.equal(importArchive(pack, mem(now), { allowRestoringWithdrawnOrSealed: true }).allowRestoringWithdrawnOrSealed, true)
  })
}
