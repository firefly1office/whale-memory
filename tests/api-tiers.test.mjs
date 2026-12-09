// 入口分层（契约 §0.2-2）：exports 的每个子路径、根入口的每个导出名都要在 api-tiers.json 里标层。
// 新增入口忘了标层、stable 名单没随契约改就扩了，这里都会红。
import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

const repo = path.resolve(import.meta.dirname, '..')
const core = path.join(repo, 'packages', 'core')
const pkg = JSON.parse(fs.readFileSync(path.join(core, 'package.json'), 'utf8'))
const tiers = JSON.parse(fs.readFileSync(path.join(core, 'api-tiers.json'), 'utf8'))
const LEVELS = ['stable', 'ops', 'experimental']

// stable 名单钉死在这里：要改，得同时改契约 0.1 表和这份名单。
const STABLE_EXPORTS = ['.', './self-experience', './book', './archive', './erase', './export-memory']
const STABLE_INDEX = ['selfExperience', 'book', 'archive', 'eraseExperience', 'exportMemory']

const sorted = (xs) => [...xs].sort()

test('§0.2-2 api-tiers.json：三层定义齐全，且随包分发', () => {
  assert.deepEqual(sorted(Object.keys(tiers.tiers)), sorted(LEVELS))
  for (const k of LEVELS) assert.ok(String(tiers.tiers[k]).length > 10, '层的说明是空的：' + k)
  assert.ok(pkg.files.includes('api-tiers.json'), 'package.json files 没带 api-tiers.json')
})

test('§0.2-2 exports 的每个子路径都标了层，没有多出来的', () => {
  assert.deepEqual(sorted(Object.keys(tiers.exports)), sorted(Object.keys(pkg.exports)),
    'api-tiers.json 的 exports 与 package.json 不一致：新增或删掉入口时要一起改')
  for (const [k, v] of Object.entries(tiers.exports)) assert.ok(LEVELS.includes(v), `${k} 的层不认识：${v}`)
})

test('§0.2-2 根入口的每个导出名都标了层，index.d.ts 与 index.js 导出同一组名字', async () => {
  const mod = await import(pathToFileURL(path.join(core, 'index.js')).href)
  const names = Object.keys(mod)
  assert.deepEqual(sorted(Object.keys(tiers.index)), sorted(names),
    'api-tiers.json 的 index 与 index.js 实际导出不一致')
  for (const [k, v] of Object.entries(tiers.index)) assert.ok(LEVELS.includes(v), `${k} 的层不认识：${v}`)
  const dts = fs.readFileSync(path.join(core, 'index.d.ts'), 'utf8')
  const dtsNames = new Set()
  for (const m of dts.matchAll(/^export \* as (\w+) from/gm)) dtsNames.add(m[1])
  for (const m of dts.matchAll(/^export \{([^}]+)\} from/gm)) {
    for (const part of m[1].split(',')) dtsNames.add(part.trim().split(/\s+as\s+/).pop())
  }
  assert.deepEqual(sorted(dtsNames), sorted(names), 'index.d.ts 与 index.js 的导出名不一致')
})

test('§0.2-2 stable 名单只等于契约 0.1 点名的入口', () => {
  const stableExports = Object.entries(tiers.exports).filter(([, v]) => v === 'stable').map(([k]) => k)
  const stableIndex = Object.entries(tiers.index).filter(([, v]) => v === 'stable').map(([k]) => k)
  assert.deepEqual(sorted(stableExports), sorted(STABLE_EXPORTS))
  assert.deepEqual(sorted(stableIndex), sorted(STABLE_INDEX))
  const contract = fs.readFileSync(path.join(repo, 'docs', 'contract-v1-zh.md'), 'utf8')
  for (const sub of STABLE_EXPORTS.filter((s) => s !== '.')) {
    assert.ok(contract.includes('`/' + sub.slice(2) + '`'), '契约的入口分层表里没写 ' + sub)
  }
})

test('§0.2-2 stableFunctions：契约点名的动作对到实际函数，子路径和根入口上都真有', async () => {
  const fns = tiers.stableFunctions
  assert.deepEqual(sorted(Object.keys(fns).filter((k) => !k.startsWith('$'))), sorted(STABLE_EXPORTS.filter((s) => s !== '.')))
  const root = await import(pathToFileURL(path.join(core, 'index.js')).href)
  const rootName = { './self-experience': 'selfExperience', './book': 'book', './archive': 'archive' }
  const contract = fs.readFileSync(path.join(repo, 'docs', 'contract-v1-zh.md'), 'utf8')
  const readme = fs.readFileSync(path.join(core, 'README.md'), 'utf8')
  for (const [sub, names] of Object.entries(fns)) {
    if (sub.startsWith('$')) continue
    const target = pkg.exports[sub].default
    const mod = await import(pathToFileURL(path.join(core, target)).href)
    for (const name of names) {
      assert.equal(typeof mod[name], 'function', `${sub} 没有函数 ${name}`)
      const viaRoot = rootName[sub] ? root[rootName[sub]] && root[rootName[sub]][name] : root[name]
      assert.equal(typeof viaRoot, 'function', `根入口上取不到 ${sub} 的 ${name}`)
      assert.ok(contract.includes('`' + name + '`'), '契约的入口分层表里没写 ' + name)
      assert.ok(readme.includes(name), '包 README 的分层表里没写 ' + name)
    }
  }
})

test('§0.2-2 包 README 说明了分层并指向 api-tiers.json', () => {
  const readme = fs.readFileSync(path.join(core, 'README.md'), 'utf8')
  assert.match(readme, /api-tiers\.json/)
  for (const k of LEVELS) assert.ok(readme.includes('`' + k + '`'), 'README 没提到层 ' + k)
})
