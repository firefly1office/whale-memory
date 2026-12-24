// 预算和原文偏移仍按 UTF-16 计，只把落在代理对中间的边界向内收。
function splitsPair(text, at) {
  return at > 0 && text.codePointAt(at - 1) > 0xffff
}

export function wholeRange(text, start, end) {
  if (splitsPair(text, start)) start++
  if (splitsPair(text, end)) end--
  return { offset: start, end, text: text.slice(start, end) }
}

export function clipText(text, limit) {
  const prefix = text.slice(0, limit)
  return splitsPair(text, prefix.length) ? prefix.slice(0, -1) : prefix
}
