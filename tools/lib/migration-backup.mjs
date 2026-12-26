// 迁移的备份与回滚，两个迁移脚本共用
// 备份文件一个都不删；当前的经历文件和事件文件只会被挪开，不会被删除
// 迁移前有没有事件文件，写在 <backup>.manifest.json 里，回滚不靠"备份文件还在不在"去猜
// 回滚动手之前先看三样：备份全不全、后来撤回过没有、后来又写过没有。有一样不对就停下，一个字节都不动
import fs from 'node:fs'
import path from 'node:path'
import { withWriteLock, fsyncDir } from '../../packages/core/lib/file-lock.js'
import { classifyRow } from '../../packages/core/lib/identity.js'
import { isValid as isNote } from '../../packages/core/lib/later-events.js'
import { isValid as isRecall } from '../../packages/core/lib/recall-events.js'
import * as tombstones from '../../packages/core/lib/tombstones.js'
import { lineHash, tombKeys } from '../../packages/core/lib/withdrawal-plan.js'
import { decodeUtf8 } from '../../packages/core/lib/entry-input.js'
import { swapFile, replaceIf, patiently, fsyncFile } from './replace-file.mjs'

// moved：备份里的一行，现在可能少了哪几样。退后记的时候，想起也许已经搬走了，不碍事；
// 反过来不行：行里的后记跟着备份回来，搬进事件文件的那份还在，每条就成了两份
const COUNTS = ['recalls', 'lastRecalledAt']
const KINDS = {
  later: { ok: isNote, moved: [[], ['later'], COUNTS, ['later', ...COUNTS]] },
  recalls: { ok: isRecall, moved: [[], COUNTS] }
}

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

function stop(code, zh, en) {
  throw Object.assign(new Error('没有回滚，一个文件都没动。' + zh + '（Not rolled back, nothing was changed: ' + en + '）'), { code })
}
const incomplete = (file, zh, en) => stop('ROLLBACK_BACKUP_INCOMPLETE',
  '这份备份不全：' + path.basename(file) + ' ' + zh + '。多半断在打备份的时候，记忆目录没动过，直接再跑一次迁移就好。',
  'the backup is incomplete, ' + path.basename(file) + ' ' + en + '. The migration was most likely interrupted while backing up, before the memory directory was touched. Just run it again.')

// 一份文件里，认得出的行和认不出的行（坏行、断半行、不是 UTF-8 的字节）。没有这个文件，两样都是空的
function linesOf(file, ok) {
  const good = []
  const odd = []
  const raw = file && fs.existsSync(file) ? fs.readFileSync(file).toString('latin1') : ''
  for (const line of raw.split('\n').map((s) => s.replace(/\r$/, ''))) {
    if (/^[ \t]*$/.test(line)) continue
    const text = decodeUtf8(Buffer.from(line, 'latin1'))
    let row = null
    try { row = JSON.parse(text) } catch { /* 算认不出的 */ }
    if (row && ok(row)) good.push({ text, row })
    else odd.push(line)
  }
  return { good, odd }
}

const isRow = (row) => classifyRow(row).ok
const eventKey = (e) => JSON.stringify([[e.id, e.at, e.thought, e.reason, e.query, e.chatKey].map((v) => String(v || '')), Array.isArray(e.feeling) ? e.feeling.map(String) : []])

