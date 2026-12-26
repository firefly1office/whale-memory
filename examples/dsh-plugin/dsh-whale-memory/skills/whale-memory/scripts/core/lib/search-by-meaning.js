// 给 memory_search 接上算向量的服务（MCP 和本机 HTTP 服务用）：查之前把库里缺的补上，服务不通就照字面答，不让人干等。
// 库函数 searchMemory 不管这些，那边由宿主自己先 refreshVectors，再把问句的向量交进来。
import { askTwice, maybeTooLong } from './embed-error.js'
import { checkSearchOptions, searchMemory, searchablePassages } from './memory-search.js'
import { SOURCES, fillVectors, stamp } from './refresh-vectors.js'
import { PROBE, VECTORS_FILE, keyOf, packVector, unpackVector } from './vector-file.js'

const FIRST = 27 // 查之前最多补这么多段（三批），剩下的后台接着补
const LOCK_WAIT = 200 // 查一次不该卡在写锁上；别人正在写，就过一会儿再补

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
  let first = null // 正在补的这一趟里，头 27 段那一截。整趟补完才清掉
  let apart = false // 这个服务一次只收一段

  // 问句的向量、认模型那句的向量。两段一起送；一起送不收、分开送收的，往后都分开
  async function askBoth(query) {
    const together = !apart
    if (together) {
      try {
        const both = await askTwice(() => embed([query, PROBE], signal))
        if (both.length === 2) return both
      } catch (error) { if (!maybeTooLong(error)) throw error }
    }
    const both = []
    for (const text of [query, PROBE]) both.push((await askTwice(() => embed([text], signal)))[0])
    if (together) apart = true
    return both
  }

  // 补一趟，回来的是头一截：只补这一问看得见的，不然别的会话排在前头，他那几段一直缺着，也看得出库里还有别人的话。
  // 还有剩的在后台接着补。正在补就不另起一趟，后台那截也不用等
  function fill(options) {
    if (first || now() < fillAgain || stamp(dir, [...SOURCES, VECTORS_FILE]) === settled) return first
    const part = async (max, only) => {
      const before = stamp(dir, SOURCES)
      const { left } = await fillVectors(dir, { embed: (texts) => embed(texts, signal), embedKind, max, skip, signal, lockWait: LOCK_WAIT, only })
      if (!left) settled = before + ' ' + stamp(dir, [VECTORS_FILE]) // 该试的都试过了
      return left
    }
    first = part(FIRST, () => new Set(searchablePassages(dir, options).map(({ id, text }) => keyOf(id, text))))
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
      // 认模型那句每回都跟着问：服务底下换了模型，名字、长短又都没变的，只有这样看得出来
      const [vector, probe] = await askBoth(query.toWellFormed())
      packVector(vector) // 不能用的在这里抛：是服务的毛病，别到了查的时候报成参数不对
      const got = { vector, probe: unpackVector(packVector(probe)) }
      askAgain = 0 // 来晚了也算数：服务通了，下一问就用得上
      return got
    })()
    const filled = asked.then(() => readonly ? null : fill(options)).catch(() => {})
    let timer
    // 库大时补算、查询会把主线程占住几秒，到点了，回音可能早到了、还没来得及收：先收一轮，再算没答上来
    const late = new Promise((resolve) => { timer = setTimeout(() => { timer = setTimeout(resolve, 20) }, wait) })
    try {
      const got = await Promise.race([asked.catch(() => null), late])
      if (!got) {
        apart = false // 分开问还赶不上的，下一问重新一起问：也许只是那一回没收
        askAgain = now() + quiet
        return byWording()
      }
      await Promise.race([filled, late])
      const found = searchMemory(dir, query, { ...options, vector: got.vector, embedKind }, got.probe)
      if (found.vectors.reason === 'model') settled = '' // 换了模型：下一问全部重算
      return found
    } finally { clearTimeout(timer) }
  }
}
