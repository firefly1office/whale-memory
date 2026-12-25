// 两个迁移和它们的回滚：换文件之前，备份和新文件都先落到盘上；改完名，目录也落盘。
// 只核先后，没有真断过电。全部用临时目录和虚构数据。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { safeRemove, tmpDir } from './_safety.mjs'
import { loadAll } from '../packages/core/lib/self-experience.js'
import * as later from '../tools/migrate-later-events.mjs'
import * as recall from '../tools/migrate-recall-events.mjs'

const MAIN = 'self-experience.jsonl'
const AT = '2026-11-01T03:00:00.000Z'
const note = (thought) => ({ at: AT, day: '2026-11-01', thought })
const line = (row) => JSON.stringify(row) + '\n'
const TOOLS = {
  后记: { ...later, events: 'later-events.jsonl', one: (id, thought) => line({ id, ...note(thought) }) },
  想起: { ...recall, events: 'recall-events.jsonl', one: (id, query) => line({ id, at: AT, query, chatKey: '' }) }
}

// 停电的时候，写了没落盘的字、改了名没落盘的目录，都不算数。所以每次改名、每次删旧文件的那一刻，前面写过的都得在盘上了。
// 跑一遍 run，返回做不到的地方。late：不拿锁的进程，在旧文件多了一个名字以后又追加的一行（只加一次）。noLinks：盘不支持硬链接。
// Windows 不让目录落盘，试过就算
function unsafe({ mem, late = {}, noLinks = false }, run) {
  const real = Object.fromEntries(['openSync', 'fsyncSync', 'writeSync', 'writeFileSync', 'appendFileSync', 'copyFileSync', 'linkSync', 'renameSync', 'rmSync'].map((name) => [name, fs[name]]))
  const names = new Map() // 打开着的句柄是哪个文件
  const open = new Set() // 写过、还没落盘的；目录：里面的名字变过、还没落盘的
  const found = []
  const full = (file) => names.get(file) ?? path.resolve(String(file))
  const short = (file) => path.basename(file).replace(/[.]tmp-.+$/, '.tmp').replace(/^self-experience-pre-.+?(?=[.]jsonl)/, '备份')
  const locks = (file) => String(file).includes('.lock')
  const wrote = (file) => {
    if (locks(full(file))) return
    open.add(full(file))
    if (path.dirname(full(file)) !== mem) open.add(path.dirname(full(file))) // 备份的名字也要在盘上
  }
  const settled = (what, file) => { if (open.size) found.push(what + ' ' + short(file) + ' 的时候，还没落盘：' + [...open].map(short).join('、')) }
  const isDir = (file) => { try { return fs.statSync(file).isDirectory() } catch { return false } }
  Object.assign(fs, {
    openSync(file, ...rest) {
      try { const fd = real.openSync(file, ...rest); names.set(fd, path.resolve(String(file))); return fd } catch (error) { if (isDir(file)) open.delete(full(file)); throw error }
    },
    fsyncSync(fd) {
      if (isDir(names.get(fd))) open.delete(names.get(fd))
      real.fsyncSync(fd)
      open.delete(names.get(fd))
    },
    writeSync(fd, ...rest) { wrote(fd); return real.writeSync(fd, ...rest) },
    writeFileSync(file, ...rest) { wrote(file); real.writeFileSync(file, ...rest) },
    appendFileSync(file, ...rest) { wrote(file); real.appendFileSync(file, ...rest) },
    copyFileSync(from, to, ...rest) { real.copyFileSync(from, to, ...rest); wrote(to) },
    linkSync(from, to) {
      if (noLinks) throw Object.assign(new Error('EPERM'), { code: 'EPERM' })
      if (String(from).includes('.tmp-')) settled('建', to)
      real.linkSync(from, to)
      if (String(from).includes('.tmp-')) open.add(path.dirname(full(to)))
      const name = path.basename(String(from))
      if (late[name]) { const fd = real.openSync(from, 'a'); real.writeSync(fd, late[name]); fs.closeSync(fd); delete late[name] }
    },
    renameSync(from, to) {
      if (!locks(to)) settled('换上', to)
      real.renameSync(from, to)
      if (!locks(to)) open.add(path.dirname(full(to)))
    },
    rmSync(file, ...rest) { if (!locks(file)) settled('删掉', file); real.rmSync(file, ...rest) }
  })
  try { run() } finally { Object.assign(fs, real) }
  settled('做完', mem)
  return found
}

function legacy(t, tool, had) {
  const data = tmpDir('whale-fsync-')
  t.after(() => safeRemove(data))
  const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
  fs.mkdirSync(mem, { recursive: true })
  const row = (id, extra) => line({ id, at: AT, day: '2026-11-01', then: { text: id }, ...extra })
  fs.writeFileSync(path.join(mem, MAIN), row('exp_a', { recalls: 2, later: [note('行里的后记')] }) + row('exp_b'))
  if (had) fs.writeFileSync(path.join(mem, tool.events), tool.one('exp_b', '原来就有'))
  return { data, mem }
}

