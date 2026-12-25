import type { SearchIndexDocument } from './search-tokens.js'

export type SearchFieldKind = 'text' | 'scene' | 'thought' | 'feeling' | 'quote' | 'quoteSource' | 'laterThought' | 'laterFeeling'

export interface SearchField {
  kind: SearchFieldKind
  text: string
  laterIndex?: number
  laterAt?: string | null
}

export interface ProjectedRecord {
  hasContent: boolean
  fields: SearchField[]
  meta: {
    id: string
    source: string
    episode: string | null
    /** 合法 state.at 或顶层 at 的原字符串；不转换为其他时区。 */
    when: string | null
    speaker: 'user' | 'assistant' | null
    turn: string | null
  }
}

export interface ScoreTextsResult {
  keys: string[]
  legacyQuery: boolean
  docs: SearchIndexDocument[]
  df: Map<string, number>
  legacyDf: Map<string, number>
  n: number
  avgdl: number
  scores: number[]
}

export interface RankedGroup {
  episode: string | null
  rowIndexes: number[]
  tf: Map<string, number>
  legacyTf: Map<string, number>
  len: number
  score: number
}

export interface RankAllResult {
  keys: string[]
  legacyQuery: boolean
  groups: RankedGroup[]
  df: Map<string, number>
  legacyDf: Map<string, number>
  n: number
  avgdl: number
  /** groups 的下标；包含全部正分组，不受 searchRows 的 limit 截断。 */
  ranking: number[]
}

export interface SearchOutputRecord {
  id: string
  when: string | null
  truncated?: true
  fields: SearchField[]
  /** 这条引用的记录里，在它写下之后又添了后记的那几条；没有就没有这个键。只是事实，不表示这条就错了 */
  refsUpdated?: Array<{ id: string; count: number; latest: string }>
}

/**
 * 「比这组晚、跟这组相连」的一条记录（只有中文 searchMemory 才有，且只用原有结果装满后剩下的字数预算）。
 * 它不在相关性名次里，只表示字面（words）或引用（refs）上跟这组相连，不是答案，也不一定是同一件事。
 */
export interface SearchAfterRecord {
  id: string
  when: string | null
  /** words：有相同的具体字词；refs：这条回想引用了这组里的某条记录。 */
  via: 'words' | 'refs'
  /** words：这组的锚点记录 id；refs：被引用的那条记录 id。都是这组自己的记录。 */
  linkedFrom: string
  fields: SearchField[]
  /** 这条引用的记录里，在它写下之后又添了后记的那几条；没有就没有这个键。只是事实，不表示这条就错了 */
  refsUpdated?: Array<{ id: string; count: number; latest: string }>
}

export interface SearchItem {
  /** 相关性名次，1 最相关。items 本身按时间从旧到新排，要按相关性取用就按 rank 升序排。 */
  rank: number
  /** 只在同一次查询里比大小；换问句、换版本都不能比，别拿固定的数当门槛。 */
  score: number
  /** 问句里的词对上了多少（0 到 1，少见的词占得多）。只靠单个的字对上的组是 0，靠同义词对上的也可能是 0；问句里没有两个字以上的词时是 null。 */
  cover: number | null
  from: string | null
  to: string | null
  episode: string | null
  records: SearchOutputRecord[]
  omitted: string[]
  /** 最多 2 条，跟 text 同序（按时间从旧到新）；没有附块时没有这个键。不在名次里，不是答案。 */
  after?: SearchAfterRecord[]
}

export interface SearchRowsResult {
  status: 'none' | 'ok' | 'partial'
  text: string
  moreGroups: number
  /** 跟 text 同序：按时间从旧到新，不是按相关性。相关性名次见每项的 rank。 */
  items: SearchItem[]
}

/** 附块用的 df 上限 K（每个具体词元最多出现在几组里才算数）。 */
export const LATER_K: number

/** 一条后记有没有可交付的字段（跟 projectRecord 同一套判断）。 */
export function laterNoteHasContent(note: any): boolean
export function projectRecord(row: any): ProjectedRecord
export function scoreTexts(texts: string[], query: string): ScoreTextsResult
export function rankAll(rows: any[], query: string): RankAllResult
export function searchRows(rows: any[], query: string, options?: {
  limit?: number
  maxChars?: number | null
  packing?: 'v2' | 'top1whole'
} & (
  | { lang?: 'zh' | 'en', noteVariant?: 'A' | 'B' }
  | { lang: 'en', noteVariant: 'N1' }
)): SearchRowsResult
