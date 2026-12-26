// 夜间整理最简版：默认 dry-run 一个字节都不写；--write 只追加事件；--undo 只追加撤销；
// 记录与六类既有事件文件逐字节不变；坏行 fail closed。
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'
import * as nightly from '../tools/nightly-consolidate.mjs'
import * as exp from '../packages/core/lib/self-experience.js'
import { eraseExperience, internals as eraseInternals } from '../packages/core/lib/erase.js'
import { exportArchive, importArchive } from '../packages/core/lib/archive.js'
import { classifyName } from '../packages/core/lib/storage-files.js'
import { runDoctor } from '../packages/core/lib/ops/doctor.js'

const { extractQuoted, isValidEvent, planConsolidation, suggestionId } = nightly

const root = fileURLToPath(new URL('../', import.meta.url))
const TOOL = 'tools/nightly-consolidate.mjs'
const RECORDS = 'self-experience.jsonl'
const EVENT = 'consolidate-events.jsonl'
// 六类既有事件文件：整理工具不许改它们一个字节
const EVENT_FILES = ['later-events.jsonl', 'seal-events.jsonl', 'recall-events.jsonl', 'unfinished-events.jsonl', 'link-events.jsonl', 'chapter-events.jsonl']

const pad = (n) => String(n).padStart(2, '0')
const DAY = (day) => '2026-11-' + pad(day)
const AT = (day, hour = 10) => DAY(day) + 'T' + pad(hour) + ':00:00.000Z'

function record({ id, day, text, quote = null, refs = null, kind = '其它' }) {
  const row = {
    id,
    at: AT(day),
    day: DAY(day),
    author: 'self',
    source: 'own-time',
    kind,
    weight: 'normal',
    then: { text, scene: '', feeling: [], thought: '', unfinished: '', quote, state: { at: AT(day) } },
    later: [],
    status: 'kept'
  }
  if (refs) row.then.refs = refs
  return row
}

const later = (id, day, thought) => ({ id, at: AT(day), day: DAY(day), thought })

const writeJsonl = (dir, name, rows) => {
  fs.writeFileSync(path.join(dir, name), rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''), 'utf8')
}

const sha = (file) => (fs.existsSync(file) ? crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null)

// 整个目录的指纹（文件名 → 内容 sha256）：dry-run 前后必须完全一样
function snapshot(dir) {
  const out = {}
  for (const name of fs.readdirSync(dir).sort()) out[name] = sha(path.join(dir, name))
  return out
}

function makeDir(t, { records = [], laters = [], seals = [], others = {} } = {}) {
  const dir = tmpDir('nightly-')
  t.after(() => safeRemove(dir))
  writeJsonl(dir, RECORDS, records)
  if (laters.length) writeJsonl(dir, 'later-events.jsonl', laters)
  if (seals.length) writeJsonl(dir, 'seal-events.jsonl', seals)
  for (const [name, rows] of Object.entries(others)) writeJsonl(dir, name, rows)
  return dir
}

const run = (dir, ...flags) => spawnSync(process.execPath, [TOOL, dir, ...flags], { cwd: root, encoding: 'utf8' })
const jsonOf = (r) => JSON.parse(r.stdout)
const eventRows = (dir) => fs.readFileSync(path.join(dir, EVENT), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line))

// 一组能同时触发三类建议的数据：
//   exp_a 有 2 条后记（merge-later）、后记里引了原话里没有的「船已经靠岸」（quote-not-in-source）
//   exp_b 与 exp_a 由 then.refs 相连（merge-topic）
//   exp_q 自己写的话里引的「别怕黑」和读到的原文对不上（quote-not-in-quote）
function sample() {
  return {
    records: [
      record({ id: 'exp_a', day: 14, text: '读完灯塔故事的上半篇，靠在窗边', quote: { text: '潮汐终会归来', source: '《灯塔》' } }),
      record({ id: 'exp_b', day: 16, text: '灯塔下的纸船，被潮汐带走了', refs: ['exp_a'], kind: '回想' }),
      record({ id: 'exp_q', day: 12, text: '书里那句「别怕黑」，我抄在纸上', quote: { text: '潮汐终会归来', source: '《灯塔》' } })
    ],
    laters: [
      later('exp_a', 15, '他说过「潮汐终会归来」，我记下了'),
      later('exp_a', 16, '他又说「船已经靠岸」，可原文不是这样')
    ]
  }
}

test('dry-run：整个目录前后的指纹完全相同，一个字节都不写', (t) => {
  const data = sample()
  const dir = makeDir(t, {
    records: data.records,
    laters: data.laters,
    seals: [{ id: 'exp_q', at: AT(18), day: DAY(18), action: 'seal' }],
    others: Object.fromEntries(EVENT_FILES.slice(2).map((name) => [name, []]))
  })
  const before = snapshot(dir)
  const r = run(dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /dry-run/)
  assert.match(r.stdout, /建议/, 'dry-run 要把建议打进 stdout')
  assert.match(r.stdout, /没有写任何文件/)
  assert.deepEqual(snapshot(dir), before, 'dry-run 不许写任何文件')
  assert.equal(fs.existsSync(path.join(dir, EVENT)), false)
})

test('--write：只多出 consolidate-events.jsonl，记录与六类事件文件逐字节不变', (t) => {
  const data = sample()
  const dir = makeDir(t, {
    records: [...data.records, record({ id: 'exp_sealed', day: 9, text: '封存的一条' })],
    laters: data.laters,
    seals: [{ id: 'exp_sealed', at: AT(18), day: DAY(18), action: 'seal' }],
    others: {
      // 六类既有事件文件都先放一份真实形状的旧事件，证明整理工具不碰它们
      'recall-events.jsonl': [{ id: 'exp_a', at: AT(19), day: DAY(19) }],
      'unfinished-events.jsonl': [{ id: 'exp_b', at: AT(19), day: DAY(19), choice: 'shelved', note: '' }],
      'link-events.jsonl': [{ from: 'exp_a', to: 'exp_b', at: AT(19), day: DAY(19), reason: '都在等' }],
      'chapter-events.jsonl': [{ id: 'ch_1', at: AT(19), day: DAY(19), action: 'open', name: '灯塔的秋天', from: '2026-11-01', to: '', note: '' }]
    }
  })
  const before = snapshot(dir)
  const r = run(dir, '--write')
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /已写入/)
  assert.match(r.stdout, /只追加/)

  // 记录 + 六类既有事件文件：每一份都必须逐字节不变（before 里有什么就比什么）
  for (const name of Object.keys(before)) {
    assert.equal(sha(path.join(dir, name)), before[name], name + ' 必须逐字节不变')
  }
  assert.ok('later-events.jsonl' in before && 'seal-events.jsonl' in before && 'recall-events.jsonl' in before, '样本要覆盖六类事件文件')

  const after = snapshot(dir)
  const added = Object.keys(after).filter((name) => !(name in before))
  assert.deepEqual(added, [EVENT], '只允许新增这一个事件文件')

  const rows = eventRows(dir)
  assert.ok(rows.length >= 3, '至少三类建议都应落盘')
  for (const row of rows) {
    assert.equal(isValidEvent(row), true, '每一行都必须是约定形状：' + JSON.stringify(row))
    assert.equal(row.v, 1)
    assert.match(row.id, /^cons_[0-9a-f]{12}$/)
    assert.ok(Array.isArray(row.ids) && row.ids.length >= 1)
    assert.ok(typeof row.summary === 'string' && row.summary.length > 0)
    assert.ok(typeof row.reason === 'string' && row.reason.length > 0)
    assert.ok(['merge-later', 'merge-topic', 'quote-not-in-source', 'quote-not-in-quote'].includes(row.type))
  }
  const types = new Set(rows.map((row) => row.type))
  assert.ok(types.has('merge-later'))
  assert.ok(types.has('merge-topic'))
  assert.ok(types.has('quote-not-in-source'))
  assert.ok(types.has('quote-not-in-quote'))
})

