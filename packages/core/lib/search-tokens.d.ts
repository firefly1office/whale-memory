/** 主动查询档的内部同义词表；原句和替换变体都参与检索。 */
export const SYNONYMS: Array<[string, string]>
export const STOP_EN: Set<string>
export const ENGLISH_QUALIFIERS: Set<string>
export const ENGLISH_QUESTION_WORDS: Set<string>
export const ENGLISH_FUNCTION_WORDS: Set<string>
/** 中文里只起语法作用的单字；只由它们组成的 n-gram 不进索引。 */
export const FUNCTION_CHARS: Set<string>
/** 中文里不带信息的常用词（什么、时候、觉得……）：不进索引；`memory_search` 拆单字之前也先从问句里拿掉。 */
export const GRAM_STOP: Set<string>

export interface LegacyTokenSpan {
  token: string
  /** 原文 UTF-16 区间，含 start、不含 end。 */
  start: number
  end: number
}

export interface IndexedTokens {
  tokens: string[]
  legacyTokens: string[]
  len: number
}

export interface SearchIndexDocument {
  tf: Map<string, number>
  legacyTf: Map<string, number>
  len: number
}

export interface SearchIndex {
  docs: SearchIndexDocument[]
  df: Map<string, number>
  legacyDf: Map<string, number>
  n: number
  avgdl: number
}

export function variantsOf(query: string): string[]
export function tokensOf(text: string): string[]
export function indexTokensOf(text: string): IndexedTokens
export function legacyTokensOf(text: string): string[]
export function legacyTokenSpans(text: string): LegacyTokenSpan[]
export function skipEnglishRankingToken(word: string): boolean
export function buildIndex(texts: string[]): SearchIndex
export function idfOf(index: SearchIndex, token: string): number
export function bm25Scores(index: SearchIndex, tokens: Iterable<string>, options?: { legacy?: boolean | null }): number[]
