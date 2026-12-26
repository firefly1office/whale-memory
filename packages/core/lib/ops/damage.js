// 记忆目录、备份包里有没有坏了的地方。恢复演练和备份共用这一套，两边说的才是同一回事。
// 只读，不改任何文件。结果里只有文件名、行号和条数，不带原文。
import { isUtf8 } from 'node:buffer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import * as laterEvents from '../later-events.js'
import * as recallEvents from '../recall-events.js'
import * as unfinishedEvents from '../unfinished-events.js'
import * as sealEvents from '../seal-events.js'
import * as linkEvents from '../link-events.js'
import * as chapterEvents from '../chapter-events.js'
import * as unsaid from '../unsaid.js'
import * as imagined from '../imagined.js'
import * as factKey from '../fact-key.js'
import * as tombstones from '../tombstones.js'
import { DB_FILE, EVENT_KINDS, KIND_NAMES, RECORDS_FILE, openDatabase } from '../sqlite-store.js'
import { buildIdentityTable, classifyRow } from '../identity.js'
import { EVENT_OWNERS, ownersOf, readStoreEntries, tombKeys } from '../withdrawal-plan.js'

const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
const FULL = { includeSealed: true, reason: 'restore-check' }

// 经历主文件本身也可能有坏行：loadAll 会跳过，但备份演练不能因此默认它没问题。
function badExperiences(memDir) {
  const file = path.join(memDir, 'self-experience.jsonl')
  if (!fs.existsSync(file)) return 0
  let bad = 0
  for (const line of fs.readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      if (!classifyRow(r).ok) bad += 1
    } catch { bad += 1 }
  }
  return bad
}

// 数坏行的文件：文件名 → 照各自的合格标准数。事实键（fact-events.jsonl）也算：它有坏行时，现行事实整份拒读
const BAD_LINES = {
  [RECORDS_FILE]: badExperiences,
  ...Object.fromEntries([laterEvents, recallEvents, unfinishedEvents, sealEvents, linkEvents, chapterEvents, factKey].map((m) => [m.internals.FILE, (dir) => m.readAll(dir, FULL).bad])),
  [unsaid.internals.FILE]: unsaid.badLines,
  [imagined.internals.FILE]: imagined.badLines
}

/** 有坏行的文件：[[文件名, 几行], …]。末尾断了的半行（torn，见 tornTails）不算 */
export function badFiles(dir, torn = tornTails(dir)) {
  const half = new Set(torn.map((t) => t.name))
  return Object.entries(BAD_LINES).map(([name, count]) => [name, count(dir) - (half.has(name) ? 1 : 0)]).filter(([, n]) => n > 0)
}
export const sumLines = (list) => list.reduce((sum, [, n]) => sum + n, 0)

// ── 内容坏没坏 ──────────────────────────────────────────────────────────
// 校验和只说得清「包和打包那一刻一样」。打包之前就坏了的字节，校验和照着坏的样子算，对得上；平常读取会把
// 不是 UTF-8 的字节换成「�」，JSON 照样合法，不报错，正文里就悄悄多了乱码。所以这里看原始字节。
// 看不出的：一个字节恰好变成另一个合法的字。那要跟原目录（--data）或更早的备份比。
//
// WRITTEN 是写下的话和撤回记录，坏了补不回来，判「不可恢复」；OTHERS 坏了不影响别的，只提醒。
// 运行中的临时文件、重签和回滚留下的旧副本（库不再读）、你自己放进去的文件，不看。
const WRITTEN = [...Object.keys(BAD_LINES), tombstones.internals.FILE, 'autobiography.jsonl', 'notes-to-tomorrow.jsonl']
const OTHERS = ['fact-cards.jsonl', 'audit.jsonl', 'self-actions.jsonl', 'consolidate-events.jsonl', 'later-events-migration-receipt.json',
  'self-settings.json', 'prompt-overlay/prompt-overlay.md', 'prompt-overlay/history.jsonl']
const OVERLAY_VERSIONS = 'prompt-overlay/versions'

const parses = (text) => { try { JSON.parse(text); return true } catch { return false } }
const BYTES = '有坏字节'
const JSON_BAD = '读不成 JSON'

// ── 末尾断了半行 ────────────────────────────────────────────────────────
// 库和宿主都是一行一次写进去的，末尾带换行。最后一行没有换行、读不成 JSON，可补上几个字符就读得成，就是写到一半断了电（或进程被杀），
// 或者文件被截短了（拷到一半、同步没完）。剩下的都读得通，导入也照样成功，不算坏了；是哪一种，要拿更早的备份比。补不成的（中间有别的毛病、换行自己坏成了别的字节、一片空字节）还是坏行。
// 墓碑除外：它断了半行，说不清那次撤回的是谁，导入真的会拦，照旧算坏。

