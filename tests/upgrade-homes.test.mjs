import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import { homeDataDir, otherHomeWithMemories } from '../packages/core/lib/env.js'
import { addExperience } from '../packages/core/lib/self-experience.js'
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
