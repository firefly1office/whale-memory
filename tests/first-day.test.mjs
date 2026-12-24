import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import fs from 'node:fs'
import { safeRemove, tmpDir } from './_safety.mjs'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))

test('隔天接着读：第二天宿主自己把昨天递回来，不需要 recall 命令', (t) => {
  const temp = tmpDir('first-day-guide-')
  t.after(() => safeRemove(temp))
  const res = spawnSync(process.execPath, [path.join(root, 'examples/first-day/run.mjs'), '--keep', 'true'], {
    env: { ...process.env, TEMP: temp, TMP: temp, TMPDIR: temp },
    cwd: root, encoding: 'utf8'
  })
  assert.equal(res.status, 0, res.stderr || res.stdout)
  assert.match(res.stdout, /\[第 1 天\] 她留下了一条经历/)
  assert.match(res.stdout, /应用关闭，进程结束/)
  assert.match(res.stdout, /\[宿主\] 判断相关，把昨天递回来/)
  assert.match(res.stdout, /【递回来的昨天】/)
  assert.match(res.stdout, /我读到的原文：守灯人整晚没睡/)
  assert.match(res.stdout, /她改了主意；原文没有被覆盖/)
  assert.match(res.stdout, /当时：她是在等人回来吧/)

  const dir = res.stdout.match(/^数据保留在：(.+)$/m)[1]
  const done = spawnSync(process.execPath, ['examples/first-day/choose.mjs', '--data', dir, '--state', 'done'], {
    cwd: root, encoding: 'utf8'
  })
  assert.equal(done.status, 0, done.stderr || done.stdout)
  const readme = fs.readFileSync(path.join(root, 'examples/first-day/README.md'), 'utf8')
  const expected = readme.match(/^- 当时没弄完的.+$/m)[0]
  assert.ok(done.stdout.replace(/（\d{4}-\d{2}-\d{2}）/g, '（...）').includes(expected), done.stdout)
})