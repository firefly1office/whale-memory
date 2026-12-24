// CLI、MCP、本机服务几个入口收东西时共用的规矩：字节怎么变成字，参数对不对得上。只做判断和转换，不碰记忆文件。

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

// ── 工具参数 ────────────────────────────────────────────────────────────
const typeOf = (v) => (v === null ? 'null' : Array.isArray(v) ? 'array' : typeof v)
const charCount = (s) => { let n = 0; for (const _ of s) n += 1; return n }   // 按字（码点）数，不按 UTF-16 单元

/**
 * 按工具表里用到的那一小块 JSON Schema 校验：object（properties / required / additionalProperties:false）、
 * string（maxLength，按字数）/ number / boolean / array（items）/ enum。返回第一处不符的说明，全对返回 ''。
 * 只为挡住「字段名拼错被悄悄忽略」「类型给错」「长得离谱」，不是通用校验器。
 */
export function validateArgs(schema, value, where = 'arguments') {
  if (!schema || typeof schema !== 'object') return ''
  if (schema.enum && !schema.enum.includes(value)) return where + ' must be one of ' + schema.enum.join(' / ') + '（只能是 ' + schema.enum.join(' / ') + '）'
  const want = schema.type
  if (want === 'object') {
    if (typeOf(value) !== 'object') return where + ' must be an object（要是对象）'
    const props = schema.properties || {}
    for (const key of Object.keys(value)) {
      if (!Object.prototype.hasOwnProperty.call(props, key)) {
        if (schema.additionalProperties === false) return 'Unknown field ' + where + '.' + key + '（不认识的字段 ' + key + '；可用：' + Object.keys(props).join(' / ') + '）'
        continue
      }
      const problem = validateArgs(props[key], value[key], where + '.' + key)
      if (problem) return problem
    }
    for (const key of schema.required || []) {
      if (!Object.prototype.hasOwnProperty.call(value, key)) return 'Missing ' + where + '.' + key + '（缺少 ' + key + '）'
    }
    return ''
  }
  if (want === 'array') {
    if (!Array.isArray(value)) return where + ' must be an array（要是数组）'
    for (let i = 0; i < value.length; i += 1) {
      const problem = validateArgs(schema.items, value[i], where + '[' + i + ']')
      if (problem) return problem
    }
    return ''
  }
  if (want === 'number') return typeof value === 'number' && Number.isFinite(value) ? '' : where + ' must be a number（要是数字）'
  if (want === 'string') {
    if (typeof value !== 'string') return where + ' must be a string（类型要是 string）'
    const max = schema.maxLength
    // 先比 UTF-16 长度（码点数不会比它多），超了才真去数字
    if (typeof max === 'number' && value.length > max && charCount(value) > max) return where + ' is too long: at most ' + max + ' characters（太长了：最多 ' + max + ' 个字）'
    return ''
  }
  if (want === 'boolean') return typeof value === 'boolean' ? '' : where + ' must be a boolean（类型要是 boolean）'
  return ''
}

/** 去掉工具表里有、值却是 null 的字段（往对象里面也去）。不少客户端会把没填的可选参数补成 null。 */
export function withoutNulls(schema, value) {
  if (schema?.type !== 'object' || typeOf(value) !== 'object') return value
  const known = (key) => Object.hasOwn(schema.properties || {}, key)
  return Object.fromEntries(Object.entries(value)
    .filter(([key, v]) => !(v === null && known(key)))
    .map(([key, v]) => [key, known(key) ? withoutNulls(schema.properties[key], v) : v]))
}
