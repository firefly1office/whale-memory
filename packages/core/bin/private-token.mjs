import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import crypto from 'node:crypto'
import { spawnSync } from 'node:child_process'

// Windows 上 0600 这个位不起作用，新文件继承目录的 ACL（比如 D:\ 下所有登录用户可改）。
// 尽力而为：去掉继承，只给当前账户完全控制（提权的管理员新建文件时，SYSTEM 与 Administrators 的显式权限会留下，
// 它们本来就能接管任何文件；其他账户不会再有权限）。用 System32 下的绝对路径，不在 PATH / 当前目录里找。
function restrictWindowsAcl(file) {
  try {
    const sys32 = path.join(process.env.SystemRoot || process.env.windir || 'C:\\Windows', 'System32')
    const opts = { encoding: 'utf8', windowsHide: true, timeout: 15000 }
    const who = spawnSync(path.join(sys32, 'whoami.exe'), ['/user', '/fo', 'csv', '/nh'], opts)
    const sid = who.status === 0 ? /S-1-\d+(?:-\d+)+/.exec(String(who.stdout || '')) : null
    const account = sid ? '*' + sid[0] : os.userInfo().username
    const res = spawnSync(path.join(sys32, 'icacls.exe'), [file, '/inheritance:r', '/grant:r', account + ':F'], opts)
    if (res.error) return { ok: false, why: String(res.error.message || res.error) }
    if (res.status !== 0) return { ok: false, why: 'icacls exited with ' + res.status }
    return { ok: true }
  } catch (e) {
    return { ok: false, why: String(e && e.message ? e.message : e) }
  }
}

export function generateTokenFile(tokenFile, platform = process.platform) {
  const token = crypto.randomBytes(32).toString('hex')
  fs.mkdirSync(path.dirname(tokenFile), { recursive: true })
  // wx：别人抢先建了就报错，不覆盖。先建空文件、收紧权限，再经同一个句柄写令牌：令牌不在宽权限下落盘
  const fd = fs.openSync(tokenFile, 'wx', 0o600)
  let acl = null
  try {
    if (platform === 'win32') acl = restrictWindowsAcl(tokenFile)
    fs.writeSync(fd, token + '\n', null, 'utf8')
  } finally {
    fs.closeSync(fd)
  }
  const out = { token, source: 'file', created: true }
  if (acl) {
    out.aclRestricted = acl.ok
    if (!acl.ok) out.warning = 'could not restrict the token file permissions (' + acl.why + '); other accounts on this machine may be able to read it（没能收紧令牌文件的权限：' + acl.why + '。本机别的账户可能读得到它；请把它放进只有你能读的目录）'
  }
  return out
}
