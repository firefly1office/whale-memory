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
