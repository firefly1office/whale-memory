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
/** 整包校验，清单自己也核；不对就抛错并说清是哪个文件。旧包的清单没有自己的校验值，只核文件 */
export function verifyArchive(fromDir: string): ArchiveManifest
/** 先校验并暂存完整副本，再替换；force 保留旧目录备份，替换报错时尝试还原。源与目标不得互相包含。 */
export function importArchive(fromDir: string, memDir: string, opts?: { force?: boolean }): { ok: true; files: number; restoreTo: string; backup: string; counts: { experiences: number } }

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
