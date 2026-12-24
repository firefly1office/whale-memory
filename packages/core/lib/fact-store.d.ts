export type FactProvenance = 'self-report' | 'reported' | 'tool-observation' | 'user-confirmed' | 'bot-inference' | 'roleplay'
export type Fact = Record<string, unknown> & { provenance?: FactProvenance }
export function loadFacts(dir: string): Fact[]
/** bad：文件里看不懂的行数，这些行原样留在文件里；没有就不带 */
export function saveFacts(dir: string, facts: Fact[], options?: { supersede?: boolean }): { added: number; updated: number; bad?: number }
export function confidenceOf(fact: Fact, options?: { now?: number }): number
export function relevantFacts(facts: Fact[], query: string, options?: { limit?: number; includeInferred?: boolean }): Fact[]
export function renderFactsLine(facts: Fact[], options?: { lang?: 'zh' | 'en' }): string
