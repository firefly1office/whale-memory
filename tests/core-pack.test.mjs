// then-later 的 npm 包真的带上了统一入口、记忆 CLI 和运维工具，而且解包后不靠仓库其余部分就能跑。
//
// 在仓库里打包加 --ignore-scripts，避免往工作区写文件。要跑 prepack 的测试用临时副本。
// 解包用下面几十行的 tar 读取（零依赖，不靠系统 tar），数据也只在临时目录里造。
// 跑不了 npm 的环境（没装 npm）整组跳过并写明原因。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import path from 'node:path'
import test from 'node:test'
import zlib from 'node:zlib'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { safeRemove, tmpDir } from './_safety.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const pkgDir = path.join(root, 'packages/core')
const pkgJson = JSON.parse(fs.readFileSync(path.join(pkgDir, 'package.json'), 'utf8'))

// Windows 上 npm 是 npm.cmd，得走 shell；拼成一条命令（带空格的参数加引号），免得 Node 对「shell + 参数数组」报弃用警告
const npm = (args, cwd) => spawnSync(['npm', ...args.map((a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a))].join(' '), { cwd, encoding: 'utf8', shell: true, timeout: 180000 })
const npmMissing = (() => {
  const r = npm(['--version'], root)
  return r.status === 0 ? false : '当前环境跑不了 npm（npm --version 退出码 ' + r.status + '），跳过打包检查'
})()

const { THEN_LATER_DATA_DIR: _drop, WHALE_DATA_DIR: _before, ...baseEnv } = process.env
const ENV = { ...baseEnv, THEN_LATER_LANG: 'zh' }

const MUST_SHIP = [
  'bin/cli.mjs',
  'bin/memory-cli.mjs',
  'bin/mcp.mjs',
  'lib/ops/doctor.js', 'lib/ops/doctor.d.ts',
  'lib/ops/backup.js', 'lib/ops/backup.d.ts',
  'lib/ops/restore-check.js', 'lib/ops/restore-check.d.ts',
  'lib/ops/resign-storage.js', 'lib/ops/resign-storage.d.ts',
  'lib/ops/inventory.js', 'lib/ops/inventory.d.ts',
  'examples/my-ai.mjs', 'examples/my-ai.en.mjs', 'examples/my-ai.test.mjs'
]

function packJson(args) {
  const r = npm(['pack', '--json', '--ignore-scripts', ...args], pkgDir)
  assert.equal(r.status, 0, r.stderr)
  // npm 偶尔在 JSON 前面打一行提示；从第一个 [ 开始解析
  const out = r.stdout.slice(r.stdout.indexOf('['))
  return JSON.parse(out)[0]
}

// 读 npm pack 出的 .tgz：ustar 头 + pax 长路径；只认普通文件和目录，越界路径直接报错
function untar(tgz, dest) {
  const buf = zlib.gunzipSync(fs.readFileSync(tgz))
  const base = path.resolve(dest)
  let off = 0
  let paxPath = null
  while (off + 512 <= buf.length) {
    const h = buf.subarray(off, off + 512)
    if (h.every((b) => b === 0)) break
    const field = (start, len) => h.subarray(start, start + len).toString('utf8').split('\0')[0]
    const size = parseInt(field(124, 12).trim() || '0', 8)
    const type = String.fromCharCode(h[156] || 48)
    const prefix = field(345, 155)
    let name = prefix ? prefix + '/' + field(0, 100) : field(0, 100)
    const body = buf.subarray(off + 512, off + 512 + size)
    off += 512 + Math.ceil(size / 512) * 512
    if (type === 'x') { const m = /\d+ path=([^\n]*)\n/.exec(body.toString('utf8')); paxPath = m ? m[1] : null; continue }
    if (type === 'g') continue
    if (paxPath) { name = paxPath; paxPath = null }
    const target = path.resolve(base, name)
    if (!target.startsWith(base + path.sep)) throw new Error('tar 条目越界：' + name)
    if (type === '5') { fs.mkdirSync(target, { recursive: true }); continue }
    if (type !== '0') continue
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, body)
  }
}

