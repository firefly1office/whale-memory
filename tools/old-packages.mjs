#!/usr/bin/env node
// 这个库以前在 npm 上叫 whale-memory-core 和 whale-memory-mcp。两个旧包接着发，里面只有一层壳，事情都由同版本的 then-later 做：
// 装着旧包的人什么都不用改，import 到的就是 then-later 里的同一个对象。
//
// packages/whale-memory-core/ 和 packages/whale-memory-mcp/ 除了 README.md，全是照着 packages/core、packages/mcp 现在的样子生成的，别手改。
// 用法：node tools/old-packages.mjs           改了版本号、exports、bin 或 examples 以后跑一次
//       node tools/old-packages.mjs --check   只看不写，对不上退出 1（测试也会查）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { isMainModule } from './lib/is-main.mjs'

const root = fileURLToPath(new URL('../', import.meta.url))
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n')
const names = async (file) => Object.keys(await import(pathToFileURL(path.join(root, 'packages/core', file)).href)).sort()
const json = (value) => JSON.stringify(value, null, 2) + '\n'
const MADE = '// 旧包名留的一层壳，由 tools/old-packages.mjs 生成。东西都在 then-later 里。\n'
const BIN = '#!/usr/bin/env node\n' + MADE

// 旧包里的文件名都跟 0.47.0 的一样：有人按路径引、按路径跑
const oldPath = (file) => file.replace('bin/serve.mjs', 'bin/whale-memory-serve.mjs')

async function core() {
  const pkg = JSON.parse(read('packages/core/package.json'))
  const files = {}
  for (const [key, target] of Object.entries(pkg.exports)) {
    const main = typeof target === 'string' ? target : target.default
    if ((await names(main)).includes('default')) throw new Error(key + ' 有默认导出，export * 带不过去')
    for (const file of typeof target === 'string' ? [target] : Object.values(target)) files[oldPath(file.slice(2))] = MADE + `export * from 'then-later${key.slice(1)}'\n`
  }

  files['then-later.mjs'] = MADE + `// then-later 的 exports 里没有登记 bin 下的文件：先找到它装在哪儿，再按路径引
import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import { fileURLToPath, pathToFileURL } from 'node:url'

const library = pathToFileURL(createRequire(import.meta.url).resolve('then-later'))
export const load = (file) => import(new URL(file, library).href)

/** 这个文件是不是 node 直接跑的那一个（不是被别处 import 的） */
export ${String(isMainModule).replaceAll('\r\n', '\n')}
`
  // 命令：被 import 时交出同一套东西，直接跑时才跑
  const start = '\nif (isMainModule(import.meta.url)) await main(process.argv.slice(2))\n'
  const command = async (file) => BIN + `import { isMainModule, load } from '../then-later.mjs'\n\nexport const { ${(await names(file)).join(', ')} } = await load('${file}')\n`
  files['bin/whale-memory-mcp.mjs'] = await command('bin/mcp.mjs') + start
  // 帮助里写的都是新命令，只装了旧包的人未必敲得到，先说一声
  files['bin/whale-memory.mjs'] = await command('bin/cli.mjs') + `
if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2)
  if ([undefined, 'help', '--help', '-h'].includes(args[0])) console.log('whale-memory is now called then-later. This command still works: type whale-memory where the help says then-later.\\n（whale-memory 改名叫 then-later 了。旧命令照样能用：下面写着 then-later 的地方，敲 whale-memory 也一样。）\\n')
  await main(args)
}
`
  files['bin/whale-memory-serve.mjs'] = BIN + "import { main } from 'then-later/serve'\nimport { isMainModule } from '../then-later.mjs'\n\nexport * from 'then-later/serve'\n" + start
  for (const file of ['mcp-http', 'private-token']) files[`bin/${file}.mjs`] = MADE + `import { load } from '../then-later.mjs'\n\nexport const { ${(await names(`bin/${file}.mjs`)).join(', ')} } = await load('bin/${file}.mjs')\n`
  // 这三个本来就是一引就跑的
  for (const [before, now] of [['bin/memory-cli.mjs', 'bin/memory-cli.mjs'], ['bin/whale-demo.mjs', 'bin/demo.mjs'], ['demo.mjs', 'demo.mjs']]) {
    files[before] = BIN + `import { load } from '${before === 'demo.mjs' ? './' : '../'}then-later.mjs'\n\nawait load('${now}')\n`
  }

  // 旧教程让人从这里拷走的程序：引的得是旧包名，拷出去才找得到
  for (const file of ['my-ai.mjs', 'my-ai.en.mjs']) {
    let text = read('packages/core/examples/' + file)
    for (const [now, before] of [
      ["import('then-later')", "import('whale-memory-core')"],
      ['--prefix . then-later', '--prefix . whale-memory-core'],
      ["resolve('then-later')", "resolve('whale-memory-core')"],
      ["'bin/cli.mjs'", "'bin/whale-memory.mjs'"],
      // 旧包依赖同版本的新包。断网时两个安装包得一起给 npm。
      ['import { readdirSync }', 'import { readdirSync, statSync }'],
      ['const offline = archive ?', `const legacy = archive?.name.replace('then-later-', 'whale-memory-core-')
    const offline = legacy && statSync(path.join(folder, legacy), { throwIfNoEntry: false })?.isFile() ?`],
      ['${archive.name}', '${archive.name} .${path.sep}${legacy}']
    ]) {
      if (text.split(now).length !== 2) throw new Error(`examples/${file} 里应当正好有一处：${now}`)
      text = text.replace(now, before)
    }
    files['examples/' + file] = text
  }
  // 不是程序的，照样带一份：有人按路径读
  for (const file of ['examples/my-ai.test.mjs', 'api-tiers.json', 'contract-v1-zh.md', 'schemas/record.v1.json', 'LICENSE']) files[file] = read('packages/core/' + file)

  files['package.json'] = json({
    name: 'whale-memory-core',
    version: pkg.version,
    description: 'Renamed to then-later. This package keeps working and forwards everything to it.',
    type: 'module',
    main: './index.js',
    types: './index.d.ts',
    bin: {
      'whale-memory-core': 'bin/whale-memory-mcp.mjs',
      'whale-memory': 'bin/whale-memory.mjs',
      'whale-memory-mcp': 'bin/whale-memory-mcp.mjs',
      'whale-memory-serve': 'bin/whale-memory-serve.mjs',
      'whale-demo': 'bin/whale-demo.mjs'
    },
    exports: JSON.parse(oldPath(JSON.stringify(pkg.exports))),
    files: [...new Set(Object.keys(files).map((file) => file.split('/')[0])), 'README.md'].sort(),
    ...rest(pkg, 'whale-memory-core'),
    sideEffects: pkg.sideEffects
  })
  return files
}

