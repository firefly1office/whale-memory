export interface EraseRemoved {
  /** 删掉了几行经历（重复 id 的副本会一起删） */
  records: number
  later: number
  recall: number
  unfinished: number
  link: number
  /** expId 指向这条经历的事实事件 */
  fact: number
  /** 涉及这条经历的夜间整理建议（consolidate-events.jsonl）；没有删到时不带这个字段 */
  consolidate?: number
  /** 夜间整理建议里解析不了、说不清抄了谁的坏行：一起删掉几行；没有时不带这个字段 */
  consolidateBad?: number
  /** 这条经历的向量（meaning-vectors.v1.jsonl）；没有删到时不带这个字段 */
  vectors?: number
  /** meaning-vectors.v1.jsonl 里解析不了、说不清是谁的坏行：一起删掉几行；没有时不带这个字段 */
  vectorsBad?: number
  /** 文件里同一个 id 出现多次时，除第一行外多删了几行 */
  duplicates?: number
  /** 目录里有 memory.sqlite 时，是否也删了库里的副本 */
  sqlite: boolean
  sqliteRecords: number
  sqliteEvents: number
}

interface EraseReceipt {
  ok: true
  id: string
  /** 撤回时间（ISO 8601）；alreadyGone 且从没写过墓碑时是空串 */
  at: string
  actor: string
  reason: string
  removed: EraseRemoved
  /**
   * 只在没清干净时出现：memory.sqlite 里的行已经删掉、接口读不到，但文件没能重写
   * （别的连接占着、磁盘满），被删的字节可能还在。停掉别的读者，用同一个 id 再撤一次就会补做。
   */
  storeResidue?: true
  /**
   * 记忆目录里这次撤回管不到、可能有正文的副本（重签前的库副本、迁移临时库、*.rolled-back-*）的文件名；没有就不带这个字段。
   * 库不替你删，确认用不着以后手动删。名字是 *.tmp-* 的是没清掉的临时文件：被别的程序占着的，放开以后再撤一次就会清；
   * 再撤还在，就是里面有现用文件没有的行（多半是迁移断电时别的进程刚写的），先核对、把缺的补回去，再手动删。
   */
  leftoverCopies?: string[]
  /** 列不出来、没核清副本的目录。目录可读后用同一个 id 再撤一次。 */
  uncheckedDirectory?: string
  /** 没核清副本时的重试提示。 */
  warning?: string
  /**
   * 这次改写过的文件里，旧内容还有别的名字指着的（硬链接，比如你自己做的快照）；没有就不带这个字段。
   * 撤回只换掉记忆目录里的这一个名字，那一份没动，里面还有正文。库不去找它，也不删。
   */
  hardLinked?: string[]
}

export type EraseResult = EraseReceipt & ({
  alreadyGone: false
  tombstone: true
  hash: string
  /** 是否重新删掉了与旧墓碑匹配的记录 */
  resurrected: boolean
  cleaned?: never
  auditFailed?: never
} | ({
  alreadyGone: true
  /** 这次补清的行数，含残留事件、夜间整理建议和 SQLite 副本，详见 removed */
  cleaned: number
  auditFailed: false
  resurrected?: never
} & ({ tombstone: true; hash: string } | { tombstone: false; hash: undefined })))

/**
 * 整条撤回：记录 + later / recall / unfinished / link / fact 事件和涉及它的夜间整理建议物理删除，seal 事件保留，
 * 成功后在 tombstones.jsonl 留一块墓碑（id / 时间 / 原因 / 哈希，不含正文）。
 *
 * 幂等；坏行 / 读不出来 / SQLite 副本删不了都整次拒绝（不许只删一半）。
 * 只由宿主在"她本人或用户明确要求"时调用；库不自动擦除。
 */
export function eraseExperience(dir: string, opts: { id: string; reason: string; actor: string; now?: Date | string }): EraseResult
export declare const internals: {
  RECORDS: string
  EVENT_FILES: { name: string; keys: string[]; valid(row: unknown): boolean; derived?: true }[]
  EVENT_FILE_NAMES: string[]
  beforeDelete: null | ((dir: string, info: {
    id: string
    identity: { cur: string; S: Set<string>; W: Set<string>; raws: Set<string>; retired: boolean }
    basis: null | { cur: string; curHeldBy: string[]; own: string[]; shared: string[] }
  }) => void)
  auditRecord: typeof import('./audit.js').record
}
