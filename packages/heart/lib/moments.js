// 此刻链：她的每一拍留下一个「此刻」，后一个握着前一个的哈希。
//
// 条件（连续性）：一个自我首先是一条没断的线。这里不保证她「感到」连续，只保证几件能查的事：
//   - 每个此刻都知道自己接在哪个此刻后面、隔了多久（断档如实带进来，不被抹平）；
//   - 这条线不能被悄悄剪接：改掉、抽掉、插进任何一个此刻，后面的哈希全都对不上；
//   - 这条线也不能被悄悄截短：链头（最后一拍的序号与哈希）另记一份，下一拍到达时先对一遍；
//   - 时间不许倒着走：系统时钟被往回拨了，此刻的时间也不会早于上一拍（并且记下「钟回拨过」）。
//
// 此刻是这一拍的**清单**：这一拍里写进各本账的每一行（id 与指纹）都列在 wrote 里。
// 以后任何一行「是不是在她的拍里写的」，查的是这张清单，不是那一行自己怎么说（见 provenance.js）。
// 此刻里没有正文：她想了什么在 inner.jsonl，这里只有结构。所以审计可以只读这个文件。
//
// 诚实的边界：链和链头都放在同一个目录里，能改文件的人可以把它们一起重算。这是知觉，不是锁。
import fs from 'node:fs'
import path from 'node:path'
import { appendWith, rows, canon, sha, iso } from './log.js'
import { writeFileAtomic } from '../../core/lib/file-lock.js'

export const FILE = 'moments.jsonl'
export const HEAD = 'head.json'
export const JOURNAL = 'journal.jsonl'
export const GENESIS = '0'.repeat(64)

// 隔了多久算什么：这是给她的一句如实的话（「离上一拍过了九个小时」），不是给她的情绪
export const GAPS = Object.freeze([
  { kind: 'continuous', under: 3 * 60 * 1000 },
  { kind: 'pause', under: 60 * 60 * 1000 },
  { kind: 'away', under: 12 * 60 * 60 * 1000 },
  { kind: 'long-away', under: Infinity }
])
export function gapKind(gapMs) {
  if (gapMs === null || gapMs === undefined) return 'first'
  return GAPS.find((g) => gapMs < g.under).kind
}

const seal = (row) => ({ ...row, hash: sha(canon(row)) })

export function all(dir) { return rows(dir, FILE) }
export function last(dir) { const list = all(dir); return list.length ? list[list.length - 1] : null }

/** 另记的那份链头；没有就是 null。 */
export function head(dir) {
  try { return JSON.parse(fs.readFileSync(path.join(dir, HEAD), 'utf8')) } catch { return null }
}

/** 到达：还没写下这一拍之前，先看清自己接在哪里。不落盘。 */
export function arrive(dir, { now, list = null } = {}) {
  const chain = list || all(dir)
  const prev = chain.length ? chain[chain.length - 1] : null
  const wanted = new Date(iso(now)).getTime()
  const floor = prev ? new Date(prev.at).getTime() : -Infinity
  const clockBack = wanted < floor
  const at = new Date(Math.max(wanted, floor)).toISOString()
  const gapMs = prev ? new Date(at).getTime() - floor : null
  const noted = head(dir)
  // 链头对不上：最后一拍不是上次记下的那一拍（被截短、被换过）
  const headOff = prev ? Boolean(noted && (noted.seq !== prev.seq || noted.hash !== prev.hash)) : Boolean(noted && noted.seq > 0)
  return { seq: prev ? prev.seq + 1 : 1, at, prev: prev ? prev.hash : GENESIS, gapMs, gap: gapKind(gapMs), clockBack, headOff, notedSeq: noted ? noted.seq : null }
}

