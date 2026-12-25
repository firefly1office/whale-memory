#!/usr/bin/env node
// 打书桌的一键接入包 whale-desk-setup-<版本>.zip。写到盘上以后再读回来，解开逐个文件核一遍。
//
//   node tools/pack-desk-setup.mjs --out <目录>     打包并核对；目录里已有同名的包就停下，不覆盖
//   node tools/pack-desk-setup.mjs --check <zip>    只核一个已有的包，比如从发布页下载回来的
//
// 核三样：该有的文件一个不少、一个不多；内容跟仓库里的一字不差（LICENSE、NOTICE 在内）；脚本的执行权限还在。
// 有一处不对就退出 1，刚打出来的包也删掉，免得被当成好的发出去。
//
// 不联网，不发布。
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import zlib from 'node:zlib'
import { fileURLToPath } from 'node:url'
import { isMainModule } from './lib/is-main.mjs'

const DESK = fileURLToPath(new URL('../packages/desk/', import.meta.url))
const TOP = 'whale-desk-setup/'
const LICENSE_FILES = ['LICENSE', 'NOTICE']

// 换行写死，跟检出时的设置无关：批处理要 CRLF，mac 的脚本要 LF，说明给记事本看用 CRLF。
const FILES = [
  { name: '先看我-README.txt', from: 'setup/先看我-README.txt', eol: '\r\n', mode: 0o644 },
  { name: 'Windows-双击运行.cmd', from: 'setup/Windows-双击运行.cmd', eol: '\r\n', mode: 0o644 },
  { name: 'macOS-双击运行.command', from: 'setup/macOS-双击运行.command', eol: '\n', mode: 0o755 },
  { name: 'setup.mjs', from: 'setup/setup.mjs', eol: '\n', mode: 0o755 },
  { name: 'package.json', from: 'package.json', eol: '\n', mode: 0o644 },   // setup.mjs 从它读版本号
  ...LICENSE_FILES.map((name) => ({ name, from: name, eol: '\n', mode: 0o644 })),
]

const contents = (desk) => FILES.map(({ name, from, eol, mode }) => (
  { name: TOP + name, mode, data: Buffer.from(fs.readFileSync(path.join(desk, from), 'utf8').replace(/\r?\n/g, eol)) }
))

/** 按仓库里的文件打包。返回 { name, bytes }，不写盘。 */
export function packSetup(desk = DESK) {
  const { version } = JSON.parse(fs.readFileSync(path.join(desk, 'package.json'), 'utf8'))
  // 包里的文件日期用变更记录里这个版本的日期，不用当前时间：同一份仓库在哪台机器打都是同样的字节，谁都能重打一遍对 sha256
  const log = fs.readFileSync(path.join(desk, 'CHANGELOG.md'), 'utf8')
  const day = log.split(/\r?\n/).find((l) => l.startsWith(`## [${version}] - `))?.match(/\d{4}-\d{2}-\d{2}$/)?.[0] ?? '1980-01-01'
  return { name: `whale-desk-setup-${version}.zip`, bytes: makeZip(contents(desk), day) }
}

/** 解开核一遍，返回不对的地方；空数组就是都对。 */
export function verifySetup(bytes, desk = DESK) {
  let got
  try { got = readZip(bytes) } catch (e) { return [`解不开：${e.message}`] }
  const problems = [], want = contents(desk), names = got.map((f) => f.name)
  // 许可文件单独点名：上面的文件表改漏了，这里还拦得住
  for (const name of new Set([...want.map((f) => f.name), ...LICENSE_FILES.map((n) => TOP + n)])) if (!names.includes(name)) problems.push(`少了 ${name}`)
  for (const [i, name] of names.entries()) if (!want.some((f) => f.name === name) || names.indexOf(name) !== i) problems.push(`多出 ${name}`)
  for (const w of want) {
    const f = got.find((g) => g.name === w.name)
    if (!f) continue
    if (!f.data.equals(w.data)) problems.push(`${w.name} 跟仓库里的不一样`)
    if ((f.mode & 0o777) !== w.mode) problems.push(`${w.name} 的权限是 ${(f.mode & 0o777).toString(8)}，应当是 ${w.mode.toString(8)}`)
  }
  return problems
}

// ---------- zip ----------
// 只存不压：总共不到一百 KB，换来每台机器打出的字节都一样（zlib 换个版本，压出来就不同）。

