// 恢复演练：这份备份真的能恢复成同一份记忆吗？
// 实现在包里（whale-memory-core/ops/restore-check）；仓库里的 tools/restore-check.mjs 是薄包装。
// 用法：whale-memory restore-check --from <备份包目录> [--data <原数据根目录>]
//       node tools/restore-check.mjs --from <备份包目录> [--data <原数据根目录>]
//   1. 校验整包：manifest 合法、和自己的校验值对得上，每个文件都在、SHA-256 一致；任何一处不对 → 不可恢复。
//      例外：只有清单自己对不上、列着的文件都没坏 → 照样往下演练，在结论里说清楚
//   2. 逐行看包里的文件有没有坏字节：打包之前就坏了的，校验和照着坏的样子算，对得上，第 1 步看不出来
//   3. 导入到临时目录，确认能读出来、事件文件没有坏行、出处都在
//   4. 备份里有 memory.sqlite 时，按 sqlite 后端、和正常读取一样严格地再读一遍（只写进库的经历 JSONL 里没有）
//   5. 给了 --data 时，逐条比对原数据与恢复后的：then、later、想起次数、未完状态、封存（还有联想、章节、抽屉条数），
//      有库时再按顺序比对库里的记录和事件
// 导入会按墓碑剔掉撤回过的经历（archive.importArchive）：剔掉的那部分是预期的，单独标出来，不算备份有差异。
// 有几种情况不判「不可恢复」，但会在结论里提醒：这台机器核不了库、库和 JSONL 对不上（要重新迁移）、
// 原库本来就读不了而备份逐字节原样带上了。
// 输出只有 id、字段名和数字，不打印任何原文。不改原数据的内容（有库时 SQLite 打开原库读一遍，关库可能合并 -wal），
// 临时目录用完即删
import { isUtf8 } from 'node:buffer'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as archive from '../archive.js'
import { loadAll, internals as expInternals } from '../self-experience.js'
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
import { DB_FILE, RECORDS_FILE, sqliteAvailable, openDatabase, readSnapshot } from '../sqlite-store.js'
import { withdrawnIds } from '../withdrawal-plan.js'
import { classifyRow } from '../identity.js'
import { eventsWithoutRecords } from './inventory.js'
import { parseFlags } from './flags.js'

// 库文件和它的旁文件：备份一般用 VACUUM INTO 重新打成一份，字节和原目录里的不同，所以按内容比；
// 只有两边都有主库、而且按内容比过了，才把它们从逐字节比对里拿掉（只剩一个孤零零的 -wal 之类照样逐字节比）
const DB_NAMES = new Set([DB_FILE, DB_FILE + '-wal', DB_FILE + '-journal', DB_FILE + '-shm'])
const sha = (buf) => crypto.createHash('sha256').update(buf).digest('hex')
// 恢复演练要按全量核对（封存的也要逐条比）：0.43 起默认视图挡封存，这里明说用途
const FULL = { includeSealed: true, reason: 'restore-check' }

// 和正常读取一样严格地按 sqlite 后端读：坏记录、坏封存事件都会让它失败（不用宽松视图）。
// 读通了还要看同一个快照里每一类事件有没有坏行：经历视图会跳过坏的后记、想起这些，业务接口却会拒读。
function readStoreStrict(memDir) {
  try {
    // 复制目录后版本键变更是另一项新鲜度问题；先独立核库里的坏行，不能让 STORAGE_STALE 把坏行盖掉。
    const raw = readSnapshot(memDir, { checkFresh: false })
    const rawBad = (raw.records.bad || 0) + Object.values(raw.events).reduce((n, e) => n + (e.bad || 0), 0)
    if (rawBad) return { ok: false, code: 'STORE_BAD_ROWS', message: '库里有 ' + rawBad + ' 行记录或事件解析不了或不合格' }
    const misfit = storeRecordMisfits(memDir)
    if (misfit) return { ok: false, code: 'STORE_BAD_RECORDS', message: '库里有 ' + misfit + ' 条记录没有正文、或者主键和内容里的 id 对不上' }
    const rows = loadAll(memDir, { backend: 'sqlite', includeSealed: true, reason: 'restore-check' })
    return { ok: true, rows }
  } catch (error) {
    return { ok: false, code: String((error && error.code) || 'ERROR'), message: String((error && error.message) || error) }
  }
}

// 库里每条记录能不能形成一条读得出来的经历：要有正文，主键要等于按读路径算出来的 id
function storeRecordMisfits(memDir) {
  const db = openDatabase(memDir, { readOnly: true })
  if (!db) return 0
  try {
    let n = 0
    for (const r of db.prepare('SELECT id, json FROM records').all()) {
      let rec = null
      try { rec = expInternals.normalize(JSON.parse(r.json)) } catch { rec = null }
      if (!rec || !rec.then || !rec.then.text || String(rec.id) !== String(r.id)) n += 1
    }
    return n
  } finally {
    try { db.close() } catch { }
  }
}

