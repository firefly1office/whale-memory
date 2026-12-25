// whale-memory resign-storage：复制、恢复过的 memory.sqlite 无损重签，装了包就能用；tools/resign-storage.mjs 是同一份实现的薄包装。
// 守住：不加 --write 不动；用法不对什么都不做；对不上不签；两个入口一个样。
// 「动没动」按整个目录的文件名、内容和修改时间比。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import * as archive from '../packages/core/lib/archive.js'
import { open as openChapter } from '../packages/core/lib/chapter-events.js'
import { openDatabase, readRecords, readEvents } from '../packages/core/lib/sqlite-store.js'
import { openBackend } from '../packages/core/lib/storage/backend.js'
import { runDoctor } from '../packages/core/lib/ops/doctor.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const HAS_SQLITE = typeof process.getBuiltinModule === 'function' && Boolean(process.getBuiltinModule('node:sqlite'))
const sq = HAS_SQLITE ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)
const SECRET = '码头那天的风很大'

const go = (args, { cwd, node = [], env = {} } = {}) => {
  const r = spawnSync(process.execPath, [...node, ...args], { cwd, encoding: 'utf8', timeout: 60000, env: { ...process.env, WHALE_DATA_DIR: '', ...env } })
  return { status: r.status, out: r.stdout, err: r.stderr }
}
const command = (args, opts) => go([path.join(root, 'packages/core/bin/whale-memory.mjs'), 'resign-storage', ...args], opts)
const tool = (args, opts) => go([path.join(root, 'tools/resign-storage.mjs'), ...args], opts)
const ENTRIES = [['whale-memory resign-storage', command], ['node tools/resign-storage.mjs', tool]]

// 一个文件一个文件地拷。不用 fs.cpSync：Node 22 在 Windows 上，目标路径里有中文就拷不对
function copyDir(from, to, keep = () => true) {
  fs.mkdirSync(to)
  for (const name of fs.readdirSync(from)) if (keep(name)) fs.copyFileSync(path.join(from, name), path.join(to, name))
}

// 一份搬过家的记忆目录：内容和原来一样，只有文件身份变了，读库报 STORAGE_STALE
function moved(t, name = '搬过来的 记忆') {
  const base = tmpDir('whale-resign-')
  t.after(() => safeRemove(base))
  const old = path.join(base, 'old')
  const row = exp.addExperience(old, { text: SECRET })
  exp.reviseExperience(old, { id: row.id, thought: '还想再去' })
  if (HAS_SQLITE) {
    const r = go([path.join(root, 'tools/migrate-storage.mjs'), old, '--write'])
    assert.equal(r.status, 0, r.out + r.err)
  } else fs.writeFileSync(path.join(old, 'memory.sqlite'), '假装是一份库')
  const dir = path.join(base, name)
  copyDir(old, dir)
  return { base, dir, old }
}
const look = (dir) => fs.readdirSync(dir).sort().map((n) => {
  const file = path.join(dir, n)
  return [n, createHash('sha256').update(fs.readFileSync(file)).digest('hex'), fs.statSync(file).mtimeMs]
})
const stale = (dir) => { try { exp.loadAll(dir, { backend: 'sqlite' }); return false } catch (error) { return error.code === 'STORAGE_STALE' } }
const inStore = (dir) => {
  const db = openDatabase(dir, { readOnly: true })
  try { return { records: readRecords(db), later: readEvents(db, 'later') } } finally { db.close() }
}

