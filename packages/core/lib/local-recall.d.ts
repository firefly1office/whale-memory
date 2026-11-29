import type { AsOf } from './self-experience.js'
export interface LocalRecallResult {
  status: 'related' | 'unmatched'
  items: Array<{ id: string; method: 'verified' | 'local-model'; passages: Array<{ source: string; text: string }> }>
}
export function recallLocal(dir: string, query: string, options: {
  port: number; context?: string; asOf?: AsOf; limit?: number; review?: 'grounded' | 'contrast' | 'premise'
}): Promise<LocalRecallResult>
