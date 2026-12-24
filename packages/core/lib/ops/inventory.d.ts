import type { FileCategory } from '../storage-files.js'
export { CATEGORIES, CATEGORY_LABELS, KNOWN_FILES, classifyName, classifyEntry } from '../storage-files.js'
export type { FileCategory } from '../storage-files.js'

export interface InventoryFile {
  /** 相对记忆目录的名字（只看第一层） */
  name: string
  type: 'file' | 'dir' | 'link' | 'other'
  category: FileCategory | 'unknown'
  /** 一句话说明；认不出时是空字符串 */
  what: string
  /** 文件的字节数；已知目录是里面文件的总字节数；认不出的目录、符号链接、条目太多的目录是 null */
  bytes: number | null
}

export interface Inventory {
  /** 目录读不出来时为 false */
  ok: boolean
  error: string | null
  files: InventoryFile[]
  /** 认不出的名字（不删不动，留给人看） */
  unknown: string[]
  /** 要备份的几类里是符号链接的条目（相对路径，已知目录里面的链接也算）：whale-memory backup 不会打包链接指向的内容 */
  links: string[]
  /** bytes 只是数得出大小的那些之和；unmeasured 是这一类里数不出大小的条目数 */
  totals: Record<FileCategory | 'unknown', { count: number; bytes: number; unmeasured: number }>
}

/** 一条经历都没有、却有事件指着没撤回过的经历（真丢了，不是全新目录）时，返回这些事件文件的名字；否则空数组 */
export function eventsWithoutRecords(dir: string, opts?: { storeHas?: boolean | null }): string[]
/** 盘点一个记忆目录。只读：只 readdir / lstat，不读文件内容 */
export function inventory(dir: string): Inventory
/** 字节数写成人读的样子；不是数字时返回 '?' */
export function formatBytes(n: number | null): string
