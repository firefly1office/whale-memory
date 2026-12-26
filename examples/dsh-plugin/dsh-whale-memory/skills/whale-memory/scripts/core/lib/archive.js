// 记忆目录的打包与恢复：导出、校验、导入共用这一份。CLI 的 export/import、tools/backup.mjs、tools/restore-check.mjs 都走这里
// 导出包 = 记忆目录里每个文件的原样副本 + manifest.json（每个文件的大小与 SHA-256，最后一项是清单自己的 SHA-256）
// 记忆目录里自己就有一个 manifest.json 时，它按原名原样打进包里，包的清单改叫 whale-memory-export.json
// 导入前先校验全部文件，坏一个就一个字节都不写；路径越界（正反斜杠、绝对路径、盘符、..）一律拒绝
// 只有清单自己对不上、列着的文件都没坏时，加了 force 才收，回执里写明（见 verifyArchive）
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { isUtf8 } from 'node:buffer'
import { lineSplitter } from './jsonl-stream.js'
import { pathToFileURL } from 'node:url'
import { otherImportLibrary } from './env.js'
import { loadAll } from './self-experience.js'
import { writeFileAtomic, fsyncDir, internals as lock, withOuterWriteLock } from './file-lock.js'
import { conflictMessage, IMPORT_JOURNAL_FORMAT, importJournalPath, readImportJournal, journalArtifacts, scanInterruptedSiblings, interruption } from './import-state.js'
export { importJournalPath, importInterrupted } from './import-state.js'
import { skipInBackup, skipNestedInBackup } from './storage-files.js'
import { DB_FILE, RECORDS_FILE, sqliteAvailable, openDatabase, readSnapshot, eraseReadiness } from './sqlite-store.js'
import * as tombstones from './tombstones.js'
import { planJoint, readStoreEntries, readStoreEventLines, purgeStore, storeLeftovers, visibilityOf, newlyVisible, EVENT_OWNERS, DERIVED_OWNERS, ownersOf, tombKeys } from './withdrawal-plan.js'
import * as sealEvents from './seal-events.js'
import { buildIdentityTable, classifyRow, sealState } from './identity.js'
import { isValid as factValid } from './fact-key.js'
import { assertSealStorage } from './seal-storage.js'

export const FORMAT = 'whale-memory-export'

// 包的清单平常叫 manifest.json。记忆目录第一层自己就有一个 manifest.json（不分大小写；比如宿主插件自己的快照清单）时，
// 那个文件按原名原样打进包里，包的清单改叫 whale-memory-export.json，谁也不覆盖谁。校验、导入两种包都认。
// 以前遇到这种目录是报错拒绝备份，结果备份一直打不成。
const MANIFEST = 'manifest.json'
const ALT_MANIFEST = 'whale-memory-export.json'
const isPackManifest = (m) => Boolean(m) && typeof m === 'object' && m.format === FORMAT && Array.isArray(m.files)
// 清单里点名了第一层的 manifest.json（不分大小写；叫这个名字的目录里的文件也算）：改名的清单就是为它才改的
const namesTopManifest = (m) => m.files.some((f) => String((f && f.name) || '').split('/')[0].toLowerCase() === MANIFEST)

function readJson(file) {
  let raw = null
  try {
    raw = fs.readFileSync(file)
    // 旧的记事本存 UTF-8 会在开头加 BOM：读得成 JSON，只是和自己的校验值对不上了
    return { raw, json: JSON.parse(raw.toString('utf8').replace(/^\uFEFF/, '')) }
  } catch (error) { return { raw, error } }
}

// 清单自己的校验值，写在最后一项。算法：整份清单按写出去的字节，把这 64 位换成 0，再算 SHA-256。
// 每个文件的 SHA-256 管不到清单自己：打包时间、条数坏了，以前看不出来。
// 0.46.0 和更早打的包没有这个值（version 是 1）：照样能恢复，只是清单本身没法核。
const OWN_SUM = 'manifestSha256'
const BLANK_SUM = '0'.repeat(64)
const ownSumField = (sum) => JSON.stringify(OWN_SUM) + ': ' + JSON.stringify(sum)

function manifestText(manifest) {
  const text = JSON.stringify({ ...manifest, [OWN_SUM]: BLANK_SUM }, null, 2) + '\n'
  return text.replace(ownSumField(BLANK_SUM), () => ownSumField(sha256(text)))
}

// true 对得上；false 对不上（version 2 起一定有这个值，没有也算对不上）；null 旧版本打的，没法核
function ownSumMatches(raw, manifest) {
  const sum = manifest[OWN_SUM]
  if (sum === undefined) return Number(manifest.version) >= 2 ? false : null
  // latin1 一个字节对一个字，换来换去不丢字节
  const blanked = raw.toString('latin1').replace(ownSumField(sum), () => ownSumField(BLANK_SUM))
  return sha256(Buffer.from(blanked, 'latin1')) === sum
}

function readNamed(src, name) {
  const file = path.join(src, name)
  return fs.existsSync(file) ? { name, file, ...readJson(file) } : null
}

// 读不成 JSON 了也看得出是不是库写的：坏一个字节，不会把这两个记号一起坏掉
const ours = (m) => Boolean(m && m.raw) && (m.raw.includes(FORMAT) || m.raw.includes(OWN_SUM))

// 找包的清单：先看 whale-memory-export.json——是包清单、而且点名了第一层的 manifest.json，就用它
// （这时第一层的 manifest.json 是记忆目录里原有的文件，它自己也可能是一份旧的包清单，所以先看改名的这个）；
// 否则第一层的 manifest.json 是包清单就用它（老包、平常的包都是这样）。
// 打包时保证了记忆目录里不会同时有这两个名字，也不会有一个本身就是包清单的 whale-memory-export.json，所以不会认错。
// 两个文件都在、改名的那个却认不成清单：要么它是你自己的文件（平常的清单里点着它的名），要么就是它坏了，报它，
// 别把你自己那份 manifest.json 说成坏的。
function findManifest(src) {
  const alt = readNamed(src, ALT_MANIFEST)
  if (alt && isPackManifest(alt.json) && namesTopManifest(alt.json)) return { name: ALT_MANIFEST, manifest: alt.json, raw: alt.raw }
  const main = readNamed(src, MANIFEST)
  const mainOk = Boolean(main) && isPackManifest(main.json)
  if (mainOk && (!alt || main.json.files.some((f) => String((f && f.name) || '').toLowerCase() === ALT_MANIFEST))) {
    return { name: MANIFEST, manifest: main.json, raw: main.raw }
  }
  if (!main && !alt) throw new Error('Not a then-later export directory (manifest.json is missing): ' + src + '（不是 then-later 导出目录（缺 manifest.json）：' + src + '）')
  const bad = !main || (alt && (mainOk || ours(alt))) ? alt : main
  if (bad.error) throw new Error('Cannot read ' + bad.name + ': ' + bad.file + '（' + bad.name + ' 读不出来：' + bad.file + '）')
  throw new Error(bad.name + ' is malformed: ' + bad.file + '（' + bad.name + ' 格式不对：' + bad.file + '）')
}

/**
 * 这个目录是备份包、或者在备份包里头：返回 { root: 包的目录, manifestName }；不是就返回 null。
 * 包里改一个字节、多一个文件，就和清单对不上，好好的备份再也导不进去：要写目录的命令，动手前先问这一句。
 * 按真实路径认，走链接进来的也算；清单坏了、读不成 JSON，看得出是库写的也算。你自己的 manifest.json 不算。
 */
export function packageAround(dir) {
  let root = fs.realpathSync(dir)
  for (;;) {
    const manifestName = packManifestIn(root)
    if (manifestName) return { root, manifestName }
    const up = path.dirname(root)
    if (up === root) return null
    root = up
  }
}

function packManifestIn(dir) {
  try { return findManifest(dir).name } catch {
    return [ALT_MANIFEST, MANIFEST].find((name) => ours(readNamed(dir, name))) || ''
  }
}

export const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
export const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19)

// 导入日志：rename(旧目录→备份) 与 rename(暂存→新目录) 之间没有事务，进程被强杀/断电时
// target 会短暂不存在。动手改目录之前先把「target / backup / stage 各在哪」写到 target 旁边的
// <memDir>.import-journal.json（原子写 + fsync），下次 import/export 进来先按它恢复。
const IMPORT_JOURNAL_VERSION = 1

function writeImportJournal(target, details) {
  const journal = {
    format: IMPORT_JOURNAL_FORMAT,
    version: IMPORT_JOURNAL_VERSION,
    target,
    ...details,
    pid: process.pid,
    hostname: os.hostname(),
    updatedAt: new Date().toISOString()
  }
  writeFileAtomic(importJournalPath(target), JSON.stringify(journal, null, 2) + '\n')
  fsyncDir(path.dirname(target))
  return journal
}

