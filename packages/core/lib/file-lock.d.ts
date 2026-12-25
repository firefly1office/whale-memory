export function withFileLock<T>(lockPath: string, fn: () => T, opts?: { timeoutMs?: number }): T

/** 原子写文件（临时文件 + fsync + rename）：写成功返回目标路径，失败抛错且不留临时文件 */
export function writeFileAtomic(file: string, data: string | Uint8Array): string

/** 把目录项落到盘上（改名、建文件之后用）。Windows 上做不到，静默跳过；不抛错 */
export function fsyncDir(dir: string): void

/** 等锁超时抛出的消息原文（库把异常吞成 { ok:false, error } 时，上层只剩这句话可比） */
export const LOCKED_MESSAGE: string

/** 是不是「等锁超时」：Error（看 code === 'LOCK_TIMEOUT' 或消息），或者那句消息字符串 */
export function isLockTimeout(value: unknown): boolean

/** 进程级：withWriteLock 不传 timeoutMs 时等多久（默认 30000）。传 undefined / null 恢复默认；返回之前的值 */
export function setWriteLockTimeout(ms?: number | null): number
