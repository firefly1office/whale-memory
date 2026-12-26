// 按意思找要用的向量，存在记忆目录的 meaning-vectors.v1.jsonl：一段字一行，8 位整数；头一行是拿来认模型的一句固定的话，也记着这个模型认不认得中文、英文。
// 都是从经历算出来的，丢了能重算，所以不进备份。撤回一条经历时，它的那几行在同一把写锁里一起删（withdrawal-plan.js 的 DERIVED_OWNERS）。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { isVectorLine } from './withdrawal-plan.js'

// 名字起得长，是怕撞上用户自己放在这里的文件：这个名字的不进备份，撤回时认不出的行也一起删
export const VECTORS_FILE = 'meaning-vectors.v1.jsonl'

// 这句话每次都重算，跟存着的比。差得远，就是同一个名字底下换了模型，全部重来；连它都算不出，就是服务不通
export const PROBE = '窗外下雨了，我把灯打开。It was raining, so I turned on the lamp.'

/** 两个 PROBE 的向量，是不是同一个模型算的 */
export function sameModel(stored, probe) {
  if (stored?.length !== probe.length) return false
  const [a, b] = [unit(stored), unit(probe)]
  return Boolean(a && b) && a.reduce((sum, x, i) => sum + x * b[i], 0) > 0.98
}

/** 一段字的键：哪一条的、写的是什么。经历写下就不改，只会添后记，所以字对得上，向量就还能用 */
export const keyOf = (id, text) => id + '\n' + crypto.createHash('sha256').update(text, 'utf8').digest('hex')

/** 每个向量按自己最大的那一维放到 ±127。余弦只看方向，放大了多少倍不用记。不是一串数、全是 0 的、大得溢出的，抛错 */
export function packVector(values) {
  const list = Array.from(values)
  let top = 0
  for (const x of list) top = Math.max(top, Math.abs(x))
  // null 会被当成 0 算过去（NaN 写成 JSON 就是它），所以要一个一个看
  if (!(top > 0 && list.every(Number.isFinite) && unit(list))) throw Error('invalid embedding')
  return Buffer.from(Int8Array.from(list, (x) => Math.round(x * 127 / top)).buffer).toString('base64')
}

export function unpackVector(text) {
  const bytes = Buffer.from(text, 'base64')
  return new Int8Array(bytes.buffer, bytes.byteOffset, bytes.length)
}

/** 归一；全是 0 的、大得溢出的归不了，给 null。查一问，库里每一段都要过一遍，所以写成循环 */
export function unit(values) {
  const out = new Float32Array(values)
  let sum = 0
  for (let i = 0; i < out.length; i++) sum += out[i] * out[i]
  const length = Math.sqrt(sum)
  if (!(length > 0 && length < Infinity)) return null
  for (let i = 0; i < out.length; i++) out[i] /= length
  return out
}

/**
 * 读出 model 这个名字底下的：{ probe, languages, lines, texts, tidy }。
 * probe 是认模型那句话的向量，languages 是 { zh, en }，考过没过（embed-quiz.js）；没有那一行，两样都是 null，别的行也都当作没有。
 * recheck 为 true：没及格，又是 0.48.0 考的。那时把限流也当成答不上来，该重考一次；现在考的都记着 quiz: 2。
 * lines 是 键 → { line, vector, cut }；cut 是只算了开头多少个字，整段算的没有这一项。
 * texts 是除了认模型的行，一共有几行；tidy 为 false 说明有用不上的行：坏的、重复的、别的模型的，或者最后一行没写完。
 */
export function readVectors(dir, model) {
  let raw = ''
  try { raw = fs.readFileSync(path.join(dir, VECTORS_FILE), 'utf8') } catch (error) { if (error?.code !== 'ENOENT') throw error }
  const lines = new Map()
  let probe = null
  let languages = null
  let recheck = false
  let texts = 0
  let strange = raw !== '' && !raw.endsWith('\n')
  for (const line of raw.split('\n')) {
    if (!line) continue
    let row = null
    try { row = JSON.parse(line) } catch { }
    const valid = isVectorLine(row)
    const isProbe = valid && row.type === 'probe'
    if (!isProbe) texts++
    if (!valid || row.model !== model) strange = true
    else if (isProbe) [probe, languages, recheck] = [unpackVector(row.vector), row.languages, row.quiz !== 2 && !(row.languages.zh && row.languages.en)]
    else lines.set(row.id + '\n' + row.hash, { line, vector: unpackVector(row.vector), cut: row.cut })
  }
  // 长短跟认模型那句的不一样，或者全是 0：坏了，当作没有
  for (const [key, { vector }] of lines) {
    if (vector.length !== probe?.length || !vector.some(Boolean)) lines.delete(key)
  }
  return { probe, languages, recheck, lines, texts, tidy: !strange && lines.size === texts }
}
