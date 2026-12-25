#!/usr/bin/env node
// 把经历行里的 recalls / lastRecalledAt 迁移成 recall-events.jsonl 事件
// 默认 dry-run；--apply 才写盘。写之前先备份，写完做等价校验，不一致就中止。
import fs from 'node:fs'
import path from 'node:path'
import { copyDown, writeManifest, rollback as rollbackFromBackup } from './lib/migration-backup.mjs'
import { eventsFile, countByExp, readAll } from '../packages/core/lib/recall-events.js'
import { classifyRow, buildIdentityTable } from '../packages/core/lib/identity.js'
import { loadAll } from '../packages/core/lib/self-experience.js'
import * as tombstones from '../packages/core/lib/tombstones.js'
import { withWriteLock } from '../packages/core/lib/file-lock.js'
import { decodeUtf8 } from '../packages/core/lib/entry-input.js'
import { envDataDir } from '../packages/core/lib/env.js'
import { isMainModule } from './lib/is-main.mjs'
import { parseFlags } from '../packages/core/lib/ops/flags.js'
import { replaceIf, putBefore, leftovers } from './lib/replace-file.mjs'

const EXPERIENCES = 'self-experience.jsonl'

function memDir(dataDir) {
  return path.join(dataDir, 'plugin-data', 'biomimetic-memory')
}

function readRows(dataDir) {
  const file = path.join(memDir(dataDir), EXPERIENCES)
  let raw = ''
  try { raw = decodeUtf8(fs.readFileSync(file)) } catch (error) {
    // 只有「还没有经历文件」能当成空库；权限、磁盘错误必须停下来，不能报「成功、0 条」
    if (error?.code === 'ENOENT') return { rows: [], raw: '', file }
    throw new Error('经历文件读不出来：' + String(error?.code || 'ERROR') + '。（the experiences file cannot be read）', { cause: error })
  }
  if (raw === null) throw new Error(NOT_TEXT)
  const rows = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try {
      const row = JSON.parse(line)
      if (!classifyRow(row).ok) throw new Error('invalid experience')
      rows.push(row)
    } catch { throw new Error('经历文件里有坏行，先修好再迁移。') }
  }
  return { rows, raw, file }
}

// 按 UTF-8 硬读再写回去，坏掉的字节会变成 U+FFFD，原来是什么就看不出来了
const NOT_TEXT = '经历文件或事件文件里有不是 UTF-8 的字节，先修好再迁移。（the data is not valid UTF-8）'

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)
}

export function plan({ dataDir }) {
  const { rows } = readRows(dataDir)
  const view = { includeSealed: true, reason: 'migrate-recall-events' }
  const existing = countByExp(memDir(dataDir), view)
  // 上次断在「事件写好、经历没换」中间：补的那几行已经在事件文件里，行上带着 backfilled。id → 时间 → 几行
  const backfilled = new Map()
  for (const e of readAll(memDir(dataDir), view).rows) {
    if (!e.backfilled || e.query || e.chatKey) continue
    const times = backfilled.get(e.id) || new Map()
    backfilled.set(e.id, times.set(e.at, (times.get(e.at) || 0) + 1))
  }
  // 身份表和读取端同一口径：墓碑里的键对幸存者算弱（坏墓碑在 readAll 里不算，读取端会拒读，校验那一步会报出来）
  const table = buildIdentityTable(rows, tombstones.readAll(memDir(dataDir)).rows)
  const events = []
  const conflicts = new Set()
  let matched = 0
  const inlineByCur = new Map()
  for (const identity of table.identities) {
    // 代码审1-应改9：按身份 S 和代表行规划。读取端只看代表行（这一身份在文件里的第一行）的行内次数；
    // S 上已经有想起事件时，读取端根本不看行内次数，这时回填会把次数加重，只去掉行内字段、不回填。
    const representative = identity.rows[0]?.row
    const n = Number(representative?.recalls || 0)
    if (!Number.isFinite(n) || n <= 0) continue
    const keys = [...identity.S]
    const hasEvents = keys.some((key) => existing.has(key))
    inlineByCur.set(identity.cur, { row: representative, count: n, keys, skipped: hasEvents })
    const at = String(representative.lastRecalledAt || representative.at || '')
    if (hasEvents) {
      // 时间对得上、条数也够，就是上次补过的：不算冲突，也不再补，只差去掉行内字段。
      // 行里没有时间的，那次用的是当时的钟点，几行都一样；所以只要有同一个时间的 n 行就算
      const times = backfilled.get(identity.cur) || new Map()
      if (at ? times.get(at) >= n : [...times.values()].some((count) => count >= n)) matched += n
      else for (const key of keys) if (existing.has(key)) conflicts.add(key)
      continue
    }
    const when = at || new Date().toISOString()
    for (let i = 0; i < n; i++) events.push({ id: identity.cur, at: when, query: '', chatKey: '', backfilled: true })
  }
  return { rows, events, matched, conflicts: [...conflicts], existingCounts: existing, inlineByCur, table }
}

