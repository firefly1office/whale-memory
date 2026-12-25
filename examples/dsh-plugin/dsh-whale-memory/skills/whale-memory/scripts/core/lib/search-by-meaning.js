// 给 memory_search 接上算向量的服务（MCP 和本机 HTTP 服务用）：查之前把库里缺的补上，服务不通就照字面答，不让人干等。
// 库函数 searchMemory 不管这些，那边由宿主自己先 refreshVectors，再把问句的向量交进来。
import fs from 'node:fs'
import path from 'node:path'
import { checkSearchOptions, searchMemory } from './memory-search.js'
import { fillVectors } from './refresh-vectors.js'
import { VECTORS_FILE, packVector } from './vector-file.js'

const FIRST = 32 // 查之前最多补这么多段，剩下的后台接着补
const LOCK_WAIT = 200 // 查一次不该卡在写锁上；别人正在写，就过一会儿再补
// 要算哪些字，全看这几个文件。它们没变，就不用再去看缺不缺
const SOURCES = ['self-experience.jsonl', 'later-events.jsonl', 'seal-events.jsonl', 'tombstones.jsonl']

const stamp = (dir, names) => names.map((name) => {
  const stat = fs.statSync(path.join(dir, name), { throwIfNoEntry: false })
  return stat ? stat.size + '@' + stat.mtimeMs : '-'
}).join(' ')

/**
 * createMeaningSearch(dir, { embed, embedKind, readonly, signal }) → async (query, options) → searchMemory 的结果。
 * vectors 里多一种没用上的原因 service：算向量的服务不通，或者 wait 毫秒里没答上来。之后 quiet 毫秒不再去问，照字面答。
 * embed(texts, signal)：signal 中止了，手上的请求也该停下。readonly 时不补、不写文件，已经算好的照用。
 */
export function createMeaningSearch(dir, { embed, embedKind, readonly = false, signal = null, wait = 2000, quiet = 60000, now = () => performance.now() }) {
  const skip = new Set() // 算不出的那几段（截短了也不收），这个进程里不再试
  let askAgain = 0 // 服务不通，到这一刻再去问
  let fillAgain = 0 // 补的时候出了别的错（盘满、写锁被占着，单单哪一段赶上服务出错），到这一刻再补
  let settled = '' // 上次补完时那几个文件的样子
  let first = null // 正在补的这一趟里，头 32 段那一截。整趟补完才清掉

  // 补一趟，回来的是头一截；还有剩的在后台接着补。正在补就不另起一趟，后台那截也不用等
  function fill() {
    if (first || now() < fillAgain || stamp(dir, [...SOURCES, VECTORS_FILE]) === settled) return first
    const part = async (max) => {
      const before = stamp(dir, SOURCES)
      const { left } = await fillVectors(dir, { embed: (texts) => embed(texts, signal), embedKind, max, skip, signal, lockWait: LOCK_WAIT })
      if (!left) settled = before + ' ' + stamp(dir, [VECTORS_FILE]) // 该试的都试过了
      return left
    }
    first = part(FIRST)
    first.then((left) => left && part()).then((left) => { if (left) fillAgain = now() + quiet }).catch((error) => {
      if (error?.code === 'SEARCH_EMBED_FAILED') askAgain = now() + quiet
      else fillAgain = now() + quiet
    }).then(() => { first = null })
    return first
  }

  return async function search(query, options) {
    checkSearchOptions(dir, query, options)
    const byWording = () => ({ ...searchMemory(dir, query, options), vectors: { used: false, reason: 'service' } })
    if (now() < askAgain) return byWording()
    const asked = (async () => {
      const [vector] = await embed([query], signal)
      packVector(vector) // 不是一串数、全是 0 的，在这里抛
      askAgain = 0 // 来晚了也算数：服务通了，下一问就用得上
      return vector
    })()
    const filled = asked.then(() => readonly ? null : fill()).catch(() => {})
    let timer
    const late = new Promise((resolve) => { timer = setTimeout(resolve, wait) })
    try {
      const vector = await Promise.race([asked.catch(() => null), late])
      if (!vector) {
        askAgain = now() + quiet
        return byWording()
      }
      await Promise.race([filled, late])
      const found = searchMemory(dir, query, { ...options, vector, embedKind })
      if (found.vectors.reason === 'model') settled = '' // 换了模型：下一问全部重算
      return found
    } finally { clearTimeout(timer) }
  }
}
