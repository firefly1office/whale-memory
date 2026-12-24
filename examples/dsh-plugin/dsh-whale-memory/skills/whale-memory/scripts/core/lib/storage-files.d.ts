/** 四个类别：记忆本身 / 记录 / 设置 / 运行中的临时文件 */
export type FileCategory = 'memory' | 'record' | 'settings' | 'runtime'

export const CATEGORIES: readonly FileCategory[]
export const CATEGORY_LABELS: Readonly<Record<FileCategory | 'unknown', string>>
/** 认得的固定文件名 → 类别与一句话说明；dir 为 true 的是目录 */
export const KNOWN_FILES: Readonly<Record<string, { category: FileCategory; what: string; dir?: boolean }>>

/** 一个名字属于哪一类；认不出返回 null。只看名字，不碰磁盘 */
export function classifyName(name: string): { category: FileCategory; what: string } | null
/**
 * 名字和形状（file / dir）都对上才认。
 * 'link' 只认 KNOWN_FILES 里要备份的固定名字，别的链接（动态名字、锁、临时文件）返回 null
 */
export function classifyEntry(name: string, type: 'file' | 'dir' | 'link'): { category: FileCategory; what: string } | null
/** 库不再读、里面却有完整正文的旧副本（重签前的库副本、迁移回滚挪开的文件）：撤回碰不到，要人手动删 */
export function isLeftoverCopy(name: string, type: 'file' | 'dir' | 'link' | 'other'): boolean
/** 记忆目录第一层的一个条目，备份时要不要跳过（只跳过库自己产生的锁、临时文件和可重建的旁文件） */
export function skipInBackup(name: string, type: 'file' | 'dir' | 'link' | 'other'): boolean
/** 子目录里的一个条目（相对记忆目录、用 / 分隔的路径）备份时要不要跳过：只认 prompt-overlay/ 里库自己写的那几个位置 */
export function skipNestedInBackup(relPath: string, type: 'file' | 'dir' | 'link' | 'other'): boolean
