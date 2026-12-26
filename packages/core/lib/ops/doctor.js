// 体检：可定时跑、机器可读。实现在包里（then-later/ops/doctor），
// 仓库里的 tools/doctor.mjs 是薄包装，装了包就用 then-later doctor。
//
// 用法：
//   then-later doctor <memory-dir> [--json]
//   node tools/doctor.mjs <memory-dir> [--json]
//   node tools/doctor.mjs --data=<memory-dir> [--json]
//   THEN_LATER_DATA_DIR=<memory-dir> node tools/doctor.mjs --json
//
// <memory-dir> 是记忆目录本身（self-experience.jsonl 所在的那一层，通常是 <数据根>/plugin-data/biomimetic-memory），
// 不是记忆 CLI 的 --data 数据根。
//
// --json 打一个对象：{ version, dir, at, ok, checks: [{ name, ok, detail }], notices: [..] }；
// notices（0.41 起）是不算失败的提醒，包括向量末尾缺换行、想象抽屉文件超过 LIMITS.warnBytes（只给大小）；
// 目录里有撤回管不到、里面有正文的旧副本（只给文件名）。
// 不带 --json 打中文人读版本（一行一项）。
//
// 退出码：全部通过 0，任一项失败 1（目录/文件读不出来算失败，不当成"没问题"；
// 静默返回 0 的体检比没有体检更危险）。用法错误 2。
//
// 不改数据：不建库、不改 JSONL、不写日志，也不记任何正文——detail 里只出现文件名、行数、字节数、id 和错误码。
// 例外是 SQLite 自己的动作：目录里有 memory.sqlite 时「迁移状态」会用普通读写连接打开它，SQLite 可能在读时
// 建或重建 -shm、处理热回滚日志，最后一个连接关闭时把 -wal 合并进主文件。内容不变，文件的字节会变。
// 要严格不碰磁盘，对静止的副本跑。
// 第八项「文件分类」把目录里每个文件归到 记忆本身 / 记录 / 设置 / 运行中的临时文件，认不出的单独列出、不碰（见 inventory.js）。
// 它是体检开始时取的快照（在别的检查之前），只 readdir / lstat。
import fs from 'node:fs'
import path from 'node:path'
import { loadAll, badLines } from '../self-experience.js'
import * as laterEvents from '../later-events.js'
import * as sealEvents from '../seal-events.js'
import * as recallEvents from '../recall-events.js'
import * as unfinishedEvents from '../unfinished-events.js'
import * as linkEvents from '../link-events.js'
import * as chapterEvents from '../chapter-events.js'
import * as tombstones from '../tombstones.js'
import * as audit from '../audit.js'
import * as imagined from '../imagined.js'
import { DB_FILE } from '../sqlite-store.js'
import { VECTORS_FILE } from '../vector-file.js'
import { DERIVED_OWNERS } from '../withdrawal-plan.js'
import { readIdentityTable } from '../record-identity.js'
import { damagedLines, damagedRows, tellDamage } from './damage.js'
import { inventory, formatBytes, eventsWithoutRecords, CATEGORIES, CATEGORY_LABELS } from './inventory.js'
import { isLeftoverCopy, KNOWN_FILES } from '../storage-files.js'
import { envDataDir } from '../env.js'

// 分类表和盘点也从这里给出去：装了包的人用 then-later/ops/doctor 就能拿到
export { CATEGORIES, CATEGORY_LABELS, KNOWN_FILES, classifyName, classifyEntry, inventory } from './inventory.js'

export const VERSION = 1

// 主文件 + 六类事件。
// 事件文件是**按需创建**的：一个从来没封存过、没想起过的库，磁盘上就只有 self-experience.jsonl
// （她真实的数据目录就是这样）。所以"事件文件不存在"是正常状态，不是丢了——两边在磁盘上长得一样，
// 但判据不同：事件文件缺 = 这类事件一次都没发生过；**经历主文件缺、事件还在** = 真丢了。
// 把缺事件文件报成失败的话，体检会永远亮红灯，等于训练人忽略它。
export const RECORDS_FILE = 'self-experience.jsonl'
const EVENT_READERS = new Map([
  ['later-events.jsonl', laterEvents],
  ['seal-events.jsonl', sealEvents],
  ['recall-events.jsonl', recallEvents],
  ['unfinished-events.jsonl', unfinishedEvents],
  ['link-events.jsonl', linkEvents],
  ['chapter-events.jsonl', chapterEvents]
])
export const FILES = Object.freeze([RECORDS_FILE, ...EVENT_READERS.keys()])

