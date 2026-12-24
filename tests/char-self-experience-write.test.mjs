import assert from 'node:assert/strict'
import test from 'node:test'
import { selfExperience as exp } from '../packages/core/index.js'
import { memory, row } from './_char-self-experience.mjs'

function failure(receipt, code, message) {
  assert.deepEqual(receipt, { ok: false, code, error: receipt.error })
  assert.match(receipt.error, message)
}

test('addExperience 的默认行、保留空白和空引文，回读没有额外字段', t => {
  const dir = memory(t)
  const written = exp.addExperience(dir, { text: '  云鲸起航\n', quote: { text: '', source: '航图' } })
  const { id, at } = written
  assert.match(id, /^exp_[a-z0-9]+$/)
  assert.equal(new Date(at).toISOString(), at)
  assert.deepEqual(written, {
    id, at, day: new Date(at).toLocaleDateString('sv-SE'), author: 'self', source: 'own-time',
    kind: '其它', weight: 'normal', status: 'kept', later: [],
    then: { text: '  云鲸起航\n', scene: '', thought: '', feeling: [], unfinished: '', quote: null, state: { at } }
  })
  assert.deepEqual(exp.loadAll(dir), [written])
})

test('LIMITS 与写入边界按 UTF-16 长度计算，超限整行拒绝', t => {
  const dir = memory(t)
  assert.deepEqual(exp.LIMITS, {
    text: 2000, scene: 500, thought: 1000, unfinished: 300, feelings: 8,
    feelingWord: 20, kind: 20, laterThought: 1000, laterReason: 200, refs: 8
  })
  const exact = {
    text: '🐋'.repeat(1000), scene: '岛'.repeat(500), thought: '雾'.repeat(1000),
    unfinished: '桨'.repeat(300), kind: '帆'.repeat(20),
    quote: { text: '海'.repeat(500), source: '图'.repeat(120) }
  }
  const saved = exp.addExperience(dir, exact)
  const { kind, ...fields } = exact
  assert.equal(saved.kind, kind)
  assert.deepEqual(saved.then, { ...fields, feeling: [], state: { at: saved.at } })
  for (const key of ['text', 'scene', 'thought', 'unfinished', 'kind', 'quote', 'quote.source']) {
    const input = structuredClone(exact)
    if (key === 'quote') input.quote.text += '浪'
    else if (key === 'quote.source') input.quote.source += '浪'
    else input[key] += '浪'
    assert.throws(() => exp.addExperience(dir, input), {
      code: 'INVALID_INPUT', publicMessage: true, message: new RegExp('^' + key + ' is too long')
    })
  }
  assert.deepEqual(exp.loadAll(dir), [saved])
})

test('感觉先去重再计数，正文允许长词，后记单词限 20 字', t => {
  const dir = memory(t)
  const long = '静'.repeat(21)
  const saved = exp.addExperience(dir, { text: '风轮升空', feeling: ' 静,亮，冷、暖,,清,淡,远,亮,' + long })
  assert.deepEqual(saved.then.feeling, ['静', '亮', '冷', '暖', '清', '淡', '远', long])
  assert.throws(() => exp.addExperience(dir, { text: '浮岛', feeling: [...saved.then.feeling, '新'] }),
    { code: 'INVALID_INPUT', message: /at most 8/ })
  const { id } = saved
  const thought = '羽'.repeat(1000)
  const reason = '舟'.repeat(200)
  for (const [override, pattern] of [
    [{ thought: thought + '山' }, /1001\/1000/], [{ reason: reason + '山' }, /201\/200/],
    [{ feeling: [long] }, /21\/20/]
  ]) {
    failure(exp.reviseExperience(dir, { id, thought, reason, ...override }), 'INVALID_INPUT', pattern)
  }
  const feeling = ['静'.repeat(20), '清']
  const result = exp.reviseExperience(dir, { id, thought, reason, feeling: [...feeling, ' 清 '] })
  const { at } = result
  assert.deepEqual(result, { ok: true, id, at, feeling })
  assert.deepEqual(exp.currentView(dir, id), {
    ...saved, later: [{ id, at, day: new Date(at).toLocaleDateString('sv-SE'), thought, reason, feeling }]
  })
})

test('refs 先计数再按当前 id 去重，错误键和不存在的键分开报错', t => {
  const dir = memory(t, [{ ...row('a', '冰帆'), formerId: 'old' }, row('b', '云帆')])
  const add = refs => exp.addExperience(dir, { text: '双帆', refs })
  assert.throws(() => add(Array(9).fill('old')), { code: 'INVALID_INPUT', message: /at most 8/ })
  assert.throws(() => add(['a', 'b c']), { code: 'INVALID_EXPERIENCE_KEY' })
  assert.throws(() => add('a,unknown'), { code: 'EXPERIENCE_NOT_FOUND' })
  const saved = add(' b，old a,old b a b a ')
  assert.deepEqual(saved.then.refs, ['b', 'a'])
  assert.deepEqual(exp.loadAll(dir).map(r => r.id), ['a', 'b', saved.id])
})