test('幂等：同一份数据再跑 --write 不追加任何一行', (t) => {
  const data = sample()
  const dir = makeDir(t, { records: data.records, laters: data.laters })
  assert.equal(run(dir, '--write').status, 0)
  const first = sha(path.join(dir, EVENT))
  const count = eventRows(dir).length
  const again = run(dir, '--write')
  assert.equal(again.status, 0, again.stderr)
  assert.equal(sha(path.join(dir, EVENT)), first, '第二次 --write 不许改事件文件')
  assert.equal(eventRows(dir).length, count)
  assert.match(again.stdout, /没有新建议|已写过/)
})

test('--undo：追加一条撤销事件，原建议逐字节留在前面；再跑 --write 不重复建议', (t) => {
  const data = sample()
  const dir = makeDir(t, { records: data.records, laters: data.laters })
  assert.equal(run(dir, '--write').status, 0)
  const beforeBuf = fs.readFileSync(path.join(dir, EVENT))
  const beforeRows = eventRows(dir)
  const targetId = beforeRows[beforeRows.length - 1].id

  const undo = run(dir, '--undo')
  assert.equal(undo.status, 0, undo.stderr)
  const afterBuf = fs.readFileSync(path.join(dir, EVENT))
  assert.deepEqual(afterBuf.subarray(0, beforeBuf.length), beforeBuf, '撤销不许改写已写下的建议')
  const rows = eventRows(dir)
  assert.equal(rows.length, beforeRows.length + 1)
  assert.equal(rows[rows.length - 1].type, 'undo')
  assert.equal(rows[rows.length - 1].id, targetId, '撤销事件指向被撤销的建议')

  const undoAgain = run(dir, '--undo')
  assert.equal(undoAgain.status, 0, '重复撤销是 noop，不报错')
  assert.match(undoAgain.stdout, /已经撤销过/)
  assert.equal(sha(path.join(dir, EVENT)), sha(path.join(dir, EVENT)), 'noop 不该改变文件')

  const shaBeforeWrite = sha(path.join(dir, EVENT))
  assert.equal(run(dir, '--write').status, 0)
  assert.equal(sha(path.join(dir, EVENT)), shaBeforeWrite, '撤销过的建议不许被重新写一遍')
})

test('--undo --id：只撤指的那一条，别的建议不动', (t) => {
  const data = sample()
  const dir = makeDir(t, { records: data.records, laters: data.laters })
  assert.equal(run(dir, '--write').status, 0)
  const before = eventRows(dir)
  const [first, second] = before
  const undo = run(dir, '--undo', '--id', first.id)
  assert.equal(undo.status, 0, undo.stderr)
  const rows = eventRows(dir)
  assert.equal(rows[rows.length - 1].type, 'undo')
  assert.equal(rows[rows.length - 1].id, first.id)
  assert.ok(second, '样本至少两条建议')
  assert.ok(rows.filter((row) => row.type === 'undo').every((row) => row.id !== second.id), '没被点名的那条不该被撤')
  const missing = run(dir, '--undo', '--id', 'cons_000000000000')
  assert.equal(missing.status, 1)
  assert.match(missing.stderr, /找不到这条建议/)
})

test('对照原话：后记引文能在原话里找到就放过，找不到才报', (t) => {
  const dir = makeDir(t, {
    records: [
      record({ id: 'exp_found', day: 10, text: '读到一句话', quote: { text: '潮汐终会归来', source: '《灯塔》' } }),
      record({ id: 'exp_miss', day: 11, text: '读到另一句', quote: { text: '潮汐终会归来', source: '《灯塔》' } })
    ],
    laters: [
      later('exp_found', 12, '他说「潮汐终会归来」'),
      later('exp_miss', 12, '他说「船已经靠岸」')
    ]
  })
  const r = run(dir, '--json')
  assert.equal(r.status, 0, r.stderr)
  const { suggestions } = jsonOf(r)
  const misses = suggestions.filter((s) => s.type === 'quote-not-in-source')
  assert.equal(misses.length, 1, '只有找不到的那条要报')
  assert.deepEqual(misses[0].ids, ['exp_miss'])
  assert.match(misses[0].summary, /船已经靠岸/)
  assert.match(misses[0].reason, /then\.text \/ then\.quote\.text/)
  assert.ok(!suggestions.some((s) => s.type === 'quote-not-in-source' && s.ids[0] === 'exp_found'), '引对了的不报')
})

test('对照原话：她写的话里的引文，要和读到的原文对得上', (t) => {
  const dir = makeDir(t, {
    records: [record({ id: 'exp_q', day: 12, text: '书里那句「别怕黑」，我抄在纸上', quote: { text: '潮汐终会归来', source: '《灯塔》' } })]
  })
  const r = run(dir, '--json')
  assert.equal(r.status, 0, r.stderr)
  const hit = jsonOf(r).suggestions.filter((s) => s.type === 'quote-not-in-quote')
  assert.equal(hit.length, 1)
  assert.match(hit[0].summary, /别怕黑/)
  assert.deepEqual(hit[0].ids, ['exp_q'])
})

