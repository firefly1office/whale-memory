// 书桌的一键接入包：许可文件要在包里，跟仓库里的一字不差；包不对就不给。
import test from 'node:test'
import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import path from 'node:path'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { makeZip, packSetup, readZip, verifySetup } from '../tools/pack-desk-setup.mjs'
import { tmpDir, safeRemove } from './_safety.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const desk = path.join(root, 'packages/desk')
const tool = path.join(root, 'tools/pack-desk-setup.mjs')
const run = (...args) => spawnSync(process.execPath, [tool, ...args], { encoding: 'utf8' })
const repoText = (name) => fs.readFileSync(path.join(desk, name), 'utf8').replaceAll('\r\n', '\n')
const temp = (t) => { const dir = tmpDir('whale-pack-'); t.after(() => safeRemove(dir)); return dir }

test('接入包带着 LICENSE 和 NOTICE，跟仓库里的一字不差', (t) => {
  const out = temp(t), r = run('--out', out)
  assert.equal(r.status, 0, r.stderr)
  const { version } = JSON.parse(repoText('package.json'))
  assert.deepEqual(fs.readdirSync(out), [`whale-desk-setup-${version}.zip`])
  const bytes = fs.readFileSync(path.join(out, `whale-desk-setup-${version}.zip`))
  assert.ok(r.stdout.includes(crypto.createHash('sha256').update(bytes).digest('hex')))

  // 文件表在这里另写一份，不从脚本里拿：脚本改漏了，这里要红
  const got = new Map(readZip(bytes).map((f) => [f.name, f]))
  assert.deepEqual([...got.keys()].sort(), [
    '先看我-README.txt', 'Windows-双击运行.cmd', 'macOS-双击运行.command', 'setup.mjs', 'package.json', 'LICENSE', 'NOTICE',
  ].map((n) => 'whale-desk-setup/' + n).sort())
  const text = (n) => got.get('whale-desk-setup/' + n).data.toString('utf8')
  assert.equal(text('LICENSE'), repoText('LICENSE'))
  assert.equal(text('NOTICE'), repoText('NOTICE'))
  // 仓库里的 LICENSE 自己也得是 AGPL 第 3 版的原文，不能两边一起错
  assert.equal(crypto.createHash('sha256').update(text('LICENSE')).digest('hex'), '0d96a4ff68ad6d4b6f1f30f713b18d5184912ba8dd389f86aa7710db079abcb0')
  assert.equal(JSON.parse(text('package.json')).license, 'AGPL-3.0-only')

  // 换行和权限：批处理每行都是 CRLF，mac 的脚本一个回车符都没有，还能直接执行
  assert.doesNotMatch(text('Windows-双击运行.cmd'), /(?<!\r)\n/)
  assert.doesNotMatch(text('macOS-双击运行.command') + text('setup.mjs'), /\r/)
  assert.equal(got.get('whale-desk-setup/macOS-双击运行.command').mode, 0o100755)
})

test('同一份仓库打两遍，字节一样；已有同名的包不覆盖', (t) => {
  const { name, bytes } = packSetup(), out = temp(t), file = path.join(out, name)
  assert.ok(bytes.equals(packSetup().bytes))
  fs.writeFileSync(file, '线上那个')
  const r = run('--out', out)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /没有覆盖/)
  assert.equal(fs.readFileSync(file, 'utf8'), '线上那个')
})

test('许可文件少了、改了一个字、多出文件、权限丢了、包坏了，都核得出来', (t) => {
  const good = packSetup().bytes, files = readZip(good), dir = temp(t)
  assert.deepEqual(verifySetup(good), [])
  const isName = (n) => (f) => f.name === 'whale-desk-setup/' + n
  const edit = (n, change) => files.map((f) => isName(n)(f) ? { ...f, ...change(f) } : f)
  const cases = [
    [files.filter((f) => !isName('LICENSE')(f)), /少了 whale-desk-setup\/LICENSE/],
    [files.filter((f) => !isName('NOTICE')(f)), /少了 whale-desk-setup\/NOTICE/],
    [edit('LICENSE', (f) => ({ data: Buffer.from(f.data.toString().replace('Version 3', 'Version 2')) })), /LICENSE 跟仓库里的不一样/],
    [edit('NOTICE', (f) => ({ data: Buffer.concat([f.data, Buffer.from('\n')]) })), /NOTICE 跟仓库里的不一样/],
    [[...files, { name: 'whale-desk-setup/.env', data: Buffer.from('x'), mode: 0o644 }], /多出 whale-desk-setup\/\.env/],
    [[...files, files.find(isName('LICENSE'))], /多出 whale-desk-setup\/LICENSE/],
    [edit('macOS-双击运行.command', () => ({ mode: 0o644 })), /command 的权限是 644，应当是 755/],
  ]
  for (const [list, expected] of cases) {
    const problems = verifySetup(makeZip(list))
    assert.equal(problems.length, 1, String(expected))
    assert.match(problems[0], expected)
  }
  // 内容坏了但目录还在：校验和要拦住
  const broken = Buffer.from(good)
  broken[good.indexOf('GNU AFFERO')] ^= 1
  assert.match(verifySetup(broken).join(), /解不开.*LICENSE 的校验和不对/)
  assert.match(verifySetup(good.subarray(0, 5000)).join(), /解不开/)

  const file = path.join(dir, 'old.zip')
  fs.writeFileSync(file, makeZip(cases[0][0]))
  const r = run('--check', file)
  assert.equal(r.status, 1)
  assert.match(r.stderr, /少了 whale-desk-setup\/LICENSE/)
  assert.ok(fs.existsSync(file), '只核的时候不删别人的文件')
  assert.equal(run('--out').status, 2)
})

