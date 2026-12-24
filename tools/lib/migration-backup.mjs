// 迁移的备份与回滚，两个迁移脚本共用
// 回滚可以重复执行，每次结果相同：备份文件一个都不删；当前的经历文件和事件文件只会被挪开，不会被删除
// 迁移前有没有事件文件，写在 <backup>.manifest.json 里，回滚不靠"备份文件还在不在"去猜
import fs from 'node:fs'
import path from 'node:path'
import { withWriteLock } from '../../packages/core/lib/file-lock.js'

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)

export function writeManifest(backup, { eventsBackup = '' } = {}) {
  fs.writeFileSync(backup + '.manifest.json', JSON.stringify({ hadEvents: Boolean(eventsBackup), eventsBackup }) + '\n', 'utf8')
}

function readManifest(backup) {
  try { return JSON.parse(fs.readFileSync(backup + '.manifest.json', 'utf8')) } catch { return null }
}

const sameBytes = (a, b) => fs.statSync(a).size === fs.statSync(b).size && fs.readFileSync(a).equals(fs.readFileSync(b))

// 恢复之前，把现在的文件留一份在旁边：迁移之后写下的经历和后记只在这里面。
// 和备份一模一样时（刚回滚过，又跑一次）没有东西会丢，不用再留。返回留在哪，没留就是空串。
function setAside(file, backup, time) {
  if (!fs.existsSync(file) || sameBytes(file, backup)) return ''
  const aside = file + '.rolled-back-' + time
  fs.copyFileSync(file, aside, fs.constants.COPYFILE_EXCL)
  return aside
}

// 换上备份：先写临时文件再改名，中途断了，正式文件还是原来那份
function putBack(backup, file) {
  const tmp = file + '.tmp-' + process.pid + '-' + Math.random().toString(36).slice(2, 8)
  fs.copyFileSync(backup, tmp)
  fs.renameSync(tmp, file)
}

export function rollback({ experiencesFile, eventsFile, backup, eventsBackup = '' }) {
  if (!backup || !fs.existsSync(backup)) throw new Error('找不到备份文件')
  const manifest = readManifest(backup)
  const pre = eventsBackup || (manifest && manifest.eventsBackup) || (backup + '.events')
  // 没有 manifest 的旧备份：只能看事件备份在不在
  const hadEvents = manifest ? Boolean(manifest.hadEvents) : fs.existsSync(pre)
  // 先核对，再动文件：说好有事件备份却找不到，就一个文件都不改
  if (hadEvents && !fs.existsSync(pre)) throw new Error('迁移前的事件备份不见了（' + pre + '），没有改动任何文件，请人工检查。')

  // 拿整库写锁：从留一份到换上备份之间，不能再有新写的落进要被换掉的那份里
  return withWriteLock(path.dirname(experiencesFile), () => {
    const time = stamp()
    // 两份都留好了才开始换：哪一步留不下来（比如磁盘满），就一个字节都不改
    const movedExperiencesTo = setAside(experiencesFile, backup, time)
    let movedTo = hadEvents ? setAside(eventsFile, pre, time) : ''
    putBack(backup, experiencesFile)
    if (hadEvents) {
      // 迁移前就有事件：原样恢复。备份留着，再回滚一次结果一样
      putBack(pre, eventsFile)
    } else if (fs.existsSync(eventsFile)) {
      // 迁移前没有事件文件：把现在的挪到旁边，不删
      movedTo = eventsFile + '.rolled-back-' + time
      fs.renameSync(eventsFile, movedTo)
    }
    return { ok: true, restoredEvents: hadEvents, movedTo, movedExperiencesTo }
  })
}
