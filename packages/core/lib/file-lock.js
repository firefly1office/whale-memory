// 跨进程文件锁：mkdir 独占 + 忙等重试；Windows 上并发 mkdir/rm 会短暂 EPERM/ENOENT，按“忙”处理
//
// 抢锁规则（2026-11 修）：
// - 锁目录里写 owner.json（pid + hostname + token + 心跳时间），抢锁时先看持有者是否还活着。
// - 同一台机器：用 pid 存活校验（process.kill(pid, 0)）。持有者还活着就绝不抢，哪怕锁很旧。
// - 别的机器/认不出持有者：用心跳判断；心跳过期才回收。心跳只在拿到锁时写一次，
//   所以跨机共享目录上的长任务仍可能被误判——跨机写入应在更高层串行化。
// - 回收者要互斥并重核身份：只靠 rename，迟到的竞争者可能搬走下一把锁。
// - 释放时核对 token，只删自己的锁，不误删别人刚抢到的锁。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'
import { interruption, conflictMessage } from './import-state.js'

const BUSY = new Set(['EEXIST', 'EPERM', 'ENOENT', 'EBUSY', 'EACCES'])
const OWNER_FILE = 'owner.json'
const DEFAULT_TIMEOUT_MS = 3000
const DEFAULT_STALE_MS = 10000
const DEFAULT_POLL_MS = 20
// 等锁超时抛出的消息原文。有些库函数把异常吞成 { ok:false, error: <消息> }，上层只剩这句话可比，
// 所以把它和判定函数一起导出，别处不要再抄一遍字符串。
export const LOCKED_MESSAGE = 'The file is locked by another process; try again shortly.（文件被另一个进程锁着，稍后再试。）'

/** 这是不是「等锁超时」：给 Error（看 code 或消息），或者库吞成 {ok:false} 之后剩下的那句消息字符串。 */
export function isLockTimeout(value) {
  if (value && typeof value === 'object' && value.code === 'LOCK_TIMEOUT') return true
  const message = typeof value === 'string' ? value : value && typeof value.message === 'string' ? value.message : ''
  return message === LOCKED_MESSAGE
}

// N3：目录级写锁。同一个记忆目录里的所有"读-算-写"（记录、后记、封存、想起、撤回）共用这一把：
// 单写者假设（"不会有别人同时写"）到这里结束。锁里只做本地文件/库操作，不联网、不做长任务。
// 默认等 30 秒、每 5ms 探一次：写入本身很短，真等这么久只有一种可能——有人拿着锁卡住了（那就报错）。
export const WRITE_LOCK = '.write.lock'
export function outerWriteLockPath(dir) {
  const base = path.resolve(String(dir))
  return path.join(path.dirname(base), '.' + path.basename(base) + '.write.lock')
}

// 本进程正在 withWriteLock 里的目录（同步调用栈里的重入用）。锁里的代码都是同步的，同一进程里不会交错。
// 只认 withWriteLock 自己拿的锁：别人用 withOuterWriteLock 拿着外锁（比如导入）时，业务写照样要等。
const heldWrite = new Set()
// 这个进程此刻拿着的锁，按令牌记：导出时要分清外锁是自己拿着的，还是别的写者。
const heldTokens = new Set()
/** 别的写者还在写吗。只看不抢，也不留东西；持有者已经死了、锁还留着，不算在写。 */
function otherWriterActive(dir) {
  const lock = outerWriteLockPath(dir)
  const stats = fs.statSync(lock, { throwIfNoEntry: false })
  if (!stats) return false
  const owner = readOwner(lock)
  return !heldTokens.has(owner?.token) && !isStale(owner, stats, DEFAULT_STALE_MS)
}

/** 换目录时也稳定的兄弟锁。导入全程持有；业务写在外锁里再拿目录内旧锁。 */
export function withOuterWriteLock(dir, fn, { timeoutMs = writeLockTimeoutMs, pollMs = 5, ...rest } = {}) {
  return withFileLock(outerWriteLockPath(dir), fn, { timeoutMs, pollMs, ...rest })
}

const DEFAULT_WRITE_LOCK_TIMEOUT_MS = 30000
let writeLockTimeoutMs = DEFAULT_WRITE_LOCK_TIMEOUT_MS

/**
 * 进程级：withWriteLock 不传 timeoutMs 时等多久。不调用就是 30 秒，行为不变。
 * 给常驻进程用（本机服务设成 3 秒：同步忙等期间整个进程不应答，等太久宿主会以为它死了）。
 * 传 undefined / null 恢复默认。返回之前的值，方便调用方还原。
 */
