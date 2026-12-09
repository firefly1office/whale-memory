// SQLite 容器的同步内核（阶段 1 续）：表结构、整库快照、写入。
//
// 为什么是同步的：loadAll / recall 是同步 API，宿主不用改一行；node:sqlite 的 DatabaseSync
// 本来就是同步的。node:sqlite 用 process.getBuiltinModule 同步取，取不到就**报错**，不静默退回 file。
// 这个文件只在真的要用 SQLite 时才去取 node:sqlite；只 import 它不会碰 node:sqlite（Node 20 照常能加载）。
//
// 换容器不换内容：记录和事件的 JSON 形状一个字不改，库里存的就是 JSONL 里那一行。
// 坏行口径也一样：事件用各自模块的 isValid 判，记录只看能不能解析——和读文件时完全同一条判据。
import fs from 'node:fs'
import path from 'node:path'
import * as laterEvents from './later-events.js'
import * as sealEvents from './seal-events.js'
import * as recallEvents from './recall-events.js'
import * as unfinishedEvents from './unfinished-events.js'
import * as linkEvents from './link-events.js'
import * as chapterEvents from './chapter-events.js'

export const DB_FILE = 'memory.sqlite'
export const RECORDS_FILE = 'self-experience.jsonl'

const fileOf = (mod) => path.basename(mod.eventsFile('.'))

// 事件种类 → 原来的 JSONL 文件、合格判据、索引用的主体 id。
// 契约里点名的四类之外，loadAll 还读联想与章节两类；只搬一部分的话，sqlite 读出来会缺东西，所以六类一起搬。
// subject：建索引用。联想按 from，章节按章节 id（不是经历 id），其余按经历 id。
// expIds：这条事件指向哪些经历（mustExist 要逐一确认在）。联想两头都算；章节不指向经历。
export const EVENT_KINDS = Object.freeze({
  later: { file: fileOf(laterEvents), valid: laterEvents.isValid, subject: (r) => r.id, expIds: (r) => [r.id] },
  seal: { file: fileOf(sealEvents), valid: sealEvents.isValid, subject: (r) => r.id, expIds: (r) => [r.id] },
  recall: { file: fileOf(recallEvents), valid: recallEvents.isValid, subject: (r) => r.id, expIds: (r) => [r.id] },
  unfinished: { file: fileOf(unfinishedEvents), valid: unfinishedEvents.isValid, subject: (r) => r.id, expIds: (r) => [r.id] },
  link: { file: fileOf(linkEvents), valid: linkEvents.isValid, subject: (r) => r.from, expIds: (r) => [r.from, r.to] },
  chapter: { file: fileOf(chapterEvents), valid: chapterEvents.isValid, subject: (r) => r.id, expIds: () => [] }
})
export const KIND_NAMES = Object.freeze(Object.keys(EVENT_KINDS))

// 迁移时要对账的全部源文件：一条经历文件 + 六类事件文件
export const SOURCE_FILES = Object.freeze([RECORDS_FILE, ...KIND_NAMES.map((k) => EVENT_KINDS[k].file)])

export function kindOf(kind) {
  // 只认自己的键：constructor / toString / __proto__ 这类原型上的名字不能混进来
  const k = typeof kind === 'string' && Object.hasOwn(EVENT_KINDS, kind) ? EVENT_KINDS[kind] : null
  if (!k) throw new Error('未知的事件类型：' + kind + '（支持 ' + KIND_NAMES.join(' / ') + '）')
  return k
}

function coded(message, code, extra = {}) {
  return Object.assign(new Error(message), { code }, extra)
}

// ---------------------------------------------------------------- node:sqlite

// 只用 process.getBuiltinModule（Node 22.3 起有）：凡是有 node:sqlite 的版本（>= 22.5）都有它，
// 不需要 createRequire 兜底（也就不多引一个 node:module，宿主的高危模块检查不会因此拦这份内核）
function loadSqlite() {
  let mod
  try { mod = typeof process.getBuiltinModule === 'function' ? process.getBuiltinModule('node:sqlite') : undefined } catch { mod = undefined }
  if (!mod || typeof mod.DatabaseSync !== 'function') {
    throw coded('当前 Node 拿不到内置的 node:sqlite（需要 >= 22.5；22.13 起默认可用，22.5–22.12 要加 --experimental-sqlite；用 --no-experimental-sqlite 关掉了也会这样）。请改用 file 后端——这里不会替你静默降级。', 'SQLITE_UNAVAILABLE')
  }
  return mod
}

/** 拿不到 node:sqlite 就抛 SQLITE_UNAVAILABLE（不打开任何文件）。 */
export function requireSqlite() {
  loadSqlite()
}

