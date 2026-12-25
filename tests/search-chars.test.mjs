// 中文按单个的字另算的那份分：换了说法、连着两个字都对不上的，靠单个的字也找得到。数据全是虚构的。
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import test from 'node:test'
import { rankAll, searchRows } from '../packages/core/lib/search-core.js'
import { FUNCTION_CHARS, bm25Scores, buildIndex, legacyTokensOf, tokensOf, variantsOf } from '../packages/core/lib/search-tokens.js'
import { budgetCases } from './fixtures/search-budget-corpus.mjs'

const T0 = Date.parse('2026-03-01T10:00:00.000Z')
const row = (id, text, min = 0, { state = {}, then = {}, ...extra } = {}) =>
  ({ id, source: 'chat', at: new Date(T0 + min * 60000).toISOString(), then: { text, state, ...then }, ...extra })
const ids = group => group.records.map(record => record.projected.meta.id)
const order = (rows, query) => { const rank = rankAll(rows, query); return rank.ranking.map(i => ids(rank.groups[i])[0]) }
const shown = result => result.items.flatMap(item => item.records.map(record => record.id))
const shares = (text, query) => { const own = new Set(tokensOf(text)); return tokensOf(variantsOf(query).join(' ')).some(token => own.has(token)) }

// 问句里去掉虚字剩下：小 猫 生 病 回 去 哪 看。「窝」对得上「小猫」两个字，有它在才会看单字
const ASK = '小猫生病那回去哪看的'
const NEST = row('窝', '小猫的新窝到了')

test('换了说法、连着两个字一处都对不上的，靠单字找得到', () => {
  const doctor = row('医生', '猫不吃饭，抱去看了医生，说是病毒', 10)
  assert.equal(shares(doctor.then.text, ASK), false, '阳性条件：原来的词一个都对不上')
  assert.deepEqual(order([NEST, doctor, row('花', '阳台的花开了', 20)], ASK), ['医生', '窝'])
  assert.deepEqual(shown(searchRows([NEST, doctor], ASK)), ['窝', '医生'])
})

test('原来没沾上的，对上三个不同的字才放进来；虚字和重复的字不算数', () => {
  const texts = {
    两个字: '猫老是闹病',
    两个字说很多遍: '猫猫猫，病病病，猫病猫病',
    两个字加虚字: '猫的病，那些、那个，是在的',
    三个字: '猫闹病，看着难受'
  }
  const rows = [NEST, ...Object.entries(texts).map(([id, text], i) => row(id, text, 10 + i))]
  for (const text of Object.values(texts)) assert.equal(shares(text, ASK), false, text)
  assert.deepEqual(order(rows, ASK).sort(), ['三个字', '窝'].sort())
})

test('哪一组都没对上原来的词，对上再多单字也照旧说「没有」', () => {
  const rows = [row('医生', '猫不吃饭，抱去看了医生，说是病毒'), row('夜里', '猫叫了一夜，看它像是病了，又走回来', 10)]
  assert.deepEqual(rankAll(rows, ASK).ranking, [])
  assert.deepEqual(searchRows(rows, ASK), {
    status: 'none', text: '这次没有找到相关的经历。可以说不确定，或者请对方补充，但不要编造。', moreGroups: 0, items: []
  })
  // 多一条对得上「小猫」的，这两条才跟着出来
  assert.deepEqual(order([...rows, NEST], ASK).sort(), ['医生', '夜里', '窝'].sort())
})

test('问句里没有汉字，返回一个字节不变', () => {
  // 哈希是拿发布的 0.46.0 在同一批中英混着的语料上算的，那时还没有单字这一份
  const cases = budgetCases({ rounds: 8 }).filter(({ query }) => !/\p{Script=Han}/u.test(query))
  assert.equal(cases.length, 20)
  const hash = crypto.createHash('sha256')
  for (const { rows, query, options } of cases) hash.update(JSON.stringify(searchRows(rows, query, options)) + '\n')
  assert.equal(hash.digest('hex').slice(0, 16), '5c3ff2f5dd45432e')
})

