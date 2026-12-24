#!/usr/bin/env node
// 把经历行里的 recalls / lastRecalledAt 迁移成 recall-events.jsonl 事件
// 默认 dry-run；--apply 才写盘。写之前先备份，写完做等价校验，不一致就中止。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { writeManifest, rollback as rollbackFromBackup } from './lib/migration-backup.mjs'
import { eventsFile, countByExp } from '../packages/core/lib/recall-events.js'
import { classifyRow, buildIdentityTable } from '../packages/core/lib/identity.js'
import { loadAll } from '../packages/core/lib/self-experience.js'
import * as tombstones from '../packages/core/lib/tombstones.js'
import { withWriteLock } from '../packages/core/lib/file-lock.js'

const EXPERIENCES = 'self-experience.jsonl'

function memDir(dataDir) {
  return path.join(dataDir, 'plugin-data', 'biomimetic-memory')
}

function readRows(dataDir) {
  const file = path.join(memDir(dataDir), EXPERIENCES)
  let raw = ''
  try { raw = fs.readFileSync(file, 'utf8') } catch (error) {
    // 只有「还没有经历文件」能当成空库；权限、磁盘错误必须停下来，不能报「成功、0 条」
    if (error?.code === 'ENOENT') return { rows: [], raw: '', file }
    throw new Error('经历文件读不出来：' + String(error?.code || 'ERROR') + '。（the experiences file cannot be read）', { cause: error })
  }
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

function stamp() {
  return new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)
}

function atomicWrite(file, body) {
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8)
  fs.writeFileSync(tmp, body, 'utf8')
  fs.renameSync(tmp, file)
}

export function plan({ dataDir }) {
  const { rows } = readRows(dataDir)
  const existing = countByExp(memDir(dataDir), { includeSealed: true, reason: 'migrate-recall-events' })
  // 身份表和读取端同一口径：墓碑里的键对幸存者算弱（坏墓碑在 readAll 里不算，读取端会拒读，校验那一步会报出来）
  const table = buildIdentityTable(rows, tombstones.readAll(memDir(dataDir)).rows)
  const events = []
  const conflicts = new Set()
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
    if (hasEvents) {
      for (const key of keys) if (existing.has(key)) conflicts.add(key)
      continue
    }
    const at = String(representative.lastRecalledAt || representative.at || new Date().toISOString())
    for (let i = 0; i < n; i++) events.push({ id: identity.cur, at, query: '', chatKey: '', backfilled: true })
  }
  return { rows, events, conflicts: [...conflicts], existingCounts: existing, inlineByCur, table }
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

const textOf = (file) => (fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '')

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
  const { events, conflicts, inlineByCur } = plan({ dataDir })

  if (!apply) {
    return { ok: true, dryRun: true, experiences: rows.length, eventsToCreate: events.length, conflicts }
  }

  if (conflicts.length && !force) {
    return { ok: false, error: '事件文件里已经有这些 id 的想起记录，先确认是否重复；确认无误加 --force。', conflicts }
  }

  const dir = memDir(dataDir)
  const readerBefore = readerCounts(dir)
  const bakDir = backupDir || path.join(dataDir, 'backups')
  fs.mkdirSync(bakDir, { recursive: true })
  const backup = path.join(bakDir, 'self-experience-pre-recall-events-' + stamp() + '.jsonl')
  fs.copyFileSync(file, backup)

  // 1) 写事件文件（已存在则追加，保持只追加语义）
  const eventsBackup = existingRaw ? backup + '.events' : ''
  if (existingRaw) fs.copyFileSync(ev, eventsBackup)
  writeManifest(backup, { eventsBackup })
  const prefix = existingRaw && !existingRaw.endsWith('\n') ? '\n' : ''
  const nextEvents = existingRaw + prefix + events.map((e) => JSON.stringify(e)).join('\n') + (events.length ? '\n' : '')
  // 不拿锁的写者（旧版本、宿主自己追加）锁挡不住：写前复核快照，变了就停，不能用旧快照覆盖
  const stopped = (what) => ({ ok: false, error: what + '在迁移期间被改动（可能有别的进程在写），已停止，没有盖掉新写的内容；停掉写入再跑一次。（the data changed during the migration; nothing was overwritten）', code: 'CONCURRENT_WRITE', backup, eventsBackup })
  if (textOf(file) !== raw) return stopped('经历文件')
  if (textOf(ev) !== existingRaw) return stopped('事件文件')
  const evExisted = fs.existsSync(ev)
  atomicWrite(ev, nextEvents)

  // 2) 重写经历行：只去掉 recalls / lastRecalledAt，其他字段原样
  const nextRows = rows.map((r) => {
    const { recalls, lastRecalledAt, ...rest } = r
    void recalls
    void lastRecalledAt
    return rest
  })
  if (textOf(file) !== raw) {
    // 经历没换，刚写的事件要撤下来，不然下次再跑会当成已经迁过；事件文件又被别人动过就不碰
    if (textOf(ev) === nextEvents) {
      if (evExisted) atomicWrite(ev, existingRaw)
      else fs.rmSync(ev, { force: true })
    }
    return stopped('经历文件')
  }
  atomicWrite(file, nextRows.map((r) => JSON.stringify(r)).join('\n') + '\n')

  // 3) 等价校验：读取端按身份看到的次数，迁移前后逐个相同（不能用已经被迁移掉的原始 r.id 逐行猜）。
  const readerAfter = readerCounts(dir)
  const problems = []
  for (const [cur, before] of readerBefore) {
    const got = readerAfter.get(cur) || 0
    if (got !== before) problems.push({ id: cur, before, after: got, inline: inlineByCur.get(cur)?.count || 0 })
  }
  if (problems.length) {
    fs.copyFileSync(backup, file)
    return { ok: false, error: '校验不一致，已回滚经历文件；事件文件保留，请人工检查。', problems, backup }
  }

  return { ok: true, dryRun: false, experiences: rows.length, eventsCreated: events.length, backup, eventsBackup }
}

// 可以重复回滚：备份不删，当前事件文件只挪开不删（见 lib/migration-backup.mjs）
export function rollback({ dataDir, backup, eventsBackup = '' }) {
  const dir = memDir(dataDir)
  return rollbackFromBackup({ experiencesFile: path.join(dir, EXPERIENCES), eventsFile: eventsFile(dir), backup, eventsBackup })
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)
if (isMain) {
  const arg = (name, fallback = '') => {
    const hit = process.argv.find((a) => a.startsWith('--' + name + '='))
    return hit ? hit.slice(name.length + 3) : fallback
  }
  const dataDir = path.resolve(arg('data', process.env.WHALE_DATA_DIR || process.cwd()))
  const apply = process.argv.includes('--apply')
  const force = process.argv.includes('--force')
  const backupDir = arg('backup-dir', '')
  try {
    const out = migrate({ dataDir, apply, force, backupDir })
    console.log(JSON.stringify(out, null, 2))
    process.exitCode = out.ok ? 0 : 1
  } catch (e) {
    console.error(String(e && e.message ? e.message : e))
    process.exitCode = 1
  }
}