// 断在哪儿都有一种补法：字符串里（先补齐断开的转义），或者字符串外（键、冒号、逗号后面，数字和 true / false / null 中间）
const IN_TEXT = ['"', '\\"', '0"', '00"', '000"', '0000"'].flatMap((s) => [s, s + ':null'])
const OUTSIDE = ['', ':null', 'null', '"":null', '0', 'rue', 'ue', 'e', 'alse', 'lse', 'se', 'ull', 'll', 'l']

function unfinished(text) {
  if (!text.trimStart().startsWith('{') || parses(text)) return false
  const open = []
  let quoted = false
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i]
    if (quoted && c === '\\') i += 1
    else if (c === '"') quoted = !quoted
    else if (!quoted && (c === '{' || c === '[')) open.push(c === '{' ? '}' : ']')
    else if (!quoted && (c === '}' || c === ']')) open.pop()
  }
  const close = open.reverse().join('')
  return (quoted ? IN_TEXT : OUTSIDE).some((tail) => parses(text + tail + close))
}

/** 末尾断了半行的文件：[{ name, before: 前面有几行, half: 那半行（逐字节的，只拿来比，不许打印） }] */
export function tornTails(dir) {
  return [...WRITTEN, ...OTHERS].filter((name) => name.endsWith('.jsonl') && name !== tombstones.internals.FILE).flatMap((name) => {
    const file = path.join(dir, name)
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) return []
    const buf = fs.readFileSync(file)
    const start = buf.lastIndexOf(10) + 1
    const half = buf.subarray(start)
    if (!unfinished(half.toString('utf8').replace(/^\uFEFF/, ''))) return []
    return [{ name, before: buf.toString('utf8', 0, start).split('\n').filter((line) => line.trim()).length, half: half.toString('latin1') }]
  })
}

/** 这半行在另一个目录里还在不在（在末尾，或者宿主接着写了、夹在中间） */
export function hasHalf(dir, { name, half }) {
  return fs.readFileSync(path.join(dir, name), 'latin1').split('\n').includes(half)
}

/**
 * 断了的半行，库里却有整行的：返回文件名。写的时候先 JSONL、后库，可停电那一下，库落到了盘上，JSONL 不一定。
 * 以这半行开头的，库里比文件里写全了的还多，多的那条就是它。库读不了的，导入那一步就拦下了，到不了这里。
 */
export function tornInStore(dir, torn) {
  const kindOf = Object.fromEntries(KIND_NAMES.map((kind) => [EVENT_KINDS[kind].file, kind]))
  const inStore = torn.filter(({ name }) => name === RECORDS_FILE || kindOf[name])
  if (!inStore.length || !fs.existsSync(path.join(dir, DB_FILE))) return []
  let db = null
  try {
    db = openDatabase(dir, { readOnly: true })
    return inStore.filter(({ name, half }) => {
      const start = Buffer.from(half, 'latin1')
      const rows = name === RECORDS_FILE ? 'SELECT count(*) AS n FROM records WHERE' : "SELECT count(*) AS n FROM events WHERE kind = '" + kindOf[name] + "' AND"
      const lines = fs.readFileSync(path.join(dir, name), 'latin1').split('\n').filter((line) => line.startsWith(half) && parses(line))
      return db.prepare(rows + ' substr(CAST(json AS BLOB), 1, ?) = ?').get(start.length, start).n > lines.length
    }).map((t) => t.name)
  } catch { return [] } finally {
    if (db) { try { db.close() } catch { } }
  }
}

/**
 * 事件指着、经历文件里却没有、也没撤回过的经历有几条。经历文件被截短了，末尾一样是断了半行，靠这个分得开：
 * 写到一半的那条还没存成，不会有事件指着它。库里有的（只写进库的）不算少；库读不了就说不准，不断言。
 */
export function lostExperiences(dir) {
  const parse = (line) => { try { return JSON.parse(line) } catch { return null } }
  const rowsOf = (name) => { try { return fs.readFileSync(path.join(dir, name), 'utf8').split('\n').map(parse).filter(Boolean) } catch { return [] } }
  let stored = []
  try { if (fs.existsSync(path.join(dir, DB_FILE))) stored = readStoreEntries(dir).map((e) => e.row).filter(Boolean) } catch { return 0 }
  const table = buildIdentityTable([...rowsOf(RECORDS_FILE), ...stored])
  const gone = tombKeys(tombstones.readAll(dir).rows)
  return new Set(EVENT_OWNERS.flatMap(({ name, keys }) => rowsOf(name).flatMap((row) => ownersOf(row, keys)))
    .filter((id) => !gone.has(id) && table.resolve(id).kind === 'notfound')).size
}

function textFiles(dir) {
  let versions = []
  try { versions = fs.readdirSync(path.join(dir, OVERLAY_VERSIONS)).filter((n) => n.endsWith('.md')).map((n) => OVERLAY_VERSIONS + '/' + n) } catch { }
  return [...WRITTEN, ...OTHERS, ...versions]
}

// 除了末尾那个字没写完，别处都是好的 UTF-8
function cutOffUtf8(bytes) {
  try { new TextDecoder('utf-8', { fatal: true }).decode(bytes, { stream: true }); return true } catch { return false }
}

