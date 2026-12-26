// meaning-vectors.v1.jsonl 的存、取、删：补算缺的，清掉不该留的，撤回时一起没。向量服务是假的，数据全是虚构的。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { exportArchive, importArchive } from '../packages/core/lib/archive.js'
import { internals as consistent } from '../packages/core/lib/consistent-read.js'
import { eraseExperience } from '../packages/core/lib/erase.js'
import { outerWriteLockPath, setWriteLockTimeout } from '../packages/core/lib/file-lock.js'
import { runDoctor } from '../packages/core/lib/ops/doctor.js'
import { fillVectors, refreshVectors } from '../packages/core/lib/refresh-vectors.js'
import * as exp from '../packages/core/lib/self-experience.js'
import { DB_FILE } from '../packages/core/lib/sqlite-store.js'
import { classifyEntry, classifyName, skipInBackup } from '../packages/core/lib/storage-files.js'
import { PROBE, readVectors, sameModel } from '../packages/core/lib/vector-file.js'
import { rec, tmp, writeStore } from './_memory-search-helpers.mjs'
import { fakeEmbed, filesWith, isQuiz, linesOf, vectorLines, vectorsFile } from './_vectors-helpers.mjs'

const KIND = 'm1'
const add = (dir, text, more = {}) => exp.addExperience(dir, { text, ...more }).id
const later = (dir, id, thought) => assert.equal(exp.reviseExperience(dir, { id, thought }).ok, true)
const seal = (dir, id, sealed = true) => assert.equal(exp.setSealed(dir, { id, sealed }).ok, true)
const erase = (dir, id) => eraseExperience(dir, { id, actor: 'self', reason: '不想留' })
// 认不认得中文、英文在 embed-quiz.test.mjs，太长的怎么截在 embed-too-long.test.mjs，这里只看补了几段；没说好就截短了的，在这里露出来
const counts = ({ languages, left, truncated, ...rest }) => truncated ? { ...rest, truncated } : rest
const refresh = async (dir, embed, more = {}) => counts(await refreshVectors(dir, { embed, embedKind: KIND, ...more }))
const fill = async (dir, embed, more = {}) => counts(await fillVectors(dir, { embed, embedKind: KIND, ...more }))
const days = (dir, count) => writeStore(dir, { exp: Array.from({ length: count }, (_, i) => rec('exp_' + i, '第' + i + '天，下雨', { min: i })) })
// 收到过的，去掉认模型的那句：补之前、写之前各问一声
const texts = (embed) => embed.sent.filter((text) => text !== PROBE)
const failsWith = (code) => (error) => { assert.equal(error.code, code, error.stack); return true }

test('补算：当时写的一段、后记各一段；再跑一次只问认模型的那句，新添的后记也只算新的那段', async (t) => {
  const dir = tmp(t), embed = fakeEmbed()
  const cat = add(dir, '猫病了，带去看医生', { scene: '周三晚上', thought: '有点慌' })
  const desk = add(dir, '书桌搬到窗边')
  later(dir, cat, '后来好了')
  assert.deepEqual(await refresh(dir, embed), { added: 3, removed: 0, failed: 0, missing: 0 })
  assert.deepEqual(texts(embed), ['周三晚上 猫病了，带去看医生 有点慌', '后来好了', '书桌搬到窗边'])
  const [probe, ...lines] = vectorLines(dir)
  assert.deepEqual(Object.keys(probe), ['v', 'type', 'model', 'quiz', 'languages', 'vector'])
  assert.deepEqual(lines.map((line) => [line.type, line.id, line.model]), [['text', cat, KIND], ['text', cat, KIND], ['text', desk, KIND]])
  for (const words of ['猫病了', '周三', '后来好了', '窗边']) assert.ok(!filesWith(dir, words).includes('meaning-vectors.v1.jsonl'), '里头没有原文：' + words)

  embed.sent = []
  const before = fs.statSync(vectorsFile(dir))
  assert.deepEqual(await refresh(dir, embed), { added: 0, removed: 0, failed: 0, missing: 0 })
  assert.equal(embed.sent.length, 1)
  assert.equal(fs.statSync(vectorsFile(dir)).mtimeMs, before.mtimeMs, '没有要改的就不碰文件')

  later(dir, desk, '又搬回去了')
  embed.sent = []
  assert.deepEqual(await refresh(dir, embed), { added: 1, removed: 0, failed: 0, missing: 0 })
  assert.deepEqual(texts(embed), ['又搬回去了'])
})

