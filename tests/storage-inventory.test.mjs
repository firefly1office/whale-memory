// 数据目录盘点（doctor 第七项「文件分类」）：每个文件归到 记忆本身 / 记录 / 设置 / 运行中的临时文件，
// 认不出的单独列出、不碰。全部用临时目录和虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import { inventory, classifyName, classifyEntry, KNOWN_FILES, CATEGORIES, formatBytes } from '../packages/core/lib/ops/inventory.js'
import { runDoctor, renderReport } from '../packages/core/lib/ops/doctor.js'
import * as viaDoctor from '../packages/core/lib/ops/doctor.js'

const root = fileURLToPath(new URL('../', import.meta.url))

function tmp(t) {
  const dir = tmpDir('whale-inventory-test-')
  t.after(() => safeRemove(dir))
  return dir
}

const put = (dir, rel, text = 'x') => {
  const file = path.join(dir, rel)
  fs.mkdirSync(path.dirname(file), { recursive: true })
  fs.writeFileSync(file, text, 'utf8')
}

// 目录里每个条目的 名字 / 大小 / 修改时间：前后一比就知道有没有被动过
function snapshot(dir) {
  const out = []
  const walk = (d, rel) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name)
      const st = fs.lstatSync(abs)
      out.push([rel + e.name, e.isDirectory() ? 'dir' : st.size, st.mtimeMs].join('|'))
      if (e.isDirectory()) walk(abs, rel + e.name + '/')
    }
  }
  walk(dir, '')
  return out.sort()
}

const AT = '2026-11-20T10:00:00.000Z'
const record = (id, text) => JSON.stringify({ id, at: AT, day: '2026-11-20', author: 'self', source: 'own-time', kind: '其它', weight: 'normal', then: { text, scene: '', feeling: [], thought: '', unfinished: '', quote: null, state: { at: AT } }, later: [], status: 'kept' }) + '\n'

