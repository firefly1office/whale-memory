// 给「按意思找」补算向量：缺的补上，不该留的清掉（封存了、撤回了的，换了模型的，坏了的行）。
// 向量要等人家算，所以这一步是异步的，跟查询分开：searchMemory 还是同步的，只读这里存好的。
import fs from 'node:fs'
import path from 'node:path'
import { maybeTooLong } from './embed-error.js'
import { quiz } from './embed-quiz.js'
import { isLockTimeout, withWriteLock, writeFileAtomic } from './file-lock.js'
import { searchError, searchablePassages } from './memory-search.js'
import { VECTORS_FILE, keyOf, packVector, readVectors, unit, unpackVector } from './vector-file.js'

// 这句话每次都重算，跟存着的比。差得远，就是同一个名字底下换了模型，全部重来；连它都算不出，就是服务不通
const PROBE = '窗外下雨了，我把灯打开。It was raining, so I turned on the lamp.'
const BATCH = 16
const SAVE_EVERY = 256
const SHORTEST = 200 // 太长、服务收不下的，减半再试；减到这么多字还不行，才算这段算不出
const OPTION_KEYS = new Set(['embed', 'embedKind', 'max'])

const head = (text, count) => Array.from(text).slice(0, count).join('')

function sameModel(stored, probe) {
  if (stored?.length !== probe.length) return false
  const [a, b] = [unit(stored), unit(probe)]
  return Boolean(a && b) && a.reduce((sum, x, i) => sum + x * b[i], 0) > 0.98
}

/**
 * refreshVectors 的里子，参数已经核过。另外多收三样，给 search-by-meaning.js 用：
 * skip（Set）：算不出的那几段的键，这回不试；这回算不出的也记进去。signal：中止了，就算到手上这一批为止，存好再回来。
 * lockWait：写锁最多等几毫秒，不给就照库里的。
 * 回来的多一个 left：还有几段该试、这回没试成，是 max 到了、叫停了，或者赶上服务出错。
 */
