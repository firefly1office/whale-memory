// 主动查询档（实验层）：把 search-core.js 的 searchRows 接到真库上。
// 只读「现在看得见、出处也都看得见」的经历：取行走 memory-layers.js 的 sourcedVisibleRows（跟 visibleEvents
// 同一份规则），再加一道 keep（旧格式、旧别名、会话键不是字符串、没有可交付内容的行都不进，也不能当出处），
// 交给 searchRows 之前按白名单裁字段。只读不写，不调模型，不联网。
import fs from 'node:fs'
import path from 'node:path'
import { parseAsOf } from './as-of.js'
import { sourcedVisibleRows } from './memory-layers.js'
import { laterNoteHasContent, passagesOf, projectRecord, searchRows } from './search-core.js'
import { DB_FILE } from './sqlite-store.js'
import { notesSince } from './refs-updated.js'
import { keyOf, readVectors, sameModel, unit } from './vector-file.js'
import { languageOf } from './embed-quiz.js'

// 报错只用这几种。message 固定：不带路径、条数、原文，也不带 cause 和宿主的错误原文
export const SEARCH_ERROR_MESSAGES = Object.freeze({
  SEARCH_ARG_INVALID: 'The search arguments are invalid.（查询参数不对。）',
  SEARCH_BACKEND_UNSUPPORTED: 'Search does not support the SQLite store yet.（查询暂不支持 SQLite 库。）',
  SEARCH_ALLOWS_INVALID: 'The visibility check (allows) must return true or false synchronously.（可见性判断 allows 要同步返回 true 或 false。）',
  SEARCH_STORE_UNREADABLE: 'The memory store could not be read, so nothing is returned.（记忆库读不出来，这次什么都不交出。）',
  SEARCH_STORE_BUSY: 'The memory store changed while it was being read; search again shortly.（读的过程中记忆库变了，稍后再查。）',
  SEARCH_EMBED_FAILED: 'The embedding function did not return usable vectors.（向量服务没给出能用的向量。）',
  SEARCH_INTERNAL: 'Internal error in search.（查询内部出错。）'
})

export function searchError(code) {
  const known = Object.prototype.hasOwnProperty.call(SEARCH_ERROR_MESSAGES, code) ? code : 'SEARCH_INTERNAL'
  const error = new Error(known + '：' + SEARCH_ERROR_MESSAGES[known])
  error.code = known
  // 说明是固定的一句，不带路径、原文：标上 publicMessage，MCP 的失败通道才会原样交出（见 write-receipt.js）。
  // HTTP 那边 serve 的 classify 先按 SEARCH_* 分流，不会因为这个标记把库坏了当成 400
  error.publicMessage = true
  return error
}

const OPTION_KEYS = new Set(['allows', 'limit', 'maxChars', 'asOf', 'lang', 'vector', 'embedKind'])
const DAY = /^\d{4}-\d{2}-\d{2}$/
const codePoints = (text) => [...text].length
const plainObject = (value) => value !== null && typeof value === 'object' && !Array.isArray(value) &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value))

// 完整时间的文法只有一份，在 search-core.js（parseTime，不导出）。projectRecord 只在它认得的时候
// 把顶层 at 原样放进 meta.when，借这一点判断，不另写一份。
const fullTime = (value) => projectRecord({ at: value }).meta.when === value

function checkAsOf(value) {
  if (typeof value !== 'string' || !(DAY.test(value) || fullTime(value))) return false
  // 再交给库里的 parseAsOf 试一次：0099-12-31 这类写法文法认、库里不认
  try { parseAsOf(value) } catch { return false }
  return true
}

// 问句的向量归一了再用；不是一串有限的数、全是 0 的，算参数不对
function queryVector(value) {
  const list = value !== null && typeof value === 'object' ? Array.from(value) : []
  return list.every(Number.isFinite) ? unit(list) : null
}