test('从空目录打包：README 能打开中英文教程，教程互通，其余链接标明需联网', { skip: npmMissing }, (t) => {
  const tmp = tmpDir('tutorial-pack-')
  t.after(() => safeRemove(tmp))
  const guides = ['docs/tutorial.md', 'docs/en/tutorial.md']
  const core = path.join(tmp, 'packages/core')
  for (const file of [...guides, 'docs/contract-v1-zh.md', 'schemas/record.v1.json',
    'packages/core/package.json', 'packages/core/README.md', 'packages/core/prepack.mjs']) {
    fs.mkdirSync(path.dirname(path.join(tmp, file)), { recursive: true })
    fs.copyFileSync(path.join(root, file), path.join(tmp, file))
  }
  const result = npm(['pack', '--offline', '--ignore-scripts=false', '--pack-destination', tmp], core)
  assert.equal(result.status, 0, result.stderr)
  untar(path.join(tmp, `then-later-${pkgJson.version}.tgz`), tmp)
  const pkg = path.join(tmp, 'package')
  const readme = fs.readFileSync(path.join(pkg, 'README.md'), 'utf8')
  for (const guide of guides) {
    const file = path.join(pkg, guide)
    assert.ok(fs.existsSync(file), '包里缺：' + guide)
    assert.ok(readme.includes(`](./${guide})`), 'README 没指到：' + guide)
    const text = fs.readFileSync(file, 'utf8')
    assert.equal(text, fs.readFileSync(path.join(root, guide), 'utf8'))
    const local = []
    for (const [, target] of text.matchAll(/\]\(([^)]+)\)/g)) {
      if (target.startsWith('https://')) continue
      local.push(path.posix.join(path.posix.dirname(guide), target))
    }
    assert.deepEqual(local, guides.filter((other) => other !== guide))
    assert.match(text, guide.includes('/en/') ? /internet connection/i : /需联网/)
  }
})

