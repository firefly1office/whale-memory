// 一键备份：把她整个记忆目录打成一个带 manifest 与 SHA-256 的备份包，打完立刻自检
// 实现在包里（then-later/ops/backup）；仓库里的 tools/backup.mjs 是薄包装。
// 用法：then-later backup --data <数据根目录> --out <备份目录> [--keep 7]
//       node tools/backup.mjs --data <数据根目录> --out <备份目录> [--keep 7]
//   - 数据根目录 = 下面有 plugin-data/ 的那一层
//   - 备份目录不能放在数据根里面（否则备份会被当成她的数据一起导出、一起 purge）
//   - --keep N：只保留最近 N 份；只会清理本工具自己建的 memory-backup-* 目录，别的东西一律不碰
//   - --keep 0：一份都不删，全部留着（"万一她哪天想翻翻"）。磁盘会一直涨，自己留意空间
//   - 轮换只删「新的这份顶得上」的旧备份：旧的里面每一条经历，新的里要么正文相同，要么有撤回记录。
//     缺了哪条、封存对不上，或者读不出来核不了，那一份就留着，回执带 warning（主文件可能丢过，旧的里面可能有最后一份好的）
//   - 打完再逐行看一遍：有打包之前就坏了的地方、文件末尾断了半行，照样算打好了，但说出是哪个文件、第几行，这一轮一份旧的都不删
// 不改记忆目录里的数据内容（有 memory.sqlite 时，SQLite 打开库读一遍、关库可能合并 -wal、按回滚日志恢复，内容不变）
import fs from 'node:fs'
import path from 'node:path'
import * as archive from '../archive.js'
import * as tombstones from '../tombstones.js'
import { buildIdentityTable, classifyRow, sealState } from '../identity.js'
import { internals as expInternals } from '../self-experience.js'
import * as sealEvents from '../seal-events.js'
import { assertSealStorage, clearSealStorageCache } from '../seal-storage.js'
import { readLines } from '../jsonl-stream.js'
import { lineHash, ownersOf, withdrawnCurs } from '../withdrawal-plan.js'
import { damageIn, readableInPlace } from './damage.js'
import { eventsWithoutRecords } from './inventory.js'
import { parseFlags } from './flags.js'
import { envDataDir } from '../env.js'
import { RECORDS_FILE, DB_FILE, EVENT_KINDS, STORE_EVENT_OWNERS, openDatabase } from '../sqlite-store.js'

const PREFIX = 'memory-backup-'
// 这里生成的名字：PREFIX + new Date().toISOString() 把 : 和 . 换成 -，例如 memory-backup-2026-12-07T15-24-21-561Z
const OURS = /^memory-backup-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z$/

// 有没有这个文件：只有「确实没有」才算没有，读不出来就抛
function present(file) {
  try { fs.statSync(file); return true } catch (error) {
    if (error?.code === 'ENOENT') return false
    throw error
  }
}

// 坏字节替换成 � 以后也可能是合法正文，轮换前必须从原始字节核对。
function experienceIds(dir, records) {
  const ids = new Map()
  const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
  const add = (json, key) => {
    const row = classifyRow(JSON.parse(json))
    if (!row.ok || (key !== undefined && key !== row.cur)) throw new Error('经历行不合格（invalid experience row）')
    // 后记和想起次数会变，原先写下的 then 不变。文件和库里同一条的正文也得一致。
    const then = row.v1 ? row.row.then : expInternals.normalize(row.row, row).then
    const hash = records && archive.sha256(JSON.stringify(then))
    if (ids.has(row.cur) && (key === undefined || ids.get(row.cur) !== hash)) {
      throw new Error('经历重复或正文不一致（duplicate or conflicting experience）')
    }
    ids.set(row.cur, hash)
    if (records) records.push({ ...row, row: undefined, line: lineHash(json) })
  }
  const file = path.join(dir, RECORDS_FILE)
  if (present(file)) {
    const fd = fs.openSync(file, 'r')
    try { for (const line of readLines(fd, decoder)) if (line.text.trim()) add(line.text) } finally { fs.closeSync(fd) }
  }
  const dbFile = path.join(dir, DB_FILE)
  if (!present(dbFile)) return ids
  if (!readableInPlace(dbFile)) throw new Error('无法就地核对库快照（cannot check this database snapshot in place）')
  const db = openDatabase(dir, { readOnly: true })
  try {
    const rows = db.prepare('SELECT id, typeof(json) AS type, CAST(json AS BLOB) AS bytes FROM records').all()
    for (const row of rows) {
      if (row.type !== 'text') throw new Error('经历不是文本（experience is not text）')
      add(decoder.decode(row.bytes), row.id)
    }
    return ids
  } finally { db.close() }
}

