// 数据目录盘点：记忆目录里每个文件属于哪一类、多大。给 doctor 和文档用。
//
// 按「丢了会怎样」分四类（不是按文件名猜，每一行都对过写它和读它的代码）：
//   memory   记忆本身：丢了就没了，别处找不回来。必须备份。
//   record   记录：只追加的流水，检索不靠它；丢了少一段账，记忆还在。建议备份。
//   settings 设置：丢了回到默认值，改过的设置和提示词就没了。很小，建议备份。
//   runtime  运行中的临时文件：锁、写到一半的临时文件、迁移半成品、可重建的标记。不用备份；
//            确认没有进程在用这个目录以后可以删。
// 运行时文件只认库里真会产生的名字和形状（已知文件名 + .lock 的目录、已知文件名 + .tmp-<pid>-<后缀> 的文件……）。
// 拿不准的一律归「认不出」：宁可让人多看一眼，也不能把用户自己放的东西说成可以删。
// 单独的索引文件只有想象抽屉旁边那一份（0.41 起，归运行中的临时文件，照旧进备份，见 storage-files.js）；SQLite 的索引在 memory.sqlite 里面。
//
// 盘点只读：只 readdir / lstat，不打开任何文件读内容，不建目录、不删不改。认不出的文件单独列出来，不碰。
// 结果里只有相对文件名、类别和字节数，不带正文。
import fs from 'node:fs'
import path from 'node:path'

import { CATEGORIES, CATEGORY_LABELS, KNOWN_FILES, classifyName, classifyEntry } from '../storage-files.js'
import { RECORDS_FILE, openDatabase } from '../sqlite-store.js'
import { readLines } from '../jsonl-stream.js'
import { EVENT_OWNERS, ownersOf, tombKeys } from '../withdrawal-plan.js'
import * as tombstones from '../tombstones.js'

// 分类表本身在 ../storage-files.js（备份也用它）；这里接着给出去，原来从这里引的照常能用
export { CATEGORIES, CATEGORY_LABELS, KNOWN_FILES, classifyName, classifyEntry }

// 指着某条经历的事件。章节只按日子命名一段时间，没写过经历也能建，不算；事实键写了 expId 的才算。
const POINTING = [...EVENT_OWNERS, { name: 'seal-events.jsonl', keys: ['id'] }]

/**
 * 一条经历都没有，却有事件指着经历，那条也没有被撤回过：不是全新目录，是丢了。体检、备份、恢复演练用这同一条判断。
 * 返回这些事件文件的名字；没丢返回空数组。主文件不见了和主文件是空的都算没有；只写进库的（dualWrite: false）不算丢。
 * storeHas：库里有没有经历，给了就不自己去开库（备份包里的库不打开，免得留下旁文件）。
 */
export function eventsWithoutRecords(dir, { storeHas = null } = {}) {
  if (hasLines(path.join(dir, RECORDS_FILE))) return []
  let withdrawn = new Set()
  try { withdrawn = tombKeys(tombstones.readAll(dir).rows) } catch { /* 墓碑读不出来：当没有撤回过，宁可多提醒 */ }
  const pointing = POINTING.filter(({ name, keys }) => {
    let text = ''
    try { text = fs.readFileSync(path.join(dir, name), 'utf8') } catch { return false }
    return text.split('\n').some((line) => {
      let row = null
      try { row = JSON.parse(line) } catch { return false }
      return ownersOf(row, keys).some((id) => !withdrawn.has(id))
    })
  }).map(({ name }) => name)
  return pointing.length && !(storeHas ?? storeHasRecords(dir)) ? pointing : []
}

// 只剩空行也算没有。读不出来是另一回事，各处自己会报：不当成没有
function hasLines(file) {
  let fd
  try { fd = fs.openSync(file, 'r') } catch (error) { return error?.code !== 'ENOENT' }
  try {
    for (const line of readLines(fd)) if (line.text.trim()) return true
    return false
  } catch { return true } finally { fs.closeSync(fd) }
}

function storeHasRecords(dir) {
  let db = null
  try {
    db = openDatabase(dir, { readOnly: true })
    return Boolean(db && db.prepare('SELECT 1 FROM records LIMIT 1').get())
  } catch (error) {
    return error?.code === 'SQLITE_UNAVAILABLE' // 这台机器读不了库，说不准：不断言丢了
  } finally { try { db?.close() } catch { } }
}

// 已知目录（prompt-overlay、锁目录）里的字节数：不跟符号链接。
// 返回 { bytes, links }：里面有链接（链接指向的内容不在这个目录里，备份也不会打包）或条目太多时 bytes 为 null，
// links 是里面链接的相对路径（相对记忆目录）。
const MAX_ENTRIES = 5000
function dirBytes(root, rel) {
  let total = 0
  let seen = 0
  let complete = true
  const links = []
  const stack = [[root, rel]]
  while (stack.length) {
    const [d, r] = stack.pop()
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      seen += 1
      if (seen > MAX_ENTRIES) return { bytes: null, links }
      const abs = path.join(d, e.name)
      const sub = r + '/' + e.name
      if (e.isSymbolicLink()) { links.push(sub); complete = false }
      else if (e.isDirectory()) stack.push([abs, sub])
      else if (e.isFile()) total += fs.lstatSync(abs).size
    }
  }
  return { bytes: complete ? total : null, links }
}