/** 坏了的地方：[{ name, where, what, fatal, key }]。key 是那一行的指纹，拿来看原目录里是不是也这样。末尾断了的半行不算 */
export function damagedLines(dir, torn = tornTails(dir), { byteFiles } = {}) {
  const half = new Set(torn.map((t) => t.name))
  const out = []
  for (const name of byteFiles || textFiles(dir)) {
    const file = path.join(dir, name)
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue
    const buf = fs.readFileSync(file)
    const found = (where, what, bytes) => out.push({ name, where, what, fatal: WRITTEN.includes(name), key: name + ' ' + sha(bytes) })
    // 体检已有各自的坏行标准，指定的文件只补查原始字节。
    const lines = name.endsWith('.jsonl')
    // 解析不了的行，BAD_LINES 那几个文件由「事件文件没有坏行」去数；这里只找它看不出来的：解析得了、里面却有坏字节
    const counted = Object.hasOwn(BAD_LINES, name)
    if (isUtf8(buf) && (byteFiles || counted || !lines)) {
      if (!byteFiles && name.endsWith('.json') && !parses(buf.toString('utf8'))) found('', JSON_BAD, buf)
      continue
    }
    let no = 0
    for (let start = 0; start < buf.length;) {
      const nl = buf.indexOf(10, start)
      const bytes = buf.subarray(start, nl < 0 ? buf.length : nl)
      start += bytes.length + 1
      no += 1
      if (nl < 0 && half.has(name) && (!byteFiles || cutOffUtf8(bytes))) continue
      if (byteFiles) {
        if (!isUtf8(bytes)) found('第 ' + no + ' 行', BYTES, bytes)
        continue
      }
      // 开头的 BOM 不算坏：日记、留言的读法会去掉它
      const text = bytes.toString('utf8').replace(no === 1 ? /^\uFEFF/ : '', '')
      const parsed = !lines || !text.trim() || parses(text)
      if (counted && !parsed) continue
      if (!isUtf8(bytes)) found('第 ' + no + ' 行', BYTES, bytes)
      else if (!parsed) found('第 ' + no + ' 行', JSON_BAD, bytes)
    }
  }
  return out
}

/** 库里也一样：json 列按原始字节取，读成字符串就看不出来了。库打不开、行解析不了，由「库能读」去说 */
export function damagedRows(memDir) {
  let db = null
  try {
    db = openDatabase(memDir, { readOnly: true })
    if (!db) return []
    const bad = (sql, where) => db.prepare(sql).all().filter((r) => !isUtf8(r.bytes))
      .map((r) => ({ name: DB_FILE, where: where(r), what: BYTES, fatal: true, key: DB_FILE + ' ' + sha(r.bytes) }))
    return [
      ...bad("SELECT id, CAST(json AS BLOB) AS bytes FROM records WHERE typeof(json) = 'text'", (r) => '经历 ' + r.id),
      ...bad("SELECT seq, kind, CAST(json AS BLOB) AS bytes FROM events WHERE typeof(json) = 'text'", (r) => r.kind + ' 事件（seq ' + r.seq + '）')
    ]
  } catch { return [] } finally {
    if (db) { try { db.close() } catch { } }
  }
}

/**
 * 这个库能不能就地只读：VACUUM INTO 打成的单文件可以。WAL 模式的不行，就算只读，一打开旁边也会多出 -shm、-wal，
 * 备份包里多了清单外的文件，好好的包就再也导不进去了。
 */
export function readableInPlace(dbFile) {
  const fd = fs.openSync(dbFile, 'r')
  try {
    const versions = Buffer.alloc(2)
    return fs.readSync(fd, versions, 0, 2, 18) === 2 && versions[0] === 1 && versions[1] === 1
  } finally { fs.closeSync(fd) }
}

/** 备份包里坏了的地方，和恢复演练同一套：{ places: 说给人看的（没有就是 ''）, torn: 末尾断了半行的文件名 }。包里不添东西 */
export function damageIn(dir) {
  const torn = tornTails(dir)
  const dbFile = path.join(dir, DB_FILE)
  const rows = fs.existsSync(dbFile) && readableInPlace(dbFile) ? damagedRows(dir) : []
  const places = [tellDamage([...damagedLines(dir, torn), ...rows]), ...badFiles(dir, torn).map(([name, n]) => name + ' 有 ' + n + ' 行读不成')]
  return { places: places.filter(Boolean).join('；'), torn: torn.map((t) => t.name) }
}

/** 说给人看：同一个文件、同一种坏法并在一起，最多点五处 */
export function tellDamage(found) {
  const groups = new Map()
  for (const { name, where, what } of found) {
    const key = name + ' ' + what
    groups.set(key, { name, what, at: [...(groups.get(key)?.at || []), where] })
  }
  return [...groups.values()].map(({ name, what, at }) => name + ' ' + at.slice(0, 5).join('、') + (at.length > 5 ? ' 等 ' + at.length + ' 处' : '') + what).join('；')
}
