// 来路：一行字算不算数，看的是它是不是在她的拍里写下的——不看这一行自己怎么说。
//
// 条件（第一人称只有她能写；开关、在意、规矩只有她能定）：这些话光写在注释里没用，得在**读的时候**守住。
// 所以各本账算「现在是什么状态」之前，先过这里：
//   - 一行的 id 和指纹列在某一拍的清单里（此刻链的 wrote）→ 算数；
//   - 不在清单里，但属于「本来就由外面经接口写」的那几类（宿主回报送达、世界判了一个预期、越权留痕、
//     别人对她的描述……见 OUTSIDE）→ 算数，它们各有各的通路回到她面前；
//   - 其余的一概不算数：拍外直接写进来的「我是…」、拍外拨的开关、塞进来的在意和规矩、冒她名的行（forged）、
//     清单里有但内容被改过的行（altered）。它们不影响任何状态，不会被当成她的话摆给她，
//     只会作为「有人动过」如实摆到她眼前一次，并留在文件里作证。
//   - 清单里有、文件里却找不到的行（missing）也报出来。
//
// 代码挡不住宿主造一个假的「想者」替她在拍里写字（那一拍会照常进清单）。这件事不在任何机制的覆盖范围内，
// 文档里写在「不可数」那一档。
import fs from 'node:fs'
import path from 'node:path'
import * as moments from './moments.js'
import { rows, rowSha, currentBeat } from './log.js'

// 每本账里，允许在拍外经接口写的行
const OUTSIDE = new Map([
  ['self-model.jsonl', (r) => r.t === 'told' && r.via === 'host'],
  ['outbox.jsonl', (r) => r.t === 'report' && r.via === 'host'],
  ['expectations.jsonl', (r) => r.t === 'resolve' && r.via === 'world'],
  ['switches.jsonl', (r) => (r.t === 'override' || r.t === 'knock') && r.via === 'host'],
  ['residue.jsonl', (r) => r.t === 'pair' && r.via === 'host'],
  // 安静的时候（那一拍没有发生）照她的规矩搁下或挡掉的话：还要对得上她的一条规矩，attention.js 里另验
  ['held.jsonl', (r) => (r.t === 'held' || r.t === 'refused') && r.via === 'quiet']
])
/** 给扩展用：再登记一类「拍外经接口写」的行。 */
export function allowOutside(file, test) { OUTSIDE.set(file, test) }
/** 不归这里管的文件（此刻链自己有哈希链；流水和链头是临时的）。 */
export const UNTRACKED = Object.freeze([moments.FILE, moments.JOURNAL, moments.HEAD])

let cache = { key: '', index: new Map() }
/** 清单：文件 → (行 id → 指纹)。来自整条此刻链，加上正在进行的这一拍。 */
export function manifest(dir) {
  let key = path.resolve(String(dir)) + '|0'
  try { const st = fs.statSync(path.join(dir, moments.FILE)); key = path.resolve(String(dir)) + '|' + st.size + '|' + st.mtimeMs } catch { }
  if (cache.key !== key) {
    const index = new Map()
    for (const m of moments.all(dir)) for (const [file, list] of Object.entries(m.wrote || {})) {
      if (!index.has(file)) index.set(file, new Map())
      for (const [id, fingerprint] of list) index.get(file).set(id, fingerprint)
    }
    cache = { key, index }
  }
  const live = currentBeat()
  if (!live || path.resolve(String(live.dir)) !== path.resolve(String(dir))) return cache.index
  const merged = new Map([...cache.index].map(([file, m]) => [file, new Map(m)]))
  for (const [file, list] of Object.entries(live.wrote)) {
    if (!merged.has(file)) merged.set(file, new Map())
    for (const [id, fingerprint] of list) merged.get(file).set(id, fingerprint)
  }
  return merged
}

/** 把一本账里的行分开：算数的（counted）、不算数的（foreign，带原因）、清单里有却不见了的（missing）。 */
export function sort(dir, file) {
  const listed = manifest(dir).get(file) || new Map()
  const allow = OUTSIDE.get(file)
  const counted = []
  const foreign = []
  const seen = new Set()
  for (const row of rows(dir, file)) {
    const id = typeof row.id === 'string' ? row.id : ''
    if (id && seen.has(id)) { foreign.push({ row, why: 'duplicate' }); continue }
    if (id) seen.add(id)
    const want = id ? listed.get(id) : undefined
    if (want !== undefined) {
      if (want === rowSha(row)) counted.push(row); else foreign.push({ row, why: 'altered' })
    } else if (allow && allow(row)) counted.push(row)
    else foreign.push({ row, why: row.via === 'beat' || row.via === 'system' ? 'forged' : 'unlisted' })
  }
  const missing = [...listed.keys()].filter((id) => !seen.has(id))
  return { counted, foreign, missing }
}

/** 一本账里算数的行（按写下的顺序）。各模块算状态只用它。 */
export const counted = (dir, file) => sort(dir, file).counted

/** 心目录里现有的各本账（*.jsonl，除了此刻链和流水）。 */
export function ledgers(dir) {
  let names = []
  try { names = fs.readdirSync(dir) } catch (error) { if (error.code !== 'ENOENT') throw error }
  return names.filter((f) => f.endsWith('.jsonl') && !UNTRACKED.includes(f)).sort()
}

/** 整颗心里所有不算数的行与不见了的行（给镜子和 look: 'foreign' 用）。只给结构：文件、id、类型、原因。 */
export function strays(dir) {
  const out = []
  for (const file of ledgers(dir)) {
    const s = sort(dir, file)
    for (const f of s.foreign) out.push({ file, id: f.row.id || null, t: f.row.t || null, why: f.why })
    for (const id of s.missing) out.push({ file, id, t: null, why: 'missing' })
  }
  return out
}