const shortName = (file) => file.replace(/-events\.jsonl$/, '').replace(/\.jsonl$/, '')
const linesOf = (text) => text.split('\n').filter((line) => line.trim()).length

// 一行一条检查项里的一项
const check = (name, ok, detail) => ({ name, ok, detail })
// 审23-建议：坏行数另给一份结构化计数（文件名 → 行数），HTTP 体检只放行这一份，不放自由文本 detail
const withCounts = (result, counts) => (counts ? { ...result, badLines: counts } : result)

// ---------------------------------------------------------------- 读

// 把 7 个文件都读一遍：存在吗、多少行、几行坏的。坏行口径和线上读法一致：
// 经历用 badLines（解析不了才算坏），事件用各自模块的 readAll（解析不了或不合格都算坏）。
// 读不出来（权限、是目录、坏盘）记在 error 上，由各检查项报失败，不在这里静默吞掉。
function scan(dir) {
  const files = []
  for (const name of FILES) {
    const file = path.join(dir, name)
    const entry = { name, exists: false, lines: 0, bad: 0, error: null, rows: null }
    try {
      const st = fs.statSync(file)
      entry.exists = true
      if (!st.isFile()) throw Object.assign(new Error(name + ' 不是普通文件'), { code: 'EISDIR' })
      if (name === RECORDS_FILE) {
        entry.lines = linesOf(fs.readFileSync(file, 'utf8'))
        entry.bad = badLines(dir)
      } else {
        const { rows, bad } = EVENT_READERS.get(name).readAll(dir, { includeSealed: true, reason: 'doctor:count' })
        entry.lines = rows.length + bad
        entry.bad = bad
        // 封存事件后面还要核对指向，留一份在手（其它几类只报数，不留正文）
        if (name === 'seal-events.jsonl') entry.rows = rows
      }
    } catch (error) {
      if (error && error.code === 'ENOENT') entry.exists = false
      else entry.error = String((error && (error.code || error.message)) || error)
    }
    files.push(entry)
  }
  return files
}

// ---------------------------------------------------------------- 检查项

function checkDir(dir) {
  try {
    const st = fs.statSync(dir)
    if (!st.isDirectory()) return check('数据目录', false, dir + ' 不是目录')
    const n = fs.readdirSync(dir).length
    return check('数据目录', true, dir + '（能读，' + n + ' 个条目）')
  } catch (error) {
    return check('数据目录', false, dir + ' 读不出来：' + String((error && (error.code || error.message)) || error))
  }
}

function checkFiles(files, dirOk = true, orphaned = []) {
  const unreadable = files.filter((f) => f.exists && f.error)
  const records = files.find((f) => f.name === RECORDS_FILE)
  const events = files.filter((f) => f.name !== RECORDS_FILE)
  const missingEvents = events.filter((f) => !f.exists).map((f) => shortName(f.name))
  if (!dirOk) return check('文件存在', false, '数据目录读不出来，没法判断文件在不在')
  const parts = []
  let ok = true
  if (unreadable.length) {
    ok = false
    parts.push(unreadable.length + ' 个读不出来：' + unreadable.map((f) => f.name + '（' + f.error + '）').join('、'))
  }
  if (orphaned.length) {
    ok = false
    parts.push('经历主文件 ' + RECORDS_FILE + (records.exists ? ' 是空的' : ' 不见了') + '，但事件文件还指着经历（' + orphaned.join('、') + '）——这不是全新目录')
  } else if (!records.exists) {
    parts.push('还没有 ' + RECORDS_FILE + '（全新目录，还没有任何记忆）')
  }
  if (missingEvents.length) parts.push('还没出现：' + missingEvents.join('、') + '（这类事件一次都没发生过，不是丢了）')
  return check('文件存在', ok, parts.join('；') || FILES.length + ' 个文件都在（经历 + 六类事件）')
}