// 备份里有什么：每条经历迁移前后各种样子的指纹、用过的 id、每条后记和想起。读不全就停下
function contentsOf(kind, backup, pre, eventsFile) {
  const { ok, moved } = KINDS[kind]
  const rows = linesOf(backup, isRow)
  const events = linesOf(pre, ok)
  if (rows.odd.length) incomplete(backup, '有 ' + rows.odd.length + ' 行读不出来', 'has ' + rows.odd.length + ' unreadable line(s)')
  if (!rows.good.length) incomplete(backup, '是空的', 'is empty')
  // 事件文件里原来就有的坏行，迁移会原样留着：现用的里面也有的不算
  const live = new Set(events.odd.length ? linesOf(eventsFile, ok).odd : [])
  const torn = events.odd.filter((line) => !live.has(line)).length
  if (torn) incomplete(pre, '有 ' + torn + ' 行读不出来', 'has ' + torn + ' unreadable line(s)')

  const prints = new Set()
  const ids = new Set(events.good.map(({ row }) => row.id))
  const curs = []
  const savedEvents = events.good.map(({ row }) => eventKey(row))
  const notes = new Set(savedEvents)
  for (const { text, row } of rows.good) {
    const { cur, raw } = classifyRow(row)
    curs.push(cur)
    ids.add(cur).add(raw)
    prints.add(lineHash(text))
    for (const keys of moved) prints.add(lineHash(JSON.stringify(Object.fromEntries(Object.entries(row).filter(([key]) => !keys.includes(key))))))
    for (const l of Array.isArray(row.later) ? row.later : []) if (l) notes.add(eventKey({ ...l, id: cur, at: l.at || row.at }))
  }
  return { ok, prints, ids, notes, odd: new Set(events.odd), curs, savedEvents }
}

// 撤回过的不能跟着备份回来。撤回记录自己读不全，说不清撤过谁，也算；这一条没有开关能绕过去
function checkWithdrawn(dir, { prints, ids }) {
  const marks = linesOf(tombstones.eventsFile(dir), tombstones.isValid)
  const again = '直接再跑一次迁移就好。'
  if (marks.odd.length) stop('ROLLBACK_WITHDRAWN', '撤回记录 tombstones.jsonl 有 ' + marks.odd.length + ' 行读不出来，分不清备份里有没有撤回过的原文，怕回滚把它带回来。' + again, marks.odd.length + ' line(s) of tombstones.jsonl cannot be read, so the backup may hold text that was withdrawn. Just run the migration again.')
  const keys = tombKeys(marks.good.map(({ row }) => row))
  if (marks.good.some(({ row }) => prints.has(row.hash)) || [...ids].some((id) => keys.has(id))) stop('ROLLBACK_WITHDRAWN', '备份里还有撤回过的原文，回滚会把它带回来。' + again, 'the backup still holds text that was withdrawn, and rolling back would bring it back. Just run the migration again.')
}

// 一样的行可能写过多次，现有的一行只能抵一行。
function missing(saved, live) {
  const counts = new Map()
  for (const key of live) counts.set(key, (counts.get(key) || 0) + 1)
  let n = 0
  for (const key of saved) {
    const left = counts.get(key)
    if (left) counts.set(key, left - 1)
    else n += 1
  }
  return n
}

function compare(kind, { ok, prints, notes, odd, curs, savedEvents }, experiencesFile, eventsFile) {
  const rows = linesOf(experiencesFile, isRow)
  const events = linesOf(eventsFile, ok)
  // 迁移会改写经历行，当前 id 不变。事件只比迁移前就在事件文件里的，行内搬出来的不算。
  const restored = { experiences: missing(curs, rows.good.map(({ row }) => classifyRow(row).cur)), later: 0, recalls: 0 }
  restored[kind] = missing(savedEvents, events.good.map(({ row }) => eventKey(row)))
  const count = { experiences: rows.good.filter(({ row }) => !prints.has(lineHash(JSON.stringify(row)))).length, later: 0, recalls: 0 }
  count[kind] = events.good.filter(({ row }) => !(kind === 'recalls' && row.backfilled) && !notes.has(eventKey(row))).length
  const torn = events.odd.filter((line) => !odd.has(line)).length
  const files = [[experiencesFile, count.experiences + rows.odd.length], [eventsFile, count[kind] + torn]].filter(([, n]) => n).map(([file]) => path.basename(file))
  const describe = (counts, unreadable = 0) => {
    const say = (names, join) => [counts.experiences, counts.later, counts.recalls, unreadable].map((n, i) => n && n + names[i]).filter(Boolean).join(join)
    return {
      zh: say([' 条经历', ' 条后记', ' 条想起', ' 行读不出来的'], '、'),
      en: say([' experience(s)', ' later note(s)', ' recall(s)', ' unreadable line(s)'], ', ')
    }
  }
  const more = describe(count, rows.odd.length + torn)
  return {
    newer: files.length ? { count, files, zh: more.zh + '（在 ' + files.join('、') + '）', en: more.en + ' in ' + files.join(', ') } : null,
    back: restored.experiences || restored[kind] ? { count: restored, ...describe(restored) } : null
  }
}

