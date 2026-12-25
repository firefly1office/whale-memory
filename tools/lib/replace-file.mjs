// 换掉一份正在用的文件，又不弄丢别的进程刚写进去的字。两个迁移工具和它们的回滚共用。
//
// 整库写锁挡得住这个版本的库，挡不住不拿锁的写者（旧版本的宿主、手工追加）。「先核对、再改名」中间总有一小段空当，
// 改名以后旧文件没有名字了，那段空当里追加的字就跟着没了。
// 这里先给旧文件多起一个名字（硬链接，还是同一个文件），再把新的改名盖上去：空当里追加的字落在旧文件里，找得回来。
// 有的盘不支持硬链接（exFAT、部分网络盘），只能改成复制一份，那段空当就还在，会在 stderr 说一声。
//
// 新的那份先落到盘上再改名，改完名目录也落盘：只写不等，断电以后会是名字换好了、里面是空的。
import fs from 'node:fs'
import path from 'node:path'
import { fsyncDir } from '../../packages/core/lib/file-lock.js'

const tmpName = (file) => file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8)

// Windows 上杀毒软件、同步盘会占住文件一小会儿，刚用硬链接建出来的文件偶尔要占一秒多：等一等再试，最多两秒
const BUSY = new Set(['EPERM', 'EBUSY', 'EACCES'])
const PATIENCE_MS = 2000
export function patiently(fn) {
  const until = Date.now() + PATIENCE_MS
  for (;;) {
    try { return fn() } catch (error) {
      if (Date.now() >= until || !BUSY.has(error?.code)) throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
}

/** 把写好的文件落到盘上。Windows 要能写的句柄才让落；别的系统只读就行，只读的文件也落得了 */
export function fsyncFile(file) {
  const fd = patiently(() => fs.openSync(file, process.platform === 'win32' ? 'r+' : 'r'))
  try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
}

// 删掉用完的临时名。删不掉就把名字交回去，不抛错：换文件这件事已经做完了
function discard(file) {
  try { patiently(() => fs.rmSync(file, { force: true })); return '' } catch { return file }
}

let told = false
const noLink = (error) => {
  if (told) return
  told = true
  console.error('这里建不了硬链接（' + (error?.code || error) + '），改用复制：换文件那一下别的进程写进来的字接不回来。先停掉写入再跑更稳妥。（no hard links here; stop other writers first）')
}

/**
 * 把 body 换上去，换下来的那份留在 aside（不能已经存在）。换之前任何一步失败，原文件不动，也不留下 aside。
 * keep：aside 要长留，里面的字别处没有。只能复制的盘上，复制出来的也先落盘再换；平时不等它，免得空当变长。
 */
export function swapFile(file, aside, body, { keep = false } = {}) {
  const tmp = tmpName(file)
  let kept = false
  try {
    fs.writeFileSync(tmp, body)
    fsyncFile(tmp)
    try { fs.linkSync(file, aside) } catch (error) {
      if (error?.code === 'EEXIST' || error?.code === 'ENOENT') throw error
      noLink(error)
      fs.copyFileSync(file, aside, fs.constants.COPYFILE_EXCL)
      kept = true
      if (keep) fsyncFile(aside)
    }
    kept = true
    patiently(() => fs.renameSync(tmp, file))
    fsyncDir(path.dirname(file))
  } catch (error) {
    discard(tmp)
    if (kept) discard(aside)
    throw error
  }
}

/**
 * 只有文件还是 expected 才换成 body。文件不存在按空的算。
 * 返回 { ok, carried, left }：
 *   ok false     换之前就被别人改过，或者空当里被整份换掉：没有动它
 *   carried      空当里别的进程追加了几个字节，已经接到新文件后面
 *   left         新文件已经在用，换下来的那份没收拾掉（被占着删不了、读不出来）：它的路径，没有就是空串。
 *                换名之后哪一步不顺都走这里，不抛错：抛了，调用方会当成没换成，把一起换的那份撤掉，数据就两头都没有了
 */
export function replaceIf(file, expected, body) {
  const want = Buffer.from(expected)
  if (!fs.existsSync(file)) {
    if (want.length) return { ok: false, carried: 0, left: '' }
    // 原来没有这个文件：不许盖掉别人刚建的。硬链接碰到已有的名字会报错，改名不会
    const tmp = tmpName(file)
    try {
      fs.writeFileSync(tmp, body)
      fsyncFile(tmp)
      try { fs.linkSync(tmp, file) } catch (error) {
        if (error?.code === 'EEXIST') { discard(tmp); return { ok: false, carried: 0, left: '' } }
        noLink(error)
        patiently(() => fs.renameSync(tmp, file))
      }
      fsyncDir(path.dirname(file))
    } catch (error) {
      discard(tmp)
      throw error
    }
    return { ok: true, carried: 0, left: discard(tmp) }
  }
  if (!fs.readFileSync(file).equals(want)) return { ok: false, carried: 0, left: '' }
  const aside = tmpName(file)
  swapFile(file, aside, body)
  try {
    const old = patiently(() => fs.readFileSync(aside))
    if (!old.subarray(0, want.length).equals(want)) {
      // 换下来的不是核对过的那份：别人在空当里整份换过。把它的放回去
      patiently(() => fs.renameSync(aside, file))
      return { ok: false, carried: 0, left: '' }
    }
    const tail = old.subarray(want.length)
    // 旧的那份马上要删，接过来的字先落盘
    if (tail.length) { fs.appendFileSync(file, tail); fsyncFile(file) }
    return { ok: true, carried: tail.length, left: discard(aside) }
  } catch {
    return { ok: true, carried: 0, left: aside }
  }
}

/** 没收拾掉的旧文件，写进迁移回执的那一项；都收拾掉了就不带 */
export function leftovers(...results) {
  const names = results.map((r) => r?.left).filter(Boolean)
  return names.length ? { leftover: names, note: '换下来的旧文件没删掉（被别的程序占着）：迁移已经做成，不用重跑。核对过里面没有现用文件缺的行，再自己删。（the migration is done; these replaced files could not be removed, check them before deleting）' } : {}
}

/**
 * 把 replaceIf 换上去的 body 撤下来，放回原来的 before（null = 原来没有这个文件）。后来追加的字留着，接在后面。
 * 文件开头已经不是 body 了，说明别人整份改过：不动它，返回 false。
 */
export function putBefore(file, body, before) {
  const now = fs.existsSync(file) ? fs.readFileSync(file) : Buffer.alloc(0)
  const wrote = Buffer.from(body)
  if (!now.subarray(0, wrote.length).equals(wrote)) return false
  const tail = now.subarray(wrote.length)
  if (before === null && !tail.length) { patiently(() => fs.rmSync(file, { force: true })); return true }
  return replaceIf(file, now, Buffer.concat([Buffer.from(before ?? ''), tail])).ok
}