function checkLines(files, dirOk = true, orphaned = []) {
  if (!dirOk) return check('行数', false, '数据目录读不出来，数不了行')
  const broken = files.filter((f) => f.error)
  if (broken.length) {
    return check('行数', false, broken.map((f) => f.name + ' 读不出来（' + f.error + '）').join('；'))
  }
  const records = files.find((f) => f.name === RECORDS_FILE)
  const events = files.filter((f) => f.name !== RECORDS_FILE)
  if (!records.exists) {
    // 主文件不在：事件还指着经历就是丢了（报失败）；没有就是全新目录
    return orphaned.length
      ? check('行数', false, '经历主文件不在（事件文件还指着经历），行数没法算')
      : check('行数', true, '还没有经历（全新目录）')
  }
  const eventTotal = events.reduce((n, f) => n + f.lines, 0)
  // 还没出现的事件文件用「—」，不冒充 0 行
  const shown = events.map((f) => shortName(f.name) + ' ' + (f.exists ? f.lines : '—')).join(' / ')
  return check('行数', true, '经历 ' + records.lines + ' 行 · 六类事件 ' + eventTotal + ' 行（' + shown + '；— = 还没出现）')
}

// 夜间整理的建议不算「七个文件」（多数目录没有它），但它有坏行时整理会停下，也要说出来。
// 向量是可重算的缓存，末尾没写完只给提醒。
function derivedBad(dir) {
  return DERIVED_OWNERS.filter(({ name }) => KNOWN_FILES[name].category !== 'runtime').map(({ name, valid }) => {
    let text = ''
    try { text = fs.readFileSync(path.join(dir, name), 'utf8') } catch (error) {
      return { name, bad: 0, error: error && error.code === 'ENOENT' ? null : String((error && (error.code || error.message)) || error) }
    }
    const bad = text.split('\n').filter((line) => line.trim()).filter((line) => { try { return !valid(JSON.parse(line)) } catch { return true } }).length
    return { name, bad, error: null }
  })
}

function checkBad(main, dir, inv) {
  const rows = checkRows(main, dir)
  if (rows.badLines) {
    rows.detail += '。停写并另存原文件，核对备份和 SQLite，有完整行就恢复。封存、墓碑和审计须保留现场并核清历史。其他文件仅在确认是未完成的追加后才移除末行残片。'
  }
  const byteFiles = inv.files.filter((f) => f.type === 'file' && KNOWN_FILES[f.name]
    && f.category !== 'runtime' && /[.]jsonl?$/.test(f.name)).map((f) => f.name)
  let problem
  try {
    const files = tellDamage(damagedLines(dir, undefined, { byteFiles }))
    const stored = fs.existsSync(path.join(dir, DB_FILE)) ? damagedRows(dir).length : 0
    if (!files && !stored) return rows
    problem = [files, stored ? DB_FILE + ' 有 ' + stored + ' 行有坏字节' : ''].filter(Boolean).join('；')
      + '。请核对更早的备份。Invalid UTF-8. Check an earlier backup.'
  } catch (error) {
    problem = '无法核对 UTF-8 字节。Could not check UTF-8 bytes (' + (error.code || 'ERROR') + ').'
  }
  return { ...rows, ok: false, detail: (rows.ok ? '' : rows.detail + '；') + problem }
}

