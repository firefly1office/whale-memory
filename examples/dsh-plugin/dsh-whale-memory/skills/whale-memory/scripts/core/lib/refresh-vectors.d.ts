/** 收一批字，还一批向量，一段一个，长短一样。算不出就抛错。可以是 Promise。 */
export type EmbedPassages = (texts: string[]) => ArrayLike<number>[] | Promise<ArrayLike<number>[]>

export interface RefreshVectorsOptions {
  /** 会拿到库里全部没封存的原文：接外面的服务，就等于把它们发出去。 */
  embed: EmbedPassages
  /** 模型的名字，跟 searchMemory 的 embedKind 用同一个；换了名字全部重算。 */
  embedKind: string
  /** 这回最多算几段，不给就全算。 */
  max?: number
}

export interface RefreshVectorsResult {
  /** 这回添了几段 */
  added: number
  /** 清掉几行：封存了、撤回了的，换了模型的，坏了的 */
  removed: number
  /** 这回有几段算不出来 */
  failed: number
  /** 还差几段，算不出来的也在里面。是 0，按意思找才用得上 */
  missing: number
  /**
   * 这个模型认不认得中文、英文：头一回用它，每种拿十对意思一样的短句考，模型没换就不再考。
   * 哪种是 false，那种话的问句就照字面排。只拦得住完全不认得的。
   */
  languages: { zh: boolean; en: boolean }
}

/**
 * 实验层：随时可能改名、改参数。补算按意思找要用的向量，存在记忆目录的 vectors.jsonl；封存了、撤回了的顺手清掉。
 * 参数不对、库读不出来、写锁等不到、向量服务不通，抛带 code（SearchErrorCode）的 Error；盘满、没权限照原样抛系统的错。
 */
export function refreshVectors(dir: string, options: RefreshVectorsOptions): Promise<RefreshVectorsResult>