// 日志的主人还活着：说明另一个进程正在导入（日志只在真正搬运目录前写，窗口很短），
// 这时候绝不能把它的备份/暂存当成断电残留清掉。
function journalOwnerAlive(journal) {
  const pid = Number(journal?.pid)
  const hostname = typeof journal?.hostname === 'string' ? journal.hostname : ''
  if (!Number.isInteger(pid) || pid <= 0) return false
  if (pid === process.pid) return false // 当前进程没有正在进行的 import，日志应是残留
  if (hostname && hostname !== os.hostname()) return false // 跨机无法校验 pid，按残留处理
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    return error.code === 'EPERM'
  }
}

function removeImportJournal(target) {
  try { fs.rmSync(importJournalPath(target), { force: true }) } catch { }
  fsyncDir(path.dirname(target))
}

function recoverResult(target, action, extra = {}) {
  return {
    recovered: false,
    action,
    target,
    journal: importJournalPath(target),
    backup: '',
    ...extra
  }
}

/**
 * 恢复被打断的导入。返回 { recovered, action, target, journal, backup }。
 * - 正常：no-journal / cleaned-journal，什么也不动。
 * - target 不见了、备份还在：把备份改回 target（回滚到导入前，数据不丢）。
 * - target 不见了、只有完整暂存目录：把暂存目录装回 target（空目录导入时）。
 * - 装好新目录但日志没来得及删：保留新目录与备份，只清日志。
 * 自动恢复失败时保留日志与产物（这就是“可恢复标识”），action 会指出卡在哪一步。
 */
export function recoverImport(memDir) {
  const target = path.resolve(String(memDir || ''))
  const journalFile = importJournalPath(target)
  const journalExists = fs.existsSync(journalFile)
  const journal = readImportJournal(target)
  const targetExists = fs.existsSync(target)

  if (!journal) {
    if (targetExists) {
      return recoverResult(target, journalExists ? 'journal-unreadable-target-intact' : 'no-journal', interruption(target, true) ? { error: conflictMessage } : {})
    }
    // 日志丢了（老版本崩溃/被手工删掉）时按老命名兜底：备份与暂存同时存在才动手
    const siblings = scanInterruptedSiblings(target)
    if (siblings.backups.length && siblings.stages.length) {
      const backup = siblings.backups[siblings.backups.length - 1]
      try { fs.renameSync(backup, target) } catch (error) {
        return recoverResult(target, 'restore-failed', { backup, error: String(error?.message || error) })
      }
      for (const stage of siblings.stages) {
        try { fs.rmSync(stage, { recursive: true, force: true }) } catch { }
      }
      try { fs.rmSync(journalFile, { force: true }) } catch { }
      fsyncDir(path.dirname(target))
      return recoverResult(target, 'restored-backup-fallback', { recovered: true, backup })
    }
    return recoverResult(target, journalExists ? 'missing-target-and-artifacts' : 'no-journal')
  }

  if (journalOwnerAlive(journal)) return recoverResult(target, 'in-progress')
  const { backup, stage, backupExists, stageExists } = journalArtifacts(target, journal)

  if (!targetExists) {
    if (backupExists) {
      try { fs.renameSync(backup, target) } catch (error) {
        return recoverResult(target, 'restore-failed', { backup, error: String(error?.message || error) })
      }
      if (stageExists) {
        try { fs.rmSync(stage, { recursive: true, force: true }) } catch { }
      }
      try { fs.rmSync(journalFile, { force: true }) } catch { }
      fsyncDir(path.dirname(target))
      return recoverResult(target, 'restored-backup', { recovered: true, backup })
    }
    if (stageExists) {
      try { fs.renameSync(stage, target) } catch (error) {
        return recoverResult(target, 'restore-failed', { stage, error: String(error?.message || error) })
      }
      try { fs.rmSync(journalFile, { force: true }) } catch { }
      fsyncDir(path.dirname(target))
      return recoverResult(target, 'installed-stage', { recovered: true, backup: '' })
    }
    // 目录不见了、备份和暂存也都不在：保留日志，等人看
    return recoverResult(target, 'missing-target-and-artifacts', { backup })
  }

  if (backupExists && stageExists) return recoverResult(target, 'target-conflict', { backup, stage, error: conflictMessage })

  // target 在：说明新目录已经装好（或还没开始搬），暂存目录只是没来得及清
  if (stageExists) {
    try { fs.rmSync(stage, { recursive: true, force: true }) } catch { }
  }
  try { fs.rmSync(journalFile, { force: true }) } catch { }
  fsyncDir(path.dirname(target))
  return recoverResult(target, stageExists ? 'kept-target' : 'kept-installed', {
    recovered: true,
    backup: backupExists ? backup : ''
  })
}

function recoveryNeedsAttention(recovery) {
  return recovery.action === 'target-conflict' || (recovery.action === 'journal-unreadable-target-intact' && Boolean(recovery.error)) || recovery.action === 'restore-failed' || recovery.action === 'missing-target-and-artifacts'
}

function recoveryBusyError() {
  return new Error('Another import is still running on this memory directory; try again after it finishes.（另一个进程正在导入这个记忆目录，等它结束再试）')
}

function manualRecoveryError(recovery) {
  if (recovery.action === 'target-conflict' || recovery.action === 'journal-unreadable-target-intact') return Object.assign(new Error(conflictMessage), { code: 'IMPORT_TARGET_CONFLICT' })
  return new Error(
    'An earlier import was interrupted and could not be recovered automatically. Keep the journal and inspect the backup/stage directories: '
    + recovery.journal + '（上一次导入被打断，没能自动恢复。请保留这个日志文件并检查旁边的备份/暂存目录：' + recovery.journal + '）'
  )
}

// 导出的文件清单：只跳过库自己产生的锁、临时文件和可重建的旁文件（规则在 storage-files.js，和体检同一套），
// 其余按相对路径收。以前按「名字以 .lock 结尾或带 .tmp-」跳，会把用户自己放进来的同名文件也漏掉。
// 子目录里只按完整的相对路径跳（只有 prompt-overlay/ 里那几个确定的位置）；符号链接不跟（体检会单独提醒）。
// 不分大小写的盘上，LATER-EVENTS.JSONL.LOCK 和标准名是同一把锁：按磁盘上是不是同一个条目来认，认出来也跳过。
export function collectFiles(root) {
  const out = []
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const type = e.isSymbolicLink() ? 'link' : e.isDirectory() ? 'dir' : e.isFile() ? 'file' : 'other'
      const next = rel ? rel + '/' + e.name : e.name
      if (!rel ? (skipInBackup(e.name, type) || runtimeAlias(dir, e.name, type)) : skipNestedInBackup(next, type)) continue
      const abs = path.join(dir, e.name)
      if (type === 'dir') { walk(abs, next); continue }
      if (type === 'file') out.push({ name: next, abs })
    }
  }
  walk(root, '')
  return out.sort((a, b) => a.name.localeCompare(b.name))
}

// 第一层的名字改了大小写、其实就是库自己的那个锁或临时文件（全小写的拼法在磁盘上解析到同一个条目）
function runtimeAlias(dir, name, type) {
  const lower = name.toLowerCase()
  if (lower === name || !skipInBackup(lower, type)) return false
  return sameEntry(dir, name, lower)
}

// 两个名字在磁盘上是不是同一个条目（不分大小写的盘上，只差大小写的两个名字就是同一个）
function sameEntry(dir, a, b) {
  try {
    const x = fs.lstatSync(path.join(dir, a), { bigint: true })
    const y = fs.lstatSync(path.join(dir, b), { bigint: true })
    return Boolean(x.ino) && x.ino === y.ino && x.dev === y.dev
  } catch { return false }
}

// 每个要打包的文件现在的大小和修改时间：拷之前、拷之后各取一次，对不上就说明拷的时候有人在写
function fileStates(memDir) {
  const states = new Map()
  for (const f of collectFiles(memDir)) {
    try {
      const st = fs.statSync(f.abs, { bigint: true })
      states.set(f.name, st.size + ':' + st.mtimeNs)
    } catch (error) {
      states.set(f.name, 'gone:' + String(error && error.code))
    }
  }
  return states
}

const sameStates = (a, b) => a.size === b.size && [...a].every(([k, v]) => b.get(k) === v)

function sleepBlocking(ms) {
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)
}