function checkRows(main, dir) {
  const files = [...main, ...derivedBad(dir)]
  const broken = files.filter((f) => f.error)
  const bad = files.filter((f) => f.bad > 0)
  if (bad.length) {
    return withCounts(check('坏行', false, bad.map((f) => f.name + ' ' + f.bad + ' 行无法解析或不合格').join('；')), Object.fromEntries(bad.map((f) => [f.name, f.bad])))
  }
  if (broken.length) {
    return check('坏行', false, broken.map((f) => f.name + ' 读不出来（' + f.error + '）').join('；'))
  }
  // 墓碑与审计不在上面 7 个文件里（是阶段 4 新加的），但坏了同样要报出来：
  // 墓碑坏了说不清"哪条撤回过"，审计坏了这份留痕就不完整。
  try {
    const badTombs = tombstones.badLines(dir)
    if (badTombs > 0) return withCounts(check('坏行', false, 'tombstones.jsonl ' + badTombs + ' 行无法解析或不合格'), { 'tombstones.jsonl': badTombs })
  } catch (error) {
    return check('坏行', false, 'tombstones.jsonl 读不出来（' + String((error && (error.code || error.message)) || error) + '）')
  }
  try {
    const badAudit = audit.badLines(dir)
    if (badAudit > 0) return withCounts(check('坏行', false, 'audit.jsonl ' + badAudit + ' 行无法解析或不合格'), { 'audit.jsonl': badAudit })
  } catch (error) {
    return check('坏行', false, 'audit.jsonl 读不出来（' + String((error && (error.code || error.message)) || error) + '）')
  }
  // 想象的抽屉（0.40）单列：它是可有可无的独立抽屉，不进上面那张事件表——
  // 「只有想象、还没写经历」的新库不能因此被判成经历丢了。只报个数，不给内容。
  // 先记下、不立刻返回：抽屉坏了的那次体检，审计链照样要核。
  let drawerProblem = ''
  let drawerCounts = null
  try {
    const badImagined = imagined.badLines(dir)
    if (badImagined > 0) {
      drawerProblem = imagined.internals.FILE + ' ' + badImagined + ' 行认不出来（抽屉在修好之前不读也不写）'
      drawerCounts = { [imagined.internals.FILE]: badImagined }
    }
  } catch (error) {
    drawerProblem = imagined.internals.FILE + ' 读不出来（' + String((error && (error.code || error.message)) || error) + '）'
  }
  const withDrawer = (detail) => (drawerProblem ? drawerProblem + '；' : '') + detail
  // 审计链：坏行看的是能不能解析，这一步看的是上链的行有没有被改过、删过、调换过
  let loose = 0
  let restarts = 0
  try {
    const chain = audit.verifyChain(dir)
    if (!chain.ok) return check('坏行', false, withDrawer('audit.jsonl 第 ' + chain.brokenLine + ' 行审计链断了：' + chain.reason))
    loose = chain.unchainedAfterChain
    restarts = chain.restarts
  } catch (error) {
    return check('坏行', false, withDrawer('audit.jsonl 读不出来（' + String((error && (error.code || error.message)) || error) + '）'))
  }
  // 链开始以后又出现的无封印行：旧版本混写时正常，但后插的伪造行也长这样，链核不了——不判失败，把数摆出来
  const looseNote = loose ? '；audit.jsonl 上链以后有 ' + loose + ' 行没有封印（旧版本写的，或者是后插进来的，链核不了它们）' : ''
  // 另一条链从起点接在后面：导入别的库的备份时正常，每段各自核过——不判失败，把段数摆出来
  const restartNote = restarts ? '；audit.jsonl 里有 ' + restarts + ' 处另起了一条链（导入过别的库的备份时会这样，每段各自完整）' : ''
  if (drawerProblem) return withCounts(check('坏行', false, drawerProblem + looseNote + restartNote), drawerCounts)
  return check('坏行', true, '没有坏行（' + files.filter((f) => f.exists).length + ' 个文件读完了）' + looseNote + restartNote)
}

