#!/usr/bin/env node
// 通用 CLI 适配层：任何能执行命令的 agent（DSH、自建、其他框架）都能用
// 用法：node memory-cli.mjs <命令> [参数]，输出 JSON 到 stdout
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import * as exp from './core/lib/self-experience.js'
import { explainRecall } from './core/lib/recall-explain.js'
import { recallDetail } from './core/lib/detail-recall.js'
import { recallLocal } from './core/lib/local-recall.js'
import { layers, readLayers } from './core/lib/memory-layers.js'
import { localEmbedder, recallDual } from './core/lib/dual-recall.js'
import * as mem from './core/lib/self-memory.js'
import * as waking from './core/lib/waking.js'
import * as prompt from './core/lib/self-prompt.js'
import * as settings from './core/lib/self-settings.js'
import * as laterEvents from './core/lib/later-events.js'
import * as recallEvents from './core/lib/recall-events.js'
import * as unfinishedEvents from './core/lib/unfinished-events.js'
import * as sealEvents from './core/lib/seal-events.js'
import * as recapLib from './core/lib/recap.js'
import * as linkEvents from './core/lib/link-events.js'
import * as chapterEvents from './core/lib/chapter-events.js'
// 事实事件（S1 起）：doctor 也要看得见它的坏行——否则 erase 因它整次拒绝时，体检还会说"没有坏行"。
// 文件不存在时 readAll 返回 { rows: [], bad: 0 }，老目录照常体检。
import * as factKey from './core/lib/fact-key.js'
import * as book from './core/lib/book.js'
import { storageEntry } from './core/lib/storage-entries.js'
import { classifyName } from './core/lib/storage-files.js'
import * as archive from './core/lib/archive.js'
import * as unsaid from './core/lib/unsaid.js'
import * as imagined from './core/lib/imagined.js'
import { NOT_AN_EXPERIENCE } from './core/lib/imagined-mark.js'
import { parseAsOf } from './core/lib/as-of.js'
import { changedSince } from './core/lib/changed.js'
import { writeFailure } from './core/lib/write-receipt.js'
import { jsonText } from './core/lib/stored-lines.js'
import { refsUpdatedOf } from './core/lib/refs-updated.js'
import { BLANK_DATA, parseCliArgs, CLI_FLAGS, positionalArgs } from './core/lib/entry-input.js'
import { envDataDir, otherHomeWithMemories, readEnv } from './core/lib/env.js'

const WEIGHTS = new Set(['important', 'normal', 'minor'])

let options = new Map()
function arg(name, fallback = null) {
  return options.get(name) ?? fallback
}

// --limit 必须是非负整数：0 表示一条都不要，负数直接拒绝（不能变成“全部”）
function limitArg(name, fallback) {
  const v = arg(name, null)
  if (v === null) return fallback
  if (!/^\d+$/.test(v)) throw new Error('--' + name + ' must be a non-negative integer（--' + name + ' 必须是非负整数）')
  return Number(v)
}

function weightArg() {
  const w = arg('weight', 'normal') || 'normal'
  if (!WEIGHTS.has(w)) throw new Error('--weight must be important / normal / minor（--weight 只能是 important / normal / minor）')
  return w
}

function out(obj) {
  console.log(jsonText(obj, 2))
  if (obj.ok === false) process.exitCode = 1
}

// 打包与恢复的实现在核心库 archive.js（备份工具、恢复检查也用同一份）
function doExport(outArg, memDir = MEM_DIR) { return archive.exportArchive(memDir, outArg) }
function doImport(fromArg, force, memDir = MEM_DIR, allowRestoringWithdrawnOrSealed = false) {
  return archive.importArchive(fromArg, memDir, { force, allowRestoringWithdrawnOrSealed })
}

// 彻底忘掉：列出/删除所有可能还留着原文的地方
// 默认只列不删；--yes true 才动手。导出目录不在数据根下，只提示，不替人删。
function doPurge(yes) {
  const targets = []
  const add = (p, label) => { if (fs.existsSync(p)) targets.push({ path: p, label }) }
  add(MEM_DIR, '记忆目录')
  const parent = path.dirname(MEM_DIR)
  if (fs.existsSync(parent)) {
    for (const e of fs.readdirSync(parent)) {
      if (e.startsWith('biomimetic-memory.pre-import-')) add(path.join(parent, e), '导入前备份')
    }
  }
  const bak = path.join(DATA, 'backups')
  if (fs.existsSync(bak)) {
    for (const e of fs.readdirSync(bak)) {
      if (/^self-experience-pre-(later|recall)-events-.*\.jsonl(\.(events|manifest\.json))?$/.test(e)) {
        add(path.join(bak, e), '迁移备份')
      }
    }
  }
  const listed = targets.map((t) => ({ path: t.path, label: t.label }))
  // 搬过家的人：清了这一份，另一个默认位置里那份还在，下次启动会用回它
  const other = otherHomeWithMemories(DATA)
  const more = other ? '另一个默认位置里还有一份记忆，没有动它。清空以后，下次不写目录启动 MCP 服务就会用它。也不要了，就自己删掉：' + other : ''
  if (!yes) return { ok: true, dryRun: true, targets: listed, note: '导出目录在数据根之外，不在这里处理，请自行确认。' + more }
  try {
    const linked = removeTargets(targets)
    const note = linked ? '已清理联接指向的库文件，保留联接和无关文件；导出的备份目录请自行清理。' : '已删除上面这些；导出的备份目录请自行清理。'
    return { ok: true, removed: targets.length, targets: listed, note: note + more }
  } catch (cause) {
    throw new Error('Purge incomplete. Check the remaining memory files（没有清干净，请检查残留的库文件）', { cause })
  }
}