for (const [name, run] of ENTRIES) {
  sq(name + '：不加 --write 只核对，一个字节不动；加了才重签，经历和事件不改，库副本不留', (t) => {
    const { dir } = moved(t)
    assert.equal(stale(dir), true, '夹具要真的过期')
    const before = look(dir)
    const dry = run([dir])
    assert.deepEqual([dry.status, dry.out], [0, '{"ok":true,"write":false}\n'], dry.err)
    assert.deepEqual(look(dir), before, '只核对，什么都不改')
    assert.equal(stale(dir), true)

    const rows = inStore(dir)
    const done = run([dir, '--write'])
    assert.deepEqual([done.status, done.out], [0, '{"ok":true,"write":true}\n'], done.err)
    assert.equal(stale(dir), false, '签好以后按 sqlite 读得通')
    assert.equal(runDoctor(dir).ok, true)
    assert.deepEqual(inStore(dir), rows, '库里的经历和事件一行不变')
    assert.deepEqual(look(dir).filter(([n]) => n !== 'memory.sqlite'), before.filter(([n]) => n !== 'memory.sqlite'), '别的文件不动，也没有多出库副本')
  })

  test(name + '：用法不对就停下，退出 2，说得出错在哪，一个字节不动', (t) => {
    const { dir, old } = moved(t)
    const before = [look(dir), look(old)]
    for (const [args, why] of [
      [[dir, '--wirte'], /--wirte/],
      [['--write', dir, '--dry-run'], /--dry-run/],
      [[dir, '--write=true'], /--write takes no value/],
      [[dir, '--write', 'false'], /One directory only.*Extra: false（只能给一个目录/],
      [[dir, old, '--write'], /One directory only/],
      [['--write', '--data', dir], /--data/],
      [['--write'], /^用法：[^]*Usage: whale-memory resign-storage <memory-dir>/],
      [['', '--write'], /^用法：/],
      [['  ', '--write'], /^用法：/]
    ]) {
      const r = run(args)
      assert.deepEqual([r.status, r.out], [2, ''], JSON.stringify(args.slice(1)) + ' ' + r.err)
      assert.match(r.err, why)
    }
    const help = run([dir, '--write', '--help'])
    assert.equal(help.status, 0, help.err)
    assert.match(help.out, /^用法：whale-memory resign-storage <记忆目录> \[--write\]/)
    assert.match(help.out, /Usage: whale-memory resign-storage <memory-dir> \[--write\]/)
    assert.deepEqual([look(dir), look(old)], before)
  })
}

sq('连着没合并的 -wal 一起搬过来的库：只核对时主文件和 -wal 都不动；签好以后，只在 -wal 里的那一条读得到', (t) => {
  const { base, old } = moved(t)
  const dir = path.join(base, '带着 wal')
  const { DatabaseSync } = process.getBuiltinModule('node:sqlite')
  // 这个连接开着、读过一次，别的连接关掉时就不会把 -wal 合并进主文件
  const open = new DatabaseSync(path.join(old, 'memory.sqlite'))
  let last
  try {
    open.exec('PRAGMA journal_mode = WAL')
    open.prepare('SELECT count(*) FROM records').get()
    last = exp.addExperience(old, { text: '还在预写日志里的一条' }, { backend: 'sqlite' })
    copyDir(old, dir, (name) => !name.endsWith('-shm'))
  } finally { open.close() }
  const bytes = () => ['memory.sqlite', 'memory.sqlite-wal'].map((n) => fs.readFileSync(path.join(dir, n)).toString('base64'))
  const before = bytes()
  assert.ok(before[1].length > 100, '夹具要真的留着 -wal')
  assert.equal(command([dir]).status, 0)
  assert.deepEqual(bytes(), before)
  assert.equal(command([dir, '--write']).status, 0)
  assert.equal(exp.loadAll(dir, { backend: 'sqlite' }).at(-1).id, last.id)
})

sq('对不上就不签：退出 1，原因中英都写、点得出哪一类第几行，库原样，不带原话', (t) => {
  const { dir, base } = moved(t)
  const lines = (name) => fs.readFileSync(path.join(dir, name), 'utf8')
  const good = { exp: lines('self-experience.jsonl'), later: lines('later-events.jsonl') }
  for (const [name, text, want] of [
    ['self-experience.jsonl', good.exp + good.exp, /经历 条数不一致.*experiences, JSONL and the database hold different numbers of rows/],
    ['self-experience.jsonl', good.exp.replace(SECRET, '码头那天没有风'), /经历 第 1 行不一致.*experiences, row 1 differs/],
    ['later-events.jsonl', good.later.replace('还想再去', '不想去了'), /later 事件 第 1 行不一致.*later events, row 1 differs/],
    ['later-events.jsonl', good.later + '{"坏"\n', /later 事件：JSONL 有 1 行坏行.*later events, 1 bad line/]
  ]) {
    fs.writeFileSync(path.join(dir, name), text)
    const before = look(dir)
    for (const args of [[dir], [dir, '--write']]) {
      const r = command(args)
      assert.deepEqual([r.status, r.out], [1, ''], name)
      assert.match(r.err, want)
      assert.equal(r.err.includes(SECRET) || r.err.includes('还想再去') || r.err.includes(base), false, '不带原话和路径：' + r.err)
    }
    assert.deepEqual(look(dir), before)
    fs.writeFileSync(path.join(dir, 'self-experience.jsonl'), good.exp)
    fs.writeFileSync(path.join(dir, 'later-events.jsonl'), good.later)
  }
  // 库里多一行解析不了的，两边的好行照样一一相等：也不能签
  const db = openDatabase(dir, { readOnly: false })
  try { db.exec("INSERT INTO events (kind, exp_id, at, json) VALUES ('later', 'exp_x', '', '{坏')") } finally { db.close() }
  const before = look(dir)
  const r = command([dir, '--write'])
  assert.deepEqual([r.status, r.out], [1, ''])
  assert.match(r.err, /later 事件：库里有 1 行坏行.*later events, 1 bad row/)
  assert.deepEqual(look(dir), before)
})

