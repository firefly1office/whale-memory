// 一键备份：把她整个记忆目录打成一个带 manifest 与 SHA-256 的备份包，打完立刻自检
// 实现在包里（whale-memory-core/ops/backup）；仓库里的 tools/backup.mjs 是薄包装。
// 用法：whale-memory backup --data <数据根目录> --out <备份目录> [--keep 7]
//       node tools/backup.mjs --data <数据根目录> --out <备份目录> [--keep 7]
//   - 数据根目录 = 下面有 plugin-data/ 的那一层
//   - 备份目录不能放在数据根里面（否则备份会被当成她的数据一起导出、一起 purge）
//   - --keep N：只保留最近 N 份；只会清理本工具自己建的 memory-backup-* 目录，别的东西一律不碰
//   - --keep 0：一份都不删，全部留着（"万一她哪天想翻翻"）。磁盘会一直涨，自己留意空间
//   - 经历主文件不见了（或者是空的）、事件文件还指着经历时：备份照打，回执带 warning，这一轮不轮换（旧的里面可能有最后一份好的）
// 不改记忆目录里的数据内容（有 memory.sqlite 时，SQLite 打开库读一遍、关库可能合并 -wal、按回滚日志恢复，内容不变）
import fs from 'node:fs'
import path from 'node:path'
import * as archive from '../archive.js'
import { eventsWithoutRecords } from './inventory.js'
import { parseFlags } from './flags.js'
import { RECORDS_FILE } from '../sqlite-store.js'

const PREFIX = 'memory-backup-'
// 这里生成的名字：PREFIX + new Date().toISOString() 把 : 和 . 换成 -，例如 memory-backup-2026-12-07T15-24-21-561Z
const OURS = /^memory-backup-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z$/

export function backup({ data, out, keep = 7 }) {
  if (!data) throw new Error('需要 --data <数据根目录>（下面有 plugin-data/ 的那一层）')
  if (!out) throw new Error('需要 --out <备份目录>')
  if (!Number.isInteger(keep) || keep < 0 || keep > 365) throw new Error('--keep 要是 0 到 365 之间的整数（0 = 全部留着，不删）')
  const root = path.resolve(data)
  const memDir = path.join(root, 'plugin-data', 'biomimetic-memory')
  const outDir = path.resolve(out)
  if (archive.inside(outDir, root)) throw new Error('备份目录不能放在数据根里面：' + outDir)
  if (archive.inside(root, outDir)) throw new Error('数据根不能在备份目录里面：' + root)
  if (!fs.existsSync(memDir)) throw new Error('没有找到记忆目录：' + memDir)

  fs.mkdirSync(outDir, { recursive: true })
  const name = PREFIX + new Date().toISOString().replace(/[:.]/g, '-')
  const made = archive.exportArchive(memDir, outDir, { name })
  archive.verifyArchive(made.dir) // 打完就校验一遍：写盘出错的话现在就知道

  // 轮换：只碰名字一个字不差是这里生成的格式（memory-backup-<ISO 时间>）、而且整包校验通过（包括「包里没有清单外的文件」）的目录。
  // 你手工起的别的名字、往备份目录里放了自己东西的，都不会被删；但你手工起成一模一样格式的名字，没法和这里建的区分开，会被一起轮换。
  // 刚打的这一份永远留着（哪怕目录里有个时间更晚的同格式目录）；再按名字（即时间）从新到旧留 keep - 1 份，其余删掉。
  const madeName = path.basename(made.dir)
  const ours = fs.readdirSync(outDir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.isSymbolicLink() && OURS.test(e.name) && e.name !== madeName)
    .map((e) => e.name)
    .filter((n) => {
      try { return archive.verifyArchive(path.join(outDir, n)).format === archive.FORMAT } catch { return false }
    })
    .sort()
    .reverse()
  // 看刚打好的这一份，不看原目录：判断的就是要留下来的东西
  const orphaned = eventsWithoutRecords(made.dir, { storeDir: memDir })
  const keepAll = keep === 0 || orphaned.length > 0
  const others = keepAll ? ours : ours.slice(0, Math.max(0, keep - 1))
  const removed = []
  for (const n of keepAll ? [] : ours.slice(Math.max(0, keep - 1))) {
    fs.rmSync(path.join(outDir, n), { recursive: true, force: true })
    removed.push(n)
  }
  const warning = orphaned.length
    ? '这一份里经历主文件 ' + RECORDS_FILE + (fs.existsSync(path.join(made.dir, RECORDS_FILE)) ? ' 是空的' : ' 不见了') + '，事件文件却还指着经历（' + orphaned.join('、') + '）：主文件多半丢了（要是它是个链接，链接指向的内容本来就不打包）。这一轮没有删任何旧备份；先停掉写入，再从更早的备份里把它找回来。（' + RECORDS_FILE + ' is missing or empty while event files still point to experiences; this backup holds no experiences and no older backup was removed）'
    : ''
  return { ok: true, dir: made.dir, files: made.files, bytes: made.bytes, counts: made.counts, kept: [madeName, ...others], removed, ...(warning ? { warning } : {}) }
}

/**
 * 命令行入口：解析参数、打印 JSON；失败时 process.exitCode = 1（成功不动它）。返回退出码。
 * argv 是去掉 node 与脚本路径之后的参数（process.argv.slice(2)）。--help 只打印用法，不备份、不轮换。
 */
export function main(argv) {
  try {
    const args = parseFlags(argv, { values: ['data', 'out', 'keep'], switches: ['json'] })   // 输出本来就是 JSON，写不写 --json 都一样
    if (args.help) {
      console.log('用法：whale-memory backup --data <数据根目录> --out <备份目录> [--keep 7]\n每次都会真打一份；超过 --keep 份的旧备份会删掉，--keep 0 一份都不删。')
      return 0
    }
    console.log(JSON.stringify(backup({ data: args.data || process.env.WHALE_DATA_DIR || '', out: args.out, keep: Number(args.keep ?? 7) }), null, 2))
    return 0
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }, null, 2))
    process.exitCode = 1
    return 1
  }
}
