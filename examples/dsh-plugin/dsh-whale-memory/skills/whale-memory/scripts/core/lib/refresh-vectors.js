// 给「按意思找」补算向量：缺的补上，不该留的清掉（封存了、撤回了的，换了模型的，坏了的行）。
// 向量要等人家算，所以这一步是异步的，跟查询分开：searchMemory 还是同步的，只读这里存好的。
import fs from 'node:fs'
import path from 'node:path'
import { quiz } from './embed-quiz.js'
import { isLockTimeout, withWriteLock, writeFileAtomic } from './file-lock.js'
import { searchError, searchablePassages } from './memory-search.js'
import { VECTORS_FILE, keyOf, packVector, readVectors, unit, unpackVector } from './vector-file.js'

// 这句话每次都重算，跟存着的比。差得远，就是同一个名字底下换了模型，全部重来；连它都算不出，就是服务不通
const PROBE = '窗外下雨了，我把灯打开。It was raining, so I turned on the lamp.'
const BATCH = 16
const SAVE_EVERY = 256
const OPTION_KEYS = new Set(['embed', 'embedKind', 'max'])

function sameModel(stored, probe) {
  if (stored?.length !== probe.length) return false
  const [a, b] = [unit(stored), unit(probe)]
  return Boolean(a && b) && a.reduce((sum, x, i) => sum + x * b[i], 0) > 0.98
}

/**
 * refreshVectors 的里子，参数已经核过。另外多收三样，给 search-by-meaning.js 用：
 * skip（Set）：算不出的那几段的键，这回不试；这回算不出的也记进去。signal：中止了，就算到手上这一批为止，存好再回来。
 * lockWait：写锁最多等几毫秒，不给就照库里的。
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
  // 一批报错，就一条一条试：认模型那句还算得出，是这一段自己算不出，给 null；连它也算不出，是服务断了，抛错
  const compute = async (texts) => {
    try { return await ask(texts) } catch { }
    await askProbe()
    const out = []
    for (const text of texts) out.push(await ask([text]).then(([vector]) => vector, () => null))
    if (out.includes(null)) await askProbe()
    return out
  }

  // 现在该有哪几段：键 → { id, text }
  const passages = () => new Map(searchablePassages(dir).map((passage) => [keyOf(passage.id, passage.text), passage]))
  // 库读不出来就早说，不先去麻烦向量服务
  const planned = passages()
  let probe
  try { probe = await askProbe() } catch { throw searchError('SEARCH_EMBED_FAILED') }

  // 存着的里头哪几行还能用（kept）；clean：文件里没有要清的
  const look = (now) => {
    const old = readVectors(dir, embedKind)
    const same = sameModel(old.probe, unpackVector(probe))
    const kept = new Map(same ? [...old.lines].filter(([key]) => now.has(key)) : [])
    return { kept, same, languages: old.languages, texts: old.texts, clean: same ? old.tidy && kept.size === old.texts : !old.texts && !old.probe }
  }
  const { kept, same, languages: known, clean } = look(planned)
  // 头一回用这个模型，先考它认不认得中文、英文。考过的记在头一行，模型没换就不再考
  const examine = async (texts) => (await compute(texts)).map((packed) => packed && unit(unpackVector(packed)))
  const languages = same ? known : await quiz(examine).catch(() => { throw searchError('SEARCH_EMBED_FAILED') })
  const done = { added: 0, removed: 0, failed: 0, missing: 0, languages }
  let fresh = new Map()
  // 等向量的时候库可能变了：写之前拿着写锁重新看一遍，这会儿封存了、撤回了的不写
  const save = () => {
    try {
      withWriteLock(dir, () => {
        const now = passages()
        const { kept, same, texts, clean } = look(now)
        const add = [...fresh].filter(([key]) => now.has(key) && !kept.has(key)).map(([key, vector]) => {
          const { id } = now.get(key)
          return JSON.stringify({ v: 1, type: 'text', id, hash: key.slice(id.length + 1), model: embedKind, vector })
        })
        const file = path.join(dir, VECTORS_FILE)
        if (!clean || (add.length && !same)) {
          const head = JSON.stringify({ v: 1, type: 'probe', model: embedKind, languages, vector: probe })
          writeFileAtomic(file, [head, ...[...kept.values()].map(({ line }) => line), ...add].join('\n') + '\n')
        } else if (add.length) fs.appendFileSync(file, add.join('\n') + '\n')
        fresh = new Map()
        done.added += add.length
        done.removed += texts - kept.size
        done.missing = now.size - kept.size - add.length
      }, { timeoutMs: lockWait })
    } catch (error) { throw isLockTimeout(error) ? searchError('SEARCH_STORE_BUSY') : error }
  }

  const todo = [...planned].filter(([key]) => !kept.has(key) && !skip.has(key)).slice(0, max)
  // 没有要补的，也没有要清的：不拿锁，不碰文件
  if (!todo.length && clean) return { ...done, missing: planned.size - kept.size }
  let down = false
  for (let i = 0; i < todo.length && !signal?.aborted; i += BATCH) {
    const some = todo.slice(i, i + BATCH)
    const vectors = await compute(some.map(([, { text }]) => text)).catch(() => null)
    down = !vectors
    if (down) break
    some.forEach(([key], n) => {
      if (vectors[n]) return fresh.set(key, vectors[n])
      done.failed++
      skip.add(key)
    })
    if (fresh.size >= SAVE_EVERY) save()
  }
  save()
  if (down) throw searchError('SEARCH_EMBED_FAILED')
  return done
}

/**
 * refreshVectors(dir, { embed, embedKind, max }) → { added, removed, failed, missing, languages }。
 * languages：{ zh, en }，这个模型认不认得中文、英文。不认得的那种，searchMemory 遇到那种话的问句就照字面排。
 * embed：收一批字，还一批向量（可以是 Promise），一段一个。它会拿到库里全部没封存的原文，接外面的服务就等于发出去。
 * embedKind：模型的名字，跟 searchMemory 用同一个。max：这回最多算几段，不给就全算。
 */
export async function refreshVectors(dir, options = {}) {
  const { embed, embedKind, max } = options ?? {}
  if (typeof dir !== 'string' || dir === '' || typeof embed !== 'function' || typeof embedKind !== 'string' || !embedKind.trim() ||
    (max !== undefined && !(Number.isSafeInteger(max) && max >= 1)) ||
    Reflect.ownKeys(options).some((key) => !OPTION_KEYS.has(key))) throw searchError('SEARCH_ARG_INVALID')
  return fillVectors(dir, { embed, embedKind, max })
}
