#!/usr/bin/env node
// 把迁移回滚时挪开的 *.rolled-back-* 里、现用文件没有的经历、后记、想起接回来。默认只看，--apply 才写。
// 只把原样的行接到现用文件末尾，挪开的文件不动；撤回过的不接。可以重复跑，接过的不再接。
import fs from 'node:fs'
import path from 'node:path'
import { withWriteLock } from '../packages/core/lib/file-lock.js'
import { parseFlags } from '../packages/core/lib/ops/flags.js'
import { isMainModule } from './lib/is-main.mjs'
import { replaceIf, leftovers } from './lib/replace-file.mjs'
import { onlyInMoved, describe, FILES } from './lib/rolled-back.mjs'

export function recover({ dataDir, apply = false }) {
  if (!dataDir) throw new Error('需要 dataDir')
  const dir = path.join(dataDir, 'plugin-data', 'biomimetic-memory')
  if (!fs.existsSync(dir)) throw new Error('没有这个记忆目录：' + dir + '（no such memory directory）')
  const run = () => {
    const found = onlyInMoved(dir)
    const waiting = found.recalls.filter((x) => x.waits).length
    const ready = { ...found, recalls: found.recalls.filter((x) => !x.waits) }
    const { count, files } = describe(ready)
    const swaps = []
    if (apply) {
      // 经历先接：后记、想起要挂在它上面
      for (const [kind, name] of Object.entries(FILES)) {
        if (!ready[kind].length) continue
        const file = path.join(dir, name)
        const now = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0)
        const more = (now.length && now[now.length - 1] !== 10 ? '\n' : '') + ready[kind].map((x) => x.line).join('\n') + '\n'
        const swapped = replaceIf(file, now, Buffer.concat([now, Buffer.from(more)]))
        if (!swapped.ok) throw Object.assign(new Error(name + ' 正在被别的程序写，这一份没有接。停掉写入再跑一次，接过的不会再接。（the data changed; stop other writers and run this again）'), { code: 'CONCURRENT_WRITE' })
        swaps.push(swapped)
      }
    }
    return {
      ok: true, dryRun: !apply, ...count, files,
      ...(waiting ? { recallsWaiting: waiting, note: '还有 ' + waiting + ' 条想起要等一等：那几条经历行里还留着想起次数。先跑 node tools/migrate-recall-events.mjs --data <数据根目录> --apply，再跑一次这条命令。（' + waiting + ' recall(s) must wait: run migrate-recall-events with --apply first, then run this again）' } : {}),
      ...leftovers(...swaps)
    }
  }
  return apply ? withWriteLock(dir, run) : run()
}

if (isMainModule(import.meta.url)) {
  let args = null
  try {
    args = parseFlags(process.argv.slice(2), { values: ['data'], switches: ['apply', 'dry-run'] })
    if (args.apply && args['dry-run']) throw new Error('Use either --apply or --dry-run（--apply 和 --dry-run 只能写一个）')
    if (!args.help && !args.data) throw new Error('需要 --data <数据根目录>（--data <data-root> is required）')
  } catch (e) {
    console.error(e.message)
    process.exit(2)
  }
  if (args.help) {
    console.log('用法：node tools/recover-rolled-back.mjs --data <数据根目录> [--apply]\n把迁移回滚时挪开的 *.rolled-back-* 里、现用文件没有的经历、后记、想起接回来。默认只数不写，--apply 才写；先停掉所有在写这个目录的程序。\n\nUsage: node tools/recover-rolled-back.mjs --data <data-root> [--apply]\nBrings back experiences, later notes and recalls that exist only in the files a migration rollback moved aside. It only counts them unless you add --apply. Stop every program that writes to the directory first.')
    process.exit(0)
  }
  try {
    console.log(JSON.stringify(recover({ dataDir: path.resolve(args.data), apply: Boolean(args.apply) }), null, 2))
  } catch (e) {
    console.error(String(e && e.message ? e.message : e))
    process.exitCode = 1
  }
}
