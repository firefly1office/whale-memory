// 迁移的备份与回滚，两个迁移脚本共用
// 回滚可以重复执行，每次结果相同：备份文件一个都不删；当前的经历文件和事件文件只会被挪开，不会被删除
// 迁移前有没有事件文件，写在 <backup>.manifest.json 里，回滚不靠"备份文件还在不在"去猜
import fs from 'node:fs'
import path from 'node:path'
import { withWriteLock, fsyncDir } from '../../packages/core/lib/file-lock.js'
import { swapFile, replaceIf, patiently, fsyncFile } from './replace-file.mjs'
import { onlyInMoved, describe } from './rolled-back.mjs'

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)

// 备份真的在盘上了，才许动记忆目录：两份原文件拷完就落盘，清单最后写，连目录一起落
export function copyDown(from, to) {
  fs.copyFileSync(from, to)
  fsyncFile(to)
}

export function writeManifest(backup, { eventsBackup = '' } = {}) {
  const file = backup + '.manifest.json'
  fs.writeFileSync(file, JSON.stringify({ hadEvents: Boolean(eventsBackup), eventsBackup }) + '\n', 'utf8')
  fsyncFile(file)
  fsyncDir(path.dirname(file))
}

function readManifest(backup) {
  try { return JSON.parse(fs.readFileSync(backup + '.manifest.json', 'utf8')) } catch { return null }
}

// 迁移开始以后写的，回滚完只在挪开的文件里，读不到了：数出来，有就明说，怎么接回来也说。数不成不能让回滚算失败。
function newerIn(dir) {
  try {
    const { count, files, zh, en } = describe(onlyInMoved(dir))
    if (!files.length) return { onlyInMoved: count }
    return {
      onlyInMoved: { ...count, files },
      warning: '迁移开始以后写的 ' + zh + '，现在只在挪开的文件里，读不到：' + files.join('、') + '。接回来：在仓库根目录跑 node tools/recover-rolled-back.mjs --data <数据根目录> --apply。'
        + '（' + en + ' written after the migration started are now only in the moved files and cannot be read. To bring them back, run node tools/recover-rolled-back.mjs --data <data-root> --apply in the repository.）'
    }
  } catch (error) {
    return { onlyInMoved: null, warning: '回滚做成了，可没数清挪开的 *.rolled-back-* 里有没有现用文件缺的（' + String(error?.code || 'ERROR') + '）。删它们之前，自己核对一遍。（the rollback is done, but the moved files could not be checked for newer rows; check them before deleting）' }
  }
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
    const undo = []
    // 换上 source（空 = 迁移前没有这个文件，只挪开）。现在的那份挪到旁边：迁移之后写下的只在它里面。
    // 和备份一模一样时（刚回滚过，又跑一次）没有东西会丢，不用换也不用留。返回挪到了哪，没挪就是空串。
    const change = (file, source) => {
      const body = source ? fs.readFileSync(source) : null
      if (!fs.existsSync(file)) {
        if (body && replaceIf(file, '', body).ok) undo.push(() => patiently(() => fs.rmSync(file, { force: true })))
        return ''
      }
      if (body && fs.readFileSync(file).equals(body)) return ''
      const aside = file + '.rolled-back-' + time
      if (body) swapFile(file, aside, body, { keep: true })
      else { patiently(() => fs.renameSync(file, aside)); fsyncDir(path.dirname(file)) }
      undo.push(() => patiently(() => fs.renameSync(aside, file)))
      return aside
    }
    try {
      const movedExperiencesTo = change(experiencesFile, backup)
      const movedTo = change(eventsFile, hadEvents ? pre : '')
      return { ok: true, restoredEvents: hadEvents, movedTo, movedExperiencesTo, ...newerIn(path.dirname(experiencesFile)) }
    } catch (error) {
      // 两份要么都换，要么都不换：经历换了、事件没换，同一条后记会出现两次
      const stuck = undo.reverse().filter((back) => { try { back(); return false } catch { return true } })
      if (stuck.length) throw new Error('回滚做到一半失败，也没能放回去：现在的文件在旁边的 *.rolled-back-' + time + '，请人工改回原名。（rollback stopped halfway; the current files are next to the originals）', { cause: error })
      throw error
    }
  })
}
