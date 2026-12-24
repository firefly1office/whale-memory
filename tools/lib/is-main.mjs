// 这个模块是不是 node 直接运行的那一个（不是被别处 import 的）。
// 两边都解成真实路径再比：Node 会把 import.meta.url 里的符号链接、Windows 目录联接解开，argv[1] 不解，
// 直接比字符串的话，仓库路径里有一段链接就永远不相等，主程序不跑，退出码还是 0。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

/** 用法：if (isMainModule(import.meta.url)) main(process.argv.slice(2)) */
export function isMainModule(moduleUrl) {
  // argv[1] 可能是一个开关或不存在的路径（被别的宿主 import 时）：判断不了就当不是直接运行
  try { return Boolean(process.argv[1]) && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(moduleUrl)) } catch { return false }
}
