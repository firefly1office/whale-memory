#!/usr/bin/env node
// 把经历行里的 later 数组迁移成 later-events.jsonl 事件
// 默认 dry-run；--apply 才写盘。写前备份，写后做等价校验，不一致就回滚。
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { copyDown, writeManifest, rollback as rollbackFromBackup } from './lib/migration-backup.mjs'
import { withFileLock, withWriteLock, writeFileAtomic } from '../packages/core/lib/file-lock.js'
import { eventsFile } from '../packages/core/lib/later-events.js'
import { loadAll } from '../packages/core/lib/self-experience.js'
import { buildIdentityTable, classifyRow } from '../packages/core/lib/identity.js'
import * as tombstones from '../packages/core/lib/tombstones.js'
import { decodeUtf8 } from '../packages/core/lib/entry-input.js'
import { envDataDir } from '../packages/core/lib/env.js'
import { isMainModule } from './lib/is-main.mjs'
import { parseFlags } from '../packages/core/lib/ops/flags.js'
import { replaceIf, putBefore, leftovers, patiently } from './lib/replace-file.mjs'

const EXPERIENCES = 'self-experience.jsonl'
// 迁移回执：迁移往事件文件里写过哪几条。事件文件和经历文件是先后两次换上去的，断在中间，同一条后记两边各有一份；
// 重跑靠它认出事件文件里哪几条是自己写的，抵掉行内那一份。所以换文件之前就要落盘，断在哪一步都查得到。
// 没有回执时宁可留两条（来源不明的重复），也不能吞掉一条独立写下的后记。
// 只记 id、指纹和条数，不记原话：撤回管不到这份文件。
const RECEIPT = 'later-events-migration-receipt.json'

const sha256 = (data) => createHash('sha256').update(data).digest('hex')

function memDir(dataDir) {
  return path.join(dataDir, 'plugin-data', 'biomimetic-memory')
}

function readRows(dataDir) {
  const file = path.join(memDir(dataDir), EXPERIENCES)
  let raw = ''
  try {
    raw = decodeUtf8(fs.readFileSync(file))
  } catch (error) {
    // 只有"还没有经历文件"能当成空库；权限/磁盘错误必须停下来，不能报"成功、0 条"。
    if (error?.code === 'ENOENT') return { rows: [], file }
    throw new Error('经历文件读不出来：' + String(error?.message || error))
  }
  if (raw === null) throw new Error(NOT_TEXT)
  const rows = []
  for (const line of raw.split('\n')) {
    if (!line.trim()) continue
    try { rows.push(JSON.parse(line)) } catch { throw new Error('经历文件里有坏行，先修好再迁移。') }
  }
  return { rows, file, raw }
}

// 按 UTF-8 硬读再写回去，坏掉的字节会变成 U+FFFD，原来是什么就看不出来了
const NOT_TEXT = '经历文件或事件文件里有不是 UTF-8 的字节，先修好再迁移。（the data is not valid UTF-8）'

const stamp = () => new Date().toISOString().replace(/[:.]/g, '-').slice(0, 23)

