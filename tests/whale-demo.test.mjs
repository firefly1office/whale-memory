import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import test from 'node:test'

const bin = fileURLToPath(new URL('../packages/core/bin/demo.mjs', import.meta.url))

test('then-later-demo 一条命令跑通，输出当时与后来', () => {
  const r = spawnSync(process.execPath, [bin, '--no-color'], {
    encoding: 'utf8',
    env: { ...process.env, NO_COLOR: '1', THEN_LATER_LANG: 'zh' }
  })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /当时的想法/)
  assert.match(r.stdout, /两天后，她改了主意/)
  assert.match(r.stdout, /现在问她这件事，两个想法都在/)
  assert.match(r.stdout, /翻回 11-15 那天问她/)
  assert.match(r.stdout, /后来的想法还没发生/)
  assert.doesNotMatch(r.stdout, /^\s*Error/m)

  // 主命令也收 demo，参数照给：npx -y then-later demo --lang en
  const main = fileURLToPath(new URL('../packages/core/bin/cli.mjs', import.meta.url))
  for (const args of [['--no-color'], ['--no-color', '--lang', 'en']]) {
    const [short, direct] = [[main, 'demo', ...args], [bin, ...args]].map((argv) => spawnSync(process.execPath, argv, { encoding: 'utf8', env: { ...process.env, THEN_LATER_LANG: 'zh' } }))
    assert.deepEqual([short.status, short.stdout, short.stderr], [0, direct.stdout, direct.stderr], args.join(' '))
  }
})