sq('章节对不上也不签；内容一样、先后换了也不签', (t) => {
  const { base, old } = moved(t)
  const dir = path.join(base, '有章节的')
  fs.rmSync(path.join(old, 'memory.sqlite'))
  exp.addExperience(old, { text: '下雨，在窗边把信写完' })
  exp.reviseExperience(old, { id: exp.loadAll(old)[0].id, thought: '后来又去过一次' })
  for (const name of ['海边的日子', '下雨的那几天']) openChapter(old, { name, from: '2026-12-01' })
  assert.equal(go([path.join(root, 'tools/migrate-storage.mjs'), old, '--write']).status, 0)
  copyDir(old, dir)
  const swapped = (text) => { const [a, b, ...rest] = text.trimEnd().split('\n'); return [b, a, ...rest].join('\n') + '\n' }
  for (const [name, change, want] of [
    ['chapter-events.jsonl', (s) => s.replace('海边的日子', '山里的日子'), /chapter 事件 第 1 行不一致.*chapter events, row 1 differs/],
    ['chapter-events.jsonl', swapped, /chapter 事件 第 1 行不一致/],
    ['self-experience.jsonl', swapped, /经历 第 1 行不一致/],
    ['later-events.jsonl', swapped, /later 事件 第 1 行不一致/]
  ]) {
    const file = path.join(dir, name)
    const good = fs.readFileSync(file, 'utf8')
    assert.notEqual(change(good), good)
    fs.writeFileSync(file, change(good))
    const before = look(dir)
    const r = command([dir, '--write'])
    assert.deepEqual([r.status, r.out], [1, ''], name)
    assert.match(r.err, want)
    assert.deepEqual(look(dir), before)
    fs.writeFileSync(file, good)
  }
  assert.equal(command([dir, '--write']).status, 0)
})

// ── 指到备份包：改一个字节、多一个文件，好好的包就再也导不进去 ──
const sha = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex')
const deep = (dir) => fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile())
  .map((e) => path.join(e.parentPath || e.path, e.name)).sort().map((file) => [path.relative(dir, file), sha(file)])
// 宿主平时就是这样开库的：读过一次，库就是 WAL 模式了
async function toWal(dir) {
  const backend = await openBackend({ kind: 'sqlite', dir })
  await backend.all()
  await backend.close()
  assert.deepEqual([...fs.readFileSync(path.join(dir, 'memory.sqlite')).subarray(18, 20)], [2, 2])
}
function refused(dir, pkg, run = command) {
  const before = deep(pkg)
  for (const args of [[dir], [dir, '--write']]) {
    const r = run(args)
    assert.deepEqual([r.status, r.out], [1, ''], r.err)
    assert.match(r.err, /这个库在备份包里.*一个字节都没动.*import --data .*再对新目录重签/)
    assert.match(r.err, /inside a backup package; nothing was changed/)
    assert.deepEqual(deep(pkg), before)
  }
}

for (const [name, run] of ENTRIES) {
  sq(name + '：指到备份包就停下，加不加 --write 都一个字节不动；照它说的先导入、再重签，走得通', async (t) => {
    const { base, old } = moved(t)
    const pkg = archive.exportArchive(old, base, { name: '备份 一' }).dir
    refused(pkg, pkg, run)
    archive.verifyArchive(pkg)
    const [from, again] = [...run([pkg]).err.matchAll(/--from "([^"]+)"/g)].map((m) => m[1])
    assert.equal(again, from, '中英两句给的是同一条命令')
    const fresh = path.join(base, '新的数据根')
    const imported = go([path.join(root, 'packages/core/bin/whale-memory.mjs'), 'import', '--data', fresh, '--from', from])
    assert.equal(imported.status, 0, imported.out + imported.err)
    const mem = path.join(fresh, 'plugin-data', 'biomimetic-memory')
    assert.equal(runDoctor(mem).ok, false, '导进来先报过期')
    assert.deepEqual(run([mem, '--write']).status, 0)
    assert.equal(runDoctor(mem).ok, true)
    // Node 22.5 以下打的包，库是原样拷的（WAL 模式）：以前只核对一遍也会多出 -shm、-wal
    await toWal(old)
    const data = path.join(base, 'wal 根')
    fs.mkdirSync(path.join(data, 'plugin-data'), { recursive: true })
    copyDir(old, path.join(data, 'plugin-data', 'biomimetic-memory'))
    const made = go([path.join(root, 'packages/core/bin/whale-memory.mjs'), 'backup', '--data', data, '--out', path.join(base, 'wal 包')], { node: ['--no-experimental-sqlite'] })
    if (/bad option/i.test(made.err)) return
    const walPkg = JSON.parse(made.out).dir
    assert.deepEqual([...fs.readFileSync(path.join(walPkg, 'memory.sqlite')).subarray(18, 20)], [2, 2])
    refused(walPkg, walPkg, run)
    archive.verifyArchive(walPkg)
  })
}