// 墓碑和归属仍按原来的文本核对。坏字节一经解码就变成了「�」，写回只能用原来的字节。
function readEntries(file) {
  const buf = fs.readFileSync(file)
  const keepBytes = !isUtf8(buf)
  const entries = []
  const split = lineSplitter((text, offset, length) => {
    if (!text.trim()) return
    let row = null
    try { row = JSON.parse(text) } catch { row = null }
    entries.push({ text, row, bytes: keepBytes ? buf.subarray(offset, offset + length + 1) : null })
  })
  split.push(buf, 0)
  split.end()
  return entries
}

function writeEntries(file, entries) {
  if (entries[0]?.bytes) return fs.writeFileSync(file, Buffer.concat(entries.map((e) => e.bytes)))
  fs.writeFileSync(file, entries.map((e) => e.text).join('\n') + (entries.length ? '\n' : ''), 'utf8')
}

function readTextOrNull(file) {
  try { return fs.readFileSync(file, 'utf8') } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw error
  }
}

function sealLines(text) {
  return String(text || '').split('\n').filter((line) => line.trim())
}

const isPrefix = (a, b) => a.length <= b.length && a.every((line, i) => line === b[i])

// 保留原顺序与重复行。只按前缀合并，绝不按时间猜顺序。
function mergeSealHistory(stage, target) {
  const live = readTextOrNull(path.join(target, 'seal-events.jsonl'))
  const staged = readTextOrNull(path.join(stage, 'seal-events.jsonl'))
  const a = sealLines(staged)
  const b = sealLines(live)
  if (isPrefix(b, a)) return live // 现有目录是备份前缀：用备份（已经在 stage）
  if (isPrefix(a, b)) {
    if (live !== null) fs.writeFileSync(path.join(stage, 'seal-events.jsonl'), live, 'utf8')
    return live // 备份是现有目录前缀：用更长的现有日志
  }
  throw Object.assign(new Error('现有目录与备份的封存日志分叉，拒绝导入；请人工裁决。（IMPORT_SEAL_LOG_DIVERGED）'), { code: 'IMPORT_SEAL_LOG_DIVERGED' })
}

function assertImportStorage(dir) {
  try { assertSealStorage(dir) } catch (error) {
    throw Object.assign(new Error('导入前的库 / JSONL 封存一致性核对失败：' + String(error?.message || error) + '（IMPORT_STORAGE_DIVERGED）'), { code: 'IMPORT_STORAGE_DIVERGED', cause: error })
  }
}

// SQLite 的旁文件：有 node:sqlite 时库用 VACUUM INTO 打成一份一致的单文件，这几个不单独拷
const SQLITE_SIDE_FILES = new Set([DB_FILE + '-wal', DB_FILE + '-journal', DB_FILE + '-shm'])
const EXPORT_ATTEMPTS = 3

// 库能不能走 VACUUM INTO：主库是这次清单里的普通文件（不是链接，名字大小写和标准名一致）、不是 0 字节，
// 旁文件（-wal / -journal / -shm）要么不存在、要么也是普通文件。别的情况原样拷，不去打开链接指向的库、
// 不让 SQLite 顺着链接往记忆目录外面写共享内存，也不让它把 0 字节的坏库当空库打开再写出一个新库来。
function vacuumable(memDir, list) {
  if (!list.some((f) => f.name === DB_FILE)) return false
  try {
    if (fs.lstatSync(path.join(memDir, DB_FILE)).size === 0) return false
    for (const side of [DB_FILE + '-wal', DB_FILE + '-journal', DB_FILE + '-shm']) {
      let st = null
      try { st = fs.lstatSync(path.join(memDir, side)) } catch (error) {
        if (error && error.code === 'ENOENT') continue
        return false
      }
      if (!st.isFile()) return false
    }
  } catch { return false }
  return true
}

function countLines(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).length
  } catch { return 0 }
}

// a 是否等于 b 或在 b 里面（都按解析后的绝对路径比）
export function inside(a, b) {
  const relative = path.relative(physicalPath(b), physicalPath(a))
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith('..' + path.sep))
}

// Resolve existing parents too, so junctions and differently cased Windows paths
// cannot disguise overlapping source and destination directories.
function physicalPath(file) {
  const abs = path.resolve(file)
  try { return realPath(abs) } catch (error) {
    if (error.code !== 'ENOENT') throw error
    const parent = path.dirname(abs)
    if (parent === abs) throw error
    return path.join(physicalPath(parent), path.basename(abs))
  }
}

// 有的虚拟盘（内存盘一类）答不了系统的真实路径，退回逐段解析
function realPath(abs) {
  try { return fs.realpathSync.native(abs) } catch (error) {
    if (error.code === 'ENOENT') throw error
    return fs.realpathSync(abs)
  }
}

// 硬链接没有唯一的真实路径，要比磁盘和文件编号。只走实际子目录，不顺着目录链接去扫别处。
function containsFile(dir, target) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const file = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      if (containsFile(file, target)) return true
    } else {
      const st = fs.statSync(file, { bigint: true, throwIfNoEntry: false })
      if (st && st.dev === target.dev && st.ino === target.ino) return true
    }
  }
  return false
}

export function exportFilePath(memDir, file) {
  const target = path.resolve(file)
  const st = fs.statSync(target, { bigint: true, throwIfNoEntry: false })
  // 原子替换会改链接本身，直接写会改它指到的文件，两处都要查。断链无法确定落点。
  if (inside(target, memDir) || inside(path.dirname(target), memDir) ||
      (!st && fs.lstatSync(target, { throwIfNoEntry: false })?.isSymbolicLink()) ||
      (st && fs.statSync(memDir, { throwIfNoEntry: false }) && containsFile(memDir, st))) {
    throw new Error('Choose an output outside the memory directory, without links to its files（请导出到记忆目录之外，不要使用指向库文件的链接）')
  }
  return target
}

// 导出包里的相对路径：正反斜杠、绝对路径、盘符相对路径、任何 '..' 段都拒绝，
// 再用解析后的绝对路径确认确实落在 root 里面（不靠枚举写法）
export function safeJoin(root, name) {
  const n = String(name || '')
  if (!n || n.includes('\0')) throw new Error('Suspicious path in export: ' + JSON.stringify(name) + '（导出里有可疑路径：' + JSON.stringify(name) + '）')
  if (path.isAbsolute(n) || path.win32.isAbsolute(n) || /^[a-zA-Z]:/.test(n)) throw new Error('Absolute path in export: ' + n + '（导出里有绝对路径：' + n + '）')
  if (n.split(/[\\/]+/).includes('..')) throw new Error('Path in export escapes the export directory: ' + n + '（导出里有越界路径：' + n + '）')
  const rootAbs = path.resolve(root)
  const abs = path.resolve(rootAbs, n)
  if (abs !== rootAbs && !abs.startsWith(rootAbs + path.sep)) throw new Error('Path in export escapes the export directory: ' + n + '（导出里有越界路径：' + n + '）')
  return abs
}

// 包的清单用哪个名字。记忆目录第一层自己就有一个 manifest.json（不分大小写：不分大小写的盘上 Manifest.json 和
// manifest.json 是同一个文件；叫这个名字的目录也算）：它按原名原样打进包里，包的清单改叫 whale-memory-export.json。
function manifestNameFor(files) {
  const topNamed = (lower) => files.filter((f) => f.name.split('/')[0].toLowerCase() === lower)
  const alt = topNamed(ALT_MANIFEST)
  if (topNamed(MANIFEST).length) {
    if (alt.length) {
      throw new Error('The memory directory contains both manifest.json and ' + ALT_MANIFEST + ', so there is no free name for the export manifest. Rename or move one of them, then export again.（记忆目录里同时有 manifest.json 和 ' + ALT_MANIFEST + '，备份包的清单没有名字可用；先把其中一个改名或挪走再备份）')
    }
    // 原有的 manifest.json 本身是一份旧的包清单也照样打包（比如以前把备份包整个拷回记忆目录时留下的）：校验时先认改名的清单
    return ALT_MANIFEST
  }
  // 记忆目录里一个本身就是包清单的 whale-memory-export.json：校验时会被先认成这个包的清单，拒绝，说清楚
  for (const f of alt.filter((x) => !x.name.includes('/'))) {
    if (isPackManifest(readJson(f.abs).json)) {
      throw new Error('The memory directory contains ' + f.name + ', which is itself a then-later export manifest and would be taken for the package manifest. Rename or move it, then export again.（记忆目录里的 ' + f.name + ' 本身就是一份 then-later 备份包的清单，校验时会被当成这个包的清单；先把它改名或挪走再备份）')
    }
  }
  return MANIFEST
}

