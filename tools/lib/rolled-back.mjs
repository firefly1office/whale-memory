// 回滚时挪开的 *.rolled-back-*：里面哪些经历、后记、想起是现用的文件里没有的。
// 回滚的回执照它数，recover-rolled-back 照它接回来，两边是同一份数法。
import fs from 'node:fs'
import path from 'node:path'
import { buildIdentityTable, classifyRow } from '../../packages/core/lib/identity.js'
import { isValid as isNote } from '../../packages/core/lib/later-events.js'
import { isValid as isRecall } from '../../packages/core/lib/recall-events.js'
import * as tombstones from '../../packages/core/lib/tombstones.js'
import { decodeUtf8 } from '../../packages/core/lib/entry-input.js'

export const FILES = { experiences: 'self-experience.jsonl', later: 'later-events.jsonl', recalls: 'recall-events.jsonl' }

function rowsOf(file, ok) {
  if (!fs.existsSync(file)) return []
  const text = decodeUtf8(fs.readFileSync(file))
  if (text === null) throw Object.assign(new Error(path.basename(file) + ' 里有不是 UTF-8 的字节（not valid UTF-8）'), { code: 'NOT_UTF8' })
  const out = []
  for (const line of text.split('\n')) {
    let row
    try { row = JSON.parse(line) } catch { continue /* 坏行、空行库也读不了，留在原处 */ }
    if (ok(row)) out.push({ line: line.trim(), row })
  }
  return out
}

/**
 * 返回 { experiences, later, recalls }，每一项是 [{ line, file }]，line 是原样的那一行。
 * 撤回过的不算；迁移照行内补写的不算，行内那份已经跟着回滚回来了。
 * 想起的那一项多一个 waits：这条经历行里还留着想起次数，要等迁移跑完才能接，早接了读取端就不看行里那个数。
 */
export function onlyInMoved(dir) {
  const names = fs.readdirSync(dir).sort()
  const live = (kind, ok) => rowsOf(path.join(dir, FILES[kind]), ok).map((x) => x.row)
  const moved = (kind, ok) => names.filter((n) => n.startsWith(FILES[kind] + '.rolled-back-')).map((n) => path.join(dir, n)).map((file) => ({ file, list: rowsOf(file, ok) }))
  const isRow = (row) => classifyRow(row).ok
  const found = { experiences: [], later: [], recalls: [] }

  const marks = tombstones.readAll(dir).rows
  const rows = live('experiences', isRow)
  const { CUR, RET } = buildIdentityTable(rows, marks)
  const have = new Set(CUR)
  for (const { file, list } of moved('experiences', isRow)) {
    for (const { line, row } of list) {
      const { cur } = classifyRow(row)
      if (have.has(cur) || RET.has(cur)) continue
      have.add(cur)
      rows.push(row)
      found.experiences.push({ line, file })
    }
  }

  // 接回来的经历也算上：断了以后写的后记，可能就挂在断了以后写的经历上
  const table = buildIdentityTable(rows, marks)
  const owner = (id) => { const hit = table.resolve(id); return hit.kind === 'found' && !hit.retired ? hit.cur : '' }
  const text = (...values) => values.map((v) => String(v || ''))
  const keyOf = {
    later: (e) => JSON.stringify([owner(e.id), ...text(e.at, e.thought, e.reason), ...(Array.isArray(e.feeling) ? e.feeling.map(String) : [])]),
    recalls: (e) => JSON.stringify([owner(e.id), ...text(e.at, e.query, e.chatKey)])
  }
  const inline = rows.flatMap((r) => (Array.isArray(r.later) ? r.later : []).filter((l) => l && l.thought).map((l) => ({ ...l, id: classifyRow(r).cur, at: l.at || r.at })))
  const recalled = live('recalls', isRecall)
  const counted = new Set(recalled.map((e) => owner(e.id)))
  const waits = (who) => Number(table.get(who).rows[0].row.recalls || 0) > 0 && !counted.has(who)
  for (const [kind, ok, now] of [['later', isNote, [...live('later', isNote), ...inline]], ['recalls', isRecall, recalled]]) {
    const seen = new Set(now.map(keyOf[kind]))
    for (const { file, list } of moved(kind, ok)) {
      const missing = list.filter(({ row }) => owner(row.id) && !row.backfilled && !seen.has(keyOf[kind](row)))
      for (const { line, row } of missing) found[kind].push({ line, file, ...(kind === 'recalls' ? { waits: waits(owner(row.id)) } : {}) })
      for (const { row } of missing) seen.add(keyOf[kind](row))
    }
  }
  return found
}

/** 三样各几条、在哪几个文件里，和说给人看的话 */
export function describe(found) {
  const count = { experiences: found.experiences.length, later: found.later.length, recalls: found.recalls.length }
  const files = [...new Set(Object.values(found).flat().map((x) => path.basename(x.file)))]
  const say = (names, join) => Object.entries(names).filter(([k]) => count[k]).map(([k, name]) => count[k] + name).join(join)
  return { count, files, zh: say({ experiences: ' 条经历', later: ' 条后记', recalls: ' 条想起' }, '、'), en: say({ experiences: ' experience(s)', later: ' later note(s)', recalls: ' recall(s)' }, ', ') }
}
