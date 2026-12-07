import type { Experience, recall } from './self-experience.js'
export type RecallOptions = NonNullable<Parameters<typeof recall>[2]>
export interface RecallTrace {
  ranker: NonNullable<RecallOptions['ranker']>
  mode: NonNullable<RecallOptions['mode']>
  gate: NonNullable<RecallOptions['gate']>
  visible: number
  counts: { noOverlap: number; belowGate: number; cutByLimit: number }
  nearMisses: { id: string; day: string; reason: 'below-cover' | 'below-overlap' | 'cut-by-limit' | 'hybrid-rejected'; cover: number; matched: string[]; required: number; score: number }[]
}
export function explainRecall(dir: string, query: string, opts?: RecallOptions & { maxNearMisses?: number }): { hits: Experience[]; trace: RecallTrace }