// 读取端看到的每个身份的想起次数（全量视图、只看代表行）：迁移前后必须逐个相同
function readerCounts(dir) {
  const out = new Map()
  for (const row of loadAll(dir, { includeSealed: true, reason: 'migrate-recall-events:verify', allowSealCorrupt: true })) {
    if (row.duplicateOf || out.has(row.id)) continue
    out.set(row.id, Number(row.recalls || 0))
  }
  return out
}

function textOf(file) {
  const text = fs.existsSync(file) ? decodeUtf8(fs.readFileSync(file)) : ''
  if (text === null) throw new Error(NOT_TEXT)
  return text
}

// 写盘时从读到写回都拿着整库写锁：库的写者都等这一把，插不进来
export function migrate({ dataDir, apply = false, force = false, backupDir = '' }) {
  if (!dataDir) throw new Error('需要 dataDir')
  const run = () => migrateInner({ dataDir, apply, force, backupDir })
  return apply ? withWriteLock(memDir(dataDir), run, { create: true }) : run()
}

function migrateInner({ dataDir, apply, force, backupDir }) {
  const { rows, raw, file } = readRows(dataDir)
  const ev = eventsFile(memDir(dataDir))
  const existingRaw = textOf(ev)
  const { events, matched, conflicts, inlineByCur } = plan({ dataDir })

  if (!apply) {
    return { ok: true, dryRun: true, experiences: rows.length, eventsToCreate: events.length, eventsMatched: matched, conflicts }
  }

  if (conflicts.length && !force) {
    return { ok: false, error: '事件文件里已经有这些 id 的想起记录，先确认是否重复；确认无误加 --force。', conflicts }
  }

  const dir = memDir(dataDir)
  const readerBefore = readerCounts(dir)
  const bakDir = backupDir || path.join(dataDir, 'backups')
  fs.mkdirSync(bakDir, { recursive: true })
  const backup = path.join(bakDir, 'self-experience-pre-recall-events-' + stamp() + '.jsonl')
  copyDown(file, backup)

  // 1) 写事件文件（已存在则追加，保持只追加语义）
  const eventsBackup = existingRaw ? backup + '.events' : ''
  if (existingRaw) copyDown(ev, eventsBackup)
  writeManifest(backup, { eventsBackup })
  const prefix = existingRaw && !existingRaw.endsWith('\n') ? '\n' : ''
  const nextEvents = existingRaw + prefix + events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : '')
  // 不拿锁的写者（旧版本、宿主自己追加）锁挡不住：换之前核快照，变了就停；核完到换上去之间追加的，接到新文件后面（见 lib/replace-file.mjs）
  const stopped = (what) => ({ ok: false, error: what + '在迁移期间被改动（可能有别的进程在写），已停止，没有盖掉新写的内容；停掉写入再跑一次。（the data changed during the migration; nothing was overwritten）', code: 'CONCURRENT_WRITE', backup, eventsBackup })
  if (textOf(file) !== raw) return stopped('经历文件')
  const evExisted = fs.existsSync(ev)
  const swappedEvents = replaceIf(ev, existingRaw, nextEvents)
  if (!swappedEvents.ok) return stopped('事件文件')

  // 2) 重写经历行：只去掉 recalls / lastRecalledAt，其他字段原样
  const nextRows = rows.map((r) => {
    const { recalls, lastRecalledAt, ...rest } = r
    void recalls
    void lastRecalledAt
    return rest
  })
  const nextRecords = nextRows.map((r) => JSON.stringify(r)).join('\n') + '\n'
  // 经历没换成，刚写的事件要撤下来，不然下次再跑会当成已经迁过
  const undoEvents = () => putBefore(ev, nextEvents, evExisted ? existingRaw : null)
  let swapped
  try { swapped = replaceIf(file, raw, nextRecords) } catch (error) { undoEvents(); throw error }
  if (!swapped.ok) {
    undoEvents()
    return stopped('经历文件')
  }

  // 3) 等价校验：读取端按身份看到的次数，迁移前后逐个相同（不能用已经被迁移掉的原始 r.id 逐行猜）。
  const readerAfter = readerCounts(dir)
  const problems = []
  for (const [cur, before] of readerBefore) {
    const got = readerAfter.get(cur) || 0
    if (got !== before) problems.push({ id: cur, before, after: got, inline: inlineByCur.get(cur)?.count || 0 })
  }
  if (problems.length) {
    const back = putBefore(file, nextRecords, raw)
    return { ok: false, error: '校验不一致，' + (back ? '已回滚经历文件' : '经历文件又被别的进程改过，没有回滚') + '；事件文件保留，请人工检查。', problems, backup }
  }

  return { ok: true, dryRun: false, experiences: rows.length, eventsCreated: events.length, eventsMatched: matched, backup, eventsBackup, ...leftovers(swappedEvents, swapped) }
}