function mcp() {
  const pkg = JSON.parse(read('packages/mcp/package.json'))
  const files = {
    'bin/whale-memory-mcp.mjs': BIN + read('packages/mcp/bin/mcp.mjs').replace(/^(?:#!|\/\/).*\n/gm, ''),
    LICENSE: read('packages/mcp/LICENSE')
  }
  files['package.json'] = json({
    name: 'whale-memory-mcp',
    version: pkg.version,
    mcpName: 'io.github.firefly1office/whale-memory', // 官方 MCP 目录里旧的那一条，靠它认这个包是我们的
    description: 'Renamed to then-later-mcp. This package keeps working and starts the same MCP server.',
    type: 'module',
    bin: { 'whale-memory-mcp': 'bin/whale-memory-mcp.mjs' },
    files: ['LICENSE', 'README.md', 'bin'],
    ...rest(pkg, 'whale-memory-mcp'),
    // 以前装它就带着 whale-memory-core：那几个命令和 import 'whale-memory-core' 都靠它，接着带
    dependencies: { 'then-later': pkg.version, 'whale-memory-core': pkg.version }
  })
  return files
}

// 依赖写死同一个版本；仓库地址跟着 packages/core 走：npm 发布时要核它跟仓库现在的名字一不一样
const rest = (pkg, name) => ({
  dependencies: { 'then-later': pkg.version },
  engines: pkg.engines,
  license: pkg.license,
  homepage: pkg.repository.url.replace(/^git\+|\.git$/g, '') + '/blob/main/docs/en/renamed.md',
  repository: { ...pkg.repository, directory: 'packages/' + name }
})

/** 跟磁盘上的比，交回对不上的文件；write 为真时顺手写好、多出来的删掉。README.md 是手写的，不管 */
export async function oldPackages({ write = false } = {}) {
  const drift = []
  for (const [name, files] of [['whale-memory-core', await core()], ['whale-memory-mcp', mcp()]]) {
    const dir = path.join(root, 'packages', name)
    const onDisk = fs.existsSync(dir) ? fs.readdirSync(dir, { recursive: true, withFileTypes: true }).filter((e) => e.isFile()).map((e) => path.relative(dir, path.join(e.parentPath ?? e.path, e.name)).replaceAll('\\', '/')) : []
    for (const file of new Set([...Object.keys(files), ...onDisk])) {
      const full = path.join(dir, file)
      if (file === 'README.md' || (files[file] !== undefined && onDisk.includes(file) && fs.readFileSync(full, 'utf8').replaceAll('\r\n', '\n') === files[file])) continue
      drift.push(`packages/${name}/${file}`)
      if (!write) continue
      if (files[file] === undefined) { fs.rmSync(full); continue }
      fs.mkdirSync(path.dirname(full), { recursive: true })
      fs.writeFileSync(full, files[file])
    }
  }
  return drift
}

if (isMainModule(import.meta.url)) {
  const check = process.argv.includes('--check')
  const drift = await oldPackages({ write: !check })
  if (!drift.length) console.log('两个旧包跟 packages/core 对得上')
  else if (!check) console.log('重新生成了 ' + drift.length + ' 个文件')
  else {
    console.error('旧包没跟上 packages/core：' + drift.join(', ') + '\n跑 node tools/old-packages.mjs，再提交。')
    process.exitCode = 1
  }
}
