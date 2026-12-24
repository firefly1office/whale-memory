/**
 * 从一句话里抽事实（规则兜底）；返回空数组表示没抽到。
 * 除了「我的朋友叫 X」这类关系，subject 都是空的：这件事关于谁要调用方填。不填的话，存的时候按 personId 分人，但渲染出来都是「你」。
 */
export function extractFacts(text: string, meta?: { personId?: string; chatKey?: string; ts?: number; sourceId?: string }): Array<{ kind: string; value: string; subject: string; text: string; ts: number; personId: string; chatKey: string; sourceId: string }>
/** 合并：同 kind+value 留一条，记次数与最新时间 */
export function mergeFacts(facts: Array<Record<string, unknown>>): Array<Record<string, unknown>>
/** 渲染成一行 */
export function renderFact(fact: Record<string, unknown>): string
