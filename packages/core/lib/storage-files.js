// 记忆目录里的文件名规则：每个名字属于哪一类（记忆本身 / 记录 / 设置 / 运行中的临时文件），
// 以及备份时该跳过哪些。体检的盘点（ops/inventory.js）和备份（archive.js）用同一套，口径才一致。
//
// 按「丢了会怎样」分类，每一行都对过写它和读它的代码。运行时文件只认库真会产生的名字和形状
// （已知文件名 + .lock 的目录、已知文件名 + .tmp-<pid>-<后缀> 的文件……），拿不准的一律算认不出：
// 宁可让人多看一眼，也不能把用户自己放的东西说成可以删、或者在备份时漏掉。
// 只看名字和形状，不碰磁盘。

export const CATEGORIES = Object.freeze(['memory', 'record', 'settings', 'runtime'])

export const CATEGORY_LABELS = Object.freeze({
  memory: '记忆本身',
  record: '记录',
  settings: '设置',
  runtime: '运行中的临时文件',
  unknown: '认不出'
})

// 文件名 → 类别与一句话说明（说明给文档和 --json 的读者看，不进人读那一行）
export const KNOWN_FILES = Object.freeze({
  'self-experience.jsonl': { category: 'memory', what: '经历：当时写下的那一条' },
  'later-events.jsonl': { category: 'memory', what: '后记：后来的想法和感觉' },
  'seal-events.jsonl': { category: 'memory', what: '封存与解封' },
  'unfinished-events.jsonl': { category: 'memory', what: '没弄完的事后来怎么样了' },
  'link-events.jsonl': { category: 'memory', what: '后来连在一起的两件事' },
  'chapter-events.jsonl': { category: 'memory', what: '给一段日子起的名字' },
  'tombstones.jsonl': { category: 'memory', what: '整条撤回的记录：id、时间、理由、谁要求的、哈希，没有正文' },
  'autobiography.jsonl': { category: 'memory', what: '日记（宿主写，库只读）' },
  'unsaid-events.jsonl': { category: 'memory', what: '没说出口的抽屉' },
  'imagined-events.jsonl': { category: 'memory', what: '想象的抽屉（0.40 起；写入用整库写锁，没有自己的 .lock）' },
  'notes-to-tomorrow.jsonl': { category: 'memory', what: '留给明天的话' },
  'fact-cards.jsonl': { category: 'memory', what: '事实卡' },
  'fact-events.jsonl': { category: 'memory', what: '事实键（可被取代的事实）' },
  'memory.sqlite': { category: 'memory', what: 'sqlite 后端的主存储（记录 + 六类事件）' },
  'memory.sqlite-wal': { category: 'memory', what: 'memory.sqlite 的预写日志：还没合并进主文件的已提交写入只在这里' },
  'memory.sqlite-journal': { category: 'memory', what: 'memory.sqlite 的回滚日志：事务中断时靠它把库恢复原样' },
  'memory.sqlite-shm': { category: 'runtime', what: 'memory.sqlite 预写日志的共享索引，可以重建；库开着时别删' },
  'recall-events.jsonl': { category: 'record', what: '想起记录：哪天、因为什么查询、在哪个会话想起了哪一条' },
  'audit.jsonl': { category: 'record', what: '审计：谁在什么时候读过、召回过、撤回过哪几条；库自己写的行不含正文，宿主写进 note 的另说' },
  'self-actions.jsonl': { category: 'record', what: '自主行动日志：做过什么、谁发起的' },
  'consolidate-events.jsonl': { category: 'record', what: '夜间整理的建议：抄着后记和原话的片段，库不读它' },
  'later-events-migration-receipt.json': { category: 'record', what: '后记迁移回执：再跑迁移时靠它避免重复，里面是 id 和指纹；0.46.0 和更早写的有迁移过的后记原文' },
  'self-settings.json': { category: 'settings', what: '角色自己的设置' },
  'prompt-overlay': { category: 'settings', what: '提示词追加段和它的历史版本（目录）', dir: true },
  'waking-flags.json': { category: 'runtime', what: '各会话今天的醒来块给过没有' },
  'meaning-vectors.v1.jsonl': { category: 'runtime', what: '按意思找要用的向量（0.48 起）：从没封存的经历算出来的，没有原文；删了能重算，不进备份' },
  'imagined-index.json': { category: 'runtime', what: '想象抽屉的索引（0.41 起）：每条的位置和状态，没有正文；抽屉大了才有，删了下次自动重建；照旧进备份。第一行以 {"about":"Index of imagined-events.jsonl 开头的才是库写的，别的是你自己的文件' }
})

