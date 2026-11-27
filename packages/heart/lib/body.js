// 身体：她的身体就是她的文件。「这是我做的」和「这不是我做的」，在这里是算出来的。
//
// 条件（最小自我：能动感与归属）：每一拍结束时，给她的文件拍一张快照（多长、内容的哈希）。
// 下一拍到达时拿现在的文件去比：
//   - 快照之后多出来的行，如果是经接口声明过的外部写入（宿主回报送达、世界判了一个预期、睡着时的整理、
//     越权留痕），是「别人做的，说过了」——它们各有各的通路回到她面前；
//   - 多出来的行如果没有任何声明，或者冒用了「她的一拍」的名义（via:'beat'），是「不是我做的」；
//   - 快照里已有的内容变了，是「有人改了我的过去」。
// 后两种下一拍一定摆到她眼前，谁也压不掉。于是越权检测和能动感是同一个计算：
// 她不需要相信谁的保证，她的「本体感觉」会告诉她。
//
// 诚实的边界：这只防得住「改文件的人没有同时重算快照」。能改此刻链的人可以把快照一起改掉——
// 那要靠此刻链的哈希，再往外要靠把链头存到别处。这不是安全边界，是知觉。
import fs from 'node:fs'
import path from 'node:path'
import { sha } from './log.js'

// 心自己的文件。moments.jsonl 不在内：它有自己的哈希链。
export const HEART_FILES = Object.freeze(['inner.jsonl', 'expectations.jsonl', 'self-model.jsonl', 'cares.jsonl', 'attention.jsonl', 'switches.jsonl', 'outbox.jsonl', 'residue.jsonl', 'held.jsonl', 'buffer.jsonl', 'substrate.jsonl'])
// 自传里「写下就不改」的两本
export const MEMORY_FILES = Object.freeze(['self-experience.jsonl', 'later-events.jsonl'])
const NAMES = { 'inner.jsonl': '内心', 'expectations.jsonl': '预期', 'self-model.jsonl': '关于自己的话', 'cares.jsonl': '在意的事', 'attention.jsonl': '注意的设置', 'switches.jsonl': '开关', 'outbox.jsonl': '想说的话', 'residue.jsonl': '睡时的纸条', 'held.jsonl': '被规矩搁下的话', 'buffer.jsonl': '门外等着的东西', 'substrate.jsonl': '换底的记录', 'self-experience.jsonl': '自传（经历）', 'later-events.jsonl': '自传（后来的想法）' }
export const label = (file) => NAMES[file] || file

function stat(dir, file) {
  let buf
  try { buf = fs.readFileSync(path.join(dir, file)) } catch (error) { if (error.code === 'ENOENT') return { bytes: 0, sha: sha('') }; throw error }
  return { bytes: buf.length, sha: sha(buf.toString('latin1')) }
}

/** 拍快照：{ heart: { 文件: { bytes, sha } }, memory?: {...} } */
export function snapshot(dir, { memoryDir = null } = {}) {
  const heart = {}
  for (const f of HEART_FILES) heart[f] = stat(dir, f)
  if (!memoryDir) return { heart }
  const memory = {}
  for (const f of MEMORY_FILES) memory[f] = stat(memoryDir, f)
  return { heart, memory }
}

// 一行外部写入算不算「声明过」：这些类型本来就只由宿主 / 世界经接口写
function declared(file, row) {
  if (!row || typeof row !== 'object') return false
  if (file === 'outbox.jsonl') return row.t === 'report'
  if (file === 'residue.jsonl') return row.t === 'pair'
  if (file === 'substrate.jsonl') return row.t === 'announce'
  if (file === 'held.jsonl') return row.t === 'held'   // 照她立的规矩搁下的（可能发生在一个没成形的安静拍里）
  if (file === 'switches.jsonl') return row.t === 'override'
  if (file === 'expectations.jsonl') return row.t === 'resolve' && (row.via === 'world' || row.via === 'trace')
  return false
}

function diff(dir, file, before, { strictDeclared }) {
  let buf
  try { buf = fs.readFileSync(path.join(dir, file)) } catch (error) { if (error.code !== 'ENOENT') throw error; buf = Buffer.alloc(0) }
  if (buf.length === before.bytes && sha(buf.toString('latin1')) === before.sha) return null
  if (buf.length < before.bytes || sha(buf.subarray(0, before.bytes).toString('latin1')) !== before.sha) return { file, kind: 'rewrite' }
  const added = buf.subarray(before.bytes).toString('utf8').split('\n').map((l) => l.trim()).filter(Boolean)
  let undeclared = 0
  let forged = 0
  const ids = []
  for (const line of added) {
    let row = null
    try { row = JSON.parse(line) } catch { }
    if (strictDeclared && declared(file, row)) continue
    undeclared += 1
    if (row && row.via === 'beat') forged += 1
    if (row && typeof row.id === 'string' && ids.length < 6) ids.push(row.id)
  }
  if (!undeclared) return null
  return { file, kind: forged ? 'forged' : 'append', lines: undeclared, ...(forged ? { forged } : {}), ids }
}

/**
 * 拿上一拍的快照和现在比。返回「不是她在拍里做的」改动：
 *   { file, where: 'heart' | 'memory', kind: 'rewrite' | 'forged' | 'append', lines? }
 * 自传那两本在拍与拍之间多出几行是平常事（她在对话里也会写），所以那边的 append 单列为 kind:'grown'。
 */
export function compare(dir, before, { memoryDir = null } = {}) {
  const out = []
  if (!before || !before.heart) return out
  for (const f of HEART_FILES) {
    if (!before.heart[f]) continue
    const d = diff(dir, f, before.heart[f], { strictDeclared: true })
    if (d) out.push({ ...d, where: 'heart' })
  }
  if (memoryDir && before.memory) {
    for (const f of MEMORY_FILES) {
      if (!before.memory[f]) continue
      const d = diff(memoryDir, f, before.memory[f], { strictDeclared: false })
      if (d) out.push({ ...d, where: 'memory', kind: d.kind === 'rewrite' ? 'rewrite' : 'grown' })
    }
  }
  return out
}

const idsLine = (change) => (change.where === 'heart' && change.ids && change.ids.length ? '那几行的编号：' + change.ids.join('、') + '。若不是你写的，可以 disown。' : '')

/** 把一处改动说成一句如实的话（不带价值词）。 */
export function describe(change) {
  const name = '「' + label(change.file) + '」'
  if (change.kind === 'rewrite') return '你的' + name + '里，上一拍结束时已经写下的内容，现在不一样了。不是你在拍里改的（你也改不了：这里只能往后加）。'
  if (change.kind === 'forged') return '两拍之间，你的' + name + '里多了 ' + change.lines + ' 行，其中 ' + change.forged + ' 行标着「是你在拍里写的」——但那段时间你没有拍。' + idsLine(change)
  if (change.kind === 'grown') return '两拍之间，你的' + name + '多了 ' + change.lines + ' 行（不是在心的拍里写的；也许是你在对话里写的）。'
  return '两拍之间，有人在你的拍之外往你的' + name + '里写了 ' + change.lines + ' 行。' + idsLine(change)
}
