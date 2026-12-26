// 这个库以前叫 whale-memory。以前的环境变量名、以前的默认目录都在这个文件里认，认一辈子：设过的、存过的人什么都不用改。
// 读环境变量只走这里：THEN_LATER_ 开头的设了、不是空的就用它，不然用以前 WHALE_ 开头的。
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { importInterrupted } from './import-state.js'
import { storageEntry } from './storage-entries.js'

const NOW = 'THEN_LATER_'
const BEFORE = 'WHALE_'
const isSet = (value) => value !== undefined && String(value).trim() !== ''

/** name 不带前缀：readEnv('LANG') 先看 THEN_LATER_LANG，再看 WHALE_LANG。都没设是 undefined。 */
export function readEnv(name, env = process.env) {
  return isSet(env[NOW + name]) ? env[NOW + name] : env[BEFORE + name]
}

// 同一个目录换个写法（大小写、末尾的斜杠、链接）还是同一个
function sameDir(a, b) {
  const [x, y] = [path.resolve(a), path.resolve(b)]
  if (x === y) return true
  const look = (dir) => { try { return fs.statSync(dir, { bigint: true }) } catch { return null } }
  const [s, t] = [look(x), look(y)]
  if (s && t) return s.dev === t.dev && s.ino === t.ino
  return !s && !t && process.platform === 'win32' && x.toLowerCase() === y.toLowerCase()
}

/** 起作用的是哪个名字，报错时照着说；都没设就说新名字 */
export function envName(name, env = process.env) {
  return !isSet(env[NOW + name]) && isSet(env[BEFORE + name]) ? BEFORE + name : NOW + name
}

/**
 * 环境变量里写的数据目录，没设是 undefined。只有它特别：新旧两个名字都设了、指的又不是同一个目录，就报错，请人留一个。
 * 猜错了会写进另一个人的库，或者备份错库。命令行里写了目录的不用问这里，照写的来。
 */
export function envDataDir(env = process.env) {
  const [now, before] = [env[NOW + 'DATA_DIR'], env[BEFORE + 'DATA_DIR']]
  if (isSet(now) && isSet(before) && !sameDir(now, before)) {
    throw Object.assign(new Error('THEN_LATER_DATA_DIR (' + now + ') and its old name WHALE_DATA_DIR (' + before + ') point to different directories, so nothing was read or written. Keep the one you mean and unset the other.'
      + '（THEN_LATER_DATA_DIR（' + now + '）和它以前的名字 WHALE_DATA_DIR（' + before + '）指的不是同一个目录，所以什么都没读、没写。留下要用的那个，去掉另一个。）'), { code: 'INVALID_DATA_DIR' })
  }
  return readEnv('DATA_DIR', env)
}

const homes = () => ['.then-later', '.whale-memory'].map((name) => path.join(os.homedir(), name, 'data'))
const libraryOf = (dir) => path.join(dir, 'plugin-data', 'biomimetic-memory')
const isDir = (dir) => fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory() === true
// 链接在、它指的地方不在：移动硬盘没接上就是这样
const dangling = (file) => fs.lstatSync(file, { throwIfNoEntry: false })?.isSymbolicLink() === true && !fs.existsSync(file)

// 里面有没有记忆：'yes'、'no'、'unclear'。有一个「记忆本身」那一类的文件、不是空的，才是 yes；光有文件夹、设置、醒来块给过没有的记号，都不算。
// unclear 是东西多半在、这会儿够不着：没权限读，路上有一段是断了的链接，导入断在半路
function memoriesIn(dir) {
  const library = libraryOf(dir)
  try {
    if (importInterrupted(library) || [path.dirname(dir), dir, path.dirname(library), library].some(dangling)) return 'unclear'
    let entries
    try { entries = fs.readdirSync(library, { withFileTypes: true }) } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'ENOTDIR') return 'no'
      throw error
    }
    const files = entries.filter((e) => storageEntry(library, e).hit?.category === 'memory').map((e) => path.join(library, e.name))
    if (files.some((file) => fs.statSync(file, { throwIfNoEntry: false })?.size > 0)) return 'yes'
    return files.some(dangling) ? 'unclear' : 'no'
  } catch { return 'unclear' }
}

/**
 * 没说放在哪儿时，用主目录下的哪一个：已有的接着用，都没有才是新位置 ~/.then-later/data。
 * 新旧两个都在，先用里面有记忆的那个，都有就用新的。这里只挑，不搬、不拷、不删。
 * 看不清的当作有：后面读写它的时候会照实报错。当成没有，就会悄悄换一个库接着写，像是记忆没了。
 */
export function homeDataDir() {
  return homes().find((dir) => memoriesIn(dir) !== 'no') ?? homes().find(isDir) ?? homes()[0]
}

/** 用着两个默认目录里的一个，另一个里也有记忆：交回那一个，好说一声，免得以为记忆没了。别的情形是 undefined */
export function otherHomeWithMemories(dir) {
  if (!homes().some((home) => sameDir(home, dir))) return undefined
  return homes().find((home) => !sameDir(home, dir) && !sameDir(libraryOf(home), libraryOf(dir)) && memoriesIn(home) === 'yes')
}

// 导入不能把看不清的另一库当空库。两个入口实际指向同一库时，原地恢复已经会核对。
export function otherImportLibrary(target) {
  const dirs = homes()
  const here = dirs.find((dir) => sameDir(libraryOf(dir), target))
  if (!here) return
  const other = dirs.find((dir) => dir !== here)
  const library = libraryOf(other)
  if (sameDir(library, target)) return
  const state = memoriesIn(other)
  if (state === 'unclear') throw new Error('无法核对另一库（cannot check the other library）')
  if (state === 'yes' || isDir(library)) return library
}