/**
 * 盘点一个记忆目录（只看第一层；已知目录算总字节数）。
 * 返回 { ok, error, files: [{ name, type, category, what, bytes }], unknown: [name], links: [name], totals: { 类别: { count, bytes, unmeasured } } }
 * unmeasured：这一类里数不出大小的条目数（bytes 只是数得出的那些之和）。
 * 只是调用那一刻的快照：体检里它在别的检查之前取，后面的检查（比如 SQLite 关库合并 -wal）改变的东西不反映在这里。
 * links：要备份的那几类里是符号链接的条目（备份命令不会打包链接指向的内容）。
 * type：file / dir / link / other。认不出的 category 是 'unknown'，同时列进 unknown。
 * bytes：文件是字节数；已知目录是里面文件的总字节数；认不出的目录、符号链接、数不完的目录是 null。
 * 目录读不出来时 ok=false、error 是错误码，其余为空。
 */
export function inventory(dir) {
  const target = path.resolve(String(dir || ''))
  const totals = {}
  for (const c of [...CATEGORIES, 'unknown']) totals[c] = { count: 0, bytes: 0, unmeasured: 0 }
  let entries
  try {
    entries = fs.readdirSync(target, { withFileTypes: true })
  } catch (error) {
    return { ok: false, error: String((error && (error.code || error.message)) || error), files: [], unknown: [], links: [], totals }
  }
  const files = []
  const unknown = []
  const links = []
  for (const e of entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))) {
    const abs = path.join(target, e.name)
    const type = e.isSymbolicLink() ? 'link' : e.isDirectory() ? 'dir' : e.isFile() ? 'file' : 'other'
    // 名字对上了、形状不对（比如叫 self-experience.jsonl 的目录）不硬认：列进认不出，交给人看
    const hit = type === 'other' ? null : (classifyEntry(e.name, type) || caseAlias(target, e.name, type))
    const category = hit ? hit.category : 'unknown'
    let bytes = null
    let inner = []
    try {
      if (type === 'file') bytes = fs.lstatSync(abs).size
      else if (type === 'dir' && category !== 'unknown') ({ bytes, links: inner } = dirBytes(abs, e.name))
    } catch { bytes = null }
    files.push({ name: e.name, type, category, what: category === 'unknown' ? '' : hit.what, bytes })
    if (category === 'unknown') unknown.push(e.name)
    // 符号链接：库读得到它指向的内容，但 whale-memory backup 只收普通文件和目录，不会把它打进备份包。
    // 已知目录（比如 prompt-overlay/）里面的链接也算：提示词的历史版本可能整批在链接后面。
    if (type === 'link' && category !== 'runtime' && category !== 'unknown') links.push(e.name)
    if (category !== 'runtime') for (const l of inner) links.push(l)
    totals[category].count += 1
    // 数不出大小的（链接、认不出的目录、条目太多、读元数据失败）单独计数，不冒充 0 字节
    if (typeof bytes === 'number') totals[category].bytes += bytes
    else totals[category].unmeasured += 1
  }
  return { ok: true, error: null, files, unknown, links, totals }
}

// 不分大小写的卷（Windows、macOS 默认）上，SELF-EXPERIENCE.JSONL 和标准名是同一个文件，库照样读写它。
// 库产生的名字全是小写（固定名、锁、临时文件、迁移产物），所以标准拼法就是全小写；
// 只有全小写的拼法在磁盘上解析到同一个条目（dev + ino 相同）时才认，分大小写的卷上两种拼法是两个文件，照旧算认不出。
// 迁移回滚文件名里的 T 是大写：按它原样的规则再试一次。
function caseAlias(dir, name, type) {
  const canonical = [name.toLowerCase(), name.toLowerCase().replace(/(rolled-back-[0-9-]{10})t/, '$1T')]
    .find((c) => c !== name && classifyEntry(c, type))
  if (!canonical) return null
  try {
    const a = fs.lstatSync(path.join(dir, name), { bigint: true })
    const b = fs.lstatSync(path.join(dir, canonical), { bigint: true })
    if (!a.ino || a.ino !== b.ino || a.dev !== b.dev) return null
  } catch { return null }
  const hit = classifyEntry(canonical, type)
  return hit ? { category: hit.category, what: hit.what + '（磁盘上的大小写和标准名 ' + canonical + ' 不同，是同一个文件）' } : null
}

/** 字节数写成人读的样子：0 B / 812 B / 3.4 KB / 1.2 MB / 2.0 GB */
export function formatBytes(n) {
  if (typeof n !== 'number' || !Number.isFinite(n)) return '?'
  if (n < 1024) return n + ' B'
  const units = ['KB', 'MB', 'GB', 'TB']
  let v = n / 1024
  let i = 0
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i += 1 }
  return v.toFixed(1) + ' ' + units[i]
}