const CRC = Array.from({ length: 256 }, (_, n) => { for (let i = 0; i < 8; i++) n = n & 1 ? (n >>> 1) ^ 0xedb88320 : n >>> 1; return n >>> 0 })
const crc32 = (b) => { let c = 0xffffffff; for (const x of b) c = CRC[(c ^ x) & 0xff] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0 }
const le = (...pairs) => Buffer.concat(pairs.map(([size, value]) => { const b = Buffer.alloc(size); b.writeUIntLE(value, 0, size); return b }))

export function makeZip(files, day = '1980-01-01') {
  const [y, m, d] = day.split('-').map(Number)
  const body = [], index = []; let at = 0
  for (const { name, data, mode } of files) {
    const n = Buffer.from(name)
    // 解压要的版本 2.0；0x800 表示文件名是 UTF-8；0 表示不压缩；时间 0 点
    const common = le([2, 20], [2, 0x800], [2, 0], [2, 0], [2, ((y - 1980) << 9) | (m << 5) | d], [4, crc32(data)], [4, data.length], [4, data.length], [2, n.length], [2, 0])
    const local = Buffer.concat([le([4, 0x04034b50]), common, n, data])
    // 0x0314：按 Unix 的规矩记权限，解压工具才认执行位
    index.push(le([4, 0x02014b50], [2, 0x0314]), common, le([2, 0], [2, 0], [2, 0], [4, (0o100000 | mode) * 0x10000], [4, at]), n)
    body.push(local); at += local.length
  }
  const dir = Buffer.concat(index)
  return Buffer.concat([...body, dir, le([4, 0x06054b50], [2, 0], [2, 0], [2, files.length], [2, files.length], [4, dir.length], [4, at], [2, 0])])
}

/** 从目录区逐个读出来，校验和、长度对不上就抛。压缩过的也认，好核别的工具打的包。 */
export function readZip(b) {
  const end = b.lastIndexOf(Buffer.from([0x50, 0x4b, 5, 6]))
  if (end < 0) throw new Error('找不到 zip 的目录，文件不完整')
  const files = []
  for (let i = 0, p = b.readUInt32LE(end + 16); i < b.readUInt16LE(end + 10); i++) {
    if (b.readUInt32LE(p) !== 0x02014b50) throw new Error('zip 的目录坏了')
    const nameEnd = p + 46 + b.readUInt16LE(p + 28), name = b.toString('utf8', p + 46, nameEnd)
    const method = b.readUInt16LE(p + 10), at = b.readUInt32LE(p + 42)
    if (b.readUInt32LE(at) !== 0x04034b50 || ![0, 8].includes(method)) throw new Error(`${name} 读不出来`)
    const start = at + 30 + b.readUInt16LE(at + 26) + b.readUInt16LE(at + 28), raw = b.subarray(start, start + b.readUInt32LE(p + 20))
    const data = method === 8 ? zlib.inflateRawSync(raw) : raw
    if (data.length !== b.readUInt32LE(p + 24) || crc32(data) !== b.readUInt32LE(p + 16)) throw new Error(`${name} 的校验和不对`)
    files.push({ name, data, mode: b.readUInt32LE(p + 38) >>> 16 })
    p = nameEnd + b.readUInt16LE(p + 30) + b.readUInt16LE(p + 32)
  }
  return files
}

function main([flag, target, ...rest]) {
  if (!['--out', '--check'].includes(flag) || !target || rest.length) {
    console.error('用法：node tools/pack-desk-setup.mjs --out <目录>\n      node tools/pack-desk-setup.mjs --check <zip 文件>')
    return 2
  }
  let file = target
  if (flag === '--out') {
    const { name, bytes } = packSetup()
    fs.mkdirSync(target, { recursive: true })
    file = path.join(target, name)
    try { fs.writeFileSync(file, bytes, { flag: 'wx' }) } catch (e) {
      if (e.code !== 'EEXIST') throw e
      console.error(`已经有 ${file} 了，没有覆盖。换个目录，或者自己先把它挪走。`)
      return 1
    }
  }
  const bytes = fs.readFileSync(file), problems = verifySetup(bytes)
  if (problems.length) {
    console.error(`${path.basename(file)} 不对：\n` + problems.map((p) => `  - ${p}`).join('\n'))
    if (flag === '--out') { fs.rmSync(file); console.error('这个包已经删掉。') }
    return 1
  }
  for (const { name, data } of readZip(bytes)) console.log(`${String(data.length).padStart(7)}  ${name}`)
  console.log(`解开核过，跟仓库里的一字不差（LICENSE、NOTICE 在内）。\n${path.basename(file)}  ${bytes.length} 字节\nsha256 ${crypto.createHash('sha256').update(bytes).digest('hex')}`)
  return 0
}

if (isMainModule(import.meta.url)) process.exitCode = main(process.argv.slice(2))
