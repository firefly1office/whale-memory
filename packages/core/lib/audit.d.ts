import type { AsOf, Experience, StorageBackendName } from './self-experience.js'

/** 审计行：只记 id 与动作，绝不记正文（召回只留查询的 sha256） */
export interface AuditRow {
  at: string
  /** 谁（self / owner / host……） */
  actor: string
  /** read / recall / erase（新增动作算兼容） */
  action: string
  ids: string[]
  note: string
  /** 上一个上链行的封印；这条之前没有上链的行时是 64 个 0（GENESIS）。旧行没有这个字段 */
  prev?: string
  /** 本行的封印：SHA-256({ at, actor, action, ids, note, prev })。旧行没有这个字段 */
  hash?: string
}

export const ACTIONS: readonly string[]
/** note 上限（字）：审计只记动作，不记正文 */
export const LIMIT_NOTE: number
/** 链的起点：64 个 0 */
export const GENESIS: string
/** 算一行的封印（只认 at / actor / action / ids / note / prev 六个字段） */
export function seal(row: AuditRow): string
export function eventsFile(memDir: string): string
export function isValid(r: unknown): r is AuditRow
/** 查询的 sha256：审计只留这个指纹，不留原文 */
export function queryHash(query: unknown): string
export function record(memDir: string, row: { at?: string; actor: string; action: string; ids?: string[]; note?: string }): AuditRow
export function read(dir: string, opts?: { since?: string | Date | null; until?: string | Date | null; action?: string; actor?: string }): AuditRow[]
/** 坏行数（只数，不把整份读进内存） */
export function badLines(dir: string): number
/** 走一遍哈希链。ok 为 false 时 brokenLine 是断在第几行（从 1 数），reason 说明是怎么断的 */
export function verifyChain(dir: string, opts?: { expectHead?: string | null }): {
  ok: boolean
  lines: number
  chained: number
  unchained: number
  /** unchained 里出现在第一条上链行之后的：旧版本混写的，或后插的伪造行，链分不出来 */
  unchainedAfterChain: number
  /** 链开始以后又从起点重新开始的段数：导入另一个库的备份时会这样；每段各自核过 */
  restarts: number
  brokenLine: number | null
  reason: string
  head: string
}
/** 现在的链尾：最后一个上链行的封印（没有就是 GENESIS）。抄到别处，以后拿来验 */
export function chainHead(dir: string): string
/** 读一条并留 read 审计（找不到也留；返回 null） */
export function readRecord(dir: string, id: string, opts?: { actor: string; note?: string; backend?: StorageBackendName; asOf?: AsOf; includeSealed?: boolean; reason?: string }): Experience | null
/** 召回一次并留 recall 审计（只留查询哈希 + 命中 id） */
export function recall(dir: string, query: string, opts?: {
  actor: string
  note?: string
  limit?: number
  backend?: StorageBackendName
  includeSealed?: boolean
  /** includeSealed 时必须给（非空） */
  reason?: string
  ranker?: 'literal' | 'hybrid' | null
  gate?: 'cover' | 'legacy'
  mode?: 'strict' | 'loose'
  asOf?: AsOf
}): Experience[]
export function noteRead(dir: string, opts: { actor: string; ids?: string[]; note?: string }): AuditRow
export function noteRecall(dir: string, opts: { actor: string; ids?: string[]; query?: string; note?: string }): AuditRow
export const internals: { FILE: string }