// 刚写完就读回，校验通过也可能只读到了缓存。轮换会据此删掉上一份。
function syncFiles(dir, names) {
  const dirs = new Set([dir])
  for (const name of names) {
    const file = safeJoin(dir, name)
    const fd = fs.openSync(file, process.platform === 'win32' ? 'r+' : 'r')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    for (let parent = path.dirname(file); !dirs.has(parent); parent = path.dirname(parent)) dirs.add(parent)
  }
  for (const parent of [...dirs].sort((a, b) => b.length - a.length)) fsyncDir(parent)
}

// 打包：outDir 下新建 <name>/（默认 memory-export-<时间>），不能和记忆目录互相包含
export function exportArchive(memDir, outDir, { name = '' } = {}) {
  // 写者停在墓碑和正文之间时，文件大小和时间都不会变。只在碰到写者时排队，只读目录也能导出。
  const writing = () => lock.otherWriterActive(memDir)
  if (writing()) withOuterWriteLock(memDir, () => {})
  // 若上次导入正好崩在两次 rename 之间，先自动恢复，别对着一个不存在的目录导出
  const recovery = recoverImport(memDir)
  if (recovery.action === 'in-progress') throw recoveryBusyError()
  if (recoveryNeedsAttention(recovery)) throw manualRecoveryError(recovery)
  if (!fs.existsSync(memDir)) throw new Error('Memory directory not found: ' + memDir + '（没有找到记忆目录：' + memDir + '）')
  const target = path.resolve(outDir, name || 'memory-export-' + stamp())
  if (inside(target, memDir) || inside(memDir, target)) throw new Error('Export directory and memory directory must not be inside each other: ' + target + '（导出目录不能和记忆目录互相包含：' + target + '）')
  if (fs.existsSync(target)) throw new Error('Export directory already exists: ' + target + '（导出目录已存在：' + target + '）')

  // 包的清单叫什么：先按拷之前的文件定一次（要拒绝的话，一个文件都还没拷）；每一轮拷的时候再按那一轮的文件定一次
  const first = collectFiles(memDir)
  let manifestName = manifestNameFor(first)
  // 分大小写的盘上，用户自己的 MEMORY.SQLITE-WAL 这类文件和库的旁文件是两个文件；拷到不分大小写的盘上就成了同一个，
  // SQLite 会把它当旁文件处理掉（或者当成库的一部分读坏）。磁盘上不是同一个条目的，拒绝导出，说清是哪个文件（0.38 复核实测）。
  if (first.some((f) => f.name === DB_FILE)) {
    const sqliteNames = new Set([DB_FILE, ...SQLITE_SIDE_FILES])
    const clash = first.filter((f) => !f.name.includes('/') && !sqliteNames.has(f.name) && sqliteNames.has(f.name.toLowerCase()) && !sameEntry(memDir, f.name, f.name.toLowerCase()))
    if (clash.length) {
      const names = clash.map((f) => f.name).join(', ')
      throw new Error('These files differ from the SQLite files only in letter case: ' + names + '. On a case-insensitive disk they would be taken as part of ' + DB_FILE + ' and lost. Rename or move them, then export again.（这些文件和 ' + DB_FILE + ' 自己的文件只差大小写：' + names + '。拷到不分大小写的盘上会被当成库的一部分、被删掉或读坏；先把它们改名或挪走再备份）')
    }
  }

  // 尽量拷出一个前后对得上的快照：文件是一个一个拷的，拷的时候有人在写，就可能拷到前后对不上的组合
  // （经历是撤回前的、墓碑是撤回后的；库和 -wal 不是同一时刻的）。所以拷之前、拷之后各看一遍每个文件的
  // 大小和修改时间，对不上（或者拷的时候有文件不见了）就整个重来；重试几次还在变就报错，让人先停掉写入。
  // 两次取样之间还要核对写锁，挡住跨过取样边界的写入。不走这把锁的外部写者仍要先停。
  // 库：用 VACUUM INTO 在一个读事务里打出一份一致的单文件，不再分别拷 -wal / -shm。条件见 vacuumable()；
  // 不满足（拿不到 node:sqlite、库打不开、0 字节、是链接……）时原样拷库文件和旁文件，坏掉的库也把原字节留下来。
  let useVacuum = sqliteAvailable() && vacuumable(memDir, first)
  let manifestFiles = []
  let bytes = 0
  let done = false
  const cleanTarget = () => { try { fs.rmSync(target, { recursive: true, force: true }) } catch { } }
  for (let attempt = 1; attempt <= EXPORT_ATTEMPTS && !done; attempt += 1) {
    if (attempt > 1) {
      cleanTarget()
      sleepBlocking(200 * attempt)
    }
    fs.mkdirSync(target, { recursive: true })
    manifestFiles = []
    bytes = 0
    // 先开库并读一下：有中断事务留下的回滚日志时，SQLite 在这一步把库恢复原样（之后才取「拷之前」）
    let db = null
    if (useVacuum) {
      try {
        db = openDatabase(memDir)
        if (db) db.prepare('SELECT count(*) AS n FROM sqlite_master').get()
      } catch {
        if (db) { try { db.close() } catch { } }
        db = null
        useVacuum = false
      }
    }
    try {
      const before = fileStates(memDir)
      if (writing()) {
        withOuterWriteLock(memDir, () => {})
        continue
      }
      const add = (name, content) => {
        manifestFiles.push({ name, bytes: content.length, sha256: sha256(content) })
        bytes += content.length
      }
      const copy = (f) => {
        const content = fs.readFileSync(f.abs)
        const dest = path.join(target, f.name)
        fs.mkdirSync(path.dirname(dest), { recursive: true })
        fs.writeFileSync(dest, content)
        add(f.name, content)
      }
      const all = collectFiles(memDir)
      // 拷的时候才冒出来（或才没了）的 manifest.json 也要算上，不然它会被包的清单覆盖
      manifestName = manifestNameFor(all)
      // 不分大小写的盘上，MEMORY.SQLITE-WAL 和 memory.sqlite-wal 是同一个文件：VACUUM 已经把它的内容收进库里了，
      // 单独拷进包会被目标目录里新建的库当成自己的旁文件处理掉，清单里就多出一个包里没有的文件（第四轮复核实测）。
      // 只认磁盘上确实是同一个条目的；分大小写的盘上那是用户自己的另一个文件，照常拷。
      const isDbFile = (f) => f.name === DB_FILE || SQLITE_SIDE_FILES.has(f.name)
        || (!f.name.includes('/') && SQLITE_SIDE_FILES.has(f.name.toLowerCase()) && sameEntry(memDir, f.name, f.name.toLowerCase()))
      for (const f of all) if (!(db && isDbFile(f))) copy(f)
      if (db) {
        const dest = path.join(target, DB_FILE)
        let vacuumed = false
        // 目标上已经有同名文件（不分大小写的盘上，大小写不同的同一个名字已经按原样拷过来了）：不碰它，库也按原样拷
        if (!fs.existsSync(dest)) {
          try {
            db.prepare('VACUUM INTO ?').run(dest)
            vacuumed = true
          } catch {
            // 只删这一次 VACUUM 自己写出来的半成品
            try { fs.rmSync(dest, { force: true }) } catch { }
          }
        }
        if (vacuumed) add(DB_FILE, fs.readFileSync(dest))
        else for (const f of all) if (isDbFile(f)) copy(f)
      }
      done = !writing() && sameStates(before, fileStates(memDir))
    } catch (error) {
      // 拷的时候有文件不见了（被改名、被删）：也是「目录在变」，重来；别的错照原样抛，半成品清掉
      if (!(error && error.code === 'ENOENT')) {
        if (db) { try { db.close() } catch { } }
        db = null
        cleanTarget()
        throw error
      }
      done = false
    } finally {
      if (db) { try { db.close() } catch { } }
    }
  }
  if (!done) {
    cleanTarget()
    throw new Error('The memory directory kept changing while it was being copied (' + EXPORT_ATTEMPTS + ' attempts). Stop the processes that write to it, then try again.（记忆目录在备份期间一直在变（试了 ' + EXPORT_ATTEMPTS + ' 次），先停掉正在写它的进程再备份）')
  }
  manifestFiles.sort((a, b) => a.name.localeCompare(b.name))
  // 条数按打进包里的那一份数，和包的内容一致
  const manifest = {
    format: FORMAT,
    version: 2,
    exportedAt: new Date().toISOString(),
    files: manifestFiles,
    counts: {
      experiences: loadAll(target, { allowSealCorrupt: true, includeSealed: true, reason: 'backup:count' }).length,
      diaries: countLines(path.join(target, 'autobiography.jsonl')),
      laterEvents: countLines(path.join(target, 'later-events.jsonl')),
      recallEvents: countLines(path.join(target, 'recall-events.jsonl')),
      unfinishedEvents: countLines(path.join(target, 'unfinished-events.jsonl')),
      sealEvents: countLines(path.join(target, 'seal-events.jsonl')),
      linkEvents: countLines(path.join(target, 'link-events.jsonl')),
      chapterEvents: countLines(path.join(target, 'chapter-events.jsonl')),
      unsaidEvents: countLines(path.join(target, 'unsaid-events.jsonl'))
    }
  }
  try {
    syncFiles(target, manifestFiles.map(f => f.name))
    fs.writeFileSync(path.join(target, manifestName), manifestText(manifest), 'utf8')
    syncFiles(target, [manifestName])
    fsyncDir(path.dirname(target))
  } catch (cause) {
    cleanTarget()
    throw new Error('导出未能落盘，保留旧备份。检查可用空间和写权限后重试。（Export could not be saved. Older backups were kept. Check disk space and permissions, then retry.）', { cause })
  }
  return { ok: true, dir: target, files: manifestFiles.length, bytes, counts: manifest.counts }
}