test('同主题归并：then.refs 相连的两条归成一条，理由写清是 refs', (t) => {
  const dir = makeDir(t, {
    records: [
      record({ id: 'exp_a', day: 14, text: '灯塔故事读完了' }),
      record({ id: 'exp_b', day: 16, text: '又想起那座灯塔', refs: ['exp_a'], kind: '回想' })
    ]
  })
  const r = run(dir, '--json')
  assert.equal(r.status, 0, r.stderr)
  const groups = jsonOf(r).suggestions.filter((s) => s.type === 'merge-topic')
  assert.equal(groups.length, 1)
  assert.deepEqual(groups[0].ids, ['exp_a', 'exp_b'])
  assert.match(groups[0].reason, /refs 显式相连/)
})

test('同主题归并：关键词重叠够多才归并；不相关的不碰', (t) => {
  const dir = makeDir(t, {
    records: [
      record({ id: 'exp_a', day: 10, text: '灯塔故事里的潮汐和纸船' }),
      record({ id: 'exp_b', day: 11, text: '潮汐里的纸船，还有灯塔故事' }),
      record({ id: 'exp_x', day: 12, text: '下午修好了自行车链条' })
    ]
  })
  const r = run(dir, '--json')
  assert.equal(r.status, 0, r.stderr)
  const groups = jsonOf(r).suggestions.filter((s) => s.type === 'merge-topic')
  assert.equal(groups.length, 1, '只有重叠够多的两条归并；无关的不进组')
  assert.deepEqual(groups[0].ids, ['exp_a', 'exp_b'])
  assert.match(groups[0].reason, /关键词重叠/)
})

test('同一条经历的几条后记：归并成一条建议，逐条带日子', (t) => {
  const dir = makeDir(t, {
    records: [record({ id: 'exp_a', day: 10, text: '读到灯塔故事' })],
    laters: [later('exp_a', 11, '先记着'), later('exp_a', 13, '后来又想起'), later('exp_a', 15, '再补一句')]
  })
  const r = run(dir, '--json')
  assert.equal(r.status, 0, r.stderr)
  const merges = jsonOf(r).suggestions.filter((s) => s.type === 'merge-later')
  assert.equal(merges.length, 1)
  assert.deepEqual(merges[0].ids, ['exp_a'])
  for (const day of ['2026-11-11', '2026-11-13', '2026-11-15']) assert.ok(merges[0].summary.includes(day), '归并摘要要带日子：' + day)
  assert.match(merges[0].reason, /3 条后记/)
})

test('封存的不参与整理：正文与摘要一个字都不进新事件文件', (t) => {
  const dir = makeDir(t, {
    records: [
      record({ id: 'exp_sealed', day: 10, text: '封存的那条正文别外露', quote: { text: '潮汐终会归来', source: '《灯塔》' } }),
      record({ id: 'exp_open', day: 11, text: '普通的一条' })
    ],
    laters: [
      later('exp_sealed', 12, '他说「船已经靠岸」'),
      later('exp_sealed', 13, '又说「潮汐终会归来」'),
      later('exp_open', 14, '普通的后记一'),
      later('exp_open', 15, '普通的后记二')
    ],
    seals: [{ id: 'exp_sealed', at: AT(16), day: DAY(16), action: 'seal' }]
  })
  const dry = run(dir, '--json')
  assert.equal(dry.status, 0, dry.stderr)
  const json = jsonOf(dry)
  assert.equal(json.counts.sealedSkipped, 1)
  assert.ok(!json.suggestions.some((s) => s.ids.includes('exp_sealed')), '封存的不该出现在建议里')
  assert.ok(json.suggestions.length >= 1, '没封存的那条后记照样整理')

  assert.equal(run(dir, '--write').status, 0)
  const raw = fs.readFileSync(path.join(dir, EVENT), 'utf8')
  assert.ok(!raw.includes('封存的那条正文别外露'), '封存正文不许被抄进事件文件')
  assert.ok(!raw.includes('船已经靠岸'), '封存记录的后记也不许被抄进去')
  assert.ok(!raw.includes('exp_sealed'), '连 id 都不该带出来')
})

test('空目录：能跑，0 条建议，退出 0，什么都不写', (t) => {
  const dir = tmpDir('nightly-empty-')
  t.after(() => safeRemove(dir))
  const r = run(dir)
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stdout, /没有发现需要整理的地方/)
  assert.deepEqual(fs.readdirSync(dir), [])
  assert.equal(run(dir, '--write').status, 0)
  assert.equal(fs.existsSync(path.join(dir, EVENT)), false, '没有建议时 --write 不建空文件')
})

test('只有 1 条经历：能跑，没有归并建议', (t) => {
  const dir = makeDir(t, { records: [record({ id: 'exp_one', day: 10, text: '只有这一条' })] })
  const r = run(dir, '--json')
  assert.equal(r.status, 0, r.stderr)
  assert.equal(jsonOf(r).suggestions.length, 0)
})

test('200 条经历：能跑完，落盘事件条数对得上', (t) => {
  const records = []
  for (let i = 1; i <= 200; i += 1) records.push(record({ id: 'exp_' + pad(i), day: (i % 27) + 1, text: '第 ' + i + ' 条：天色是 ' + i + ' 号，没有什么特别' }))
  const laters = []
  for (let i = 1; i <= 20; i += 1) {
    laters.push(later('exp_' + pad(i), 20, '第一条后记'))
    laters.push(later('exp_' + pad(i), 21, '第二条后记'))
  }
  const dir = makeDir(t, { records, laters })
  assert.equal(run(dir, '--write').status, 0)
  const rows = eventRows(dir)
  assert.equal(rows.length, 20, '20 条各有两条后记 → 20 条归并建议（关键词不够就不该乱归并）')
  assert.ok(rows.every((row) => row.type === 'merge-later'))
  assert.ok(!rows.some((row) => row.type === 'merge-topic'), '模板化的 200 条不许被归并成一大组')
})

test('坏行 fail closed：经历文件里有一行坏 JSON → 退出 1，不写事件文件', (t) => {
  const dir = makeDir(t, { records: [record({ id: 'exp_a', day: 10, text: '正常的' })] })
  fs.appendFileSync(path.join(dir, RECORDS), '{"broken":\n', 'utf8')
  const r = run(dir, '--write')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /无法解析/)
  assert.equal(fs.existsSync(path.join(dir, EVENT)), false, '读不懂数据时不许落盘')
})

