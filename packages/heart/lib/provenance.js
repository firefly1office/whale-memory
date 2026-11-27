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
  ['deeds.jsonl', (r) => r.t === 'report' && r.via === 'host'],
  // 安静的时候（那一拍没有发生）照她的规矩搁下或挡掉的话：还要对得上她的一条规矩，attention.js 里另验
  ['held.jsonl', (r) => (r.t === 'held' || r.t === 'refused') && r.via === 'quiet']
])
/** 给扩展用：再登记一类「拍外经接口写」的行。 */
export function allowOutside(file, test) { OUTSIDE.set(file, test) }
/** 不归这里管的文件（此刻链自己有哈希链；流水和链头是临时的）。 */
export const UNTRACKED = Object.freeze([moments.FILE, moments.JOURNAL, moments.HEAD])

// 清单照着此刻链增量地建。此刻链只往后加，而同一行字读出来就是同一个对象（log.js 的行缓存），
// 所以「前面那些此刻还是不是原来那些」直接比对象就知道：是，只把新来的几拍加进去；不是（链被动过），整张重建。
let cache = { dir: '', stat: '', rows: [], index: new Map() }
function indexOf(dir) {
  const key = path.resolve(String(dir))
  let stat = '0'
  try { const st = fs.statSync(path.join(dir, moments.FILE)); stat = st.size + '|' + st.mtimeMs } catch { }
  if (cache.dir === key && cache.stat === stat) return cache.index
  const list = moments.all(dir)
  const same = cache.dir === key && cache.rows.length <= list.length && cache.rows.every((row, i) => row === list[i])
  const index = same ? cache.index : new Map()
  const put = (file, id, value) => { if (!index.has(file)) index.set(file, new Map()); index.get(file).set(id, value) }
  for (let i = same ? cache.rows.length : 0; i < list.length; i += 1) {
    for (const [file, entries] of Object.entries(list[i].wrote || {})) for (const [id, fingerprint] of entries) put(file, id, fingerprint)
    // 自传那一侧：这一拍到达时发现的、两拍之间从别处写进去的行（只有记号）
    for (const [file, ids] of Object.entries(list[i].outside || {})) for (const id of ids) put('outside:' + file, id, '')
  }
  cache = { dir: key, stat, rows: list, index }
  return index
}
// 正在进行的这一拍写下的行也算：叠一层，不复制整张清单
function layered(base, extra) {
  if (!extra || !extra.length) return base
  const top = new Map(extra)
  if (!base) return top
  return { get: (id) => (top.has(id) ? top.get(id) : base.get(id)), has: (id) => top.has(id) || base.has(id), keys: function * () { yield * base.keys(); for (const id of top.keys()) if (!base.has(id)) yield id } }
}
/**
 * 清单：文件 → (行 id → 指纹)。来自整条此刻链，加上正在进行的这一拍。
 * 心自己的账用文件名作键；自传那一侧另有两种键：'memory:<文件>'（在拍里写进自传的行，没有指纹）、
 * 'outside:<文件>'（两拍之间从别处写进自传、被某一拍到达时记下的行）。
 */
export function manifest(dir) {
  const base = indexOf(dir)
  const live = currentBeat()
  if (!live || path.resolve(String(live.dir)) !== path.resolve(String(dir))) return base
  return { get: (file) => layered(base.get(file), live.wrote[file]) }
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

/**
 * 整颗心里所有不算数的行与不见了的行，连同原文。**只给她自己翻的时候用**（look: 'foreign'）：
 * 以她的名义写下的字，她有权看到写的是什么。镜子不用这个（镜子不取任何一行的正文，见 strays）。
 */
export function strayRows(dir) {
  const out = []
  for (const file of ledgers(dir)) {
    const s = sort(dir, file)
    for (const f of s.foreign) out.push({ file, why: f.why, row: f.row })
    for (const id of s.missing) out.push({ file, why: 'missing', row: { id } })
  }
  return out
}

/** 同上，但只给结构：文件、id、类型、原因（给镜子用）。 */
export function strays(dir) {
  return strayRows(dir).map((s) => ({ file: s.file, id: s.row.id || null, t: s.row.t || null, why: s.why }))
}