// 封存事件一致性：每条封存都要指向一条真的存在的经历；同一个 id 的动作必须交替
// （先 seal 再 unseal，再 seal……）。连续两条同样的动作、或者没封就先解封，
// 说明日志被手改过或写路径出过问题——这种"重复对不上"要报出来，不能当成正常。
function checkSeal(dir, files) {
  const sealFile = files.find((f) => f.name === 'seal-events.jsonl')
  if (!sealFile || sealFile.error) return check('封存一致性', false, 'seal-events.jsonl 读不出来，无法核对封存状态')
  const rows = sealFile.rows || []

  // 墓碑（阶段 4）：撤回过的 id 也算"指向一条存在的经历"，否则每撤回一条封存过的经历，
  // 体检就会永远亮红灯。同时反着核对一遍：已撤回的 id 不许又出现在经历文件里（撤回没生效或被恢复）。
  let tombs
  try {
    tombs = tombstones.readAll(dir)
  } catch (error) {
    return check('封存一致性', false, 'tombstones.jsonl 读不出来，无法核对撤回记录：' + String((error && (error.code || error.message)) || error))
  }
  if (tombs.bad) return check('封存一致性', false, 'tombstones.jsonl ' + tombs.bad + ' 行无法解析或不合格')
  const withdrawn = new Set()
  for (const r of tombs.rows) {
    withdrawn.add(r.id)
    // 阶段 4 复审后加的字段：按旧 id 撤回时，封存事件挂在当前 id 上，墓碑的 ids 里也记着它
    if (Array.isArray(r.ids)) for (const id of r.ids) withdrawn.add(id)
  }
  const tombNote = withdrawn.size ? '；' + withdrawn.size + ' 条经历已整条撤回（墓碑在）' : ''

  // 经历一条都读不出来时不能当成"封存全指向不存在"：那是两件事，先报读失败。
  // allowCorrupt / allowSealCorrupt：坏行已由「坏行」那一项负责报，这里只核对指向。
  let records
  try {
    records = loadAll(dir, { allowCorrupt: true, allowSealCorrupt: true, includeSealed: true, reason: 'doctor:seal-targets' })
  } catch (error) {
    return check('封存一致性', false, '经历读不出来，无法核对封存事件指向：' + String((error && (error.code || error.message)) || error))
  }
  void records
  // 代码审1-应改10：指向和顺序都按统一身份表核，不再只看单键。
  // known（指向在不在）：当前 id 和所有原始旧 id（强、弱、死都算——封存日志里本来就可能挂在它们上面）；
  // 「又出现」只看当前 id 和强旧 id：死的、弱的旧 id 本来就会留在别的行上。
  let table
  try {
    table = readIdentityTable(dir, { skipBad: true })
  } catch (error) {
    return check('封存一致性', false, '经历读不出来，无法核对封存事件指向：' + String((error && (error.code || error.message)) || error))
  }
  const known = new Set()
  const ownKeys = new Set()
  for (const identity of table.identities) {
    known.add(identity.cur)
    ownKeys.add(identity.cur)
    for (const key of identity.raws) known.add(key)
    for (const key of identity.S) ownKeys.add(key)
  }
  // 共用旧 id（阶段 4 复审）：擦掉共用旧 id 里的一条后，旧后记可能归到剩下那条名下。
  // 旧数据里没有区分手段，这里只提示，不算失败。
  const sharedLegacy = tombs.rows.flatMap((r) => (Array.isArray(r.ambiguousIds) ? r.ambiguousIds : [])).filter((id) => known.has(id))
  const resurrected = [...withdrawn].filter((id) => ownKeys.has(id))
  if (resurrected.length) {
    return check('封存一致性', false, resurrected.length + ' 个已撤回的 id 又出现在经历文件里（撤回没生效或被恢复）：' + resurrected.slice(0, 3).join('、'))
  }

  if (!rows.length) {
    return check('封存一致性', true, (withdrawn.size ? '没有封存事件' + tombNote : '没有封存事件（没有经历被封存过）') + (sharedLegacy.length ? '；' + sharedLegacy.length + ' 个共用旧 id 仍有别的记录在用，旧后记可能归错人（见文档）' : ''))
  }
  for (const id of withdrawn) known.add(id)

  // 判断不了的不报「没封先解」：撤回过的、墓碑涉及的键，弱旧 id（说不准是谁的），retired 的身份
  const strongOwner = new Map()
  for (const identity of table.identities) for (const key of identity.S) if (key !== identity.cur) strongOwner.set(key, identity)
  const undecidable = (id) => {
    if (table.TK.has(id) || withdrawn.has(id) || table.W_all.has(id)) return true
    const identity = table.byCur.get(id) || strongOwner.get(id)
    return Boolean(identity && identity.retired)
  }
  const orphan = []
  const repeated = []
  const earlyUnseal = []
  const lastAction = new Map()
  for (const row of rows) {
    const id = String(row.id)
    if (!known.has(id) && !orphan.includes(id)) orphan.push(id)
    const prev = lastAction.get(id)
    if (prev === undefined) {
      if (row.action === 'unseal' && !undecidable(id)) {
        // 按身份判断（代码审2-应改6）：这条经历的任何键（当前 id、强旧 id、弱旧 id）上先有过动作，或者行内带着旧式封存，
        // 就是在解开别处的封存（M11：seal(F) 之后 unseal(A)），不是「没封就先解封」。
        const identity = table.byCur.get(id) || strongOwner.get(id)
        const earlier = identity
          ? (identity.inline || [...identity.S, ...identity.W].some((key) => key !== id && lastAction.has(key)))
          : false
        if (!earlier) earlyUnseal.push(id)
      }
    } else if (prev === row.action) {
      if (!repeated.includes(id)) repeated.push(id)
    }
    lastAction.set(id, row.action)
  }

  const seals = rows.filter((r) => r.action === 'seal').length
  const problems = []
  if (orphan.length) problems.push(orphan.length + ' 个 id 指向不存在的经历（' + orphan.slice(0, 3).join('、') + '）')
  if (repeated.length) problems.push(repeated.length + ' 个 id 连续写了两条同样的动作（' + repeated.slice(0, 3).join('、') + '）')
  if (earlyUnseal.length) problems.push(earlyUnseal.length + ' 个 id 没封就先解封（' + earlyUnseal.slice(0, 3).join('、') + '）')
  if (problems.length) return check('封存一致性', false, problems.join('；'))
  return check('封存一致性', true, '封存 ' + seals + ' 条 / 解封 ' + (rows.length - seals) + ' 条，指向的经历都在，动作顺序正常' + tombNote)
}