test('存成 8 位整数，方向差不出千分之几', async (t) => {
  const dir = tmp(t)
  const wave = (seed) => Array.from({ length: 1024 }, (_, i) => Math.sin(i * seed) * 0.03)
  const texts = new Map()
  const embed = async (list) => list.map((text) => { if (!texts.has(text)) texts.set(text, wave(texts.size + 0.7)); return texts.get(text) })
  for (let i = 0; i < 5; i++) add(dir, '第' + i + '天，下雨')
  await refresh(dir, embed)
  const { lines } = readVectors(dir, KIND)
  assert.equal(lines.size, 5)
  const cos = (a, b) => a.reduce((sum, x, i) => sum + x * b[i], 0) / Math.hypot(...a) / Math.hypot(...b)
  for (const { vector } of lines.values()) {
    assert.ok(vector instanceof Int8Array && vector.length === 1024)
    assert.ok(Math.max(...[...texts.values()].map((one) => cos([...vector], one))) > 0.9995)
  }
})

test('撤回：它那几段向量一起没，整个目录里搜不到那几个字节；别的一个字节不动', async (t) => {
  const dir = tmp(t), embed = fakeEmbed()
  const cat = add(dir, '猫病了，带去看医生'), desk = add(dir, '书桌搬到窗边')
  later(dir, cat, '后来好了')
  await refresh(dir, embed)
  const gone = linesOf(dir, cat).map((line) => line.vector), stay = linesOf(dir, desk)
  assert.equal(gone.length, 2)
  const receipt = erase(dir, cat)
  assert.equal(receipt.removed.vectors, 2)
  assert.equal('vectorsBad' in receipt.removed, false)
  assert.deepEqual(vectorLines(dir).slice(1), stay)
  for (const vector of gone) assert.deepEqual(filesWith(dir, vector), [])
  // 没有这个文件的库，回执跟以前一样
  const plain = tmp(t)
  assert.equal('vectors' in erase(plain, add(plain, '今天下雨')).removed, false)
})

test('字一模一样的两条，撤一条，另一条的向量还在', async (t) => {
  const dir = tmp(t), a = add(dir, '今天下雨'), b = add(dir, '今天下雨')
  await refresh(dir, fakeEmbed())
  erase(dir, a)
  assert.deepEqual([linesOf(dir, a).length, linesOf(dir, b).length], [0, 1])
})

test('正等着向量的时候撤回了、封存了：算出来的那几段不写进去', async (t) => {
  for (const stop of [erase, seal]) {
    const dir = tmp(t), cat = add(dir, '猫病了，带去看医生'), desk = add(dir, '书桌搬到窗边')
    const base = fakeEmbed()
    const embed = async (texts) => {
      const vectors = await base(texts)
      if (texts.some((text) => text.includes('猫病了'))) stop(dir, cat)
      return vectors
    }
    assert.deepEqual(await refresh(dir, embed), { added: 1, removed: 0, failed: 0, missing: 0 })
    assert.deepEqual([linesOf(dir, cat).length, linesOf(dir, desk).length], [0, 1])
  }
})

test('正补着的时候封存了、撤回了：往后的批里不再有它，一段一段试的时候也不再送；解封了又送', async (t) => {
  for (const stop of [erase, seal]) for (const oneByOne of [false, true]) {
    const dir = tmp(t), base = fakeEmbed()
    days(dir, 40)
    const late = 'exp_20', text = '第20天，下雨'
    let stopped = null
    const embed = async (texts) => {
      // 成批的那一回里动手：要么是它前头那一批，要么就是它自己那一批，这一批再报个错，逼着一段一段试
      if (stopped === null && texts.length > 1 && !texts.some(isQuiz) && (!oneByOne || texts.includes(text))) {
        stop(dir, late)
        stopped = base.sent.length + texts.length
        if (oneByOne) { base.sent.push(...texts); throw Error('internal error') }
      }
      return base(texts)
    }
    const result = await fillVectors(dir, { embed, embedKind: KIND })
    assert.ok(stopped !== null && base.sent.length > stopped)
    assert.equal(base.sent.slice(stopped).includes(text), false, stop.name + (oneByOne ? '，一段一段试' : '，后一批'))
    assert.deepEqual([result.added, result.failed, result.missing, result.left], [39, 0, 0, 0])
    if (stop === seal) {
      seal(dir, late, false)
      assert.equal((await refresh(dir, base)).added, 1)
    }
  }
})