test('靠单字进来的 cover 是 0，只有对上的字最多的那条算命中；靠词进来的照旧', () => {
  const night = { state: { episode: '夜里' } }
  const home = { state: { episode: '到家' } }
  const rows = [
    row('到家1', '小猫的新窝到了', 0, home),
    row('到家2', '猫病了，看着难受', 1, home),
    row('夜里1', '猫叫了一夜', 10, night),
    row('夜里2', '抱着猫去看医生，说是病毒', 11, night),
    row('夜里3', '又看又问，猫倒是睡了，病也没好', 12, night),
    row('夜里4', '外面下雨', 13, night)
  ]
  const rank = rankAll(rows, ASK)
  const matched = Object.fromEntries(rank.groups.flatMap(group => group.records.map(record => [record.projected.meta.id, record.matched])))
  // 「到家」靠「小猫」进来：到家2 单字对上三个，也不改成命中
  assert.deepEqual(matched, { 到家1: true, 到家2: false, 夜里1: false, 夜里2: true, 夜里3: false, 夜里4: false })
  const cover = Object.fromEntries(searchRows(rows, ASK).items.map(item => [item.episode, item.cover]))
  assert.equal(cover.夜里, 0)
  assert.ok(cover.到家 > 0 && cover.到家 < 1)
})

test('一组里对上的字一样多，算命中的是靠前的那条', () => {
  const night = { state: { episode: '夜里' } }
  const rows = [NEST, row('甲', '外面下雨', 10, night), row('乙', '猫病着', 11, night), row('丙', '回屋看书', 12, night)]
  const group = rankAll(rows, ASK).groups[1]
  assert.deepEqual(group.records.filter(record => record.matched).map(record => record.projected.meta.id), ['乙'])
})

test('三个字可以分在一场的几条里，也可以在后记里；自己说的话不算', () => {
  const night = (speaker, turn) => ({ state: { episode: '夜里', speaker, turn: 't00' + turn } })
  const talk = speaker => [NEST, row('甲', '猫叫了一夜', 10, night('user', 0)), row('乙', '是不是病了？带它去看看', 11, night(speaker, 1))]
  assert.deepEqual(order(talk('user'), ASK).sort(), ['甲', '窝'].sort())
  assert.deepEqual(order(talk('assistant'), ASK), ['窝'])
  const later = thought => [NEST, row('丙', '猫不肯吃东西', 10, { later: [{ at: new Date(T0 + 86400000).toISOString(), thought }] })]
  assert.deepEqual(order(later('原来是病了，看着心疼'), ASK).sort(), ['丙', '窝'].sort())
  assert.deepEqual(order(later('后来好了'), ASK), ['窝'])
})

test('同义词换出来的说法，单字也算', () => {
  // 「姥姥」会换成「外婆」再找一遍；「外、婆、狗」是换出来那句里的字
  const rows = [row('姥姥', '姥姥来了'), row('门外', '老婆婆站在门外，狗叫个不停', 10)]
  assert.equal(shares(rows[1].then.text, '姥姥家的狗'), false)
  assert.deepEqual(order(rows, '姥姥家的狗').sort(), ['姥姥', '门外'].sort())
})

test('中英夹着问的，汉字那部分也按单字算', () => {
  const rows = [row('床', 'Luna got a new bed'), row('医生', '猫不吃饭，抱去看了医生，说是病毒', 10), row('雨', 'rainy evening, 外面下雨', 20)]
  assert.deepEqual(order(rows, 'Luna生病那回去哪看的').sort(), ['医生', '床'].sort())
})

test('扩展区的汉字也按一个字算；数字、表情、假名、谚文不算', () => {
  const lamp = row('灯塔', '灯塔')
  const ask = '㐂，𠮷，𰻞，灯塔'
  const rows = [lamp, row('三个', '𠮷🐱㐂7𰻞', 10), row('两个', '𠮷🐱𠮷7𰻞', 20)]
  for (const { then } of rows.slice(1)) assert.equal(shares(then.text, ask), false, then.text)
  assert.deepEqual(order(rows, ask).sort(), ['三个', '灯塔'].sort())
  const signs = '7，🐱，の，집，〆，灯塔'
  assert.deepEqual(order([lamp, row('符号', '🐱，7，집，の，〆', 10)], signs), ['灯塔'])
})