test('空库写回执区分非法键、业务失败、抛错和 false', t => {
  const dir = memory(t)
  const id = 'missing'
  assert.throws(() => exp.addExperience(dir, { text: ' \n' }), { code: 'INVALID_INPUT', publicMessage: true })
  assert.equal(exp.markRecalled(dir, 'bad key'), false)
  assert.throws(() => exp.markRecalled(dir, id), { code: 'EXPERIENCE_NOT_FOUND' })
  failure(exp.reviseExperience(dir, { id: '', thought: '' }), 'INVALID_EXPERIENCE_KEY', /invalid id/)
  failure(exp.reviseExperience(dir, { id, thought: ' ' }), 'INVALID_INPUT', /thought/)
  failure(exp.linkExperiences(dir, { from: id, to: 'other', reason: ' ' }), 'INVALID_INPUT', /reason/)
  failure(exp.setUnfinishedState(dir, { id, choice: 'done' }), 'EXPERIENCE_NOT_FOUND', /missing/)
  failure(exp.setSealed(dir, { id, dryRun: true }), 'EXPERIENCE_NOT_FOUND', /missing/)
  assert.deepEqual(exp.loadAll(dir), [])
})

test('addExperienceChecked 在时间窗端点同分取后写行，按码点截取并四舍五入秒数', t => {
  const text = '🐋月影渡口'
  const first = row('first', text)
  const second = row('second', text)
  const dir = memory(t, [first, second])
  const check = ms => exp.addExperienceChecked(dir, { text }, {
    now: new Date(Date.parse(first.at) + ms), similar: { threshold: 1, windowMs: 1500, excerptChars: 2 }
  })
  const expected = {
    written: false, similar: { id: 'second', day: second.day, at: second.at, score: 1, secondsAgo: 2, excerpt: '🐋月…' }
  }
  assert.deepEqual(check(1500), expected)
  assert.deepEqual(check(1500), expected)
  const next = check(1501)
  assert.deepEqual(next, { written: true, row: next.row })
  assert.deepEqual(exp.loadAll(dir), [first, second, next.row])
})

test('相近同分且时间倒序时返回时间更新的一条', t => {
  const text = '星河纸船'
  const newer = row('new', text)
  const older = { ...row('old', text), at: '2024-03-01T11:59:00.000Z' }
  const dir = memory(t, [newer, older])
  // 已修：同分按实际时刻选最近的一条，时刻也相同才取后写行。
  const result = exp.addExperienceChecked(dir, { text }, { now: new Date(newer.at) })
  assert.deepEqual(result, {
    written: false, similar: { id: 'new', at: newer.at, day: newer.day, score: 1, secondsAgo: 0, excerpt: text }
  })
})

test('未完事项的 noop 不替换备注，重开后保留上次决定和完整历史', t => {
  const id = 'oar'
  const original = row(id, '夜渡', undefined, { unfinished: '补船桨' })
  const dir = memory(t, [original])
  const decide = (choice, note) => exp.setUnfinishedState(dir, { id, choice, note })
  assert.deepEqual(decide('reopen'), { ok: true, noop: true, choice: 'reopen' })
  assert.deepEqual(exp.currentView(dir, id), original)
  for (const choice of ['done', 'shelved', 'reopen']) {
    const result = decide(choice, '云杉')
    assert.deepEqual(result, { ok: true, id, choice, noop: false, at: result.at })
    assert.deepEqual(decide(choice, '松木'), { ok: true, noop: true, choice })
    assert.equal(exp.currentView(dir, id).unfinishedState.note, '云杉')
  }
  const view = exp.currentView(dir, id)
  assert.deepEqual(view.unfinishedState.history, ['done', 'shelved', 'reopen'])
  assert.deepEqual(view.then, original.then)
  assert.deepEqual(view.later, [])
  assert.match(exp.renderTwoPart(view), /放下过，后来又决定接着想/)
})

test('写入前拒绝会写成 [object Object] 的字段，错误不回显正文或路径', t => {
  const dir = memory(t)
  const secret = '不应出现在报错里的正文'
  for (const input of [
    { text: { zh: secret } }, { text: [{ zh: secret }] }, { thought: {} }, { scene: {} }, { unfinished: { a: secret } }, { kind: {} }, { source: {} },
    { quote: { text: { zh: secret } } }, { quote: { text: secret, source: {} } }
  ]) {
    for (const write of [exp.addExperience, exp.addExperienceChecked]) {
      assert.throws(() => write(dir, { text: secret, ...input }), error => {
        assert.equal(error.code, 'INVALID_INPUT')
        assert.match(error.message, /[a-z].*[\u4e00-\u9fff]/)
        assert.ok(!error.message.includes(dir) && !error.message.includes(secret))
        return true
      })
    }
  }
  assert.deepEqual(exp.loadAll(dir), [])
})

test('多传 null、空串、认不得的权重，经历照样写进去；引文给成一段字也收', t => {
  const dir = memory(t)
  const plain = exp.addExperience(dir, { text: '去看了海' })
  for (const input of [
    { scene: null, thought: null, unfinished: null, kind: null, feeling: null, refs: null, quote: null, weight: null },
    { weight: '' }, { weight: 'high' }, { weight: 3 }, { quote: '' }, { quote: {} }, { quote: false }, { quote: { text: null } }
  ]) {
    for (const write of [exp.addExperience, (d, x) => exp.addExperienceChecked(d, x, { similar: false }).row]) {
      const row = write(dir, { text: '去看了海', ...input })
      assert.deepEqual([row.kind, row.weight, { ...row.then, state: 0 }], [plain.kind, plain.weight, { ...plain.then, state: 0 }], JSON.stringify(input))
    }
  }
  assert.deepEqual(exp.addExperience(dir, { text: 'x', quote: '一句话' }).then.quote, { text: '一句话', source: '' })
  assert.deepEqual(exp.addExperience(dir, { text: 'x', quote: { text: 'q', source: null } }).then.quote, { text: 'q', source: '' })
  assert.equal(exp.addExperience(dir, { text: 123 }).then.text, '123')
  assert.equal(exp.addExperience(dir, { text: 'x', thought: ['甲', '乙'] }).then.thought, '甲,乙')
})