function removeTargets(targets) {
  const linked = fs.lstatSync(MEM_DIR, { throwIfNoEntry: false })?.isSymbolicLink()
  const real = linked && fs.realpathSync.native(MEM_DIR)
  // 联接指到的目录可能还放着别人的文件。只删盘点认得的库文件，遇到库内链接不追删。
  const entries = () => fs.readdirSync(real, { withFileTypes: true }).filter((entry) => {
    const { type, hit } = storageEntry(real, entry)
    if ((hit && type === 'link') || (!hit && classifyName(entry.name))) throw new Error('Unexpected memory entry')
    return hit
  })
  for (const t of targets) {
    if (linked && t.path === MEM_DIR) {
      for (const e of entries()) fs.rmSync(path.join(real, e.name), { recursive: true, force: true })
    } else fs.rmSync(t.path, { recursive: true, force: true })
  }
  if (linked && (fs.realpathSync.native(MEM_DIR) !== real || entries().length)) throw new Error('Unexpected memory entry')
  for (const t of targets) {
    if (linked && t.path === MEM_DIR) continue
    if (fs.lstatSync(t.path, { throwIfNoEntry: false })) throw new Error('Unexpected memory entry')
  }
  return linked
}

// 能力层体检：不是“文件在不在”，是真的写进去、读回来、导出去、再导回来
// 只读真实数据；所有写入都发生在临时目录
function doDoctor() {
  const checks = []
  const add = (name, fn) => {
    try {
      const r = fn()
      checks.push({ name, ok: Boolean(r.ok), detail: String(r.detail || '') })
    } catch (e) {
      checks.push({ name, ok: false, detail: String((e && e.message) || e) })
    }
  }

  add('数据目录', () => {
    if (!fs.existsSync(MEM_DIR)) return { ok: true, detail: '还没有数据（首次使用正常）：' + MEM_DIR }
    // 体检报的是库里的总条数（含封存的），走全量视图并写明用途
    const rows = exp.loadAll(MEM_DIR, { includeSealed: true, reason: 'cli:doctor-count' })
    return { ok: true, detail: MEM_DIR + '，' + rows.length + ' 条经历' }
  })

  add('事件文件可解析', () => {
    if (!fs.existsSync(MEM_DIR)) return { ok: true, detail: '没有数据目录，跳过' }
    const bad = [laterEvents, recallEvents, unfinishedEvents, sealEvents, linkEvents, chapterEvents, factKey].reduce((n, m) => n + m.readAll(MEM_DIR, { includeSealed: true, reason: 'cli:doctor-bad-lines' }).bad, 0) + unsaid.badLines(MEM_DIR)
    return { ok: bad === 0, detail: bad === 0 ? '没有坏行' : '有 ' + bad + ' 行解析失败' }
  })

  // 想象的抽屉（0.40）单列一项：只有抽屉坏了时，别让人以为是经历或事件文件坏了。只给个数
  add('想象抽屉可解析', () => {
    if (!fs.existsSync(MEM_DIR)) return { ok: true, detail: '没有数据目录，跳过' }
    const bad = imagined.badLines(MEM_DIR)
    // 0.41：顺带报文件大小（只看大小，不数条数）；太大只提醒，不判失败
    // （示例插件不带 lib/ops，这里不引 inventory 的 formatBytes，就地换算成 MB）
    const mb = (n) => (n / (1024 * 1024)).toFixed(1) + ' MB'
    const bytes = imagined.drawerBytes(MEM_DIR)
    const big = bytes > imagined.LIMITS.warnBytes
      ? '；文件已经 ' + mb(bytes) + '，超过 ' + mb(imagined.LIMITS.warnBytes) + '，多半有循环或脚本在往里写（见 docs/pitfalls.md「想象抽屉太大」）'
      : bytes ? '；文件 ' + mb(bytes) : ''
    return { ok: bad === 0, detail: (bad === 0 ? '没有认不出的行' : '有 ' + bad + ' 行认不出来（抽屉在修好之前不读也不写）') + big }
  })

  add('写入→读回（临时目录）', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'then-later-doctor-'))
    try {
      const memDir = path.join(tmp, 'mem')
      const row = exp.addExperience(memDir, { text: '体检探针：读完灯塔那一章', unfinished: '想知道船回来没有', feeling: ['闷'] })
      // 截在这条刚写下的那一刻；后面的后记、结案必须晚于它，同一毫秒就稍等一下
      const before = row.at
      while (Date.now() <= Date.parse(before)) { /* 等到下一毫秒 */ }
      exp.reviseExperience(memDir, { id: row.id, thought: '船回来了', feeling: ['松了口气'] })
      exp.setUnfinishedState(memDir, { id: row.id, choice: 'done' })
      const echo = exp.addExperience(memDir, { text: '体检探针：回想', refs: [row.id] })
      const view = exp.currentView(memDir, row.id)
      const past = exp.currentView(memDir, row.id, { asOf: before })
      const hit = exp.recall(memDir, '灯塔', { limit: 1 })
      exp.setSealed(memDir, { id: echo.id, sealed: true })
      const sealedGone = exp.recall(memDir, '回想', { limit: 3 }).every((r) => r.id !== echo.id)
      // 封存默认就挡（点名也读不到）；明说用途才读得到，而且东西还在
      const sealedKept = !exp.currentView(memDir, echo.id) && Boolean(exp.currentView(memDir, echo.id, { includeSealed: true, reason: 'cli:doctor-probe' }))
      const ok = view && view.later.length === 1 && view.later[0].feeling && view.unfinishedState && view.unfinishedState.choice === 'done' &&
        hit.length === 1 && (view.citedBy || []).some((c) => c.id === echo.id) &&
        past && past.later.length === 0 && !past.unfinishedState && sealedGone && sealedKept
      return { ok: Boolean(ok), detail: ok ? '写入、后记与感觉、结案、出处、翻回那天、封存、召回都通过' : '读回的内容不完整' }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  })

  add('出处完整', () => {
    if (!fs.existsSync(MEM_DIR)) return { ok: true, detail: '没有数据目录，跳过' }
    const missing = exp.loadAll(MEM_DIR, { includeSealed: true, reason: 'cli:doctor-refs' }).flatMap((r) => (r.refsInfo || []).filter((x) => x.missing).map((x) => r.id + ' → ' + x.id))
    return { ok: missing.length === 0, detail: missing.length ? '有 ' + missing.length + ' 处出处指向找不到的经历（可能是只恢复了部分文件）：' + missing.slice(0, 5).join('，') : '每条回想引用的经历都在' }
  })

  add('导出→导入（临时目录）', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'then-later-doctor-'))
    try {
      const memDir = path.join(tmp, 'mem')
      const row = exp.addExperience(memDir, { text: '体检探针：导出导入' })
      const out = path.join(tmp, 'out')
      fs.mkdirSync(out, { recursive: true })
      const e = doExport(out, memDir)
      const memDir2 = path.join(tmp, 'mem2')
      doImport(e.dir, false, memDir2)
      const back = exp.currentView(memDir2, row.id)
      return { ok: Boolean(back && back.then.text === '体检探针：导出导入'), detail: back ? '导出包能完整导回' : '导回后找不到那条经历' }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  })

  add('醒来白名单', () => {
    const ok = waking.isPrivateKey('private_100000000') && waking.isPrivateKey('local:owner') && !waking.isPrivateKey('group:100000001')
    return { ok, detail: ok ? '私聊放行、群聊拦截' : '白名单判断不对' }
  })

  // 没说出口的抽屉：只有私聊里的 list 能看到；召回、醒来、read、书都看不到，群聊拒绝
  add('抽屉不外露（临时目录）', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'then-later-doctor-'))
    try {
      const root = path.join(tmp, 'data')
      const memDir = path.join(root, 'plugin-data', 'biomimetic-memory')
      exp.addExperience(memDir, { text: '体检探针：今天读了灯塔' })
      const probe = '体检探针抽屉原文'
      const left = unsaid.leaveUnsaid(memDir, { chatKey: 'local:owner', kind: 'draft', text: probe })
      const seenBy = []
      if (JSON.stringify(exp.recall(memDir, probe, { mode: 'loose', limit: 5 })).includes(probe)) seenBy.push('recall')
      if (JSON.stringify(exp.loadAll(memDir)).includes(probe)) seenBy.push('read')
      if (waking.buildWakingBlock(root, 'local:owner', { now: new Date(Date.now() + 86400000) }).includes(probe)) seenBy.push('醒来块')
      if (book.renderBook(memDir).includes(probe)) seenBy.push('book')
      const group = unsaid.listUnsaid(memDir, { chatKey: 'group:100000001' })
      const mine = unsaid.listUnsaid(memDir, { chatKey: 'local:owner' })
      const ok = left.ok && !seenBy.length && !group.ok && mine.ok && mine.items.some((x) => x.text === probe)
      return { ok, detail: ok ? '只有私聊里打开抽屉才看得到；召回、read、醒来块、书都看不到；群聊拒绝' : '抽屉外露：' + (seenBy.join('、') || (group.ok ? '群聊也能打开' : '私聊打不开')) }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }) }
  })

  return { ok: checks.every((c) => c.ok), checks }
}