// 别的程序随时可能动手：每一回看哪个文件变没变之前，都试着动一次手（最后看的撤回记录除外，那已经挨着送了）。
// 动完手，那几个字一次都不许再送
test('看完一眼、还没送出去的工夫里封存了、撤回了：不管卡在哪一下，动完手就不再送', async (t) => {
  const real = fs.statSync, watched = ['self-experience.jsonl', 'later-events.jsonl', 'seal-events.jsonl']
  t.after(() => { fs.statSync = real })
  // 撤回一条、又写了一条更长的：文件没变小，要靠撤回的记录认出来
  const swap = (dir, id) => { erase(dir, id); add(dir, '长的一条。'.repeat(60)) }
  for (const stop of [seal, erase, swap]) {
    let last = 0
    for (let nth = 1; nth <= last || nth === 1; nth++) {
      const dir = tmp(t), base = fakeEmbed()
      days(dir, 40)
      let looks = 0, stopped = null, busy = false
      fs.statSync = (file, options) => {
        if (!busy && base.sent.length < 41 && watched.includes(path.basename(String(file))) && ++looks === nth) {
          busy = true
          stop(dir, 'exp_16')
          busy = false
          stopped = base.sent.length
        }
        return real(file, options)
      }
      await fillVectors(dir, { embed: base, embedKind: KIND })
      fs.statSync = real
      last = Math.max(last, looks)
      if (stopped !== null) assert.equal(base.sent.slice(stopped).includes('第16天，下雨'), false, `${stop.name}，第 ${nth} 回`)
      assert.equal(linesOf(dir, 'exp_16').length, stopped === null ? 1 : 0)
    }
    assert.ok(last >= 12, '每一批送之前都看一眼：' + last)
  }
})

test('补到一半导入一个更大的库，两边都没封存过：换走的那些不再送', async (t) => {
  const dir = path.join(tmp(t), 'mem'), other = path.join(tmp(t), 'mem'), out = tmp(t), base = fakeEmbed()
  days(dir, 60)
  writeStore(other, { exp: Array.from({ length: 200 }, (_, i) => rec('new_' + i, '新库的第' + i + '件事', { min: i })) })
  const pack = exportArchive(other, out).dir
  let sent = null
  await fillVectors(dir, { embedKind: KIND, embed: async (texts) => {
    if (!sent && texts.length > 1 && !texts.some(isQuiz)) {
      importArchive(pack, dir, { force: true })
      sent = base.sent.length + texts.length
    }
    return base(texts)
  } })
  assert.ok(sent)
  assert.deepEqual(base.sent.slice(sent).filter((text) => text.includes('天，下雨')), [])
})

test('手工拿掉一行：封存记录没动，也认得出来，往后的批里不再送', async (t) => {
  const dir = tmp(t), base = fakeEmbed()
  days(dir, 40)
  const file = path.join(dir, 'self-experience.jsonl')
  let taken = false
  await fillVectors(dir, { embedKind: KIND, embed: async (texts) => {
    if (!taken && texts.length > 1 && !texts.some(isQuiz)) {
      taken = true
      fs.writeFileSync(file, fs.readFileSync(file, 'utf8').split('\n').filter((line) => !line.includes('"exp_20"')).join('\n'))
    }
    return base(texts)
  } })
  assert.equal(taken, true)
  assert.equal(base.sent.includes('第20天，下雨'), false)
})

test('正补着的时候别人不停地写新的：不为它把整个库一遍遍重读', async (t) => {
  const dir = tmp(t), base = fakeEmbed(), real = fs.openSync
  days(dir, 160)
  t.after(() => { fs.openSync = real })
  let reads = 0, busy = false, batches = 0
  fs.openSync = (file, ...rest) => { if (!busy && path.basename(String(file)) === 'self-experience.jsonl') reads++; return real(file, ...rest) }
  const once = async () => { reads = 0; await fillVectors(dir, { embedKind: KIND, max: 1, embed: base }); return reads }
  const few = await once()
  reads = 0
  const result = await fillVectors(dir, { embedKind: KIND, embed: async (texts) => {
    if (texts.length > 1 && !texts.some(isQuiz)) {
      batches++
      busy = true
      add(dir, '别人刚写的第' + batches + '条')
      later(dir, 'exp_0', '又想了一遍' + batches)
      busy = false
    }
    return base(texts)
  } })
  assert.ok(batches >= 9, '分了好几批：' + batches)
  assert.ok(reads <= few + 2, `补了 ${batches} 批，读了 ${reads} 遍库；只补一段的那回读了 ${few} 遍`)
  assert.equal(result.added, 159)
  assert.equal(result.missing, 2 * batches, '存的时候重新读过库：别人刚写的、刚添的后记，也数在还差几段里')
})

