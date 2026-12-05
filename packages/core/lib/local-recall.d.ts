import type { AsOf, Experience } from './self-experience.js'
export interface LocalRecallResult {
  status: 'related' | 'unmatched'
  items: Array<{ id: string; method: 'verified' | 'local-model'; passages: Array<{ source: string; text: string }> }>
}
export function recallLocal(dir: string | (() => Experience[]), query: string, options: {
  port: number; model?: string; context?: string; asOf?: AsOf; limit?: number; review?: 'grounded' | 'contrast' | 'premise' | 'event'; deep?: boolean
}): Promise<LocalRecallResult>
