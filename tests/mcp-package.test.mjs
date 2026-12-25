// then-later-mcp（packages/mcp）：core 的 MCP 服务换个包名发。这里核两件事：
// 一、版本和 core 锁在一起（同一个 core-v* tag 一起发，依赖写死同一个版本）；
// 二、两个包都打成 tarball、离线装进临时目录后，`then-later-mcp` 能起服务、回 initialize。
// 数据一律写临时目录（--data），不碰用户目录；跑不了 npm 的环境整组跳过并写明原因。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import test from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const mcpDir = path.join(root, 'packages/mcp')
const coreDir = path.join(root, 'packages/core')
const mcpPkg = JSON.parse(fs.readFileSync(path.join(mcpDir, 'package.json'), 'utf8'))
const corePkg = JSON.parse(fs.readFileSync(path.join(coreDir, 'package.json'), 'utf8'))

const npm = (args, cwd) => spawnSync(['npm', ...args.map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a))].join(' '), { cwd, encoding: 'utf8', shell: true, timeout: 180000 })
const npmMissing = (() => {
  const r = npm(['--version'], root)
  return r.status === 0 ? false : '当前环境跑不了 npm（npm --version 退出码 ' + r.status + '），跳过打包检查'
})()
const { THEN_LATER_DATA_DIR: _drop, WHALE_DATA_DIR: _before, ...ENV } = process.env

test('版本和 core 锁在一起：包版本、依赖版本都等于 core 的版本（发版时三处一起改）', () => {
  assert.equal(mcpPkg.name, 'then-later-mcp')
  assert.equal(mcpPkg.version, corePkg.version, 'packages/mcp 的 version 要和 core 一样')
  assert.deepEqual(mcpPkg.dependencies, { 'then-later': corePkg.version }, '依赖写死同一个 core 版本，不用范围')
  assert.equal(mcpPkg.private, undefined)
  assert.equal(mcpPkg.bin['then-later-mcp'], 'bin/mcp.mjs')
  const binText = fs.readFileSync(path.join(mcpDir, 'bin/mcp.mjs'), 'utf8')
  assert.match(binText, /^#!\/usr\/bin\/env node\n/)
  assert.ok(!binText.includes(String.fromCharCode(13)), '入口文件不许有回车符：shebang 带回车在 macOS / Linux 上跑不起来（.gitattributes 钉了 LF）')
})

test('官方 MCP 目录的登记文件：名字和 mcpName 一样，版本跟着包走，不进 npm 包', () => {
  const entry = JSON.parse(fs.readFileSync(path.join(mcpDir, 'server.json'), 'utf8'))
  assert.equal(entry.name, mcpPkg.mcpName, '目录靠 mcpName 核对这个包是不是我们的')
  assert.match(entry.name, /^io\.github\.firefly1office\//)
  assert.equal(entry.version, mcpPkg.version); assert.equal(entry.packages.length, 1)
  assert.equal(entry.packages[0].identifier, mcpPkg.name); assert.equal(entry.packages[0].version, mcpPkg.version)
  assert.ok(entry.description.length <= 100, '目录里的简介最多 100 字符')
  assert.ok(!mcpPkg.files.includes('server.json'))
})

test('发布流程：core-v* tag 同时发 then-later-mcp', () => {
  const wf = fs.readFileSync(path.join(root, '.github/workflows/publish.yml'), 'utf8')
  assert.match(wf, /- name: then-later-mcp\s+dir: packages\/mcp\s+prefix: core-v/)
})

test('两个包离线装进临时目录：then-later-mcp 起得来，回 initialize，版本是 core 的', { skip: npmMissing }, (t) => {
  const tmp = tmpDir('whale-mcp-pkg-')
  t.after(() => safeRemove(tmp))
  const pack = (dir) => {
    const r = npm(['pack', '--json', '--ignore-scripts', '--pack-destination', tmp], dir)
    assert.equal(r.status, 0, r.stderr)
    return path.join(tmp, JSON.parse(r.stdout.slice(r.stdout.indexOf('[')))[0].filename)
  }
  const coreTgz = pack(coreDir)
  const mcpTgz = pack(mcpDir)

  const consumer = path.join(tmp, 'consumer')
  fs.mkdirSync(consumer)
  fs.writeFileSync(path.join(consumer, 'package.json'), '{"name":"consumer","private":true}')
  const inst = npm(['install', '--offline', '--no-audit', '--no-fund', coreTgz, mcpTgz], consumer)
  assert.equal(inst.status, 0, inst.stdout + inst.stderr)

  const installed = path.join(consumer, 'node_modules', 'then-later-mcp')
  assert.deepEqual(fs.readdirSync(installed).sort(), ['LICENSE', 'README.md', 'bin', 'package.json'])
  assert.ok(fs.readdirSync(path.join(consumer, 'node_modules', '.bin')).some((f) => f.startsWith('then-later-mcp')), '.bin 里要有 then-later-mcp')

  const data = path.join(tmp, 'data')
  const init = JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } })
  const list = JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} })
  const run = spawnSync(process.execPath, [path.join(installed, 'bin', 'mcp.mjs'), '--data', data, '--profile', 'compact'], {
    cwd: consumer, env: ENV, encoding: 'utf8', input: init + '\n' + list + '\n', timeout: 60000
  })
  assert.equal(run.status, 0, run.stderr)
  const replies = run.stdout.split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l))
  const hello = replies.find((r) => r.id === 1)
  assert.equal(hello.result.serverInfo.version, corePkg.version)
  const tools = replies.find((r) => r.id === 2).result.tools.map((x) => x.name).sort()
  assert.deepEqual(tools, ['memory_detail', 'memory_read', 'memory_recall', 'memory_revise', 'memory_write'], '参数原样交给 core：--profile compact 生效')
  assert.match(run.stderr, /then-later-mcp /)
  assert.ok(fs.existsSync(data), '数据写在 --data 指定的临时目录')
})
