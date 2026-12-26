// npm 上的两个旧包 whale-memory-core、whale-memory-mcp：装着它们的人升级上来，什么都不用改。
// 四个包打成 tarball，离线装进一个临时文件夹，照老用户的用法用一遍：import、敲命令、按路径跑、旧教程里拷出去的那个程序。
// 只用临时目录，子进程的主目录也在里面；跑不了 npm 的环境整组跳过并写明原因。
import assert from 'node:assert/strict'
import fs from 'node:fs'
import { copyTree } from '../tools/lib/copy-tree.mjs'
import path from 'node:path'
import test, { after, before } from 'node:test'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { oldPackages } from '../tools/old-packages.mjs'
import { registerTmpRoot, safeRemove, tmpDir } from './_safety.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8')
const manifest = (dir) => JSON.parse(read(`packages/${dir}/package.json`))
const [core, mcp, oldCore, oldMcp] = ['core', 'mcp', 'whale-memory-core', 'whale-memory-mcp'].map(manifest)

const quote = (a) => (/[\s"]/.test(a) ? JSON.stringify(a) : a)
const shell = (args, options) => spawnSync(args.map(quote).join(' '), { encoding: 'utf8', shell: true, timeout: 180000, ...options })
const npmMissing = (() => {
  const r = shell(['npm', '--version'])
  return r.status === 0 ? false : '当前环境跑不了 npm（npm --version 退出码 ' + r.status + '），跳过打包检查'
})()

test('两个旧包跟得上 packages/core（改了版本号、exports、bin、examples 要跑 node tools/old-packages.mjs）', async () => {
  assert.deepEqual(await oldPackages(), [])
})

test('旧包的清单：同版本、依赖写死、命令和 0.47.0 的一样；then-later 不带旧命令，一起全局装也不抢名字', () => {
  for (const pkg of [oldCore, oldMcp]) {
    assert.equal(pkg.version, core.version)
    // 0.47.0 的 whale-memory-mcp 带着 whale-memory-core：只装过它的人，那几个命令和 import 也得还在
    assert.deepEqual(pkg.dependencies, { 'then-later': core.version, ...(pkg === oldMcp && { 'whale-memory-core': core.version }) })
    assert.equal(pkg.repository.url, core.repository.url, 'npm 会核对它跟仓库现在的名字')
    assert.equal(pkg.repository.directory, 'packages/' + pkg.name)
  }
  assert.deepEqual(oldCore.bin, {
    'whale-memory-core': 'bin/whale-memory-mcp.mjs', // npx whale-memory-core 起的是 MCP
    'whale-memory': 'bin/whale-memory.mjs', 'whale-memory-mcp': 'bin/whale-memory-mcp.mjs',
    'whale-memory-serve': 'bin/whale-memory-serve.mjs', 'whale-demo': 'bin/whale-demo.mjs'
  })
  assert.deepEqual(oldMcp.bin, { 'whale-memory-mcp': 'bin/whale-memory-mcp.mjs' })
  assert.equal(oldMcp.mcpName, 'io.github.firefly1office/whale-memory', '官方 MCP 目录里旧的那一条认的是它')
  for (const name of Object.keys({ ...core.bin, ...mcp.bin })) assert.ok(name.startsWith('then-later') && !(name in oldCore.bin), name)
  assert.deepEqual(Object.keys(oldCore.exports), Object.keys(core.exports))
})

test('发布流程：四个包同一个标签；另外三个都等自己的依赖先上架', () => {
  const flow = read('.github/workflows/publish.yml').replaceAll('\r\n', '\n')
  const jobs = [...flow.matchAll(/- name: (\S+)\n\s+dir: (\S+)\n\s+prefix: (\S+)/g)].map((m) => m.slice(1).join(' ')).filter((job) => job.endsWith(' core-v'))
  assert.deepEqual(jobs, ['then-later packages/core core-v', 'then-later-mcp packages/mcp core-v', 'whale-memory-core packages/whale-memory-core core-v', 'whale-memory-mcp packages/whale-memory-mcp core-v'])
  const wait = /- name: 等同版本的依赖上架\n\s+if: (.*)/.exec(flow)[1]
  assert.ok(wait.startsWith("matrix.prefix == 'core-v' && matrix.name != 'then-later' && ("), wait)
  assert.ok(flow.indexOf('等同版本的依赖上架') < flow.indexOf('npm publish'))
})

// 那一步的 shell 真跑一遍，npm、sleep 换成假的：ON_SHELF 是第几次查才查得到，0 是一直没有
const bash = spawnSync('bash', ['-c', 'node -p 1'], { encoding: 'utf8' }).stdout?.trim() === '1'
test('发布流程：依赖一个个等，等不到就停下，不发', { skip: !bash && '这台机器没有 bash' }, () => {
  const dir = tmpDir('wait-')
  try {
    const step = /- name: 等同版本的依赖上架\n[^]*?run: \|\n((?: {10}.*\n|\n)+)/.exec(read('.github/workflows/publish.yml').replaceAll('\r\n', '\n'))[1].replace(/^ {10}/gm, '')
    const fakes = `npm() { echo "$2" >> asked; case "$2" in "$LATE"*) test "$ON_SHELF" -gt 0 && test "$(grep -c "$2" asked)" -ge "$ON_SHELF" ;; *) true ;; esac; }\nsleep() { :; }\n`
    fs.writeFileSync(path.join(dir, 'step.sh'), fakes + step + '\necho 发布')
    const go = (dependencies, late = '-', onShelf = 1) => {
      fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ dependencies })); fs.rmSync(path.join(dir, 'asked'), { force: true })
      const r = spawnSync('bash', ['-e', 'step.sh'], { cwd: dir, encoding: 'utf8', timeout: 60000, env: { ...process.env, LATE: late, ON_SHELF: String(onShelf) } })
      const asked = fs.existsSync(path.join(dir, 'asked')) ? fs.readFileSync(path.join(dir, 'asked'), 'utf8').trim().split('\n') : []
      return { published: r.status === 0 && r.stdout.includes('发布'), stopped: r.status !== 0 && !r.stdout.includes('发布'), asked }
    }
    const both = oldMcp.dependencies, names = Object.entries(both).map((d) => d.join('@'))
    assert.deepEqual(go(both), { published: true, stopped: false, asked: names })
    for (const name of names) {
      const late = go(both, name, 3)
      assert.ok(late.published, name + ' 晚一点上架'); assert.equal(late.asked.filter((n) => n === name).length, 3)
      const never = go(both, name, 0)
      assert.ok(never.stopped, name + ' 一直没上架'); assert.equal(never.asked.filter((n) => n === name).length, 40)
    }
    assert.ok(go(undefined).stopped, '清单里读不出依赖，也停下')
  } finally { safeRemove(dir) }
})

