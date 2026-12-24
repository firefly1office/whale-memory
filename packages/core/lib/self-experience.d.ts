export type Weight = 'important' | 'normal' | 'minor'

export interface Quote {
  text: string
  source?: string
}

export interface LaterEntry {
  at: string
  day?: string
  thought: string
  reason?: string
  /** 她后来再想起时的感觉（0.12 起）；当时的感觉在 then.feeling 里，永远不动 */
  feeling?: string[]
}

/** 出处 / 反向引用里的一条：指路用的一句话摘要 */
export interface ExperienceBrief {
  id: string
  day?: string
  text?: string
  /** 出处指向的经历找不到了（例如只恢复了部分文件） */
  missing?: boolean
  /** 那条经历她封存了：不给摘要 */
  sealed?: boolean
  /** 只在 refsInfo 里：引用它的这条写下之后，它又添了几条后记，最近一条是什么时候。没添就没有这个键 */
  laterSince?: { count: number; at: string; day: string }
}

/** 「翻回那天的自己」：2026-11-15（截到那天本地时间的最后一刻）、完整 ISO 时间或 Date */
export type AsOf = string | Date | null

export interface Experience {
  id: string
  chatKey?: string
  at: string
  day: string
  author?: string
  source?: string
  kind: string
  weight: Weight
  then: {
    text: string
    scene?: string
    feeling?: string[]
    thought?: string
    unfinished?: string
    quote?: Quote | null
    state?: Record<string, unknown> | null
    /** 这条是从哪几件事想到的（经历 id，写入时校验过存在） */
    refs?: string[]
  }
  later: LaterEntry[]
  /** 由 then.refs 派生：出处的摘要 */
  refsInfo?: ExperienceBrief[]
  /** 反向引用：后来有哪些回想把这条写进了出处 */
  citedBy?: ExperienceBrief[]
  /** 用 asOf 读出来时，截到的那一刻（ISO） */
  viewAsOf?: string
  /** 她封存了这件事（0.13 起）：不会被召回、不进醒来块，但还在 */
  sealed?: {
    at: string
    day: string
    note: string
    /** 用 asOf 读时：这条是在那一刻**之后**才封存的（各展示路径照样过滤；点名读会说明是"后来封存的"） */
    afterAsOf?: boolean
  }
  /**
   * 事后联想（0.14 起）：她亲手连起来的另一件事，两头都能看到。
   * 全量视图里另一头封存着时只给 { id, sealed: true }，没有 day / linkDay / reason / text（默认视图里这种项整条去掉）
   */
  links?: Array<(ExperienceBrief & { reason: string; linkDay: string; sealed?: undefined }) | { id: string; sealed: true }>
  /** 这一天落在她起过名字的哪段日子里（0.14 起） */
  chapters?: Array<{ id: string; name: string }>
  recalls?: number
  lastRecalledAt?: string
  matchedIn?: Array<'then' | 'quote' | 'later'>
  /** 支持这次检索命中的可见原文。具体属性由 detail 单独核对。 */
  hybridMatch?: 'passage' | 'verified' | 'semantic'
  hybridEvidence?: { field: 'then' | 'quote' | 'later'; source: string; text: string }
  /** 没弄完的事后来怎么样了：done=想通，shelved=先放下，reopen=又接着想 */
  unfinishedState?: {
    id: string
    at: string
    day: string
    choice: 'done' | 'shelved' | 'reopen'
    note: string
    /** 完整的选择历史，按追加顺序 */
    history: Array<'done' | 'shelved' | 'reopen'>
  }
  /** recall 返回：是哪几条后记让这条被想起 */
  matchedLater?: LaterEntry[]
  /** recall({ graphExpand: true }) 补进来的条目才有：因为哪几条种子、什么关系想到它（基础命中不带） */
  via?: {
    /** 指到它的基础命中 id，按基础命中排名列全 */
    seeds: string[]
    /** 一共几条种子指到它 */
    seedCount: number
    /** 最强的那个关系（refs > link > chapter） */
    kind: 'refs' | 'link' | 'chapter'
    view?: 'full'
  }
  /** 0.10.0 之前的旧 id（只在唯一对应时出现）；用它也能 revise / currentView */
  formerId?: string
  status?: string
  legacy?: boolean
}