test('分数一样时按写入的先后排，倒着写就倒着排', () => {
  const same = ['甲', '乙', '丙', '丁'].map((id, i) => row(id, '猫不吃饭，抱去看了医生，说是病毒', 10 + i))
  assert.equal(new Set(rankAll([NEST, ...same], ASK).groups.slice(1).map(group => group.score)).size, 1)
  assert.deepEqual(order([NEST, ...same], ASK), ['窝', '甲', '乙', '丙', '丁'])
  assert.deepEqual(order([NEST, ...same.toReversed()], ASK), ['窝', '丁', '丙', '乙', '甲'])
})

test('一场很长的靠单字进来，不把靠词对上的挤掉；它最对得上的那条在里面', () => {
  // 200 句的一场排第一，八成的话都沾着一个字，全算命中的话第一轮就把字数占完了
  const lines = ['猫又叫了一夜', '今天看书看到很晚', '这病拖了好久', '走回来下雨了', '屋里停水']
  const long = Array.from({ length: 200 }, (_, i) =>
    row('长' + i, i === 120 ? '抱猫去看了医生，说是病毒' : `${lines[i % 5]}，第${i}次`, i, { state: { episode: '长' } }))
  const rows = [...long, row('窝', '小猫的新窝到了，放在阳台', 4000), row('疫苗', '小猫打了疫苗', 5000)]
  assert.deepEqual(order(rows, ASK), ['长0', '疫苗', '窝'])
  for (const maxChars of [2000, 3000, 4000]) for (const packing of ['v2', 'top1whole']) {
    const result = searchRows(rows, ASK, { maxChars, packing })
    const got = shown(result)
    assert.deepEqual(['长120', '窝', '疫苗'].filter(id => !got.includes(id)), [], `${packing} ${maxChars}：交出 ${got.length} 条`)
    assert.ok([...result.text].length <= maxChars)
  }
})

test('靠单字进来的一条太长、整条放不下时，不截一段交出来，只计入「没放下」', () => {
  const tail = '，' + '院子里很安静'.repeat(500)
  const byWord = searchRows([row('窝', '小猫的新窝到了' + tail)], ASK, { maxChars: 2000 })
  assert.equal(byWord.items[0].records[0].truncated, true, '靠词对上的照旧截一段')
  const result = searchRows([NEST, row('医生', '猫不吃饭，抱去看了医生，说是病毒' + tail, 10)], ASK, { maxChars: 2000 })
  assert.deepEqual(shown(result), ['窝'])
  assert.deepEqual([result.status, result.moreGroups], ['partial', 1])
})

// 照说明另写一遍，不看库里的写法：词的一份用公开的 BM25（一组的字段用换行接起来，词不会跨行），单字的一份从头数
const real = text => [...text].filter(char => /^\p{Script=Han}$/u.test(char) && !FUNCTION_CHARS.has(char))
const spoken = item => item.then.state.speaker === 'assistant' ? [] : [item.then.text, ...(item.later || []).map(note => note.thought)]