test('npm pack --dry-run：列出的文件含统一入口、记忆 CLI 与四个运维工具；bin 与 exports 指向的文件都在包里', { skip: npmMissing }, () => {
  const info = packJson(['--dry-run'])
  const files = new Set(info.files.map((f) => f.path.replace(/\\/g, '/')))
  for (const f of MUST_SHIP) assert.ok(files.has(f), '包里缺：' + f)

  assert.equal(pkgJson.bin['then-later'], 'bin/cli.mjs')
  assert.equal(pkgJson.bin['then-later-demo'], 'bin/demo.mjs')
  assert.equal(pkgJson.bin['then-later-mcp'], 'bin/mcp.mjs')
  // bin 不带 ./ 前缀：带了 npm publish 会报"invalid and removed"（实际没删，但提示误导人）
  for (const [k, v] of Object.entries(pkgJson.bin)) assert.ok(!v.startsWith('./'), `bin[${k}] 别写 ./ 前缀：${v}`)
  const targets = [...Object.values(pkgJson.bin)]
  for (const v of Object.values(pkgJson.exports)) {
    if (typeof v === 'string') targets.push(v)
    else targets.push(...Object.values(v))
  }
  for (const t of targets) assert.ok(files.has(t.replace(/^\.\//, '')), 'package.json 指向的文件没进包：' + t)
  for (const sub of ['./ops/doctor', './ops/backup', './ops/restore-check', './ops/resign-storage']) {
    assert.ok(pkgJson.exports[sub] && pkgJson.exports[sub].types && pkgJson.exports[sub].default, 'exports 缺 ' + sub)
  }
  // 统一入口要带 shebang，npm 才能把它链成命令
  assert.match(fs.readFileSync(path.join(pkgDir, 'bin/cli.mjs'), 'utf8'), /^#!\/usr\/bin\/env node\r?\n/)
})

test('解包后的包目录：不靠仓库其余部分，then-later doctor 与 write / read 都能跑通', { skip: npmMissing }, (t) => {
  const tmp = tmpDir('whale-core-pack-')
  t.after(() => safeRemove(tmp))
  const info = packJson(['--pack-destination', tmp])
  const tgz = path.join(tmp, info.filename)
  assert.ok(fs.existsSync(tgz), 'tarball 应当在临时目录里：' + tgz)
  assert.ok(!fs.existsSync(path.join(pkgDir, info.filename)), 'tarball 不能留在仓库里')

  const unpacked = path.join(tmp, 'unpacked')
  untar(tgz, unpacked)
  const pkg = path.join(unpacked, 'package')
  for (const f of MUST_SHIP) assert.ok(fs.existsSync(path.join(pkg, f)), '解包后缺：' + f)

  // 包里每个相对 import 都要落在包目录里、而且文件存在（防止还有 ../../packages/... 这种指回仓库的路径）
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)])
  for (const file of walk(pkg).filter((f) => /\.(m?js)$/.test(f))) {
    const src = fs.readFileSync(file, 'utf8')
    for (const m of src.matchAll(/(?:from\s+|import\s*\(\s*|import\s+)'(\.{1,2}\/[^']+)'/g)) {
      const target = path.resolve(path.dirname(file), m[1])
      assert.ok(target.startsWith(pkg + path.sep), path.relative(pkg, file) + ' 引到包外：' + m[1])
      // bin/serve.mjs 由别处提供，没有时统一入口会说明并退出码 2
      if (!m[1].endsWith('serve.mjs')) assert.ok(fs.existsSync(target), path.relative(pkg, file) + ' 引的文件不在包里：' + m[1])
    }
  }

  const bin = path.join(pkg, 'bin', 'cli.mjs')
  const data = path.join(tmp, 'data')
  fs.mkdirSync(data)
  const wm = (args) => spawnSync(process.execPath, [bin, ...args], { cwd: tmp, env: ENV, encoding: 'utf8', timeout: 60000 })

  const version = wm(['--version'])
  assert.equal(version.status, 0, version.stderr)
  assert.equal(version.stdout.trim(), pkgJson.version)

  const w = wm(['write', '--data', data, '--text', '从解包的包里写下的一条', '--feeling', '闷'])
  assert.equal(w.status, 0, w.stderr)
  const { id } = JSON.parse(w.stdout)
  const r = wm(['read', '--data', data, '--id', id])
  assert.equal(r.status, 0, r.stderr)
  const item = JSON.parse(r.stdout).items[0]
  assert.equal(item.text, '从解包的包里写下的一条')
  assert.deepEqual(item.feeling, ['闷'])

  const doc = wm(['doctor', path.join(data, 'plugin-data', 'biomimetic-memory'), '--json'])
  assert.equal(doc.status, 0, doc.stdout + doc.stderr)
  const report = JSON.parse(doc.stdout)
  assert.equal(report.ok, true)
  assert.equal(report.checks.length, 8)

  const self = wm(['selftest', '--data', data])
  assert.equal(self.status, 0, self.stderr)
  assert.equal(JSON.parse(self.stdout).ok, true)

  // 装进 node_modules 后按包名引子路径：exports 里登记的每一条都要真能 import（./serve 是起服务的脚本，不 import）
  const consumer = path.join(tmp, 'consumer')
  copyTree(pkg, path.join(consumer, 'node_modules', 'then-later'))
  fs.writeFileSync(path.join(consumer, 'package.json'), '{"name":"consumer","private":true,"type":"module"}')
  fs.writeFileSync(path.join(consumer, 'probe.mjs'), [
    "const subs = JSON.parse(process.argv[2]); const out = {}",
    "for (const s of subs) out[s] = Object.keys(await import(s === '.' ? 'then-later' : 'then-later/' + s.slice(2))).sort()",
    "console.log(JSON.stringify(out))"
  ].join('\n'))
  const subs = Object.keys(pkgJson.exports).filter((s) => s !== './serve')
  const probe = spawnSync(process.execPath, ['probe.mjs', JSON.stringify(subs)], { cwd: consumer, env: ENV, encoding: 'utf8', timeout: 60000 })
  assert.equal(probe.status, 0, probe.stderr)
  const names = JSON.parse(probe.stdout)
  for (const s of subs) assert.ok(names[s].length > 0, '子路径没有导出：' + s)
  assert.ok(names['./manners'].includes('decideManners'))
  assert.ok(names['./ledger'].includes('foldLedger'))
  assert.ok(names['./trust'].includes('advanceTrust'))
  assert.ok(names['./graph-expand'].includes('expandHits'))
  assert.ok(names['./metrics'].includes('snapshot'))

  // 教程第 2 步：从装好的包里拷出小客户端，放在自己的文件夹里就能聊，记下的在旁边的 data 里
  for (const [file, line, quit] of [['my-ai.mjs', '灯塔亮了', '/退出'], ['my-ai.en.mjs', 'the lighthouse is on', '/quit']]) {
    fs.copyFileSync(path.join(consumer, 'node_modules', 'then-later', 'examples', file), path.join(consumer, 'my-ai.mjs'))
    const chat = spawnSync(process.execPath, ['my-ai.mjs'], { cwd: consumer, env: { ...ENV, MY_AI_URL: '' }, input: line + '\n' + quit + '\n', encoding: 'utf8', timeout: 60000 })
    assert.equal(chat.status, 0, chat.stdout + chat.stderr)
    assert.ok(fs.readFileSync(path.join(consumer, 'data', 'plugin-data', 'biomimetic-memory', 'self-experience.jsonl'), 'utf8').includes(line), chat.stdout + chat.stderr)
  }
})
