export interface EvidenceWindow { offset: number; end: number; text: string }
export function evidenceWindows(text: string, query: string, matched: Iterable<string>, maxChars: number, maxWindows?: number): { windows: EvidenceWindow[]; matchedWindowChars: number; excerptChars: number }
