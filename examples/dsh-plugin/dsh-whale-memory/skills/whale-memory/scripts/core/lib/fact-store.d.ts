export type FactProvenance = 'self-report' | 'reported' | 'tool-observation' | 'user-confirmed' | 'bot-inference' | 'roleplay'
export type Fact = Record<string, unknown> & { provenance?: FactProvenance }
export function loadFacts(dir: string): Fact[]
export function saveFacts(dir: string, facts: Fact[], options?: { supersede?: boolean }): { added: number; updated: number }
export function confidenceOf(fact: Fact, options?: { now?: number }): number
export function relevantFacts(facts: Fact[], query: string, options?: { limit?: number; includeInferred?: boolean }): Fact[]
export function renderFactsLine(facts: Fact[], options?: { lang?: 'zh' | 'en' }): string