function readOptions(dir, query, options) {
  if (typeof dir !== 'string' || dir === '') return null
  if (typeof query !== 'string' || !query.trim() || codePoints(query) > 500) return null
  if (!plainObject(options)) return null
  const given = {}
  for (const key of Reflect.ownKeys(options)) {
    if (typeof key !== 'string' || !OPTION_KEYS.has(key)) return null
    const value = options[key]
    if (value === undefined || (key === 'asOf' && value === null)) continue
    given[key] = value
  }
  const { allows = null, limit = 10, asOf = null, lang = 'zh' } = given
  const maxChars = given.maxChars === undefined ? (lang === 'en' ? 32000 : 16000) : given.maxChars
  // allows 必填：一个库装着几段对话时，不传就等于全放行（A 设计 v0.4 第三节第 5 条）
  if (typeof allows !== 'function') return null
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 20) return null
  if (maxChars !== null && (!Number.isSafeInteger(maxChars) || maxChars < 2000)) return null
  if (lang !== 'zh' && lang !== 'en') return null
  if (asOf !== null && !checkAsOf(asOf)) return null
  if (!('vector' in given) && !('embedKind' in given)) return { allows, limit, maxChars, asOf, lang }
  // 按意思找：向量和算它的模型的名字，要一起给
  const vector = queryVector(given.vector)
  const { embedKind } = given
  if (!vector || typeof embedKind !== 'string' || !embedKind.trim()) return null
  return { allows, limit, maxChars, asOf, lang, vector, embedKind }
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value)
    for (const key of Reflect.ownKeys(value)) deepFreeze(value[key])
  }
  return value
}

const isThenable = (value) => {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false
  try { return typeof value.then === 'function' } catch { return true }
}

// 宿主的 allows：每行交给它一份全新的、整份深冻结的拷贝；只认严格的 true / false。
// 返回 thenable 时先接住它的 rejection，再报错：没人接的 rejection 会让宿主进程退出。
function guardAllows(allows, marker) {
  const invalid = () => {
    const error = searchError('SEARCH_ALLOWS_INVALID')
    marker.add(error)
    return error
  }
  return (row) => {
    const { id, source, chatKey, at, day, kind } = row
    const view = deepFreeze(structuredClone({ id, source, chatKey, at, day, kind, state: row.then?.state }))
    let out
    try { out = allows(view) } catch { throw invalid() }
    if (out === true || out === false) return out
    if (isThenable(out)) {
      try { Promise.resolve(out).then(undefined, () => {}) } catch { }
    }
    throw invalid()
  }
}

// 进不了的行也不能当出处：引用它们的行一并进不来（keep 在 sourcedRows 里跟封存、撤回同一处判）
function eligible(row) {
  if (row.legacy || typeof row.id !== 'string' || row.id === '' || row.formerId) return false
  if (row.chatKey !== undefined && row.chatKey !== null && typeof row.chatKey !== 'string') return false
  return projectRecord(row).hasContent
}

// refsUpdated：引用的那件在这条写下之后又添了后记。byId 只有放行的行，也只数交得出去的后记。
function refsUpdated(row, byId) {
  return (Array.isArray(row.refsInfo) ? row.refsInfo : []).flatMap((p) => {
    const since = p.laterSince && notesSince((byId.get(p.id)?.later || []).filter((note) => plainObject(note) && laterNoteHasContent(note)), row.at)
    return since ? [{ id: p.id, count: since.count, latest: since.last.at }] : []
  })
}

// 白名单投影：别的经历的字段（反向引用、联想、章节、摘要）、refs、unfinished 一律不交进去。
// 后记先筛再交：没有可交付字段的整条去掉，laterIndex 只数留下来的后记。
function projectRow(row, lang, byId) {
  const updated = refsUpdated(row, byId)
  const then = row.then || {}
  const { quote } = then
  // refs 只在中文路径上带给 searchRows（附块用它判引用相连，不渲染）；只留字符串。英文的输入不变。
  const refs = lang === 'en' || !Array.isArray(then.refs) ? [] : then.refs.filter((id) => typeof id === 'string')
  return {
    id: row.id, source: row.source, chatKey: row.chatKey, at: row.at,
    then: { text: then.text, scene: then.scene, thought: then.thought, feeling: then.feeling,
      quote: quote && { text: quote.text, source: quote.source }, state: then.state,
      ...(refs.length ? { refs } : {}) },
    ...(updated.length ? { refsUpdated: updated } : {}),
    later: (Array.isArray(row.later) ? row.later : [])
      .filter((note) => plainObject(note) && laterNoteHasContent(note))
      .map(({ at, thought, feeling }) => ({ at, thought, feeling }))
  }
}