export const LIMITS: Record<string, number>

/** 读哪个容器：file（默认，JSONL）或 sqlite（memory.sqlite；拿不到 node:sqlite、没迁移、迁移后 JSONL 又变过都会抛错，不静默退回 file） */
export type StorageBackendName = 'file' | 'sqlite'

/**
 * 默认视图（0.43 起）：现在封存着的经历不返回（asOf 回看也一样），别的记录上指向它的 then.refs / refsInfo / citedBy / links 一并去掉；
 * 封存日志有坏行抛 SEAL_EVENTS_CORRUPT。includeSealed: true + reason（非空）= 全量视图（封存的带 sealed 标记），
 * 只有 includeSealed 没有 reason 抛 SEALED_REASON_REQUIRED。
 */
export function loadAll(dir: string, opts?: { asOf?: AsOf; allowSealCorrupt?: boolean; allowCorrupt?: boolean; backend?: StorageBackendName; includeSealed?: boolean; reason?: string }): Experience[]

/**
 * 逐条读：不建全量数组，内存只跟一份小索引走（id / 日子 / 前 24 字 / 封存），产出的每条与 loadAll 逐字段相同。
 * 代价是要把经历文件读两遍（跨行字段要看"别处有哪些 id"）。backend='sqlite' 时退回整库快照（结果相同，没有内存收益）。
 * 同一经历文件追加时只交出原快照的行。默认视图遍历中检测到文件替换、截短、
 * 同长度改写或封存日志、墓碑变化时抛 MEMORY_CHANGED，需从头重试。
 */
export function iterate(dir: string, opts?: { asOf?: AsOf; backend?: StorageBackendName; allowCorrupt?: boolean; allowSealCorrupt?: boolean; includeSealed?: boolean; reason?: string }): AsyncGenerator<Experience, void, unknown>

/** 分页游标：after 收上一页最后一个 id，也收 page 自己给的 { id, n }（文件里有重复 id 时才用得上 n） */
export type PageCursor = string | { id: string; n?: number }

/**
 * 游标分页：after 给上一页最后一个 id，不给就是第一页。
 * 每页与 loadAll 的对应切片逐条相同；索引按文件 size+mtime+asOf 认库，连翻同一份文件只建一次。
 * 找不到 id，或从首次出现算起的第 n 行已对不上该 id 时，抛 PAGE_CURSOR_UNKNOWN。
 */
export function page(dir: string, opts?: { limit?: number; after?: PageCursor | null; asOf?: AsOf; backend?: StorageBackendName; allowCorrupt?: boolean; allowSealCorrupt?: boolean; includeSealed?: boolean; reason?: string }): Promise<{
  rows: Experience[]
  next: { id: string; n: number } | null
  hasMore: boolean
  total: number
}>

/** 经历文件里解析不了的行数：展示路径遇到坏行会 fail closed，这个用于诊断和"先备份再修复" */
export function badLines(dir: string): number

/** 写路径的后端选项（S4 起；不传 = 原来那条 file 路径，零行为变化） */
export interface WriteOptions {
  /** 写哪个容器：file（默认）或 sqlite（要求已迁移，否则抛 STORAGE_NOT_MIGRATED）。两个容器都会写，JSONL 为准。 */
  backend?: StorageBackendName
}

export function addExperience(dir: string, opts: {
  text: string
  scene?: string
  /** 数组，或逗号分隔的字符串（, ， 、）；去空白、去重 */
  feeling?: string[] | string
  thought?: string
  unfinished?: string
  /** 直接给一段字等于 { text } */
  quote?: Quote | string | null
  weight?: Weight
  kind?: string
  state?: Record<string, unknown> | null
  source?: string
  /** 出处：数组，或逗号分隔的字符串；引用不存在的经历会抛错，整条不写 */
  refs?: string[] | string
}, writeOpts?: WriteOptions): Experience & { /** JSONL 已写成、库没写上（③ 3.1） */ storeStale?: true }

