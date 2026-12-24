import fs from 'node:fs'
import path from 'node:path'

export const IMPORT_JOURNAL_FORMAT = 'whale-memory-import-journal'

export function importJournalPath(memDir) {
  return path.resolve(String(memDir || '')) + '.import-journal.json'
}

export function readImportJournal(target) {
  let row
  try { row = JSON.parse(fs.readFileSync(importJournalPath(target), 'utf8')) } catch { return null }
  if (!row || row.format !== IMPORT_JOURNAL_FORMAT) return null
  if (row.target && path.resolve(String(row.target)) !== target) return null
  return row
}

// 只认 target 旁边、名字符合导入产物的兄弟目录，避免被篡改的日志指向任意路径
function siblingArtifact(target, candidate, prefix) {
  if (typeof candidate !== 'string' || !candidate) return ''
  const resolved = path.resolve(candidate)
  if (path.dirname(resolved) !== path.dirname(target)) return ''
  if (!path.basename(resolved).startsWith(path.basename(target) + prefix)) return ''
  return resolved
}

export function scanInterruptedSiblings(target) {
  const parent = path.dirname(target)
  const base = path.basename(target)
  let entries
  try { entries = fs.readdirSync(parent, { withFileTypes: true }) } catch { return { backups: [], stages: [] } }
  const pick = (suffix) => entries
    .filter((e) => e.isDirectory() && e.name.startsWith(base + suffix))
    .map((e) => path.join(parent, e.name))
    .sort()
  return { backups: pick('.pre-import-'), stages: pick('.import-stage-') }
}

export function journalArtifacts(target, journal) {
  const backup = siblingArtifact(target, journal.backup, '.pre-import-')
  const stage = siblingArtifact(target, journal.stage, '.import-stage-')
  return { backup, stage, backupExists: Boolean(backup) && fs.existsSync(backup), stageExists: Boolean(stage) && fs.existsSync(stage) }
}

const hasPair = (target) => {
  const { backups, stages } = scanInterruptedSiblings(target)
  return backups.length > 0 && stages.length > 0
}

// 暂存还在就没有装完。旧目录也在旁边时，同名目标只能是另外建出来的。
export function interruption(target, exists) {
  if (fs.existsSync(importJournalPath(target))) {
    if (!exists) return 'missing'
    const journal = readImportJournal(target)
    if (journal) {
      const { backupExists, stageExists } = journalArtifacts(target, journal)
      return backupExists && stageExists ? 'conflict' : ''
    }
    // 日志读不懂（坏了，或者整个目录搬过家）就看旁边：两样都在才算没装完。光是日志不对，目录是好的，不拦
    return hasPair(target) ? 'conflict' : ''
  }
  if (exists) return ''
  return hasPair(target) ? 'missing' : ''
}

export function importInterrupted(memDir) {
  const target = path.resolve(String(memDir || ''))
  return Boolean(interruption(target, fs.existsSync(target)))
}

export const conflictMessage = '导入中断，目标目录和日志对不上。停写，保留日志、旧目录和暂存目录。核实目标是另建的，先将它另存并移开，再重跑导入。（Import interrupted. Stop writers and keep the journal, backup and stage. If the target was recreated, save it separately and move it aside, then rerun the import.）'