// ---------------------------------------------------------------- 装起来用
let box, app
const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(?:THEN_LATER|WHALE|MY_AI)_|^NODE_TEST/i.test(name)))
const env = () => ({ ...clean, ...Object.fromEntries(['HOME', 'USERPROFILE', 'TEMP', 'TMP', 'TMPDIR'].map((name) => [name, path.join(box, 'home')])), THEN_LATER_LANG: 'zh' })
const node = (args, { cwd = app, input = '' } = {}) => spawnSync(process.execPath, args, { cwd, input, encoding: 'utf8', timeout: 60000, env: env() })
const type = (command, args, input = '') => shell([path.join(app, 'node_modules', '.bin', command), ...args], { cwd: app, input, env: env() })

before(() => {
  if (npmMissing) return
  box = registerTmpRoot(fs.realpathSync.native(tmpDir('old-packages-')))
  app = path.join(box, 'app')
  for (const dir of [app, path.join(box, 'home'), path.join(box, 'tgz')]) fs.mkdirSync(dir)
  const packed = shell(['npm', 'pack', '--json', '--ignore-scripts', '--pack-destination', path.join(box, 'tgz'), ...['core', 'mcp', 'whale-memory-core', 'whale-memory-mcp'].map((dir) => './packages/' + dir)], { cwd: root })
  assert.equal(packed.status, 0, packed.stderr)
  fs.writeFileSync(path.join(app, 'package.json'), '{"name":"app","private":true}')
  const put = shell(['npm', 'install', '--offline', '--no-audit', '--no-fund', ...fs.readdirSync(path.join(box, 'tgz')).map((file) => path.join(box, 'tgz', file))], { cwd: app, env: env() })
  assert.equal(put.status, 0, put.stdout + put.stderr)
}, { timeout: 300000 })
after(() => { if (box) safeRemove(box) })
const installed = (name, fn) => test(name, { skip: npmMissing }, fn)

