// CLI、MCP、本机服务几个入口收东西时共用的规矩：字节怎么变成字。只做判断和转换，不碰记忆文件。

// 不是 UTF-8 就当场不收。按 UTF-8 硬解会把坏字节换成 U+FFFD（�），JSON 照样合法，
// 乱码就当成「当时」写进去了，而当时写下的改不了，原话找不回来。
// BOM 原样留着：要不要去掉，由各入口自己定。
const UTF8 = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
export const NOT_UTF8 = 'The input is not valid UTF-8, so nothing was read from it. Send it as UTF-8.（收到的不是 UTF-8 编码，没有处理。请改用 UTF-8 发送。）'

// 写了 --data 却是空的，多半是脚本里 --data "$DIR" 的变量没设。退回默认位置就会写进、列出另一个库，所以报错。
export const BLANK_DATA = '--data is empty. Give the data root, or leave --data out to use the default location.（--data 是空的。写上数据根目录；想用默认位置，就整个去掉 --data。）'

/** 严格按 UTF-8 解码；不是 UTF-8 时返回 null。 */
export function decodeUtf8(bytes) {
  try { return UTF8.decode(bytes) } catch { return null }
}

/**
 * 一行一条：只按 \n 切，每行的原字节交给 onLine（\r\n 的 \r 留在行尾，JSON 当空白）。
 * 不用 node:readline：它把 U+2028、U+2029 也当换行，而这两个字符在 JSON 字符串里可以原样出现，
 * 一条合法的消息会被劈成两半。\n 这个字节不会出现在别的字的 UTF-8 编码里，所以先切行、再解码。
 */
export function eachLine(input, onLine) {
  let parts = []
  const flush = () => { const line = Buffer.concat(parts); parts = []; onLine(line) }
  input.on('data', (chunk) => {
    let rest = Buffer.from(chunk)
    for (let i = rest.indexOf(10); i >= 0; i = rest.indexOf(10)) {
      parts.push(rest.subarray(0, i))
      rest = rest.subarray(i + 1)
      flush()
    }
    if (rest.length) parts.push(rest)
  })
  input.on('end', () => { if (parts.length) flush() })
}
