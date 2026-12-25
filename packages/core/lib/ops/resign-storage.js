// 无损重签：复制、恢复过的 memory.sqlite 文件身份变了，读的时候报 STORAGE_STALE。库里和 JSONL 逐行一致，
// 就只更新库里登记的文件身份（sources），记录和事件一个字节不改，不用重新迁移。
// 实现在包里（whale-memory-core/ops/resign-storage）；仓库里的 tools/resign-storage.mjs 是薄包装。
// 用法：whale-memory resign-storage <记忆目录> [--write]
//       node tools/resign-storage.mjs <记忆目录> [--write]
//   - 先停掉所有在用这个目录的程序
//   - 不加 --write 只核对，加了才重签；对不上就拒绝，库保持原样
// 退出码：0 一致（加了 --write 就是已经重签好）；1 没做成，原因写 stderr；2 用法不对，什么都没做
import fs from 'node:fs'
import path from 'node:path'
import { parseFlags } from './flags.js'
import { classifyRow } from '../identity.js'
import { openDatabase, readRecords, readEvents, readSnapshot, writeSources, sourceVersions, KIND_NAMES, DB_FILE } from '../sqlite-store.js'
import { withWriteLock } from '../file-lock.js'
import * as laterEvents from '../later-events.js'
import * as sealEvents from '../seal-events.js'
import * as recallEvents from '../recall-events.js'
import * as unfinishedEvents from '../unfinished-events.js'
import * as linkEvents from '../link-events.js'
import * as chapterEvents from '../chapter-events.js'

const readers = { later: laterEvents, seal: sealEvents, recall: recallEvents, unfinished: unfinishedEvents, link: linkEvents, chapter: chapterEvents }

// 审23-阻断3：两侧（JSONL 与库）都必须零坏行，才允许逐行比较。
// 以前只看库那一侧的 bad：JSONL 多出坏行时被跳过，剩下的行和库一样，就会把库签成新鲜，随后 file 拒读、sqlite 照常返回。
function same(label, english, file, store) {
  const refuse = (why, reason) => new Error(label + why + '，不能重签（not re-signed: ' + english + ', ' + reason + '）')
  if (file.bad) throw Object.assign(refuse('：JSONL 有 ' + file.bad + ' 行坏行', file.bad + ' bad line(s) in JSONL'), { code: 'RESIGN_BAD_LINES' })
  if (store.bad) throw Object.assign(refuse('：库里有 ' + store.bad + ' 行坏行', store.bad + ' bad row(s) in the database'), { code: 'RESIGN_BAD_LINES' })
  if (file.rows.length !== store.rows.length) throw refuse(' 条数不一致', 'JSONL and the database hold different numbers of rows')
  for (let i = 0; i < file.rows.length; i += 1) {
    if (JSON.stringify(file.rows[i]) !== JSON.stringify(store.rows[i])) throw refuse(' 第 ' + (i + 1) + ' 行不一致', 'row ' + (i + 1) + ' differs')
  }
}

// 经历文件按行读：解析不了、或不是合格经历行的都算坏行（和库里 readRecords 的判据 classifyRow 对齐，想象抽屉的行也算坏）
function readFileRecords(dir) {
  let raw = ''
  try { raw = fs.readFileSync(path.join(dir, 'self-experience.jsonl'), 'utf8') } catch (error) {
    if (error?.code === 'ENOENT') return { rows: [], bad: 0 }
    throw error
  }
  const rows = []
  let bad = 0
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line)
      if (classifyRow(row).ok) rows.push(row)
      else bad += 1
    } catch { bad += 1 }
  }
  return { rows, bad }
}

function compare(db, dir, suffix = '') {
  same('经历' + suffix, 'experiences', readFileRecords(dir), readRecords(db))
  for (const kind of KIND_NAMES) {
    const got = readers[kind].readAll(dir, { includeSealed: true, reason: 'resign-storage' })
    same(kind + ' 事件' + suffix, kind + ' events', got, readEvents(db, kind))
  }
}

// 副本是一整份库，里面有全部正文，撤回也碰不到它：重签成功、新库核过能打开，就删掉；没做成才留着，并说清楚在哪。
function keptCopy(backup) {
  const name = path.basename(backup)
  return '重签前的库副本留在记忆目录里：' + name + '（里面有完整正文，撤回管不到它；查清楚以后手动删掉）。（a copy of the database holding full text was kept: ' + name + '）'
}