const some = (names, sep) => names.slice(0, 5).join(sep) + (names.length > 5 ? ' …' : '')

// 清单动过、列着的文件一个没坏：数据多半都在，只是说不准清单里少没少列。报错和导入的回执共用这两句
const DOUBT = {
  zh: (n, extra) => '清单动过，列着的 ' + n + ' 个文件都没坏；清单里会不会少列了几个，没法保证。' + (extra.length ? '包里有 ' + extra.length + ' 个文件清单没列：' + some(extra, '、') + '。' : ''),
  en: (n, extra) => 'The files it lists (' + n + ') are all intact; whether it should list more cannot be verified.' + (extra.length ? ' ' + extra.length + ' file(s) in the package are not in the manifest: ' + some(extra, ', ') + '.' : '')
}

// 清单动过、又没列这三个文件里哪一个的，写明了 force 也不收：照它导进来会怎样
const MUST_LIST = {
  [RECORDS_FILE]: ['一条经历都没有', 'not one experience would come in'],
  'tombstones.jsonl': ['撤回过的经历会重新看得见', 'withdrawn experiences would be readable again'],
  'seal-events.jsonl': ['封存的经历会重新看得见', 'sealed experiences would be readable again']
}

// 校验导出包：清单读得出、格式对、和自己的校验值对得上，每个文件都在且 SHA-256 一致；不对就抛错，说清是哪一个。
// 清单平常是 manifest.json；记忆目录里原有 manifest.json 的包，清单是 whale-memory-export.json（见 findManifest）
// 只有清单自己对不上、列着的文件都没坏时（打包时间坏了一个字、用编辑器存过），抛出的错误带 code ARCHIVE_MANIFEST_MISMATCH、
// 那份清单和包里没列的文件：恢复演练照着它接着核，导入要人写明 force 才收。
export function verifyArchive(fromDir) {
  const src = path.resolve(fromDir)
  const { name: manifestName, manifest, raw } = findManifest(src)
  const edited = ownSumMatches(raw, manifest) === false
  let problem = null
  let extra = []
  try { verifyListed(src, manifest); extra = unlistedFiles(src, manifestName, manifest) } catch (error) { problem = error }
  // 反过来也核：包里实际有、清单里却没有的文件（清单被改过、或者有人往包里放了东西）。
  // 导入只按清单拷，这些文件会被悄悄丢掉；所以宁可校验不通过，也不放过。
  // 清单自己动过的，点出名来让人定；没列的里面有那三个的，还是不通过。
  const vital = edited ? Object.keys(MUST_LIST).filter((name) => extra.includes(name)) : []
  if (extra.length && (!edited || vital.length)) {
    problem = new Error('Files in the export that are not in ' + manifestName + ': ' + some(extra, ', ') + vital.map((name) => '. Without ' + name + ', ' + MUST_LIST[name][1]).join('')
      + '（导出目录里有 ' + extra.length + ' 个文件不在清单里：' + some(extra, '、') + '。导入只按清单拷，它们会被丢掉' + vital.map((name) => '；没有 ' + name + '，' + MUST_LIST[name][0]).join('') + '）')
  }
  if (!edited) {
    if (problem) throw problem
    return manifest
  }
  // 清单坏了，按它对出来的毛病就不一定是文件的毛病：先说清单，再把对出来的话带上
  const why = 'Checksum mismatch: ' + manifestName + '. This is the package manifest, and it was damaged or edited after the backup was made.（文件校验不通过：' + manifestName + '。它是备份包的清单，打好以后坏了，或者被改过）'
  if (problem) throw new Error(why + ' ' + String(problem.message || problem))
  const n = manifest.files.length
  throw Object.assign(new Error(why + ' ' + DOUBT.en(n, extra) + '（' + DOUBT.zh(n, extra) + '）'),
    { code: 'ARCHIVE_MANIFEST_MISMATCH', publicMessage: true, manifest, manifestName, unlisted: extra })
}

function verifyListed(src, manifest) {
  for (const f of manifest.files) {
    const n = String(f.name || '')
    const abs = safeJoin(src, n)
    if (!fs.existsSync(abs)) throw new Error('File missing from export: ' + n + '（导出缺少文件：' + n + '）')
    if (!inside(abs, src)) throw new Error('File link escapes export directory: ' + n + '（文件链接越出导出目录）')
    const buf = fs.readFileSync(abs)
    if (sha256(buf) !== f.sha256) throw new Error('Checksum mismatch: ' + n + '（文件校验不通过：' + n + '）')
    if (buf.length !== f.bytes) throw new Error('File size mismatch: ' + n + '（文件大小校验不通过）')
  }
}

// 包里实际有、清单里却没有的文件。
// 按原名逐项对账，不折叠大小写：不同的磁盘文件（比如 K.txt 和开尔文符号 K.txt）不能被当成同一个
function unlistedFiles(src, manifestName, manifest) {
  const listed = new Set(manifest.files.map((f) => String(f.name || '')))
  const extra = []
  const walk = (dir, rel) => {
    for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
      const next = rel ? rel + '/' + e.name : e.name
      if (!rel && e.name === manifestName) continue
      if (e.isDirectory() && !e.isSymbolicLink()) { walk(path.join(dir, e.name), next); continue }
      if (!listed.has(next)) extra.push(next)
    }
  }
  walk(src, '')
  return extra
}

// 剔前剔后的可见性核对用：JSONL 这一侧的经历行、五类事件行和封存日志
function jsonlVisibilityInputs(dir) {
  const recFile = path.join(dir, 'self-experience.jsonl')
  const records = fs.existsSync(recFile) ? readEntries(recFile).map((e) => e.row) : []
  const lines = []
  for (const spec of EVENT_OWNERS) {
    const file = path.join(dir, spec.name)
    if (!fs.existsSync(file)) continue
    for (const e of readEntries(file)) lines.push({ group: spec.name, text: e.text, row: e.row, keys: ownersOf(e.row, spec.keys) })
  }
  return { records, lines, seals: sealEvents.readAll(dir).rows }
}

function storeVisibilityInputs(dir) {
  const { events, seals } = readStoreEventLines(dir)
  return { records: (readStoreEntries(dir) || []).map((e) => e.row), lines: events, seals }
}

function importVisibility(dir) {
  const file = path.join(dir, 'self-experience.jsonl')
  const records = []
  if (fs.existsSync(file)) {
    for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
      if (!line.trim()) continue
      try { const one = classifyRow(JSON.parse(line)); if (one.ok) records.push(one) } catch { }
    }
  }
  const table = buildIdentityTable(records, tombstones.readAll(dir).rows)
  const state = sealState(table, sealEvents.lastActionsByExp(dir))
  return new Map([...state.byCur].map(([cur, one]) => [cur, one.isHidden]))
}

// 预检时不能在任一目录生成 SQLite 旁文件。immutable 看不到尚未合入的日志，有日志就不能据此放行。
function importIdentities(dir, seals) {
  const records = new Map()
  const add = (row) => {
    const one = classifyRow(row)
    if (!one.ok) throw new Error()
    records.set(one.cur, one)
  }
  for (const name of [RECORDS_FILE, DB_FILE, 'tombstones.jsonl', 'seal-events.jsonl']) {
    const file = path.join(dir, name)
    if (fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() && (!seals || !fs.existsSync(file))) throw new Error()
  }
  const file = path.join(dir, DB_FILE)
  if (fs.statSync(file, { throwIfNoEntry: false })) {
    if (['-wal', '-journal'].some((suffix) => fs.statSync(file + suffix, { throwIfNoEntry: false })?.size)) throw new Error()
    const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
    const db = new DatabaseSync(pathToFileURL(file).href + '?immutable=1', { readOnly: true })
    try {
      for (const row of db.prepare('SELECT json FROM records').all()) add(JSON.parse(row.json))
      if (seals) {
        const log = db.prepare("SELECT json FROM events WHERE kind = 'seal' ORDER BY seq").all()
        if (!log.every((r, i) => JSON.stringify(JSON.parse(r.json)) === JSON.stringify(seals.rows[i]))) throw new Error()
      }
    } finally { db.close() }
  }
  const recordsFile = path.join(dir, RECORDS_FILE)
  if (fs.statSync(recordsFile, { throwIfNoEntry: false })) {
    for (const entry of readEntries(recordsFile)) add(entry.row)
  }
  return records
}

