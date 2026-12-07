import type { Experience } from './self-experience.js'
import type { EvidenceWindow } from './evidence-windows.js'
import type { RecallOptions } from './recall-explain.js'
export interface RecallCandidate {
  id: string; day: string; score: number; matched: string[]; cover: number; evidence: EvidenceWindow[]; status: 'unconfirmed'
}
export function recallWithCandidates(dir: string, query: string, opts?: RecallOptions & { k?: number; floor?: number }): { hits: Experience[]; candidates: RecallCandidate[] }