export function plan({ dataDir }) {
  const { rows } = readRows(dataDir)
  const events = []
  const invalid = []
  const skipped = []
  for (const r of rows) {
    if (!classifyRow(r).ok) { invalid.push({ id: String(r?.id || ''), reason: '没有 id 或经历行不合格' }); continue }
    const list = Array.isArray(r.later) ? r.later : []
    if (!list.length) continue
    const id = String(r.id || '').trim()
    // 没有 id 的行不能迁移：事件必须能挂回某条经历，否则校验必然失败。
    // 在写盘之前就把它们挑出来，避免"写了一半再回滚"。
    if (!id) { invalid.push({ day: String(r.day || ''), laterCount: list.length }); continue }
    if (/[\u0000-\u001F\u007F\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/.test(String(r.id))) {
      invalid.push({ id: String(r.id), reason: 'id 含控制/零宽字符，先修好再迁移' }); continue
    }
    if (String(r.id) !== String(r.id).trim()) {
      invalid.push({ id: String(r.id), reason: 'id 首尾有空白，先修好再迁移' }); continue
    }
    // 行内后记缺 at 时迁移会借用经历时间：asOf 会提前看到它。
    // 时间未知就整行保留在原文件里，行为不变。
    if (list.some((l) => l && l.thought && !l.at)) { skipped.push({ id, reason: '行内后记缺 at，保留原样' }); continue }
    for (const l of list) {
      if (!l || !l.thought) continue
      const event = {
        id,
        at: String(l.at || r.at || new Date().toISOString()),
        day: String(l.day || r.day || ''),
        thought: String(l.thought),
        reason: String(l.reason || '')
      }
      // feeling 是她后来再想起时的感觉；迁移必须原样带过去，不能丢。
      if (Array.isArray(l.feeling) && l.feeling.length) event.feeling = l.feeling.map(String)
      events.push(event)
    }
  }
  // 重复 ID（哪怕原文完全相同）会让两条经历互相读到对方的后记
  const seenIds = new Set()
  for (const r of rows) {
    const id = String(r.id || '').trim()
    if (!id) continue
    if (seenIds.has(id)) invalid.push({ id, reason: '重复的经历 id（后记会串到另一条）' })
    else seenIds.add(id)
  }

  // 规范化后相同的 id 会指向同一条事件，无法安全归属
  const byNorm = new Map()
  const dup = new Set()
  for (const r of rows) {
    const id = String(r.id || '').trim()
    if (!id) continue
    const norm = id.normalize('NFC')
    if (byNorm.has(norm) && byNorm.get(norm) !== String(r.id)) dup.add(norm)
    else byNorm.set(norm, String(r.id))
  }
  if (dup.size) invalid.push({ reason: '规范化后重复的 id：' + [...dup].join(', '), dup: [...dup] })
  return { rows, events, invalid, skipped }
}

// 每条事件的全字段签名：字段不同就是不同事件，自然日不同也不能合并。
const sigOf = (e) => JSON.stringify({
  at: String(e.at || ''),
  day: String(e.day || ''),
  thought: String(e.thought || ''),
  reason: String(e.reason || ''),
  feeling: Array.isArray(e.feeling) ? e.feeling.map(String) : []
})

// 回执里作数的几项：[{ id, hash, count, others }]。count 是迁移写过几条，others 是事件文件里一模一样、但不是迁移写的有几条。
// 0.46.0 和更早的回执记着原话、没有 others，说不清哪几条是别处来的：两份文件都还是写回执时的样子才作数。
function claimsOf(raw, { sourceHash, eventsHash }) {
  let receipt = null
  try { receipt = JSON.parse(raw) } catch { /* 回执坏了就当没有：只影响抵扣，不影响安全 */ }
  if (!receipt || !Array.isArray(receipt.events)) return []
  const whole = (n, min) => Number.isSafeInteger(n) && n >= min
  if (receipt.version === 3) return receipt.events.filter((e) => e && e.id && typeof e.hash === 'string' && whole(e.count, 1) && whole(e.others, 0))
  if (!receipt.eventsHash || receipt.eventsHash !== eventsHash || receipt.sourceHash !== sourceHash) return []
  return receipt.events.filter((e) => e && e.id).map((e) => ({ id: e.id, hash: sha256(sigOf(e)), count: 1, others: 0 }))
}

const tally = (keys) => {
  const counts = new Map()
  for (const k of keys) counts.set(k, (counts.get(k) || 0) + 1)
  return counts
}

export function migrate({ dataDir, apply = false, backupDir = '' }) {
  let rows, file, events, invalid, skipped, rawText
  try {
    ({ rows, file, raw: rawText } = readRows(dataDir))
    ;({ events, invalid, skipped } = plan({ dataDir }))
  } catch (error) {
    // 读不了就明确失败：不能回退成"空库、成功迁移 0 条"。
    return { ok: false, error: String(error?.message || error) }
  }
  if (invalid.length) {
    return { ok: false, error: '有 ' + invalid.length + ' 条经历没有 id，不能迁移（先在经历里补 id 再跑）。', invalid, experiences: rows.length }
  }
  if (!apply) return { ok: true, dryRun: true, experiences: rows.length, eventsToCreate: events.length }
  if (!events.length) return { ok: true, dryRun: false, experiences: rows.length, eventsCreated: 0, skipped }

  // 整库写锁要包住「复核」和「换文件」：库的写者写经历时等的是这一把，只拿事件锁挡不住它们
  return withWriteLock(memDir(dataDir), () => applyMigration({ dataDir, backupDir, rows, file, rawText, events, skipped }), { create: true })
}

function applyMigration({ dataDir, backupDir, rows, file, rawText, events, skipped }) {
  const dir = memDir(dataDir)
  const bakDir = backupDir || path.join(dataDir, 'backups')
  fs.mkdirSync(bakDir, { recursive: true })
  const backup = path.join(bakDir, 'self-experience-pre-later-events-' + stamp() + '.jsonl')
  copyDown(file, backup)

  const ev = eventsFile(dir)
  const eventsExisted = fs.existsSync(ev)
  const existing = eventsExisted ? decodeUtf8(fs.readFileSync(ev)) : ''
  if (existing === null) return { ok: false, error: NOT_TEXT }
  const eventsBackup = eventsExisted ? backup + '.events' : ''
  if (eventsExisted) copyDown(ev, eventsBackup)
  writeManifest(backup, { eventsBackup })

  const experiencesText = rawText
  const receiptFile = path.join(dir, RECEIPT)
  const receiptBefore = fs.existsSync(receiptFile) ? fs.readFileSync(receiptFile, 'utf8') : null

  const existingEvents = []
  for (const line of existing.split('\n')) {
    if (!line.trim()) continue
    try {
      const r = JSON.parse(line)
      if (r && r.id && r.thought) existingEvents.push(r)
    } catch { /* 已有坏行原样保留，不参与抵扣 */ }
  }
  // 旧后记可能挂在 formerId 上；读取时两条 id 会合并到同一条经历。
  // 抵扣与校验都按"当前 id"归并，否则合法旧 id 会被误判成缺一条。
  // 与读取端同一套规则：显式 id 优先；formerId 只有在不是任何一条的当前 id 时才作别名。
  const identityTable = buildIdentityTable(rows, tombstones.readAll(memDir(dataDir)).rows)
  const ownerKey = (id) => {
    const hit = identityTable.resolve(String(id))
    return hit.kind === 'found' ? hit.cur : String(id)
  }

  // 按条数抵，不看两份文件变没变过：断了以后、重跑之前，宿主接着写、撤回别的经历、跑另一个迁移都不碍事。
  // 事件文件里这条有几份，减去不是迁移写的，剩下的才是迁移写的；一份最多抵一条行内后记，
  // 两条相同的行内后记不能被同一条已有事件一起抵掉。
  const keyOf = (id, hash) => JSON.stringify([ownerKey(id), hash])
  const noteKey = (e) => keyOf(e.id, sha256(sigOf(e)))
  const inFile = tally(existingEvents.map(noteKey))
  const claimed = new Map()
  for (const e of claimsOf(receiptBefore, { sourceHash: sha256(fs.readFileSync(file)), eventsHash: eventsExisted ? sha256(fs.readFileSync(ev)) : '' })) {
    const k = keyOf(e.id, e.hash)
    const one = claimed.get(k) || { count: 0, others: 0 }
    claimed.set(k, { count: one.count + e.count, others: one.others + e.others })
  }
  const ours = new Map()
  for (const [k, { count, others }] of claimed) {
    const n = Math.min(count, (inFile.get(k) || 0) - others)
    if (n > 0) ours.set(k, n)
  }
  const firstOf = new Map()
  for (const e of events) if (!firstOf.has(noteKey(e))) firstOf.set(noteKey(e), { id: e.id, at: e.at })
  const left = new Map(ours)
  const fresh = events.filter((e) => {
    const k = noteKey(e)
    const n = left.get(k) || 0
    if (n) left.set(k, n - 1)
    return !n
  })
  const matched = events.length - fresh.length

  const adding = tally(fresh.map(noteKey))
  // 写完以后，比行内该有的还多：事件文件里本来就有一字不差的，又查不到是不是迁移写的。两份都留着，说出是哪几条，由人看
  const unsure = []
  for (const [k, n] of tally(events.map(noteKey))) {
    const extra = (inFile.get(k) || 0) + (adding.get(k) || 0) - n
    if (extra > 0) unsure.push({ ...firstOf.get(k), extra })
  }
  const doubled = unsure.reduce((sum, x) => sum + x.extra, 0)
  const doubts = doubled ? {
    unsure,
    warning: '有 ' + doubled + ' 条后记认不出是不是同一条，多留了一份，没有删：行内的和事件文件里原来就有的一字不差，多半是上次迁移断在半路写进去的，可没有凭据。是哪几条见 unsure。看过确实是同一条的，停掉写入，到 later-events.jsonl 里把一模一样的行删掉 extra 那么多行。'
      + '（' + doubled + ' later note(s) were kept twice: the inline note and one already in the event file are identical, and there is no record of whether an interrupted migration wrote it. See unsure. If they are the same note, stop all writers and delete that many of the identical lines (extra) from later-events.jsonl.）'
  } : {}
  const nextReceipt = JSON.stringify({
    version: 3,
    updatedAt: new Date().toISOString(),
    events: [...new Set([...ours.keys(), ...adding.keys()])].map((k) => {
      const [id, hash] = JSON.parse(k)
      const mine = ours.get(k) || 0
      return { id, hash, count: mine + (adding.get(k) || 0), others: (inFile.get(k) || 0) - mine }
    })
  }) + '\n'

  // 任何一步失败都把两份文件恢复原样，并核对回滚本身是否成功。
  // 事件文件"原本存在但为空"也要恢复成空文件，不能当成没有文件删掉。
  const restoreBoth = ({ experiences = true, events = true } = {}) => {
    const restored = { experiences: false, events: false, receipt: false, conflicts: [] }
    // 只撤自己写的那一段：别的进程后来追加的留着，整份改过的不动，旧备份不能盖掉别人刚写的数据。
    const back = (name, target, wrote, before) => {
      try {
        const ok = putBefore(target, wrote, before)
        if (!ok) restored.conflicts.push(name + '已被其它进程改动，未覆盖')
        return ok
      } catch { return false /* 记在结果里 */ }
    }
    if (experiences) restored.experiences = back('经历文件', file, wroteExperiences, experiencesText)
    if (events) restored.events = back('事件文件', ev, wroteEvents, eventsExisted ? existing : null)
    // 事件文件没放回去，回执就得留着：写进去的那几条还在里面，重跑要靠它认
    if (!events || restored.events) restored.receipt = putReceiptBack()
    return restored
  }
  const putReceiptBack = () => {
    try {
      if (receiptBefore === null) fs.rmSync(receiptFile, { force: true })
      else if (wroteReceipt) patiently(() => writeFileAtomic(receiptFile, receiptBefore))
      return true
    } catch { return false /* 留着也不碍事：事件文件里没有它说的那几条，就什么都不抵 */ }
  }

  // 迁移后的预期视图：已有事件 + 这次真正要写入的 fresh；同一时间戳时 fresh 在前。
  const viewAfter = new Map()
  const skippedIdsForView = new Set((skipped || []).map((s) => s.id))
  for (const r of rows) {
    const id = String(r.id || '')
    if (!id) continue
    const existingForId = existingEvents.filter((e) => ownerKey(e.id) === id)
    const freshForId = fresh.filter((e) => ownerKey(e.id) === id)
    const keptInline = skippedIdsForView.has(id)
      ? (Array.isArray(r.later) ? r.later.filter(Boolean) : [])
      : []
    const items = [
      ...keptInline.map((e) => ({ sig: sigOf(e), at: String(e.at || ''), kind: 0 })),
      ...freshForId.map((e) => ({ sig: sigOf(e), at: String(e.at || ''), kind: 0 })),
      // 已有事件保持真实文件行序；formerId 不能在同刻被排到当前 id 后面。
      ...existingForId.map((e) => ({ sig: sigOf(e), at: String(e.at || ''), kind: 1 }))
    ]
    items.sort((a, b) => (a.at === b.at ? a.kind - b.kind : a.at.localeCompare(b.at)))
    viewAfter.set(id, items.map((x) => x.sig))
  }
  // 换上去的内容；没换就是 null
  let wroteReceipt = false
  let wroteEvents = null
  let wroteExperiences = null
  let swappedEvents = null

  try {
    return withFileLock(ev + '.lock', () => {
      try {
      const beforeWrite = fs.existsSync(ev) ? fs.readFileSync(ev, 'utf8') : ''
      if (fs.readFileSync(file, 'utf8') !== experiencesText) {
        const err = new Error('经历文件在迁移期间被追加/修改（可能有并发写入），已停止')
        err.code = 'CONCURRENT_WRITE'
        throw err
      }
      if (beforeWrite !== existing) {
        const err = new Error('事件文件在迁移期间被改动（可能有并发写入），已停止')
        err.code = 'CONCURRENT_WRITE'
        throw err
      }

      if (fresh.length) {
        // 事件文件按时间插入，而不是整批追加：同一时间戳时，行内后记原本在事件之前，
        // 追加到末尾会把"现在怎么想"从后一条换成前一条。
        const items = []
        for (const line of existing.split('\n')) {
          if (!line.trim()) continue
          let at = ''
          try { const r = JSON.parse(line); if (r?.at) at = String(r.at) } catch { /* 坏行保留 */ }
          items.push({ line, at, kind: 1, seq: items.length })
        }
        fresh.forEach((e, i) => items.push({ line: JSON.stringify(e), at: String(e.at || ''), kind: 0, seq: i }))
        items.sort((a, b) => (a.at === b.at ? (a.kind - b.kind || a.seq - b.seq) : a.at.localeCompare(b.at)))
        const body = items.map((x) => x.line).join('\n') + '\n'
        patiently(() => writeFileAtomic(receiptFile, nextReceipt))
        wroteReceipt = true
        swappedEvents = replaceIf(ev, existing, body)
        if (!swappedEvents.ok) {
          const err = new Error('事件文件在迁移期间被改动（可能有并发写入），已停止')
          err.code = 'CONCURRENT_WRITE'
          throw err
        }
        wroteEvents = body
      }

      // 去掉行内 later（缺 at 的行整行保留，行为不变）
      const skippedIds = new Set((skipped || []).map((s) => s.id))
      const nextRows = rows.map((r) => {
        if (skippedIds.has(String(r.id || ''))) return r
        const { later, ...rest } = r
        void later
        return rest
      })
      // 不拿锁的写者（旧版本、宿主自己追加）锁挡不住：换之前核快照，变了就停；核完到换上去之间追加的，接到新文件后面。
      const nextRecords = nextRows.map((r) => JSON.stringify(r)).join('\n') + '\n'
      const swapped = replaceIf(file, experiencesText, nextRecords)
      if (!swapped.ok) {
        const err = new Error('经历文件在迁移期间被追加/修改（可能有并发写入），已停止')
        err.code = 'CONCURRENT_WRITE'
        throw err
      }
      wroteExperiences = nextRecords

      // 校验：按当前 id 比较完整字段、条数，以及**顺序**。
      const after = new Map()
      // 预期按全部记录算，校验也得按全部记录读（0.43 起默认视图挡封存的，那样封存记录的后记会被当成「丢了」）
      for (const r of loadAll(dir, { allowSealCorrupt: true, includeSealed: true, reason: 'migration:verify-later' })) {
        after.set(String(r.id), (r.later || []).map(sigOf))
      }
      const diffs = []
      for (const [id, want] of viewAfter) {
        const got = after.get(id) || []
        const n = Math.max(want.length, got.length)
        for (let i = 0; i < n; i += 1) {
          if (want[i] !== got[i]) diffs.push({ id, index: i + 1, field: 'poster' })
        }
      }
      if (diffs.length) {
        const err = new Error('校验不一致')
        err.missing = diffs
        throw err
      }

      return { ok: true, dryRun: false, experiences: rows.length, eventsCreated: fresh.length, eventsMatched: matched, ...doubts, skipped, backup, eventsBackup, ...leftovers(swappedEvents, swapped) }
      } catch (error) {
        // 持锁期间回滚已替换的文件：锁一旦放开，宿主可能立刻追加，旧备份会覆盖它。
        if (wroteEvents !== null || wroteExperiences !== null) {
          error.restored = restoreBoth({ events: wroteEvents !== null, experiences: wroteExperiences !== null })
        } else if (wroteReceipt) putReceiptBack()
        throw error
      }
    })
  } catch (error) {
    // 没有写过任何正式文件时不回滚：回滚用的是旧备份，会覆盖并发写者刚追加的内容。
    if (error && error.restored) {
      return { ok: false, error: String(error.message || error), missing: error.missing, restored: error.restored, backup, eventsBackup }
    }
    const wroteEventsNow = wroteEvents !== null
    const wroteExperiencesNow = wroteExperiences !== null
    if (!wroteEventsNow && !wroteExperiencesNow) {
      return { ok: false, error: String(error?.message || error), code: error?.code, backup, eventsBackup }
    }
    const restored = restoreBoth({ events: wroteEventsNow, experiences: wroteExperiencesNow })
    return {
      ok: false,
      error: '迁移中途失败（' + String(error?.code || error?.message || error) + '），已回滚两份文件：'
        + (restored.experiences ? '经历已恢复' : '经历恢复失败') + '；' + (restored.events ? '事件已恢复' : '事件恢复失败'),
      missing: error?.missing,
      restored,
      backup,
      eventsBackup
    }
  }
}

// 可以重复回滚：备份不删，现在的文件只挪开不删。备份不全、后来撤回过、后来又写过的会抛错，一个字节不动；
// 只有「又写过」能用 force: true 照样回滚（见 lib/migration-backup.mjs）
export function rollback({ dataDir, backup, eventsBackup = '', force = false }) {
  const dir = memDir(dataDir)
  const out = rollbackFromBackup({ kind: 'later', experiencesFile: path.join(dir, EXPERIENCES), eventsFile: eventsFile(dir), backup, eventsBackup, force })
  try { fs.rmSync(path.join(dir, RECEIPT), { force: true }) } catch { /* 清不掉不影响回滚结果 */ }
  return out
}

if (isMainModule(import.meta.url)) {
  let args = null
  try {
    args = parseFlags(process.argv.slice(2), { values: ['data', 'backup-dir'], switches: ['apply', 'dry-run'] })
    if (args.apply && args['dry-run']) throw new Error('Use either --apply or --dry-run（--apply 和 --dry-run 只能写一个）')
  } catch (e) {
    console.error(e.message)
    process.exit(2)
  }
  if (args.help) {
    console.log('用法：node tools/migrate-later-events.mjs --data <数据根目录> [--apply] [--backup-dir <目录>]\n默认只看不写（写上 --dry-run 也一样），--apply 才写盘；不给 --data 就用 THEN_LATER_DATA_DIR，再没有就用当前目录。')
    process.exit(0)
  }
  try {
    const dataDir = path.resolve(args.data || envDataDir() || process.cwd())
    const out = migrate({ dataDir, apply: Boolean(args.apply), backupDir: args['backup-dir'] || '' })
    console.log(JSON.stringify(out, null, 2))
    process.exitCode = out.ok ? 0 : 1
  } catch (e) {
    console.error(String(e && e.message ? e.message : e))
    process.exitCode = 1
  }
}