export function setWriteLockTimeout(ms) {
  const previous = writeLockTimeoutMs
  if (ms === undefined || ms === null) writeLockTimeoutMs = DEFAULT_WRITE_LOCK_TIMEOUT_MS
  else if (typeof ms === 'number' && Number.isFinite(ms) && ms >= 0) writeLockTimeoutMs = ms
  else throw new TypeError('setWriteLockTimeout needs a non-negative number of milliseconds（等锁时长要是非负的毫秒数）')
  return previous
}

/**
 * 目录写锁。审23-阻断4：顺序固定为「先拿目录外的兄弟锁 → 再判断目录在不在、要不要建 → 再拿目录内的旧锁」。
 * 以前先判断目录、不在就不加锁直接跑：导入在两次改名之间目录恰好不存在，业务写就绕过了外锁，还可能抢先把目录建出来。
 * - create: true：要真写的入口用。上级目录先建（导入不会挪走上级目录），目标目录在外锁里建。
 * - create: false（默认）：不建目录（tests/mkdir-behavior.test.mjs 钉着「不为必然失败的找不到建空目录」）。
 *   目录不存在、但上级目录在：在外锁里跑 missing()（给了的话）或 fn。
 *   连上级目录都不存在：不建上级目录、不拿锁，也不跑 fn；给了 missing 就返回它，没给抛 MEMORY_DIR_MISSING（审23b-阻断1）。
 * 同一调用栈里重入（比如业务写里再追加事件）直接执行，不会自己等自己。
 */
// 上级目录都不存在：调用方给了 missing 就用它的确定结果；没给就 fail closed，不替它猜
function dirMissing(missing, base) {
  if (typeof missing === 'function') return missing()
  throw Object.assign(new Error('记忆目录和它的上一级都不存在：' + path.basename(base) + '。（MEMORY_DIR_MISSING）'), { code: 'MEMORY_DIR_MISSING' })
}

export function withWriteLock(dir, fn, { timeoutMs = writeLockTimeoutMs, pollMs = 5, create = false, missing = null, interrupted = null, ...rest } = {}) {
  const base = path.resolve(String(dir))
  if (heldWrite.has(base)) {
    if (create) fs.mkdirSync(base, { recursive: true })
    return fn()
  }
  const opts = { timeoutMs, pollMs, ...rest }
  const parent = path.dirname(base)
  if (create) fs.mkdirSync(parent, { recursive: true })
  // 审23b-阻断1：上级目录都不存在时外锁没地方放。以前在这里无锁跑完整的写回调：
  // 检查之后恰好有导入把目录装上，回调就在锁外解析身份、追加事件。现在只给确定的「缺失」结果，不跑 fn。
  else if (!fs.existsSync(parent)) return dirMissing(missing, base)
  const held = (run) => {
    heldWrite.add(base)
    try { return run() } finally { heldWrite.delete(base) }
  }
  return withOuterWriteLock(base, () => {
    const exists = fs.existsSync(base)
    const state = interruption(base, exists)
    if (state) {
      const message = state === 'conflict' ? conflictMessage : '导入中断，先重跑导入或调用 recoverImport 接回旧目录，再写入。（Import interrupted. Rerun the import or call recoverImport before writing.）'
      if (interrupted) return interrupted(message)
      throw Object.assign(new Error(message), { code: 'WRITE_IMPORT_INTERRUPTED' })
    }
    // 目录在也照建一次：这个位置要是被一个普通文件占着，这里当场报错，不去等一把永远拿不到的锁
    if (create) fs.mkdirSync(base, { recursive: true })
    // 外锁拿在手里：导入换不了目录。目录不存在时有 missing 就给确定的缺失结果，没有就在锁里跑 fn（它只会读到空）
    else if (!exists) return typeof missing === 'function' ? missing() : held(fn)
    return withFileLock(path.join(base, WRITE_LOCK), () => held(fn), opts)
  }, opts)
}

// 临时文件 + fsync + rename 原子替换。中途崩了只会留下 <file>.tmp-*，正式文件保持旧内容。
export function writeFileAtomic(file, data) {
  const target = String(file)
  const dir = path.dirname(target)
  const tmp = target + '.tmp-' + process.pid + '-' + crypto.randomUUID()
  let fd
  try {
    fd = fs.openSync(tmp, 'w')
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), 'utf8')
    let offset = 0
    while (offset < buf.length) offset += fs.writeSync(fd, buf, offset, buf.length - offset)
    fs.fsyncSync(fd)
    fs.closeSync(fd)
    fd = undefined
    renameWithRetry(tmp, target)
  } catch (error) {
    if (fd !== undefined) { try { fs.closeSync(fd) } catch { } }
    try { fs.rmSync(tmp, { force: true }) } catch { }
    throw error
  }
  fsyncDir(dir)
  return target
}

