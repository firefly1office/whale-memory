import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { tmpDir, safeRemove } from './_safety.mjs'

const desk = fileURLToPath(new URL('../packages/desk/', import.meta.url))
function temp(t) {
  const root = tmpDir('张三 的电脑 🚲 e\u0301-')
  t.after(() => safeRemove(root))
  return root
}

// 旧写法在 Windows Node 22 可能直接终止进程，所有入口都在子进程里验证。
function run(root, script, ...args) {
  const r = spawnSync(process.execPath, [path.join(desk, script), ...args], {
    encoding: 'utf8', timeout: 30000,
    env: { ...process.env, TEMP: root, TMP: root, TMPDIR: root }
  })
  assert.ifError(r.error)
  assert.equal(r.status, 0, script + ' 退出码 ' + r.status + '\n' + r.stdout + r.stderr)
  return r.stdout.trim()
}

test('书桌安装输出可以直接用作路径，后端子目录内容完整', t => {
  const root = temp(t)
  const target = run(root, 'install-candidate.mjs', root)
  assert.equal(target, path.join(root, 'plugins', 'front-desk-wiring-fixture'))
  const file = 'backend/core/vault.mjs'
  assert.deepEqual(fs.readFileSync(path.join(target, file)), fs.readFileSync(path.join(desk, file)))
})

test('隔离宿主准备 src、bundled 和插件后才加载内核', t => {
  const root = temp(t)
  const source = path.join(root, '宿主 副本')
  const dest = path.join(root, '运行 目录')
  fs.mkdirSync(path.join(source, 'src/kernel'), { recursive: true })
  fs.mkdirSync(path.join(source, 'bundled'), { recursive: true })
  fs.writeFileSync(path.join(source, 'package.json'), '{"type":"module"}')
  fs.writeFileSync(path.join(source, 'bundled/灯塔.txt'), '蓝色')
  // 到内核加载为止，不需要真实宿主。
  for (const name of ['plugin-loader', 'scheduler', 'tools', 'capability', 'permissions', 'storage', 'log', 'sessions', 'usage-days']) {
    fs.writeFileSync(path.join(source, 'src/kernel', name + '.js'), 'process.exit(0)')
  }
  run(root, 'host-runner.mjs', '--root', dest, '--host-app', source)
  assert.equal(fs.readFileSync(path.join(dest, 'host-app/bundled/灯塔.txt'), 'utf8'), '蓝色')
  assert.ok(fs.existsSync(path.join(dest, 'profile/plugins/front-desk-wiring-fixture/backend/core/vault.mjs')))
})