test('分类表和代码对得上：core 里出现的每个数据文件名都有类别', () => {
  // 只在记忆目录外面、或者在子目录里面的名字：不在记忆目录第一层出现
  // （manifest.json、whale-memory-export.json 是备份包的清单，在包里，不在记忆目录里）
  const elsewhere = new Set(['manifest.json', 'whale-memory-export.json', 'owner.json', 'history.jsonl', 'package.json'])
  const found = new Set()
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true })) {
      const abs = path.join(d, e.name)
      if (e.isDirectory()) walk(abs)
      // 分类表自己不算：否则阳性对照和「都有类别」都会被它自己满足
      else if (e.name.endsWith('.js') && e.name !== 'inventory.js' && e.name !== 'storage-files.js') {
        for (const m of fs.readFileSync(abs, 'utf8').matchAll(/['"]([a-z0-9-]+\.(?:jsonl|json|sqlite))['"]/g)) found.add(m[1])
      }
    }
  }
  walk(path.join(root, 'packages/core/lib'))
  assert.ok(found.has('self-experience.jsonl'), '阳性对照：应该扫得到经历主文件名')
  const missing = [...found].filter((n) => !elsewhere.has(n) && !classifyName(n))
  assert.deepEqual(missing, [], '代码里有分类表不认识的文件名：' + missing.join('、'))
  for (const [name, v] of Object.entries(KNOWN_FILES)) assert.ok(CATEGORIES.includes(v.category), name + ' 的类别不对')
  // 关键几条的归类：memory.sqlite 是主存储，不是索引
  assert.equal(classifyName('memory.sqlite').category, 'memory')
  assert.equal(classifyName('memory.sqlite-wal').category, 'memory')
  assert.equal(classifyName('tombstones.jsonl').category, 'memory')
  assert.equal(classifyName('seal-events.jsonl').category, 'memory')
  assert.equal(classifyName('recall-events.jsonl').category, 'record')
  assert.equal(classifyName('audit.jsonl').category, 'record')
  assert.equal(classifyName('self-settings.json').category, 'settings')
  assert.equal(classifyName('waking-flags.json').category, 'runtime')
  assert.equal(classifyName('.write.lock').category, 'runtime')
  assert.equal(classifyName('later-events.jsonl.lock.stale-12-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20').category, 'runtime')
  assert.equal(classifyName('fact-cards.jsonl.tmp-12-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20').category, 'runtime')
  assert.equal(classifyName('later-events-migration-receipt.json.tmp-12-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20').category, 'runtime')
  assert.equal(classifyName('.memory.sqlite.migrating-123-mf3k2a1bx7q2').category, 'runtime')
  assert.equal(classifyName('.memory.sqlite.migrating-123-mf3k2a1bx7q2-wal').category, 'runtime')
  assert.equal(classifyName('memory.sqlite-shm').category, 'runtime')
  assert.equal(classifyName('memory.sqlite-journal').category, 'memory')
  assert.equal(classifyName('later-events-migration-receipt.json').category, 'record')
  assert.equal(classifyName('later-events.jsonl.rolled-back-2026-12-07T14-50-22-512').category, 'record')
  assert.equal(classifyName('recall-events.jsonl.rolled-back-2026-12-07T14-50-22-512').category, 'record')
  assert.equal(classifyName('notes.txt'), null)
  // 运行时文件只认库真会产生的名字和形状：别的东西沾上 .lock / .tmp- 也不能说成可以删
  assert.equal(classifyName('notes.tmp-archive'), null)
  assert.equal(classifyName('my-photos.lock'), null)
  assert.equal(classifyName('notes.txt.tmp-12-ab'), null)
  assert.equal(classifyName('.memory.sqlite.migrating-old'), null)
  assert.equal(classifyName('xmemoryxsqlitexmigrating-1-a'), null, '点号是字面的点，不是任意字符')
  assert.equal(classifyName('fact-cards.jsonlxtmp-12-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20'), null, '点号是字面的点，不是任意字符')
  assert.equal(classifyName('self-experience.jsonl.rolled-back-2026'), null)
  // 第二轮复核的阴性对照：合法的基名配上用户自己起的后缀，不能被说成可以删
  assert.equal(classifyName('self-settings.json.tmp-42-keep-my-copy'), null)
  assert.equal(classifyName('.write.lock.stale-42-dead-beef'), null)
  assert.equal(classifyName('fact-cards.jsonl.tmp-12-ab'), null, 'fact-cards 的临时文件只会是 UUID 后缀')
  assert.equal(classifyName('memory.sqlite-wal.lock'), null, '库的旁文件不会被加锁')
  assert.equal(classifyName('later-events.jsonl.rolled-back-T'), null)
  assert.equal(classifyName('later-events.jsonl.rolled-back-2026-12-07T14-50-22-512Z'), null, '真实时间戳没有结尾的 Z')
  // 真实生成格式的正例
  assert.equal(classifyName('self-settings.json.tmp-42-k3x9a1').category, 'runtime')
  assert.equal(classifyName('self-settings.json.tmp-42-').category, 'runtime', 'Math.random() 为 0 时后缀是空的')
  assert.equal(classifyName('.write.lock.stale-42-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20').category, 'runtime')
  // 链接：只有要备份的固定名字按名字认；叫锁名、临时文件名的链接不认
  assert.equal(classifyEntry('self-experience.jsonl', 'link').category, 'memory')
  assert.equal(classifyEntry('later-events.jsonl.lock', 'link'), null)
  assert.equal(classifyEntry('waking-flags.json', 'link'), null)
  assert.equal(classifyEntry('later-events.jsonl.lock', 'dir').category, 'runtime')
  assert.equal(classifyEntry('later-events.jsonl.lock', 'file'), null, '锁是目录；同名普通文件不认')
  assert.equal(classifyEntry('fact-cards.jsonl.tmp-12-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20', 'dir'), null, '临时文件是普通文件；同名目录不认')
  assert.equal(classifyEntry('prompt-overlay', 'file'), null)
  // 从 doctor 那个子路径也拿得到
  assert.equal(viaDoctor.classifyName, classifyName)
  assert.equal(viaDoctor.classifyEntry, classifyEntry)
  assert.equal(viaDoctor.inventory, inventory)
})

test('空目录：没有文件，文件分类通过', (t) => {
  const dir = tmp(t)
  const inv = inventory(dir)
  assert.equal(inv.ok, true)
  assert.deepEqual(inv.files, [])
  assert.deepEqual(inv.unknown, [])
  const report = runDoctor(dir)
  const c = report.checks.find((x) => x.name === '文件分类')
  assert.ok(c, '体检里应该有「文件分类」')
  assert.equal(c.ok, true)
  assert.equal(c.detail, '目录是空的')
  assert.equal(report.checks.length, 8)
  assert.equal(report.ok, true)
})