// 备份包里的库（没经过导入剔除的那一份）：拷到临时目录再打开，不在备份包里留下任何旁文件
function packageStoreContent(fromDir, scratch) {
  const dir = path.join(scratch, 'package-db')
  fs.mkdirSync(dir, { recursive: true })
  for (const name of [DB_FILE, DB_FILE + '-wal', DB_FILE + '-journal']) {
    const file = path.join(fromDir, name)
    if (fs.existsSync(file)) fs.copyFileSync(file, path.join(dir, name))
  }
  return storeContent(dir)
}

// 两个目录里的库文件逐字节相同吗（主库、-wal、-journal；-shm 可以重建，不比）
function sameDbBytes(a, b) {
  for (const name of [DB_FILE, DB_FILE + '-wal', DB_FILE + '-journal']) {
    const fa = path.join(a, name)
    const fb = path.join(b, name)
    const ea = fs.existsSync(fa)
    const eb = fs.existsSync(fb)
    if (ea !== eb) return false
    if (ea && sha(fs.readFileSync(fa)) !== sha(fs.readFileSync(fb))) return false
  }
  return true
}

// 库里的内容，按业务读取的顺序：记录按写入顺序（rowid），事件按追加顺序（seq）。
// 在一个读事务里读完，保证两张表是同一个时刻的。比的是业务会用到的列（id、day、at、json；kind、exp_id、at、json），
// 不比 rowid / seq 的具体数值（VACUUM 会重排 rowid，剔除会留下 seq 空洞）。
function storeContent(memDir) {
  const db = openDatabase(memDir, { readOnly: true })
  if (!db) return null
  try {
    db.exec('BEGIN')
    try {
      const records = db.prepare('SELECT id, day, at, json FROM records ORDER BY rowid').all()
        .map((r) => ({ id: String(r.id), key: JSON.stringify([r.id, r.day, r.at, r.json]), json: String(r.json) }))
      const events = db.prepare('SELECT kind, exp_id, at, json FROM events ORDER BY seq').all()
        .map((e) => ({ kind: String(e.kind), key: JSON.stringify([e.kind, e.exp_id, e.at, e.json]), json: String(e.json) }))
      // 新鲜度登记（完整文件版本键）：决定库读不读得通、写不写得进；迁移时间不比。
      // 旧库没有 version 列时查询失败，按缺登记处理，不能退回只比 size。
      let sources = null
      try { sources = JSON.stringify(db.prepare('SELECT file, size, version FROM sources ORDER BY file').all().map((r) => [r.file, Number(r.size), typeof r.version === 'string' ? r.version : null])) } catch { sources = null }
      return { records, events, sources }
    } finally {
      try { db.exec('COMMIT') } catch { }
    }
  } finally {
    try { db.close() } catch { }
  }
}

// 库里的一行事件指向哪些经历（后记、想起、没弄完按 id，联想按两头；封存、章节不算）
function storeEventOwners(e) {
  let row = null
  try { row = JSON.parse(e.json) } catch { return [] }
  if (!row) return []
  if (e.kind === 'later' || e.kind === 'recall' || e.kind === 'unfinished') return row.id ? [String(row.id)] : []
  if (e.kind === 'link') return [row.from, row.to].filter(Boolean).map(String)
  return []
}

const sameList = (a, b) => a.length === b.length && a.every((x, i) => x.key === b[i].key)

// 一条经历里要比对的东西；都转成字符串比，避免键顺序以外的偶然差异
function fingerprint(r) {
  return {
    then: JSON.stringify(r.then),
    later: JSON.stringify((r.later || []).map((l) => ({ at: l.at, thought: l.thought, reason: l.reason || '', feeling: l.feeling || [] }))),
    recalls: Number(r.recalls || 0),
    unfinishedState: JSON.stringify(r.unfinishedState ? { choice: r.unfinishedState.choice, history: r.unfinishedState.history } : null),
    sealed: JSON.stringify(r.sealed ? { day: r.sealed.day } : null),
    links: JSON.stringify((r.links || []).map((l) => l.id).sort()),
    chapters: JSON.stringify((r.chapters || []).map((c) => c.id).sort())
  }
}

function drawer(memDir) {
  const res = unsaid.listUnsaid(memDir, { chatKey: 'local:owner', all: true })
  if (!res.ok) return { open: 0, spoken: 0 }
  return { open: res.items.filter((x) => x.status === 'open').length, spoken: res.items.filter((x) => x.status === 'spoken').length }
}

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

