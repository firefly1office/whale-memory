// 旧包名留的一层壳，由 tools/old-packages.mjs 生成。东西都在 then-later 里。
// then-later 的 exports 里没有登记 bin 下的文件：先找到它装在哪儿，再按路径引
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const library = pathToFileURL(createRequire(import.meta.url).resolve('then-later'))
export const load = (file) => import(new URL(file, library).href)

/** 这个文件是不是 node 直接跑的那一个（不是被别处 import 的） */
export function isMainModule(moduleUrl) {
  // argv[1] 可能是一个开关或不存在的路径（被别的宿主 import 时）：判断不了就当不是直接运行
  try { return Boolean(process.argv[1]) && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(moduleUrl)) } catch { return false }
}
