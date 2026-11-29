import type { BatchEmbedder } from './dual-recall.js'
import type { Experience } from './self-experience.js'
import type { Layer } from './memory-layers.js'
export function createActiveMemory(dir: string, options: {
  chatKey: string; allows: (row: Experience) => boolean
  port: number; embed?: BatchEmbedder; now?: () => number
}): (event: { turn: number; trigger: 'wake' | 'message'; text?: string; context?: string }) => Promise<{
  block: string; reason: string; id?: string; source?: string; layer?: Layer
}>