/** 最近记过的相近一条（只给没封存的；正文只给开头一段） */
export interface SimilarRecent {
  id: string
  at: string
  day: string
  secondsAgo: number
  /** 0–1，Dice 系数（中日韩按相邻两字、拉丁字母按词） */
  score: number
  excerpt: string
}

export interface SimilarCheckOptions {
  /** 只看最近多久写下的，毫秒，默认 10 分钟 */
  windowMs?: number
  /** 相似度门槛 (0, 1]，默认 0.30 */
  threshold?: number
  /** 窗口里最多比最近几条，默认 50 */
  maxCompare?: number
  /** 摆出来的原文最多几个字，默认 80 */
  excerptChars?: number
}

/**
 * 实验层（0.42）：写之前看一眼最近有没有记过相近的一条。有就不写，返回那一条；
 * confirm=true 时不比，直接写。similar=false 关掉比较。addExperience 本身行为不变。
 */
export function addExperienceChecked(dir: string, opts: Parameters<typeof addExperience>[1],
  checkOpts?: WriteOptions & { confirm?: boolean; similar?: SimilarCheckOptions | false; now?: Date }
): { written: true; row: Experience; storeStale?: true } | { written: false; similar: SimilarRecent }

/** 业务写失败的统一形状（统一身份 ② 2.2）：一律带 code；error 只回显调用方给的值 */
export interface WriteFail { ok: false; code: string; error: string }

/** storeStale：JSONL 已经写成、库没写上（③ 3.1），这一笔照样算生效 */
export function reviseExperience(dir: string, opts: { id: string; thought: string; reason?: string; feeling?: string[] | string }, writeOpts?: WriteOptions):
  | { ok: true; id: string; at: string; feeling?: string[]; storeStale?: undefined }
  | { ok: true; storeStale: true }
  | WriteFail

/** opts.query：把这次想起用的查询一起记下来（默认空串） */
export function markRecalled(dir: string, id: string, opts?: WriteOptions & { query?: string }): boolean

/** 默认视图：现在封存着的点名也返回 null；includeSealed + reason 才给 */
export function currentView(dir: string, id: string, opts?: { asOf?: AsOf; backend?: StorageBackendName; includeSealed?: boolean; reason?: string }): Experience | null

export function recall(dir: string, query: string, opts?: {
  /** 非负安全整数，默认 3。0 不返回命中，非法上限抛 RangeError。 */
  limit?: number
  minOverlap?: number
  /** 基础命中每个 id 记一次，事件归首行。命中封存行时在写入前报 EXPERIENCE_NOT_FOUND。 */
  mark?: boolean
  minRatio?: number
  mode?: 'strict' | 'loose'
  /** 在那天的自己里找；不能和 mark 一起用 */
  asOf?: AsOf
  /** 默认不召回她封存了的经历；只在"她自己要翻"时打开，必须同时给 reason */
  includeSealed?: boolean
  /** includeSealed 时写明用途（非空），否则抛 SEALED_REASON_REQUIRED */
  reason?: string
  /** strict 用哪套门槛：cover（默认，0.17 起）或 legacy（0.16 及以前，结果逐条一致） */
  gate?: 'cover' | 'legacy'
  /** 读哪个容器（默认 file）。mark=true 时同一笔先写 JSONL，再写库。 */
  backend?: StorageBackendName
  /** 匹配/排序方式：literal（默认，0.23.0 及以前的行为不变；null/undefined 也按 literal）或 hybrid（BM25 + 字符 n-gram + 小同义词表，实验性）。
   * verified 为实验模式，仅查未封存的原文，不能与 graphExpand 或 includeSealed 同用。
   * hybrid 和 verified 下 mode / minOverlap / minRatio / gate 都不参与，空查询返回空。 */
  ranker?: 'literal' | 'hybrid' | 'verified' | 'embed' | null
  /** 上一轮查询（字符串或数组），给多轮追问用；字面检索拼到查询前面，混合检索只用它排序 */
  context?: string | string[] | null
  /** 图扩展（1 跳），默认 false：不传时结果与以前逐条相同。打开后只填 limit 剩下的名额，
   * 补进来的排在基础命中之后（不插队），带 via；封存 / asOf 同样生效 */
  graphExpand?: boolean
}): Experience[]

