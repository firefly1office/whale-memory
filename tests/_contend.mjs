import { spawn } from 'node:child_process'
import { once } from 'node:events'
import path from 'node:path'
import fs from 'node:fs'
import { tmpDir, safeRemove } from './_safety.mjs'

export function waitFor(file) {
  const deadline = performance.now() + 10000
  const buf = new Int32Array(new SharedArrayBuffer(4))
  while (!fs.existsSync(file)) {
    if (performance.now() > deadline) throw new Error('没有等到子进程信号')
    Atomics.wait(buf, 0, 0, 2)
  }
}

export function arena(t) {
  const root = tmpDir('then-contend-')
  const children = []
  t.after(async () => {
    for (const child of children) {
      if (child.exitCode === null && child.signalCode === null) {
        child.kill('SIGKILL')
        await once(child, 'exit')
      }
    }
    safeRemove(root)
  })
  const start = (code, ...args) => {
    const child = spawn(process.execPath, ['--input-type=module', '-e', code, ...args], {
      cwd: path.resolve(import.meta.dirname, '..'),
      stdio: ['ignore', 'ignore', 'inherit']
    })
    children.push(child)
    return child
  }
  return { root, start }
}