// 下面每一条都对着真写它的那一行代码，名字的格式照生成它的代码一个字一个字地对（不是「像就算」）：
// 用户自己起的 self-settings.json.tmp-42-keep-my-copy 这种名字不能被说成可以删，也不能在备份时被跳过。
// 点号一律写成 [.]：不靠反斜杠转义（经过某些工具时反斜杠会被吃掉，正则悄悄变宽）。

// 锁是目录（file-lock.js：mkdir 抢锁，里面写 owner.json）。谁会被加锁——逐个对过 withFileLock(<文件>.lock) 的调用：
//   later / seal / recall / unfinished（各自模块）、link / chapter / unsaid / tombstones / fact-events（event-log.js 的 createLog）、
//   fact-events（fact-key.js）、audit、fact-cards（fact-store.js）、self-actions、self-settings、consolidate-events（tools/nightly-consolidate.mjs），
//   以及 storage/file-backend.js 给六类事件文件加的同名锁；外加整库写锁（file-lock.js WRITE_LOCK）和擦除锁（erase.js）。
// 经历主文件 self-experience.jsonl 本身没有「<文件>.lock」：写经历拿的是整库写锁 .write.lock。
const LOCKED_FILES = ['later-events.jsonl', 'seal-events.jsonl', 'recall-events.jsonl',
  'unfinished-events.jsonl', 'link-events.jsonl', 'chapter-events.jsonl', 'unsaid-events.jsonl', 'tombstones.jsonl',
  'audit.jsonl', 'fact-events.jsonl', 'fact-cards.jsonl', 'self-actions.jsonl', 'self-settings.json', 'consolidate-events.jsonl']
const LOCK_NAMES = new Set([...LOCKED_FILES.map((n) => n + '.lock'), '.write.lock', 'erase.lock'])
// crypto.randomUUID() 生成的是第 4 版 UUID：第三段以 4 开头，第四段以 8、9、a、b 开头
const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}'
// 进程号是不带前导零的十进制数
const PID = '[1-9][0-9]*'
// 过期锁改名：lockPath + '.stale-' + pid + '-' + randomUUID()（file-lock.js）
const STALE = new RegExp('^(.+)[.]stale-' + PID + '-' + UUID + '$')
// 原子写的临时文件：target + '.tmp-' + pid + '-' + randomUUID()（file-lock.js writeFileAtomic；erase、fact-store、想象抽屉的索引、refresh-vectors、tools/migrate-later-events.mjs 写回执用它）
const TMP_UUID = new RegExp('^(.+)[.]tmp-' + PID + '-' + UUID + '$')
const TMP_UUID_FILES = new Set(['self-experience.jsonl', 'later-events.jsonl', 'recall-events.jsonl', 'unfinished-events.jsonl',
  'link-events.jsonl', 'seal-events.jsonl', 'tombstones.jsonl', 'fact-events.jsonl', 'fact-cards.jsonl',
  'consolidate-events.jsonl', 'meaning-vectors.v1.jsonl', 'imagined-index.json', 'later-events-migration-receipt.json'])
