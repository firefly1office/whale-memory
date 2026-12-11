export const LIMITS: { readonly text: number }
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
/** 默认只给还想着的；all=true 连放下的一起给 */
export function listImagined(dir: string, opts: { chatKey: string; all?: boolean }): { ok: true; imagined: true; note: string; items: ImaginedItem[] } | Fail
/** 认不出的行数（行坏 + 顺序坏），只给数字 */
export function badLines(dir: string): number
export function eventsFile(dir: string): string
export const internals: { FILE: string }