test('太长、截短再试之前封存了：不再送', async (t) => {
  const dir = tmp(t), sent = [], base = fakeEmbed()
  const id = add(dir, '很长的一段。'.repeat(100))
  const result = await refresh(dir, async (texts) => {
    if (texts.some((text) => text.length > 250)) {
      sent.push(texts[0].length)
      if (sent.length === 2) seal(dir, id) // 头一回是成批的，第二回是单独问，往后就该截短了
      throw Error('too long')
    }
    if (texts[0].startsWith('很长')) sent.push(texts[0].length)
    return base(texts)
  })
  assert.deepEqual(sent, [600, 600])
  assert.deepEqual(result, { added: 0, removed: 0, failed: 0, missing: 0 })
})

test('正问着认模型那句的时候封存了：不拿它去试服务收不收得更长', async (t) => {
  const dir = tmp(t), base = fakeEmbed(), long = '很长的一段。'.repeat(50)
  const id = add(dir, long)
  const shortOnly = async (texts) => { if (texts.some((text) => text.length > 250)) throw Error('too long'); return base(texts) }
  assert.equal((await refresh(dir, shortOnly)).truncated, 1)
  base.sent = []
  let sealed = false
  await refresh(dir, async (texts) => { if (!sealed) { sealed = true; seal(dir, id) } return base(texts) })
  assert.equal(base.sent.length, 1, '只问了认模型的那句')
})

test('读库的时候别人一直在写：拿着写锁再读一遍，不半路撂下', async (t) => {
  const dir = tmp(t), cat = add(dir, '猫病了，带去看医生')
  add(dir, '书桌搬到窗边')
  let changes = 0
  consistent.beforeVerify = (at) => { if (at === dir && changes < 2) seal(dir, cat, ++changes % 2 === 1) }
  t.after(() => { consistent.beforeVerify = null })
  assert.deepEqual(await refresh(dir, fakeEmbed()), { added: 2, removed: 0, failed: 0, missing: 0 })
  assert.equal(changes, 2)
})

