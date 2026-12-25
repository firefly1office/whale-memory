#!/usr/bin/env node
// whale-memory：装了 then-later 就能用的统一入口，不用克隆仓库。
//
//   whale-memory <记忆命令> [参数]           write / recall / read / revise / seal / …：原样交给记忆 CLI（bin/memory-cli.mjs）
//   whale-memory doctor <记忆目录> [--json]   对一个记忆目录做八项体检（lib/ops/doctor.js），必须给目录
//   whale-memory selftest [--data <数据根>]   能力自检 = 记忆 CLI 自己的 doctor（临时目录里写读、导出导入）
//   whale-memory backup / restore-check …    备份与恢复演练（lib/ops/backup.js、lib/ops/restore-check.js）
//   whale-memory resign-storage <记忆目录>    复制、恢复过的 memory.sqlite 无损重签（lib/ops/resign-storage.js），加 --write 才写
//   whale-memory mcp …                       MCP stdio 服务，同 then-later-mcp
//   whale-memory serve …                     只转发给 bin/serve.mjs 的 main(argv)（另行提供；没有就退出码 2）
//   whale-memory demo                        一分钟演示，同 then-later-demo
//   whale-memory cli <参数…>                  原样交给记忆 CLI，什么都不判断
//
// 「两个 doctor」不含糊的规则：
//   - whale-memory 自己的子命令（见 COMMANDS）只认第一个参数；写在后面（比如 --data x doctor）直接退出码 2，不去猜；
//   - doctor 永远是「对某个记忆目录体检」，而且必须写出目录；记忆 CLI 的能力自检在这里叫 selftest（或 cli doctor）。
// 其余参数和输出不经过这里加工：记忆命令的 stdout / stderr / 退出码与 node adapters/cli/memory-cli.mjs 完全一样。
// 自己的用法错误（没给子命令、不认识的子命令、子命令位置不对、doctor 没给目录、serve 不在）退出码 2，说明写 stderr。
import { positionalArgs } from '../lib/entry-input.js'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const VERSION = (() => { try { return JSON.parse(fs.readFileSync(path.join(HERE, '..', 'package.json'), 'utf8')).version } catch { return '0.0.0' } })()

/** 记忆 CLI 的命令（doctor 除外：它在这里叫 selftest）。和 bin/memory-cli.mjs 的分支对齐，测试会核对。 */
export const MEMORY_COMMANDS = Object.freeze([
  'write', 'detail', 'recall', 'recall-dual', 'recall-local', 'memory-layers', 'read', 'changed', 'revise', 'unfinished', 'seal', 'unseal', 'recap', 'link',
  'chapter', 'book', 'unsaid', 'imagined', 'waking', 'memory', 'prompt', 'settings', 'export', 'import', 'purge'
])

const HELP = `whale-memory ${VERSION}：给 AI 角色用的自传体记忆（then / later，只追加）

用法：whale-memory <子命令> [参数]

记忆（原样交给记忆 CLI，输出 JSON；--data <数据根> 是下面有 plugin-data/ 的那一层，
不给就用 WHALE_DATA_DIR，再不给用 ./data）：
  write  detail  recall  recall-dual  recall-local  memory-layers  read  changed  revise
  unfinished  seal  unseal  recap  link
  chapter  book  unsaid  imagined  waking  memory  prompt  settings  export  import  purge
  例：whale-memory write --data ./data --text "读完灯塔那一章"
      whale-memory recall --data ./data --query 灯塔
  whale-memory cli --help 看每个命令的参数；不认识的开关会报错，不会悄悄忽略。

体检与运维：
  doctor <记忆目录> [--json]       对一个记忆目录做八项体检（不改数据）；记忆目录 = <数据根>/plugin-data/biomimetic-memory
  selftest [--data <数据根>]       能力自检：临时目录里写入→读回、导出→导入、抽屉不外露……（即记忆 CLI 的 doctor）
  backup --data <数据根> --out <备份目录> [--keep 7]
  restore-check --from <备份包目录> [--data <原数据根>]
  resign-storage <记忆目录> [--write]   用 sqlite 后端的，搬家、恢复备份后读库报 STORAGE_STALE 时用：逐行核对，加 --write 才重签

服务：
  mcp [--data <数据根>] [--http [主机:]端口] [--owner true] [--readonly true] [--profile compact|full]   MCP 服务（--help 看参数）
  serve …                                              本机 HTTP 服务：只听回环、必须带令牌（同 then-later-serve；--help 看参数）

其它：
  demo [--lang zh|en]   一分钟演示：写一条、改主意、翻回以前（只用临时目录，跑完就删）
  cli <参数…>       原样交给记忆 CLI，不做任何判断（whale-memory cli doctor 与 selftest 相同）
  --version, -v     打印版本
  --help, -h        打印这一页

两个 doctor：whale-memory doctor 只做「对某个记忆目录体检」，必须写出目录；
记忆 CLI 自带的能力自检在这里叫 selftest。whale-memory 自己的子命令必须写在第一个。`