installed('每个入口、每个名字，从旧包引到的都是 then-later 里的同一个对象', () => {
  const r = node(['--input-type=module', '-e', `
    import fs from 'node:fs'
    import { pathToFileURL } from 'node:url'
    const at = (file) => import(pathToFileURL('node_modules/' + file + '.mjs').href)
    const { exports } = JSON.parse(fs.readFileSync('node_modules/then-later/package.json', 'utf8'))
    const wrong = []; let names = 0
    const same = (where, old, now) => { for (const name of new Set([...Object.keys(old), ...Object.keys(now)])) { names++; if (!(name in old) || old[name] !== now[name]) wrong.push(where + ' ' + name) } }
    for (const key of Object.keys(exports)) same(key, await import('whale-memory-core' + key.slice(1)), await import('then-later' + key.slice(1)))
    const files = { 'whale-memory': 'cli', 'whale-memory-mcp': 'mcp', 'whale-memory-serve': 'serve', 'mcp-http': 'mcp-http', 'private-token': 'private-token' }
    for (const [old, now] of Object.entries(files)) same('bin/' + old, await at('whale-memory-core/bin/' + old), await at('then-later/bin/' + now))
    console.log(JSON.stringify({ entries: Object.keys(exports).length, names, wrong }))`])
  assert.equal(r.status, 0, r.stderr)
  const { entries, names, wrong } = JSON.parse(r.stdout)
  assert.deepEqual(wrong, [])
  assert.ok(entries >= 50 && names > 400, `${entries} 个入口、${names} 个名字：太少，像是没比到`)
})

// 新来的人看不到旧名字。两个新包里还写着 whale 的，每一处都在这张单子上，后面是为什么留着
const STILL_WHALE = [
  [/whale-memory-(?:export|import-journal)/g, '备份包、导入记录的格式记号：改了，旧版本就读不了新的备份'],
  [/firefly1office\/whale-memory\/schemas\//g, '记录 schema 的 $id，也是格式记号'],
  [/WHALE_DATA_DIR|WHALE_LANG|'WHALE_'|以前 WHALE_ 开头的/g, '以前的环境变量一直认'],
  [/'\.whale-memory'/g, '以前的默认目录一直认'],
  [/(?:以前叫|Formerly) whale-memory(?:-core|-mcp)?/g, '「以前叫 whale-memory」这一句'],
  [/name: 'whale-memory', version: VERSION/g, '本机 HTTP 服务自报的名字：接它的程序可能靠这个认'],
  [/whale-memory contributors/g, '许可证的版权行'],
  [/"!bin\/whale-\*\.mjs"/g, '以前的文件名只留在仓库里，不进包']
]
installed('装好的 then-later、then-later-mcp 里：文件名不带旧名字，字里还写着的都在单子上', () => {
  const used = new Set(), extra = []
  for (const name of ['then-later', 'then-later-mcp']) {
    const dir = path.join(app, 'node_modules', name)
    const files = fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => path.join(entry.parentPath ?? entry.path, entry.name))
    assert.ok(files.length >= (name === 'then-later' ? 100 : 4), name + ' 只有 ' + files.length + ' 个文件')
    for (const file of files) {
      const where = name + '/' + path.relative(dir, file).replaceAll('\\', '/')
      if (/whale/i.test(where)) extra.push(where)
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        for (const [known, why] of STILL_WHALE) line = line.replace(known, () => { used.add(why); return '' })
        if (/whale/i.test(line)) extra.push(where + ':' + (i + 1) + ' ' + line.trim())
      })
    }
  }
  assert.deepEqual(extra, [], '新包里又写了旧名字。该留的，加进 STILL_WHALE 写明为什么')
  assert.deepEqual(STILL_WHALE.map(([, why]) => why).filter((why) => !used.has(why)), [], '单子上这几条用不着了')
})