// 目录项落盘：改名、建文件以后，名字也要在盘上（POSIX 上才有意义；Windows 不让，静默跳过）
export function fsyncDir(dir) {
  try {
    const fd = fs.openSync(dir, 'r')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
  } catch { }
}

function renameWithRetry(from, to, { allowBusy = false } = {}) {
  for (let attempt = 0; ; attempt += 1) {
    try { fs.renameSync(from, to); return true } catch (error) {
      if (!BUSY.has(error.code)) throw error
      if (attempt >= 9) {
        if (allowBusy && error.code !== 'ENOENT') return false
        throw error
      }
      sleep(10)
    }
  }
}

export function withFileLock(lockPath, fn, { timeoutMs = DEFAULT_TIMEOUT_MS, staleMs = DEFAULT_STALE_MS, pollMs = DEFAULT_POLL_MS } = {}) {
  const waitMs = Number.isFinite(timeoutMs) && timeoutMs >= 0 ? timeoutMs : DEFAULT_TIMEOUT_MS
  const staleAfter = Number.isFinite(staleMs) && staleMs >= 0 ? staleMs : DEFAULT_STALE_MS
  const interval = Number.isFinite(pollMs) && pollMs > 0 ? pollMs : DEFAULT_POLL_MS
  const token = crypto.randomUUID()
  const owner = {
    pid: process.pid,
    hostname: os.hostname(),
    token,
    acquiredAt: Date.now(),
    heartbeatAt: Date.now()
  }
  // 心跳要能跨进程比较，等待预算只看单调时间，免得校时把等待拉长。
  const start = performance.now()
  for (;;) {
    if (acquire(lockPath, owner)) break
    // 过时锁只在持有者已退出（或跨机心跳过期）时回收；活着就继续等。
    tryReclaimIfStale(lockPath, staleAfter, owner)
    // code 是给上层分辨「稍后重试」用的（本机服务据此回 503）；消息原文不变，按消息判断的旧代码照常工作
    if (performance.now() - start >= waitMs) throw Object.assign(new Error(LOCKED_MESSAGE), { code: 'LOCK_TIMEOUT' })
    sleep(interval)
  }
  heldTokens.add(token)
  try { return fn() } finally {
    release(lockPath, token)
    heldTokens.delete(token)
  }
}

function acquire(lockPath, owner, createParent = true) {
  try {
    if (createParent) fs.mkdirSync(path.dirname(lockPath), { recursive: true })
    fs.mkdirSync(lockPath)
  } catch (error) {
    if (error.code === 'EEXIST') return false
    if (BUSY.has(error.code)) return false
    throw error
  }
  try {
    fs.writeFileSync(path.join(lockPath, OWNER_FILE), JSON.stringify(owner), 'utf8')
  } catch (error) {
    if (!createParent && BUSY.has(error.code)) return false
    try { fs.rmSync(lockPath, { recursive: true, force: true }) } catch { }
    throw error
  }
  return true
}

function readOwner(lockPath) {
  try {
    const row = JSON.parse(fs.readFileSync(path.join(lockPath, OWNER_FILE), 'utf8'))
    return row && typeof row === 'object' ? row : null
  } catch { return null }
}

// 'alive' | 'dead' | 'unknown'（别的机器、字段缺失、旧版锁目录）
function ownerStatus(owner) {
  const pid = Number(owner?.pid)
  const hostname = typeof owner?.hostname === 'string' ? owner.hostname : ''
  const sameHost = hostname === '' ? pid === process.pid : hostname === os.hostname()
  if (sameHost) {
    if (!Number.isInteger(pid) || pid <= 0) return 'unknown'
    if (pid === process.pid) return 'alive'
    try {
      process.kill(pid, 0)
      return 'alive'
    } catch (error) {
      if (error.code === 'EPERM') return 'alive' // 系统进程/权限不足：当成活着，宁可等
      if (error.code === 'ESRCH') return 'dead'
      return 'unknown'
    }
  }
  return 'unknown'
}

// 持有者死了，或者认不出是谁、心跳也早过期了
function isStale(owner, stats, staleMs) {
  if (!owner) return Date.now() - stats.mtimeMs > staleMs
  const status = ownerStatus(owner)
  if (status !== 'unknown') return status === 'dead'
  return Date.now() - (Number(owner.heartbeatAt) || Number(owner.acquiredAt) || stats.mtimeMs) > staleMs
}