// 可以重复回滚：备份不删，现在的文件只挪开不删。备份不全、后来撤回过、后来又写过的会抛错，一个字节不动；
// 只有「又写过」能用 force: true 照样回滚（见 lib/migration-backup.mjs）
export function rollback({ dataDir, backup, eventsBackup = '', force = false }) {
  const dir = memDir(dataDir)
  return rollbackFromBackup({ kind: 'recalls', experiencesFile: path.join(dir, EXPERIENCES), eventsFile: eventsFile(dir), backup, eventsBackup, force })
}

if (isMainModule(import.meta.url)) {
  let args = null
  try {
    args = parseFlags(process.argv.slice(2), { values: ['data', 'backup-dir'], switches: ['apply', 'force', 'dry-run'] })
    if (args.apply && args['dry-run']) throw new Error('Use either --apply or --dry-run（--apply 和 --dry-run 只能写一个）')
  } catch (e) {
    console.error(e.message)
    process.exit(2)
  }
  if (args.help) {
    console.log('用法：node tools/migrate-recall-events.mjs --data <数据根目录> [--apply] [--force] [--backup-dir <目录>]\n默认只看不写（写上 --dry-run 也一样），--apply 才写盘；不给 --data 就用 THEN_LATER_DATA_DIR，再没有就用当前目录。')
    process.exit(0)
  }
  try {
    const dataDir = path.resolve(args.data || envDataDir() || process.cwd())
    const out = migrate({ dataDir, apply: Boolean(args.apply), force: Boolean(args.force), backupDir: args['backup-dir'] || '' })
    console.log(JSON.stringify(out, null, 2))
    process.exitCode = out.ok ? 0 : 1
  } catch (e) {
    console.error(String(e && e.message ? e.message : e))
    process.exitCode = 1
  }
}