// 有坏行的文件：[[文件名, 几行], …]
const badFiles = (memDir) => Object.entries(BAD_LINES).map(([name, count]) => [name, count(memDir)]).filter(([, n]) => n > 0)
const sumLines = (list) => list.reduce((sum, [, n]) => sum + n, 0)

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

// 坏了的地方：[{ name, where, what, fatal, key }]。key 是那一行的指纹，拿来看原目录里是不是也这样
function damagedLines(dir) {
  let versions = []
  try { versions = fs.readdirSync(path.join(dir, OVERLAY_VERSIONS)).filter((n) => n.endsWith('.md')).map((n) => OVERLAY_VERSIONS + '/' + n) } catch { }
  const out = []
  for (const name of [...WRITTEN, ...OTHERS, ...versions]) {
    const file = path.join(dir, name)
    if (!fs.existsSync(file) || !fs.statSync(file).isFile()) continue
    const buf = fs.readFileSync(file)
    const found = (where, what, bytes) => out.push({ name, where, what, fatal: WRITTEN.includes(name), key: name + ' ' + sha(bytes) })
    const lines = name.endsWith('.jsonl')
    // 解析不了的行，BAD_LINES 那几个文件由「事件文件没有坏行」去数；这里只找它看不出来的：解析得了、里面却有坏字节
    const counted = Object.hasOwn(BAD_LINES, name)
    if (isUtf8(buf) && (counted || !lines)) {
      if (name.endsWith('.json') && !parses(buf.toString('utf8'))) found('', JSON_BAD, buf)
      continue
    }
    let no = 0
    for (let start = 0; start < buf.length;) {
      const nl = buf.indexOf(10, start)
      const bytes = buf.subarray(start, nl < 0 ? buf.length : nl)
      start += bytes.length + 1
      no += 1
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

// 库里也一样：json 列按原始字节取，读成字符串就看不出来了。库打不开、行解析不了，由「库能读」去说
function damagedRows(memDir) {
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

// 说给人看：同一个文件、同一种坏法并在一起，最多点五处
function tellDamage(found) {
  const groups = new Map()
  for (const { name, where, what } of found) {
    const key = name + ' ' + what
    groups.set(key, { name, what, at: [...(groups.get(key)?.at || []), where] })
  }
  return [...groups.values()].map(({ name, what, at }) => name + ' ' + at.slice(0, 5).join('、') + (at.length > 5 ? ' 等 ' + at.length + ' 处' : '') + what).join('；')
}

// 出处里指向找不到的经历的地方。指向撤回过的经历是合法的（撤回不改别的记录，读的时候显示「找不到了」），不算
function danglingRefs(rows, withdrawn) {
  return rows.flatMap((r) => (r.refsInfo || []).filter((x) => x.missing && !withdrawn.has(String(x.id)) && !maybeWithdrawn(String(x.id), withdrawn)).map((x) => r.id + '→' + x.id))
}

// 旧格式经历的当前 id（exp_legacy_ + 14 位时间 + _ + 8 位指纹）里带着它按分钟算的旧 id（前 12 位）。
// 早期的墓碑只记了那个旧 id：引用指向的经历找不到、它的旧 id 又在墓碑里，多半就是撤回过的那条——核实不了，单独提醒
// 时间部分是 at 里的数字截到 14 位（只记到分钟的就是 12 位、只记日期的更短），旧 id 是同样的数字截到 12 位（self-experience.js 的 legacyId / preV010Id）
const LEGACY_CURRENT = /^exp_legacy_([0-9]{1,14})_[0-9a-f]{8}$/
function maybeWithdrawn(id, withdrawn) {
  const m = LEGACY_CURRENT.exec(id)
  return Boolean(m) && withdrawn.has('exp_legacy_' + m[1].slice(0, 12))
}
function unverifiedRefs(rows, withdrawn) {
  return rows.flatMap((r) => (r.refsInfo || []).filter((x) => x.missing && !withdrawn.has(String(x.id)) && maybeWithdrawn(String(x.id), withdrawn)).map((x) => r.id + '→' + x.id))
}

export function restoreCheck({ from, data = '' }) {
  if (!from) throw new Error('需要 --from <备份包目录>')
  const report = { ok: false, verdict: '不可恢复', from: path.resolve(from), checks: [] }
  // fatal: false 的检查没通过时不判「不可恢复」，只在结论里提醒
  const check = (name, ok, detail, { fatal = true } = {}) => report.checks.push({ name, ok: Boolean(ok), detail, ...(fatal ? {} : { fatal: false }) })

  let manifest
  let edited = ''   // 只有清单动过（打包时间坏了一个字、用编辑器存过）：数据没坏，不判「不可恢复」，但要说清哪一点没法保证
  try { manifest = archive.verifyArchive(from) } catch (e) {
    if (e.code !== 'ARCHIVE_MANIFEST_MISMATCH') {
      check('备份包完整', false, String(e.message || e))
      return report
    }
    manifest = e.manifest
    edited = '清单动过，列着的 ' + manifest.files.length + ' 个文件都没坏；清单里会不会少列了几个，没法保证'
    if (e.unlisted.length) report.unlisted = e.unlisted
    check('备份包完整', false, edited + '。清单就是包里的 ' + e.manifestName + '，打好以后坏了，或者被改过。'
      + (e.unlisted.length ? '包里有 ' + e.unlisted.length + ' 个文件清单没列，导入时不带上：' + e.unlisted.slice(0, 20).join('、') + (e.unlisted.length > 20 ? ' …' : '') + '。' : '')
      + '要从这一份恢复，导入时加 --force true：whale-memory import --data <数据根目录> --from <备份包目录> --force true。那里已经有数据的话，会先整个改名留在旁边。'
      + ' The package manifest (' + e.manifestName + ') was damaged or edited after the backup was made. The files it lists (' + manifest.files.length + ') are all intact; whether it should list more cannot be verified. To restore from this package, add --force true to the import; data already there is renamed and kept next to it.',
    { fatal: false })
  }
  // 0.46.0 和更早打的包，清单没有自己的校验值：文件都核过了，照样能恢复，但清单本身没法核，要说清
  const manifestUnchecked = !edited && manifest.manifestSha256 === undefined
  if (!edited) check('备份包完整', true, manifest.files.length + ' 个文件，SHA-256 全部一致' + (manifestUnchecked ? '；清单没有自己的校验值（旧版本打的包），打包时间、条数这些没法核' : ''))

  const origMem = data ? path.join(path.resolve(data), 'plugin-data', 'biomimetic-memory') : ''
  const hasOrig = Boolean(origMem) && fs.existsSync(origMem)
  // 坏了的地方原目录里也一样（插件读的时候一样会读成乱码）：备份如实带上了，不算备份坏了，只提醒；和坏行同一个口径
  const checkContent = (name, found, inOriginal) => {
    if (!found.length) return
    let orig = null
    if (hasOrig) { try { orig = new Set(inOriginal().map((d) => d.key)) } catch { orig = null } }
    const fresh = orig ? found.filter((d) => !orig.has(d.key)) : found
    check(name, false, tellDamage(found) + '。打这份备份之前就已经坏了：校验和照着坏的样子算，所以对得上。恢复回来，坏字节读成乱码「�」，读不成 JSON 的行会被跳过。'
      + (!orig ? '找一份更早的备份，看看那里是不是好的。' : fresh.length ? '原目录里没有这样坏，重新备份一次。' : '原目录里也一样，备份如实带上了；找一份更早的备份，把这几处找回来。')
      + ' Damaged before this backup was made, so the checksums still match. ' + (orig && fresh.length ? 'The original is fine there: back up again.' : 'Look for an earlier backup that has these lines intact.'),
    { fatal: fresh.some((d) => d.fatal) })
  }

  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'whale-restore-check-'))
  try {
    // 看包里的，不看恢复出来的：导入按墓碑剔行时会把文件重写一遍，坏字节在那一步就变成合法的「�」了
    checkContent('文件内容', damagedLines(from), () => damagedLines(origMem))
    const restored = path.join(tmp, 'plugin-data', 'biomimetic-memory')
    const imported = archive.importArchive(from, restored, { force: Boolean(edited) })
    const purged = (imported && imported.purged) || {}
    // 撤回过的：墓碑里的 id，加上导入按墓碑确认后剔掉的经历的当前 id（只靠旧 id 撤回的，墓碑里没有当前 id）
    const withdrawn = withdrawnIds(tombstones.readAll(restored).rows)
    for (const id of (imported && imported.removedIds) || []) withdrawn.add(String(id))
    const manifestSha = new Map(manifest.files.map((f) => [String(f.name), String(f.sha256)]))
    const rows = loadAll(restored, { allowSealCorrupt: true, ...FULL })
    const badIn = badFiles(restored)
    const bad = sumLines(badIn)
    // 和体检同一条判断：主文件没了、事件还在，读出 0 条不是「全新目录」，是经历丢了
    const orphaned = eventsWithoutRecords(restored)
    check('恢复后能读', !orphaned.length, orphaned.length
      ? '经历主文件 ' + RECORDS_FILE + (fs.existsSync(path.join(restored, RECORDS_FILE)) ? ' 是空的' : ' 不见了') + '，但事件文件还指着经历（' + orphaned.join('、') + '）——打这份备份的时候经历就已经丢了，换更早的一份'
      : rows.length + ' 条经历')
    const sealBad = sealEvents.readAll(restored).bad
    if (sealBad > 0) {
      report.notes = report.notes || []
      report.notes.push('封存日志有 ' + sealBad + ' 行无法解析：现场已按字节保全，但宿主展示会被阻止，需要修复日志。')
    }
    // 原数据里本来就有的坏行（插件读的时候会跳过），备份如实带上不算备份坏了；只有比原数据多出来的才算
    let origBad = null
    if (hasOrig) { try { origBad = sumLines(badFiles(origMem)) } catch { origBad = null } }
    // 封存日志的坏行可以"按字节保全 + 展示前修复"，其它文件的坏行不能因此一起被放行
    const otherBad = bad - sealBad
    const badOk = bad === 0 || (origBad !== null && bad <= origBad) || (!data && sealBad > 0 && otherBad === 0)
    const badNames = '（' + badIn.map(([name, n]) => name + ' ' + n + ' 行').join('、') + '）'
    check('事件文件没有坏行', badOk, bad === 0
      ? '没有坏行'
      : badOk
        ? (!data && origBad === null
          ? '有 ' + bad + ' 行解析失败' + badNames + '：现场已按字节保全；未提供原数据，展示前须修复封存日志'
          : '有 ' + bad + ' 行解析失败' + badNames + '，原数据里本来就有 ' + origBad + ' 行（读的时候会跳过），备份如实带上了')
        : bad + ' 行解析失败' + badNames + (origBad !== null ? '，原数据里只有 ' + origBad + ' 行' : ''))
    // 坏行按字节保全了，不等于宿主读得了：正常读取（file 后端的经历、现行事实）会拒读的，要单独说出来
    // 只有封存日志坏行的情况另有说明（notes，结论里也会写），不在这里重复
    if (bad > 0) {
      const refused = []
      try { loadAll(restored) } catch (error) {
        const code = String((error && error.code) || 'ERROR')
        if (code !== 'SEAL_EVENTS_CORRUPT') refused.push('经历（' + code + '）')
        else if (otherBad > 0) refused.push('经历（封存日志之外还有 ' + otherBad + ' 行坏行）')
      }
      // 现行事实这一项只看事实文件自己读不读得通；封存日志的坏行上面已经单独说了
      try { factKey.currentFacts(restored, FULL) } catch (error) { refused.push('现行事实（' + String((error && error.code) || 'ERROR') + '）') }
      if (refused.length) check('正常读取', false, '坏行原样带上了' + badNames + '，但宿主正常读取会拒读：' + refused.join('、') + '。要先修好那几行', { fatal: false })
      // 后记、想起这些的坏行不拒读，是悄悄跳过：不算备份坏了，但也不能一声不吭地说「可恢复」
      else if (badOk && otherBad > 0) check('正常读取', false, '坏行原样带上了' + badNames + '，宿主读的时候会跳过，那几行等于没有。原目录里也一样；找一份更早的备份，看看那里是不是好的', { fatal: false })
    }

    // 库：上面那几项读的是 JSONL，库里的东西（尤其是只写进库的）要按 sqlite 后端、和正常读取一样严格地读一遍
    const hasDb1 = fs.existsSync(path.join(restored, DB_FILE))
    let storeRows = null
    let storeVerified = !hasDb1
    if (hasDb1) {
      if (!sqliteAvailable()) {
        check('库能读', false, '备份里有 ' + DB_FILE + '，但这台机器拿不到 node:sqlite（需要 Node 22.5 以上），库里的内容没核；JSONL 部分核过了。换 Node 22.5 以上再演练一次', { fatal: false })
      } else {
        const back = readStoreStrict(restored)
        if (back.ok) {
          storeRows = back.rows
          storeVerified = true
          check('库能读', true, '按 sqlite 后端（和正常读取一样严格）读到经历 ' + back.rows.length + ' 条')
          // 读得通不等于写得进：缺 sources 表的老库，写的时候会报 STORAGE_INCOMPLETE
          let hasSources = true
          try { hasSources = storeContent(restored).sources !== null } catch { hasSources = true }
          if (!hasSources) check('库结构', false, DB_FILE + ' 缺 sources 表：读得通，但写入会报 STORAGE_INCOMPLETE。重新迁移之前，先把库里的内容导出来核对（只写进库的东西迁移时会丢）', { fatal: false })
        } else if (back.code === 'STORAGE_STALE') {
          // 备份包当时的状态就是这样，file 后端照常能读：不判不可恢复。原目录现在读得通，只能说明它现在的状态
          // （可能备份时有人在写，也可能原库后来重新迁移过），所以照实写出来，不下结论。
          const orig = hasOrig && fs.existsSync(path.join(origMem, DB_FILE)) ? readStoreStrict(origMem) : null
          check('库能读', false, DB_FILE + ' 和 JSONL 对不上（STORAGE_STALE）' + (orig ? (orig.ok ? '；原目录里的库现在读得通（可能备份时有人在写，也可能原库后来重新迁移过，停掉写入再备份一次更稳妥）' : '，原目录里也一样') : '')
            + '。恢复后先跑 whale-memory resign-storage <记忆目录> --write（在仓库里是 node tools/resign-storage.mjs），逐行一致才重签。若拒签，把库和旁文件另存一份，导出核对后再决定是否重新迁移。After restore, first run whale-memory resign-storage <memory-dir> --write (in a repository checkout: node tools/resign-storage.mjs); it re-signs matching data only. If refused, save and compare the database before rebuilding.', { fatal: false })
        } else {
          // 原库也读不了、而且库文件逐字节相同：备份如实带上了坏现场，不是备份坏了——但库本身要修
          const same = hasOrig && fs.existsSync(path.join(origMem, DB_FILE)) && !readStoreStrict(origMem).ok && sameDbBytes(origMem, restored)
          check('库能读', false, same
            ? DB_FILE + ' 按 sqlite 后端读不了（' + back.code + '）；原目录里的库也读不了，备份逐字节原样带上了。库本身要先修好'
            : DB_FILE + ' 按 sqlite 后端读不了（' + back.code + '）：' + back.message, same ? { fatal: false } : {})
        }
        checkContent('库里的内容', damagedRows(restored), () => damagedRows(origMem))
      }
    }

    // 出处：按读得通的那个后端算（只写进库的经历 JSONL 里没有，按 JSONL 算会冒出假的悬空引用）
    const viewRows = storeRows || rows
    const missing = danglingRefs(viewRows, withdrawn)
    let origMissing = null
    if (hasOrig) {
      try {
        const origRows = storeRows ? readStoreStrict(origMem) : { ok: true, rows: loadAll(origMem, { allowSealCorrupt: true, ...FULL }) }
        if (origRows.ok) {
          const origGone = withdrawnIds(tombstones.readAll(origMem).rows)
          for (const id of withdrawn) origGone.add(id)
          origMissing = new Set(danglingRefs(origRows.rows, origGone))
        }
      } catch { origMissing = null }
    }
    const fresh = origMissing ? missing.filter((m) => !origMissing.has(m)) : missing
    const unverified = unverifiedRefs(viewRows, withdrawn)
    if (unverified.length) check('出处核实', false, unverified.length + ' 处出处指向找不到的旧格式经历，它按分钟算的旧 id 在早期的墓碑里：多半是撤回过的那条，但没法核实', { fatal: false })
    if (!missing.length) {
      check('出处都在', true, '每条回想引用的经历都在' + (withdrawn.size ? '（指向撤回过的经历的不算）' : ''))
    } else if (!fresh.length) {
      check('出处都在', true, missing.length + ' 处出处指向找不到的经历，原数据里本来就是这样，备份如实带上了')
    } else {
      // 库没核过、又按 JSONL 算出来的悬空引用，可能只是指向只写进库的经历：提醒，不判不可恢复
      check('出处都在', false, fresh.length + ' 处出处指向找不到的经历' + (hasDb1 && !storeVerified ? '（库没核过，可能指向只写进库的经历）' : ''),
        hasDb1 && !storeVerified ? { fatal: false } : {})
    }

    if (data) {
      if (!hasOrig) {
        check('与原数据一致', false, '找不到原数据：' + origMem)
      } else {
        // 原数据读不了是"没法比对"，不是"备份坏了"：单独记，别把恢复演练判成不可恢复。
        try {
          const orig = new Map(loadAll(origMem, { allowSealCorrupt: true, ...FULL }).map((r) => [r.id, fingerprint(r)]))
          const back = new Map(rows.map((r) => [r.id, fingerprint(r)]))
          const diffs = []
          const expected = []
          for (const [id, fp] of orig) {
            const b = back.get(id)
            if (!b) {
              // 原目录里还在、但墓碑说它撤回过：导入按墓碑剔掉了，这是预期的
              if (withdrawn.has(id)) expected.push({ id, field: '撤回过，导入时按墓碑剔掉了' })
              else diffs.push({ id, field: '整条缺失' })
              continue
            }
            for (const k of Object.keys(fp)) if (fp[k] !== b[k]) diffs.push({ id, field: k })
          }
          for (const id of back.keys()) if (!orig.has(id)) diffs.push({ id, field: '原数据里没有（备份之后被删？）' })
          const d0 = drawer(origMem), d1 = drawer(restored)
          if (d0.open !== d1.open || d0.spoken !== d1.spoken) diffs.push({ id: '（抽屉）', field: `开着 ${d0.open}→${d1.open}，说出口 ${d0.spoken}→${d1.spoken}` })

          // 库：两边都有主库、这台机器能读，就按顺序比内容；比不了照实记一条，不影响下面的文件比对
          const hasDb0 = fs.existsSync(path.join(origMem, DB_FILE))
          let dbCompared = false
          if (hasDb0 !== hasDb1) {
            diffs.push({ id: '（库）', field: hasDb0 ? '恢复后缺 ' + DB_FILE : '原数据没有 ' + DB_FILE })
          } else if (hasDb0 && sqliteAvailable()) {
            try {
              const s0 = storeContent(origMem)
              const s1 = storeContent(restored)
              dbCompared = true
              const storePurged = Boolean(purged.sqliteRecords || purged.sqliteEvents)
              // 导入剔过库：拿备份包里没剔过的那一份来和原目录比（记录、事件、新鲜度登记都用它）
              const sp = storePurged ? packageStoreContent(path.resolve(from), tmp) : null
              if (!sameList(s0.records, s1.records) || !sameList(s0.events, s1.events)) {
                // 导入按墓碑剔过库：先看备份包里没剔过的那一份和原目录是不是一模一样——一样，差的就只是剔掉的那部分，是预期的；
                // 不一样，就是真的有差异（不能因为剔过几行就把整个库的差异都放过）
                let expectedOnly = false
                if (storePurged) {
                  const r0 = s0.records.filter((r) => !withdrawn.has(r.id))
                  const e0 = s0.events.filter((e) => !storeEventOwners(e).some((id) => withdrawn.has(id)))
                  expectedOnly = sameList(sp.records, s0.records) && sameList(sp.events, s0.events) && sameList(r0, s1.records) && sameList(e0, s1.events)
                }
                if (expectedOnly) {
                  expected.push({ id: '（库）', field: '撤回过的经历和它们的事件，导入时按墓碑剔掉了' })
                } else {
                  const ids0 = new Set(s0.records.map((r) => r.id))
                  const ids1 = new Set(s1.records.map((r) => r.id))
                  for (const id of ids0) if (!ids1.has(id)) diffs.push({ id, field: '库里整条缺失' })
                  for (const id of ids1) if (!ids0.has(id)) diffs.push({ id, field: '库里多出来（原数据里没有）' })
                  if (!sameList(s0.records, s1.records) && [...ids0].every((id) => ids1.has(id)) && ids0.size === ids1.size) diffs.push({ id: '（库）', field: '库里的记录内容或顺序不同' })
                  if (!sameList(s0.events, s1.events)) diffs.push({ id: '（库）', field: '库里的事件内容或顺序不同（原 ' + s0.events.length + ' 行，恢复后 ' + s1.events.length + ' 行）' })
                }
              }
              // 新鲜度登记（sources）决定库读不读得通、写不写得进；导入剔过库时会按规矩刷新，这时不比
              // 新鲜度登记（sources）决定库读不读得通、写不写得进。导入剔过库时恢复出来的登记按规矩刷新过，拿备份包里没剔过的那份比
              if ((storePurged ? sp.sources : s1.sources) !== s0.sources) diffs.push({ id: '（库）', field: '库的新鲜度登记（sources）不同：两边用 sqlite 后端读写的结果可能不一样' })
            } catch (error) {
              dbCompared = false
              diffs.push({ id: '（库）', field: '库没比完：' + String((error && error.code) || (error && error.message) || error) })
            }
          }

          // 文件层比对：用归档自己的 collectFiles，范围才和导出完全一致（跳过锁与临时项）。
          // 库文件只在按内容比过之后才不逐字节比；导入按墓碑改过的文件，有差异是预期的。
          const skipDb = dbCompared
          const digestOf = (list) => new Map(list.filter((f) => !(skipDb && DB_NAMES.has(f.name))).map((f) => [f.name, sha(fs.readFileSync(f.abs))]))
          const f0 = digestOf(archive.collectFiles(origMem))
          const f1 = digestOf(archive.collectFiles(restored))
          const missingFiles = [...f0.keys()].filter((k) => !f1.has(k))
          const extraFiles = [...f1.keys()].filter((k) => !f0.has(k))
          const changedFiles = [...f0.entries()].filter(([k, v]) => f1.has(k) && f1.get(k) !== v).map(([k]) => k)
          for (const k of missingFiles) diffs.push({ id: '（文件）', field: '恢复后缺：' + k })
          for (const k of extraFiles) diffs.push({ id: '（文件）', field: '原数据没有：' + k })
          for (const k of changedFiles) {
            // 导入剔过这个文件：只有备份包里没剔过的那一份和原目录逐字节相同时，差异才只是剔掉的那几行
            if (purged[k] && manifestSha.get(k) === f0.get(k)) expected.push({ id: '（文件）', field: k + '：导入时按墓碑剔掉了 ' + purged[k] + ' 行' })
            else diffs.push({ id: '（文件）', field: '内容不同：' + k })
          }

          report.diffs = diffs.slice(0, 50)
          if (expected.length) report.expected = expected.slice(0, 50)
          check('与原数据一致', diffs.length === 0, diffs.length
            ? diffs.length + ' 处不一致（只列 id、文件名和字段；如果备份之后又写过东西，这里有差异是正常的）'
            : orig.size + ' 条经历的 then、后记、想起次数、未完状态、封存、联想、章节全部一致；抽屉 ' + d0.open + ' 条开着、' + d0.spoken + ' 条说出口了；'
              + f1.size + ' 个文件的内容摘要全部一致' + (dbCompared ? '；库里的记录和事件按顺序一致' : '')
              + (expected.length ? '（导入时按墓碑剔掉的部分是预期的，见 expected）' : ''))
        } catch (e) {
          report.compareError = String(e && e.message ? e.message : e)
          check('与原数据一致', false, '原数据读取失败，未完成比对：' + report.compareError)
        }
      }
    }
  } catch (e) {
    check('恢复后能读', false, String(e.message || e))
    // 导入会先拒绝核不了的库：严格读一遍包里的库，才说得清是「库能读」这一项。拷出来读，不在包里开库（理由见 importArchive）
    if (fs.existsSync(path.join(from, DB_FILE)) && sqliteAvailable()) {
      const copy = path.join(tmp, 'package')
      fs.mkdirSync(copy, { recursive: true })
      for (const e of fs.readdirSync(from, { withFileTypes: true })) {
        if (e.isFile() && (DB_NAMES.has(e.name) || e.name.endsWith('.jsonl'))) fs.copyFileSync(path.join(from, e.name), path.join(copy, e.name))
      }
      const back = readStoreStrict(copy)
      if (!back.ok) check('库能读', false, DB_FILE + ' 按 sqlite 后端读不了（' + back.code + '）：' + back.message)
    }
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true })
  }
  report.ok = report.checks.every((c) => c.ok)
  const fatalOk = report.checks.filter((c) => c.name !== '与原数据一致' && c.fatal !== false).every((c) => c.ok)
  const caution = report.checks.filter((c) => c.fatal === false && !c.ok && c.name !== '备份包完整').map((c) => c.name)
  const compareCheck = report.checks.find((c) => c.name === '与原数据一致')
  // 没给原目录时只说"演练通过"，不能声称"与原数据一致"——那需要真的比过。
  let verdict = !fatalOk
    ? '不可恢复'
    : report.compareError
      ? '可恢复（原数据读取失败，未完成比对）'
      : compareCheck
        ? (compareCheck.ok ? '可恢复，且与原数据一致' : '可恢复，但与原数据有差异')
        : (report.notes && report.notes.some((n) => String(n).includes('封存日志'))
          ? '可恢复（未提供原数据，未做一致性比对；封存日志有坏行，展示前须修复）'
          : '可恢复（未提供原数据，未做一致性比对）')
  if (verdict !== '不可恢复' && caution.length) verdict += '；要注意：' + caution.join('、') + '（见 checks）'
  if (verdict !== '不可恢复' && edited) verdict += '；' + edited + '（见 checks）'
  if (verdict !== '不可恢复' && manifestUnchecked) verdict += '；清单没有自己的校验值（旧版本打的包），清单本身没法核'
  report.verdict = verdict
  return report
}

/**
 * 命令行入口：解析参数、打印 JSON、设置 process.exitCode（同时把退出码返回）。
 * 退出码：0 可恢复且一致；1 不可恢复；2 可恢复但与原数据有差异，或有要注意的项。
 * argv 是去掉 node 与脚本路径之后的参数（process.argv.slice(2)）。
 */
export function main(argv) {
  try {
    const args = parseFlags(argv, { values: ['from', 'data'], switches: ['json'] })   // 输出本来就是 JSON，写不写 --json 都一样
    if (args.help) {
      console.log('用法：whale-memory restore-check --from <备份包目录> [--data <原数据根目录>]')
      return 0
    }
    const r = restoreCheck({ from: args.from, data: args.data })
    console.log(JSON.stringify(r, null, 2))
    // 退出码：0 可恢复且一致；1 不可恢复；2 可恢复但与原数据有差异，或有要注意的项
    process.exitCode = r.verdict === '不可恢复' ? 1 : r.ok ? 0 : 2
  } catch (e) {
    console.log(JSON.stringify({ ok: false, verdict: '不可恢复', error: String(e && e.message ? e.message : e) }, null, 2))
    process.exitCode = 1
  }
  return process.exitCode
}