function checkOtherHome(src, target) {
  let withdrawn = 0, sealed = 0
  const refuse = (message) => Object.assign(new Error(message
    + ' 请恢复到原库，或加 --allow-restoring-withdrawn-or-sealed true 允许这些经历重新可见。'
    + ' Restore to the original library or use --allow-restoring-withdrawn-or-sealed true to allow these experiences to reappear.'), { code: 'IMPORT_OTHER_HOME', publicMessage: true })
  try {
    const other = otherImportLibrary(target)
    if (!other) return
    const marks = tombstones.readAll(other)
    if (marks.bad) throw new Error()
    const seals = sealEvents.readAll(other)
    const actions = sealEvents.lastActions(seals, { strict: true })
    const live = importIdentities(other, seals)
    if (!marks.rows.length && !actions.size && ![...live.values()].some((row) => row.inline)) return
    const incoming = importIdentities(src)
    const state = sealState(buildIdentityTable([...live.values()], marks.rows), actions)
    // 已经撤回的行通常不在现库里了。包里的行内封存不算另一库的决定。
    const table = buildIdentityTable([...incoming.values()].map((row) => ({ ...row, inline: false })), marks.rows)
    const fallback = sealState(table, actions)
    for (const [id, row] of fallback.byCur) {
      if (row.retired) withdrawn++
      else if ((state.byCur.get(id) ?? row).isHidden) sealed++
    }
  } catch {
    throw refuse('无法核对另一默认库的撤回和封存，已停止导入。Cannot check withdrawals and seals in the other default library. Import stopped.')
  }
  if (withdrawn || sealed) throw refuse('备份中的经历在另一默认库已撤回 ' + withdrawn + ' 条、当前封存 ' + sealed + ' 条，已停止导入。'
    + ' In the other default library: ' + withdrawn + ' withdrawn, ' + sealed + ' sealed. Import stopped.')
}

// 恢复：先整包校验；目标已有数据时默认拒绝，force 会先把现有目录改名备份
//
// 崩溃窗口（2026-11 修）：rename(target→backup) 之后、rename(stage→target) 之前进程被强杀，
// 以前会只剩一个 pre-import-* 备份、记忆目录整个消失，只能人工认领。现在动手前先原子写
// <memDir>.import-journal.json（fsync），记录 target/backup/stage；同一函数入口以及
// exportArchive 入口都会先调 recoverImport：
// - 崩在两次 rename 之间：把备份改回 target，删除暂存目录，等这次 import 重新来；
// - 崩在装好之后、清日志之前：保留新目录与备份，只清日志；
// - 自动恢复失败时保留日志与产物，报错并指出日志路径（可恢复标识）。
export function importArchive(fromDir, memDir, opts = {}) {
  const entry = path.resolve(memDir)
  let target = entry
  // rename 会挪走联接本身。锁、日志、暂存和旧副本都得跟着真目录走。
  for (let dir = entry; ; dir = path.dirname(dir)) {
    const stat = fs.lstatSync(dir, { throwIfNoEntry: false })
    if (stat?.isSymbolicLink()) {
      try {
        if (!fs.statSync(dir).isDirectory()) throw new Error()
        if (dir === entry) target = realPath(entry)
      } catch {
        throw new Error('Import target link does not resolve to a directory.（导入目标联接断开或指向的目录不可读，拒绝导入。）')
      }
    }
    if (stat || path.dirname(dir) === dir) break
  }
  if (inside(fromDir, target) || inside(target, fromDir)) throw new Error('Import source and target directories must not overlap（导入源与目标目录不能互相包含）')
  if (opts.allowRestoringWithdrawnOrSealed !== true) checkOtherHome(fromDir, entry)
  // 代码审3-应改2：记下这次要新建的上级目录，导入没装上就把它们（仍是空的）删掉，不留新目录。
  // 合并 ③ 后要在拿外锁之前记：外锁是 <父目录>/.<目录名>.write.lock，拿锁时就会把上级目录建出来；
  // 也要在放锁之后删：锁还在时上级目录不是空的。
  const createdParents = []
  for (let dir = path.dirname(target); !fs.existsSync(dir); dir = path.dirname(dir)) {
    createdParents.push(dir)
    if (path.dirname(dir) === dir) break
  }
  try {
    const install = () => withOuterWriteLock(target, () => importArchiveLocked(fromDir, memDir, target, opts))
    return entry === target ? install() : withOuterWriteLock(entry, install)
  } finally {
    // 装上了的话目标目录就在里面，上级目录不空，不会被删；只删本次新建、现在还是空的，从最深的一层起
    for (const dir of createdParents) {
      try { if (fs.readdirSync(dir).length === 0) fs.rmdirSync(dir) } catch { }
    }
  }
}