// 身份诊断：只报条数——经历坏行、坏墓碑、retired 的身份。
// 「升级前后可见性变化」那一块（旧规则重放对比）已按 brief-fix2-conservative 第 11 条删掉：
// 旧版认领规则重建不准，报出来的数反而误导（代码审2-应改6）。
function checkIdentityUpgrade(dir) {
  try {
    const table = readIdentityTable(dir, { skipBad: true })
    return check('身份与升级诊断', true, '经历坏行 ' + table.badRows + ' / 坏墓碑 ' + table.badTombstones + ' / retired ' + table.identities.filter((i) => i.retired).length)
  } catch (error) {
    return check('身份与升级诊断', false, String(error?.code || error?.message || error))
  }
}

// 为什么某个码会失败：直接说清要做什么，别只丢一个错误码
const SQLITE_REASONS = {
  STORAGE_STALE: 'Stop writers, then run then-later resign-storage <memory-dir> --write to re-sign matching data (in a repository checkout: node tools/resign-storage.mjs). If it refuses, save and compare the database before rebuilding.（文件身份或内容已变。先停掉写入，再跑 then-later resign-storage <记忆目录> --write，逐行一致才重签；在仓库里是 node tools/resign-storage.mjs。若拒签，先保留库并导出核对，不要直接重新迁移。）',
  STORAGE_INCOMPLETE: '库缺表（多半是早期只搬了记录的库）；移走它重新迁移',
  STORAGE_NOT_MIGRATED: '还没迁移到 SQLite，但有 JSONL 数据；先跑 tools/migrate-storage.mjs，或继续用 file 后端',
  SQLITE_UNAVAILABLE: '这台机器的 Node 拿不到内置 node:sqlite（需要 >= 22.5），库打不开',
  STORAGE_UNREADABLE: '库本身读不出来（权限、坏盘或文件不是数据库）'
}

// 迁移状态：没有库不算错（file 后端本来就正常）；有库就必须读得通、而且和 JSONL 对得上。
function checkStorage(dir, files) {
  const dbPath = path.join(dir, DB_FILE)
  let hasDb = false
  try { hasDb = fs.existsSync(dbPath) } catch { hasDb = false }
  if (!hasDb) {
    const data = files.filter((f) => f.exists && f.lines > 0).length
    return check('迁移状态', true, data
      ? '没有 ' + DB_FILE + '（还没迁移，用 file 后端就行；目录里已有 JSONL 数据：' + data + ' 个文件非空）'
      : '没有 ' + DB_FILE + '，目录里也还没有数据（全新目录）')
  }
  try {
    const rows = loadAll(dir, { backend: 'sqlite', allowCorrupt: true, allowSealCorrupt: true, includeSealed: true, reason: 'doctor:migration-count' })
    // 光"能读"不算对得上：字节数可能碰巧相等（擦除把文件删小到迁移时的尺寸）。条数也要比。
    let fileRows = null
    try { fileRows = loadAll(dir, { allowCorrupt: true, allowSealCorrupt: true, includeSealed: true, reason: 'doctor:migration-count' }) } catch { fileRows = null }
    if (fileRows !== null && fileRows.length !== rows.length) {
      return check('迁移状态', false, DB_FILE + ' 可读，但条数和 JSONL 对不上：JSONL ' + fileRows.length + ' 条 / sqlite ' + rows.length + ' 条（先保留库并导出核对，不要直接重新迁移。Save and compare the database before rebuilding.）')
    }
    return check('迁移状态', true, DB_FILE + ' 可读：按 sqlite 读到经历 ' + rows.length + ' 条，和目录里的 JSONL 对得上')
  } catch (error) {
    const code = String((error && error.code) || 'ERROR')
    const why = SQLITE_REASONS[code] || String((error && error.message) || error)
    return check('迁移状态', false, DB_FILE + ' 读不了（' + code + '）：' + why)
  }
}