const ASK = [{ id: 1, method: 'initialize', params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'test', version: '1' } } }, { id: 2, method: 'tools/list', params: {} }]
  .map((message) => JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n').join('')
const NOTE = /^whale-memory is now called then-later\..*\n.*\n\n/ // 旧命令的帮助最上面多这一句

installed('旧命令、按路径跑旧文件，跟 then-later 的做一样的事', () => {
  const write = node(['node_modules/whale-memory-core/bin/whale-memory.mjs', 'write', '--data', 'data', '--text', '读完灯塔那一章'])
  assert.equal(write.status, 0, write.stderr)
  const file = (name) => (args, input) => node([path.join('node_modules', name), ...args], { input })
  const command = (name) => (args, input) => type(name, args, input)
  const mcpCases = [['--data', 'data'], ['--help'], ['--没有这个开关']]
  for (const [now, cases, olds] of [
    [file('then-later/bin/cli.mjs'), [[], ['--help'], ['--version'], ['没有这个命令'], ['read', '--data', 'data'], ['mcp', '--help'], ['doctor']], { 'whale-memory': command('whale-memory'), 'bin/whale-memory.mjs': file('whale-memory-core/bin/whale-memory.mjs') }],
    [file('then-later/bin/mcp.mjs'), mcpCases, { 'whale-memory-core': command('whale-memory-core'), 'whale-memory-mcp': command('whale-memory-mcp'), 'bin/whale-memory-mcp.mjs': file('whale-memory-core/bin/whale-memory-mcp.mjs'), 'whale-memory-mcp 包': file('whale-memory-mcp/bin/whale-memory-mcp.mjs') }],
    [file('then-later/bin/serve.mjs'), [['--help'], ['--data', 'data']], { 'whale-memory-serve': command('whale-memory-serve'), 'bin/whale-memory-serve.mjs': file('whale-memory-core/bin/whale-memory-serve.mjs') }],
    [file('then-later/bin/demo.mjs'), [['--no-color'], ['--no-color', '--lang', 'en']], { 'whale-demo': command('whale-demo'), 'bin/whale-demo.mjs': file('whale-memory-core/bin/whale-demo.mjs') }],
    [file('then-later/bin/memory-cli.mjs'), [['read', '--data', 'data']], { 'bin/memory-cli.mjs': file('whale-memory-core/bin/memory-cli.mjs') }],
    [file('then-later/demo.mjs'), [['--lang', 'zh']], { 'demo.mjs': file('whale-memory-core/demo.mjs') }]
  ]) for (const args of cases) {
    const steady = (r) => [r.status, r.stdout.replace(/demo-\w+|exp_\w+/g, '·').replace(/\d+/g, '0'), r.stderr] // 编号、时间每次都不一样
    const want = steady(now(args, ASK))
    assert.ok(want[1].length + want[2].length > 5, args.join(' ') + '：新命令自己什么都没说')
    for (const [name, old] of Object.entries(olds)) {
      const got = steady(old(args, ASK)), label = name + ' ' + args.join(' ')
      if (name.endsWith('whale-memory') || name.endsWith('whale-memory.mjs')) {
        assert.equal(NOTE.test(got[1]), [undefined, '--help'].includes(args[0]), label + '：只有帮助上面多一句')
        got[1] = got[1].replace(NOTE, '')
      }
      assert.deepEqual(got, want, label)
    }
  }
})

installed('旧包的聊天程序要同时装上同版本的新旧包，只有新包时不提示错误的离线命令', () => {
  const dir = path.join(box, 'bare')
  fs.mkdirSync(dir)
  const files = [`then-later-${core.version}.tgz`, `whale-memory-core-${core.version}.tgz`]
  const start = () => node(['my-ai.mjs'], { cwd: dir }).stderr
  fs.copyFileSync(path.join(app, 'node_modules/whale-memory-core/examples/my-ai.mjs'), path.join(dir, 'my-ai.mjs'))
  fs.copyFileSync(path.join(box, 'tgz', files[0]), path.join(dir, files[0]))
  assert.doesNotMatch(start(), /--offline/)
  fs.copyFileSync(path.join(box, 'tgz', files[1]), path.join(dir, files[1]))
  const command = start().split(/\r?\n/).find((line) => line.includes('--offline'))
  assert.ok(command?.endsWith(files.map((file) => '.' + path.sep + file).join(' ')), command)
})

// 旧教程拷出去的程序，别人文件夹里一直是那一份；现在从旧包里拷的是另一份。两份都照旧教程走一遍：聊、关掉再问、备份、换个文件夹装回来
for (const [name, from] of Object.entries({ '0.47.0 教程拷出去的那份': () => path.join(root, 'tests/fixtures/my-ai-0.47.0.mjs'), '现在从旧包里拷的': () => path.join(app, 'node_modules/whale-memory-core/examples/my-ai.mjs') })) installed('旧教程的程序照样能用：' + name, () => {
  const dir = path.join(box, 'my-ai-' + name.length), moved = dir + '-2'
  for (const at of [dir, moved]) { fs.mkdirSync(at); fs.copyFileSync(from(), path.join(at, 'my-ai.mjs')); copyTree(path.join(app, 'node_modules'), path.join(at, 'node_modules')) }
  const talk = (at, ...lines) => { const r = node(['my-ai.mjs'], { cwd: at, input: lines.join('\n') + '\n' }); assert.equal(r.status, 0, r.stderr); return r.stdout }
  assert.match(talk(dir, '今天在海边捡到一块蓝色的石头，放在窗台上了。', '/退出'), /好，我记下了。/)
  assert.match(talk(dir, '那块石头是什么颜色的？', '/后来 现在觉得，那可能是一块磨圆的玻璃。', '/退出'), /我记得。.*蓝色的石头[^]*添好了/)
  const backup = node(['my-ai.mjs', 'backup', '--out', '../backups' + name.length], { cwd: dir })
  assert.equal(JSON.parse(backup.stdout).ok, true, backup.stdout + backup.stderr)
  const [pack] = fs.readdirSync(path.join(box, 'backups' + name.length))
  const put = node(['my-ai.mjs', 'import', '--from', '../backups' + name.length + '/' + pack], { cwd: moved })
  assert.equal(JSON.parse(put.stdout).ok, true, put.stdout + put.stderr)
  assert.match(talk(moved, '/全部', '/退出'), /记着你说过的 2 句话[^]*蓝色的石头[^]*磨圆的玻璃/)
})
