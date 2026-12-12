/** text：一条最多几个字；listDefault / listMax：list 默认给几条、最多给几条（all 也一样）；lineBytes：一行最多读多少字节，超过算坏行；warnBytes：体检提醒的线；indexBytes：一次读了超过这么多字节的新内容就存索引 */
export const LIMITS: { readonly text: number; readonly listDefault: number; readonly listMax: number; readonly lineBytes: number; readonly warnBytes: number; readonly indexBytes: number }
/** list 结果里的固定说明 */
export const NOTE: string

export interface ImaginedItem {
  id: string
  imagined: true
  text: string
  /** 写下那天（不是事情发生的日子） */
  writtenDay: string
  status: 'open' | 'letgo'
  /** 放下那天；只在 status 为 letgo 时有 */
  letGoDay?: string
}

type ImaginedFailCode = 'DRAWER_HAS_BAD_LINES' | 'DRAWER_OWNERSHIP_UNCLEAR'
type Fail = { ok: false; error: string; code?: ImaginedFailCode; bad?: number }

/** 只在认得出的一对一会话里可用；同一句还开着时重复写是 noop。抽屉读不出来时抛（code: EVENTS_UNREADABLE / DRAWER_NOT_REGULAR_FILE） */
export function leaveImagined(dir: string, opts: { chatKey: string; text: string }): { ok: true; id: string; writtenDay: string; noop: false } | { ok: true; id: string; noop: true } | Fail
/** 放下：默认不再显示，查看全部时还在；原文不删 */
export function letGoImagined(dir: string, opts: { chatKey: string; id: string }): { ok: true; id: string; noop: boolean } | Fail
/**
 * 默认只给还想着的；all=true 连放下的一起给。一次最多 limit 条（默认 LIMITS.listDefault，最多 LIMITS.listMax），
 * 给最近写下的那几条、页内按写下的先后排。more 为 true 时把 next 当 before 传回来，拿更早的一页。
 * total 是符合条件的总条数。limit 不是 1 到 listMax 的整数、before 不是抽屉里的 id 时返回 { ok: false }。
 */
export function listImagined(dir: string, opts: { chatKey: string; all?: boolean; limit?: number; before?: string }): { ok: true; imagined: true; note: string; items: ImaginedItem[]; total: number; more: boolean; next: string | null } | Fail
/** 认不出的行数（行坏 + 顺序坏），只给数字；从头读整份文件，不看也不写索引 */
export function badLines(dir: string): number
/** 抽屉文件有多大（字节），没有这个文件是 0；只看大小，不打开文件。是链接、是目录时抛 */
export function drawerBytes(dir: string): number
export function eventsFile(dir: string): string
/** 抽屉的索引文件（0.41 起；位置和状态，没有正文，删了自动重建） */
export function indexFile(dir: string): string
export const internals: { FILE: string; INDEX: string }
