import type { Layer, LayerOptions } from './memory-layers.js'
export type BatchEmbedder = (texts: string[]) => Promise<number[][]>
export interface DualOptions extends LayerOptions {
  port: number
  model?: string
  embed?: BatchEmbedder
  context?: string
  deep?: boolean
}
/**
 * 两样都没给是 undefined，只给一样、端口不对抛错。signal 中止了，手上的请求就停下；不给也只等 30 秒。
 * 服务回的不是 2xx，抛的错带 status（状态码）和 tooLong（正文里说了字太长）。
 */
export function localEmbedder(port: number, model?: string): ((texts: string[], signal?: AbortSignal) => Promise<number[][]>) | undefined
export function recallDual(dir: string, query: string, options: DualOptions): Promise<{
  status: 'related' | 'unmatched'
  route?: 'event' | 'fusion'
  items: Array<{ id: string; layer: Layer; passages: Array<{ source: string; text: string; at: string }> }>
}>
