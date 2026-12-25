import type { SearchRowsResult } from './search-core.js'

export type SearchErrorCode =
  | 'SEARCH_ARG_INVALID'
  | 'SEARCH_BACKEND_UNSUPPORTED'
  | 'SEARCH_ALLOWS_INVALID'
  | 'SEARCH_STORE_UNREADABLE'
  | 'SEARCH_STORE_BUSY'
  | 'SEARCH_EMBED_FAILED'
  | 'SEARCH_INTERNAL'

/** 交给宿主 allows 的那一份：每行一份全新的拷贝，整份深冻结。 */
export interface SearchAllowsRow {
  readonly id: string
  readonly source?: unknown
  readonly chatKey?: string | null
  readonly at?: unknown
  readonly day?: unknown
  readonly kind?: unknown
  readonly state?: unknown
}

export interface SearchMemoryOptions {
  /** 必填。宿主的可见性判断：必须同步返回严格的 true 或 false。只有一段对话的宿主传 () => true。 */
  allows: (row: SearchAllowsRow) => boolean
  /** 1–20，默认 10 */
  limit?: number
  /** ≥ 2000 的整数，或 null（不限）；默认中文 16000、英文 32000 */
  maxChars?: number | null
  /** YYYY-MM-DD（本机时区当天结束），或带时区的完整时间；null 当没传 */
  asOf?: string | null
  lang?: 'zh' | 'en'
  /**
   * 问句的向量，跟 embedKind 一起给：先后就按字面、意思各一半排，结果多一个 vectors 说用没用上。
   * 库里那一头要先用 refreshVectors 算好，差一段，这一次就照字面排。
   */
  vector?: ArrayLike<number>
  /** 算 vector 的模型的名字，跟 refreshVectors 用同一个 */
  embedKind?: string
}

export const SEARCH_ERROR_MESSAGES: Readonly<Record<SearchErrorCode, string>>
export function searchError(code: SearchErrorCode): Error & { code: SearchErrorCode }

/** 要算向量的字：现在没封存、没撤回、出处也看得见的每一条，一段一个。哪个会话的都在里面。 */
export function searchablePassages(dir: string): Array<{ id: string; text: string }>

/** 实验层：随时可能改名、改参数。出错时抛带 code（SearchErrorCode）的 Error。 */
export function searchMemory(dir: string, query: string, options?: SearchMemoryOptions): SearchRowsResult