// 撤回一条，它的后记、想起和连着它的关联跟着一起删，新包里没有不算缺。旧包里的一个 id 指着谁，照旧包自己的归属认（旧 id 后来可能换了主人）；
// 那一条的原文还得对得上撤回时记下的哈希。认不准的当作没撤回，旧包就留着
function erasedSince(now, old) {
  const table = buildIdentityTable([...new Map(old.records.map((row) => [row.cur, row])).values()], old.marks)
  const erased = new Set(old.records.filter(({ cur, line }) => now.marks.some((t) => t.hash === line && withdrawnCurs([t]).has(cur))).map(({ cur }) => cur))
  return (id) => erased.has(table.resolve(id).cur)
}

// 同一毫秒的两次想起可能逐字相同。双写的两份算一次，各自重复的行都要数。
// skip(id)：这个 id 名下的不数
function eventCounts(dir, skip = () => false) {
  const counts = new Map()
  const decoder = new TextDecoder('utf-8', { fatal: true })
  const add = (map, kind, text) => {
    // 损坏的行不是有效事件，修好新库后仍要能轮换掉坏包。
    let row
    try { row = JSON.parse(text) } catch { return }
    if (!EVENT_KINDS[kind].valid(row)) return
    if (ownersOf(row, STORE_EVENT_OWNERS[kind] || []).some(skip)) return
    const key = archive.sha256(kind + '\n' + JSON.stringify(row))
    map.set(key, (map.get(key) || 0) + 1)
  }
  const kinds = ['later', 'recall', 'link', 'chapter']
  for (const kind of kinds) {
    const file = path.join(dir, EVENT_KINDS[kind].file)
    if (!present(file)) continue
    const fd = fs.openSync(file, 'r')
    try { for (const line of readLines(fd, decoder)) if (line.text.trim()) add(counts, kind, line.text) } finally { fs.closeSync(fd) }
  }
  // covered 已经确认这份快照可以就地只读。
  if (present(path.join(dir, DB_FILE))) {
    const db = openDatabase(dir, { readOnly: true })
    try {
      const query = db.prepare('SELECT CAST(json AS BLOB) AS bytes FROM events WHERE kind = ?')
      for (const kind of kinds) {
        const store = new Map()
        for (const row of (query.iterate ? query.iterate(kind) : query.all(kind))) add(store, kind, decoder.decode(row.bytes))
        for (const [key, n] of store) if ((counts.get(key) || 0) < n) counts.set(key, n)
      }
    } finally { db.close() }
  }
  return counts
}

function sealsOf(dir, records, marks) {
  try {
    const checked = assertSealStorage(dir)
    const log = checked.present ? { rows: checked.jsonl, bad: checked.bad } : sealEvents.readAll(dir)
    const actions = sealEvents.lastActions(log, { strict: true })
    const hidden = actions.size || records.some((row) => row.inline)
      ? sealState(buildIdentityTable(records, marks), actions).hidden
      : new Set()
    return { history: log.rows.map((row) => JSON.stringify(row)), actions, hidden }
  } catch { return null } finally { clearSealStorageCache(dir) }
}