sq('认得出是备份包的：包的里头、走链接进来、清单改了名、旧版本打的、清单坏了一个字', (t) => {
  const { base, old } = moved(t)
  // 记忆目录里有你自己拷的一份旧库，打包时一起带上了
  copyDir(old, path.join(base, '旧的'))
  fs.renameSync(path.join(base, '旧的'), path.join(old, '旧的'))
  const pkg = archive.exportArchive(old, base, { name: 'pkg' }).dir
  refused(path.join(pkg, '旧的'), pkg)
  // 链接指到包，也指到包的里头：后一种只有看真实路径才认得出
  for (const [name, to] of [['链接', pkg], ['链接二', path.join(pkg, '旧的')]]) {
    const link = path.join(base, name)
    try { fs.symlinkSync(to, link, 'junction') } catch { /* 这台机器建不了链接 */ }
    if (fs.existsSync(link)) refused(link, pkg)
  }
  // 只有库是链接、指到包里去：写的还是包里那个文件
  const linked = path.join(base, '库是链接')
  fs.mkdirSync(linked)
  fs.copyFileSync(path.join(old, 'self-experience.jsonl'), path.join(linked, 'self-experience.jsonl'))
  try { fs.symlinkSync(path.join(pkg, 'memory.sqlite'), path.join(linked, 'memory.sqlite'), 'file') } catch { /* 同上 */ }
  if (fs.existsSync(path.join(linked, 'memory.sqlite'))) refused(linked, pkg)
  const manifest = path.join(pkg, 'manifest.json')
  const good = fs.readFileSync(manifest, 'utf8')
  const { manifestSha256, ...rest } = JSON.parse(good)
  assert.ok(manifestSha256)
  for (const text of [JSON.stringify({ ...rest, version: 1 }, null, 2) + '\n', good.replace('{', '['), good.replaceAll('\n', '\r\n')]) {
    fs.writeFileSync(manifest, text)
    refused(pkg, pkg)
  }
  // 记忆目录里有你自己的 manifest.json 时，包的清单叫 whale-memory-export.json；你自己那份目录照常签
  fs.writeFileSync(path.join(old, 'manifest.json'), JSON.stringify({ name: '宿主插件', files: [] }))
  const renamed = archive.exportArchive(old, base, { name: 'renamed' }).dir
  assert.ok(fs.existsSync(path.join(renamed, 'whale-memory-export.json')))
  refused(renamed, renamed)
  assert.equal(command([old, '--write']).status, 0)
})

sq('不是备份包的照常重签：里面有你自己的 manifest.json、上一层有别的清单、旁边放着备份包', (t) => {
  const { base, dir, old } = moved(t)
  fs.writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify({ name: '宿主插件', version: '1.0.0', files: ['index.js'] }))
  fs.writeFileSync(path.join(base, 'manifest.json'), '{"name":"别的程序", 写坏了')
  archive.exportArchive(old, base, { name: 'pkg' })
  assert.deepEqual([command([dir]).status, command([dir, '--write']).status], [0, 0])
  assert.equal(stale(dir), false)
})