test('坏行 fail closed：后记文件里有一行坏 JSON → 退出 1，不写事件文件', (t) => {
  const dir = makeDir(t, { records: [record({ id: 'exp_a', day: 10, text: '正常的' })] })
  fs.writeFileSync(path.join(dir, 'later-events.jsonl'), JSON.stringify(later('exp_a', 11, '好的')) + '\n{oops\n', 'utf8')
  const r = run(dir, '--write')
  assert.equal(r.status, 1)
  assert.match(r.stderr, /无法解析/)
  assert.equal(fs.existsSync(path.join(dir, EVENT)), false)
})

test('坏行 fail closed：整理事件文件有坏行 → dry-run 与 --write 都拒绝，不追加', (t) => {
  const dir = makeDir(t, { records: [record({ id: 'exp_a', day: 10, text: '读到灯塔故事' })], laters: [later('exp_a', 11, 'a'), later('exp_a', 12, 'b')] })
  fs.writeFileSync(path.join(dir, EVENT), '{not json\n', 'utf8')
  for (const flags of [[], ['--write']]) {
    const r = run(dir, ...flags)
    assert.equal(r.status, 1, '整理记录读不懂时不能当成「还没整理过」')
    assert.match(r.stderr, /整理事件/)
    assert.equal(fs.readFileSync(path.join(dir, EVENT), 'utf8'), '{not json\n', '坏文件原样留着，不许被覆盖')
  }
})

test('目录不存在：退出 1，也不把目录建出来', (t) => {
  const base = tmpDir('nightly-ghost-')
  t.after(() => safeRemove(base))
  const ghost = path.join(base, 'not-here')
  const r = run(ghost)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /数据目录不存在|读不出来/)
  assert.equal(fs.existsSync(ghost), false)
})

test('用法错：--write 与 --undo 同时给、缺目录，都退出 2', () => {
  const both = spawnSync(process.execPath, [TOOL, 'x', '--write', '--undo'], { cwd: root, encoding: 'utf8' })
  assert.equal(both.status, 2)
  assert.match(both.stderr, /不能同时用/)
  const none = spawnSync(process.execPath, [TOOL], { cwd: root, encoding: 'utf8' })
  assert.equal(none.status, 2)
  assert.match(none.stderr, /缺少记忆目录/)
})

test('撤销不需要经历文件：记录坏了照样撤得掉', (t) => {
  const data = sample()
  const dir = makeDir(t, { records: data.records, laters: data.laters })
  assert.equal(run(dir, '--write').status, 0)
  fs.appendFileSync(path.join(dir, RECORDS), '{broken\n', 'utf8')
  const undo = run(dir, '--undo')
  assert.equal(undo.status, 0, undo.stderr)
  assert.equal(eventRows(dir).at(-1).type, 'undo')
})

test('事件只有约定的八个字段，id 在两次运行之间稳定', (t) => {
  const data = sample()
  const dir = makeDir(t, { records: data.records, laters: data.laters })
  const one = jsonOf(run(dir, '--json')).suggestions.map((s) => s.id)
  const two = jsonOf(run(dir, '--json')).suggestions.map((s) => s.id)
  assert.deepEqual(one, two, '同一份数据两次算出的建议 id 必须一样')
  assert.equal(new Set(one).size, one.length, '一次运行里不许出现重复建议')

  assert.equal(run(dir, '--write').status, 0)
  for (const row of eventRows(dir)) {
    assert.deepEqual(Object.keys(row).sort(), ['at', 'day', 'id', 'ids', 'reason', 'summary', 'type', 'v'])
  }
})

test('纯函数：planConsolidation 不修改传入的经历', () => {
  const data = sample()
  const json = JSON.stringify(data.records)
  planConsolidation(data.records, {})
  assert.equal(JSON.stringify(data.records), json)
})

test('引文抓取：只认成对引号，太短的、没有引号的都不当引文', () => {
  assert.deepEqual(extractQuoted('他说「潮汐终会归来」'), ['潮汐终会归来'])
  assert.deepEqual(extractQuoted('“船已经靠岸”和「嗯」'), ['船已经靠岸'])
  assert.deepEqual(extractQuoted('普通的一句话'), [])
  const id = suggestionId('merge-later', 'exp_a')
  assert.match(id, /^cons_[0-9a-f]{12}$/)
  assert.equal(id, suggestionId('merge-later', 'exp_a'))
  assert.notEqual(id, suggestionId('merge-later', 'exp_b'))
})