test('仓库里少了许可文件，打不出包', (t) => {
  const copy = path.join(temp(t), 'desk')
  copyTree(desk, copy, (f) => !/node_modules|electron|examples/.test(path.relative(desk, f)))
  assert.ok(packSetup(copy).bytes.equals(packSetup().bytes))
  fs.rmSync(path.join(copy, 'NOTICE'))
  assert.throws(() => packSetup(copy), /ENOENT.*NOTICE/)
})

test('别的工具压缩过的包也能核', () => {
  // 把每一项改成 deflate，像 Python、资源管理器打出来的那样
  const files = readZip(packSetup().bytes)
  const parts = [], index = []; let at = 0
  for (const f of files) {
    const plain = makeZip([f]), dir = plain.readUInt32LE(plain.length - 6), n = Buffer.from(f.name), z = zlib.deflateRawSync(f.data)
    const local = Buffer.from(plain.subarray(0, 30)), central = Buffer.from(plain.subarray(dir, dir + 46))
    local.writeUInt16LE(8, 8); local.writeUInt32LE(z.length, 18)
    central.writeUInt16LE(8, 10); central.writeUInt32LE(z.length, 20); central.writeUInt32LE(at, 42)
    parts.push(local, n, z); index.push(central, n); at += 30 + n.length + z.length
  }
  const dir = Buffer.concat(index), end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10); end.writeUInt32LE(dir.length, 12); end.writeUInt32LE(at, 16)
  assert.deepEqual(verifySetup(Buffer.concat([...parts, dir, end])), [])
})

test('系统自带的解压工具解得开，中文文件名没乱', (t) => {
  const dir = temp(t), { name, bytes } = packSetup(), zip = path.join(dir, name), to = path.join(dir, 'out')
  fs.writeFileSync(zip, bytes); fs.mkdirSync(to)
  // Windows 上不用 tar.exe：英文系统里它认不得中文名。.NET 是系统自带的，跟系统语言无关
  const [cmd, args] = process.platform === 'win32'
    ? [path.join(process.env.SystemRoot || 'C:/Windows', 'System32/WindowsPowerShell/v1.0/powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command',
      "[void][Reflection.Assembly]::LoadWithPartialName('System.IO.Compression.FileSystem'); [IO.Compression.ZipFile]::ExtractToDirectory($env:PACK_ZIP, $env:PACK_TO)"]]
    : ['unzip', ['-q', zip, '-d', to]]
  const r = spawnSync(cmd, args, { encoding: 'utf8', env: { ...process.env, PACK_ZIP: zip, PACK_TO: to } })
  if (r.error?.code === 'ENOENT') return t.skip(`这台机器没有 ${path.basename(cmd)}`)
  assert.equal(r.status, 0, r.stderr)
  const at = path.join(to, 'whale-desk-setup')
  assert.deepEqual(fs.readdirSync(at).sort(), readZip(bytes).map((f) => path.basename(f.name)).sort())
  for (const f of readZip(bytes)) assert.ok(fs.readFileSync(path.join(to, f.name)).equals(f.data), f.name)
  if (process.platform !== 'win32') assert.equal(fs.statSync(path.join(at, 'macOS-双击运行.command')).mode & 0o777, 0o755)
})

test('先看我和中英说明都写了许可是什么、源码在哪', () => {
  const source = 'https://github.com/firefly1office/whale-memory/tree/main/packages/desk'
  const [zh, en] = repoText('setup/先看我-README.txt').split('whale-desk MCP · one-click setup')
  for (const [where, doc, label] of [
    ['先看我·中文', zh, /许可：AGPL-3\.0-only.*LICENSE.*NOTICE/], ['先看我·英文', en, /License: AGPL-3\.0-only.*LICENSE.*NOTICE/],
    ['README.md', repoText('README.md'), /采用 \[AGPL-3\.0-only\]\(LICENSE\)/], ['README.en.md', repoText('README.en.md'), /Licensed under \[AGPL-3\.0-only\]\(LICENSE\)/],
  ]) {
    assert.match(doc, label, where)
    assert.ok(doc.includes(source), where)
  }
  for (const file of ['mcp-zh.md', 'mcp.md']) assert.match(repoText(file), /\[AGPL-3\.0-only\]\(LICENSE\)/, file)
})
