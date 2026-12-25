// 按意思找的几份测试共用：假的向量服务，和看 vectors.jsonl 的小工具。
import fs from 'node:fs'
import path from 'node:path'

// 相邻两个字的哈希往几十维里撒：意思不准，够核存取。
// sent 是它收到过的每一段字；down 为 true 就是服务不通；refuse(字) 为真的那段算不出，跟它同一批的也一起报错。
export function fakeEmbed({ salt = '', dim = 64, refuse = () => false } = {}) {
  const embed = async (texts) => {
    if (embed.down) throw Error('connection refused')
    embed.sent.push(...texts)
    if (texts.some(refuse)) throw Error('input is too large')
    return texts.map((text) => {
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
  return Object.assign(embed, { sent: [], down: false })
}

export const vectorsFile = (dir) => path.join(dir, 'vectors.jsonl')

// vectors.jsonl 里的每一行，解析不了的是 null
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
