export interface RestoreCheckItem {
  name: string
  ok: boolean
  detail: string
}

export interface RestoreCheckReport {
  ok: boolean
  /** 不可恢复 / 可恢复（…） / 可恢复，且与原数据一致 / 可恢复，但与原数据有差异 */
  verdict: string
  from: string
  checks: RestoreCheckItem[]
  /** 给了 data 时：不一致的地方（只有 id、文件名和字段名，最多 50 条） */
  diffs?: Array<{ id: string; field: string }>
  notes?: string[]
  /** 原数据读不了时的错误（这时只是没法比对，不算备份坏了） */
  compareError?: string
}

/** 恢复演练：校验整包 → 导入到临时目录读一遍 →（给了 data 时）逐条比对原数据。不改原数据。 */
export function restoreCheck(opts: { from: string; data?: string }): RestoreCheckReport
/**
 * 命令行入口：打印 JSON、设置 process.exitCode 并返回它。
 * 0 可恢复且一致 / 1 不可恢复 / 2 可恢复但与原数据有差异。
 */
export function main(argv: string[]): 0 | 1 | 2
