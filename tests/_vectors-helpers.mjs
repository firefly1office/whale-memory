// 按意思找的几份测试共用：假的向量服务，和看 meaning-vectors.v1.jsonl 的小工具。
import fs from 'node:fs'
import path from 'node:path'
import { QUIZ } from '../packages/core/lib/embed-quiz.js'

// 头一回用一个模型，库会拿四十句短话考它（embed-quiz.js）。假模型这样答：认得的那种话，一对两句给同一个方向；
// 不认得的错开一对，一次都中不了。不是考题的给 null。
const EXAM = new Map(Object.entries(QUIZ).flatMap(([language, pairs]) => pairs.flatMap(([a, b], i) => [[a, { language, right: i, wrong: i }], [b, { language, right: i, wrong: i + 1 }]])))
export const isQuiz = (text) => EXAM.has(text)
export function answerQuiz(text, { knows = ['zh', 'en'], dim = 64 } = {}) {
  if (!isQuiz(text)) return null
  const { language, right, wrong } = EXAM.get(text)
  const angle = 0.6 * (knows.includes(language) ? right : wrong)
  return [Math.cos(angle), Math.sin(angle), ...new Array(dim - 2).fill(0)]
}

// 相邻两个字的哈希往几十维里撒：意思不准，够核存取。
// sent 是它收到过的每一段字，考题不算，考题收到几句记在 quizzed；knows 是它认得哪几种话；
// down 为 true 就是服务不通；refuse(字) 为真的那段算不出，跟它同一批的也一起报错。
export function fakeEmbed({ salt = '', dim = 64, knows, refuse = () => false } = {}) {
  const embed = async (texts) => {
    if (embed.down) throw Error('connection refused')
    embed.sent.push(...texts.filter((text) => !isQuiz(text)))
    embed.quizzed += texts.filter(isQuiz).length
    if (texts.some(refuse)) throw Error('input is too large')
    return texts.map((text) => {
      const answer = answerQuiz(text, { knows, dim })
      if (answer) return answer
      const vector = new Array(dim).fill(0.001)
      const chars = [...text]
      chars.forEach((char, i) => {
        let hash = 2166136261
        for (const c of salt + char + (chars[i + 1] ?? '')) hash = Math.imul(hash ^ c.codePointAt(0), 16777619) >>> 0
        vector[hash % dim] += (hash >>> 8) % 2 ? 1 : -1
      })
      return vector
    })
  }
  return Object.assign(embed, { sent: [], quizzed: 0, down: false })
}

export const vectorsFile = (dir) => path.join(dir, 'meaning-vectors.v1.jsonl')

// meaning-vectors.v1.jsonl 里的每一行，解析不了的是 null
export function vectorLines(dir) {
  if (!fs.existsSync(vectorsFile(dir))) return []
  return fs.readFileSync(vectorsFile(dir), 'utf8').split('\n').filter(Boolean)
    .map((line) => { try { return JSON.parse(line) } catch { return null } })
}
export const linesOf = (dir, id) => vectorLines(dir).filter((row) => row?.id === id)

// 整个目录按字节找一段，返回含有它的文件名
export function filesWith(dir, text) {
  const needle = Buffer.from(text, 'utf8')
  return fs.readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && fs.readFileSync(path.join(e.parentPath || e.path, e.name)).includes(needle))
    .map((e) => e.name)
}