export async function resignStorage(dir, { write = false } = {}) {
  const db = openDatabase(dir, { readOnly: true })
  if (!db) throw new Error('没有 memory.sqlite，不能重签（no memory.sqlite in this directory）')
  const backup = path.join(dir, '.' + DB_FILE + '.resign-backup-' + new Date().toISOString().replace(/[:.]/g, '-') + '-' + process.pid)
  try {
    try {
      compare(db, dir)
      if (!write) return { ok: true, write: false }
      // 先打一份一致的数据库备份，再只更新 sources；记录和事件一个字节不改。
      db.prepare('VACUUM INTO ?').run(backup)
    } finally {
      try { db.close() } catch { }
    }
    return withWriteLock(dir, () => {
      const target = openDatabase(dir, { readOnly: false })
      try {
        target.exec('BEGIN IMMEDIATE')
        try {
          // VACUUM 与拿锁之间也不能放过变化：在写事务里再逐行核一次。
          compare(target, dir, '（重签前复核）')
          writeSources(target, sourceVersions(dir))
          target.exec('COMMIT')
        } catch (error) {
          try { target.exec('ROLLBACK') } catch { }
          throw error
        }
      } finally {
        try { target.close() } catch { }
      }
      // 和正常读取一样重新打开读一遍（含新鲜度），读得通才删副本
      readSnapshot(dir)
      try { fs.rmSync(backup) } catch (error) {
        return { ok: true, write: true, backup, note: '重签成功，但副本没删掉（' + String(error?.code || 'ERROR') + '）。' + keptCopy(backup) }
      }
      return { ok: true, write: true }
    })
  } catch (error) {
    if (fs.existsSync(backup)) error.message = String(error.message) + '；' + keptCopy(backup)
    throw error
  }
}

const USAGE = `用法：whale-memory resign-storage <记忆目录> [--write]
      在仓库里也可以：node tools/resign-storage.mjs <记忆目录> [--write]
用 sqlite 后端的，搬家、恢复备份以后读库报 STORAGE_STALE 时用它，不必重新迁移。先停掉所有在用这个目录的程序。
<记忆目录> 是 memory.sqlite 和 self-experience.jsonl 所在的那一层。不加 --write 只核对，什么都不改；库里和 JSONL 逐行一致，加了 --write 才重签。
退出码：0 一致（加了 --write 就是已经重签好）；1 没做成，看报错；2 用法不对，什么都没做。

Usage: whale-memory resign-storage <memory-dir> [--write]
For the sqlite backend: use it when a copied or restored database reports STORAGE_STALE. Stop every program that uses the directory first.
Without --write it only compares the database with the JSONL files. With --write it re-signs the database if they match row by row.
Exit codes: 0 they match (and with --write, the database is re-signed); 1 not done, see the message; 2 wrong usage, nothing was done.`

async function run(argv) {
  const isFlag = (arg) => arg.startsWith('--') || arg === '-h'
  const [dir = '', ...more] = argv.filter((arg) => !isFlag(arg))
  let args
  try {
    args = parseFlags(argv.filter(isFlag), { switches: ['write'] })
    if (!args.help && more.length) throw new Error('One directory only; nothing was done. Quote a path that contains spaces. Extra: ' + more.join(' ') + '（只能给一个目录，什么都没做；路径里有空格的，用引号括起来。多出来的：' + more.join(' ') + '）')
  } catch (error) {
    console.error(error.message)
    return 2
  }
  if (args.help) {
    console.log(USAGE)
    return 0
  }
  if (!dir.trim()) {
    console.error(USAGE)
    return 2
  }
  try {
    console.log(JSON.stringify(await resignStorage(dir, { write: Boolean(args.write) })))
    return 0
  } catch (error) {
    console.error(String(error?.message || error))
    return 1
  }
}

/** 命令行入口：成功打印一行 JSON，没做成把原因写到 stderr；设置 process.exitCode 并返回它。 */
export async function main(argv) {
  process.exitCode = await run(argv)
  return process.exitCode
}
