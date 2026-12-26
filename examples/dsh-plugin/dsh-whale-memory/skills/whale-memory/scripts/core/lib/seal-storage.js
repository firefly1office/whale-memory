// file 默认读取前的「库 / JSONL」封存历史核对。JSONL 为准：库只能相同或落后一段尾巴。
import fs from 'node:fs'
import path from 'node:path'
import * as sealEvents from './seal-events.js'
import { fileVersion } from './file-version.js'

const DB = 'memory.sqlite'
const cache = new Map()

function coded(message, code, extra = {}) {
  return Object.assign(new Error(message), { code }, extra)
}

function keyOf(dir) {
  return [path.join(dir, DB), path.join(dir, DB + '-wal'), sealEvents.eventsFile(dir)]
    .map((file) => {
      try { return fileVersion(file) } catch (cause) {
        if (file !== sealEvents.eventsFile(dir)) throw cause
        const error = new Error('封存日志读不出来：' + String(cause?.message || cause))
        error.code = 'SEAL_EVENTS_UNREADABLE'
        error.cause = cause
        throw error
      }
    }).join('|')
}

// 缓存只保存内部值。工具拿到数组或行之后怎么改，都不能污染下一次核对。
function copyResult(value) {
  return {
    ...value,
    jsonl: Array.isArray(value.jsonl) ? value.jsonl.map((row) => ({ ...row })) : value.jsonl,
    store: Array.isArray(value.store) ? value.store.map((row) => ({ ...row })) : value.store
  }
}

function sameRow(a, b) {
  return JSON.stringify(a) === JSON.stringify(b)
}

function relationOf(jsonl, store) {
  const n = Math.min(jsonl.length, store.length)
  for (let i = 0; i < n; i += 1) if (!sameRow(jsonl[i], store[i])) return 'diverged'
  if (store.length > jsonl.length) return 'jsonl-prefix'
  if (store.length < jsonl.length) return 'store-prefix'
  return 'equal'
}

function readOnce(dir) {
  let DatabaseSync
  try { DatabaseSync = process.getBuiltinModule?.('node:sqlite')?.DatabaseSync } catch { DatabaseSync = null }
  if (typeof DatabaseSync !== 'function') {
    throw coded('目录里有 memory.sqlite，但当前 Node 没有 node:sqlite，没法核对封存历史。先在有 SQLite 的环境里跑核对工具，按结果补写或裁决，再移除库副本。（STORAGE_SEAL_UNVERIFIABLE）', 'STORAGE_SEAL_UNVERIFIABLE')
  }
  const file = sealEvents.readAll(dir)
  let db
  try {
    db = new DatabaseSync(path.join(dir, DB), { readOnly: true })
    // 两个只读进程同时打开 WAL 也会短暂争锁，立即重读往往还在同一次争用里。
    db.exec('PRAGMA busy_timeout = 100')
    // 审23-阻断3：库侧坏行也要数出来（以前 JSON.parse 抛错就当核不了，不合格行会混进比较）。
    const store = []
    let storeBad = 0
    for (const row of db.prepare("SELECT json FROM events WHERE kind = 'seal' ORDER BY seq").all()) {
      try {
        const parsed = JSON.parse(row.json)
        if (sealEvents.isValid(parsed)) store.push(parsed)
        else storeBad += 1
      } catch { storeBad += 1 }
    }
    return { file, store, storeBad, relation: relationOf(file.rows, store) }
  } finally {
    if (db) try { db.close() } catch { }
  }
}

/**
 * 返回 equal / store-prefix（允许）或 jsonl-prefix / diverged（默认读取拒绝）。
 * 判分叉前完整重读一次；成功结果按主库、WAL、JSONL 三个版本键缓存。
 */
export function checkSealStorage(dir, { useCache = true } = {}) {
  if (!fs.existsSync(path.join(dir, DB))) return { present: false, relation: 'none', jsonl: [], store: [] }
  const key = keyOf(dir)
  const hit = cache.get(dir)
  if (useCache && hit && hit.key === key) return copyResult(hit.value)
  let last
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const beforeKey = keyOf(dir)
    try {
      const got = readOnce(dir)
      const afterKey = keyOf(dir)
      last = { present: true, relation: got.relation, jsonl: got.file.rows, store: got.store, bad: got.file.bad, storeBad: got.storeBad }
      // 核对期间变过：这份结果可能来自两个时刻，既不能缓存，也不能直接判分叉。
      if (beforeKey !== afterKey) {
        last = { present: true, relation: 'unverifiable', error: new Error('核对期间 memory.sqlite / WAL / seal-events.jsonl 发生变化') }
        continue
      }
      if (got.relation === 'equal' || got.relation === 'store-prefix') {
        const value = { ...last }
        cache.set(dir, { key: beforeKey, value })
        return copyResult(value)
      }
    } catch (error) {
      if (error?.code === 'STORAGE_SEAL_UNVERIFIABLE') throw error
      last = { present: true, relation: 'unverifiable', error }
    }
  }
  if (last?.relation === 'unverifiable') {
    // 扩展错误码（如 SQLITE_BUSY_RECOVERY）的低八位仍是 SQLITE_BUSY。
    if ((last.error?.errcode & 255) === 5) {
      throw coded('记忆库正忙，暂时无法核对封存历史，请稍后重试。（Store busy. Try again shortly.）', 'STORE_BUSY', { cause: last.error })
    }
    throw coded('memory.sqlite 的封存历史核不出来：' + String(last.error?.message || last.error), 'STORAGE_SEAL_UNVERIFIABLE', { cause: last.error })
  }
  return last
}

export function assertSealStorage(dir, { code = 'STORAGE_SEAL_DIVERGED' } = {}) {
  const result = checkSealStorage(dir)
  // 库里的封存行有坏的：库到底多封了什么说不清，不能当「相同 / 落后」放行（以前解析失败就按核不了拒读，这里保持同样严格）
  if (result.storeBad) {
    throw coded('memory.sqlite 里有 ' + result.storeBad + ' 行封存事件认不出来，没法核对封存历史。先跑核对工具，再人工裁决。（STORAGE_SEAL_UNVERIFIABLE）', 'STORAGE_SEAL_UNVERIFIABLE', { storeBad: result.storeBad })
  }
  if (result.relation === 'jsonl-prefix' || result.relation === 'diverged') {
    throw coded('memory.sqlite 里有 seal-events.jsonl 没有的封存历史，或两边顺序分叉。拒绝默认读取；先跑核对工具，连续尾巴可补写，其余要人工裁决。（' + code + '）', code, { relation: result.relation })
  }
  return result
}

export function clearSealStorageCache(dir = null) {
  if (dir === null) cache.clear()
  else cache.delete(dir)
}

export const sealStorageInternals = { DB, relationOf, readOnce }