/** 事后联想：两条都必须存在、必须写理由；同一对（不分方向）只连一次 */
export function linkExperiences(dir: string, opts: { from: string; to: string; reason: string }):
  | { ok: true; noop: false; from: string; to: string; at: string }
  | { ok: true; noop: true }
  | WriteFail

/** 封存 / 解封：不删除任何东西；重复同一个动作是 noop */
export function setSealed(dir: string, opts: { id: string; sealed?: boolean; note?: string; dryRun?: boolean }, writeOpts?: WriteOptions): {
  ok: true
  dryRun?: true
  /** 管理操作例外（① 1.9）：可以带解析出的当前 id */
  id?: string
  sealed?: boolean
  at?: string
  noop?: boolean
  storeStale?: true
} | WriteFail

/** lang：'zh'（默认）或 'en'，只换标签，她写下的内容原样 */
/** 传进来的条目带 sealed 标记时默认返回空串；includeSealed: true 才渲染（读的那一步已经写过 reason） */
export function renderTwoPart(entry: Experience | null, opts?: { now?: Date; lang?: 'zh' | 'en'; excerpt?: { query: string; maxChars: number }; includeSealed?: boolean }): string

export interface PendingLegacyEvents {
  /** 几条旧经历共用的旧 id */
  id: string
  /** 可能的归属（当前 id） */
  candidates: string[]
  later: number
  recalls: number
}

/** 默认视图：涉及看不见的经历的歧义组不报；includeSealed + reason 给完整清单 */
export function pendingLegacyEvents(dir: string, opts?: { includeSealed?: boolean; reason?: string }): PendingLegacyEvents[]

export function setUnfinishedState(
  dir: string,
  opts: { id: string; choice: 'done' | 'shelved' | 'reopen'; note?: string }
):
  | { ok: true; noop: false; id: string; at: string; choice: string }
  | { ok: true; noop: true; choice: string }
  | WriteFail

export interface RecallContextItem {
  id: string
  day: string
  text: string
  thought: string
  weight: Weight
  raw: Experience
}

/** 宿主拿用户原话自动召回用。默认 gate 为 cover，max 默认 1，与 recall 的 limit 同样校验。 */
export function recallForContext(dir: string, query: string, opts?: { max?: number; gate?: 'cover' | 'legacy' }): RecallContextItem[]

export const internals: {
  WEIGHTS: Set<Weight>
  FILE: string
  /** 一行原样 → 归一化后的经历（旧格式补 id / formerId）；给擦除复用同一套口径 */
  normalize: (row: unknown) => Experience | null
  /** 0.10 之前没有 id 的旧行，按内容推出稳定 id */
  legacyId: (row: Record<string, unknown>) => string
}

/** Inclusive local calendar days, applied before the limit. Hidden count covers the full asOf view. */
/**
 * 默认视图（id 点名也一样），不带 sealedHidden。includeSealed + reason：全量视图，另给 sealedHidden——
 * 全量视图里按「那一刻」的口径封存着的条数（翻回那天时不数 afterAsOf 的），不受 from / to / limit 影响；点名读时不给
 */
export function readTimeline(dir: string, opts?: { from?: string; to?: string; asOf?: AsOf; backend?: StorageBackendName; limit?: number; id?: string; includeSealed?: boolean; reason?: string }): { rows: Experience[]; sealedHidden?: number }