// 返回 true 表示这轮尝试过回收（或锁已经不在），调用方睡一下再重试
function tryReclaimIfStale(lockPath, staleMs, claimant) {
  let stats
  try { stats = fs.statSync(lockPath) } catch { return true }
  const owner = readOwner(lockPath)
  if (!isStale(owner, stats, staleMs)) return false

  // 把回收锁放在旧锁里面，改名时一起带走。回收者自己被杀，也能用同一规则接手。
  const guard = path.join(lockPath, '.reclaim')
  if (!acquire(guard, claimant, false)) {
    if (fs.existsSync(guard)) tryReclaimIfStale(guard, staleMs, claimant)
    return false
  }
  let moved = false
  try {
    const current = fs.statSync(lockPath, { throwIfNoEntry: false })
    if (!current || current.dev !== stats.dev || current.ino !== stats.ino || current.birthtimeMs !== stats.birthtimeMs) return false
    const again = readOwner(lockPath)
    if (JSON.stringify(again) !== JSON.stringify(owner)) return false
    moved = takeOver(lockPath)
    return moved
  } finally {
    if (!moved) release(guard, claimant.token)
  }
}

function takeOver(lockPath) {
  const tombstone = lockPath + '.stale-' + process.pid + '-' + crypto.randomUUID()
  try {
    fs.renameSync(lockPath, tombstone)
  } catch {
    // 另一个竞争者先回收了（ENOENT），或 Windows 上暂时不让改名；下一轮再看
    return false
  }
  try { fs.rmSync(tombstone, { recursive: true, force: true }) } catch { }
  return true
}

// 放锁：先把锁目录改名成只属于自己的墓碑名（改名一成，锁就放开了），再删墓碑。
// 不直接删锁目录：Windows 上别的进程正好在读 owner.json 时，删目录会失败，留下一个没有 owner.json 的空锁目录，
// 认不出是谁的，等的人要熬到 staleMs 才回收。也不能对锁目录本身重试删除：第一次删到一半、目录随后消失，
// 别的进程马上在原名建了自己的锁，再删一次删掉的就是别人的锁。
// 改名失败（别人正开着里面的文件）就稍等再试，每次都先核对还是自己的锁；一直不成才退回直接删（以前的做法）。
// owner.json 一时读不出来（不是「没有这个文件」，比如 Windows 上被别的程序占着）也稍等再读：
// 不能当成「不是自己的」直接走掉——那样锁会一直留着，等到这个进程退出。
const RELEASE_TRIES = 10
function ownerState(lockPath) {
  let text
  try {
    text = fs.readFileSync(path.join(lockPath, OWNER_FILE), 'utf8')
  } catch (error) {
    return error && (error.code === 'ENOENT' || error.code === 'ENOTDIR') ? { gone: true } : { error: true }
  }
  try {
    const row = JSON.parse(text)
    return row && typeof row === 'object' ? { owner: row } : { error: true }
  } catch {
    return { error: true }
  }
}
function release(lockPath, token) {
  for (let attempt = 0; attempt < RELEASE_TRIES; attempt += 1) {
    const seen = ownerState(lockPath)
    if (seen.error) {
      sleep(5)
      continue
    }
    // 锁已经被别人回收/替换时不能动：只释放自己拿到的这一把。
    if (!seen.owner || seen.owner.token !== token) return
    const tombstone = lockPath + '.stale-' + process.pid + '-' + crypto.randomUUID()
    try {
      fs.renameSync(lockPath, tombstone)
    } catch (error) {
      if (!BUSY.has(error.code)) break
      sleep(5)
      continue
    }
    // 墓碑名只有自己知道，删它可以放心重试；删不掉也不挡别人拿锁
    try { fs.rmSync(tombstone, { recursive: true, force: true, maxRetries: 8, retryDelay: 5 }) } catch { }
    return
  }
  const owner = readOwner(lockPath)
  if (!owner || owner.token !== token) return
  try { fs.rmSync(lockPath, { recursive: true, force: true }) } catch { }
}

// 只给库里别的模块用，不是对外的接口
export const internals = { otherWriterActive, renameWithRetry, sleep }

// 阻塞式小睡，不空转 CPU；Node 主线程允许 Atomics.wait
const sleepBuf = new Int32Array(new SharedArrayBuffer(4))
function sleep(ms) {
  try { Atomics.wait(sleepBuf, 0, 0, ms) } catch { const t = performance.now(); while (performance.now() - t < ms) { } }
}
