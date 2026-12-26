// 整条撤回（阶段 4）：把一条经历连同挂在它身上的事件从库里物理删掉，只留一块墓碑。
//
// 为什么允许删除、但不允许改：契约里"记录不可变"防的是**篡改历史**（把当时写的话换掉）。
// 整条撤回是另一件事：她（或用户）明确要求"这件事不要再留在库里"，那就整条拿掉；
// 拿掉之后留一行墓碑（id / 时间 / 原因 / 哈希），让"这条存在过、被撤回了"仍然可核。
//
// 守住的几条：
//   · 不改别的记录：没被撤回的行**一个字节都不动**（含它引用了被撤回那条的 then.refs——
//     那是她当时写下的原文，不许替她删改；读的时候那段引用会显示"找不到了"）。
//   · 先查后删：经历文件或要重写的事件文件里有坏行，**整次拒绝**——坏行说不清是不是那条，
//     不能假装删干净了。擦除不做"尽量"。
//   · 文件原子：读全量 → 过滤 → 写 .tmp → rename（见 file-lock.writeFileAtomic），
//     永远不会出现"写了一半"的经历文件；墓碑写下之前任何一步失败，改过的文件按原样放回去。
//   · 先删事件、再删经历：万一进程在中间被杀，记录还在，重跑还能把墓碑补出来。
//   · 重撤不凭「主文件里没有了」就说干净：上一次可能死在写墓碑之后的任何一步，所以按墓碑记的键，
//     把事件文件和库里还剩的再删一遍，删到什么写进回执。
//   · 幂等：第二次调用返回 { ok: true, alreadyGone: true, tombstone: true }，不再写第二条墓碑；
//     本来就没有这条记录时返回 alreadyGone + `tombstone: false`（宿主能分清"已撤回"和"id 抄错了"）。
//   · 只由宿主在"她本人或用户明确要求"时调用；库不自动擦除，也没有定时清理。
//
// 做不到（文档里也写清）：备份与快照里的历史副本不追溯；SQLite 删完行会重写整个库清掉旧字节，
// 有别的连接占着时做不成，回执带 storeResidue；多写者不承诺（契约 §6：单写者假设没改）——N3 起擦除和写者
// 共用一把目录写锁 `.write.lock`，同机同目录下串行，跨机/共享盘不在内；
// seal 事件的 note 是人的自由文本，可能提到原话，不在本函数删除范围内。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { withFileLock, withWriteLock, writeFileAtomic } from './file-lock.js'
import { readLines } from './jsonl-stream.js'
import { syncLog } from './append-line.js'
import * as tombstones from './tombstones.js'
import * as audit from './audit.js'
import { eraseReadiness, eraseFromStore, eraseStoreConflicts, storeRecordJson, refreshStoreSources } from './sqlite-store.js'
import { isValid as laterValid } from './later-events.js'
import { isValid as recallValid } from './recall-events.js'
import { isValid as unfinishedValid } from './unfinished-events.js'
import { isValid as linkValid } from './link-events.js'
import { isValid as factValid } from './fact-key.js'
import { buildIdentityTable, tombstoneBasis, classifyRow, isExperienceKey } from './identity.js'
import { inputError } from './write-receipt.js'
import { DERIVED_OWNERS, withdrawnCurs } from './withdrawal-plan.js'
import { classifyEntry, isLeftoverCopy } from './storage-files.js'

