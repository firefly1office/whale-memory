#!/usr/bin/env node
// 把 LongMemEval 官方的大 JSON 数组流式转成 JSONL：一行一题，内存里只留当前这一题。
//
//   node tools/longmemeval-to-jsonl.mjs <输入.json> <输出.jsonl>
//
// - 顶层数组按 JSON 语法严格检查：元素之间只能是一个逗号，元素必须是题目对象，空白只认 JSON 的四种。
// - UTF-8 非法字节直接报错，不悄悄换成替换字符。
// - 先写到输出文件同目录的临时文件，全部成功后才改名成目标文件；失败时目标文件保持原样，临时文件删掉。
// - 输入和输出是同一个文件（含大小写不同、符号链接、硬链接）时拒绝。
import fs from 'node:fs'
import path from 'node:path'
import { once } from 'node:events'
import { finished } from 'node:stream/promises'
import { randomBytes } from 'node:crypto'
import { isMainModule } from './lib/is-main.mjs'

// 这几个字符用码位造：源码里直接写转义，容易被编辑工具换成字面字符。
const BACKSLASH = String.fromCharCode(0x5c)
const LINE_SEP = new RegExp(String.fromCharCode(0x2028), 'g')
const PARA_SEP = new RegExp(String.fromCharCode(0x2029), 'g')
const JSON_SPACE = new Set([0x20, 0x09, 0x0a, 0x0d].map(code => String.fromCharCode(code)))

function jsonLine(value) {
  // JSON.stringify 不转义 U+2028/U+2029，但 Node 的 readline 会把它们当换行，一题就被切断。
  return JSON.stringify(value).replace(LINE_SEP, BACKSLASH + 'u2028').replace(PARA_SEP, BACKSLASH + 'u2029')
}

function assertDistinctFiles(inputFile, outputFile) {
  const a = path.resolve(inputFile)
  const b = path.resolve(outputFile)
  let same = process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b
  if (!same && fs.existsSync(a) && fs.existsSync(b)) {
    // realpath 认符号链接；dev/ino 认硬链接，也认大小写不敏感文件系统上的别名。
    same = fs.realpathSync(a) === fs.realpathSync(b)
    if (!same) {
      const sa = fs.statSync(a)
      const sb = fs.statSync(b)
      same = sa.dev === sb.dev && sa.ino === sb.ino
    }
  }
  if (same) throw new Error('输入和输出不能是同一个文件')
}

async function closeQuietly(stream) {
  if (!stream || stream.closed) return
  const closed = once(stream, 'close').catch(() => {})
  stream.destroy()
  await closed
}

// options.tempPath 只给测试用（模拟临时文件重名）；平时由进程号加随机串生成。
export async function convertJsonArrayToJsonl(inputFile, outputFile, options = {}) {
  assertDistinctFiles(inputFile, outputFile)
  const target = path.resolve(outputFile)
  const temp = options.tempPath
    ? path.resolve(options.tempPath)
    : path.join(path.dirname(target), `.${path.basename(target)}.${process.pid}-${randomBytes(4).toString('hex')}.tmp`)
  const decoder = new TextDecoder('utf-8', { fatal: true })
  let input = null
  let output = null
  let tempCreated = false // 只删这一次真正由我们建出来的临时文件；重名打开失败时，那个文件不是我们的
  // 顶层状态：before 还没见到 [；first 刚过 [；item 刚读完一题；comma 刚过逗号；done 数组已结束
  let state = 'before'
  let pieces = null // 正在读的这一题，按块存片段；null 表示不在题目里
  let depth = 0
  let inString = false
  let escaped = false
  let count = 0

  async function emit(text) {
    let question
    try { question = JSON.parse(text) } catch (error) { throw new Error(`第 ${count + 1} 题不是合法 JSON：${error.message}`) }
    if (output.errored) throw output.errored
    if (!output.write(jsonLine(question) + '\n')) await once(output, 'drain') // 等待期间写流出错，once 会抛出
    count++
  }

  async function consume(chunk) {
    let start = pieces ? 0 : -1
    for (let i = 0; i < chunk.length; i++) {
      const c = chunk[i]
      if (pieces) {
        if (inString) {
          if (escaped) escaped = false
          else if (c === BACKSLASH) escaped = true
          else if (c === '"') inString = false
          continue
        }
        if (c === '"') inString = true
        else if (c === '{' || c === '[') depth++
        else if (c === '}' || c === ']') {
          depth--
          if (depth === 0) {
            pieces.push(chunk.slice(start, i + 1))
            const text = pieces.join('')
            pieces = null
            start = -1
            state = 'item'
            await emit(text)
          }
        }
        continue
      }
      if (JSON_SPACE.has(c)) continue
      if (state === 'before') {
        if (c === '[') { state = 'first'; continue }
        throw new Error('顶层必须是 JSON 数组')
      }
      if (state === 'first' || state === 'comma') {
        if (c === '{') { pieces = []; start = i; depth = 1; inString = false; escaped = false; continue }
        if (c === ']' && state === 'first') { state = 'done'; continue }
        throw new Error(state === 'first' ? '数组的第一个元素必须是题目对象' : '逗号后面必须是下一个题目对象')
      }
      if (state === 'item') {
        if (c === ',') { state = 'comma'; continue }
        if (c === ']') { state = 'done'; continue }
        throw new Error('两道题之间只能用一个逗号分隔')
      }
      throw new Error('顶层数组结束后还有多余内容')
    }
    if (pieces && start >= 0) pieces.push(chunk.slice(start))
  }

  try {
    // 先确认输出能打开（目录不存在、没有权限在这里就报错），再开始读输入。
    output = fs.createWriteStream(temp, { flags: 'wx' })
    output.on('error', () => {}) // 错误统一经 once / finished / errored 取出，不让它变成未处理的事件
    await once(output, 'open')
    tempCreated = true
    input = fs.createReadStream(inputFile, { highWaterMark: 1 << 20 })
    for await (const buffer of input) {
      if (output.errored) throw output.errored // 写入已经出错，就别再读下一块
      await consume(decoder.decode(buffer, { stream: true }))
    }
    await consume(decoder.decode()) // 结尾残缺的多字节字符在这里报错
    if (state !== 'done') throw new Error('JSON 文件不完整：顶层数组没有正常结束')
    output.end()
    await finished(output)
    fs.renameSync(temp, target)
    return count
  } catch (caught) {
    let error = caught
    if (error instanceof TypeError && error.code === 'ERR_ENCODING_INVALID_ENCODED_DATA') {
      error = new Error('输入不是合法的 UTF-8')
    }
    if (input) input.destroy()
    await closeQuietly(output)
    if (tempCreated) {
      try {
        fs.rmSync(temp, { force: true })
      } catch (cleanup) {
        // 保留原来的错误，清理失败只作补充
        error.message += `（另外，临时文件 ${temp} 没删掉：${cleanup.message}）`
      }
    }
    throw error
  }
}

const invoked = isMainModule(import.meta.url)
if (invoked) {
  const [input, output, extra] = process.argv.slice(2)
  if (!input || !output || extra) {
    console.error('用法: node tools/longmemeval-to-jsonl.mjs <输入.json> <输出.jsonl>')
    process.exitCode = 2
  } else {
    convertJsonArrayToJsonl(input, output).then(count => {
      console.log(`转换 ${count} 题 -> ${output}`)
    }).catch(error => {
      console.error(`转换失败：${error.message}`)
      process.exitCode = 1
    })
  }
}
