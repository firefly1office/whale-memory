import type { Layer, LayerOptions } from './memory-layers.js'
export type BatchEmbedder = (texts: string[]) => Promise<number[][]>
export interface DualOptions extends LayerOptions {
  port: number
  model?: string
  embed?: BatchEmbedder
  context?: string
  deep?: boolean
}
export function localEmbedder(port: number, model?: string): BatchEmbedder | undefined
export function recallDual(dir: string, query: string, options: DualOptions): Promise<{
  status: 'related' | 'unmatched'
  route?: 'event' | 'fusion'
  items: Array<{ id: string; layer: Layer; passages: Array<{ source: string; text: string; at: string }> }>
}>
