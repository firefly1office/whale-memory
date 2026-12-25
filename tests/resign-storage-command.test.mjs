// whale-memory resign-storage：复制、恢复过的 memory.sqlite 无损重签，装了包就能用；tools/resign-storage.mjs 是同一份实现的薄包装。
// 守住：不加 --write 不动；用法不对什么都不做；对不上不签；两个入口一个样。
// 「动没动」按整个目录的文件名、内容和修改时间比。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { tmpDir, safeRemove } from './_safety.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import { openDatabase, readRecords, readEvents } from '../packages/core/lib/sqlite-store.js'
import { runDoctor } from '../packages/core/lib/ops/doctor.js'

const root = fileURLToPath(new URL('../', import.meta.url))
const HAS_SQLITE = typeof process.getBuiltinModule === 'function' && Boolean(process.getBuiltinModule('node:sqlite'))
const sq = HAS_SQLITE ? test : (name, fn) => test(name, { skip: '这个 Node 没有 node:sqlite' }, fn)
const SECRET = '码头那天的风很大'

const go = (args, { cwd, node = [] } = {}) => {
  const r = spawnSync(process.execPath, [...node, ...args], { cwd, encoding: 'utf8', timeout: 60000, env: { ...process.env, WHALE_DATA_DIR: '' } })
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
