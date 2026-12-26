import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

// npm 包里要带上 schema 与契约正文，否则装包的人看不到"数据长什么样"。
// 契约原件在 docs/ 下，链接按 docs/ 写；拷进包时改写链接：包里带着的 schema 改指包内路径，
// 其余仓库文件改指 GitHub 上的绝对地址。docs/ 里的原件不动。
const pkg = path.resolve(import.meta.dirname)                    // packages/core
const root = path.resolve(pkg, '..', '..')                      // repo root
const REPO_BLOB = 'https://github.com/firefly1office/then-later/blob/main/'
const SHIPPED = ['schemas/record.v1.json']

export function packContractText(text) {
  return text.replace(/\]\(([^)\s]+)\)/g, (whole, target) => {
    if (/^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('#')) return whole
    const [file, hash] = target.split('#')
    const rel = path.posix.normalize(path.posix.join('docs', file))
    if (rel.startsWith('../')) throw new Error(`契约链接指到仓库外：${target}`)
    const tail = hash === undefined ? '' : '#' + hash
    const to = SHIPPED.includes(rel) ? './' + rel : REPO_BLOB + rel
    return `](${to}${tail})`
  })
}

export function readPackedContract() {
  return packContractText(fs.readFileSync(path.join(root, 'docs', 'contract-v1-zh.md'), 'utf8'))
}

// 两边都解成真实路径再比：仓库经过链接进去时，argv[1] 里的链接没有解开
const isMain = (() => {
  try { return Boolean(process.argv[1]) && fs.realpathSync(path.resolve(process.argv[1])) === fs.realpathSync(fileURLToPath(import.meta.url)) } catch { return false }
})()
if (isMain) {
  fs.mkdirSync(path.join(pkg, 'schemas'), { recursive: true })
  fs.copyFileSync(path.join(root, 'schemas', 'record.v1.json'), path.join(pkg, 'schemas', 'record.v1.json'))
  fs.writeFileSync(path.join(pkg, 'contract-v1-zh.md'), readPackedContract())
  for (const guide of ['docs/tutorial.md', 'docs/en/tutorial.md']) {
    const target = path.join(pkg, guide)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.copyFileSync(path.join(root, guide), target)
  }
  console.log('prepack：schema、契约和中英文教程已就位')
}
