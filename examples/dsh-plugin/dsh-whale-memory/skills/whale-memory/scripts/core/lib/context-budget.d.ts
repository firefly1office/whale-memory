import type { Experience } from './self-experience.js'
export function renderHitsForContext(hits: readonly Experience[], opts: { query: string; budgetChars: number; excerptChars?: number; lang?: 'en' | 'zh'; now?: Date }): { text: string; included: string[]; omitted: { id: string; reason: 'budget' }[] }