export function rollback({ kind, experiencesFile, eventsFile, backup, eventsBackup = '', force = false }) {
  if (!backup || !fs.existsSync(backup)) throw new Error('找不到备份文件')
  const dir = path.dirname(experiencesFile)
  const manifest = readManifest(backup)
  const pre = eventsBackup || (manifest && manifest.eventsBackup) || (backup + '.events')
  // 没有 manifest 的旧备份：只能看事件备份在不在
  const hadEvents = manifest ? Boolean(manifest.hadEvents) : fs.existsSync(pre)
  if (hadEvents && !fs.existsSync(pre)) incomplete(pre, '不见了', 'is missing')

  // 拿整库写锁：从看到换，中间不能再有新写的落进要被换掉的那份里
  return withWriteLock(dir, () => {
    const known = contentsOf(kind, backup, hadEvents ? pre : '', eventsFile)
    checkWithdrawn(dir, known)
    const { newer, back } = compare(kind, known, experiencesFile, eventsFile)
    // 清单是备份的最后一步：没有清单、现用的又比备份多，分不清是没拷全还是后来写的
    if (newer && !manifest) incomplete(backup, '旁边没有清单，现用的比它多出 ' + newer.zh, 'has no manifest next to it, and the current files hold more: ' + newer.en)
    if (newer && !force) stop('ROLLBACK_NEWER_WRITES',
      '现用的比备份多出 ' + newer.zh + '，多半是迁移开始以后写的；回滚会把它们挪出去，读不到。两个迁移都跑过的，先退后跑的那个，别加 force。不是的话，直接再跑一次迁移就好；真要退回去，加上 force: true。',
      'the current files hold more than the backup: ' + newer.en + ', most likely written after the migration started. Rolling back would move them aside, where they cannot be read. If you ran both migrations, roll back the later one first; do not use force for that. Otherwise just run the migration again, or pass force: true to roll back anyway.')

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
      // 照挪开的数：看过以后、换掉之前，不拿锁的进程还可能写了几条
      const { newer: left } = compare(kind, known, movedExperiencesTo, movedTo)
      const warning = [
        left && '备份里没有的 ' + left.zh + '，现在只在挪开的文件里，读不到。（' + left.en + ' are not in the backup. They are now only in the moved files and cannot be read.）',
        back && '回滚带回了 ' + back.zh + '，回滚前的文件里没有，也没有撤回记录。可能是手工删过的，请核对。（Rollback restored ' + back.en + ' absent from the current files with no withdrawal record. Please check for manual deletions.）'
      ].filter(Boolean).join(' ')
      return {
        ok: true, restoredEvents: hadEvents, movedTo, movedExperiencesTo,
        ...(left ? { onlyInMoved: { ...left.count, files: left.files } } : {}),
        ...(back ? { onlyInBackup: back.count } : {}),
        ...(warning ? { warning } : {})
      }
    } catch (error) {
      // 两份要么都换，要么都不换：经历换了、事件没换，同一条后记会出现两次
      const stuck = undo.reverse().filter((back) => { try { back(); return false } catch { return true } })
      if (stuck.length) throw new Error('回滚做到一半失败，也没能放回去：现在的文件在旁边的 *.rolled-back-' + time + '，请人工改回原名。（rollback stopped halfway; the current files are next to the originals）', { cause: error })
      throw error
    }
  })
}