function reference(rows, query) {
  const groups = []
  for (const item of rows) {
    const key = item.then.state.episode ?? item.id
    const group = groups.find(value => value.key === key)
    if (group) group.rows.push(item)
    else groups.push({ key, rows: [item] })
  }
  const kept = groups.filter(group => group.rows.some(item => item.then.state.speaker !== 'assistant'))
  const asked = variantsOf(query).join(' ')
  const keys = new Set(tokensOf(asked))
  const words = bm25Scores(buildIndex(kept.map(group => group.rows.flatMap(spoken).join('\n'))), [...keys], { legacy: true })
  const chars = [...new Set(real(asked))]
  const bags = kept.map(group => group.rows.flatMap(spoken).flatMap(real))
  const average = bags.flat().length / bags.length
  const extra = bags.map(bag => chars.reduce((sum, char) => {
    const holders = bags.filter(other => other.includes(char)).length
    const times = bag.filter(other => other === char).length
    return sum + (times ? Math.log(1 + (bags.length - holders + 0.5) / (holders + 0.5)) * times * 2.2 /
      (times + 1.2 * (0.25 + 0.75 * bag.length / average)) : 0)
  }, 0))
  const any = words.some(score => score > 0)
  return kept.map((group, i) => {
    const kinds = group.rows.map(item => { const mine = spoken(item).flatMap(real); return chars.filter(char => mine.includes(char)).length })
    const word = words[i] > 0
    const added = any && !word && chars.filter(char => bags[i].includes(char)).length >= 3
    return {
      score: word || added ? words[i] + extra[i] : 0,
      matched: added ? group.rows.map((_, j) => j === kinds.indexOf(Math.max(...kinds)))
        : group.rows.map(item => spoken(item).some(text => legacyTokensOf(text).some(token => keys.has(token)))),
      added
    }
  })
}

test('随机的中文语料上，分数、先后、谁上榜、哪条算命中，都跟照说明另写的一份一样', () => {
  let seed = 20260301
  const random = () => (seed = (seed * 1103515245 + 12345) % 2147483648) / 2147483648
  const pick = list => list[Math.floor(random() * list.length)]
  const pool = [...'小猫生病看医院书店灯塔下雨外婆姥狗饭钥匙门窗海风花茶', ...[...FUNCTION_CHARS].slice(0, 20), '㐂', '𠮷', '7', '🐱', '，', '。', ' ', 'a']
  const write = (min, max) => Array.from({ length: min + Math.floor(random() * (max - min)) }, () => pick(pool)).join('')
  const seen = { 靠单字进来: 0, 靠词: 0, 没有: 0, 一场多条: 0 }
  for (let round = 0; round < 80; round++) {
    const rows = []
    const sessions = 4 + Math.floor(random() * 10)
    for (let e = 0; e < sessions; e++) {
      const count = random() < 0.4 ? 1 : 2 + Math.floor(random() * 5)
      for (let t = 0; t < count; t++) {
        const state = count === 1 ? {} : { episode: '场' + e, speaker: pick(['user', 'user', 'assistant']), turn: 't' + String(t).padStart(3, '0') }
        const later = random() < 0.2 ? [{ at: new Date(T0 + 1e9).toISOString(), thought: write(1, 8) }] : []
        rows.push(row(`${e}-${t}`, write(1, 14) + '猫', rows.length, { state, later }))
      }
    }
    for (let q = 0; q < 6; q++) {
      // 多数问句从某条记录里借两个字，让词也对得上；第一问带同义词，最后一问全是随手写的，多半什么都对不上
      const borrowed = q < 5 ? [...pick(rows).then.text].slice(0, 2).join('') : ''
      const query = ((q === 0 ? '姥姥家的' : borrowed) + write(2, 9)).replaceAll('a', '') + pick(['雨', '花', '病'])
      const rank = rankAll(rows, query)
      const want = reference(rows, query)
      assert.equal(rank.groups.length, want.length)
      rank.groups.forEach((group, i) => {
        const label = `${query}｜${group.records.map(record => record.row.then.text).join('／')}`
        assert.ok(Math.abs(group.score - want[i].score) < 1e-9, `${label}：${group.score} 对 ${want[i].score}`)
        assert.deepEqual(group.records.map(record => record.matched), want[i].matched, label)
        if (want[i].added) { seen.靠单字进来++; if (group.records.length > 1) seen.一场多条++ } else if (want[i].score > 0) seen.靠词++
      })
      assert.deepEqual(rank.ranking, want.map(({ score }, i) => ({ score, i })).filter(({ score }) => score > 0)
        .sort((a, b) => Math.abs(b.score - a.score) < 1e-9 ? a.i - b.i : b.score - a.score).map(({ i }) => i), query)
      if (!rank.ranking.length) seen.没有++
    }
  }
  for (const [name, count] of Object.entries(seen)) assert.ok(count >= 20, `${name} 只有 ${count} 次，夹具没测到`)
})
