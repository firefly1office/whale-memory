import fs from 'node:fs'

// 追加一行：末尾没换行先补一个（和各事件模块的写法一致）
export function appendLine(file, value) {
  const fd = fs.openSync(file, 'a+')
  try {
    const size = fs.fstatSync(fd).size
    let separator = ''
    if (size) {
      const last = Buffer.alloc(1)
      fs.readSync(fd, last, 0, 1, size - 1)
      if (last[0] !== 10) separator = '\n'
    }
    fs.writeFileSync(fd, separator + JSON.stringify(value) + '\n', 'utf8')
  } finally {
    fs.closeSync(fd)
  }
}