const RECORDS = 'self-experience.jsonl'
// 挂在这条经历上的事件文件：撤回了就一起删。
// seal-events 不删：封存是"别再主动提起"的状态记录，不是正文；删了反而让"曾经封存过"这段历史断掉。
// chapter-events 不删：章节按日子命名一段时间，不指向某一条经历（见 link/chapter 的事件格式）。
// fact-events 要删：事实事件用 expId 指着它依据的那条经历（见 fact-key.js），那条被撤回了，
// 还留着"她喜欢拿铁"就会读出一件已经被要求别留的事。别的事实键不受影响。
//
// **每个文件只认自己的归属字段**（复审抓到的）：早先这里对五个文件用同一张键表（含 expId），
// 于是一条后记只要多带一个 `expId: A.id`，撤回 A 时就会把这条后记一起删掉。
// valid：这个模块自己的合法判据（代码审3-阻断2）。解析得了、但模块判不合格的行也是坏行。
const EVENT_FILES = [
  { name: 'later-events.jsonl', keys: ['id'], valid: laterValid },
  { name: 'recall-events.jsonl', keys: ['id'], valid: recallValid },
  { name: 'unfinished-events.jsonl', keys: ['id'], valid: unfinishedValid },
  { name: 'link-events.jsonl', keys: ['from', 'to'], valid: linkValid },
  { name: 'fact-events.jsonl', keys: ['expId'], valid: factValid },
  // 夜间整理的建议：summary 里抄着后记和原话，撤回时不删就等于没撤干净。
  // ids 是这条建议涉及的全部经历；一条归并建议只要涉及被撤回的那条，整条删，别的经历原文都还在。
  // 按意思找的向量：一段字一行，id 是哪一条的。
  // derived：算出来的东西，坏行不拦撤回，说不清抄了谁就一起删（见 DERIVED_OWNERS）。
  ...DERIVED_OWNERS.map((spec) => ({ ...spec, derived: true }))
]
const LIMIT_REASON = 500

const coded = (message, code, extra = {}) => Object.assign(new Error(message), { code }, extra)

function readLinesOf(dir, name) {
  const file = path.join(dir, name)
  let fd
  try {
    fd = fs.openSync(file, 'r')
  } catch (error) {
    if (error && error.code === 'ENOENT') return { exists: false, lines: [], bad: 0, size: 0 }
    throw coded('要擦除的文件读不出来（' + name + '）：' + String(error && error.message ? error.message : error), 'ERASE_UNREADABLE', { cause: error })
  }
  try {
    const lines = []
    let bad = 0
    const size = fs.fstatSync(fd).size
    for (const line of readLines(fd)) {
      if (!line.text.trim()) continue
      let row
      try { row = JSON.parse(line.text) } catch { row = undefined; bad += 1 }
      lines.push({ text: line.text, row })
    }
    return { exists: true, lines, bad, size }
  } finally {
    fs.closeSync(fd)
  }
}

// 这一行事件指向了哪些经历 id：只按**这个文件自己的**键表取（联想是 from/to，事实是 expId，其余是 id）
function eventIdsOf(row, keys) {
  if (!row || typeof row !== 'object') return []
  const out = []
  for (const key of keys) for (const id of [row[key]].flat()) if (id !== undefined && id !== null) out.push(String(id))
  return out
}

const hashOfLine = (text) => crypto.createHash('sha256').update(String(text).replace(/\r$/, ''), 'utf8').digest('hex')

// 统一身份 ① 收尾（brief-fix2-conservative）：撤回改成保守规则，拿不准就拒绝、零改动。
//   · 只认当前 id：给旧 id（强的也算）回 ERASE_NEEDS_CURRENT_ID；
//   · 这条经历有弱旧 id（共用、墓碑里出现过）就不撤，回 ERASE_SHARED_ALIAS，要人工处理；
//   · 经历、墓碑、事件文件任何一个有坏行，整次拒绝；
//   · 只删这条身份现在的 S 上的事件和它的全部物理行，不清孤儿事件，不借旧墓碑扩大范围；
//   · 重撤（当前 id 已在墓碑里）只在每条提到它的墓碑都是它自己的、哈希等于它现在第一行时才做。
const refuse = (message, code, extra = {}) => coded(message, code, extra)

// 经历文件一行一条：合法行带上分类结果，坏行在调用方那里已经整次拒绝了
function analyse(records, tombRows) {
  const infos = records.lines.map((line) => ({ line, classified: classifyRow(line.row) }))
  const table = buildIdentityTable(infos.map((info) => info.classified), tombRows)
  return { infos, table }
}

// 墓碑里「这条经历被撤回过」的那几条：新墓碑看 basis.cur / basis.own，旧墓碑看 id / ids（宁可多算）
function marksNaming(tombRows, key) {
  return tombRows.filter((t) => (t.basis ? [t.basis.cur, ...t.basis.own] : [t.id, ...(t.ids || [])]).includes(key))
}

