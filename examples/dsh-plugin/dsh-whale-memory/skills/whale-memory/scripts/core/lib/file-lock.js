// 跨进程文件锁：mkdir 独占 + 忙等重试；Windows 上并发 mkdir/rm 会短暂 EPERM/ENOENT，按“忙”处理
//
// 抢锁规则（2026-11 修）：
// - 锁目录里写 owner.json（pid + hostname + token + 心跳时间），抢锁时先看持有者是否还活着。
// - 同一台机器：用 pid 存活校验（process.kill(pid, 0)）。持有者还活着就绝不抢，哪怕锁很旧。
// - 别的机器/认不出持有者：用心跳判断；心跳过期才回收。心跳只在拿到锁时写一次，
//   所以跨机共享目录上的长任务仍可能被误判——跨机写入应在更高层串行化。
// - 回收先原子 rename 成 tombstone，只有一个竞争者能 rename 成功，避免两个写入者同时进入。
// - 释放时核对 token，只删自己的锁，不误删别人刚抢到的锁。
import fs from 'node:fs'
import path from 'node:path'
import os from 'node:os'
import crypto from 'node:crypto'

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

export function withWriteLock(dir, fn, { timeoutMs = writeLockTimeoutMs, pollMs = 5, ...rest } = {}) {
  const base = String(dir)
  // 目录还不存在时没有"别人正在这里写"这回事，直接跑；也不为了一次必然失败的"找不到这条"
  // 先把空目录建出来（tests/mkdir-behavior.test.mjs 钉着这条）。真要写的入口（addExperience）
  // 自己在拿锁之前建目录，所以"从零开始写"仍然会被锁住。
  if (!fs.existsSync(base)) return fn()
  return withFileLock(path.join(base, WRITE_LOCK), fn, { timeoutMs, pollMs, ...rest })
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
  // 目录项也落盘（POSIX 上才有意义；Windows 打开目录会失败，静默跳过）
  try {
    const dirFd = fs.openSync(dir, 'r')
    try { fs.fsyncSync(dirFd) } finally { fs.closeSync(dirFd) }
  } catch { }
  return target
}

function renameWithRetry(from, to) {
  for (let attempt = 0; ; attempt += 1) {
    try { return fs.renameSync(from, to) } catch (error) {
      if (attempt >= 9 || !BUSY.has(error.code)) throw error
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
  const start = Date.now()
  for (;;) {
    if (acquire(lockPath, owner)) break
    // 过时锁只在持有者已退出（或跨机心跳过期）时回收；活着就继续等。
    tryReclaimIfStale(lockPath, staleAfter)
    // code 是给上层分辨「稍后重试」用的（本机服务据此回 503）；消息原文不变，按消息判断的旧代码照常工作
    if (Date.now() - start >= waitMs) throw Object.assign(new Error(LOCKED_MESSAGE), { code: 'LOCK_TIMEOUT' })
    sleep(interval)
  }
  try { return fn() } finally { release(lockPath, token) }
}

function acquire(lockPath, owner) {
  try {
    fs.mkdirSync(path.dirname(lockPath), { recursive: true })
    fs.mkdirSync(lockPath)
  } catch (error) {
    if (error.code === 'EEXIST') return false
    if (BUSY.has(error.code)) return false
    throw error
  }
  try {
    fs.writeFileSync(path.join(lockPath, OWNER_FILE), JSON.stringify(owner), 'utf8')
  } catch (error) {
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

// 返回 true 表示这轮尝试过回收（或锁已经不在），调用方睡一下再重试
function tryReclaimIfStale(lockPath, staleMs) {
  let stats
  try { stats = fs.statSync(lockPath) } catch { return true }
  const now = Date.now()
  const age = now - stats.mtimeMs
  const owner = readOwner(lockPath)
  if (owner) {
    const status = ownerStatus(owner)
    if (status === 'alive') return false
    if (status === 'dead') return takeOver(lockPath)
    const beat = Number(owner.heartbeatAt) || Number(owner.acquiredAt) || stats.mtimeMs
    if (now - beat <= staleMs) return false
    return takeOver(lockPath)
  }
  if (age <= staleMs) return false
  return takeOver(lockPath)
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

// 阻塞式小睡，不空转 CPU；Node 主线程允许 Atomics.wait
const sleepBuf = new Int32Array(new SharedArrayBuffer(4))
function sleep(ms) {
  try { Atomics.wait(sleepBuf, 0, 0, ms) } catch { const t = Date.now(); while (Date.now() - t < ms) { } }
}