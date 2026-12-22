// 「依据后来有更新」：一条回想写下之后，它引用的那件事又添了后记。
// 只报事实（添了几条、最近一条是哪天），不判断那条后记有没有推翻什么，也不改任何一条的正文。
// 只看直接引用的那一层；想通、放下这类选择不算；哪边的时间读不出来就不报。

// notes 里严格晚于 at 的那些：{ count, last }，一条都没有返回 null。时间相同时取排在后面的
export function notesSince(notes, at) {
  const from = Date.parse(String(at || ''))
  if (!Number.isFinite(from)) return null
  let count = 0
  let last = null
  let lastMs = from
  for (const note of Array.isArray(notes) ? notes : []) {
    const ms = Date.parse(String((note && note.at) || ''))
    if (!Number.isFinite(ms) || ms <= from) continue
    count += 1
    if (ms >= lastMs) { last = note; lastMs = ms }
  }
  return count ? { count, last } : null
}

// 去掉「依据后来有更新」的同一条：按字数装填时先按它装原文，提示只用剩下的字数
export function withoutRefsUpdated(row) {
  if (!Array.isArray(row?.refsInfo) || !row.refsInfo.some((p) => p?.laterSince)) return row
  return { ...row, refsInfo: row.refsInfo.map((p) => { const { laterSince, ...rest } = p; return rest }) }
}

// 读出来的一条经历 → 它引用的、后来又添了后记的那几件：[{ id, count, latest }]（CLI 和 MCP 的 read 用）
export function refsUpdatedOf(row) {
  return (Array.isArray(row?.refsInfo) ? row.refsInfo : [])
    .filter((p) => p && p.laterSince && !p.sealed)
    .map((p) => ({ id: p.id, count: p.laterSince.count, latest: p.laterSince.at }))
}