// 帮助：每个命令一行。这一行里写到的开关要和 lib/entry-input.js 的 CLI_FLAGS 对得上
function usage() {
  return [
    `memory-layers [--layer all|${layers.join('|')}] [--limit 8] [--as-of YYYY-MM-DD]`,
    `recall-dual --port PORT [--model NAME] --query "..." [--embed-port PORT --embed-model NAME] [--layer all|${layers.join('|')}] [--context "..."] [--as-of YYYY-MM-DD]`,
    'recall-local --port PORT [--model NAME] --query "..." [--review grounded|contrast|premise|event] [--context "..."] [--limit 3] [--as-of YYYY-MM-DD]   experiment: use a local model to find related source material',
    'detail --query "那条围巾是什么颜色？" [--as-of YYYY-MM-DD] [--context "上一轮话题"]   check a detail, or locate an earlier topic for an outcome question（结果追问可带上轮话题，related 仅表示找到相关经历）',
    'Global: --data <data-root>   data root that contains plugin-data/; if omitted, THEN_LATER_DATA_DIR, then ./data; --lang zh|en; --help prints this page（全局：--data <数据根目录>（下面有 plugin-data/；不给就用 THEN_LATER_DATA_DIR，再不给用 ./data）；--lang 选中文或英文；--help 打印这一页）',
    'write --text "..." [--scene .. --feeling a,b --thought .. --unfinished .. --quote .. --source .. --weight important|normal|minor --kind 读书 --refs id1,id2]   --refs: which experiences this one grew out of; they must already be written（--refs：这条是从哪几件事想到的，必须是已写下的经历）',
    'recall --query "..." [--limit 3] [--mark true] [--explain true] [--mode strict|loose] [--ranker literal|hybrid|verified] [--context "上一轮的话题"] [--as-of 2026-11-15] [--sealed true]   Literal (default): empty query lists recent entries. Hybrid accepts context. Experimental verified checks additional BM25 candidates against visible passages.（verified 为实验选项，仅查未封存经历。）',
    'read [--from YYYY-MM-DD] [--to YYYY-MM-DD] [--limit 8] [--id ...] [--as-of 2026-11-15] [--sealed true]   --as-of: look back at yourself on that day; --id: only this one, with the full then/now view; sealed ones are not listed by default（--as-of：翻回那天的自己；--id：只看这一条，附两段式全文；封存的默认不列）',
    'changed [--days 30] [--limit 5]   what she changed her mind about lately: then and now side by side（最近改过主意的几件事：当时和后来放在一起）',
    'revise --id ... --thought "..." [--reason .. --feeling a,b]   --feeling: how it feels to recall it now; the original feeling is never changed（--feeling：现在再想起的感觉；当时的感觉不会被改）',
    'unfinished --id ... --state done|shelved|reopen [--note ..]   figured it out / set it aside / pick it up again（这件事想通/先放下/再接着想）',
    'seal --id ... [--note ..] / unseal --id ... [--dry-run true for either command]   she no longer wants to be reminded of it: not recalled, not in the waking block; nothing is deleted, unseal any time（她不想再被这件事主动提醒：不会被召回、不进醒来块；不删除，随时可以解封）',
    'recap [--days 7] [--as-of ..]   what was written, revised, felt differently, figured out / set aside, or is still unfinished in the last few days (facts only, for her look-back)（这几天写下的、改过的、感觉变的、想通/放下的、还没弄完的（只列事实，给她写回想用））',
    'link --from .. --to .. --reason "..."   link two experiences she later sees as related (a reason is required; each pair is linked once)（事后联想：她发现两件事有关，亲手连起来（必须说为什么；同一对只连一次））',
    'chapter open --name ".." [--from 2026-11-01 --to .. --note ..] | rename --id .. --name .. | close --id .. [--to ..] | list [--as-of ..]   life chapters: give a stretch of days a name（人生章节：给一段日子起名字）',
    'book [--out her-book.md] [--as-of ..] [--sealed true] [--title ..]   export a human-readable autobiography (by chapter; sealed ones are left out by default)（导出人能读的自传（按章节；封存的默认不收））',
    'imagined leave --text ".." | list [--all true] [--limit N] [--before id] | letgo --id ..   the imagined drawer (0.40): one-to-one chats only, never brought up automatically, JSON output only (all require --chat); list gives the latest ' + imagined.LIMITS.listDefault + ' by default (at most ' + imagined.LIMITS.listMax + '); pass next as --before for earlier ones（想象的抽屉：只在一对一里开，不会被自动提起，只出 JSON；均须提供 --chat；list 默认给最近 ' + imagined.LIMITS.listDefault + ' 条、最多 ' + imagined.LIMITS.listMax + ' 条，把 next 当 --before 传回去看更早的）',
    'unsaid leave --kind draft|question|held --text ".." [--reason ..] | list [--all true] | spoken --id .. | discard --id ..   the unsaid drawer: opens only in one-to-one chats and is never injected automatically (--chat required)（没说出口的抽屉：只在一对一会话里打开，永不自动注入（必须传 --chat））',
    'export --out <dir>   pack the whole memory (with manifest and checksums)（把整份记忆打包（含 manifest 与校验和））',
    'import --from <export-dir> [--force true] [--allow-restoring-withdrawn-or-sealed true]   restore; --force backs up the existing directory first, and accepts a package whose manifest was changed but whose files are all intact（恢复；--force 会先备份现有目录；只有清单动过、列着的文件都没坏的包，也要加它才收）',
    'purge [--yes true]   list / delete the memory directory, pre-import backups and migration backups (list only by default)（列出/删除记忆目录、导入前备份、迁移备份（默认只列不删））',
    'doctor   capability check: write → read back (incl. feelings, refs, as-of, sealing), export → import, event parsing, ref integrity, waking allowlist (in a temp directory)（能力层体检：写入→读回（含感觉、出处、翻回那天、封存）、导出→导入、事件解析、出处完整、醒来白名单（临时目录））',
    'waking [--chat private:100000000] [--peek true]   printing it counts as shown by default（默认打印即记为已展示）',
    'memory --query "..." [--diary true --limit 4]',
    'prompt get | set --text ... [--reason ..] | history [--limit 10] | revert --version ...',
    'settings get | set --json {...} [--reason ..]',
    '',
    '--limit is a non-negative integer; 0 = return nothing（--limit 是非负整数；0 = 一条都不要）'
  ]
}

