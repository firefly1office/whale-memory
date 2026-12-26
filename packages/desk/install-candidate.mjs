import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
export const PLUGIN_ID = 'front-desk-wiring-fixture'

const topFiles = ['plugin.json', 'index.mjs', 'interactive-host.mjs', 'interactive-child.mjs']

// 书桌独立发包。Windows 的 Node 22 递归复制非 ASCII 路径时可能崩溃，也可能写到乱码目录。
// 只往全新的目录逐项复制，遇到链接不递归进入链接目标。
export function copyDirectory(source, target) {
  const relative = path.relative(source, target)
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
    throw Error('cannot copy a directory into itself: ' + source)
  }
  fs.mkdirSync(target)
  for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
    const from = path.join(source, entry.name)
    const to = path.join(target, entry.name)
    if (entry.isDirectory()) copyDirectory(from, to)
    else if (entry.isFile()) fs.copyFileSync(from, to)
    else if (entry.isSymbolicLink()) fs.symlinkSync(fs.readlinkSync(from), to)
    else throw Error('unsupported file: ' + from)
  }
}

export function installCandidate(extensionRoot) {
  if (!path.isAbsolute(extensionRoot)) throw TypeError('absolute extension root required')
  const plugins = path.join(extensionRoot, 'plugins')
  const target = path.join(plugins, PLUGIN_ID)
  if (fs.existsSync(target)) throw Error('candidate target already exists')
  fs.mkdirSync(plugins, { recursive: true })
  fs.mkdirSync(target)
  for (const name of topFiles) fs.copyFileSync(path.join(here, name), path.join(target, name))
  copyDirectory(path.join(here, 'backend'), path.join(target, 'backend'))
  return target
}

// desk 独立发包，不能从仓库的 tools 目录导入入口判断。
const isMain = (() => {
  try { return fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
})()
if (isMain) {
  const root = process.argv[2]
  if (!root) throw Error('usage: node install-candidate.mjs <absolute-isolated-extension-root>')
  console.log(installCandidate(path.resolve(root)))
}