test('四类都有、还有认不出的：各归各类，认不出的列出来不动，体检照样通过', (t) => {
  const dir = tmp(t)
  put(dir, 'self-experience.jsonl', record('exp_a', '灯塔还亮着'))
  put(dir, 'tombstones.jsonl', '')
  put(dir, 'recall-events.jsonl', JSON.stringify({ id: 'exp_a', at: AT, query: '灯塔' }) + '\n')
  put(dir, 'self-settings.json', '{}')
  put(dir, 'prompt-overlay/prompt-overlay.md', '多说一句晚安')
  put(dir, 'prompt-overlay/versions/v1.md', '多说一句晚安')
  put(dir, 'prompt-overlay/history.jsonl', '{}\n')
  put(dir, 'waking-flags.json', '{}')
  put(dir, 'later-events.jsonl.lock/owner.json', '{}')
  put(dir, 'fact-cards.jsonl.tmp-12-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20', 'half')
  put(dir, 'notes.txt', '别人放进来的')
  put(dir, 'notes.tmp-archive/a.txt', '看着像临时文件的用户目录')
  put(dir, 'old-stuff/a.txt', '一堆旧东西')
  const before = snapshot(dir)

  const inv = inventory(dir)
  const cat = Object.fromEntries(inv.files.map((f) => [f.name, f.category]))
  assert.equal(cat['self-experience.jsonl'], 'memory')
  assert.equal(cat['tombstones.jsonl'], 'memory')
  assert.equal(cat['recall-events.jsonl'], 'record')
  assert.equal(cat['self-settings.json'], 'settings')
  assert.equal(cat['prompt-overlay'], 'settings')
  assert.equal(cat['waking-flags.json'], 'runtime')
  assert.equal(cat['later-events.jsonl.lock'], 'runtime')
  assert.equal(cat['fact-cards.jsonl.tmp-12-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20'], 'runtime')
  assert.deepEqual(inv.unknown, ['notes.tmp-archive', 'notes.txt', 'old-stuff'])
  const overlay = inv.files.find((f) => f.name === 'prompt-overlay')
  assert.equal(overlay.type, 'dir')
  assert.equal(overlay.bytes, Buffer.byteLength('多说一句晚安') * 2 + 3, '已知目录算里面文件的总字节数')
  const oldStuff = inv.files.find((f) => f.name === 'old-stuff')
  assert.equal(oldStuff.bytes, null, '认不出的目录不往里数')
  assert.equal(inv.totals.memory.count, 2)
  assert.equal(inv.totals.unknown.count, 3)
  assert.deepEqual(inv.links, [])

  const report = runDoctor(dir)
  const c = report.checks.find((x) => x.name === '文件分类')
  assert.equal(c.ok, true, '认不出的文件不算失败')
  assert.match(c.detail, /认不出 3 个（至少 18 B，另有 2 个大小未知）：notes\.tmp-archive、notes\.txt、old-stuff（这个版本判断不了它们从哪来，没动它们/)
  assert.match(c.detail, /记忆本身 2 个/)
  assert.deepEqual(report.inventory.unknown, ['notes.tmp-archive', 'notes.txt', 'old-stuff'])
  const text = renderReport(report)
  assert.match(text, /\n {4}认不出：notes\.tmp-archive\/ 大小未知、notes\.txt [^\n]*old-stuff\/ 大小未知/)
  assert.match(text, /\n {4}设置：[^\n]*prompt-overlay\//)
  // 正文一个字都不进报告
  assert.ok(!JSON.stringify(report).includes('灯塔还亮着'))
  assert.ok(!JSON.stringify(report).includes('别人放进来的'))

  // 只读：盘点和体检前后，目录里一个条目都没变
  assert.deepEqual(snapshot(dir), before)
  assert.equal(fs.readFileSync(path.join(dir, 'notes.txt'), 'utf8'), '别人放进来的')
})

test('只有 memory.sqlite 的库：归记忆本身，没有「索引」这一类', (t) => {
  const dir = tmp(t)
  put(dir, 'memory.sqlite', 'SQLite format 3\0')
  put(dir, 'memory.sqlite-wal', 'w')
  const inv = inventory(dir)
  assert.deepEqual(inv.files.map((f) => [f.name, f.category]), [['memory.sqlite', 'memory'], ['memory.sqlite-wal', 'memory']])
  assert.deepEqual(inv.unknown, [])
  assert.equal(inv.totals.memory.bytes, 17)
  assert.ok(!('index' in inv.totals))
  // 盘点本身不碰库文件。（体检的「迁移状态」那一项会用 SQLite 打开库，关库时 SQLite 会把 -wal 合并进主文件，
  // 那是 SQLite 自己的动作、内容不变，见 docs/storage-files-zh.md；所以这里只核盘点，不核整次体检的快照。）
  const before = snapshot(dir)
  inventory(dir)
  assert.deepEqual(snapshot(dir), before, '盘点不改库文件')
  const report = runDoctor(dir)
  assert.match(report.checks.find((x) => x.name === '文件分类').detail, /^体检开始时（SQLite 检查之前）的目录：记忆本身 2 个（17 B） · 记录 0 个 · 设置 0 个 · 运行中的临时文件 0 个$/)
})

test('名字对上、形状不对的不硬认；manifest.json 提示可能是备份包', (t) => {
  const dir = tmp(t)
  fs.mkdirSync(path.join(dir, 'self-experience.jsonl'))
  put(dir, 'prompt-overlay', '我是个文件')
  put(dir, 'manifest.json', '{}')
  const inv = inventory(dir)
  assert.deepEqual(inv.unknown, ['manifest.json', 'prompt-overlay', 'self-experience.jsonl'])
  const c = runDoctor(dir).checks.find((x) => x.name === '文件分类')
  assert.equal(c.ok, true)
  assert.match(c.detail, /这个目录可能是一个备份包/)
})

test('目录不存在：盘点和这一项都报失败，不当成空', (t) => {
  const dir = path.join(tmp(t), 'no-such-dir')
  const inv = inventory(dir)
  assert.equal(inv.ok, false)
  assert.equal(inv.error, 'ENOENT')
  const report = runDoctor(dir)
  assert.equal(report.checks.find((x) => x.name === '文件分类').ok, false)
  assert.equal(fs.existsSync(dir), false, '体检不建目录')
})

test('要备份的文件是符号链接：照名字归类，另外提醒备份命令不会打包它', (t) => {
  const dir = tmp(t)
  const outside = tmp(t)
  put(outside, 'real.jsonl', record('exp_a', '海边'))
  try {
    fs.symlinkSync(path.join(outside, 'real.jsonl'), path.join(dir, 'self-experience.jsonl'), 'file')
  } catch (error) {
    t.skip('这台机器建不了符号链接（' + (error && error.code) + '）')
    return
  }
  const inv = inventory(dir)
  assert.deepEqual(inv.files.map((f) => [f.name, f.type, f.category]), [['self-experience.jsonl', 'link', 'memory']])
  assert.deepEqual(inv.links, ['self-experience.jsonl'])
  const c = runDoctor(dir).checks.find((x) => x.name === '文件分类')
  assert.match(c.detail, /1 个是符号链接（self-experience\.jsonl）：whale-memory backup 不会把链接指向的内容打进备份包，要另外备份/)
  assert.match(renderReport(runDoctor(dir)), /记忆本身：self-experience\.jsonl（链接） 大小未知/)
})

test('用库里真的写入函数造一个目录：写出来的每个条目都认得，没有一个落进「认不出」', async (t) => {
  const data = tmp(t)
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  const core = await import('../packages/core/index.js')
  const { withFileLock, withWriteLock } = await import('../packages/core/lib/file-lock.js')
  const exp = core.selfExperience
  const a = exp.addExperience(mem, { text: '码头的风很大' })
  const b = exp.addExperience(mem, { text: '折了一只纸船' })
  const c = exp.addExperience(mem, { text: '这条后来撤回了' })
  assert.ok(a.id && b.id && c.id, '写入应该返回 id')
  exp.reviseExperience(mem, { id: a.id, thought: '后来觉得风也没那么大' })
  exp.markRecalled(mem, a.id, { query: '码头' })
  // 统一身份 ② 2.1：联想的一头已封存时按「找不到」拒绝、不写 link-events；所以先联想再封存 b
  assert.equal(exp.linkExperiences(mem, { from: a.id, to: b.id, reason: '同一天' }).ok, true)
  exp.setSealed(mem, { id: b.id, sealed: true, note: '先不提' })
  core.chapterEvents.open(mem, { name: '海边的那些天', from: '2026-11-01' })
  core.unsaid.leaveUnsaid(mem, { chatKey: 'local:owner', kind: 'draft', text: '没说出口的那句' })
  core.factStore.saveFacts(mem, [{ kind: 'like', value: '无糖茶', subject: '室友', ts: 1000 }])
  core.factKey.setFact(mem, { key: '室友.茶', value: '无糖' })
  core.eraseExperience(mem, { id: c.id, reason: '测试：撤回', actor: 'self' })
  core.audit.noteRead(mem, { actor: 'self', ids: [a.id] })
  core.selfSettings.save(data, { readingPerDay: 35 })
  core.selfPrompt.save(data, '说话短一点', '第一版')
  core.waking.leaveNote(data, '明天把第三章读完')
  core.waking.consumeWaking(data, 'private_test', { now: new Date() })
  core.selfActions.createSelfActionLog({ dir: mem, actions: ['draft_save'] }).record({ action: 'draft_save', source: 'self' })

  // 锁在持有期间才在盘上：在锁里面盘点，锁目录要认成运行中的临时文件
  let duringLock = null
  withWriteLock(mem, () => withFileLock(path.join(mem, 'later-events.jsonl.lock'), () => { duringLock = inventory(mem) }))
  const lockCat = Object.fromEntries(duringLock.files.map((f) => [f.name, f.category]))
  assert.equal(lockCat['.write.lock'], 'runtime')
  assert.equal(lockCat['later-events.jsonl.lock'], 'runtime')
  assert.deepEqual(duringLock.unknown, [])

  const inv = inventory(mem)
  assert.deepEqual(inv.unknown, [], '真写出来的东西不该有认不出的：' + inv.unknown.join('、'))
  const cat = Object.fromEntries(inv.files.map((f) => [f.name, f.category]))
  for (const name of ['self-experience.jsonl', 'later-events.jsonl', 'seal-events.jsonl', 'link-events.jsonl', 'chapter-events.jsonl',
    'unsaid-events.jsonl', 'fact-cards.jsonl', 'fact-events.jsonl', 'tombstones.jsonl', 'notes-to-tomorrow.jsonl']) {
    assert.equal(cat[name], 'memory', name)
  }
  for (const name of ['recall-events.jsonl', 'audit.jsonl', 'self-actions.jsonl']) assert.equal(cat[name], 'record', name)
  assert.equal(cat['self-settings.json'], 'settings')
  assert.equal(cat['prompt-overlay'], 'settings')
  assert.equal(cat['waking-flags.json'], 'runtime')
})

test('大小写不同的同一个文件：在不分大小写的盘上照标准名认，分大小写的盘上算认不出', (t) => {
  const dir = tmp(t)
  put(dir, 'self-experience.jsonl', record('exp_a', '海边'))
  fs.renameSync(path.join(dir, 'self-experience.jsonl'), path.join(dir, 'SELF-EXPERIENCE.JSONL'))
  const caseInsensitive = fs.existsSync(path.join(dir, 'self-experience.jsonl'))
  const inv = inventory(dir)
  assert.deepEqual(inv.files.map((f) => f.name), ['SELF-EXPERIENCE.JSONL'])
  if (caseInsensitive) {
    assert.equal(inv.files[0].category, 'memory', '库照样读写它，不能说成认不出')
    assert.match(inv.files[0].what, /大小写和标准名 self-experience\.jsonl 不同/)
    assert.deepEqual(inv.unknown, [])
  } else {
    assert.equal(inv.files[0].category, 'unknown', '分大小写的盘上库读不到它')
  }
})

test('数不出大小的不冒充 0 字节', (t) => {
  const dir = tmp(t)
  const outside = tmp(t)
  put(outside, 'overlay/prompt-overlay.md', '多说一句晚安')
  try {
    fs.symlinkSync(path.join(outside, 'overlay'), path.join(dir, 'prompt-overlay'), 'junction')
  } catch (error) {
    t.skip('这台机器建不了目录链接（' + (error && error.code) + '）')
    return
  }
  put(dir, 'self-settings.json', '{}')
  const inv = inventory(dir)
  assert.deepEqual(inv.totals.settings, { count: 2, bytes: 2, unmeasured: 1 })
  const c = runDoctor(dir).checks.find((x) => x.name === '文件分类')
  assert.match(c.detail, /设置 2 个（至少 2 B，另有 1 个大小未知）/)
  // 链接的提示：报个数、列全名字、提醒另外备份（Windows 上目录 junction 也走这一支，普通文件链接建不了时靠它覆盖）
  assert.match(c.detail, /1 个是符号链接（prompt-overlay）：whale-memory backup 不会把链接指向的内容打进备份包，要另外备份/)
  assert.match(renderReport(runDoctor(dir)), /设置：prompt-overlay（链接） 大小未知/)
})

test('字节数的写法', () => {
  assert.equal(formatBytes(0), '0 B')
  assert.equal(formatBytes(1023), '1023 B')
  assert.equal(formatBytes(1536), '1.5 KB')
  assert.equal(formatBytes(5 * 1024 * 1024), '5.0 MB')
  assert.equal(formatBytes(null), '?')
})