function coversSeals(now, old) {
  if (!now.seals || !old.seals) return false
  const { history, hidden } = old.seals
  // 解封必须接在旧日志之后，不能把截断后露出来的上一次解封当成新决定。
  if (!history.every((line, i) => now.seals.history[i] === line)) return false
  for (const id of hidden) {
    if (now.withdrawn.has(id) || now.seals.hidden.has(id)) continue
    const last = now.seals.actions.get(id)
    if (last?.action !== 'unseal' || last.seq < history.length) return false
  }
  return true
}

function covered(dir, checkSeals = true) {
  try {
    const marks = tombstones.readAll(dir)
    if (marks.bad) return null
    const records = checkSeals ? [] : null
    const ids = experienceIds(dir, records)
    return { ids, records, marks: marks.rows, withdrawn: withdrawnCurs(marks.rows), seals: checkSeals ? sealsOf(dir, records, marks.rows) : null }
  } catch { return null }
}

// 看不完也不拦备份：说一句，这一轮不删旧的
function damageOf(dir) {
  try { return damageIn(dir) } catch (error) { return { places: '有文件读不出来（' + String(error?.code || 'ERROR') + '）', torn: [] } }
}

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
    .flatMap((e) => {
      try {
        return archive.verifyArchive(path.join(outDir, e.name)).format === archive.FORMAT ? [e.name] : []
      } catch { return [] }
    })
    .sort()
    .reverse()
  // 只看刚打好的这一份，不看原目录：判断的就是要留下来的东西，原目录这会儿可能又变了
  const expired = keep === 0 ? [] : ours.slice(Math.max(0, keep - 1))
  const now = covered(made.dir, expired.length > 0)
  const orphaned = eventsWithoutRecords(made.dir, { storeHas: !now || now.ids.size > 0 })
  // 打包之前就坏了的，校验和看不出来：用恢复演练那一套逐行看。备份照样算打好了；最后一份好的可能就在旧的里面，这一轮一份都不删
  const { places, torn } = damageOf(made.dir)
  const hold = Boolean(places || torn.length)
  let sealWarning = false
  let events, keptForEvents = 0
  const replaceable = (n) => {
    if (!now || orphaned.length) return false
    const old = covered(path.join(outDir, n))
    if (!old) return false
    if (!coversSeals(now, old)) {
      sealWarning = true
      return false
    }
    if (![...old.ids].every(([id, hash]) => now.ids.get(id) === hash || now.withdrawn.has(id))) return false
    try {
      events ??= eventCounts(made.dir)
      const before = eventCounts(path.join(outDir, n), erasedSince(now, old))
      let coveredAll = true
      for (const [key, count] of before) if ((events.get(key) || 0) < count) { coveredAll = false; break }
      if (coveredAll) return true
    } catch { /* 核不清的也留下 */ }
    keptForEvents++
    return false
  }
  const removed = hold ? [] : expired.filter(replaceable)
  for (const n of removed) fs.rmSync(path.join(outDir, n), { recursive: true, force: true })
  const others = ours.filter((n) => !removed.includes(n))
  const spared = expired.length - removed.length - keptForEvents
  let warning = orphaned.length
    ? '这一份里经历主文件 ' + RECORDS_FILE + (fs.existsSync(path.join(made.dir, RECORDS_FILE)) ? ' 是空的' : ' 不见了') + '，事件文件却还指着经历（' + orphaned.join('、') + '）：主文件多半丢了（要是它是个链接，链接指向的内容本来就不打包）。这一轮没有删任何旧备份；先停掉写入，再从更早的备份里把它找回来。（' + RECORDS_FILE + ' is missing or empty while event files still point to experiences; this backup holds no experiences and no older backup was removed）'
    : spared && !hold
      ? '该轮换掉的旧备份里，有 ' + spared + ' 份没删：里面有这一份没有、也没撤回过的经历，或者读不出来、核不了。经历可能丢过，也可能是你换过记忆目录的内容。先跑一次体检，确认没丢再自己删它们。（' + spared + ' older backup(s) were kept: they hold experiences that are neither in this backup nor withdrawn, or they could not be checked）'
      : ''
  if (places) {
    warning += ' 这一份里有坏了的地方，打包之前就这样了：' + places + '。这一轮旧备份一份都没删，更早的那几份里可能还是好的，先到那里找。修好以前，旧备份会一直留着。备份里、库里都找不到好的，就停掉写入，把那一行抄出来留着，再从文件里整行删掉（设置、回执这类整个文件坏了的，挪到别处），下一次就接着轮换。tombstones.jsonl、seal-events.jsonl 的坏行别删：删了就忘了撤回过谁、封过谁。'
      + '（Damaged before this backup was made: ' + places + '. All older backups were kept: look for intact copies there. Rotation resumes once this is repaired. If no backup and no database has a good copy, stop all writers, save that line elsewhere, and delete the whole line from the file; if a whole file such as the settings or the receipt is damaged, move it away. Do not delete bad lines from tombstones.jsonl or seal-events.jsonl: the library would forget what was withdrawn or sealed.）'
  }
  if (torn.length) {
    warning += ' ' + torn.join('、') + ' 末尾断了半行，' + (places ? '' : '这一轮旧备份一份都没删。') + '先看更早的备份里这个文件：那里更长，或者有这一行的整行，就是被截短了，从那一份找回来，别删；都没有，才是没存成。怎么处理，跑 then-later restore-check --from <这一份>，看「文件末尾」。'
      + '（' + torn.join(', ') + ' ends with half a line' + (places ? '' : '; all older backups were kept') + '. First look at this file in earlier backups: if it is longer there, or has this line in full, the file was cut short, so recover it from there and do not delete anything. If neither, the line was never saved. Run then-later restore-check on this package and see its last entries.）'
  }
  if (keptForEvents) warning += ' 有 ' + keptForEvents + ' 份旧备份没删。新包缺少旧包里的后记、想起、关联或章节事件，或无法核对这些事件。请先核对搬家前后的库。'
    + '（Kept ' + keptForEvents + ' older backup(s) because later notes, recalls, links or chapter events were missing or could not be verified. Compare the two libraries before deleting them.）'
  if (sealWarning) warning += ' 封存状态或日志核不上，已保留相关旧备份。请核对 seal-events.jsonl 和库里的封存记录。（Seal history or state could not be verified. Affected backups were kept.）'
  return { ok: true, dir: made.dir, files: made.files, bytes: made.bytes, counts: made.counts, kept: [madeName, ...others], removed, ...(keptForEvents ? { keptForEvents } : {}), ...(warning ? { warning: warning.trim() } : {}) }
}

/**
 * 命令行入口：解析参数、打印 JSON；失败时 process.exitCode = 1（成功不动它）。返回退出码。
 * argv 是去掉 node 与脚本路径之后的参数（process.argv.slice(2)）。--help 只打印用法，不备份、不轮换。
 */
export function main(argv) {
  try {
    const args = parseFlags(argv, { values: ['data', 'out', 'keep'], switches: ['json'] })   // 输出本来就是 JSON，写不写 --json 都一样
    if (args.help) {
      console.log('用法：then-later backup --data <数据根目录> --out <备份目录> [--keep 7]\n每次都会真打一份；超过 --keep 份的旧备份会删掉，--keep 0 一份都不删。')
      return 0
    }
    console.log(JSON.stringify(backup({ data: args.data || envDataDir() || '', out: args.out, keep: Number(args.keep ?? 7) }), null, 2))
    return 0
  } catch (e) {
    console.log(JSON.stringify({ ok: false, error: String(e && e.message ? e.message : e) }, null, 2))
    process.exitCode = 1
    return 1
  }
}