const DOCTOR_USAGE = '用法：whale-memory doctor <memory-dir> [--json]\n'
  + '       whale-memory doctor --data=<memory-dir> [--json]\n'
  + '<memory-dir> 是记忆目录本身（self-experience.jsonl 所在那一层，通常是 <数据根>/plugin-data/biomimetic-memory）；\n'
  + '不针对某个目录的能力自检是 whale-memory selftest。'

const fail = (msg) => { process.stderr.write('whale-memory: ' + msg + '\n'); process.exitCode = 2 }

// 记忆 CLI 是「一 import 就执行」的脚本，直接读 process.argv；把参数摆成它自己被直接运行时的样子再 import。
// 一个进程只能跑一次（模块有缓存），统一入口本来就是一次一条命令。
async function runMemoryCli(args) {
  process.argv.splice(2, process.argv.length - 2, ...args)
  await import('./memory-cli.mjs')
}

// doctor 必须写出目录：不给目录时 tools/doctor.mjs 会退回 WHALE_DATA_DIR / 当前目录，
// 而这两个在记忆 CLI 里指的是数据根，不是记忆目录——拿错一层会被当成「全新目录」静默通过。
function namesDir(args) {
  return args.some((a, i) => a === '--help' || a === '-h' ||
    (a.startsWith('--data=') && a.slice(7).trim() !== '') ||
    (a === '--data' && String(args[i + 1] || '').trim() !== '') ||
    (!a.startsWith('--') && a.trim() !== '' && args[i - 1] !== '--data'))
}

// 演示也是「一 import 就执行」的脚本
async function runDemo(args) {
  process.argv.splice(2, process.argv.length - 2, ...args)
  await import('./demo.mjs')
}

async function runMcp(args) {
  const { main } = await import('./mcp.mjs')
  return main(args)
}

async function runServe(args) {
  // 只转发：HTTP 服务的实现不在这个文件里
  if (!fs.existsSync(path.join(HERE, 'serve.mjs'))) {
    return fail('serve 需要 bin/serve.mjs，这个安装里没有（' + path.join(HERE, 'serve.mjs') + '）。MCP 服务用 whale-memory mcp。')
  }
  const mod = await import('./serve.mjs')
  if (typeof mod.main !== 'function') return fail('bin/serve.mjs 没有导出 main(argv)')
  await mod.main(args)
}

/** whale-memory 自己的子命令；只认第一个参数 */
export const COMMANDS = Object.freeze({
  doctor: async (args) => {
    if (!namesDir(args)) return fail('doctor 要写出记忆目录：whale-memory doctor <memory-dir> [--json]（不针对目录的能力自检用 whale-memory selftest）')
    const { main } = await import('../lib/ops/doctor.js')
    main(args, { usage: DOCTOR_USAGE })
  },
  selftest: (args) => runMemoryCli(['doctor', ...args]),
  backup: async (args) => { (await import('../lib/ops/backup.js')).main(args) },
  'restore-check': async (args) => { (await import('../lib/ops/restore-check.js')).main(args) },
  'resign-storage': async (args) => { await (await import('../lib/ops/resign-storage.js')).main(args) },
  mcp: runMcp,
  serve: runServe,
  demo: runDemo,
  cli: (args) => runMemoryCli(args)
})

/** 统一入口：argv 是去掉 node 与脚本路径之后的参数。退出码写在 process.exitCode（记忆命令出错时由记忆 CLI 自己退出）。 */
export async function main(argv) {
  const head = argv[0]
  if (head === undefined || head === '--help' || head === '-h' || head === 'help') { console.log(HELP); return }
  if (head === '--version' || head === '-v') { console.log(VERSION); return }
  if (Object.hasOwn(COMMANDS, head)) return COMMANDS[head](argv.slice(1))

  const cmd = positionalArgs(argv)[0]
  if (cmd === undefined) {
    if (argv.includes('--help')) { console.log(HELP); return }
    if (argv.includes('--version')) { console.log(VERSION); return }
    return fail('缺少子命令（看 whale-memory --help）')
  }
  if (Object.hasOwn(COMMANDS, cmd)) {
    return fail('子命令 ' + cmd + ' 要写在第一个：whale-memory ' + cmd + ' …' + (cmd === 'doctor' ? '（对记忆目录体检：whale-memory doctor <memory-dir>；能力自检：whale-memory selftest --data <数据根>）' : ''))
  }
  if (!MEMORY_COMMANDS.includes(cmd)) return fail('不认识的子命令：' + cmd + '（看 whale-memory --help；想原样交给记忆 CLI 用 whale-memory cli …）')
  return runMemoryCli(argv)
}

const isMain = (() => {
  try { return Boolean(process.argv[1]) && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
})()
if (isMain) {
  try {
    await main(process.argv.slice(2))
  } catch (e) {
    process.stderr.write('whale-memory: ' + String(e && e.message ? e.message : e) + '\n')
    process.exitCode = 1
  }
}
