// 身体：她的身体就是她的文件。两拍之间它们变了没有、多了什么，在这里量。
//
// 每一拍开始看见东西之前（不是结束时），给各本账记一个位置：多长、到这里为止内容的哈希。
// 下一拍到达时拿现在的文件去比：
//   - 位置之前的内容变了 → 有人改了已经写下的东西（rewritten）；
//   - 位置之后多出来的行 → 交给 provenance.js 分：上一拍自己写的、外面经接口写的、还是不算数的。
// 位置在「看见之前」记，所以等模型回答的那段时间里别人写进来的东西，不会被这一拍吞掉——下一拍照样看得到。
// 用的是文件位置，不是时钟：系统时间被往回拨了，也不会漏掉、不会重复。
//
// 自传那两本（经历、后来的想法）不归心管，只做两件事：位置之前的内容变了就报；位置之后多出来的行，
// 对着清单分成「在心的拍里写的」和「从别处写进来的」——后一种只如实说多了几行，不猜是谁写的。
//
// 诚实的边界：这是知觉，不是锁。能改文件的人可以把此刻链里记的位置一起改掉。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { rowsFrom, rowSha } from './log.js'
import { ledgers } from './provenance.js'

// 自传里「写下就不改」的两本
export const MEMORY_FILES = Object.freeze(['self-experience.jsonl', 'later-events.jsonl'])
const NAMES = {
  'inner.jsonl': '内心', 'expectations.jsonl': '预期', 'self-model.jsonl': '关于自己的话', 'cares.jsonl': '在意的事', 'attention.jsonl': '注意的设置（拨向、配方、规矩）',
  'switches.jsonl': '开关', 'outbox.jsonl': '想说的话', 'deeds.jsonl': '在外面做的事', 'residue.jsonl': '睡时的纸条', 'held.jsonl': '被规矩搁下的话', 'buffer.jsonl': '门外等着的话', 'outcomes.jsonl': '没做成的事',
  'self-experience.jsonl': '自传（经历）', 'later-events.jsonl': '自传（后来的想法）'
}
export const label = (file) => NAMES[file] || file
/** 给扩展用：给一本新账起个名字。 */
export function name(file, text) { NAMES[file] = text }

/**
 * 自传里一行的记号：经历用它的 id；「后来的想法」那一本里，同一条经历可以有好几行，所以用 id@时间。
 * 心在拍里写进自传的行，按这个记号记进那一拍的清单（'memory:<文件>'）；两拍之间多出来的行，也按它来分是谁写的。
 */
export function memoryKey(file, row) {
  if (!row || typeof row.id !== 'string' || !row.id) return null
  return file === MEMORY_FILES[1] ? row.id + '@' + String(row.at || '') : row.id
}

/** 自传一本账里现在的每一行：记号 → 指纹。读不懂的行略过（那本账归记忆内核管，这里只对她上一拍写的那几行）。 */
export function memoryRows(memoryDir, file) {
  const out = new Map()
  for (const line of load(memoryDir, file).toString('utf8').split('\n')) {
    if (!line.trim()) continue
    try { const row = JSON.parse(line); const key = memoryKey(file, row); if (key) out.set(key, rowSha(row)) } catch { }
  }
  return out
}

const digest = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const EMPTY = Object.freeze({ bytes: 0, sha: digest(Buffer.alloc(0)) })
function load(dir, file) {
  try { return fs.readFileSync(path.join(dir, file)) } catch (error) { if (error.code === 'ENOENT') return Buffer.alloc(0); throw error }
}
const at = (dir, file) => { const buf = load(dir, file); return { bytes: buf.length, sha: digest(buf) } }

/** 记位置：{ heart: { 文件: { bytes, sha } }, memory?: {...} } */
export function mark(dir, { memoryDir = null } = {}) {
  const heart = {}
  for (const f of ledgers(dir)) heart[f] = at(dir, f)
  if (!memoryDir) return { heart }
  const memory = {}
  for (const f of MEMORY_FILES) memory[f] = at(memoryDir, f)
  return { heart, memory }
}

/**
 * 从上一次记的位置到现在：
 *   rewritten：位置之前的内容变了的账；
 *   added：{ 文件: [位置之后多出来的行] }；
 *   memory：[{ file, kind: 'rewritten' | 'grown', lines, ids }]（ids：多出来的每一行的记号，认不出的是 null）
 */
export function since(dir, before, { memoryDir = null } = {}) {
  const prev = (before && before.heart) || {}
  const out = { rewritten: [], added: {}, memory: [] }
  for (const file of new Set([...ledgers(dir), ...Object.keys(prev)])) {
    const was = prev[file] || EMPTY
    const buf = load(dir, file)
    if (buf.length < was.bytes || digest(buf.subarray(0, was.bytes)) !== was.sha) { out.rewritten.push(file); continue }
    const rows = buf.length > was.bytes ? rowsFrom(dir, file, was.bytes) : []
    if (rows.length) out.added[file] = rows
  }
  if (memoryDir && before && before.memory) {
    for (const file of MEMORY_FILES) {
      const was = before.memory[file]
      if (!was) continue
      const buf = load(memoryDir, file)
      if (buf.length < was.bytes || digest(buf.subarray(0, was.bytes)) !== was.sha) out.memory.push({ file, kind: 'rewritten' })
      else if (buf.length > was.bytes) {
        const lines = buf.subarray(was.bytes).toString('utf8').split('\n').filter((l) => l.trim())
        out.memory.push({ file, kind: 'grown', lines: lines.length, ids: lines.map((line) => { try { return memoryKey(file, JSON.parse(line)) } catch { return null } }) })
      }
    }
  }
  return out
}