// 一条后记说的是同一件事：同一条经历、同一时间、同样的内容。行内后记搬进事件文件以后，两边写法不同，靠它对上
const laterKey = (owner, e) => JSON.stringify([owner, e?.at, e?.thought, e?.reason, e?.feeling].map((v) => String(v ?? '')))
// 迁移会从经历行里搬走的三样；别的内容不许变
const withoutMoved = ({ later, recalls, lastRecalledAt, ...rest }) => JSON.stringify(rest)

// 撤回掉的都有哪些 id：这一次的，加上墓碑里撤回那条自己的（当前 id 和它独占的旧 id）。现在归了别的经历的不算。
function withdrawnIds(tombRows, infos, key, eventIds) {
  const held = new Set(infos.flatMap(({ classified: one }) => (one.ok && one.cur !== key ? [one.cur, one.raw] : [])))
  const own = tombRows.flatMap((t) => (t.basis ? t.basis.own : [])).map(String)
  return new Set([...[...withdrawnCurs(tombRows), ...own].filter((id) => !held.has(id)), ...eventIds])
}

const bare = (text) => text.replace(/\r$/, '')

// 一份文件里每样东西各有几份。两行一模一样是两件事，不是一行抄了两遍：同一毫秒想起两次，就是两行一样的。
// 后记和想起次数，迁移会从经历行搬进事件文件，所以两边用同一个键。
function tally(name, lines, curOf) {
  const out = new Map()
  const add = (key) => out.set(key, (out.get(key) || 0) + 1)
  const owner = (row) => curOf.get(row?.id) ?? row?.id
  for (const { text, row } of lines) {
    if (name === RECORDS) {
      const { cur } = classifyRow(row)
      add('row ' + cur + ' ' + withoutMoved(row))
      for (const e of Array.isArray(row.later) ? row.later : []) add(laterKey(cur, e))
      // 同一条经历有好几行时，读取和迁移都只认第一行的次数
      if (!out.has('recalls ' + cur)) out.set('recalls ' + cur, Number(row.recalls) || 0)
    } else if (name === 'later-events.jsonl') add(laterKey(owner(row), row))
    else {
      add(name + ' ' + bare(text))
      if (name === 'recall-events.jsonl') add('recalls ' + owner(row))
    }
  }
  return out
}

// 现用文件里每样东西有几份。迁移断在半路时，同一条后记在经历行和事件文件里各有一份，其实是一件事：取多的那边，不相加
function stockOf(current) {
  const curOf = new Map(current[RECORDS].map(({ row }) => classifyRow(row)).filter((one) => one.raw).map((one) => [one.raw, one.cur]))
  const have = new Map()
  for (const [name, lines] of Object.entries(current)) {
    for (const [key, n] of tally(name, lines, curOf)) have.set(key, Math.max(n, have.get(key) || 0))
  }
  return { curOf, have }
}