for (const [kind, tool] of Object.entries(TOOLS)) {
  test(kind + '迁移：备份落了盘才动正式文件，新文件落了盘才改名，改完名目录也落盘', (t) => {
    for (const had of [false, true]) {
      const { data, mem } = legacy(t, tool, had)
      // 迁移的空当里，不拿锁的进程又往两份旧文件里各写了一行：接到新文件后面的，也得落了盘才删旧的
      const late = { [MAIN]: line({ id: 'exp_c', at: AT, day: '2026-11-01', then: { text: '空当里写的' } }), [tool.events]: tool.one('exp_c', '空当里写的') }
      let res
      assert.deepEqual(unsafe({ mem, late }, () => { res = tool.migrate({ dataDir: data, apply: true }) }), [], had ? '原来有事件文件' : '原来没有事件文件')
      assert.equal(res.ok, true, JSON.stringify(res))
      assert.deepEqual(Object.keys(late), had ? [] : [tool.events], '前提：空当里真的写进去了')
      const [a, b, c] = loadAll(mem)
      assert.deepEqual([a.recalls, a.later.length, b.id, c.then.text], [2, 1, 'exp_b', '空当里写的'])
      assert.equal(kind === '想起' ? c.recalls || 0 : c.later.length, had ? 1 : 0)
    }
  })

  test(kind + '迁移的回滚：换之前落盘，挪开以后目录也落盘；不支持硬链接的盘上，复制出来的那份也先落盘', (t) => {
    for (const had of [false, true]) for (const noLinks of [false, true]) {
      const { data, mem } = legacy(t, tool, had)
      const res = tool.migrate({ dataDir: data, apply: true })
      assert.equal(res.ok, true, JSON.stringify(res))
      fs.appendFileSync(path.join(mem, tool.events), tool.one('exp_b', '迁移以后写的'))
      assert.deepEqual(unsafe({ mem, noLinks }, () => { tool.rollback({ dataDir: data, backup: res.backup, force: true }) }), [], JSON.stringify({ had, noLinks }))
      assert.match(fs.readFileSync(path.join(mem, MAIN), 'utf8'), /"recalls":2.*行里的后记/)
    }
  })
}

// 落盘那一下出错（盘坏了、满了）：要报出来，不能当成写好了接着换
function broken(at, run) {
  const real = fs.fsyncSync
  let n = 0
  fs.fsyncSync = (fd) => {
    if (!fs.fstatSync(fd).isDirectory() && ++n === at) throw Object.assign(new Error('EIO'), { code: 'EIO' })
    return real(fd)
  }
  try { const out = run(); return { failed: !out.ok, hit: n >= at } } catch (error) { assert.equal(error.code, 'EIO', String(error)); return { failed: true, hit: true } } finally { fs.fsyncSync = real }
}
for (const [kind, tool] of Object.entries(TOOLS)) {
  test(kind + '迁移和回滚：哪一次落盘出错都报出来，两份文件照旧；盘好了再跑，正好一份', (t) => {
    const make = () => {
      const data = tmpDir('whale-eio-')
      t.after(() => safeRemove(data))
      const mem = path.join(data, 'plugin-data', 'biomimetic-memory')
      fs.mkdirSync(mem, { recursive: true })
      fs.writeFileSync(path.join(mem, MAIN), line({ id: 'exp_a', at: AT, day: '2026-11-01', then: { text: '灯塔' }, recalls: 2, later: [note('那天风很大')] }))
      fs.writeFileSync(path.join(mem, tool.events), tool.one('exp_a', '原来就有的').replace('T03', 'T04').replace(kind === '想起' ? 'exp_a' : '（不换）', 'exp_b'))
      return { data, both: () => [MAIN, tool.events].map((n) => fs.readFileSync(path.join(mem, n), 'utf8')), seen: () => loadAll(mem).map((r) => [(r.later || []).map((l) => l.thought), r.recalls]) }
    }
    const whole = make()
    const done = tool.migrate({ dataDir: whole.data, apply: true })
    assert.equal(done.ok, true, JSON.stringify(done))
    const want = whole.seen()
    let steps = 0
    for (let at = 1; ; at += 1) {
      const { data, both, seen } = make()
      const before = both()
      const r = broken(at, () => tool.migrate({ dataDir: data, apply: true }))
      if (!r.hit) break
      steps = at
      assert.deepEqual([r.failed, both()], [true, before], '第 ' + at + ' 次落盘')
      assert.equal(tool.migrate({ dataDir: data, apply: true }).ok, true)
      assert.deepEqual(seen(), want)
    }
    assert.ok(steps >= 5, '备份两份、清单、两份新文件，至少五次：' + steps)

    const after = whole.both()
    for (let at = 1; at <= 2; at += 1) {
      assert.deepEqual(broken(at, () => tool.rollback({ dataDir: whole.data, backup: done.backup })), { failed: true, hit: true })
      assert.deepEqual(whole.both(), after, '回滚第 ' + at + ' 次落盘出错，两份都还是回滚前的')
    }
    assert.equal(tool.rollback({ dataDir: whole.data, backup: done.backup }).ok, true)
  })
}