// 文件分类：每个文件属于哪一类（见 inventory.js）。只是摆出来给人看，认不出的文件不算失败、也不碰它；
// 只有目录读不出来时才失败（和别的检查项同一个口径）。
function checkInventory(inv) {
  if (!inv.ok) return check('文件分类', false, '数据目录读不出来，没法分类（' + inv.error + '）')
  if (!inv.files.length) return check('文件分类', true, '目录是空的')
  const size = (t) => {
    if (!t.unmeasured) return formatBytes(t.bytes)
    if (t.unmeasured === t.count) return '大小未知'
    return '至少 ' + formatBytes(t.bytes) + '，另有 ' + t.unmeasured + ' 个大小未知'
  }
  const parts = CATEGORIES.map((c) => CATEGORY_LABELS[c] + ' ' + inv.totals[c].count + ' 个' + (inv.totals[c].count ? '（' + size(inv.totals[c]) + '）' : ''))
  // 取样时点：在「迁移状态」用 SQLite 打开库之前，所以这里可能还列着随后被 SQLite 合并掉的 -wal
  let detail = '体检开始时（SQLite 检查之前）的目录：' + parts.join(' · ')
  if (inv.unknown.length) {
    detail += '；认不出 ' + inv.unknown.length + ' 个（' + size(inv.totals.unknown) + '）：' + inv.unknown.slice(0, 5).join('、') + (inv.unknown.length > 5 ? ' 等，全部见下面的明细' : '') + '（这个版本判断不了它们从哪来，没动它们；删之前先核实）'
    if (inv.unknown.includes('manifest.json')) detail += '；manifest.json 是备份包里的清单，这个目录可能是一个备份包，不是记忆目录'
  }
  // 链接全列出来：每一个都要另外备份，少列一个就可能漏备
  if (inv.links.length) detail += '；' + inv.links.length + ' 个是符号链接（' + inv.links.join('、') + '）：then-later backup 不会把链接指向的内容打进备份包，要另外备份'
  return check('文件分类', true, detail)
}

// 0.41：想象抽屉的文件太大时提一句。只看文件大小（不打开、不数条数、不给内容），不判失败：
// 抽屉本身没坏，多半是有循环或脚本在往里写。是链接、是目录这类问题由「坏行」那一项报，这里不重复。
function drawerNotices(dir) {
  let bytes = 0
  try { bytes = imagined.drawerBytes(dir) } catch { return [] }
  if (bytes <= imagined.LIMITS.warnBytes) return []
  return [imagined.internals.FILE + ' 已经 ' + formatBytes(bytes) + '（' + bytes + ' 字节），超过提醒线 ' + formatBytes(imagined.LIMITS.warnBytes) + '：正常写很多年也到不了这么大，多半有循环或脚本在往里写。先查是谁在写，再看 docs/pitfalls.md「想象抽屉太大」']
}

// 重签前的库副本、迁移回滚挪开的旧文件：库不读它们，里面却有完整正文，撤回也碰不到。不判失败、不替人删，只点名。
function leftoverNotices(inv) {
  const names = inv.files.filter((f) => isLeftoverCopy(f.name, f.type)).map((f) => f.name)
  if (!names.length) return []
  if (names.some(name => name.startsWith('.memory.sqlite.migrating-'))) {
    return ['旧副本或迁移临时库可能仍有撤回过的原文（' + names.join('、') + '）。停写，确认迁移已经停止、数据齐全后再手动清理。（Old copies or migration files may contain withdrawn text. Stop writers and confirm migration has stopped and all data is accounted for before removing them.）']
  }
  return ['目录里有 ' + names.length + ' 个旧副本（' + names.join('、') + '）：库不再读，里面却有完整正文，撤回经历时碰不到它们。确认现在的数据没问题、里面也没有要补回来的，再手动删掉']
}

// 向量可能有几十兆，只看末字节。没有换行并不能证明内容损坏。
function vectorNotices(dir, inv) {
  const name = VECTORS_FILE
  const file = inv.files.find(f => f.name === name && f.type === 'file')
  if (!file?.bytes) return []
  try {
    const fd = fs.openSync(path.join(dir, name), 'r')
    try {
      const last = Buffer.alloc(1)
      if (fs.readSync(fd, last, 0, 1, file.bytes - 1) && last[0] !== 10) {
        return [name + ' 末尾缺少换行，可能写入中断。下次补算向量会重新核对，不用手改。']
      }
    } finally { fs.closeSync(fd) }
  } catch { return [name + ' 读不出来，请检查文件权限后再补算向量。'] }
  return []
}