/** 这台机器上能不能用 SQLite 后端（不打开任何文件）。 */
export function sqliteAvailable() {
  try { loadSqlite(); return true } catch { return false }
}

// ---------------------------------------------------------------- 表结构

export function ensureSchema(db) {
  // 建表必须一次成。DDL 逐条自动提交的话，第一次建库时进程被杀（或盘满）会留下"有 records、没 events"
  // 的半截库，之后读路径会永远报缺表。SQLite 的 DDL 在事务里可以整组回滚，包一层就好。
  db.exec('BEGIN IMMEDIATE')
  try {
    createTables(db)
    db.exec('COMMIT')
  } catch (error) {
    // 回滚本身也可能失败（连接已坏）：不能盖掉真正的错误
    try { db.exec('ROLLBACK') } catch { }
    throw error
  }
}

function createTables(db) {
  db.exec(`CREATE TABLE IF NOT EXISTS records (
    id TEXT PRIMARY KEY,
    day TEXT NOT NULL,
    at TEXT NOT NULL,
    json TEXT NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS idx_records_day ON records(day)')
  // 事件：seq 就是追加顺序（= 原 JSONL 里的行序）；json 是那一行原样
  db.exec(`CREATE TABLE IF NOT EXISTS events (
    seq INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    exp_id TEXT,
    at TEXT,
    json TEXT NOT NULL
  )`)
  db.exec('CREATE INDEX IF NOT EXISTS idx_events_kind_exp ON events(kind, exp_id)')
  // 迁移时每个源文件的字节数：读的时候拿来判断 JSONL 在迁移之后有没有又被写过
  db.exec(`CREATE TABLE IF NOT EXISTS sources (
    file TEXT PRIMARY KEY,
    size INTEGER NOT NULL,
    migrated_at TEXT NOT NULL
  )`)
}

/**
 * 打开库。create=false 时库不存在就返回 null（读路径不许顺手建出一个空库）。
 * 先取 node:sqlite 再看文件：拿不到 node:sqlite 时，不管库在不在都报错。
 */
export function openDatabase(dir, { create = false } = {}) {
  return openDatabaseFile(path.join(dir, DB_FILE), { create })
}

/** 同上，但直接给库文件路径（迁移先建在临时文件名上，对拍通过再改名）。建表失败时句柄当场关掉，不漏。 */
export function openDatabaseFile(file, { create = false } = {}) {
  const { DatabaseSync } = loadSqlite()
  if (!create && !fs.existsSync(file)) return null
  if (create) fs.mkdirSync(path.dirname(file), { recursive: true })
  const db = new DatabaseSync(file)
  // 另一个进程正拿着写锁时等一会儿，而不是立刻抛原始的 "database is locked"（S4 复审抓到的）。
  // N3 把等待放到 5 秒（原来是 3 秒），并在 beginImmediate() 里再加有限次重试。
  // 契约仍不承诺多写者：这里只是把"两次写入撞上"从难看的原文错误变成"最多等一会儿"。
  try { db.exec('PRAGMA busy_timeout = 5000') } catch { }
  if (create) {
    try {
      db.exec('PRAGMA journal_mode = WAL')
      db.exec('PRAGMA synchronous = NORMAL')
      ensureSchema(db)
    } catch (error) {
      try { db.close() } catch { }
      throw error
    }
  }
  return db
}

// ---------------------------------------------------------------- 并发写（N3）
//
// BEGIN IMMEDIATE 撞上另一个进程的写事务时，SQLite 先按 busy_timeout（上面设的 5 秒）自己等；
// 等完还输就抛原始的 SQLITE_BUSY / "database is locked"。这里再有限次重试（3 次，50/100ms），
// 仍然不行就换成明确的 STORE_BUSY——调用方知道该稍后重试，而不是看到一句英文原文。
const BUSY_ERRCODES = new Set([5, 6]) // SQLITE_BUSY / SQLITE_LOCKED
const BUSY_ATTEMPTS = 3

function isBusy(error) {
  if (!error) return false
  if (BUSY_ERRCODES.has(Number(error.errcode))) return true
  return /SQLITE_BUSY|SQLITE_LOCKED|database is locked|database table is locked/i.test(String(error.code || '') + ' ' + String(error.message || ''))
}

// 同步睡一下（DatabaseSync 是同步 API，不能 await）
function sleepBlocking(ms) {
  try { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms) } catch { const t = Date.now(); while (Date.now() - t < ms) { /* spin */ } }
}

/**
 * BEGIN IMMEDIATE + 有限次重试。撞锁重试，别的一律原样抛。
 * @param {object} db node:sqlite 的 DatabaseSync（或同样的接口）
 * @param {{ attempts?: number, baseDelayMs?: number }} [opts]
 */
export function beginImmediate(db, { attempts = BUSY_ATTEMPTS, baseDelayMs = 50 } = {}) {
  const tries = Number.isInteger(attempts) && attempts > 0 ? attempts : BUSY_ATTEMPTS
  for (let i = 0; i < tries; i += 1) {
    try {
      db.exec('BEGIN IMMEDIATE')
      return
    } catch (error) {
      if (!isBusy(error)) throw error
      if (i === tries - 1) {
        throw coded('库被另一个进程的写事务占着（busy_timeout 用完，又重试了 ' + tries + ' 次）：稍后再写，别并发硬顶。（store busy）', 'STORE_BUSY', { cause: error, attempts: tries })
      }
      sleepBlocking(baseDelayMs * (i + 1))
    }
  }
}

export function tablesOf(db) {
  return new Set(db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map((r) => r.name))
}

// ---------------------------------------------------------------- 写入（调用方负责事务）

export function insertRecord(db, record) {
  if (!record || typeof record.id !== 'string' || !record.id) throw new Error('记录缺少 id')
  try {
    db.prepare('INSERT INTO records (id, day, at, json) VALUES (?, ?, ?, ?)')
      .run(record.id, String(record.day || ''), String(record.at || ''), JSON.stringify(record))
  } catch (error) {
    // 同一个 id 写两次是调用方的 bug；契约里 id 永不复用，这里直接拒绝
    if (String(error?.message || '').includes('UNIQUE')) throw new Error('id 已存在：' + record.id)
    throw error
  }
  return record
}

export function insertEvent(db, kind, row) {
  const k = kindOf(kind)
  if (!k.valid(row)) throw new Error(kind + ' 事件不合格（缺必填字段），拒绝写入')
  db.prepare('INSERT INTO events (kind, exp_id, at, json) VALUES (?, ?, ?, ?)')
    .run(kind, String(k.subject(row) ?? ''), String(row.at ?? ''), JSON.stringify(row))
  return row
}

export function recordExists(db, id) {
  return Boolean(db.prepare('SELECT 1 AS ok FROM records WHERE id = ?').get(String(id)))
}

export function writeSources(db, sizes, at = new Date().toISOString()) {
  const stmt = db.prepare('INSERT OR REPLACE INTO sources (file, size, migrated_at) VALUES (?, ?, ?)')
  for (const [file, size] of Object.entries(sizes)) stmt.run(file, Number(size) || 0, at)
}

// ---------------------------------------------------------------- 同步写入（阶段 5 · S4：写路径切 sqlite）
//
// 读早就能走 sqlite，写原来只在 JSONL 上——库一旦落后于 JSONL，读路径就报 STORAGE_STALE。
// 这一节把写也接上，规矩和读一样：宁可报错，不许把"库缺了旧行"洗成"库是新的"。
//   · 一次写入 = 一个事务：记录 / 事件 / 文件副作用 / sources 刷新全在里面，失败整组回滚；
//   · 进来先对账（checkFresh）：库和 JSONL 对不上就拒绝，让调用方重新迁移，而不是往上叠；
//   · 双写时 JSONL 在事务里写（appendToStore 的 fileWrite）：崩在"写了 JSONL、还没提交"之间，
//     库里没有这一行、sources 也没刷新 → 读路径 fail closed，重新迁移即可，不会读出半条；
//   · 独写（不进 JSONL）时 JSONL 不动，sources 刷成同一批字节数（等于没变），读路径照样对得上。

function storeNotMigrated() {
  return coded('这个目录还没有 ' + DB_FILE + '：先用 tools/migrate-storage.mjs 迁移，或者继续用 file 后端（不会替你建一个空库，也不会静默退回 file）。（store is not migrated）', 'STORAGE_NOT_MIGRATED')
}

// 写 / 读之前：库在不在（调用方已开）、表齐不齐、和目录里的 JSONL 对不对得上。任意一条不成立就抛。
function assertStoreReady(db, dir) {
  let tables
  try { tables = tablesOf(db) } catch (error) { throw unreadable(error) }
  if (!tables.has('records') || !tables.has('events')) {
    throw coded(DB_FILE + ' 缺表（' + ['records', 'events'].filter((t) => !tables.has(t)).join('、') + '）：结构不全的库不能写，先移走它重新迁移。', 'STORAGE_INCOMPLETE')
  }
  if (!tables.has('sources')) {
    throw coded(DB_FILE + ' 缺 sources 表（阶段 1 早期建的库）：没法判断库和 JSONL 对不对得上，先移走它重新迁移。', 'STORAGE_INCOMPLETE')
  }
  checkFresh(db, dir, true)
}

/**
 * 同步写入：一次调用 = 一个事务。
 * @param {string} dir
 * @param {{ record?: object|null, events?: {kind: string, row: object}[], fileWrite?: null|(() => void) }} writes
 *   record    要插的记录（原样整行 JSON）；null 表示这次不写记录
 *   events    要插的事件（kind 见 EVENT_KINDS；同一层事务里逐一校验）
 *   fileWrite 双写时把同一批东西追加进 JSONL。在事务里、sources 刷新之前跑；抛了就整组回滚
 * @param {{ refreshSources?: boolean }} opts 默认刷新（双写与独写都刷；独写时字节数不变）
 * @returns {{ record: boolean, events: number }}
 */
export function appendToStore(dir, { record = null, events = [], fileWrite = null } = {}, { refreshSources = true } = {}) {
  const db = openDatabase(dir)
  if (!db) throw storeNotMigrated()
  try {
    beginImmediate(db)
    try {
      assertStoreReady(db, dir)
      if (record) insertRecord(db, record)
      for (const e of events || []) insertEvent(db, e && e.kind, e && e.row)
      if (typeof fileWrite === 'function') fileWrite()
      if (refreshSources) writeSources(db, sourceSizes(dir))
      db.exec('COMMIT')
      return { record: Boolean(record), events: (events || []).length }
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { }
      throw error
    }
  } finally {
    try { db.close() } catch { }
  }
}

/**
 * 同步读事务：fn(db) 里读。进来先对账（没迁移 / 缺表 / 库过期都抛），
 * 给写路径做"这条经历在不在""上次封存动作是什么"这类判断用——和写用同一套口径。
 */
export function readFromStore(dir, fn) {
  const db = openDatabase(dir)
  if (!db) throw storeNotMigrated()
  try {
    db.exec('BEGIN')
    try {
      assertStoreReady(db, dir)
      const out = fn(db)
      db.exec('COMMIT')
      return out
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { }
      throw error
    }
  } finally {
    try { db.close() } catch { }
  }
}

/** 库里的一条记录（原样 JSON）；没有就是 null，坏 JSON 也当 null（写路径只拿它认 id） */
export function recordOfStore(db, id) {
  const row = db.prepare('SELECT json FROM records WHERE id = ?').get(String(id))
  if (!row) return null
  try { return JSON.parse(row.json) } catch { return null }
}

/** 0.10 之前的旧 id 认领表：formerId → [当前 id...]（写路径认旧 id 用） */
export function legacyOwnersOfStore(db) {
  const owners = new Map()
  for (const r of db.prepare('SELECT json FROM records ORDER BY rowid').all()) {
    let row
    try { row = JSON.parse(r.json) } catch { continue }
    const former = row && row.formerId ? String(row.formerId) : ''
    if (!former) continue
    const list = owners.get(former)
    if (list) list.push(String(row.id))
    else owners.set(former, [String(row.id)])
  }
  return owners
}

/**
 * 只在库里的一条经历（按主键找）用过的旧 id，以及库里还有谁也在用它（给撤回用）。
 * 返回 { formerId, storeOwners: 库里拿它当旧 id 的经历数（含自己）, pkTaken: 库里有没有记录拿它当主键 }；
 * 没有库、找不到、没有旧 id 时 formerId 是 ''。
 */
export function storeAliasOf(dir, id) {
  const none = { formerId: '', storeOwners: 0, pkTaken: false }
  return withEraseLookup(dir, none, (db) => {
    const row = db.prepare('SELECT json FROM records WHERE id = ?').get(String(id))
    if (!row) return none
    const rec = JSON.parse(row.json)
    const former = rec && rec.formerId ? String(rec.formerId) : ''
    if (!former) return none
    return {
      formerId: former,
      storeOwners: (legacyOwnersOfStore(db).get(former) || []).length,
      pkTaken: Boolean(db.prepare('SELECT 1 AS x FROM records WHERE id = ?').get(former))
    }
  })
}

/** 库里拿这个旧 id 当旧 id 的经历（当前 id 列表）；没有库或打不开时是 [] */
export function storeOwnersOfAlias(dir, alias) {
  return withEraseLookup(dir, [], (db) => legacyOwnersOfStore(db).get(String(alias)) || [])
}

/** 这条经历在库里的最后一次封存动作：{ action:'seal'|'unseal'|'', at, day, note, bad }。bad>0 表示封存事件有坏行。 */
export function lastSealOfStore(db, id) {
  const { rows, bad } = readEvents(db, 'seal')
  const mine = rows.filter((r) => String(r.id) === String(id))
  const last = mine[mine.length - 1] || null
  return {
    action: last ? String(last.action) : '',
    at: last ? String(last.at || '') : '',
    day: last ? String(last.day || '') : '',
    note: last ? String(last.note || '') : '',
    bad
  }
}

/**
 * 库里这条记录的**原始那一行 JSON**（给擦除用）；库里没有 / 打不开 / 没迁移 都返回 ''。
 * 为什么擦除要问库：`dualWrite:false` 时记录只在库里，JSONL 里根本没有这一行——
 * 只看 JSONL 会把它当成"已经没了"，于是库里的行被删掉、墓碑却不写（S4 复审抓到的）。
 * 有库却查不了（被锁、坏了）就抛错：查不到不能当成"没有"，撤回会据此删错或漏删（0.38 复核实测）。
 */
export function storeRecordJson(dir, ids) {
  const wanted = [...new Set((Array.isArray(ids) ? ids : [ids]).map((x) => String(x || '')).filter(Boolean))]
  if (!wanted.length) return ''
  return withEraseLookup(dir, '', (db) => {
    const stmt = db.prepare('SELECT json FROM records WHERE id = ?')
    for (const id of wanted) {
      const row = stmt.get(id)
      if (row && row.json) return String(row.json)
    }
    return ''
  })
}

// 撤回前查库：没有库就返回 empty；有库但打不开、查的时候出错（比如被别的连接锁着），一律抛错，不当成"没有"
function withEraseLookup(dir, empty, fn) {
  if (!statDatabase(dir)) return empty
  let db
  try {
    db = openDatabase(dir)
  } catch (error) {
    throw coded(DB_FILE + ' 查不了（' + String(error && error.message ? error.message : error) + '）：没法确认归属，这次撤回不做。', 'ERASE_STORE_UNREADABLE')
  }
  if (!db) return empty
  try {
    return fn(db)
  } catch (error) {
    throw coded(DB_FILE + ' 查不了（' + String(error && error.message ? error.message : error) + '）：没法确认归属，这次撤回不做。', 'ERASE_STORE_UNREADABLE')
  } finally { try { db.close() } catch { } }
}

// ---------------------------------------------------------------- 读

/** 源文件现在的字节数；不存在算 0。读不出来（权限、是目录）就抛。 */
export function sourceSizes(dir) {
  const out = {}
  for (const name of SOURCE_FILES) {
    try {
      const st = fs.statSync(path.join(dir, name))
      if (!st.isFile()) throw coded(name + ' 不是普通文件', 'EISDIR')
      out[name] = st.size
    } catch (error) {
      if (error && error.code === 'ENOENT') out[name] = 0
      else throw error
    }
  }
  return out
}

// 一列 json 文本 → { rows, bad }：解析不了或不合格的算坏行（和读 JSONL 时同一条判据）
function parseColumn(texts, valid = null) {
  const rows = []
  let bad = 0
  for (const text of texts) {
    try {
      const r = JSON.parse(text)
      if (!valid || valid(r)) rows.push(r)
      else bad += 1
    } catch { bad += 1 }
  }
  return { rows, bad }
}

function emptySnapshot() {
  const events = {}
  for (const k of KIND_NAMES) events[k] = { rows: [], bad: 0 }
  return { records: { rows: [], bad: 0 }, events }
}

/**
 * 整库快照：一次读事务里把记录和六类事件全读出来，保证看到的是同一个时刻。
 *
 * fail closed 的几种情况（都抛，不返回空）：
 *   · 拿不到 node:sqlite                          → SQLITE_UNAVAILABLE
 *   · 没有 memory.sqlite，但目录里有 JSONL 数据     → STORAGE_NOT_MIGRATED（没迁移过，不能当"她什么都没写"）
 *   · 库是阶段 1 早期建的、没有事件表              → STORAGE_INCOMPLETE（记录在库里、事件不在，读一半就断）
 *   · JSONL 在迁移之后又变了（写路径还在 JSONL 上） → STORAGE_STALE（sqlite 读出来会少最新的东西）
 *   · 库本身读不出来                              → STORAGE_UNREADABLE
 * 目录里既没有库、也没有任何 JSONL 数据：如实返回空。
 */
export function readSnapshot(dir) {
  let db
  try { db = openDatabase(dir) } catch (error) {
    if (error && error.code === 'SQLITE_UNAVAILABLE') throw error
    throw unreadable(error)
  }
  if (!db) {
    const present = Object.entries(sourceSizes(dir)).filter(([, size]) => size > 0).map(([name]) => name)
    if (present.length) {
      throw coded('这个目录还没迁移到 SQLite（没有 ' + DB_FILE + '），但有 JSONL 数据：' + present.join('、') + '。先跑 tools/migrate-storage.mjs，或继续用 file 后端；不能当成"什么都没有"。', 'STORAGE_NOT_MIGRATED', { files: present })
    }
    return emptySnapshot()
  }
  try {
    let tables
    try { tables = tablesOf(db) } catch (error) { throw unreadable(error) }
    if (!tables.has('records') || !tables.has('events')) {
      throw coded(DB_FILE + ' 缺表（' + ['records', 'events'].filter((t) => !tables.has(t)).join('、') + '）：多半是阶段 1 早期只搬了记录的库。移走它重新迁移，否则记录在库里、事件不在，读一半就断。', 'STORAGE_INCOMPLETE')
    }
    checkFresh(db, dir, tables.has('sources'))
    let recordTexts
    let eventRows
    try {
      db.exec('BEGIN')
      try {
        recordTexts = db.prepare('SELECT json FROM records ORDER BY rowid').all().map((r) => r.json)
        eventRows = db.prepare('SELECT kind, json FROM events ORDER BY seq').all()
        db.exec('COMMIT')
      } catch (error) {
        try { db.exec('ROLLBACK') } catch { }
        throw error
      }
    } catch (error) { throw unreadable(error) }
    const snap = emptySnapshot()
    snap.records = parseColumn(recordTexts)
    const texts = {}
    for (const k of KIND_NAMES) texts[k] = []
    // 不认识的事件种类（更新版本写进来的）：契约里新增事件类型算兼容，这里不认识就不读，也不当坏行
    for (const r of eventRows) if (texts[r.kind]) texts[r.kind].push(r.json)
    for (const k of KIND_NAMES) snap.events[k] = parseColumn(texts[k], EVENT_KINDS[k].valid)
    return snap
  } finally {
    try { db.close() } catch { }
  }
}

function unreadable(cause) {
  const error = coded('记忆库读不出来（' + DB_FILE + '）：' + String(cause && cause.message ? cause.message : cause), 'STORAGE_UNREADABLE')
  error.cause = cause
  return error
}

// 只追加的文件，追加就一定变长：字节数对不上 = 迁移之后又写过（或被换过）。
// 库不是迁移来的（没有 sources）时，目录里任何 JSONL 数据都没进库，同样算对不上。
function checkFresh(db, dir, hasSources) {
  const recorded = new Map()
  if (hasSources) {
    for (const r of db.prepare('SELECT file, size FROM sources').all()) recorded.set(r.file, Number(r.size))
  }
  const now = sourceSizes(dir)
  const changed = SOURCE_FILES.filter((name) => now[name] !== (recorded.get(name) ?? 0))
  if (changed.length) {
    throw coded('memory.sqlite 和目录里的 JSONL 对不上：' + changed.join('、') + ' 在迁移之后变了（写路径还在 JSONL 上）。sqlite 读出来会少东西，所以拒绝；重新迁移，或继续用 file 后端。', 'STORAGE_STALE', { files: changed })
  }
}

/** 某一类事件（按追加顺序）。坏行与不合格行计数，交给调用方决定要不要 fail closed。 */
export function readEvents(db, kind) {
  const k = kindOf(kind)
  const texts = db.prepare('SELECT json FROM events WHERE kind = ? ORDER BY seq').all(kind).map((r) => r.json)
  return parseColumn(texts, k.valid)
}

/** 全部记录（按写入顺序），坏行计数。 */
export function readRecords(db) {
  return parseColumn(db.prepare('SELECT json FROM records ORDER BY rowid').all().map((r) => r.json))
}

// ---------------------------------------------------------------- 擦除（阶段 4）
//
// 撤回一条经历时，SQLite 副本里也得把它删掉——不然 JSONL 里没了、库里还留着，等于没删干净。
// 两件事必须分开：
//   1. eraseReadiness()：动手之前先确认"库在不在、结构全不全、和 JSONL 对不对得上"。
//      拿不到 node:sqlite / 库缺表 → 直接抛（不许只删一半：一边删了、另一边删不了最糟）。
//      "过期"不算错——照样能删，但**不能刷新 sources**，否则会把"库缺了最近的记录"伪装成"库是新的"。
//   2. eraseFromStore()：一个事务里删 records + events（seal 留着），提交后按需刷新 sources。
//      墓碑写失败不回滚删除，这个取舍写在 docs/erase-audit-zh.md 里。
//
// 注意：SQLite 删除行之后，旧字节可能还留在文件页里。擦除路径会先开 secure_delete（见 eraseFromStore）；
// 其余删除路径不保证，所以"按原始字节能不能搜到正文"只对擦除做承诺。
// 这不是"没擦掉"，是"磁盘上的碎片不追溯"——和备份里的历史副本一样，文档里写明不承诺。

// 库文件本身的存在性/形状：不存在 = null；是目录 / 0 字节 = 抛（不能当"没有库"糊弄过去）
function statDatabase(dir) {
  const file = path.join(dir, DB_FILE)
  let st
  try {
    st = fs.statSync(file)
  } catch (error) {
    if (error && error.code === 'ENOENT') return null
    throw coded(DB_FILE + ' 读不出来：' + String(error && error.message ? error.message : error), 'STORAGE_UNREADABLE')
  }
  if (!st.isFile()) throw coded(DB_FILE + ' 不是普通文件（是目录？）：不能当库用，先移走它。', 'STORAGE_UNREADABLE')
  if (st.size === 0) throw coded(DB_FILE + ' 是 0 字节的空文件，不是完整的库（先移走它重新迁移）。', 'STORAGE_INCOMPLETE')
  return st
}

/** 擦除前的体检：库不存在 = { present:false }；存在但打不开/不全/0 字节 = 抛；过期 = fresh:false。 */
export function eraseReadiness(dir) {
  // 没有库就不碰 node:sqlite：Node 20 上擦一个只用 file 后端的目录必须照常能跑
  if (!statDatabase(dir)) return { present: false, fresh: false }
  let db
  try {
    db = openDatabase(dir)
  } catch (error) {
    if (error && error.code === 'SQLITE_UNAVAILABLE') throw error
    throw unreadable(error)
  }
  if (!db) return { present: false, fresh: false }
  try {
    let tables
    try { tables = tablesOf(db) } catch (error) { throw unreadable(error) }
    if (!tables.has('records') || !tables.has('events')) {
      throw coded(DB_FILE + ' 缺表（' + ['records', 'events'].filter((t) => !tables.has(t)).join('、') + '）：结构不全的库不能拿来擦，先移走它重新迁移。', 'STORAGE_INCOMPLETE')
    }
    // sources 是"库和 JSONL 对不对得上"的唯一依据；没有它就没法判断过期，宁可拒绝
    if (!tables.has('sources')) {
      throw coded(DB_FILE + ' 缺 sources 表（阶段 1 早期建的库）：没法判断这个库是不是过期，先移走它重新迁移。', 'STORAGE_INCOMPLETE')
    }
    let fresh = true
    try { checkFresh(db, dir, true) } catch (error) {
      if (error && error.code === 'STORAGE_STALE') fresh = false
      else throw unreadable(error)
    }
    return { present: true, fresh }
  } finally {
    try { db.close() } catch { }
  }
}

// 过期库擦完之后必须继续过期：把 sources 全都写成 -1 这个不可能等于真实字节数的哨兵。
// 只靠"不刷新"不够——JSONL 删小之后可能恰好缩回迁移时记的字节数，checkFresh 就会误判成"对得上"。
const STALE_SIZE = -1
function invalidateSources(db) {
  const st = db.prepare('INSERT OR REPLACE INTO sources (file, size, migrated_at) VALUES (?, ?, ?)')
  const at = new Date().toISOString()
  for (const name of SOURCE_FILES) st.run(name, STALE_SIZE, at)
}

// 库里的事件种类 → 指向经历的字段。exp_id 是写入时按同一字段算出来的索引（later/recall/unfinished 是 id，link 是 from）。
export const STORE_EVENT_OWNERS = Object.freeze({ later: ['id'], recall: ['id'], unfinished: ['id'], link: ['from', 'to'] })

/**
 * 一行库事件和一组经历 id 的关系。撤回（eraseFromStore）和导入（withdrawal-plan 的 purgeStore）用同一套判据：
 * 'skip'：不牵涉这组 id；'drop'：内容指向它们（联想看两头），索引也和内容对得上，删；
 * 'conflict'：索引或内容里任一头牵涉到它们，但索引和内容指的不是同一条经历（或内容读不出来），分不清归属。
 * 以前撤回只看联想的 from 和索引，漏了 to：正文 B→A、索引误记成 C，撤回 A 会删这条联想，导入同一包却拒绝（第五轮复核）。
 */
export function judgeStoreEvent(kind, expId, json, keys) {
  const fields = STORE_EVENT_OWNERS[kind]
  if (!fields) return 'skip'
  let body = null
  try { body = JSON.parse(json) } catch { body = null }
  const owners = []
  if (body && typeof body === 'object') {
    for (const k of fields) if (body[k] !== undefined && body[k] !== null && body[k] !== '') owners.push(String(body[k]))
  }
  const index = String(expId)
  if (!keys.has(index) && !owners.some((id) => keys.has(id))) return 'skip'
  if (!owners.length || owners[0] !== index) return 'conflict'
  return 'drop'
}

/**
 * 从 SQLite 副本里删掉这些 id 的经历与关联事件（seal 保留，章节不指向经历所以不动）。
 * 删除与 sources 更新在**同一个事务**里：要么都成，要么都不成（不会出现"记录删了、source 还挂着旧尺寸"）。
 * @param {string} dir
 * @param {string[]} ids 要删的经历 id
 * @param {{ refreshSources?: boolean, recordIds?: string[], aliasIds?: string[] }} opts refreshSources：擦除前库和 JSONL 对得上时才为 true
 *   （这时删完把 sources 的字节数刷成现在 JSONL 的大小；否则写 -1 哨兵，让库继续保持过期、读路径 fail closed）
 *   recordIds：要删的经历记录的主键（这条经历自己的当前 id）；不给就按 ids 全部当主键删（老行为）。
 *   aliasIds：这条经历的旧 id，只用来删挂在上面的事件；库里要是有记录拿它当主键，说明它也是别人的 id，整次拒绝。
 */
export function eraseFromStore(dir, ids, { refreshSources = false, recordIds = null, aliasIds = [] } = {}) {
  if (!statDatabase(dir)) return { present: false, records: 0, events: 0 }
  const wanted = [...new Set((Array.isArray(ids) ? ids : []).map(String).filter(Boolean))]
  const db = openDatabase(dir)
  if (!db) return { present: false, records: 0, events: 0 }
  try {
    let records = 0
    let events = 0
    // 擦除要把旧页里的字节也抹掉：否则被删的正文还留在库文件里（验收抓到的）
    db.exec('PRAGMA secure_delete = ON')
    beginImmediate(db)
    try {
      // 先核对：事件的索引（exp_id）和内容（json 里的 id / from / to）指向的经历对不上、又牵涉到要删的 id，
      // 按索引删就可能删掉别人的后记（第四轮复核实测）。不猜，整次拒绝；事务回滚，撤回那边会把 JSONL 也放回去。
      // 判据和导入共用 judgeStoreEvent。seal 留着（封存状态不是正文）；章节的 exp_id 存的是章节 id，不在判据里。
      const want = new Set(wanted)
      let conflicts = 0
      const dropSeqs = []
      for (const row of db.prepare("SELECT seq, kind, exp_id, json FROM events WHERE kind IN ('later', 'recall', 'unfinished', 'link')").all()) {
        const verdict = judgeStoreEvent(row.kind, row.exp_id, row.json, want)
        if (verdict === 'conflict') conflicts += 1
        else if (verdict === 'drop') dropSeqs.push(row.seq)
      }
      if (conflicts) {
        throw coded(DB_FILE + ' 里有 ' + conflicts + ' 行事件的索引和内容指向的经历对不上，又牵涉到要撤回的经历：分不清归属，这次撤回不做（库和文件都没改）。先导出库里的内容核对，再重新迁移。', 'ERASE_STORE_INDEX_CONFLICT')
      }
      // 记录：主键和内容里的 id 对不上、又牵涉到要删的经历，按主键删就可能删掉别人的正文；
      // 这条经历的旧 id 被库里另一条记录当主键用着，按旧 id 删事件也会删到别人头上。都分不清，整次拒绝。
      const recIds = new Set((Array.isArray(recordIds) ? recordIds : wanted).map(String))
      const aliases = new Set((Array.isArray(aliasIds) ? aliasIds : []).map(String))
      let recConflicts = 0
      let aliasTaken = 0
      for (const row of db.prepare('SELECT id, json FROM records').all()) {
        let body = null
        try { body = JSON.parse(row.json) } catch { body = null }
        const pk = String(row.id)
        const inner = body && body.id !== undefined && body.id !== null ? String(body.id) : ''
        if (pk !== inner && (recIds.has(pk) || recIds.has(inner))) recConflicts += 1
        if (aliases.has(pk)) aliasTaken += 1
      }
      if (recConflicts || aliasTaken) {
        throw coded(DB_FILE + ' 里' + (recConflicts ? '有 ' + recConflicts + ' 条记录的主键和内容里的 id 对不上' : '') + (recConflicts && aliasTaken ? '，' : '') + (aliasTaken ? '这条经历的旧 id 被另外 ' + aliasTaken + ' 条记录当主键用着' : '') + '：分不清归属，这次撤回不做（库和文件都没改）。', 'ERASE_STORE_RECORD_CONFLICT')
      }
      const delRecord = db.prepare('DELETE FROM records WHERE id = ?')
      for (const id of recIds) records += Number(delRecord.run(id).changes || 0)
      // 事件：上面判成 drop 的（后记、想起、没弄完按 id，联想按两头），按行号删。
      // 以前按「不是 seal 就按 exp_id 删」，经历 id 恰好和某个章节 id 同名时会把章节删掉（第三轮复核实测）。
      const delSeq = db.prepare('DELETE FROM events WHERE seq = ?')
      for (const seq of dropSeqs) events += Number(delSeq.run(seq).changes || 0)
      if (refreshSources) writeSources(db, sourceSizes(dir))
      else invalidateSources(db)
      db.exec('COMMIT')
    } catch (error) {
      try { db.exec('ROLLBACK') } catch { }
      throw error
    }
    return { present: true, records, events }
  } finally {
    try { db.close() } catch { }
  }
}