// 另一种临时文件：file + '.tmp-' + pid + '-' + Math.random().toString(36).slice(2, 8)，后缀 0 到 6 个小写字母数字
// （self-settings.js；tools/migrate-later-events.mjs、tools/migrate-recall-events.mjs 改这几个文件时）
const TMP_B36 = new RegExp('^(.+)[.]tmp-' + PID + '-[0-9a-z]{0,6}$')
const TMP_B36_FILES = new Set(['self-settings.json', 'self-experience.jsonl', 'later-events.jsonl', 'recall-events.jsonl'])
// SQLite 迁移的临时库：'.memory.sqlite.migrating-' + pid + '-' + Date.now().toString(36) + 0 到 6 位随机（tools/migrate-storage.mjs），连同它的旁文件
const MIGRATING = new RegExp('^[.]memory[.]sqlite[.]migrating-' + PID + '-[0-9a-z]{8,14}(?:-wal|-shm|-journal)?$')
// 迁移回滚挪开的经历文件和事件文件：file + '.rolled-back-' + ISO 时间去掉 : 和 . 截到毫秒（tools/lib/migration-backup.mjs）
const ROLLED_BACK = /^(self-experience[.]jsonl|later-events[.]jsonl|recall-events[.]jsonl)[.]rolled-back-[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}$/

// 重签前的库副本：'.memory.sqlite.resign-backup-' + ISO 时间去掉 : 和 . + '-' + pid（ops/resign-storage.js）。
// 重签成功会自己删掉；没做成时、以及 0.45.1 以前的每一次重签都会留下
const TOOL_STAMP = '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}Z-' + PID
const RESIGN_BACKUP = new RegExp('^[.]memory[.]sqlite[.]resign-backup-' + TOOL_STAMP + '$')
// 补写封存日志前的旧日志：'seal-events.jsonl.backup-' + 同样的时间和 pid（tools/lib/seal-maintenance.mjs）
const SEAL_BACKUP = new RegExp('^seal-events[.]jsonl[.]backup-' + TOOL_STAMP + '$')

/**
 * 库不再读、里面却有完整正文的旧副本：重签前的库副本、迁移回滚挪开的文件。
 * 撤回只改现役的文件，碰不到它们，所以撤回的回执和体检按这个判断点名。
 */
export function isLeftoverCopy(name, type) {
  const n = String(name || '')
  // 提交后、改名前断电，临时库也可能已经有全部原文。共享索引不存数据页。
  return type === 'file' && (RESIGN_BACKUP.test(n) || ROLLED_BACK.test(n) || (MIGRATING.test(n) && !n.endsWith('-shm')))
}

// 名字 + 形状 → { category, what }；type 为 null 时只看名字（给文档和测试用）
function match(n, type) {
  const is = (want) => type === null || type === want
  if (Object.hasOwn(KNOWN_FILES, n)) {
    const { category, what, dir } = KNOWN_FILES[n]
    return is(dir ? 'dir' : 'file') ? { category, what } : null
  }
  if (LOCK_NAMES.has(n)) return is('dir') ? { category: 'runtime', what: '写锁' } : null
  const stale = STALE.exec(n)
  if (stale && LOCK_NAMES.has(stale[1])) return is('dir') ? { category: 'runtime', what: '正在清理的过期锁' } : null
  const tmpU = TMP_UUID.exec(n)
  if (tmpU && TMP_UUID_FILES.has(tmpU[1])) return is('file') ? { category: 'runtime', what: '写到一半的临时文件（正式文件不受影响）' } : null
  const tmpB = TMP_B36.exec(n)
  if (tmpB && TMP_B36_FILES.has(tmpB[1])) return is('file') ? { category: 'runtime', what: '写到一半的临时文件（正式文件不受影响）' } : null
  if (MIGRATING.test(n)) return is('file') ? { category: 'runtime', what: '没做完的 SQLite 迁移留下的半成品' } : null
  const rolled = ROLLED_BACK.exec(n)
  if (rolled) {
    const what = rolled[1] === 'self-experience.jsonl'
      ? '迁移回滚时挪开的经历文件：库不再读它，里面有完整正文，撤回管不到；迁移以后写的可能只在这里'
      : '迁移回滚时挪开的事件文件：库不再读它，但里面是完整的事件行'
    return is('file') ? { category: 'record', what } : null
  }
  if (RESIGN_BACKUP.test(n)) return is('file') ? { category: 'record', what: '重签前的整份库副本：库不再读它，里面有完整正文，撤回管不到；确认库没问题以后手动删' } : null
  if (SEAL_BACKUP.test(n)) return is('file') ? { category: 'record', what: '补写封存日志之前的旧日志：id、动作和封存理由，没有经历正文' } : null
  return null
}