/** 跑一遍体检：返回 { version, dir, at, ok, checks, inventory }。不改数据（SQLite 自己的合并见文件开头）。 */
export function runDoctor(dir) {
  const target = path.resolve(String(dir || ''))
  const files = scan(target)
  const dirCheck = checkDir(target)
  const inv = inventory(target)
  const orphaned = eventsWithoutRecords(target)
  const checks = [
    dirCheck,
    // 目录本身读不出来（路径写错、盘没挂上）时，"文件都不在"不是全新目录，是没法判断
    checkFiles(files, dirCheck.ok, orphaned),
    checkLines(files, dirCheck.ok, orphaned),
    checkBad(files, target, inv),
    checkSeal(target, files),
    checkIdentityUpgrade(target),
    checkStorage(target, files),
    checkInventory(inv)
  ]
  // 提醒不算没通过，不进任何一项的 detail：程序看 notices，人读版在结尾打「提醒：」
  const notices = [...drawerNotices(target), ...leftoverNotices(inv), ...vectorNotices(target, inv)]
  return {
    version: VERSION,
    dir: target,
    at: new Date().toISOString(),
    ok: checks.every((c) => c.ok),
    checks,
    notices,
    inventory: { files: inv.files, unknown: inv.unknown, links: inv.links, totals: inv.totals }
  }
}

/** 人读版本：一行一项，带 ✓ / ✗ 和中文说明。 */
export function renderReport(report) {
  const lines = ['体检：' + report.dir]
  for (const c of report.checks) {
    lines.push((c.ok ? '✓ ' : '✗ ') + c.name + '：' + c.detail)
    // 文件分类那一项下面逐个列出来：哪一类、多大
    if (c.name === '文件分类' && report.inventory && Array.isArray(report.inventory.files)) {
      for (const cat of [...CATEGORIES, 'unknown']) {
        const here = report.inventory.files.filter((f) => f.category === cat)
        if (!here.length) continue
        lines.push('    ' + CATEGORY_LABELS[cat] + '：' + here.map((f) => f.name + (f.type === 'dir' ? '/' : '') + (f.type === 'link' ? '（链接）' : '') + ' ' + (typeof f.bytes === 'number' ? formatBytes(f.bytes) : '大小未知')).join('、'))
      }
    }
  }
  const failed = report.checks.filter((c) => !c.ok).length
  lines.push('')
  for (const n of report.notices || []) lines.push('提醒：' + n)
  lines.push(report.ok
    ? '共 ' + report.checks.length + ' 项，全部通过。'
    : '共 ' + report.checks.length + ' 项，' + failed + ' 项没通过（看上面带 ✗ 的那几行）。')
  return lines.join('\n')
}

function parseArgs(argv) {
  const opts = { dir: '', json: false }
  const positional = []
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i]
    if (arg === '--json') opts.json = true
    else if (arg === '--data') { opts.dir = argv[i + 1] || ''; i += 1 }
    else if (arg.startsWith('--data=')) opts.dir = arg.slice('--data='.length)
    else if (arg === '--help' || arg === '-h') opts.help = true
    else if (arg.startsWith('--')) throw new Error('未知参数：' + arg)
    else positional.push(arg)
  }
  if (!opts.dir && !opts.help) opts.dir = positional[0] || envDataDir() || process.cwd()
  return opts
}

const USAGE = '用法：node tools/doctor.mjs <memory-dir> [--json]\n'
  + '       node tools/doctor.mjs --data=<memory-dir> [--json]\n'
  + '       THEN_LATER_DATA_DIR=<memory-dir> node tools/doctor.mjs --json'

function run(argv, usage) {
  let opts
  try {
    opts = parseArgs(argv)
  } catch (error) {
    console.error(String(error && error.message ? error.message : error))
    console.error(usage)
    return 2
  }
  if (opts.help) {
    console.log(usage)
    return 0
  }
  if (!opts.dir) {
    console.error(usage)
    return 2
  }
  const report = runDoctor(opts.dir)
  if (opts.json) console.log(JSON.stringify(report, null, 2))
  else console.log(renderReport(report))
  return report.ok ? 0 : 1
}

/**
 * 命令行入口：解析参数、打印、设置 process.exitCode（同时把退出码返回）。
 * 退出码：全部通过 0，任一项失败 1，用法错误 2。
 * opts.usage 只换掉用法说明那几行（统一入口 then-later doctor 用）；不传就是 tools/doctor.mjs 那一份，逐字不变。
 */
export function main(argv, { usage = USAGE } = {}) {
  const code = run(argv, usage)
  process.exitCode = code
  return code
}