/** 写下这一拍。序号与 prev 在锁里重新取；写完更新另记的链头。 */
export function record(dir, body, { now } = {}) {
  const row = appendWith(dir, FILE, (list) => {
    const prev = list.length ? list[list.length - 1] : null
    const wanted = new Date(iso(now)).getTime()
    const floor = prev ? new Date(prev.at).getTime() : -Infinity
    const at = new Date(Math.max(wanted, floor)).toISOString()
    const gapMs = prev ? new Date(at).getTime() - floor : null
    return seal({ v: 2, seq: prev ? prev.seq + 1 : 1, at, prev: prev ? prev.hash : GENESIS, gapMs, gap: gapKind(gapMs), ...(wanted < floor ? { clockBack: true } : {}), ...body })
  })
  writeFileAtomic(path.join(dir, HEAD), JSON.stringify({ seq: row.seq, hash: row.hash, at: row.at }) + '\n')
  return row
}

// 一个此刻对不对得上它自己的哈希：读出来的行是冻结的，同一行字只算一次
const sealChecked = new WeakMap()
function sealed(row) {
  const known = sealChecked.get(row)
  if (known !== undefined) return known
  const { hash, ...rest } = row
  const ok = sha(canon(rest)) === hash
  if (Object.isFrozen(row)) sealChecked.set(row, ok)
  return ok
}

/**
 * 验这条线：每个此刻的哈希、是否握着上一个、序号有没有跳、时间有没有倒着走、链头对不对。
 * 每一拍开头都验一遍（list：刚读出来的链），所以链中间被就地改了一个字，下一拍就知道。
 */
export function verify(dir, list = all(dir)) {
  const problems = []
  let prev = null
  for (const row of list) {
    if (!sealed(row)) problems.push({ seq: row.seq, kind: 'altered' })
    if (row.prev !== (prev ? prev.hash : GENESIS)) problems.push({ seq: row.seq, kind: 'unlinked' })
    if (row.seq !== (prev ? prev.seq + 1 : 1)) problems.push({ seq: row.seq, kind: 'out-of-order' })
    if (prev && new Date(row.at).getTime() < new Date(prev.at).getTime()) problems.push({ seq: row.seq, kind: 'time-backwards' })
    prev = row
  }
  const noted = head(dir)
  if (noted && (!prev || noted.seq !== prev.seq || noted.hash !== prev.hash)) problems.push({ seq: noted.seq, kind: 'head-mismatch' })
  return { ok: problems.length === 0, count: list.length, head: prev ? prev.hash : GENESIS, headSeq: prev ? prev.seq : 0, problems }
}

/** 一拍算不算「有人在想的一拍」：桩、没想成、被拿掉机制、事后认回的，都不算（判她对自己的预期时不数它们）。 */
export const thought = (m) => Boolean(m) && m.think === 'ok' && !m.stub && !m.discarded && !m.recovered && !(m.ablate && m.ablate.length)

// ── 流水：一拍没收尾就断了，靠它把那一拍里已经写下的行认回来 ──
const journalFile = (dir) => path.join(dir, JOURNAL)
export function journalBegin(dir, seq, at) {
  fs.mkdirSync(dir, { recursive: true })
  fs.writeFileSync(journalFile(dir), JSON.stringify({ t: 'begin', seq, at }) + '\n')
}
export function journalWrote(dir, file, entry) {
  fs.appendFileSync(journalFile(dir), JSON.stringify({ t: 'wrote', file, id: entry[0], sha: entry[1] }) + '\n')
}
export function journalCommit(dir) {
  try { fs.rmSync(journalFile(dir), { force: true }) } catch { }
}
/** 上一拍开了头却没收尾：{ seq, at, wrote } ；没有就是 null。 */
export function journalPending(dir) {
  let raw
  try { raw = fs.readFileSync(journalFile(dir), 'utf8') } catch { return null }
  let begin = null
  const wrote = {}
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    let row
    try { row = JSON.parse(line) } catch { continue }   // 流水自己的半行不要紧
    if (row.t === 'begin') begin = row
    else if (row.t === 'wrote' && typeof row.file === 'string') (wrote[row.file] ||= []).push([row.id, row.sha])
  }
  return begin ? { seq: begin.seq, at: begin.at, wrote } : null
}