export async function fillVectors(dir, { embed, embedKind, max = Infinity, skip = new Set(), signal = null, lockWait }) {
  let size = 0
  const ask = async (texts) => {
    const vectors = await embed(texts)
    if (!Array.isArray(vectors) || vectors.length !== texts.length) throw Error('embed must return one vector per text')
    return vectors.map((vector) => {
      const packed = packVector(vector)
      size ||= vector.length
      if (vector.length !== size) throw Error('embed returned vectors of different sizes')
      return packed
    })
  }
  const askProbe = async () => (await ask([PROBE]))[0]
  // 单独一段。算出来是 { vector }；嫌太长、只拿开头去算的，多一个 cut，是送去的字数。
  // 算不出是 { refused }：true 是服务不肯收，再试也一样；false 是它出了错，下回还该试
  const computeOne = async (text) => {
    const { length } = Array.from(text)
    for (let cut = length; ; cut = Math.max(SHORTEST, Math.ceil(cut / 2))) {
      try {
        const [vector] = await ask([head(text, cut)])
        return cut < length ? { vector, cut } : { vector }
      } catch (error) {
        const refused = maybeTooLong(error)
        if (!refused || cut <= SHORTEST) return { refused }
      }
    }
  }
  // 一批报错，就一段一段试：认模型那句还算得出，是这一段自己算不出；连它也算不出，是服务断了，抛错
  const compute = async (texts) => {
    try { return (await ask(texts)).map((vector) => ({ vector })) } catch { }
    await askProbe()
    const out = []
    for (const text of texts) out.push(await computeOne(text))
    if (out.some(({ vector }) => !vector)) await askProbe()
    return out
  }

  // 现在该有哪几段：键 → { id, text }
  const passages = () => new Map(searchablePassages(dir).map((passage) => [keyOf(passage.id, passage.text), passage]))
  // 库读不出来就早说，不先去麻烦向量服务
  const planned = passages()
  let probe
  try { probe = await askProbe() } catch { throw searchError('SEARCH_EMBED_FAILED') }

  // 存着的里头哪几行还能用（kept）。tidy 为真、又一行不差都能用，就没有要清的
  const look = (now) => {
    const old = readVectors(dir, embedKind)
    const same = sameModel(old.probe, unpackVector(probe))
    const kept = new Map(same ? [...old.lines].filter(([key]) => now.has(key)) : [])
    return { kept, same, languages: old.languages, texts: old.texts, tidy: same ? old.tidy : !old.texts && !old.probe }
  }
  const { kept, same, languages: known, texts, tidy } = look(planned)
  // 头一回用这个模型，先考它认不认得中文、英文。考过的记在头一行，模型没换就不再考
  const examine = async (sentences) => (await compute(sentences)).map(({ vector }) => vector && unit(unpackVector(vector)))
  const languages = same ? known : await quiz(examine).catch(() => { throw searchError('SEARCH_EMBED_FAILED') })
  // 只算了开头的那些：拿一段，照当初没收下的长短再问一声。收下了，就是换了个收得更长的服务，这些全部重算
  const short = [...kept].filter(([, { cut }]) => cut)
  const longer = short.length > 0 && await ask([head(planned.get(short[0][0]).text, short[0][1].cut * 2)]).then(() => true, () => false)
  const wanted = [...planned].filter(([key]) => !kept.has(key) && !skip.has(key))
    .concat(longer ? short.map(([key]) => [key, planned.get(key)]) : [])
  const done = { added: 0, removed: 0, failed: 0, missing: 0, truncated: 0, languages, left: wanted.length }
  let fresh = new Map()
  // 等向量的时候库可能变了：写之前拿着写锁重新看一遍，这会儿封存了、撤回了的不写
  const save = () => {
    try {
      withWriteLock(dir, () => {
        const now = passages()
        const { kept, same, texts, tidy } = look(now)
        const add = []
        for (const [key, { vector, cut }] of fresh) {
          const old = kept.get(key)
          // 已经有了的不重写。原来只算了开头、这回算得更长的才换
          if (!now.has(key) || (old && !(old.cut < (cut ?? Infinity)))) continue
          kept.delete(key)
          const { id } = now.get(key)
          add.push({ cut, line: JSON.stringify({ v: 1, type: 'text', id, hash: key.slice(id.length + 1), model: embedKind, cut, vector }) })
        }
        const file = path.join(dir, VECTORS_FILE)
        const lines = [...kept.values(), ...add]
        if (!tidy || kept.size !== texts || (add.length && !same)) {
          const first = JSON.stringify({ v: 1, type: 'probe', model: embedKind, languages, vector: probe })
          writeFileAtomic(file, [first, ...lines.map(({ line }) => line)].join('\n') + '\n')
        } else if (add.length) fs.appendFileSync(file, add.map(({ line }) => line + '\n').join(''))
        fresh = new Map()
        done.added += add.length
        done.removed += texts - kept.size
        done.missing = now.size - lines.length
        done.truncated = lines.filter(({ cut }) => cut).length
      }, { timeoutMs: lockWait })
    } catch (error) { throw isLockTimeout(error) ? searchError('SEARCH_STORE_BUSY') : error }
  }

  const todo = wanted.slice(0, max)
  // 没有要补的，也没有要清的：不拿锁，不碰文件
  if (!todo.length && tidy && kept.size === texts) return { ...done, missing: planned.size - kept.size, truncated: short.length }
  let down = false
  for (let i = 0; i < todo.length && !signal?.aborted; i += BATCH) {
    const some = todo.slice(i, i + BATCH)
    const results = await compute(some.map(([, { text }]) => text)).catch(() => null)
    down = !results
    if (down) break
    some.forEach(([key], n) => {
      const { vector, cut, refused } = results[n]
      if (vector) fresh.set(key, { vector, cut })
      else done.failed++
      if (refused) skip.add(key)
      if (vector || refused) done.left--
    })
    if (fresh.size >= SAVE_EVERY) save()
  }
  save()
  if (down) throw searchError('SEARCH_EMBED_FAILED')
  return done
}

/**
 * refreshVectors(dir, { embed, embedKind, max }) → { added, removed, failed, missing, truncated, languages }。
 * truncated：有几段太长、服务收不下，只算了开头。languages：{ zh, en }，这个模型认不认得中文、英文；
 * 不认得的那种，searchMemory 遇到那种话的问句就照字面排。
 * embed：收一批字，还一批向量（可以是 Promise），一段一个。它会拿到库里全部没封存的原文，接外面的服务就等于发出去。
 * embedKind：模型的名字，跟 searchMemory 用同一个。max：这回最多算几段，不给就全算。
 */
export async function refreshVectors(dir, options = {}) {
  const { embed, embedKind, max } = options ?? {}
  if (typeof dir !== 'string' || dir === '' || typeof embed !== 'function' || typeof embedKind !== 'string' || !embedKind.trim() ||
    (max !== undefined && !(Number.isSafeInteger(max) && max >= 1)) ||
    Reflect.ownKeys(options).some((key) => !OPTION_KEYS.has(key))) throw searchError('SEARCH_ARG_INVALID')
  const { left, ...done } = await fillVectors(dir, { embed, embedKind, max })
  return done
}