test('一个表情劈成两半的，送去之前换成认得的字；库里原文不动', async (t) => {
  const dir = tmp(t), half = '灯塔亮了' + '🌊'.slice(0, 1), base = fakeEmbed()
  const id = add(dir, half)
  const strict = async (texts) => { if (texts.some((text) => !text.isWellFormed())) throw Object.assign(Error('invalid unicode'), { status: 400 }); return base(texts) }
  assert.deepEqual(await refresh(dir, strict), { added: 1, removed: 0, failed: 0, missing: 0 })
  assert.deepEqual(texts(base), ['灯塔亮了\ufffd'])
  const [row] = fs.readFileSync(path.join(dir, 'self-experience.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line))
  assert.deepEqual([row.id, row.then.text], [id, half])
})

test('用户自己放的 vectors.jsonl 不归库管：补算、撤回不动它，备份照旧带着', async (t) => {
  const dir = tmp(t), out = tmp(t), mine = path.join(dir, 'vectors.jsonl'), text = '{"note":"我自己的"}\n一行随手写的\n'
  const cat = add(dir, '猫病了，带去看医生')
  add(dir, '书桌搬到窗边')
  fs.writeFileSync(mine, text)
  await refresh(dir, fakeEmbed())
  assert.equal(erase(dir, cat).removed.vectors, 1)
  assert.equal(fs.readFileSync(mine, 'utf8'), text)
  assert.equal(skipInBackup('vectors.jsonl', 'file'), false)
  exportArchive(dir, out)
  assert.deepEqual(filesWith(out, '一行随手写的'), ['vectors.jsonl'])
})

test('封存的不送去算；算过以后才封存的，下次补算时清掉；解封了再算回来', async (t) => {
  const dir = tmp(t), embed = fakeEmbed(), cat = add(dir, '猫病了，带去看医生')
  add(dir, '书桌搬到窗边')
  const about = exp.addExperience(dir, { text: '又想起那次看医生', refs: [cat] }).id
  seal(dir, cat)
  assert.deepEqual(await refresh(dir, embed), { added: 1, removed: 0, failed: 0, missing: 0 })
  assert.deepEqual(texts(embed), ['书桌搬到窗边'], '引用了封存那条的回想也不送')
  seal(dir, cat, false)
  assert.equal((await refresh(dir, embed)).added, 2)
  seal(dir, cat)
  assert.deepEqual(await refresh(dir, embed), { added: 0, removed: 2, failed: 0, missing: 0 })
  assert.deepEqual([linesOf(dir, cat).length, linesOf(dir, about).length], [0, 0])
})

test('assistant 说的不送去算', async (t) => {
  const dir = tmp(t), embed = fakeEmbed()
  add(dir, '你今天怎么样', { state: { speaker: 'assistant', episode: 'e1', turn: 't001' } })
  add(dir, '还行', { state: { speaker: 'user', episode: 'e1', turn: 't002' } })
  await refresh(dir, embed)
  assert.deepEqual(texts(embed), ['还行'])
})

test('换了模型：名字换了全部重算；名字没换、底下换了，靠那句固定的话认出来', async (t) => {
  const dir = tmp(t), embed = fakeEmbed()
  add(dir, '书桌搬到窗边')
  add(dir, '窗边的灯坏了')
  await refresh(dir, embed)
  const old = vectorLines(dir).map((line) => line.vector)
  assert.deepEqual(await refresh(dir, fakeEmbed({ salt: '另一个' })), { added: 2, removed: 2, failed: 0, missing: 0 })
  assert.ok(vectorLines(dir).every((line) => !old.includes(line.vector)))
  assert.equal((await refresh(dir, fakeEmbed({ salt: '另一个', dim: 32 }))).added, 2, '长短变了也算换了')
  assert.equal((await refresh(dir, embed, { embedKind: 'm2' })).added, 2)
  assert.deepEqual(vectorLines(dir).map((line) => line.model), ['m2', 'm2', 'm2'])
})

test('补到一半，服务底下换了模型：换过以后算的不存，报服务没给出能用的；下回全部用新的重算', async (t) => {
  for (const stored of [0, 1]) {
    const dir = tmp(t), old = fakeEmbed(), other = fakeEmbed({ salt: '另一个' })
    for (let i = 0; i < 40; i++) add(dir, '第' + i + '天，下雨')
    if (stored) await refresh(dir, old, { max: 3 })
    let batches = 0
    const swapped = async (list) => (list.length > 1 && !list.some(isQuiz) ? ++batches > 1 : batches > 1) ? other(list) : old(list)
    await assert.rejects(refresh(dir, swapped), failsWith('SEARCH_EMBED_FAILED'))
    assert.ok(batches > 1, '真的换过')
    // 换之前那一批是认过的，存着；文件里只有旧的那个算的
    const alone = tmp(t)
    fs.copyFileSync(path.join(dir, 'self-experience.jsonl'), path.join(alone, 'self-experience.jsonl'))
    await refresh(alone, old)
    const own = new Set(vectorLines(alone).map((line) => JSON.stringify(line)))
    assert.equal(vectorLines(dir).length, 1 + 9 + stored * 3)
    assert.ok(vectorLines(dir).every((line) => own.has(JSON.stringify(line))))
    assert.deepEqual(await refresh(dir, other), { added: 40, removed: 9 + stored * 3, failed: 0, missing: 0 })
    const clean = tmp(t)
    fs.copyFileSync(path.join(dir, 'self-experience.jsonl'), path.join(clean, 'self-experience.jsonl'))
    await refresh(clean, other)
    assert.deepEqual(vectorLines(dir), vectorLines(clean))
  }
})

test('只有一批赶上了别的模型，前后都还是原来那个；认模型那句单独问时报错：都不存', async (t) => {
  for (const [name, list] of [['一批里换过又换回来', (texts) => texts.length > 2], ['一批不收，一段一段算完再认时服务断了', null]]) {
    const dir = tmp(t), old = fakeEmbed(), other = fakeEmbed({ salt: '另一个' })
    for (let i = 0; i < 3; i++) add(dir, '第' + i + '天，下雨')
    let alone = 0, probes = 0
    const embed = async (texts) => {
      if (texts.some(isQuiz)) return old(texts)
      if (list) return (list(texts) ? other : old)(texts)
      if (texts.length > 1) throw Object.assign(Error('batch size must be 1'), { status: 400 })
      if (texts[0] !== PROBE) { alone++; return other(texts) }
      if (++probes > 2) throw Object.assign(Error('overloaded'), { status: 503 })
      return old(texts)
    }
    await assert.rejects(refresh(dir, embed), failsWith('SEARCH_EMBED_FAILED'), name)
    if (!list) assert.equal(alone, 3)
    assert.deepEqual(vectorLines(dir).filter((line) => line.type === 'text'), [], name)
  }
})

test('是不是同一个模型：差一丝的算同一个（成批算、单独算，尾数会不一样），差得远的、长短不一的不算', () => {
  const turn = (cos) => [cos, Math.sqrt(1 - cos * cos), 0]
  assert.deepEqual([1, 0.995, 0.97, 0.5, -1].map((cos) => sameModel([1, 0, 0], turn(cos))), [true, true, false, false, false])
  for (const [stored, probe] of [[null, [1, 0]], [[1, 0, 0], [1, 0]], [[0, 0], [1, 0]]]) assert.equal(sameModel(stored, probe), false)
})

test('坏了的行当作没算过，下次补上：截断的、长短不对的、全是 0 的、最后一行没写完的', async (t) => {
  const dir = tmp(t), embed = fakeEmbed()
  for (const text of ['书桌搬到窗边', '窗边的灯坏了', '灯泡买错了型号', '今天下雨']) add(dir, text)
  await refresh(dir, embed)
  const good = fs.readFileSync(vectorsFile(dir), 'utf8')
  const lines = good.trimEnd().split('\n')
  const swap = (line, vector) => JSON.stringify({ ...JSON.parse(line), vector })
  const [probe, a, b, c, d] = lines
  for (const [name, text, added] of [
    ['截断一行', [probe, a.slice(0, 80), b, c, d].join('\n') + '\n', 1],
    ['长短不对', [probe, swap(a, Buffer.alloc(63, 1).toString('base64')), b, c, d].join('\n') + '\n', 1],
    ['全是 0', [probe, a, swap(b, Buffer.alloc(64).toString('base64')), c, d].join('\n') + '\n', 1],
    ['最后一行只写了一半', good.slice(0, -40), 1],
    ['最后只差一个换行', good.slice(0, -1), 0],
    ['同一段写了两行', good + a + '\n', 0],
    ['认模型的那句坏了，就全部重算', [probe.slice(0, 30), a, b, c, d].join('\n') + '\n', 4]
  ]) {
    fs.writeFileSync(vectorsFile(dir), text)
    const result = await refresh(dir, embed)
    assert.deepEqual([result.added, result.missing], [added, 0], name)
    assert.deepEqual(fs.readFileSync(vectorsFile(dir), 'utf8').split('\n').sort(), good.split('\n').sort(), name + '：补完跟没坏过一样')
  }
})

test('坏行不挡撤回，跟着一起删；写到一半留下的临时文件也清掉', async (t) => {
  const dir = tmp(t), a = add(dir, '猫病了，带去看医生'), b = add(dir, '书桌搬到窗边')
  await refresh(dir, fakeEmbed())
  const [{ vector }] = linesOf(dir, a)
  fs.appendFileSync(vectorsFile(dir), '{"v":1,"type":"text","id":"' + a + '","vector":"' + vector)
  const temp = 'meaning-vectors.v1.jsonl.tmp-4321-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20'
  fs.copyFileSync(vectorsFile(dir), path.join(dir, temp))
  const receipt = erase(dir, a)
  assert.deepEqual([receipt.removed.vectors, receipt.removed.vectorsBad], [1, 1])
  assert.deepEqual(filesWith(dir, vector), [])
  assert.equal(fs.existsSync(path.join(dir, temp)), false)
  assert.equal(linesOf(dir, b).length, 1)
})

test('撤回断在半路：向量跟别的文件一起放回去，再撤一次就干净', async (t) => {
  const dir = tmp(t), a = add(dir, '猫病了，带去看医生')
  add(dir, '书桌搬到窗边')
  await refresh(dir, fakeEmbed())
  const before = fs.readFileSync(vectorsFile(dir))
  const rename = fs.renameSync
  let left = null
  fs.renameSync = (from, to) => {
    if (left === null && String(to).endsWith('self-experience.jsonl')) {
      left = linesOf(dir, a).length
      throw Object.assign(Error('改名失败'), { code: 'EIO' })
    }
    return rename(from, to)
  }
  try { assert.throws(() => erase(dir, a)) } finally { fs.renameSync = rename }
  assert.equal(left, 0, '先删向量，再删经历')
  assert.ok(fs.readFileSync(vectorsFile(dir)).equals(before))
  erase(dir, a)
  assert.equal(linesOf(dir, a).length, 0)
})

test('旧版去撤回，不认识这个文件：下次补算时清；同一个 id 再撤一次也清，不多记一行账', async (t) => {
  for (const way of ['补算', '再撤一次']) {
    const dir = tmp(t), a = add(dir, '猫病了，带去看医生')
    add(dir, '书桌搬到窗边')
    await refresh(dir, fakeEmbed())
    const old = fs.readFileSync(vectorsFile(dir))
    erase(dir, a)
    fs.writeFileSync(vectorsFile(dir), old) // 旧版撤完就是这样：别的都删了，这个文件原样
    const audit = fs.readFileSync(path.join(dir, 'audit.jsonl'), 'utf8')
    if (way === '补算') assert.deepEqual(await refresh(dir, fakeEmbed()), { added: 0, removed: 1, failed: 0, missing: 0 })
    else {
      const receipt = erase(dir, a)
      assert.deepEqual([receipt.alreadyGone, receipt.removed.vectors, receipt.cleaned], [true, 1, 1])
      assert.equal(fs.readFileSync(path.join(dir, 'audit.jsonl'), 'utf8'), audit)
    }
    assert.equal(linesOf(dir, a).length, 0)
  }
})

test('有一段算不出：跳过它，同一批的别的照存；再补一次还会试', async (t) => {
  const dir = tmp(t), long = '很长的一段。'.repeat(50)
  const embed = fakeEmbed({ refuse: (text) => text.startsWith('很长的一段') }) // 截到多短都不收
  for (let i = 0; i < 20; i++) add(dir, i === 5 ? long : '第' + i + '天，下雨')
  assert.deepEqual(await refresh(dir, embed), { added: 19, removed: 0, failed: 1, missing: 1 })
  assert.deepEqual(await refresh(dir, embed), { added: 0, removed: 0, failed: 1, missing: 1 })
  assert.deepEqual(await refresh(dir, fakeEmbed()), { added: 1, removed: 0, failed: 0, missing: 0 }, '换个收得下的，就补上了')
  // skip 里的不再试
  const other = tmp(t), skip = new Set()
  add(other, long)
  add(other, '今天下雨')
  assert.deepEqual(await fill(other, embed, { skip }), { added: 1, removed: 0, failed: 1, missing: 1 })
  embed.sent = []
  assert.deepEqual(await fill(other, embed, { skip }), { added: 0, removed: 0, failed: 0, missing: 1 })
  assert.equal(embed.sent.length, 1, '只问了认模型的那句')
})

test('向量服务不通：头一句就算不出，抛 SEARCH_EMBED_FAILED，什么都不写', async (t) => {
  const dir = tmp(t), embed = fakeEmbed()
  add(dir, '今天下雨')
  embed.down = true
  await assert.rejects(refresh(dir, embed), failsWith('SEARCH_EMBED_FAILED'))
  assert.equal(fs.existsSync(vectorsFile(dir)), false)
  for (const bad of [async () => null, async () => [], async () => ['不是向量'], async () => [[0, 0, 0]], async () => [[1, NaN]], async () => [[1, null]], async () => [[1, Infinity]], () => { throw Error('同步抛的') }]) {
    await assert.rejects(refresh(dir, bad), failsWith('SEARCH_EMBED_FAILED'))
  }
})

test('算到半路断了：算好的先存下，再抛错；断了的那几段不算「算不出」', async (t) => {
  const dir = tmp(t), base = fakeEmbed(), skip = new Set()
  days(dir, 40)
  // 认模型的一次、考题五次，再加一批，之后就断
  let left = 7
  const embed = async (texts) => { if (left-- <= 0) throw Error('connection reset'); return base(texts) }
  await assert.rejects(fill(dir, embed, { skip }), failsWith('SEARCH_EMBED_FAILED'))
  assert.equal(vectorLines(dir).length, 1 + 9)
  assert.equal(skip.size, 0)
  // 一条一条试的时候断的，也一样
  const once = fakeEmbed({ refuse: (text) => text === '第20天，下雨' })
  let after = Infinity
  const dies = async (texts) => { if (after-- <= 0) throw Error('connection reset'); if (texts.includes('第18天，下雨') && texts.length === 1) after = 0; return once(texts) }
  await assert.rejects(fill(dir, dies, { skip }), failsWith('SEARCH_EMBED_FAILED'))
  assert.equal(skip.size, 0)
  assert.deepEqual(await refresh(dir, base), { added: 22, removed: 0, failed: 0, missing: 0 })
})

test('同一批里给回来的长短不一、少给一个：当这一批报错，一条一条再试', async (t) => {
  const dir = tmp(t), base = fakeEmbed()
  for (const text of ['书桌搬到窗边', '窗边的灯坏了', '今天下雨']) add(dir, text)
  const odd = async (texts) => { const all = await base(texts); if (texts.length > 1) all[1] = all[1].slice(1); return all }
  assert.deepEqual(await refresh(dir, odd), { added: 3, removed: 0, failed: 0, missing: 0 })
  const other = tmp(t)
  for (const text of ['书桌搬到窗边', '今天下雨']) add(other, text)
  const short = async (texts) => (await base(texts)).map((vector, i) => texts[i] === '今天下雨' ? vector.slice(1) : vector)
  assert.deepEqual(await refresh(other, short), { added: 1, removed: 0, failed: 1, missing: 1 })
})

test('max：先补这么多，还差几段说出来；中止了就停在这一批，算好的存下', async (t) => {
  const dir = tmp(t), embed = fakeEmbed()
  days(dir, 40)
  assert.deepEqual(await refresh(dir, embed, { max: 5 }), { added: 5, removed: 0, failed: 0, missing: 35 })
  const stop = new AbortController()
  const once = async (texts) => { if (texts.length > 1) stop.abort(); return embed(texts) }
  assert.deepEqual(await fill(dir, once, { signal: stop.signal }), { added: 9, removed: 0, failed: 0, missing: 26 })
})

test('段数多的，算一截存一截', async (t) => {
  const dir = tmp(t), embed = fakeEmbed({ dim: 8 }), seen = new Set()
  days(dir, 300)
  await refresh(dir, async (texts) => { if (texts.length > 1) seen.add(vectorLines(dir).length); return embed(texts) })
  assert.deepEqual([...seen], [0, 1 + 261], '每算一批之前，文件里有几行')
  assert.equal(vectorLines(dir).length, 301)
})

test('两个一起补，不重也不丢', async (t) => {
  const dir = tmp(t), embed = fakeEmbed({ dim: 8 })
  days(dir, 300)
  const [one, two] = await Promise.all([refresh(dir, embed), refresh(dir, embed)])
  assert.equal(one.added + two.added, 300)
  assert.equal(new Set(vectorLines(dir).map((line) => line.hash)).size, 301)
  assert.equal(vectorLines(dir).length, 301)
})

test('空的库、还没有的目录：什么都不建', async (t) => {
  const dir = tmp(t)
  assert.deepEqual(await refresh(dir, fakeEmbed()), { added: 0, removed: 0, failed: 0, missing: 0 })
  assert.deepEqual(await refresh(path.join(dir, '没有', '这里'), fakeEmbed()), { added: 0, removed: 0, failed: 0, missing: 0 })
  assert.deepEqual(fs.readdirSync(dir), [])
})

test('参数不对、SQLite 库、库读不出来、写锁等不到：各报各的，前三样都不去问向量服务', async (t) => {
  const dir = tmp(t), embed = fakeEmbed()
  add(dir, '今天下雨')
  for (const options of [undefined, null, {}, { embed }, { embedKind: KIND }, { embed, embedKind: ' ' }, { embed: 'x', embedKind: KIND },
    { embed, embedKind: KIND, max: 0 }, { embed, embedKind: KIND, max: 1.5 }, { embed, embedKind: KIND, batch: 3 }]) {
    await assert.rejects(refreshVectors(dir, options), failsWith('SEARCH_ARG_INVALID'))
  }
  await assert.rejects(refreshVectors('', { embed, embedKind: KIND }), failsWith('SEARCH_ARG_INVALID'))
  const sqlite = tmp(t)
  fs.writeFileSync(path.join(sqlite, DB_FILE), '')
  await assert.rejects(refresh(sqlite, embed), failsWith('SEARCH_BACKEND_UNSUPPORTED'))
  const broken = tmp(t)
  fs.writeFileSync(path.join(broken, 'self-experience.jsonl'), '{坏了\n')
  await assert.rejects(refresh(broken, embed), failsWith('SEARCH_STORE_UNREADABLE'))
  assert.deepEqual(embed.sent, [])

  const lock = outerWriteLockPath(dir)
  fs.mkdirSync(lock)
  t.after(() => fs.rmSync(lock, { recursive: true, force: true }))
  fs.writeFileSync(path.join(lock, 'owner.json'), JSON.stringify({ pid: process.pid, hostname: os.hostname(), token: '别人的', at: Date.now() }))
  const was = setWriteLockTimeout(60)
  try { await assert.rejects(refresh(dir, embed), failsWith('SEARCH_STORE_BUSY')) } finally { setWriteLockTimeout(was) }
  assert.equal(fs.existsSync(vectorsFile(dir)), false)
})

test('归在运行时文件里：备份不带，恢复以后能重算；体检认得它，坏一行也不报', async (t) => {
  const dir = tmp(t), out = tmp(t), back = tmp(t), embed = fakeEmbed()
  add(dir, '书桌搬到窗边')
  await refresh(dir, embed)
  assert.equal(classifyName('meaning-vectors.v1.jsonl').category, 'runtime')
  assert.equal(classifyEntry('meaning-vectors.v1.jsonl.tmp-12-3f2a9c1e-4b7d-4e2a-9f10-6c5d8e7a1b20', 'file').category, 'runtime')
  assert.equal(skipInBackup('meaning-vectors.v1.jsonl', 'file'), true)
  const pack = exportArchive(dir, out).dir
  assert.deepEqual(filesWith(out, vectorLines(dir)[1].vector), [])
  importArchive(pack, back)
  assert.equal((await refresh(back, embed)).added, 1)

  fs.appendFileSync(vectorsFile(dir), '{坏了\n')
  const { checks } = runDoctor(dir)
  assert.deepEqual(checks.filter((check) => !check.ok), [])
  assert.doesNotMatch(checks.find((check) => check.name === '文件分类').detail, /认不出/)
})
