// 文档样例可执行性：README 用法与接入指南的核心调用必须真的成立。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { spawnSync } from 'node:child_process'
import { safeRemove, tmpDir } from './_safety.mjs'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import test from 'node:test'

import { factKey, selfExperience } from '../packages/core/index.js'
import { scoreTurn } from '../packages/emotion-intake/index.js'

test('适配层 README：新目录里从写入到导出，教程两种语言都能按 id 看封存记录', (t) => {
  const cwd = tmpDir('cli-guide-')
  t.after(() => safeRemove(cwd))
  const cli = fileURLToPath(new URL('../adapters/cli/memory-cli.mjs', import.meta.url))
  const run = (args) => {
    const res = spawnSync(process.execPath, [cli, ...args], {
      cwd, encoding: 'utf8', env: { ...process.env, WHALE_DATA_DIR: path.join(cwd, 'demo') }
    })
    assert.equal(res.status, 0, res.stdout + res.stderr)
    return JSON.parse(res.stdout)
  }
  const doc = fs.readFileSync(new URL('../adapters/README.md', import.meta.url), 'utf8')
  let first
  for (const [, line] of doc.matchAll(/^node adapters\/cli\/memory-cli\.mjs (.+)$/gm)) {
    const args = line.match(/"[^"]*"|\S+/g).map(s => s.replaceAll('"', ''))
      .map(s => s === 'exp_xxx' ? first.id : s === '<at>' ? first.at : s)
    const out = run(args)
    assert.ok(out.ok, line)
    if (args[0] === 'write') first ??= out
    if (args[0] === 'recall') assert.equal(out.items[0].id, first.id)
    if (args[0] === 'read') assert.deepEqual(out.items[0].later, [])
  }
  run(['seal', '--id', first.id])
  for (const file of ['tutorial.md', 'en/tutorial.md']) {
    const guide = fs.readFileSync(new URL('../docs/' + file, import.meta.url), 'utf8')
    const step = guide.split('## 5.')[1].split('## 6.')[0]
    const line = step.match(/^node adapters\/cli\/memory-cli\.mjs (read [^#\r\n]+)/m)[1]
    const out = run(line.replace(/<[^>]+>/, first.id).trim().split(/\s+/))
    assert.ok(out.items[0]?.sealed, file)
  }
})

test('稿本 README：在空目录运行，过期保存不增加版本', (t) => {
  const cwd = tmpDir('draft-guide-')
  t.after(() => safeRemove(cwd))
  const pkg = new URL('../packages/drafts/', import.meta.url)
  const doc = fs.readFileSync(new URL('README.md', pkg), 'utf8')
  const code = doc.match(/```js\r?\n([\s\S]*?)```/)[1]
    .replace("'whale-drafts'", JSON.stringify(new URL('index.js', pkg).href))
  const result = spawnSync(process.execPath, ['--input-type=module', '-e', code + `
    console.log(JSON.stringify(listHistory(dir, { scopeKey: 'private:owner', itemId: 'story-1' })))
  `], { cwd, encoding: 'utf8' })
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout).versions.map(v => v.revision), [1])
})

test('README 用法：双方证据与来源值', () => {
  const r = scoreTurn({
    otherText: '我有点难过',
    selfText: '我也有点闷',
    prevAskedSelf: false
  })
  assert.deepEqual(r.selfEvidence, ['闷'])
  assert.deepEqual(r.otherEvidence, ['难过'])
  assert.equal(r.write.a, 1)
  assert.deepEqual(r.sources, ['other_evidence', 'self_felt'])
  assert.equal(r.write.source, 'self_felt')
  assert.equal(r.write.value, -0.15)
})

test('接入指南：写入、修订、按写入时刻回看', async (t) => {
  const dir = tmpDir('core-guide-')
  t.after(() => safeRemove(dir))
  const { id, at } = selfExperience.addExperience(dir, {
    text: '读到守灯人怕黑',
    thought: '我以为他怕黑'
  })
  assert.ok(id)
  await new Promise((r) => setTimeout(r, 5))
  const revised = selfExperience.reviseExperience(dir, { id, thought: '他在给晚归的船留灯' })
  assert.equal(revised.ok, true)

  const before = selfExperience.currentView(dir, id, { asOf: at })
  assert.equal(before.later.length, 0, '修订前只能看到当时')
  assert.equal(before.then.thought, '我以为他怕黑')

  const after = selfExperience.currentView(dir, id, {})
  assert.equal(after.later.length, 1, '现在能看到后来')
  assert.equal(after.later[0].thought, '他在给晚归的船留灯')
})
test('指南第 3 节：评价对象与体验者区分', () => {
  const r = scoreTurn({ otherText: '房间有点闷', selfText: '我觉得心里闷', prevAskedSelf: false })
  assert.ok(r.otherEvidence.includes('闷'))
  assert.equal(r.write.source, 'self_felt')
  assert.equal(r.write.value, -0.15)

  const evalOnly = scoreTurn({ otherText: '', selfText: '房间有点闷' })
  assert.equal(evalOnly.write, null, '评价对象不是她自己')
})
test('记想起和写事实的文档与回执一致', (t) => {
  const dir = tmpDir('core-guide-')
  t.after(() => safeRemove(dir))
  const { id } = selfExperience.addExperience(dir, { text: '灯塔' })
  selfExperience.setSealed(dir, { id, sealed: true })
  assert.throws(() => selfExperience.markRecalled(dir, id), { code: 'EXPERIENCE_NOT_FOUND' })
  const input = { key: '她.咖啡', value: '喜欢拿铁', about: '阿秋' }
  const first = factKey.setFact(dir, input)
  assert.deepEqual(first, { ok: true, noop: false, id: first.id, at: first.at, ...input })
  assert.deepEqual(factKey.setFact(dir, input), { ok: true, noop: true, key: input.key, value: input.value })
  const doc = file => fs.readFileSync(new URL('../docs/' + file, import.meta.url), 'utf8')
  for (const file of ['limits.md', 'en/limits.md', 'storage-backend-zh.md']) {
    assert.ok(doc(file).split('\n').some(line => line.includes('markRecalled') && line.includes('EXPERIENCE_NOT_FOUND')), file)
  }
  assert.ok(doc('fact-key-zh.md').includes('ok: true, noop: false, id, at, key, value, about'))
})
