// 审计日志的哈希链（lib/audit.js）：新写的每一行带 prev / hash；
// 改内容、删中间一行、调换顺序都要能查出断在第几行；旧行照常读；体检的「坏行」项要报出来。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { tmpDir, safeRemove } from './_safety.mjs'
import * as audit from '../packages/core/lib/audit.js'
import { runDoctor } from '../packages/core/lib/ops/doctor.js'

const FILE = 'audit.jsonl'
const fileOf = (dir) => path.join(dir, FILE)
const rowsOf = (dir) => fs.readFileSync(fileOf(dir), 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
const write = (dir, rows) => fs.writeFileSync(fileOf(dir), rows.map((r) => JSON.stringify(r)).join('\n') + '\n', 'utf8')
const old = (i) => ({ at: '2026-11-0' + ((i % 9) + 1) + 'T08:00:00.000Z', actor: 'host', action: 'read', ids: ['exp_old_' + i], note: '' })

function mem(t) {
  const dir = tmpDir('whale-audit-chain-')
  t.after(() => safeRemove(dir))
  return dir
}

test('新写的行带 prev 和 hash，一条接一条；重算封印对得上', (t) => {
  const dir = mem(t)
  const a = audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_a'], note: '' })
  const b = audit.record(dir, { actor: 'self', action: 'recall', ids: ['exp_a', 'exp_b'], note: 'qsha256:' + audit.queryHash('纸船') })
  assert.equal(a.prev, audit.GENESIS, '第一条接在起点上')
  assert.equal(a.hash, audit.seal(a))
  assert.equal(b.prev, a.hash, '第二条接在第一条的封印上')
  assert.equal(b.hash, audit.seal(b))
  const v = audit.verifyChain(dir)
  assert.deepEqual({ ok: v.ok, lines: v.lines, chained: v.chained, unchained: v.unchained, brokenLine: v.brokenLine, head: v.head }, { ok: true, lines: 2, chained: 2, unchained: 0, brokenLine: null, head: b.hash })
  assert.equal(audit.chainHead(dir), b.hash, '链尾就是最后一条的封印')
})

test('磁盘上键的顺序和空白不影响重算', (t) => {
  const dir = mem(t)
  audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_a'], note: '' })
  const [row] = rowsOf(dir)
  // 把键倒过来排、加上空格重写这一行：内容没变，链不该断
  const keys = Object.keys(row).reverse()
  write(dir, [])
  fs.writeFileSync(fileOf(dir), JSON.stringify(Object.fromEntries(keys.map((k) => [k, row[k]])), null, 2).replace(/\n/g, ' ') + '\n', 'utf8')
  assert.equal(audit.verifyChain(dir).ok, true)
})

test('改了一行的内容：断在那一行，说是被改过', (t) => {
  const dir = mem(t)
  for (let i = 0; i < 4; i++) audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_' + i], note: '第 ' + i + ' 次' })
  const rows = rowsOf(dir)
  rows[2].note = '第 2 次（被人改了）'
  write(dir, rows)
  const v = audit.verifyChain(dir)
  assert.equal(v.ok, false)
  assert.equal(v.brokenLine, 3)
  assert.match(v.reason, /被改过/)
})

test('换了 actor 也算改：断在同一行', (t) => {
  const dir = mem(t)
  for (let i = 0; i < 3; i++) audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_' + i] })
  const rows = rowsOf(dir)
  rows[0].actor = 'someone-else'
  write(dir, rows)
  const v = audit.verifyChain(dir)
  assert.equal(v.ok, false)
  assert.equal(v.brokenLine, 1)
})

test('删掉中间一行：从下一行起接不上', (t) => {
  const dir = mem(t)
  for (let i = 0; i < 4; i++) audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_' + i] })
  const rows = rowsOf(dir)
  rows.splice(1, 1)
  write(dir, rows)
  const v = audit.verifyChain(dir)
  assert.equal(v.ok, false)
  assert.equal(v.brokenLine, 2)
  assert.match(v.reason, /接不上/)
})

test('调换两行的顺序：断', (t) => {
  const dir = mem(t)
  for (let i = 0; i < 4; i++) audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_' + i] })
  const rows = rowsOf(dir)
  const swapped = [rows[0], rows[2], rows[1], rows[3]]
  write(dir, swapped)
  const v = audit.verifyChain(dir)
  assert.equal(v.ok, false)
  assert.equal(v.brokenLine, 2)
})

test('旧行（没有封印的）夹在中间：照常读、不上链，新行跨过它接上', (t) => {
  const dir = mem(t)
  const a = audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_a'] })
  // 模拟旧版本又写了一行（不知道封印）
  fs.appendFileSync(fileOf(dir), JSON.stringify(old(1)) + '\n', 'utf8')
  const b = audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_b'] })
  assert.equal(b.prev, a.hash, '新行接在最后一个上链行上，不因为中间有旧行就断')
  const v = audit.verifyChain(dir)
  assert.deepEqual([v.ok, v.lines, v.chained, v.unchained, v.unchainedAfterChain, v.head], [true, 3, 2, 1, 1, b.hash])
  assert.equal(audit.chainHead(dir), b.hash)
  // 旧行被改，链看不出来——它本来就没有保护，但照常读得到
  const rows = rowsOf(dir)
  assert.equal(rows[1].hash, undefined)
  assert.equal(audit.read(dir).length, 3, '旧行照常读得到')
})

test('升级：文件里全是旧行，验得过；之后写的新行从起点开始', (t) => {
  const dir = mem(t)
  write(dir, [old(1), old(2), old(3)])
  assert.deepEqual([audit.verifyChain(dir).ok, audit.verifyChain(dir).unchained, audit.chainHead(dir)], [true, 3, audit.GENESIS])
  const row = audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_new'] })
  assert.equal(row.prev, audit.GENESIS)
  assert.deepEqual([audit.verifyChain(dir).ok, audit.verifyChain(dir).chained, audit.verifyChain(dir).unchained, audit.verifyChain(dir).unchainedAfterChain], [true, 1, 3, 0], '升级前的旧行在链前面，不算链后的无封印行')
})

test('没有审计文件：空链，验得过，链尾是起点', (t) => {
  const dir = mem(t)
  fs.mkdirSync(dir, { recursive: true })
  assert.deepEqual(audit.verifyChain(dir), { ok: true, lines: 0, chained: 0, unchained: 0, unchainedAfterChain: 0, restarts: 0, brokenLine: null, reason: '', head: audit.GENESIS })
  assert.equal(audit.chainHead(dir), audit.GENESIS)
  const { hash } = audit.record(dir, { actor: 'host', action: 'read' })
  fs.unlinkSync(fileOf(dir))
  const missing = audit.verifyChain(dir, { expectHead: hash })
  assert.equal(missing.ok, false)
  assert.match(missing.reason, /链尾/)
})

test('末尾被删：拿抄下来的链尾来验就看得出来；拿现在的链尾验是完整的', (t) => {
  const dir = mem(t)
  for (let i = 0; i < 5; i++) audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_' + i] })
  const kept = audit.chainHead(dir)
  write(dir, rowsOf(dir).slice(0, 3))
  const stale = audit.verifyChain(dir, { expectHead: kept })
  assert.deepEqual([stale.ok, stale.brokenLine, stale.reason.length > 0], [false, 3, true])
  assert.match(stale.reason, /链尾/)
  assert.equal(audit.verifyChain(dir).ok, true, '光看链本身看不出末尾被删')
  assert.equal(audit.verifyChain(dir, { expectHead: audit.chainHead(dir) }).ok, true)
})

test('坏行：无法解析、只带一半封印，都断并指出第几行；坏行数照旧数得出来', (t) => {
  const dir = mem(t)
  audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_a'] })
  fs.appendFileSync(fileOf(dir), '{这不是 JSON\n', 'utf8')
  let v = audit.verifyChain(dir)
  assert.deepEqual([v.ok, v.brokenLine], [false, 2])
  assert.equal(audit.badLines(dir), 1)

  const dir2 = mem(t)
  const dir3 = mem(t)
  audit.record(dir3, { actor: 'self', action: 'read', ids: ['exp_a'] })
  const [row] = rowsOf(dir3)
  write(dir2, [row, { ...old(1), hash: 'a'.repeat(64) }, old(2)])
  v = audit.verifyChain(dir2)
  assert.deepEqual([v.ok, v.brokenLine], [false, 2])
  assert.equal(audit.badLines(dir2), 1)
  assert.equal(audit.isValid({ ...row, hash: [row.hash] }), false)
  assert.equal(audit.isValid({ ...old(3), hash: 'abc' }), false, '封印不是 64 位十六进制不合格')
})

test('一行很长（超过一块 64KB）、文件跨多块：链尾照样找得到，链是完整的', (t) => {
  const dir = mem(t)
  const many = Array.from({ length: 4000 }, (_, i) => 'exp_' + String(i).padStart(6, '0') + '_汉字标识')
  const a = audit.record(dir, { actor: 'host', action: 'recall', ids: many })
  const b = audit.record(dir, { actor: 'host', action: 'recall', ids: many })
  assert.ok(fs.statSync(fileOf(dir)).size > 128 * 1024, '文件要大到跨好几块')
  assert.equal(b.prev, a.hash)
  assert.equal(audit.chainHead(dir), b.hash)
  assert.equal(audit.verifyChain(dir).ok, true)
  // 旧行在最后、而且很长：往前跨过它找到上链行
  fs.appendFileSync(fileOf(dir), JSON.stringify({ ...old(9), ids: many }) + '\n', 'utf8')
  const c = audit.record(dir, { actor: 'host', action: 'read', ids: ['exp_c'] })
  assert.equal(c.prev, b.hash)
  assert.equal(audit.verifyChain(dir).ok, true)
})

test('上一行末尾没有换行（写到一半断了）：新行另起一行，不接坏行', (t) => {
  const dir = mem(t)
  const a = audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_a'] })
  fs.appendFileSync(fileOf(dir), '{"at":"2026-11-01T08:00:00.000Z","actor":"self","act', 'utf8')
  const b = audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_b'] })
  assert.equal(b.prev, a.hash)
  const text = fs.readFileSync(fileOf(dir), 'utf8')
  assert.equal(text.includes('\n{"at":"' + b.at), true, '新行另起了一行')
})

test('体检：审计链断了，「坏行」一项不过并指出第几行；链完整时照常通过', (t) => {
  const dir = mem(t)
  audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_a'] })
  audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_b'] })
  const named = (report) => report.checks.find((c) => c.name === '坏行')
  assert.equal(named(runDoctor(dir)).ok, true)
  const rows = rowsOf(dir)
  rows[0].ids = ['exp_someone_else']
  write(dir, rows)
  const bad = named(runDoctor(dir))
  assert.equal(bad.ok, false)
  assert.match(bad.detail, /audit\.jsonl 第 1 行审计链断了/)
  assert.equal(runDoctor(dir).checks.length, 7, '审计链不新开检查项：六项 + 0.37 起的「文件分类」')
})

test('上链以后插进一行无封印的伪造行：链核不了，不判失败，但 unchainedAfterChain 和体检都把它报出来', (t) => {
  const dir = mem(t)
  audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_a'] })
  audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_b'] })
  const named = (report) => report.checks.find((c) => c.name === '坏行')
  assert.doesNotMatch(named(runDoctor(dir)).detail, /没有封印/, '全是上链行时不提')
  const rows = rowsOf(dir)
  const forged = { at: '2026-11-03T08:00:00.000Z', actor: 'someone', action: 'erase', ids: ['exp_forged'], note: '' }
  write(dir, [rows[0], forged, rows[1]])
  const v = audit.verifyChain(dir)
  assert.deepEqual([v.ok, v.unchained, v.unchainedAfterChain], [true, 1, 1])
  const item = named(runDoctor(dir))
  assert.equal(item.ok, true, '和旧版本混写分不开，所以不判红')
  assert.match(item.detail, /上链以后有 1 行没有封印/)
})

test('另起一段：链开始以后又有一行接在起点上，每段各自核过，不判断，restarts 和体检把段数报出来', (t) => {
  const dir = mem(t)
  for (let i = 0; i < 2; i++) audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_a' + i] })
  const first = rowsOf(dir)
  const other = mem(t)
  for (let i = 0; i < 2; i++) audit.record(other, { actor: 'self', action: 'read', ids: ['exp_b' + i] })
  write(dir, [...first, ...rowsOf(other)])
  const v = audit.verifyChain(dir)
  assert.deepEqual([v.ok, v.chained, v.restarts, v.head], [true, 4, 1, rowsOf(other)[1].hash])
  const next = audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_c'] })
  assert.equal(next.prev, rowsOf(other)[1].hash, '新行接在最后一段的链尾上')
  const item = runDoctor(dir).checks.find((c) => c.name === '坏行')
  assert.equal(item.ok, true)
  assert.match(item.detail, /1 处另起了一条链/)
})

test('另起一段不放过删改：第二段里删掉中间一行照样断；开头被剪掉照样断', (t) => {
  const dir = mem(t)
  for (let i = 0; i < 2; i++) audit.record(dir, { actor: 'self', action: 'read', ids: ['exp_a' + i] })
  const other = mem(t)
  for (let i = 0; i < 3; i++) audit.record(other, { actor: 'self', action: 'read', ids: ['exp_b' + i] })
  const b = rowsOf(other)
  write(dir, [...rowsOf(dir), b[0], b[2]])
  const cut = audit.verifyChain(dir)
  assert.deepEqual([cut.ok, cut.brokenLine], [false, 4])
  write(dir, [b[1], b[2]])
  const head = audit.verifyChain(dir)
  assert.deepEqual([head.ok, head.brokenLine, head.restarts], [false, 1, 0], '第一条上链行的 prev 不是起点：开头被剪掉了')
})

test('归档导入：同一个库的旧备份恢复回来，链完整、不另起；别的库的备份导进来，另起一段而不是断', async (t) => {
  const { exportArchive, importArchive } = await import('../packages/core/lib/archive.js')
  const exp = await import('../packages/core/lib/self-experience.js')
  const root = mem(t)
  const lib = (name) => { const d = path.join(root, name); fs.mkdirSync(d); exp.addExperience(d, { text: name + ' 的一件虚构小事' }); return d }
  const note = (d, n) => { for (let i = 0; i < n; i++) audit.noteRead(d, { actor: 'host', ids: [], note: 'n' + i }) }

  const same = lib('same')
  note(same, 2)
  const snap = exportArchive(same, path.join(root, 'out-same')).dir
  note(same, 2)
  importArchive(snap, same, { force: true })
  const s = audit.verifyChain(same)
  assert.deepEqual([s.ok, s.chained, s.restarts], [true, 4, 0])

  const x = lib('x')
  note(x, 2)
  const xs = exportArchive(x, path.join(root, 'out-x')).dir
  const y = lib('y')
  note(y, 2)
  importArchive(xs, y, { force: true })
  const v = audit.verifyChain(y)
  assert.deepEqual([v.ok, v.chained, v.restarts], [true, 4, 1])
  assert.equal(runDoctor(y).checks.find((c) => c.name === '坏行').ok, true)
})
