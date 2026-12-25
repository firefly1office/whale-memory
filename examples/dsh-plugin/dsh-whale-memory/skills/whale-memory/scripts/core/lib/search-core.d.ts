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
  /** groups 的下标；包含全部正分组，不受 searchRows 的 limit 截断。用上向量时每一组都在里面。 */
  ranking: number[]
  /** 给了 meaning 才有。 */
  vectors?: SearchVectorsState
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
  /** 字面分。只在同一次查询里比大小；换问句、换版本都不能比，别拿固定的数当门槛。用上向量时，名次不只看它。 */
  score: number
  /** 问句里的词对上了多少（0 到 1，少见的词占得多）。只靠单个的字对上的组是 0，靠同义词对上的也可能是 0；问句里没有两个字以上的词时是 null。 */
  cover: number | null
  /** 这组里最像问句的那一段，跟问句的余弦，四位小数。用上向量时才有。换个模型、换批记忆，高低都会变，别拿固定的数当门槛。 */
  similarity?: number
  from: string | null
  to: string | null
  episode: string | null
  records: SearchOutputRecord[]
  omitted: string[]
  /** 最多 2 条，跟 text 同序（按时间从旧到新）；没有附块时没有这个键。不在名次里，不是答案。 */
  after?: SearchAfterRecord[]
}

/**
 * 按意思找用没用上。没用上的那次，结果跟不给向量时一样。
 * missing：看得见的记录里，还有 missing 段没有这个模型的向量；model：存的向量是别的模型算的，或者跟问句的长短不一样；
 * language：这个模型不认得问句这种话（中文，或者英文）；no-hit：问句的词一处都没对上，照旧是没找到。
 */
export type SearchVectorsState =
  | { used: true }
  | { used: false; reason: 'missing'; missing: number }
  | { used: false; reason: 'model' | 'language' | 'no-hit' }

export interface SearchRowsResult {
  status: 'none' | 'ok' | 'partial'
  text: string
  moreGroups: number
  /** 跟 text 同序：按时间从旧到新，不是按相关性。相关性名次见每项的 rank。 */
  items: SearchItem[]
  /** 给了向量才有。 */
  vectors?: SearchVectorsState
}

/** 按意思找要的两样：问句的向量；拿记录 id 和一段字，给出那段字的向量，没有就给 undefined。向量都要先归一。 */
export interface SearchMeaning {
  query: ArrayLike<number>
  of(id: string, text: string): ArrayLike<number> | undefined
  /** 算向量的模型认不认得问句这种话；false 就照字面排。不给当认得。 */
  known?: boolean
  /** 存着的向量跟问句的是不是同一个模型算的；false 就照字面排。不给当是。 */
  same?: boolean
}

/** 附块用的 df 上限 K（每个具体词元最多出现在几组里才算数）。 */
export const LATER_K: number

/** 一条后记有没有可交付的字段（跟 projectRecord 同一套判断）。 */
export function laterNoteHasContent(note: any): boolean
export function projectRecord(row: any): ProjectedRecord
/** 一条记录拿去算向量的几段：当时写的合成一段，每条后记各一段。assistant 说的一段都没有。field 是这一段里打头的那一栏。 */
export function passagesOf(projected: ProjectedRecord): Array<{ field: SearchField; text: string }>
export function scoreTexts(texts: string[], query: string): ScoreTextsResult
export function rankAll(rows: any[], query: string, meaning?: SearchMeaning | null): RankAllResult
export function searchRows(rows: any[], query: string, options?: {
  limit?: number
  maxChars?: number | null
  packing?: 'v2' | 'top1whole'
  meaning?: SearchMeaning | null
} & (
  | { lang?: 'zh' | 'en', noteVariant?: 'A' | 'B' }
  | { lang: 'en', noteVariant: 'N1' }
)): SearchRowsResult