sq('整个备份包拷进来当记忆目录用的：先拦下来，照提示把清单挪开就能签', (t) => {
  const { base, old } = moved(t)
  const pkg = archive.exportArchive(old, base, { name: 'pkg' }).dir
  const mem = path.join(base, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(path.dirname(mem))
  copyDir(pkg, mem)
  refused(mem, mem)
  assert.match(command([mem, '--write']).err, /正在用的记忆目录.*manifest[.]json 挪到别处/)
  fs.renameSync(path.join(mem, 'manifest.json'), path.join(base, '挪开的清单.json'))
  assert.equal(command([mem, '--write']).status, 0)
  assert.equal(runDoctor(mem).ok, true)
})

sq('只核对的、拒签的，目录里一个文件都不多；拷去核对的那份库有全部正文，跑完就删', async (t) => {
  const { base, dir } = moved(t)
  await toWal(dir)
  for (const name of ['memory.sqlite-shm', 'memory.sqlite-wal']) fs.rmSync(path.join(dir, name), { force: true })
  const temp = path.join(base, 'temp')
  fs.mkdirSync(temp)
  const env = { TEMP: temp, TMP: temp, TMPDIR: temp }
  const before = look(dir)
  const ok = command([dir], { env })
  assert.deepEqual([ok.status, look(dir), fs.readdirSync(temp)], [0, before, []], ok.err)
  const later = path.join(dir, 'later-events.jsonl')
  const good = fs.readFileSync(later)
  fs.appendFileSync(later, good)
  const changed = look(dir)
  for (const args of [[dir], [dir, '--write']]) {
    const r = command(args, { env })
    assert.equal(r.status, 1)
    assert.deepEqual([look(dir), fs.readdirSync(temp)], [changed, []], args.join(' '))
  }
  fs.writeFileSync(later, good)
  assert.equal(command([dir, '--write'], { env }).status, 0)
  assert.equal(stale(dir), false)
  assert.deepEqual(fs.readdirSync(temp), [])
})

sq('拷去核对的时候库变了：重拷一遍再核；一直在变就停下，说先停掉程序，临时副本照样删', (t) => {
  const { base, dir } = moved(t)
  const temp = path.join(base, 'temp')
  fs.mkdirSync(temp)
  // 每拷完一次主文件，就把它的修改时间拨一下，像有人还在写
  const busy = path.join(base, 'busy.mjs')
  fs.writeFileSync(busy, `import fs from 'node:fs'
const copy = fs.copyFileSync
let left = Number(process.env.CHANGE_TIMES)
fs.copyFileSync = (from, to, ...more) => {
  copy(from, to, ...more)
  if (String(from).endsWith('memory.sqlite') && left-- > 0) fs.utimesSync(from, 1700000000, 1700000000 + left)
}`)
  const during = (times) => command([dir], { node: ['--import', pathToFileURL(busy).href], env: { TEMP: temp, TMP: temp, TMPDIR: temp, CHANGE_TIMES: String(times) } })
  const once = during(1)
  assert.deepEqual([once.status, once.out], [0, '{"ok":true,"write":false}\n'], once.err)
  const always = during(99)
  assert.deepEqual([always.status, always.out], [1, ''])
  assert.match(always.err, /库一直在变：先停掉所有在用这个目录的程序.*stop every program/)
  assert.deepEqual(fs.readdirSync(temp), [])
})

sq('搬完家读库的报错：先说 resign-storage，再说别的；照它做，新登记表和早先只有字节数的登记表都签得好', (t) => {
  const { dir } = moved(t)
  const message = () => { try { exp.loadAll(dir, { backend: 'sqlite' }); return '' } catch (error) { assert.equal(error.code, 'STORAGE_STALE'); return error.message } }
  const inOrder = /先跑 whale-memory resign-storage <记忆目录> 核对.*加 --write.*拒签了先把库另存一份，再重新迁移.*run whale-memory resign-storage <memory-dir> first/
  assert.match(message(), inOrder)
  assert.equal(command([dir, '--write']).status, 0)
  assert.equal(message(), '')
  const db = openDatabase(dir, { readOnly: false })
  try { db.exec('DROP TABLE sources; CREATE TABLE sources (file TEXT PRIMARY KEY, size INTEGER, migrated_at TEXT)') } finally { db.close() }
  assert.match(message(), inOrder)
  assert.equal(command([dir, '--write']).status, 0)
  assert.equal(message(), '')
})

test('没有库、目录不在、这个 Node 没有 node:sqlite：退出 1，说得出原因，什么都不建', (t) => {
  const { dir, base } = moved(t)
  const before = look(dir)
  // Node 20 本来就没有；新的 Node 用开关关掉，两边走同一条路
  const off = command([dir, '--write'], { node: HAS_SQLITE ? ['--no-experimental-sqlite'] : [] })
  assert.deepEqual([off.status, off.out], [1, ''])
  assert.match(off.err, /node:sqlite/)
  assert.deepEqual(look(dir), before)
  if (!HAS_SQLITE) return
  fs.rmSync(path.join(dir, 'memory.sqlite'))
  const without = look(dir)
  for (const target of [dir, path.join(base, '没有这个目录')]) {
    const r = command([target, '--write'])
    assert.deepEqual([r.status, r.out], [1, ''])
    assert.match(r.err, /没有 memory\.sqlite.*no memory\.sqlite/)
  }
  assert.deepEqual(look(dir), without)
  assert.equal(fs.existsSync(path.join(base, '没有这个目录')), false)
})
