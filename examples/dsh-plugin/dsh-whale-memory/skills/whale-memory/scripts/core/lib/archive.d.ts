export const FORMAT: 'whale-memory-export'
export function sha256(buf: Uint8Array | string): string
export function stamp(): string
export function collectFiles(root: string): Array<{ name: string; abs: string }>
/** a 是否等于 b 或在 b 里面（解析现存父目录的真实路径，含目录链接） */
export function inside(a: string, b: string): boolean
/** 返回导出文件的绝对路径。目标位于记忆目录内或与库文件同一身份时抛错。 */
export function exportFilePath(memDir: string, file: string): string
/** 越界路径（正反斜杠、绝对路径、盘符、..）抛错 */
export function safeJoin(root: string, name: string): string

export interface ArchiveManifest {
  format: 'whale-memory-export'
  version: number
  exportedAt: string
  files: Array<{ name: string; bytes: number; sha256: string }>
  counts: Record<string, number>
  /** 清单自己的校验值：整份清单把这 64 位换成 0 以后的 SHA-256。0.46.0 和更早打的包没有 */
  manifestSha256?: string
}

export function exportArchive(memDir: string, outDir: string, opts?: { name?: string }): { ok: true; dir: string; files: number; bytes: number; counts: Record<string, number> }
/** 只有清单自己对不上、列着的文件都没坏时，verifyArchive 和没给 force 的 importArchive 抛的错 */
export interface ArchiveManifestMismatch extends Error {
  code: 'ARCHIVE_MANIFEST_MISMATCH'
  /** 动过的那份清单；列着的文件都核过 */
  manifest: ArchiveManifest
  /** 清单的文件名：manifest.json 或 whale-memory-export.json */
  manifestName: string
  /** 包里有、清单没列的文件 */
  unlisted: string[]
}

export interface ImportReceipt {
  ok: true
  files: number
  restoreTo: string
  /** 目标目录里原有的数据挪到了哪；原来没有就是空串 */
  backup: string
  counts: { experiences: number }
  /** 允许另一默认库撤回或封存的经历重新可见 */
  allowRestoringWithdrawnOrSealed?: true
  /** SQLite 读取会报 STORAGE_STALE，warning 给出重签命令 */
  needsResign?: true
  /** 下面两项只在「清单对不上、给了 force」时有 */
  manifestMismatch?: true
  /** 包里有、清单没列的文件，没有导入 */
  unlisted?: string[]
  warning?: string
}

/**
 * 整包校验，清单自己也核；不对就抛错并说清是哪个文件。旧包的清单没有自己的校验值，只核文件。
 * 只有清单自己对不上、列着的文件都没坏时，抛的是 ArchiveManifestMismatch。
 */
export function verifyArchive(fromDir: string): ArchiveManifest
/**
 * 先校验并暂存完整副本，再替换；force 保留旧目录备份，替换报错时尝试还原。源与目标不得互相包含。
 * 只有清单自己对不上、列着的文件都没坏的包，也要给 force 才收，回执带 manifestMismatch 和 warning。
 */
export function importArchive(fromDir: string, memDir: string, opts?: { force?: boolean; allowRestoringWithdrawnOrSealed?: boolean }): ImportReceipt

/** 这个目录是备份包、或者在备份包里头：返回包的目录和清单的文件名；不是就返回 null。会写目录的命令动手前先问。目录不在就抛错 */
export function packageAround(dir: string): { root: string; manifestName: string } | null

/** 导入日志的路径：和目标目录同级，名字带 .import-journal.json */
export function importJournalPath(memDir: string): string

/** 导入是否中断，含旧目录挪走后目标又被另建的冲突。只看，不恢复 */
export function importInterrupted(memDir: string): boolean

export interface ImportRecovery {
  /** 这一次真的把数据恢复回来了（in-progress / 待人工处理时为 false） */
  recovered: boolean
  /** 走到哪一步：no-journal / restored-backup / installed-stage / kept-target / restore-failed … */
  action: string
  target: string
  journal: string
  backup: string
  /** 恢复失败或目标冲突时说明卡在哪 */
  error?: string
  stage?: string
}

/** 恢复被打断的导入（断电/崩溃后调用）：能自动恢复就恢复，不能就保留日志和产物等人工处理 */
export function recoverImport(memDir: string): ImportRecovery