/** 一个名字属于哪一类：{ category, what }；认不出返回 null。只看名字，不碰磁盘 */
export function classifyName(name) {
  return match(String(name || ''), null)
}

/**
 * 名字和形状都对上才认（type：file / dir / link）。
 * 符号链接：只有要备份的那几类固定名字（记忆本身、记录、设置）按名字认，由调用方另外提醒「备份不会打包链接指向的内容」；
 * 叫锁名、临时文件名的链接不认（库不会造这种链接，不能因此说它可以删）。
 */
export function classifyEntry(name, type) {
  const n = String(name || '')
  if (type !== 'link') return match(n, type)
  // 链接只认固定名字（KNOWN_FILES 里要备份的那些）；动态名字（回滚文件、锁、临时文件）的链接库不会造，算认不出
  if (!Object.hasOwn(KNOWN_FILES, n)) return null
  const hit = match(n, null)
  return hit && hit.category !== 'runtime' ? hit : null
}

// 备份时跳过哪些：只跳过库自己产生、丢了不丢数据的运行时文件。
// waking-flags.json 虽然归运行时，照旧打进包（很小；恢复后当天的醒来块不会重复出现）。
// imagined-index.json 也照旧打进包：这个名字 0.41 才归库，旧库里可能有用户自己放的同名文件，不能因为升级就不备份它。
// memory.sqlite-shm 跳过：它是可以重建的共享索引。认不出的条目一律打包，不替用户决定。
const BACKUP_KEEP_RUNTIME = new Set(['waking-flags.json', 'imagined-index.json'])

/** 记忆目录第一层的一个条目，备份时要不要跳过（type：file / dir / link） */
export function skipInBackup(name, type) {
  if (type === 'link') return false
  const hit = classifyEntry(name, type)
  return Boolean(hit && hit.category === 'runtime' && !BACKUP_KEEP_RUNTIME.has(String(name)))
}

// 子目录里库自己产生的锁和临时文件，按**完整的相对路径**认（不是按名字）：只有 self-prompt.js 会在子目录里写，
//   · 锁：prompt-overlay/.lock（目录；过期改名成 prompt-overlay/.lock.stale-<pid>-<UUID>）
//   · 临时文件：prompt-overlay/prompt-overlay.md.tmp-<pid>-<后缀>、prompt-overlay/versions/<快照名>.md.tmp-<pid>-<后缀>，
//     后缀是 Math.random().toString(36).slice(2, 8)；快照名是 ISO 时间去掉 : 和 . 截到毫秒，重名时再加 -<序号>。
// 别的路径（包括 prompt-overlay 里你自己建的子目录、你自己起的名字）一律不跳过。
const B36 = '[0-9a-z]{0,6}'
const SNAPSHOT = '[0-9]{4}-[0-9]{2}-[0-9]{2}T[0-9]{2}-[0-9]{2}-[0-9]{2}-[0-9]{3}(?:-[0-9]+)?[.]md'
const NESTED_RULES = [
  { type: 'dir', re: /^prompt-overlay[/][.]lock$/ },
  { type: 'dir', re: new RegExp('^prompt-overlay[/][.]lock[.]stale-' + PID + '-' + UUID + '$') },
  { type: 'file', re: new RegExp('^prompt-overlay[/]prompt-overlay[.]md[.]tmp-' + PID + '-' + B36 + '$') },
  { type: 'file', re: new RegExp('^prompt-overlay[/]versions[/]' + SNAPSHOT + '[.]tmp-' + PID + '-' + B36 + '$') }
]

/** 子目录里的一个条目（relPath 是相对记忆目录、用 / 分隔的路径），备份时要不要跳过 */
export function skipNestedInBackup(relPath, type) {
  const p = String(relPath || '')
  return NESTED_RULES.some((r) => r.type === type && r.re.test(p))
}
