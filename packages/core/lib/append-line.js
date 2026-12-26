import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { fsyncDir, internals as lock } from './file-lock.js'

// 追加一行：末尾没换行先补一个（和各事件模块的写法一致）
export function appendLine(file, value) {
  appendText(file, JSON.stringify(value) + '\n', false)
}

function appendText(file, text, sync, fd = fs.openSync(file, 'a+'), temporary = false) {
  try {
    const size = fs.fstatSync(fd).size
    let separator = ''
    if (size) {
      const last = Buffer.alloc(1)
      fs.readSync(fd, last, 0, 1, size - 1)
      if (last[0] !== 10) separator = '\n'
    }
    fs.writeFileSync(fd, separator + text, 'utf8')
    if (sync) {
      fs.fsyncSync(fd)
      if (!size && !temporary) fsyncDir(path.dirname(file))
    }
  } finally {
    fs.closeSync(fd)
  }
}

// 调用方持有日志锁。封存和墓碑优先换名，不能替换链接或破坏硬链接关系。
function replaceLog(file, text) {
  const st = fs.lstatSync(file, { throwIfNoEntry: false })
  if (st && (st.isSymbolicLink() || st.nlink > 1)) return false
  const tmp = file + '.tmp-' + process.pid + '-' + randomUUID()
  if (st) fs.copyFileSync(file, tmp, fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE)
  const fd = st ? undefined : fs.openSync(tmp, 'ax+')
  let installed = false
  try {
    appendText(tmp, text, true, fd, true)
    if (lock.renameWithRetry(tmp, file, { allowBusy: true })) {
      installed = true
      fsyncDir(path.dirname(file))
      return true
    }
  } finally {
    if (!installed) { try { fs.unlinkSync(tmp) } catch { } }
  }
  return false
}

const writeFailed = (cause) => Object.assign(new Error('日志未能写完，检查可用空间和写权限，核对末行后重试。（Log write failed. Check disk space, permissions and the last line before retrying.）', { cause }), { code: cause.code })

export function appendLog(file, text, { atomic = false } = {}) {
  try {
    if (atomic && replaceLog(file, text)) return
    appendText(file, text, true)
  } catch (cause) { throw writeFailed(cause) }
}

/**
 * 这一行已经在了、不用再写，也要等它落盘才算数：上一次可能写进去了、同步却报了错，重试不能白白说成功。
 * 刚在里面读到过这一行才调它，所以文件不在了也是出错（被别的程序挪走了）。
 */
export function syncLog(file) {
  try {
    const fd = fs.openSync(file, 'r+')
    try { fs.fsyncSync(fd) } finally { fs.closeSync(fd) }
    fsyncDir(path.dirname(file))
  } catch (cause) { throw writeFailed(cause) }
}