function importArchiveLocked(fromDir, memDir, target, { force = false, allowRestoringWithdrawnOrSealed = false } = {}) {
  const recovery = recoverImport(target)
  if (recovery.action === 'in-progress') throw recoveryBusyError()
  if (recoveryNeedsAttention(recovery)) throw manualRecoveryError(recovery)
  const src = path.resolve(fromDir)
  const exists = fs.existsSync(target) && fs.readdirSync(target).length > 0
  let manifest
  let doubt = null   // 只有清单自己对不上、列着的文件都没坏：写明了 force 才收，回执里照实说
  try { manifest = verifyArchive(src) } catch (error) {
    if (error.code !== 'ARCHIVE_MANIFEST_MISMATCH') throw error
    if (!force) {
      error.message += ' To import it anyway, run the same command again with --force true' + (error.unlisted.length ? ' (files that are not in the manifest are left out)' : '') + '.'
        + (exists ? ' ' + memDir + ' already has data: it is kept next to it, renamed to *.pre-import-*, not deleted.' : '')
        + '（还要导入，就在同一条命令后面加 --force true' + (error.unlisted.length ? '，清单没列的文件不会带上' : '') + '。'
        + (exists ? '目标目录 ' + memDir + ' 里已经有数据：会先整个改名成 *.pre-import-* 留在旁边，不会删。' : '') + '）'
      throw error
    }
    doubt = error.unlisted
    manifest = error.manifest
  }
  if (exists && !force) throw new Error('Target already has data: ' + memDir + '. To overwrite, add --force true (the existing data is backed up first).（目标已有数据：' + memDir + '。确认覆盖请加 --force true（会先备份））')
  // 安装前，现有目录与备份两边都必须能证明封存历史没有分叉。
  assertImportStorage(target)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  const stage = fs.mkdtempSync(target + '.import-stage-')
  let backup = exists && force ? target + '.pre-import-' + stamp() + '-' + crypto.randomUUID() : ''
  let backupMoved = false
  let installed = false
  let removedEmpty = false
  let keepArtifacts = false
  try {
    for (const f of manifest.files) {
      const source = safeJoin(src, f.name)
      if (!inside(source, src)) throw new Error('File link escapes export directory: ' + f.name)
      const dest = safeJoin(stage, f.name)
      fs.mkdirSync(path.dirname(dest), { recursive: true })
      fs.copyFileSync(source, dest)
      const copied = fs.readFileSync(dest)
      if (copied.length !== f.bytes || sha256(copied) !== f.sha256) {
        throw new Error('Export changed during import: ' + f.name + '（导入期间备份内容发生变化）')
      }
    }
    // 备份这边核刚拷出来的，不在备份包里开库：WAL 模式的库（Node 22.5 以下打包时原样拷的）就算只读，一打开旁边也会
    // 多出 -shm、-wal，这个包以后再校验就成了「有清单外的文件」，好好的备份再也导不进去。
    assertImportStorage(stage)
    // 恢复旧备份会把擦除"撤销"：备份是擦除前打的，里面没有墓碑。导入时把现有目录的
    // 墓碑与审计账本并进新目录，否则记录回来了、撤回记录没了（验收抓到的）。
    // 现有目录的墓碑原文先记下来：切换目录之前再读一遍，这期间又有人撤回了就拒绝——
    // 不然新写的墓碑会跟着旧目录一起被换走，撤回过的正文却随备份回来（第三轮复核实测）。
    // 先按备份自身墓碑算一次，再与合并现有目录墓碑后的结果比较。
    // 先合并封存日志，后面的可见性核对全部使用合并后的历史。
    const liveSealFile = path.join(target, 'seal-events.jsonl')
    const liveSealAtMerge = mergeSealHistory(stage, target)
    const visibilityBeforeTombMerge = importVisibility(stage)
    const liveTombFile = path.join(target, 'tombstones.jsonl')
    const liveTombAtMerge = readTextOrNull(liveTombFile)
    for (const name of ['tombstones.jsonl', 'audit.jsonl']) {
      const live = path.join(target, name)
      if (!fs.existsSync(live)) continue
      const readLines = (file) => fs.readFileSync(file, 'utf8').split('\n').filter((line) => line.trim())
      const staged = fs.existsSync(path.join(stage, name)) ? readLines(path.join(stage, name)) : []
      const seen = new Set(staged)
      const merged = staged.concat(readLines(live).filter((line) => !seen.has(line)))
      fs.writeFileSync(path.join(stage, name), merged.join('\n') + (merged.length ? '\n' : ''), 'utf8')
    }

    const visibilityAfterTombMerge = importVisibility(stage)
    let wouldUnseal = 0
    for (const [cur, hiddenBefore] of visibilityBeforeTombMerge) {
      if (hiddenBefore && visibilityAfterTombMerge.get(cur) === false) wouldUnseal += 1
    }
    if (wouldUnseal) {
      throw Object.assign(new Error('合并墓碑会让 ' + wouldUnseal + ' 条导入经历从看不见变成看得见，拒绝导入。（IMPORT_WOULD_UNSEAL）'), { code: 'IMPORT_WOULD_UNSEAL', count: wouldUnseal })
    }

    // 但"恢复"不该把撤回过的经历带回来：要求忘掉的东西，不能靠翻出一份旧备份复活。
    // 哪些算撤回过、哪些事件跟着走，和撤回时同一套规则（withdrawal-plan.js）：当前 id 对上才算，
    // 只靠旧 id 对上的要用墓碑里的哈希核对是不是同一行；分不清就拒绝导入，不猜。
    // 封存事件和撤回时一样保留（只有 id、动作和理由）。没有要删的行就一个字节都不改。
    let skippedTombstoned = 0
    let skippedOrphanEvents = 0
    const purged = {}
    const removedIds = []
    {
      const tombFile = path.join(stage, 'tombstones.jsonl')
      if (fs.existsSync(tombFile)) {
        // 墓碑用正式的校验器读：有一行坏的，就说不清哪些撤回过——撤回时遇到坏墓碑会拒绝，导入也一样
        const marks = tombstones.readAll(stage)
        if (marks.bad > 0) {
          throw new Error('tombstones.jsonl has ' + marks.bad + ' bad lines (in the export or in the current directory), so it is unclear what was withdrawn. Import refused; fix those lines first.（tombstones.jsonl 有 ' + marks.bad + ' 行无法解析或不合格（在备份里或现有目录里），说不清哪些撤回过，拒绝导入；先修好再导入）')
        }
        if (marks.rows.length) {
          // 库（memory.sqlite）里也有同一批经历。先看它和 JSONL 对不对得上——必须在改 JSONL 之前看，
          // 改完字节数就变了。没法清理库（拿不到 node:sqlite、库坏了、缺表）就拒绝导入。
          let store = null
          if (fs.existsSync(path.join(stage, DB_FILE))) {
            if (!sqliteAvailable()) {
              throw new Error('This export contains ' + DB_FILE + ' and withdrawn experiences must be checked in it, but node:sqlite is not available here (needs Node >= 22.5). Import refused so withdrawn experiences cannot come back; retry with Node 22.5 or later.（备份里有 ' + DB_FILE + '，要核对里面有没有撤回过的经历，但这个 Node 拿不到 node:sqlite（需要 >= 22.5）。为了不让撤回过的经历借备份回来，拒绝导入；换 Node 22.5 以上再导入）')
            }
            try {
              store = eraseReadiness(stage)
            } catch (error) {
              throw new Error('Cannot check ' + DB_FILE + ' in this export for withdrawn experiences: ' + String(error && error.message ? error.message : error) + ' Import refused.（没法核对备份里的 ' + DB_FILE + '，拒绝导入）')
            }
          }
          const refuse = (why) => new Error(why + ' Import refused; nothing was changed.（' + why + '，拒绝导入，没有改动任何东西）')
          // 先把两个容器（JSONL、库）里的经历放在一起算一次归属，一个字节都不改；分得清再动手
          const recFile = path.join(stage, 'self-experience.jsonl')
          const lines = fs.existsSync(recFile) ? readEntries(recFile) : []
          let dbEntries = null
          if (store && store.present) {
            try {
              dbEntries = readStoreEntries(stage)
            } catch (error) {
              throw refuse('备份里的 ' + DB_FILE + ' 没法核对：' + String(error && error.message ? error.message : error))
            }
          }
          const plan = planJoint([{ name: 'jsonl', entries: lines }, ...(dbEntries ? [{ name: 'sqlite', entries: dbEntries }] : [])], marks.rows)
          // 只认能证明的：墓碑的键碰到了备份里的身份、又没按「当前 id + 第一行哈希」证明，就分不清，整次拒绝
          if (plan.uncertain) {
            throw Object.assign(refuse('有 ' + plan.uncertain + ' 条经历碰到了墓碑里的键，分不清是不是撤回过的那一条（当前 id 和第一行哈希证明不了）'), { code: 'IMPORT_TOMBSTONE_UNCERTAIN', count: plan.uncertain })
          }
          if (plan.pkConflicts) throw refuse(DB_FILE + ' 里有 ' + plan.pkConflicts + ' 条记录的主键和内容里的 id 对不上，又牵涉到撤回过的经历')
          const keys = plan.eventKeys
          // 代码审3-阻断2：要剔行时，事实文件里有坏行（解析不了或事实模块判不合格）就拒绝：
          // 坏行的 expId 说不清，剔完以后原本 fail closed 的事实读取可能直接放行。
          if (plan.removedIds.size) {
            const factFile = path.join(stage, 'fact-events.jsonl')
            const badFacts = fs.existsSync(factFile) ? readEntries(factFile).filter((e) => !e.row || !factValid(e.row)).length : 0
            if (badFacts) throw Object.assign(refuse('fact-events.jsonl 有 ' + badFacts + ' 行坏行，归属确认不了，剔掉撤回过的经历之后事实读取会变'), { code: 'IMPORT_FACTS_CORRUPT', count: badFacts })
          }
          // 剔前先记下每个身份、每行事件看不看得见；剔完在剔完的数据上再算一遍（下面）
          const visBefore = visibilityOf(...Object.values(jsonlVisibilityInputs(stage)), marks.rows)
          const storeBefore = dbEntries ? visibilityOf(...Object.values(storeVisibilityInputs(stage)), marks.rows) : null

          // 经历
          const doomedJ = plan.doomed.get('jsonl')
          if (doomedJ.size) {
            writeEntries(recFile, lines.filter((_, i) => !doomedJ.has(i)))
            skippedTombstoned = doomedJ.size
            purged['self-experience.jsonl'] = doomedJ.size
          }
          // 事件：后记、想起、没弄完按 id，联想按两头，事实键按 expId（键是两个容器合起来的）。认不出的坏行原样留着，交给 doctor。
          // 夜间整理的建议按 ids，牵涉到墓碑里任何一个键就剔（经历早就不在备份里、只剩建议的也剔），坏行说不清抄了谁，一起剔。
          const everWithdrawn = new Set([...keys, ...tombKeys(marks.rows)])
          for (const spec of [...EVENT_OWNERS, ...DERIVED_OWNERS]) {
            const file = path.join(stage, spec.name)
            if (!fs.existsSync(file)) continue
            const evLines = readEntries(file)
            const gone = spec.valid ? everWithdrawn : keys
            const kept = evLines.filter((e) => (!spec.valid || spec.valid(e.row)) && !ownersOf(e.row, spec.keys).some((id) => gone.has(id)))
            const removed = evLines.length - kept.length
            if (removed) {
              writeEntries(file, kept)
              skippedOrphanEvents += removed
              purged[spec.name] = removed
            }
          }
          // 库：同一套规则，在一个事务里删，删完重新算一遍，确认真的没了
          if (dbEntries) {
            let res
            try {
              res = purgeStore(stage, dbEntries, plan.doomed.get('sqlite'), keys, { refreshSources: store.fresh })
            } catch (error) {
              throw new Error('Cannot remove withdrawn experiences from ' + DB_FILE + ' in this export: ' + String(error && error.message ? error.message : error) + ' Import refused.（没法从备份里的 ' + DB_FILE + ' 剔掉撤回过的经历，拒绝导入）')
            }
            if (res.records) purged.sqliteRecords = res.records
            if (res.events) purged.sqliteEvents = res.events
            const left = storeLeftovers(stage, plan.removedIds, keys)
            if (left) throw new Error('Withdrawn experiences are still in ' + DB_FILE + ' after cleanup (' + left + ' rows). Import refused.（清理之后 ' + DB_FILE + ' 里还有 ' + left + ' 行属于撤回过的经历，拒绝导入）')
          }
          // 剔完再核一遍：任何身份、任何事件行，剔前看不见、剔后看得见，就拒绝导入（比如共用旧 id 剔掉一条后成了另一条的强旧 id）
          let reappeared = newlyVisible(visBefore, visibilityOf(...Object.values(jsonlVisibilityInputs(stage)), marks.rows))
          if (storeBefore) reappeared += newlyVisible(storeBefore, visibilityOf(...Object.values(storeVisibilityInputs(stage)), marks.rows))
          if (reappeared) {
            throw Object.assign(new Error('剔掉撤回过的经历之后，有 ' + reappeared + ' 条经历或事件会从看不见变成看得见，拒绝导入。（IMPORT_WOULD_UNSEAL）'), { code: 'IMPORT_WOULD_UNSEAL', count: reappeared })
          }
          for (const id of plan.removedIds) removedIds.push(id)
        }
      }
    }
    const loaded = loadAll(stage, { allowSealCorrupt: true, includeSealed: true, reason: 'backup:import-check' })

    // 恢复日志一旦指向暂存目录，重启就可能直接装上它。要同步的是合并封存、剔除撤回后的最终内容。
    try {
      syncFiles(stage, collectFiles(stage).map(f => f.name))
    } catch (cause) {
      throw new Error('导入暂存文件未能落盘，原目录未替换。检查可用空间和写权限后重试。（Could not save the staged import. The original directory is unchanged. Check disk space and permissions, then retry.）', { cause })
    }

    // 切换目录之前再核一次现有目录的墓碑：读过之后又有人撤回了，就别装了（新墓碑会被换走）。
    // 这只能缩小窗口、不能消除它：导入前先停掉所有写入。
    if (readTextOrNull(liveTombFile) !== liveTombAtMerge) {
      throw new Error('Something was withdrawn in the target directory while importing. Import refused; stop all writers and import again.（导入期间目标目录里又有经历被撤回，拒绝导入；先停掉所有写入再导入）')
    }
    if (typeof internals.beforeInstall === 'function') internals.beforeInstall(target, stage)
    if (readTextOrNull(liveSealFile) !== liveSealAtMerge) {
      throw Object.assign(new Error('导入期间现有目录的封存日志又变了，拒绝导入，不吞掉这次动作。（IMPORT_SEAL_LOG_CHANGED）'), { code: 'IMPORT_SEAL_LOG_CHANGED' })
    }

    // 动手改目录之前先落盘日志：从这一刻起任何崩溃都能自动找回旧数据
    writeImportJournal(target, { phase: 'prepared', backup, stage })
    if (exists && force) {
      fs.renameSync(target, backup)
      backupMoved = true
      fsyncDir(path.dirname(target))
      // 旧目录挪走之后，按路径写的人就写不进去了：这时再核一次墓碑，能接住「上一次核对到挪走之间」刚写下的撤回。
      // 对不上就走下面的回滚，把旧目录原样挪回去（第四轮复核：这段窗口原来只靠文档里的「先停写」）。
      // 已经打开着文件、还没写完的人仍然接不住，所以导入前停掉所有写入的要求不变。
      if (readTextOrNull(path.join(backup, 'tombstones.jsonl')) !== liveTombAtMerge) {
        throw new Error('Something was withdrawn in the target directory while importing. Import refused; stop all writers and import again.（导入期间目标目录里又有经历被撤回，拒绝导入；先停掉所有写入再导入）')
      }
      if (readTextOrNull(path.join(backup, 'seal-events.jsonl')) !== liveSealAtMerge) {
        throw Object.assign(new Error('换目录时封存日志发生变化，已回滚导入。（IMPORT_SEAL_LOG_CHANGED）'), { code: 'IMPORT_SEAL_LOG_CHANGED' })
      }
      writeImportJournal(target, { phase: 'backup-moved', backup, stage })
    } else if (fs.existsSync(target)) {
      // rmdir only accepts an empty directory; concurrent new data is preserved.
      fs.rmdirSync(target)
      removedEmpty = true
      fsyncDir(path.dirname(target))
    }
    // 回归测试用：旧目录已挪走、新目录还没装上的这段窗口（审23-阻断4）。生产默认 null
    if (typeof internals.beforeRename === 'function') internals.beforeRename(target, stage)
    fs.renameSync(stage, target)
    installed = true
    fsyncDir(path.dirname(target))
    removeImportJournal(target)
    const receipt = {
      ok: true,
      files: manifest.files.length,
      restoreTo: memDir,
      backup,
      counts: { experiences: loaded.length },
      skippedTombstoned,
      skippedOrphanEvents,
      purged,
      removedIds,
      recovered: recovery.recovered,
      recoveredFrom: recovery.recovered ? recovery.action : '',
      ...(allowRestoringWithdrawnOrSealed === true ? { allowRestoringWithdrawnOrSealed: true } : {}),
      ...(doubt ? {
        manifestMismatch: true,
        unlisted: doubt,
        warning: '这一份是在清单对不上的情况下导入的：' + DOUBT.zh(manifest.files.length, doubt) + (doubt.length ? '没列的没有导入。' : '') + '跑一次体检看看条数，再重新打一份备份。'
          + ' Imported although the package manifest does not match its own checksum. ' + DOUBT.en(manifest.files.length, doubt) + (doubt.length ? ' Those were not imported.' : '') + ' Run the health check, look at the counts, and make a new backup.'
      } : {})
    }
    // 文件身份随恢复而变。只报告实际读到的过期，不替用户修改签名。
    if (fs.existsSync(path.join(target, DB_FILE))) {
      try { readSnapshot(target) } catch (error) {
        if (error.code === 'STORAGE_STALE') {
          receipt.needsResign = true
          receipt.warning = (receipt.warning ? receipt.warning + ' ' : '')
            + 'SQLite 读取会报过期（STORAGE_STALE）。停写后对恢复的记忆目录运行 then-later resign-storage <新的记忆目录> --write，逐行一致才重签。'
            + ' SQLite reads will report stale data. Stop writers and run then-later resign-storage <new-memory-dir> --write on the restored memory directory. Only matching rows can be re-signed.'
        }
      }
    }
    return receipt
  } catch (error) {
    // 只要还没装好新目录，就把旧目录滚回去。日志第二次写盘失败也走这里，
    // 不能因为“日志没写成功”就把已经移到备份里的旧目录留在外面。
    if (!installed && backupMoved) {
      try {
        fs.renameSync(backup, target)
        backupMoved = false
        fsyncDir(path.dirname(target))
      } catch (rollbackError) {
        // 回滚也失败：保留日志和暂存目录，下一次 recoverImport 还能把备份装回去
        keepArtifacts = true
        throw new Error(
          'Import failed and restoring the backup also failed. The import journal kept the recovery information: '
          + importJournalPath(target) + '（导入失败，备份也还原失败。恢复信息保留在日志里：' + importJournalPath(target) + '）'
          + ' [' + String(error?.message || error) + '; ' + String(rollbackError?.message || rollbackError) + ']'
        )
      }
    }
    if (!installed && removedEmpty) {
      // 目标原本是空目录（rmdir 已经删掉）。保留完整暂存目录和日志，下次 recoverImport 会装回去
      keepArtifacts = true
      throw new Error(
        'Import failed after removing the empty target directory; the staged copy was kept for automatic recovery: '
        + importJournalPath(target) + '（导入失败。完整暂存副本已保留，下次导入会自动恢复：' + importJournalPath(target) + '）'
        + ' [' + String(error?.message || error) + ']'
      )
    }
    throw error
  } finally {
    if (!keepArtifacts) {
      try { fs.rmSync(stage, { recursive: true, force: true }) } catch { }
      // 成功、回滚成功、或根本没动过目录时，日志已无意义；失败且保留产物时上面会置 keepArtifacts
      if (!installed) removeImportJournal(target)
      // 新建的上级目录由 importArchive 在放开外锁之后清理（见上面）
    }
  }
}

// 并发回归测试只在这里制造一次真实写入；生产默认 null。
export const internals = { beforeInstall: null, beforeRename: null }
