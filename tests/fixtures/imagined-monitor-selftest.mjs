// 测试用（tests/imagined-isolation.test.mjs 的监视器自检）：在装了打开监视的进程里，用每一种读法各读一次抽屉，
// 每种读法一个阶段名。测试断言每个阶段都记到了——证明这些钩子真的装上了，不只是 readFileSync 那一个。
//   node --import <监视器 URL> imagined-monitor-selftest.mjs <抽屉文件> <可写的临时目录>
import fs from 'node:fs'
import path from 'node:path'

const [file, scratch] = process.argv.slice(2)
const step = async (name, fn) => { globalThis.__whaleOpenPhase = 'self:' + name; await fn() }

await step('readFileSync', () => fs.readFileSync(file))
await step('openSync', () => fs.closeSync(fs.openSync(file, 'r')))
// 换大小写读：Windows、macOS 的盘默认不分大小写，读到的就是抽屉本身；分大小写的盘（比如 Linux）上那是另一个、
// 并不存在的文件，读不到不算错——监视器在真正打开之前就按文件名（不分大小写）记下了这一次。
await step('upperCase', () => {
  try {
    fs.readFileSync(path.join(path.dirname(file), path.basename(file).toUpperCase()))
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
  }
})
await step('promises.readFile', () => fs.promises.readFile(file))
await step('promises.open', async () => (await fs.promises.open(file, 'r')).close())
await step('createReadStream', () => new Promise((resolve, reject) => fs.createReadStream(file).on('end', resolve).on('error', reject).resume()))
if (typeof fs.openAsBlob === 'function') await step('openAsBlob', async () => (await fs.openAsBlob(file)).arrayBuffer())
await step('copyFileSync', () => fs.copyFileSync(file, path.join(scratch, 'copy-1.bin')))
await step('promises.copyFile', () => fs.promises.copyFile(file, path.join(scratch, 'copy-2.bin')))
await step('cpSync', () => fs.cpSync(file, path.join(scratch, 'copy-3.bin')))
globalThis.__whaleOpenPhase = 'done'
process.stdout.write(JSON.stringify({ openAsBlob: typeof fs.openAsBlob === 'function' }) + '\n')