// 临时文件里的行，是不是都有着落：撤回掉的不算，别的在现用文件里都要有，份数也不能更少。拿撤回前读到的现用内容比，gone 是撤回掉的 id。
// 迁移换文件那一刻被杀掉，别的进程刚追加的一行可能只在临时文件里：有一行没着落，就不能删。
function accounted(name, text, current, gone, { curOf, have }) {
  const { keys } = EVENT_FILES.find((f) => f.name === name) || {}
  const rest = []
  const lines = text.split('\n')
  for (const [index, line] of lines.entries()) {
    if (!line.trim()) continue
    let row
    try { row = JSON.parse(line) } catch {
      // 写到一半断掉的最后一行：看得出 id 已经撤回，或者是现用某一行的开头。这样开头的，现用文件里也要比前面的多一行
      const head = line.replace(/\uFFFD+$/, '')
      const like = (list) => list.filter((one) => one.text.startsWith(head)).length
      if (index === lines.length - 1 && (gone.has(/^\{"id":"([^"\\]+)"/.exec(head)?.[1]) || like(current[name]) > like(rest))) continue
      return false
    }
    const one = name === RECORDS && classifyRow(row)
    if (one && !one.ok) return false
    if (one ? gone.has(one.cur) : eventIdsOf(row, keys).some((id) => gone.has(id))) continue
    rest.push({ text: line, row })
  }
  return [...tally(name, rest, curOf)].every(([key, n]) => (have.get(key) || 0) >= n)
}

// 以前写到一半被杀掉的重写，会留下一份临时文件，里面是那时候的全部正文。整库写锁拿在手里，没有人正在写。
// 只清库自己起的名字，而且里面的行都有着落才清。清不掉（被别的程序占着）、有行没着落、读不出来的，不影响已经做完的撤回，但要点名。
// 返回 { stuck: 没清的文件名, inodes: 见到的每一份的文件号（硬链接数要扣掉它们） }。
function clearTemps(dir, current, gone) {
  const stuck = []
  const inodes = []
  let stock = null
  let entries = []
  try { entries = fs.readdirSync(dir, { withFileTypes: true }) } catch { return { stuck, inodes, unchecked: true } }
  for (const e of entries) {
    const spec = e.isFile() && [{ name: RECORDS }, ...EVENT_FILES].find((f) => e.name.startsWith(f.name + '.tmp-'))
    if (!spec || classifyEntry(e.name, 'file')?.category !== 'runtime') continue
    const file = path.join(dir, e.name)
    try {
      inodes.push(fs.statSync(file, { bigint: true }).ino)
      // 派生文件可以重算。
      if (!spec.derived && !accounted(spec.name, fs.readFileSync(file, 'utf8'), current, gone, (stock ??= stockOf(current)))) stuck.push(e.name)
      else fs.rmSync(file, { force: true })
    } catch { stuck.push(e.name) }
  }
  return { stuck, inodes }
}

// 改写过的文件，旧内容还有没有别的名字指着（硬链接）：换名只换掉这一个名字，那一份没动，里面还有正文。
// 不去找它在哪、也不删，只点改写过的文件名。没有就不带这个字段。
function hardLinked(journal, inodes) {
  const names = journal.filter(({ ino, nlink }) => nlink - 1n - BigInt(inodes.filter((one) => one === ino).length) > 0n).map(({ name }) => name)
  return names.length ? { hardLinked: names } : {}
}

// 目录里撤回管不到、又有完整正文的旧副本，加上没清掉的临时文件：只报名字、不删（是不是还用得着，要人看过才知道）。没有就不带这个字段。
function leftoverCopies(dir, { stuck = [], unchecked = false } = {}) {
  let names = []
  try { names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => isLeftoverCopy(e.name, e.isFile() ? 'file' : 'other')).map((e) => e.name) } catch { unchecked = true }
  names = [...names, ...stuck].sort()
  const result = names.length ? { leftoverCopies: names } : {}
  if (names.some(name => name.startsWith('.memory.sqlite.migrating-'))) {
    result.warning = '迁移临时库可能仍有原文。停写，确认迁移已停止且数据齐全后手动清理。（Migration files may still contain withdrawn text. Stop writers and verify migration has stopped and all data is accounted for before removing them.）'
  }
  if (unchecked) {
    result.uncheckedDirectory = path.resolve(dir)
    result.warning = '目录列不出来，副本没核清。目录可读后用同一个 id 再撤一次。（Could not list the directory to check for copies. Retry the withdrawal with the same id once it is readable.）'
  }
  return result
}

// 改写一个文件（真正的删除动作）。写之前把原来的字节记进 journal：任何一步失败都能原样放回去。
// 返回删掉的行数；一行都没删就不碰文件。
function rewriteTracked(dir, name, { lines, size }, keep, journal) {
  const kept = []
  let removed = 0
  for (const line of lines) {
    if (keep(line)) kept.push(line.text)
    else removed += 1
  }
  if (!removed) return 0
  const file = path.join(dir, name)
  // 有行要删，文件一定在：这时读不出来就停，不能当成「原来没有这个文件」，否则放回去的时候会把它删掉
  const before = fs.readFileSync(file)
  const { ino, nlink } = fs.statSync(file, { bigint: true })
  if (before.length !== size) throw coded(name + ' 在撤回期间被别的进程改动（没拿写锁的旧版本？），停掉写入再撤一次。（the file changed during the erase）', 'CONCURRENT_WRITE')
  journal.push({ name, before, ino, nlink })
  writeFileAtomic(file, kept.length ? kept.join('\n') + '\n' : '')
  return removed
}

// 把 journal 里已经改过的文件按原来的字节放回去（倒序）。墓碑不撤：写下的墓碑让这条保持 retired。
function rollbackFiles(dir, journal) {
  const failures = []
  for (const item of [...journal].reverse()) {
    const file = path.join(dir, item.name)
    try {
      // 已经和原文一样（比如那次写入本来就失败了）就不用再动它：省得把"写不进去"误报成"回滚失败"
      if (fs.existsSync(file) && fs.readFileSync(file).equals(item.before)) continue
      writeFileAtomic(file, item.before)
    } catch (error) {
      failures.push(item.name + '：' + String(error && error.message ? error.message : error))
    }
  }
  return failures
}

// 派生文件（夜间整理的建议、按意思找的向量）：牵涉到这些键的和说不清的坏行都删。返回各删了几行。
function rewriteDerived(dir, file, ids, journal) {
  const bad = file.bad
  const touched = file.lines.filter((line) => file.valid(line.row) && eventIdsOf(line.row, file.keys).some((x) => ids.has(x))).length
  rewriteTracked(dir, file.name, file, (line) => file.valid(line.row) && !eventIdsOf(line.row, file.keys).some((x) => ids.has(x)), journal)
  return { touched, bad }
}

/**
 * 整条撤回一条经历。
 *
 * @param {string} dir 记忆目录
 * @param {{ id: string, reason: string, actor: string, now?: Date|string }} opts
 *   id：要撤回的经历的**当前 id**（旧 id 一律拒绝，回 ERASE_NEEDS_CURRENT_ID）
 *   reason：为什么撤回（人写的短句，写进墓碑；不写正文）
 *   actor：谁要求的（self / owner / host……，写进墓碑与审计）
 * @returns {{ ok: true, id: string, alreadyGone: boolean, at: string, hash?: string, removed: object, leftoverCopies?: string[], uncheckedDirectory?: string, warning?: string, hardLinked?: string[] }}
 *   leftoverCopies：目录里这次撤回管不到、里面有完整正文的旧副本的文件名；没有就不带
 *   hardLinked：这几个文件的旧内容还有别的名字指着（硬链接），那一份没动；没有就不带
 */
export function eraseExperience(dir, { id, reason = '', actor = '', now = new Date() } = {}) {
  if (!isExperienceKey(id)) throw coded('id 不是合法经历键。（invalid experience key）', 'INVALID_EXPERIENCE_KEY')
  const key = id
  if (!String(reason || '').trim()) throw inputError('需要 reason：撤回是破坏性操作，必须说清为什么（会写进墓碑）。（missing reason）')
  if (String(reason).length > LIMIT_REASON) throw inputError('reason 太长（' + String(reason).length + '/' + LIMIT_REASON + ' 字）。（reason is too long）')
  if (!String(actor || '').trim()) throw inputError('需要 actor：说清是谁要求的（self / owner / host……）。（missing actor）')
  const actorText = String(actor).trim()
  const at = (now instanceof Date ? now : new Date(now)).toISOString()

  // 代码审3-应改2：目录不存在就是什么都没有，回「没有这条」，不替调用方建目录（被拒的撤回不能留下新目录）
  const interrupted = (message) => { throw refuse('这次没有撤回（nothing was erased）。' + message, 'ERASE_IMPORT_INTERRUPTED') }
  const nothingHere = () => ({ ok: true, id: key, alreadyGone: true, at: '', reason: '', actor: '', hash: undefined, tombstone: false, cleaned: 0, auditFailed: false, removed: emptyRemoved() })
  // 审23b-阻断1：先拿目录外的锁，再判断目录在不在，再拿目录内的写锁和 erase.lock。
  // 以前先在锁外判断目录：导入两次改名之间目录恰好不在，撤回就回 alreadyGone、不写墓碑，导入装完这条又看得见了。
  // 现在目录不在的时候外锁一定拿在手里（导入换不了目录），或者连上级目录都没有（这时确定没有这条）。
  // 擦除还要和"追加上一行"的写者串行（N3）；同一目录的撤回由 erase.lock 串行化。
  return withWriteLock(dir, () => withFileLock(path.join(dir, 'erase.lock'), () => {
    // 1) 坏数据整次拒绝：墓碑、经历、事件文件任何一个有坏行，都说不清归属（第 3 轮快照的做法）
    const marks = tombstones.readAll(dir)
    if (marks.bad) throw refuse('墓碑文件有 ' + marks.bad + ' 行无法解析或不合格：先修好再撤回，不然没法确认这条是不是已经撤回过。（tombstones are corrupt）', 'ERASE_TOMBSTONES_CORRUPT', { bad: marks.bad })
    const records = readLinesOf(dir, RECORDS)
    const badRecords = records.lines.filter((line) => !classifyRow(line.row).ok).length
    if (badRecords) throw refuse('经历文件有 ' + badRecords + ' 行无法解析或不合格：撤回没法保证删干净，先修好或先备份。（records are corrupt）', 'ERASE_RECORDS_CORRUPT', { bad: badRecords })
    const events = EVENT_FILES.map((spec) => ({ ...spec, ...readLinesOf(dir, spec.name) }))
    // 坏行 = 解析不了，或者解析得了但这个模块自己判不合格（比如 choice 不认识的未完事件、缺字段的事实）
    for (const e of events) e.bad = e.lines.filter((line) => line.row === undefined || !e.valid(line.row)).length
    const badEvent = events.find((e) => e.bad > 0 && !e.derived)
    if (badEvent) throw refuse('事件文件 ' + badEvent.name + ' 有 ' + badEvent.bad + ' 行无法解析：撤回没法保证删干净，先修好再撤回。（events are corrupt）', 'ERASE_EVENTS_CORRUPT', { file: badEvent.name, bad: badEvent.bad })

    // 2) 目录里有 SQLite 副本：打不开/不全就整次拒绝，顺便记下它跟 JSONL 对不对得上
    const store = eraseReadiness(dir)
    const { infos, table } = analyse(records, marks.rows)
    const removed = emptyRemoved()
    let identity = table.byCur.get(key) || null
    let storeJson = ''
    let hash = ''
    let basis = null
    let done = null

    if (identity) {
      // 3) 有共用旧 id（弱旧 id）的不撤：说不准那些键上的事件是谁的，要人工处理
      if (identity.W.size) throw refuse('这条经历有和别的记录共用、或在墓碑里出现过的旧 id，库不替她判断归属，这次不撤，需要人工处理：' + key + '。（experience has shared legacy ids）', 'ERASE_SHARED_ALIAS')
      const rows = infos.filter((info) => info.classified.ok && info.classified.cur === key)
      hash = hashOfLine(rows[0].line.text)
      basis = tombstoneBasis(table, identity)
    } else {
      // 4) 不是任何身份的当前 id：是某条记录的旧 id（强的也算）就拒绝；否则看墓碑和库
      if (table.identities.some((one) => one.raws.has(key))) throw refuse('撤回只认当前 id，这个不是：' + key + '。（erase needs the current id）', 'ERASE_NEEDS_CURRENT_ID')
      done = marks.rows.find((t) => (t.basis ? t.basis.cur === key : t.id === key)) || null
      storeJson = storeRecordJson(dir, [key])
      const one = classifyRow(parseOr(storeJson, null))
      if (done) {
        // 墓碑写过了，不等于删完了。键只取墓碑记的那几个，现在又归了别的经历的不算。
        const own = (done.basis ? done.basis.own : done.ids || []).map(String)
        const claimed = (k) => table.identities.some((other) => other.cur === k || other.raws.has(k))
        identity = { cur: key, S: new Set([key, ...own.filter((k) => !claimed(k))]), W: new Set(), raws: new Set(), retired: true }
        hash = storeJson ? hashOfLine(storeJson) : String(done.hash || '')
        if (storeJson && (!one.ok || one.cur !== key)) throw refuse('库里还有这条经历的记录，可是内容和 id 对不上，这次不撤，需要人工处理：' + key + '。（store record identity is uncertain）', 'ERASE_STORE_RECORD_UNCERTAIN')
      } else {
        // 独写（dualWrite:false）的记录只在库里：只认主键就是这个 id、内容 id 也是它、没有任何旧 id、不在墓碑里的那一行
        if (!storeJson) return { ok: true, id: key, alreadyGone: true, at: '', reason: '', actor: '', hash: undefined, tombstone: false, cleaned: 0, auditFailed: false, removed, ...leftoverCopies(dir) }
        if (!one.ok || one.cur !== key || one.raw || table.TK.has(key)) {
          throw refuse('库里这条记录的身份核不清（内容 id 对不上、带旧 id 或在墓碑里出现过），这次不撤，需要人工处理：' + key + '。（store record identity is uncertain）', 'ERASE_STORE_RECORD_UNCERTAIN')
        }
        identity = { cur: key, S: new Set([key]), W: new Set(), raws: new Set(), retired: false }
        hash = hashOfLine(storeJson)
        basis = { cur: key, curHeldBy: table.identities.filter((other) => other.raws.has(key)).map((other) => other.cur).sort(), own: [], shared: [] }
      }
    }

    // 5) 重撤：当前 id 已在墓碑里（retired）。每条提到它的墓碑都必须是它自己的（新墓碑 basis.cur 是它），
    //    并且哈希等于它现在的第一行；删除范围仍然只是现在的 S，不借旧墓碑的 basis 扩大。
    //    主文件和库里都没有这条了，就没有东西可核，只剩清事件和旧字节。
    const retired = identity.retired
    if (retired && !(done && !storeJson)) {
      const named = marksNaming(marks.rows, key)
      const verified = named.length > 0 && named.every((t) => String(t.hash || '') === hash && (!t.basis || t.basis.cur === key))
      if (!verified) throw refuse('这条经历以前撤回过，但现在的记录和墓碑核不上，这次不撤，需要人工处理：' + key + '。（retired experience does not match its tombstone）', 'ERASE_RETIRED_UNVERIFIED')
    }
    const deleteKeys = [...identity.S]
    const eventIds = new Set(deleteKeys)
    const doomed = infos.filter((info) => info.classified.ok && info.classified.cur === key)
    if (doomed.length > 1) removed.duplicates = doomed.length - 1

    // 代码审3-应改2：库里能事先看出来的归属冲突（索引和内容对不上、主键和内容 id 对不上、旧 id 被别的记录当主键），
    // 在写墓碑之前就拒绝，一个字节都不动；真正删的时候再失败，墓碑照旧保留。
    eraseStoreConflicts(dir, deleteKeys, { recordIds: [key], aliasIds: deleteKeys.filter((k) => k !== key) })

    const journal = []
    let derived = 0
    // 6) 墓碑先于任何删除落盘；有弱旧 id 的撤不了，所以 shared 总是空的。重撤不写第二条墓碑。
    try {
      if (retired) syncLog(tombstones.eventsFile(dir)) // 上次写进去、同步却报错的，删原文之前先等它落盘
      else {
        tombstones.append(dir, { v: 1, id: key, ids: [...new Set([key, ...basis.own])], at, reason: String(reason).trim(), actor: actorText, hash, basis: { ...basis, shared: [] } })
      }
    } catch (error) {
      throw coded('墓碑写失败：' + String(error && error.message ? error.message : error) + '。（tombstone write failed）', 'ERASE_TOMBSTONE_FAILED', { cause: error })
    }
    let completed = null
    try {
      if (typeof internals.beforeDelete === 'function') internals.beforeDelete(dir, { id: key, identity, basis })
      // 7) 先删事件、再删经历；每一步写之前都把原文记进 journal，失败就整体放回去（墓碑保留）。
      for (const file of events) {
        if (!file.derived) {
          removed[shortName(file.name)] = rewriteTracked(dir, file.name, file, (line) => !eventIdsOf(line.row, file.keys).some((x) => eventIds.has(x)), journal)
          continue
        }
        // 没有这些文件的目录，回执和以前一样：删到了才带字段
        const { touched, bad } = rewriteDerived(dir, file, eventIds, journal)
        derived += touched + bad
        if (touched) removed[file.short] = touched
        if (bad) removed[file.short + 'Bad'] = bad
      }
      removed.records = rewriteTracked(dir, RECORDS, records, (line) => {
        const one = classifyRow(line.row)
        return !(one.ok && one.cur === key)
      }, journal)
      // 8) SQLite 副本：记录只按当前 id 删，S 里的旧 id 只用来删挂在上面的事件（seal 留）
      const sq = eraseFromStore(dir, deleteKeys, { refreshSources: store.fresh, recordIds: [key], aliasIds: deleteKeys.filter((k) => k !== key) })
      if (sq.present) { removed.sqliteRecords = sq.records; removed.sqliteEvents = sq.events }
      removed.sqlite = Boolean(sq.present && (!done || sq.records || sq.events))
      const current = Object.fromEntries([[RECORDS, records.lines], ...events.map((file) => [file.name, file.lines])])
      const temps = clearTemps(dir, current, withdrawnIds(marks.rows, infos, key, eventIds))
      const tail = { ...residue(!sq.present || sq.rewritten), ...leftoverCopies(dir, temps), ...hardLinked(journal, temps.inodes) }
      completed = done
        ? { ok: true, id: key, alreadyGone: true, at: done.at, reason: done.reason, actor: done.actor, hash: done.hash, tombstone: true, cleaned: countRemoved(removed), auditFailed: false, removed, ...tail }
        : { ok: true, id: key, alreadyGone: false, at, hash, tombstone: true, resurrected: retired, actor: actorText, reason: String(reason).trim(), removed, ...tail }
    } catch (error) {
      // 删除失败时把已改文件放回去；墓碑一律保留，所以记录即使恢复也仍是 retired。
      const failures = rollbackFiles(dir, journal)
      if (failures.length) {
        throw coded(String(error && error.message ? error.message : error) + '；回滚失败：' + failures.join('；'), 'ERASE_ROLLBACK_FAILED', { cause: error, rollback: failures })
      }
      // 库事务已回滚、文件内容已恢复；只重签原子改名带来的新 dev/ino，避免假过期。
      if (store.fresh) {
        try { refreshStoreSources(dir) } catch { /* 原错误优先；若刷新失败，后续读取会按旧版本键保守拒读 */ }
      }
      throw coded('擦除没有完成（改过的文件已按原样放回，墓碑保留）：' + String(error && error.message ? error.message : error), (error && error.code) || 'ERASE_FAILED', { cause: error })
    }
    // 上一次早就删完了，这次什么都没动，或者只补清了算出来的那几样：不多记一行账
    if (done && countRemoved(removed) === derived) return completed

    // 审计在删除回滚区之外：SQLite 已提交后审计失败，不能把 JSONL 放回去造成两端分裂。
    try {
      internals.auditRecord(dir, { actor: actorText, action: 'erase', ids: [key], note: done ? 'erase-resumed' : retired ? 'erase-resurrected' : 'tombstone' })
    } catch (error) {
      throw coded('记录与墓碑都在，但审计追加失败：' + String(error && error.message ? error.message : error) + '。（audit write failed after erase）', 'ERASE_AUDIT_FAILED', { cause: error, erased: true })
    }
    return completed
  }), { missing: nothingHere, interrupted })
}

function emptyRemoved() {
  return { records: 0, later: 0, recall: 0, unfinished: 0, link: 0, fact: 0, sqlite: false, sqliteRecords: 0, sqliteEvents: 0 }
}

// 库里的行删了，但文件没能重写（别的连接占着、磁盘满）：旧字节可能还在。做成了就不带这个字段。
const residue = (clean) => (clean ? {} : { storeResidue: true })

// 回执里各项一共删了几行（duplicates 已经算在 records 里）
const countRemoved = (removed) => Object.entries(removed).reduce((n, [k, v]) => n + (typeof v === 'number' && k !== 'duplicates' ? v : 0), 0)

function parseOr(text, fallback) {
  try { return JSON.parse(text) } catch { return fallback }
}

const shortName = (file) => file.replace(/-events\.jsonl$/, '')

export const internals = { RECORDS, EVENT_FILES, EVENT_FILE_NAMES: EVENT_FILES.map((f) => f.name), beforeDelete: null, auditRecord: audit.record }
