/** 这一行是不是想象抽屉的行（imagined 严格等于 true） */
export function isImaginedRow(row: unknown): boolean
/** 这份输入是不是从想象抽屉来的（带 imagined: true，或带 imagining 字段） */
export function carriesImagined(input: unknown): boolean
export const NOT_AN_EXPERIENCE: string