// 现在看得见、出处也都看得见的行。marker 认得出是 allows 自己抛的那一个
function visibleRows(dir, { asOf = null, allows } = {}, marker = null) {
  if (fs.existsSync(path.join(dir, DB_FILE))) throw searchError('SEARCH_BACKEND_UNSUPPORTED')
  try {
    return sourcedVisibleRows(dir, { asOf, backend: 'file', allows, keep: eligible })
  } catch (error) {
    if (marker?.has(error)) throw searchError('SEARCH_ALLOWS_INVALID')
    if (error?.code === 'MEMORY_CHANGED') throw searchError('SEARCH_STORE_BUSY')
    throw searchError('SEARCH_STORE_UNREADABLE')
  }
}

const idsOf = (rows) => new Map(rows.map((row) => [row.id, row]))

/**
 * 要算向量的字（refresh-vectors.js 用）：现在没封存、没撤回、出处也看得见的每一条，一段一个 { id, text }。
 * 哪个会话的都在里面：向量整个库共用一份，谁能看见谁，查的时候 allows 再挡。
 */
export function searchablePassages(dir) {
  const rows = visibleRows(dir)
  const byId = idsOf(rows)
  return rows.flatMap((row) => passagesOf(projectRecord(projectRow(row, 'zh', byId))).map(({ text }) => ({ id: row.id, text })))
}

/** 这一问看得见哪几条：Set。补算向量时拿它排先后 */
export function visibleIds(dir, { allows, asOf = null }) {
  return new Set(visibleRows(dir, { asOf, allows: guardAllows(allows, new WeakSet()) }).map((row) => row.id))
}

// 交给 searchRows 的 meaning。文件读不出来，当作还没算：照字面排，不挡这次查询
function meaningOf(dir, query, { vector, embedKind }, probe) {
  let lines = new Map()
  let languages = null
  let stored = null
  try { ({ lines, languages, probe: stored } = readVectors(dir, embedKind)) } catch { }
  return {
    query: vector,
    same: !probe || !stored || sameModel(stored, probe),
    known: !languages || languages[languageOf(query)],
    of: (id, text) => {
      const found = lines.get(keyOf(id, text))
      return found && unit(found.vector)
    }
  }
}

/** 参数不对就抛 SEARCH_ARG_INVALID。要先等向量才查的（search-by-meaning.js），等之前拿它问一声 */
export function checkSearchOptions(dir, query, options) {
  const args = readOptions(dir, query, options)
  if (!args) throw searchError('SEARCH_ARG_INVALID')
  return args
}

/**
 * searchMemory(dir, query, options) → searchRows 的完整结果 { status, text, moreGroups, items }。
 * options：allows（必填，宿主的可见性判断，同步返回 true / false）、limit（1–20，默认 10）、
 * maxChars（≥ 2000 或 null 不限，默认中文 16000、英文 32000）、asOf（YYYY-MM-DD 或带时区的完整时间）、lang（zh / en）、
 * vector 和 embedKind（一起给：问句的向量，和算它的模型的名字。先后就按字面、意思各一半排，结果多一个 vectors 说用没用上；
 * 库里那一头要先用 refreshVectors 算好）。
 * probe 只给 search-by-meaning.js 用，不算公开的：认模型那句话（PROBE）现在算出来的向量，拿来看服务底下换没换模型。
 */
export function searchMemory(dir, query, options = {}, probe = null) {
  const args = checkSearchOptions(dir, query, options)
  const marker = new WeakSet()
  const rows = visibleRows(dir, { asOf: args.asOf, allows: guardAllows(args.allows, marker) }, marker)
  try {
    const { limit, maxChars, lang } = args
    const byId = idsOf(rows)
    return searchRows(rows.map((row) => projectRow(row, lang, byId)), query, {
      limit, maxChars, lang,
      ...(args.vector ? { meaning: meaningOf(dir, query, args, probe) } : {}),
      ...(lang === 'en' ? { noteVariant: 'N1', packing: 'top1whole' } : { noteVariant: 'A', later: true })
    })
  } catch {
    throw searchError('SEARCH_INTERNAL')
  }
}
