// 换掉一份正在用的文件，又不弄丢别的进程刚写进去的字。两个迁移工具和它们的回滚共用。
//
// 整库写锁挡得住这个版本的库，挡不住不拿锁的写者（旧版本的宿主、手工追加）。「先核对、再改名」中间总有一小段空当，
// 改名以后旧文件没有名字了，那段空当里追加的字就跟着没了。
// 这里先给旧文件多起一个名字（硬链接，还是同一个文件），再把新的改名盖上去：空当里追加的字落在旧文件里，找得回来。
// 有的盘不支持硬链接（exFAT、部分网络盘），只能改成复制一份，那段空当就还在。
import fs from 'node:fs'

const tmpName = (file) => file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8)

/** 把 body 换上去，换下来的那份留在 aside（不能已经存在）。换之前任何一步失败，原文件不动，也不留下 aside。 */
export function swapFile(file, aside, body) {
  const tmp = tmpName(file)
  let kept = false
  try {
    fs.writeFileSync(tmp, body)
    try { fs.linkSync(file, aside) } catch (error) {
      if (error?.code === 'EEXIST' || error?.code === 'ENOENT') throw error
      fs.copyFileSync(file, aside, fs.constants.COPYFILE_EXCL)
    }
    kept = true
    fs.renameSync(tmp, file)
  } catch (error) {
    fs.rmSync(tmp, { force: true })
    if (kept) fs.rmSync(aside, { force: true })
    throw error
  }
}

/**
 * 只有文件还是 expected 才换成 body。文件不存在按空的算。
 * 返回 { ok, carried }：
 *   ok false     换之前就被别人改过，或者空当里被整份换掉：没有动它
 *   carried      空当里别的进程追加了几个字节，已经接到新文件后面
 */
export function replaceIf(file, expected, body) {
  const want = Buffer.from(expected)
  if (!fs.existsSync(file)) {
    if (want.length) return { ok: false, carried: 0 }
    // 原来没有这个文件：不许盖掉别人刚建的。硬链接碰到已有的名字会报错，改名不会
    const tmp = tmpName(file)
    try {
      fs.writeFileSync(tmp, body)
      try { fs.linkSync(tmp, file) } catch (error) {
        if (error?.code === 'EEXIST') return { ok: false, carried: 0 }
        fs.renameSync(tmp, file)
      }
      return { ok: true, carried: 0 }
    } finally { fs.rmSync(tmp, { force: true }) }
  }
  if (!fs.readFileSync(file).equals(want)) return { ok: false, carried: 0 }
  const aside = tmpName(file)
  swapFile(file, aside, body)
  const old = fs.readFileSync(aside)
  if (!old.subarray(0, want.length).equals(want)) {
    // 换下来的不是核对过的那份：别人在空当里整份换过。把它的放回去
    fs.renameSync(aside, file)
    return { ok: false, carried: 0 }
  }
  const tail = old.subarray(want.length)
  if (tail.length) fs.appendFileSync(file, tail)
  fs.rmSync(aside, { force: true })
  return { ok: true, carried: tail.length }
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
  if (before === null && !tail.length) { fs.rmSync(file, { force: true }); return true }
  return replaceIf(file, now, Buffer.concat([Buffer.from(before ?? ''), tail])).ok
}
