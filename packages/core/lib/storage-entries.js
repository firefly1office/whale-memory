import fs from 'node:fs'
import path from 'node:path'
import { classifyEntry } from './storage-files.js'

export function storageEntry(dir, entry) {
  const type = entry.isSymbolicLink() ? 'link' : entry.isDirectory() ? 'dir' : entry.isFile() ? 'file' : 'other'
  const hit = type === 'other' ? null : (classifyEntry(entry.name, type) || caseAlias(dir, entry.name, type))
  return { type, hit }
}

// 不分大小写的卷（Windows、macOS 默认）上，SELF-EXPERIENCE.JSONL 和标准名是同一个文件，库照样读写它。
// 库产生的名字全是小写（固定名、锁、临时文件、迁移产物），所以标准拼法就是全小写；
// 只有全小写的拼法在磁盘上解析到同一个条目（dev + ino 相同）时才认，分大小写的卷上两种拼法是两个文件，照旧算认不出。
// 迁移回滚文件名里的 T 是大写：按它原样的规则再试一次。
function caseAlias(dir, name, type) {
  const canonical = [name.toLowerCase(), name.toLowerCase().replace(/(rolled-back-[0-9-]{10})t/, '$1T')]
    .find((c) => c !== name && classifyEntry(c, type))
  if (!canonical) return null
  try {
    const a = fs.lstatSync(path.join(dir, name), { bigint: true })
    const b = fs.lstatSync(path.join(dir, canonical), { bigint: true })
    if (!a.ino || a.ino !== b.ino || a.dev !== b.dev) return null
  } catch { return null }
  const hit = classifyEntry(canonical, type)
  return hit ? { category: hit.category, what: hit.what + '（磁盘上的大小写和标准名 ' + canonical + ' 不同，是同一个文件）' } : null
}
