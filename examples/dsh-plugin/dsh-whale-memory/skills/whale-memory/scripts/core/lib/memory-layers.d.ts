import type { Experience, AsOf } from './self-experience.js'
export type Layer = 'working' | 'episodic' | 'reflective' | 'then' | 'later'
export interface LayerOptions {
  layer?: Layer | 'all'
  backend?: 'file' | 'sqlite'
  asOf?: AsOf
  allows?: (row: Experience) => boolean
}
export const layers: Layer[]
export function resolveRecallLayer(query: string, layer?: Layer | 'all', context?: string): Layer | 'all'
export function visibleEvents(dir: string, options?: LayerOptions): Experience[]
export function readLayers(dir: string, options?: LayerOptions): Array<{
  id: string
  sourceIds: string[]
  fields: Array<{ layer: Layer; source: string; text: string; at: string }>
}>
