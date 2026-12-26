export interface BackupOptions {
  /** 数据根目录（下面有 plugin-data/ 的那一层） */
  data: string
  /** 备份目录：不能在数据根里面，数据根也不能在它里面 */
  out: string
  /** 只留最近几份（0 = 全部留着），默认 7，最多 365 */
  keep?: number
}

export interface BackupResult {
  ok: true
  /** 这一次打出来的备份包目录（memory-backup-<时间>） */
  dir: string
  files: number
  bytes: number
  counts: Record<string, number>
  /** 轮换后还留着的备份（目录名，从新到旧） */
  kept: string[]
  /** 这一次轮换删掉的备份（只会是本工具建的 memory-backup-*） */
  removed: string[]
  /** 只在旧包的事件缺失或无法核对时，给出因此保留的份数 */
  keptForEvents?: number
  /** 主文件缺失而事件还在，或经历、封存核不上而保留了旧备份时提醒 */
  warning?: string
}

/** 打一份带 manifest 与 SHA-256 的备份包，打完立刻校验，再按 keep 轮换。参数不对就抛错。 */
export function backup(opts: BackupOptions): BackupResult
/** 命令行入口：打印 JSON；失败时 process.exitCode = 1。返回退出码。 */
export function main(argv: string[]): 0 | 1
