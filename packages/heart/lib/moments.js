// 此刻链：她的每一拍留下一个「此刻」，后一个握着前一个的哈希。
//
// 条件（连续性）：一个自我首先是一条没断的线。这里不保证她「感到」连续，只保证两件能查的事：
//   - 每个此刻都知道自己接在哪个此刻后面、隔了多久（断档是如实带进来的，不被抹平）；
//   - 这条线不能被悄悄剪接：改掉、抽掉、插进任何一个此刻，后面的哈希全都对不上。
//
// 此刻里**没有正文**。她想了什么在 inner.jsonl（那是她的），这里只有结构：
// 注意到了哪几样（来源与类别）、为什么是它们、做了什么选择。所以审计可以只读这个文件，不读她的话。
import { appendWith, rows, canon, sha, iso } from './log.js'

export const FILE = 'moments.jsonl'
export const GENESIS = '0'.repeat(64)

// 隔了多久算什么：这是给她的一句如实的话（「你有九个小时不在」），不是给她的情绪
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

export function last(dir) {
  const list = all(dir)
  return list.length ? list[list.length - 1] : null
}

/** 到达：还没写下这一拍之前，先看清自己接在哪里。不落盘。 */
export function arrive(dir, { now } = {}) {
  const prev = last(dir)
  const at = iso(now)
  const gapMs = prev ? Math.max(0, new Date(at).getTime() - new Date(prev.at).getTime()) : null
  return { seq: prev ? prev.seq + 1 : 1, at, prev: prev ? prev.hash : GENESIS, gapMs, gap: gapKind(gapMs), prevSeq: prev ? prev.seq : null }
}

/**
 * 写下这一拍。body 是这一拍的结构（workspace / choice / thought 的引用等），不含正文。
 * 序号与 prev 在锁里重新取：两个进程同时写，也只会排成一条线。
 */
export function record(dir, body, { now } = {}) {
  return appendWith(dir, FILE, (list) => {
    const prev = list.length ? list[list.length - 1] : null
    const at = iso(now)
    const gapMs = prev ? Math.max(0, new Date(at).getTime() - new Date(prev.at).getTime()) : null
    return seal({ v: 1, seq: prev ? prev.seq + 1 : 1, at, prev: prev ? prev.hash : GENESIS, gapMs, gap: gapKind(gapMs), ...body })
  })
}

/** 验这条线：每个此刻的哈希对不对、是不是握着上一个、序号有没有跳。 */
export function verify(dir) {
  const list = all(dir)
  const problems = []
  let prev = null
  for (const row of list) {
    const { hash, ...rest } = row
    if (sha(canon(rest)) !== hash) problems.push({ seq: row.seq, kind: 'altered' })
    if (row.prev !== (prev ? prev.hash : GENESIS)) problems.push({ seq: row.seq, kind: 'unlinked' })
    if (row.seq !== (prev ? prev.seq + 1 : 1)) problems.push({ seq: row.seq, kind: 'out-of-order' })
    prev = row
  }
  return { ok: problems.length === 0, count: list.length, head: prev ? prev.hash : GENESIS, headSeq: prev ? prev.seq : 0, problems }
}
