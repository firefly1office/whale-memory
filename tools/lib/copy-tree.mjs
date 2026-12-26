import fs from 'node:fs'
import path from 'node:path'

// 只用于工具和测试的临时副本。Windows Node 22 的递归复制可能写错非 ASCII 路径，甚至直接退出。
// 允许目标已有空目录，文件不覆盖，链接只复制链接本身（如 npm 的 .bin）。
export function copyTree(from, to, filter = () => true) {
  const relative = path.relative(from, to)
  if (!relative || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))) {
    throw Error('不能把目录复制到自身：' + from)
  }

  function copy(src, dest) {
    if (!filter(src)) return
    const stat = fs.lstatSync(src)
    if (stat.isDirectory()) {
      fs.mkdirSync(dest, { recursive: true })
      for (const name of fs.readdirSync(src)) copy(path.join(src, name), path.join(dest, name))
    } else if (stat.isFile()) {
      fs.copyFileSync(src, dest, fs.constants.COPYFILE_EXCL)
    } else if (stat.isSymbolicLink()) {
      fs.symlinkSync(fs.readlinkSync(src), dest)
    } else throw Error('无法复制特殊文件：' + src)
  }

  fs.mkdirSync(path.dirname(to), { recursive: true })
  copy(from, to)
}