const POSITIONAL = positionalArgs(process.argv.slice(2))
const cmd = POSITIONAL[0]
const SUB = POSITIONAL[1]
let DATA = ''
let MEM_DIR = ''
let LANG = 'zh'
if (process.argv.includes('--help') || ['-h', 'help'].includes(cmd)) out({ ok: true, usage: usage() })
else try {
  // 0.40：想象抽屉里的东西不能写成经历。命令行按参数一个个取，带上抽屉才有的参数就直接拒绝
  if (cmd === 'write' && process.argv.some((a) => /^--(?:imagined|imagining)(?:=|$)/.test(a))) throw new Error(NOT_AN_EXPERIENCE)
  if (Object.hasOwn(CLI_FLAGS, cmd ?? '')) options = parseCliArgs(process.argv.slice(2), cmd)
  // 数据根目录（下面有 plugin-data/）：--data 优先，其次 THEN_LATER_DATA_DIR，最后是当前目录下的 data/
  const given = arg('data')
  if (given !== null && !given.trim()) throw new Error(BLANK_DATA)
  DATA = path.resolve(given || envDataDir() || path.join(process.cwd(), 'data'))
  // 盘符/根不存在时直接报错：读不到不能当"她没写过"（P2-1）。存在但为空的目录仍算新库。
  const dataRoot = path.parse(DATA).root
  if (dataRoot && !fs.existsSync(dataRoot)) {
    throw new Error('Data root not found: ' + DATA + '（数据根目录不存在：' + DATA + '）')
  }
  // 输出语言（两段式、醒来块的标签）：--lang en|zh；不给就看 THEN_LATER_LANG，再看系统语言
  LANG = (arg('lang', '') || readEnv('LANG') || (/^zh/i.test(String(process.env.LC_ALL || process.env.LANG || Intl.DateTimeFormat().resolvedOptions().locale || '')) ? 'zh' : 'en')) === 'zh' ? 'zh' : 'en'
  MEM_DIR = path.join(DATA, 'plugin-data', 'biomimetic-memory')
  if (cmd === 'write') {
    const text = arg('text')
    if (typeof text !== 'string' || !text.trim()) throw new Error('Missing --text (it cannot be blank)（缺少 --text（不能是空白））')
    const row = exp.addExperience(MEM_DIR, {
      text,
      scene: arg('scene', '') || '',
      feeling: arg('feeling', '') || '',
      thought: arg('thought', '') || '',
      unfinished: arg('unfinished', '') || '',
      quote: arg('quote') ? { text: arg('quote'), source: arg('source', '') || '' } : null,
      weight: weightArg(),
      kind: arg('kind', '其它') || '其它',
      refs: arg('refs', '') || ''
    })
    out({ ok: true, id: row.id, at: row.at, ...(row.then.refs ? { refs: row.then.refs } : {}) })
  } else if (cmd === 'memory-layers') {
    const rows = readLayers(MEM_DIR, { layer: arg('layer', 'all'), asOf: arg('as-of') })
    const limit = limitArg('limit', 8)
    out({ ok: true, items: limit ? rows.slice(-limit) : [] })
  } else if (cmd === 'recall-dual') {
    const embed = localEmbedder(Number(arg('embed-port', readEnv('EMBED_PORT'))), arg('embed-model', readEnv('EMBED_MODEL')))
    out(await recallDual(MEM_DIR, arg('query', ''), {
      model: arg('model', readEnv('LOCAL_RECALL_MODEL')),
      port: Number(arg('port', readEnv('LOCAL_RECALL_PORT'))), embed,
      layer: arg('layer', 'all'), context: arg('context', ''), asOf: arg('as-of')
    }))
  } else if (cmd === 'recall-local') {
    const result = await recallLocal(MEM_DIR, arg('query', ''), {
      model: arg('model', readEnv('LOCAL_RECALL_MODEL')),
      port: Number(arg('port', readEnv('LOCAL_RECALL_PORT'))), context: arg('context', ''), review: arg('review', 'grounded'),
      limit: limitArg('limit', 3), asOf: arg('as-of') || null
    })
    out({ ok: true, ...result })
  } else if (cmd === 'detail') {
    out(recallDetail(MEM_DIR, arg('query'), { asOf: arg('as-of') || null, context: arg('context') }))
  } else if (cmd === 'recall') {
    // 空 query = 最近 N 条（不是“什么都不返回”）；想看最近就用空 query，想按相关度就给词
    const q = arg('query', '') || ''
    const n = limitArg('limit', 3)
    const mark = String(arg('mark', 'false')) === 'true'
    const mode = String(arg('mode', 'strict'))
    if (mode !== 'strict' && mode !== 'loose') throw new Error('--mode must be strict or loose（--mode 只能是 strict 或 loose）')
    const asOf = arg('as-of', '') || null
    const includeSealed = String(arg('sealed', 'false')) === 'true'
    const context = arg('context')
    const ranker = arg('ranker', context ? 'hybrid' : 'literal')
    if (!['literal', 'hybrid', 'verified'].includes(ranker)) throw new Error('--ranker must be literal, hybrid or verified')
    if (context && ranker === 'literal') throw new Error('--context requires hybrid or verified')
    if (ranker === 'verified' && includeSealed) throw new Error('--sealed and --ranker verified cannot be combined')
    // --sealed true 是她自己要翻：走全量视图，reason 写明是命令行点的
    const options = { limit: n, mark, mode, asOf, includeSealed, ...(includeSealed ? { reason: 'cli:recall --sealed' } : {}), ranker, context }
    const explanation = arg('explain') === 'true' ? explainRecall(MEM_DIR, q, options) : null
    // --limit 0 也要真的读一次：封存日志坏行这类错误照实报出去
    const rows = explanation?.hits ?? (n === 0 ? (exp.loadAll(MEM_DIR, { asOf }), []) : exp.recall(MEM_DIR, q, options))
    out({ ok: true, ...(explanation ? { trace: explanation.trace } : {}), ...(asOf ? { asOf } : {}), items: rows.map((r) => ({
      id: r.id, day: r.day, weight: r.weight, ...(r.sealed ? { sealed: true } : {}),
      ...(r.hybridEvidence ? { evidence: r.hybridEvidence } : {}), text: exp.renderTwoPart(r, { lang: LANG, includeSealed })
    })) })
  } else if (cmd === 'read') {
    // --as-of 2026-11-15：翻回那天的自己；--id：只看这一条，并附上两段式全文
    // 她现在封存着的默认不列，--id 点名也不给（0.43 起封存默认就挡，按「现在」算，翻回那天也一样）；
    // --sealed true 才列（全量视图：带封存标记，翻回那天按那天的封存口径，那时还没封存的标 afterAsOf）
    const n = limitArg('limit', 8)
    const asOf = arg('as-of', '') || null
    const only = arg('id', '') || ''
    const includeSealed = String(arg('sealed', 'false')) === 'true'
    const { rows, sealedHidden } = exp.readTimeline(MEM_DIR, { asOf, id: only, limit: n, includeSealed, ...(includeSealed ? { reason: 'cli:read --sealed' } : {}),
      from: arg('from') ?? undefined, to: arg('to') ?? undefined })
    const feelingNow = (r) => { const l = [...(r.later || [])].reverse().find((x) => Array.isArray(x.feeling) && x.feeling.length); return l ? l.feeling : [] }
    // 翻回那天（--as-of）的展示一律不带封存理由（契约 §2.3-2：CLI read --as-of 的视图不写 note），
    // 不管那天是后来才封存、还是那时已经封存着
    const sealedInView = (r) => {
      if (!r.sealed) return undefined
      if (asOf) {
        const { note, ...rest } = r.sealed
        return rest
      }
      return r.sealed
    }
    const rowInView = (r) => {
      const sealed = sealedInView(r)
      if (sealed === r.sealed) return r
      const { note, ...rest } = r.sealed
      return { ...r, sealed: rest }
    }
    const res = {
      ok: true,
      ...(asOf ? { asOf } : {}),
      items: rows.map((r) => ({
        id: r.id, day: r.day, weight: r.weight, text: r.then.text, thought: r.then.thought,
        feeling: r.then.feeling || [], feelingNow: feelingNow(r),
        unfinished: r.then.unfinished || '', unfinishedState: r.unfinishedState || null,
        later: (r.later || []).map((x) => x.thought),
        refs: r.then.refs || [], citedBy: (r.citedBy || []).map((x) => x.id),
        ...(refsUpdatedOf(r).length ? { refsUpdated: refsUpdatedOf(r) } : {}),
        ...(sealedInView(r) ? { sealed: sealedInView(r) } : {}),
        ...(only ? { view: exp.renderTwoPart(rowInView(r), { lang: LANG, includeSealed }) } : {})
      }))
    }
    if (sealedHidden) res.sealedHidden = sealedHidden
    if (only && !rows.length) res.note = asOf ? '截至 ' + asOf + ' 还没有这条经历。' : '找不到这条经历：' + only
    // 旧 id 有几条记录共用、认不出归属的事件：原样留着，提醒人来核对
    // 默认视图：涉及看不见的经历的歧义组不报（候选 id 也不露）；--sealed true 才给完整清单
    const pending = exp.pendingLegacyEvents(MEM_DIR, includeSealed ? { includeSealed: true, reason: 'cli:read --sealed' } : {})
    if (pending.length) res.pending = { note: '这些后记/想起记录挂在几条旧经历共用的旧 id 上，没有自动归给任何一条，请人工核对。', items: pending }
    out(res)
  } else if (cmd === 'changed') {
    // 这一个月里她改过主意的几件事：当时的想法 vs 后来的想法
    const days = Math.max(0, Number(arg('days', '30')) || 30)
    const n = limitArg('limit', 5)
    const rows = changedSince(MEM_DIR, { days, limit: n })
    out({ ok: true, days, items: rows.map((r) => ({ id: r.id, day: r.day, then: r.then, now: r.now, daysAgo: r.daysAgo })) })
  } else if (cmd === 'revise') {
    const id = arg('id')
    const thought = arg('thought')
    if (!id || typeof thought !== 'string' || !thought.trim()) throw new Error('Need --id and --thought (they cannot be blank)（需要 --id 与 --thought（不能是空白））')
    const res = exp.reviseExperience(MEM_DIR, { id, thought, reason: arg('reason', '') || '', feeling: arg('feeling', '') || '' })
    out(res)
  } else if (cmd === 'export') {
    const dir = arg('out')
    if (!dir) throw new Error('Need --out <dir>（需要 --out <目录>）')
    out(doExport(dir))
  } else if (cmd === 'import') {
    const from = arg('from')
    if (!from) throw new Error('Need --from <export-dir>（需要 --from <导出目录>）')
    const force = String(arg('force', 'false')) === 'true'
    out(doImport(from, force, MEM_DIR, arg('allow-restoring-withdrawn-or-sealed') === 'true'))
  } else if (cmd === 'purge') {
    out(doPurge(String(arg('yes', 'false')) === 'true'))
  } else if (cmd === 'doctor') {
    out(doDoctor())
  } else if (cmd === 'unfinished') {
    const id = arg('id')
    const state = arg('state')
    if (!id || !state) throw new Error('Need --id and --state done|shelved|reopen（需要 --id 与 --state done|shelved|reopen）')
    const res = exp.setUnfinishedState(MEM_DIR, { id, choice: state, note: arg('note', '') || '' })
    out(res)
  } else if (cmd === 'seal' || cmd === 'unseal') {
    // 她不想再被这件事主动提醒：封存。不删除任何东西；想回来就 unseal
    const id = arg('id')
    if (!id) throw new Error('Need --id（需要 --id）')
    const preview = arg('dry-run', 'false')
    const res = exp.setSealed(MEM_DIR, { id, sealed: cmd === 'seal', note: arg('note', '') || '', dryRun: preview === 'true' })
    out(res)
  } else if (cmd === 'recap') {
    // 这几天的事实整理，给她写回想用；不调模型、不下结论
    const days = Number(arg('days', '7'))
    const rc = recapLib.recap(MEM_DIR, { days, asOf: arg('as-of', '') || null })
    out({ ok: true, recap: rc, text: recapLib.renderRecap(rc) })
  } else if (cmd === 'link') {
    // 事后联想：她发现两件事有关，亲手连起来；必须说为什么
    const res = exp.linkExperiences(MEM_DIR, { from: arg('from', '') || '', to: arg('to', '') || '', reason: arg('reason', '') || '' })
    out(res)
  } else if (cmd === 'chapter') {
    // 人生章节：她给一段日子起名字；改名保留旧名；经历按日期自动落进去
    const sub = SUB
    let res
    if (sub === 'open') res = chapterEvents.open(MEM_DIR, { name: arg('name', '') || '', from: arg('from', '') || '', to: arg('to', '') || '', note: arg('note', '') || '' })
    else if (sub === 'rename') res = chapterEvents.rename(MEM_DIR, { id: arg('id', '') || '', name: arg('name', '') || '' })
    else if (sub === 'close') res = chapterEvents.close(MEM_DIR, { id: arg('id', '') || '', to: arg('to', '') || '' })
    else if (sub === 'list') {
      const asOf = arg('as-of', '') || null
      const list = chapterEvents.chapters(MEM_DIR, { until: parseAsOf(asOf) })
      const rows = exp.loadAll(MEM_DIR, { asOf })
      out({ ok: true, ...(asOf ? { asOf } : {}), chapters: list.map((c) => ({ ...c, experiences: rows.filter((r) => (r.chapters || []).some((x) => x.id === c.id)).length })) })
    } else throw new Error('chapter subcommands: open --name .. [--from 2026-11-01 --to ..] / rename --id .. --name .. / close --id .. [--to ..] / list [--as-of ..]（chapter 子命令：open --name .. [--from 2026-11-01 --to ..] / rename --id .. --name .. / close --id .. [--to ..] / list [--as-of ..]）')
    if (res) out(res)
  } else if (cmd === 'unsaid') {
    const sub = SUB
    const chatKey = arg('chat', '').trim()
    if (!chatKey) throw new Error('--chat is required（打开抽屉需要明确的会话）')
    let res
    if (sub === 'leave') res = unsaid.leaveUnsaid(MEM_DIR, { chatKey, kind: arg('kind', 'draft') || 'draft', text: arg('text', '') || '', reason: arg('reason', '') || '' })
    else if (sub === 'list') res = unsaid.listUnsaid(MEM_DIR, { chatKey, all: String(arg('all', 'false')) === 'true' })
    else if (sub === 'spoken') res = unsaid.markUnsaidSpoken(MEM_DIR, { chatKey, id: arg('id', '') || '' })
    else if (sub === 'discard') res = unsaid.discardUnsaid(MEM_DIR, { chatKey, id: arg('id', '') || '' })
    else throw new Error('unsaid subcommands: leave --kind draft|question|held --text ".." [--reason ..] / list [--all true] / spoken --id .. / discard --id .. (all require --chat)（unsaid 子命令：leave --kind draft|question|held --text ".." [--reason ..] / list [--all true] / spoken --id .. / discard --id ..（均须提供 --chat））')
    out(res)
  } else if (cmd === 'imagined') {
    // 想象的抽屉（0.40）：只出 JSON（成功、失败都是），不做人读渲染——适配器按 JSON 解析，
    // 解析失败会把输出带进异常和日志
    const sub = SUB
    const chatKey = arg('chat', '').trim()
    if (!chatKey) throw new Error('--chat is required（打开抽屉需要明确的会话）')
    let res
    if (sub === 'leave') res = imagined.leaveImagined(MEM_DIR, { chatKey, text: arg('text', '') || '' })
    else if (sub === 'list') {
      // 0.41：--limit 不是整数时交给库报错（照样出 JSON），不在这里悄悄改成默认
      const limit = arg('limit', null)
      res = imagined.listImagined(MEM_DIR, { chatKey, all: String(arg('all', 'false')) === 'true', limit: limit === null ? undefined : Number(limit), before: arg('before', null) ?? undefined })
    } else if (sub === 'letgo') res = imagined.letGoImagined(MEM_DIR, { chatKey, id: arg('id', '') || '' })
    else throw new Error('imagined subcommands: leave --text ".." / list [--all true] [--limit N] [--before id] / letgo --id .. (all require --chat)（imagined 子命令：leave --text ".." / list [--all true] [--limit N] [--before id] / letgo --id ..（均须提供 --chat））')
    out(res)
  } else if (cmd === 'book') {
    // 她的书：人能读的 Markdown 自传；封存的默认不收；--as-of 导出那时的她
    const bookSealed = String(arg('sealed', 'false')) === 'true'
    const md = book.renderBook(MEM_DIR, { asOf: arg('as-of', '') || null, includeSealed: bookSealed, ...(bookSealed ? { reason: 'cli:book --sealed' } : {}), title: arg('title', '') || undefined })
    const file = arg('out', '') || ''
    if (file) {
      const target = archive.exportFilePath(MEM_DIR, file)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.writeFileSync(target, md, 'utf8')
      out({ ok: true, file: target, chars: md.length })
    } else out({ ok: true, markdown: md })
  } else if (cmd === 'waking') {
    const chatProvided = options.has('chat')
    const chatRaw = arg('chat', '')
    if (chatProvided && !String(chatRaw || '').trim()) throw new Error('--chat cannot be empty（--chat 不能是空值）')
    const chat = String(chatRaw || '').trim() || 'local:owner'
    // 命令行是显式要看：读不出来照实报错
    const block = waking.buildWakingBlock(DATA, chat, { lang: LANG, strict: true })
    out({ ok: true, block })
    // 打印成功即视为已展示；只想预览不占用今天的额度，加 --peek true
    if (block && String(arg('peek', 'false')) !== 'true') waking.consumeWaking(DATA, chat)
  } else if (cmd === 'memory') {
    const q = arg('query', '') || ''
    const includeDiary = String(arg('diary', 'false')) === 'true'
    const n = limitArg('limit', 4)
    const rows = n === 0 ? (exp.loadAll(MEM_DIR), []) : mem.recall(MEM_DIR, q, { includeDiary, limit: n })
    out({ ok: true, block: mem.renderBlock(rows) })
  } else if (cmd === 'prompt') {
    const sub = SUB
    if (sub === 'get') out({ ok: true, text: prompt.load(DATA) })
    else if (sub === 'set') out(prompt.save(DATA, arg('text') || '', arg('reason', '') || ''))
    else if (sub === 'history') {
      const n = limitArg('limit', 10)
      out({ ok: true, versions: n === 0 ? [] : prompt.history(DATA, n) })
    } else if (sub === 'revert') out(prompt.revert(DATA, arg('version') || ''))
    else throw new Error('prompt subcommands: get/set/history/revert（prompt 子命令：get/set/history/revert）')
  } else if (cmd === 'settings') {
    const sub = SUB
    if (sub === 'get') out({ ok: true, settings: settings.load(DATA) })
    else if (sub === 'set') {
      const patch = JSON.parse(arg('json', '{}') || '{}')
      out({ ok: true, settings: settings.save(DATA, patch, arg('reason', '') || '') })
    } else throw new Error('settings subcommands: get/set（settings 子命令：get/set）')
  } else {
    out({ ok: false, usage: usage() })
  }
} catch (e) {
  out(writeFailure(e))
  process.exit(1)
}