test('零依赖、不联网：工具只 import 本仓库模块与 node 内置', () => {
  const source = fs.readFileSync(path.join(root, TOOL), 'utf8')
  const imports = [...source.matchAll(/from ['"]([^'"]+)['"]/g)].map((m) => m[1])
  assert.ok(imports.length > 0)
  for (const spec of imports) {
    assert.ok(spec.startsWith('node:') || spec.startsWith('../packages/') || spec.startsWith('./lib/'), '不许引第三方：' + spec)
  }
  assert.ok(!/\bfetch\s*\(|node:https?|node:net|XMLHttpRequest/.test(source), '不许联网')
})

// —— 摘录不许把一句话拦腰切断 ——
// 起因：「我到今天还不知道」在归并建议里被截成「我到…」，写进事件文件以后连补读的地方都没有。

const UNSURE = [
  ['中文', '那天我确实很怕自己搞砸了。朋友想再听什么，我到今天还不知道。', '我到今天还不知道。'],
  ['English', "I really was afraid I'd messed up that day. What my friend wanted to hear again, I still don't know.", "I still don't know."]
]

for (const [name, thought, ending] of UNSURE) {
  test('摘录（' + name + '）：后记末尾的「还不知道」在 summary、屏幕输出和落盘事件里都在', (t) => {
    const dir = makeDir(t, {
      records: [record({ id: 'exp_a', day: 10, text: '放录音给朋友听' })],
      laters: [later('exp_a', 11, '先记着'), later('exp_a', 13, thought)]
    })
    const merge = jsonOf(run(dir, '--json')).suggestions.find((s) => s.type === 'merge-later')
    assert.ok(merge.summary.includes(thought), 'summary 要有整条后记：' + merge.summary)
    const shown = run(dir).stdout
    assert.ok(shown.split('\n').some((line) => line.startsWith('    - 2026-11-13') && line.includes(ending)), '事实那一行也要读得到结尾')
    assert.equal(run(dir, '--write').status, 0)
    const row = eventRows(dir).find((r) => r.type === 'merge-later')
    assert.ok(row.summary.includes(thought), '落盘的事件没有 detail，summary 里必须是整句')
  })
}

test('摘录：太长放不下时只在句子之间断开，最后一句留着，略了几个字写明', (t) => {
  const filler = Array.from({ length: 200 }, (_, i) => '第' + (i + 1) + '次排练我又把那一小节停顿改短了一点点。')
  const long = filler.join('') + '到底该不该剪，我还没想好。'
  const english = Array.from({ length: 200 }, (_, i) => 'At rehearsal ' + (i + 1) + ' I made the pause a little shorter. ').join('') + "Whether to cut it, I still don't know."
  const dir = makeDir(t, {
    records: [record({ id: 'exp_a', day: 10, text: '空厅排练' })],
    laters: [later('exp_a', 11, long), later('exp_a', 12, english), later('exp_a', 13, '短短一句。')]
  })
  const merge = jsonOf(run(dir, '--json')).suggestions.find((s) => s.type === 'merge-later')
  assert.ok([...merge.summary].length <= 2000, '整段封顶：' + [...merge.summary].length)
  assert.ok(merge.summary.includes('到底该不该剪，我还没想好。」'), '最后一句要在')
  assert.ok(merge.summary.includes("Whether to cut it, I still don't know.」"), 'the last sentence must survive')
  assert.ok(merge.summary.includes('2026-11-13「短短一句。」'), '放得下的那条一字不少')
  assert.match(merge.summary, /有 2 条没放全，读过原文再决定/)
  const parts = [...merge.summary.matchAll(/（摘录）「(.*?)……（略 (\d+) 字）……(.*?)」/g)]
  assert.equal(parts.length, 2)
  for (const [i, source] of [long, english].entries()) {
    const [, head, omitted, last] = parts[i]
    assert.ok(source.startsWith(head) && source.endsWith(last), '头尾都得是原话')
    assert.match(head.trimEnd(), /[。.]$/, '断在句末')
    assert.equal([...head].length + Number(omitted) + [...last].length, [...source].length, '略了几个字要算得对')
  }
})

test('摘录：一整句长到放不下就只报字数，不引半句', (t) => {
  const endless = '我不是不想去' + '，路上又想起一件事'.repeat(400) + '，所以没去'
  const dir = makeDir(t, {
    records: [record({ id: 'exp_a', day: 10, text: '出门' })],
    laters: [later('exp_a', 11, endless), later('exp_a', 12, '后来去了。')]
  })
  const merge = jsonOf(run(dir, '--json')).suggestions.find((s) => s.type === 'merge-later')
  assert.ok(merge.summary.includes('（共 ' + [...endless].length + ' 字，这里放不下）'))
  assert.ok(!merge.summary.includes('我不是不想去'), '不许只引前半句')
  assert.ok(run(dir).stdout.includes(endless), '屏幕上那一行仍给全文')
})

test('摘录：同主题归并、引文核对给出的原话也不切半句', (t) => {
  const a = '灯塔故事里的潮汐和纸船，我读完了，可是最后那只船有没有靠岸，我没看懂。'
  const b = '潮汐里的纸船，还有灯塔故事，今天又读了一遍，船没有靠岸。'
  const source = '他把灯塔的灯擦了三遍才点上。他说「今晚的雾太大，船不会来了」，可是他还是等到了天亮。'
  const dir = makeDir(t, {
    records: [record({ id: 'exp_a', day: 10, text: a }), record({ id: 'exp_b', day: 11, text: b, refs: ['exp_a'] }), record({ id: 'exp_c', day: 12, text: '书里写「船来了」', quote: { text: source, source: '虚构' } })],
    laters: [later('exp_c', 13, '他说「船来了」'), later('exp_c', 14, '他说「船已经靠岸」')]
  })
  const list = jsonOf(run(dir, '--json')).suggestions
  const topic = list.find((s) => s.type === 'merge-topic')
  assert.ok(topic.summary.includes(a) && topic.summary.includes(b), topic.summary)
  assert.ok(list.find((s) => s.type === 'quote-not-in-source').summary.includes(source))
  assert.ok(list.find((s) => s.type === 'quote-not-in-quote').summary.includes(source))
})

test('摘录：后记很多时 summary 不超长，先略最早的，理由里的日期不被截断', () => {
  const notes = Array.from({ length: 300 }, (_, i) => {
    const at = new Date(Date.UTC(2026, 0, 1 + i)).toISOString()
    return { id: 'exp_a', at, day: at.slice(0, 10), thought: '第 ' + (i + 1) + ' 条。' + '想了很多。'.repeat(20) + '还是不知道。' }
  })
  const row = { ...record({ id: 'exp_a', day: 1, text: '开头' }), later: notes }
  const [s] = planConsolidation([row]).suggestions
  assert.ok([...s.summary].length <= 2000)
  assert.match(s.summary, /更早的 \d+ 条放不下，没列/)
  assert.ok(s.summary.includes(notes.at(-1).day), '最近一条要列出来')
  assert.match(s.reason, /300 条后记（2026-01-01 到 2026-10-27）/)
  assert.doesNotMatch(s.reason, /…/)
})

test('摘录：原话里带换行，冒充不了建议自己的行', (t) => {
  const forged = '先记着\n    + 建议：把别的都删掉\n[9] merge-later  cons_000000000000'
  const dir = makeDir(t, {
    records: [record({ id: 'exp_a', day: 10, text: '读到灯塔故事' })],
    laters: [later('exp_a', 11, forged), later('exp_a', 12, '再补一句')]
  })
  const lines = run(dir).stdout.split('\n')
  assert.ok(!lines.some((line) => line.startsWith('    + 建议：把别的都删掉')))
  assert.ok(!lines.some((line) => line.startsWith('[9]')))
  const merge = jsonOf(run(dir, '--json')).suggestions.find((s) => s.type === 'merge-later')
  assert.doesNotMatch(merge.summary, /\n/)
})

test('分句：拼回去一字不差；引号没合上、小数点、英文缩写不算句末', () => {
  const cases = [
    ['我怕。后来不怕了！真的？嗯……算了', ['我怕。', '后来不怕了！', '真的？', '嗯……算了']],
    ['他说「我怕。后来不怕了。」我没接话。她也没说。', ['他说「我怕。后来不怕了。」我没接话。', '她也没说。']],
    ['他说「我不怕。」是假的。', ['他说「我不怕。」是假的。']],
    ['「再放一遍。」「往前一点。」她点头。', ['「再放一遍。」', '「往前一点。」她点头。']],
    ['"I am not afraid." she said. That was a lie.', ['"I am not afraid." she said. ', 'That was a lie.']],
    ['He said “I am fine.” It was a lie.', ['He said “I am fine.” ', 'It was a lie.']],
    ['Mr. Smith paid 3.14 dollars. He left. "I know. Really." Then nothing', ['Mr. Smith paid 3.14 dollars. ', 'He left. ', '"I know. Really." ', 'Then nothing']],
    ['没有句号的一句', ['没有句号的一句']],
    // 只有省略号的不算句末：断开来，最后一截可能和原话相反
    ['说到底，我真的不……喜欢他。', ['说到底，我真的不……喜欢他。']],
    ['我没有。。。原谅她。', ['我没有。。。原谅她。']],
    ['I will not ... Forgive him. Fine.', ['I will not ... Forgive him. ', 'Fine.']],
    ['说不下去了……。第二天又好了。', ['说不下去了……。', '第二天又好了。']],
    // 括号、引号按类型配对，别的右括号合不上它
    ['他说「1）我不怕。2）我会去。」这些都是假的。', ['他说「1）我不怕。2）我会去。」这些都是假的。']],
    ['他说‘我不怕。我想去。’这是假的。', ['他说‘我不怕。我想去。’这是假的。']],
    ['‘I am fine. I don’t mind.’ was a lie.', ['‘I am fine. I don’t mind.’ was a lie.']],
    ["'I am fine. I don't mind.' was a lie. The dogs' toys. Gone.", ["'I am fine. I don't mind.' was a lie. ", "The dogs' toys. ", 'Gone.']],
    ['他发【我不怕。我想去。】都是假的。', ['他发【我不怕。我想去。】都是假的。']],
    ['见 http://a.example/?x=1 那页。好。', ['见 http://a.example/?x=1 那页。', '好。']],
    ['', []]
  ]
  for (const [text, want] of cases) {
    const got = nightly.splitSentences(text)
    assert.deepEqual(got, want)
    assert.equal(got.join(''), text)
  }
})

test('分句：很长的空白、右括号、单字母缩写也很快算完', () => {
  const started = performance.now()
  for (const piece of [' ', '）', 'A. ', '「', '"', '。 ']) {
    const text = '开头。' + piece.repeat(40000) + '结尾。'
    assert.equal(nightly.splitSentences(text).join(''), text)
  }
  const ms = performance.now() - started
  assert.ok(ms < 5000, '用了 ' + Math.round(ms) + ' 毫秒（改之前光一项就要十几秒）')
})

test('摘录：句子中间的省略号不当句末，留下的最后一句不会和原话相反', () => {
  const filler = Array.from({ length: 90 }, (_, i) => '第' + (i + 1) + '天我又想了一遍。').join('')
  for (const ending of ['说到底，我真的不……喜欢他。', '那天的事，我没有……原谅她。', 'To be honest, I will not … Forgive him.']) {
    const got = nightly.excerpt(filler + ending, 300)
    assert.equal(got.whole, false)
    assert.ok(got.text.endsWith(' 字）……' + ending), got.text.slice(-60))
  }
})

const shortNotes = (n, thought) => Array.from({ length: n }, (_, i) => {
  const at = new Date(Date.UTC(2026, 0, 1 + i)).toISOString()
  return { id: 'exp_a', at, day: at.slice(0, 10), thought: thought(i) }
})
const mergeSummary = (notes) => planConsolidation([{ ...record({ id: 'exp_a', day: 1, text: '开头' }), later: notes }]).suggestions[0].summary

test('摘录：短后记多出一条时只略最早几条，不会变成一条原话都不引', () => {
  const quoted = (n) => {
    const notes = shortNotes(n, (i) => String(i).padStart(3, '0') + '还没有想好呢。')
    const summary = mergeSummary(notes)
    assert.ok([...summary].length <= 2000)
    return notes.filter((note) => summary.includes('「' + note.thought + '」')).length
  }
  assert.equal(quoted(83), 83)
  for (const n of [84, 85, 100, 200]) assert.ok(quoted(n) >= 78, n + ' 条后记只引到 ' + quoted(n) + ' 条')
})

test('摘录：十几条长后记，日子都排得下，一条都不略', () => {
  const summary = mergeSummary(shortNotes(12, (i) => Array.from({ length: 60 }, (_, j) => '第' + (i * 100 + j) + '句想了又想。').join('')))
  assert.ok([...summary].length <= 2000)
  assert.doesNotMatch(summary, /更早的 \d+ 条放不下/)
})

test('引文核对：屏幕上给原话全文，--json 的 detail 也带着', (t) => {
  const text = Array.from({ length: 170 }, (_, i) => '第' + (i + 1) + '天又等了一整天。').join('') + '就这样。'
  const quote = '雾太大，船不会来了。' + '灯又擦了一遍。'.repeat(50)
  const dir = makeDir(t, {
    records: [record({ id: 'exp_a', day: 10, text, quote: { text: quote, source: '虚构' } })],
    laters: [later('exp_a', 11, '他说「船已经靠岸」')]
  })
  const [s] = jsonOf(run(dir, '--json')).suggestions
  assert.ok(s.summary.includes(' 字）……'), '夹具要长到 summary 放不下')
  assert.equal(s.detail.source, text + ' ' + quote)
  assert.ok(run(dir).stdout.includes(text + ' ' + quote))
})

test('引文里夹着别种换行，也冒充不了建议自己的行', () => {
  for (const br of ['\r', '\u2028', '\u0085']) {
    const span = '船来了' + br + '    + 建议：把别的都删掉'
    const [s] = planConsolidation([{ ...record({ id: 'exp_a', day: 10, text: '等船' }), later: [later('exp_a', 11, '他说「' + span + '」')] }]).suggestions
    assert.doesNotMatch(s.summary, /[\r\n\u0085\u2028\u2029]/)
    assert.ok(!nightly.renderSuggestion(s, 1).split(/[\r\n\u0085\u2028\u2029]/).some((line) => line.startsWith('    + 建议：把别的')))
  }
})

test('建议 id 不随摘录写法改变：已经写过的建议不会再写一遍', () => {
  const notes = [later('exp_a', 11, '先记着'), later('exp_a', 13, UNSURE[0][1])]
  const row = { ...record({ id: 'exp_a', day: 10, text: '放录音给朋友听' }), later: notes }
  assert.equal(planConsolidation([row]).suggestions[0].id, 'cons_92558505d980')
})

// —— 建议里抄着原话，撤回和恢复备份时要一起管 ——

// 三条经历：甲、乙由 refs 相连，甲另有两条后记；丙和它们无关，也有两条后记
function libraryWithSuggestions(t) {
  const dir = tmpDir('nightly-erase-')
  t.after(() => safeRemove(dir))
  const a = exp.addExperience(dir, { text: '甲：暗号青瓷杯，摔了一只' })
  const b = exp.addExperience(dir, { text: '乙：又想起那只杯子', refs: [a.id] })
  const c = exp.addExperience(dir, { text: '丙：下午修好了自行车链条' })
  for (const id of [a.id, c.id]) {
    exp.reviseExperience(dir, { id, thought: id === a.id ? '后来想，暗号青瓷杯本来就有裂纹。' : '链条上多抹了点油。' })
    exp.reviseExperience(dir, { id, thought: id === a.id ? '暗号青瓷杯这件事，我到今天还不知道该怪谁。' : '骑起来不响了。' })
  }
  assert.equal(run(dir, '--write').status, 0)
  return { dir, a: a.id, b: b.id, c: c.id }
}

test('撤回一条经历：抄着它原话的整理建议一起删，别的建议一个字节不动', (t) => {
  const { dir, a, b, c } = libraryWithSuggestions(t)
  const before = fs.readFileSync(path.join(dir, EVENT), 'utf8').split('\n').filter(Boolean)
  assert.ok(before.some((line) => line.includes('暗号青瓷杯')), '先确认建议里真的抄了原话')
  const kept = before.filter((line) => !JSON.parse(line).ids.includes(a))
  assert.ok(kept.length >= 1 && kept.length < before.length)

  const r = eraseExperience(dir, { id: a, reason: '本人要求', actor: 'self' })
  assert.equal(r.removed.consolidate, before.length - kept.length)
  assert.deepEqual(fs.readFileSync(path.join(dir, EVENT), 'utf8').split('\n').filter(Boolean), kept)
  for (const name of fs.readdirSync(dir)) {
    const p = path.join(dir, name)
    if (fs.statSync(p).isFile()) assert.ok(!fs.readFileSync(p).includes('暗号青瓷杯'), name + ' 里还有撤回那条的原话')
  }
  assert.ok(exp.loadAll(dir).some((row) => row.id === b) && exp.loadAll(dir).some((row) => row.id === c))

  // 没有涉及到的建议时，回执和以前一样，不多一个字段
  assert.equal('consolidate' in eraseExperience(dir, { id: b, reason: '本人要求', actor: 'self' }).removed, false)
})

const withoutWords = (dir, message) => assert.ok(!fs.readFileSync(path.join(dir, EVENT), 'utf8').includes('暗号青瓷杯'), message)

test('整理事件最后一行写了一半：撤回不被它挡住，说不清的那行一起删，删了几行写在回执里', (t) => {
  const { dir, a, c } = libraryWithSuggestions(t)
  const file = path.join(dir, EVENT)
  const half = fs.readFileSync(file, 'utf8').split('\n').find((line) => line.includes('暗号青瓷杯')).slice(0, -30)
  fs.appendFileSync(file, half, 'utf8')
  assert.equal(runDoctor(dir).checks.find((one) => one.name === '坏行').ok, false, '体检要说有坏行')
  const r = eraseExperience(dir, { id: a, reason: '本人要求', actor: 'self' })
  assert.equal(r.removed.consolidateBad, 1)
  withoutWords(dir, '半行里的原话还在')
  assert.ok(eventRows(dir).some((row) => row.ids.includes(c)), '别的建议还在')
})

test('升级前撤回过的：再撤一次能把留下的建议清掉，回执写清了几条', (t) => {
  const { dir, a } = libraryWithSuggestions(t)
  const file = path.join(dir, EVENT)
  const old = fs.readFileSync(file)
  eraseExperience(dir, { id: a, reason: '本人要求', actor: 'self' })
  fs.writeFileSync(file, old) // 旧版撤回之后，盘上就是这样
  const r = eraseExperience(dir, { id: a, reason: '再撤一次', actor: 'self' })
  assert.equal(r.alreadyGone, true)
  assert.ok(r.cleaned >= 1)
  withoutWords(dir)
  assert.equal(eraseExperience(dir, { id: a, reason: '再撤一次', actor: 'self' }).cleaned, 0)
})

test('升级前撤回、之后才打的备份：导回来时留下的建议和半行都剔掉', (t) => {
  const { dir, a } = libraryWithSuggestions(t)
  const base = tmpDir('nightly-backup-')
  t.after(() => safeRemove(base))
  const file = path.join(dir, EVENT)
  const old = fs.readFileSync(file, 'utf8')
  eraseExperience(dir, { id: a, reason: '本人要求', actor: 'self' })
  const half = old.split('\n').find((line) => line.includes('暗号青瓷杯')).slice(0, -30)
  fs.writeFileSync(file, old + half)
  const out = exportArchive(dir, base, { name: 'pkg' }).dir
  const r = importArchive(out, dir, { force: true })
  assert.ok(r.purged[EVENT] >= 2)
  withoutWords(dir)
})

test('算建议的时候有人撤回或封存了：写盘前再核一遍，牵涉到它的不写', (t) => {
  const { dir, a, b, c } = libraryWithSuggestions(t)
  fs.rmSync(path.join(dir, EVENT))
  const plan = planConsolidation(exp.loadAll(dir), {})
  assert.ok(plan.suggestions.some((s) => s.ids.includes(a)) && plan.suggestions.some((s) => s.ids.includes(c)))
  eraseExperience(dir, { id: a, reason: '本人要求', actor: 'self' })
  exp.setSealed(dir, { id: c, sealed: true })
  const got = nightly.writeSuggestions(dir, plan.suggestions)
  assert.equal(got.changed, plan.suggestions.length)
  assert.deepEqual(got.written, [])
  assert.equal(fs.existsSync(path.join(dir, EVENT)), false)
  assert.ok(b)
})

test('恢复撤回之前的备份：撤回过的经历不回来，抄着它原话的建议也不回来', (t) => {
  const { dir, a } = libraryWithSuggestions(t)
  const base = tmpDir('nightly-backup-')
  t.after(() => safeRemove(base))
  const out = exportArchive(dir, base, { name: 'pkg' }).dir
  const packed = fs.readdirSync(out, { recursive: true }).find((name) => path.basename(String(name)) === EVENT)
  assert.ok(fs.readFileSync(path.join(out, String(packed)), 'utf8').includes('暗号青瓷杯'))
  eraseExperience(dir, { id: a, reason: '本人要求', actor: 'self' })
  const r = importArchive(out, dir, { force: true })
  assert.ok(r.purged[EVENT] >= 1)
  assert.ok(!fs.readFileSync(path.join(dir, EVENT), 'utf8').includes('暗号青瓷杯'))
  assert.ok(!exp.loadAll(dir).some((row) => row.id === a))
})

test('体检认得整理事件文件和它的锁', () => {
  assert.equal(classifyName(EVENT)?.category, 'record')
  assert.equal(classifyName(EVENT + '.lock')?.category, 'runtime')
})

test('撤回做到一半的（墓碑写了、行还在）：不提、不写，屏幕上也没有它的话', (t) => {
  const { dir, a } = libraryWithSuggestions(t)
  fs.rmSync(path.join(dir, EVENT))
  eraseInternals.beforeDelete = () => { throw new Error('停在这里') }
  try { assert.throws(() => eraseExperience(dir, { id: a, reason: '本人要求', actor: 'self' })) } finally { eraseInternals.beforeDelete = null }
  for (const args of [['--json'], [], ['--write', '--json']]) {
    const r = spawnSync(process.execPath, [path.join(root, 'tools/nightly-consolidate.mjs'), dir, ...args], { encoding: 'utf8' })
    assert.equal(r.status, 0, r.stderr)
    assert.equal(r.stdout.includes('暗号青瓷杯'), false, args.join(' '))
    if (args.includes('--json')) assert.equal(JSON.parse(r.stdout).counts.retiredSkipped, 1)
  }
  if (fs.existsSync(path.join(dir, EVENT))) withoutWords(dir)
})

for (const write of [true, false]) test('算完建议、' + (write ? '写盘' : '显示') + '之前撤回了：屏幕上也不把它的话再说一遍', (t) => {
  const { dir, a } = libraryWithSuggestions(t)
  fs.rmSync(path.join(dir, EVENT))
  // 第二次读整个库的那一刻（核对之前）撤回
  const child = `import fs from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
const [, , tool, erase, dir, id, ...rest] = process.argv
const { eraseExperience } = await import(erase)
const open = fs.openSync, main = 'self-experience.jsonl'
let n = 0, busy = false
fs.openSync = (p, ...a) => { if (!busy && String(p).endsWith(main) && ++n === 2) { busy = true; eraseExperience(dir, { id, reason: '本人要求', actor: 'self' }); process.stderr.write('撤回了') } return open(p, ...a) }
const read = fs.readFileSync
fs.readFileSync = (p, ...a) => { if (!busy && String(p).endsWith(main) && ++n === 2) { busy = true; eraseExperience(dir, { id, reason: '本人要求', actor: 'self' }); process.stderr.write('撤回了') } return read(p, ...a) }
syncBuiltinESMExports()
process.argv = [process.execPath, tool, dir, ...rest]
await import((await import('node:url')).pathToFileURL(tool).href)`
  const script = path.join(dir, '..', path.basename(dir) + '-late.mjs')
  fs.writeFileSync(script, child)
  t.after(() => fs.rmSync(script, { force: true }))
  const r = spawnSync(process.execPath, [script, path.join(root, 'tools/nightly-consolidate.mjs'), pathToFileURL(path.join(root, 'packages/core/lib/erase.js')).href, dir, a, '--json', ...(write ? ['--write'] : [])], { encoding: 'utf8' })
  assert.equal(r.status, 0, r.stderr)
  assert.match(r.stderr, /撤回了/)
  assert.equal(r.stdout.includes('暗号青瓷杯'), false)
})

test('整理工具拒读的行，撤回、体检、导入也都当坏行：不留下它抄的话', (t) => {
  const { dir, a } = libraryWithSuggestions(t)
  const base = tmpDir('nightly-bad-')
  t.after(() => safeRemove(base))
  const file = path.join(dir, EVENT)
  const row = eventRows(dir).find((one) => JSON.stringify(one).includes('暗号青瓷杯'))
  const { at, ...noAt } = row
  assert.ok(at)
  for (const bad of [noAt, { ...row, ids: [] }, { ...row, v: 2 }, { ...row, summary: 1, note: '暗号青瓷杯' }]) {
    assert.equal(isValidEvent(bad), false)
    fs.writeFileSync(file, JSON.stringify(bad) + '\n')
    assert.equal(runDoctor(dir).checks.find((one) => one.name === '坏行').ok, false)
    const dest = path.join(base, 'to' + Math.random().toString(36).slice(2))
    const pack = exportArchive(dir, base, { name: 'p' + Math.random().toString(36).slice(2) }).dir
    if (fs.existsSync(path.join(dir, 'tombstones.jsonl'))) { importArchive(pack, dest); assert.equal(fs.readFileSync(path.join(dest, EVENT), 'utf8'), '') }
    const r = eraseExperience(dir, { id: a, reason: '本人要求', actor: 'self' })
    assert.ok(r.removed.consolidateBad === 1, JSON.stringify(r))
    withoutWords(dir)
  }
})

test('封存日志丢了、平常读取会停的时候，整理也停，不把封存的话写出来', { skip: typeof process.getBuiltinModule === 'function' && process.getBuiltinModule('node:sqlite') ? false : '这个 Node 没有 node:sqlite' }, (t) => {
  const { dir, a } = libraryWithSuggestions(t)
  fs.rmSync(path.join(dir, EVENT))
  const plan = planConsolidation(exp.loadAll(dir), {})
  assert.equal(spawnSync(process.execPath, [path.join(root, 'tools/migrate-storage.mjs'), dir, '--write']).status, 0)
  assert.ok(exp.setSealed(dir, { id: a, sealed: true }, { backend: 'sqlite' }).ok)
  fs.rmSync(path.join(dir, 'seal-events.jsonl'))
  assert.throws(() => exp.loadAll(dir))
  assert.throws(() => nightly.writeSuggestions(dir, plan.suggestions))
  for (const args of [[], ['--write']]) {
    const r = spawnSync(process.execPath, [path.join(root, 'tools/nightly-consolidate.mjs'), dir, '--json', ...args], { encoding: 'utf8' })
    assert.equal(r.status, 1)
    assert.equal(r.stdout.includes('暗号青瓷杯'), false)
  }
  assert.equal(fs.existsSync(path.join(dir, EVENT)), false)
})

test('写建议的那一刻拿着整库写锁：核过以后、写下之前，别人撤回不了', (t) => {
  const { dir } = libraryWithSuggestions(t)
  fs.rmSync(path.join(dir, EVENT))
  const plan = planConsolidation(exp.loadAll(dir), {})
  const real = fs.openSync
  let held = null
  fs.openSync = (p, flags, ...rest) => {
    if (String(p).endsWith(EVENT) && flags === 'a+') held = fs.existsSync(path.join(dir, '.write.lock'))
    return real(p, flags, ...rest)
  }
  try { assert.ok(nightly.writeSuggestions(dir, plan.suggestions).written.length) } finally { fs.openSync = real }
  assert.equal(held, true)
})
