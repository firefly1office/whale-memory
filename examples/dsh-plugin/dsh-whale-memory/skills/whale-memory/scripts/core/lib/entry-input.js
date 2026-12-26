// CLI、MCP、本机服务几个入口收东西时共用的规矩：字节怎么变成字，开关和参数对不对得上。只做判断和转换，不碰记忆文件。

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
 * string（maxLength，按字数）/ number / integer / boolean / array（items）/ enum。返回第一处不符的说明，全对返回 ''。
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
  if (want === 'integer') {
    if (!Number.isSafeInteger(value)) return where + ' must be an integer（要是整数）'
    if (value < schema.minimum || value > schema.maximum) return where + ' is out of range（整数超出范围）'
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

// ── 命令行开关 ──────────────────────────────────────────────────────────
// 各种横线：半角减号、连字符、长短破折号、减号、全角减号……只有两个半角减号开头才是开关
const DASH_LIKE = /^[-\u2010-\u2015\u2212\u2043\uFE58\uFE63\uFF0D]+/

// MCP 和本机服务没有位置参数：每个参数要么是认得的 --开关，要么是紧跟在开关后面的值。
// 拼错（--read-only）、单横线（-readonly）、长破折号（—readonly）、全角（－－readonly）、
// 少了横线（readonly=true）、同一个开关写两次——都直接报错。悄悄忽略任何一个，都可能等于把写工具放开。
export function checkArgShape(argv, known, program) {
  const dashed = () => new Error('Options start with two ASCII hyphens (--). Use --name=value for ambiguous values（开关要用两个半角减号 -- 开头，容易混淆的值请用 --名字=值）')
  const options = new Map()
  for (let i = 0; i < argv.length; i += 1) {
    const a = String(argv[i])
    if (!a.startsWith('--')) {
      if (DASH_LIKE.test(a)) throw dashed()
      throw new Error('Unexpected argument (' + program + ' takes no positional arguments)（多出来的参数，开关要写成 --名字 值）')
    }
    const name = a.slice(2).split('=')[0]
    if (!known.has(name)) throw new Error('Unknown option --' + name + '（不认识的参数 --' + name + '；可用：' + [...known].map((k) => '--' + k).join(' ') + '）')
    if (options.has(name)) throw new Error('--' + name + ' is given more than once（--' + name + ' 写了不止一次；只写一次）')
    let value = ''
    if (a.includes('=')) value = a.slice(name.length + 3)
    else if (argv[i + 1] !== undefined && !argv[i + 1].startsWith('--')) {
      value = argv[++i]
      // -notes 是路径；-readonly 和 readonly=true 可能是写错的安全开关。
      const key = value.replace(DASH_LIKE, '').split('=')[0]
      if ((DASH_LIKE.test(value) || value.includes('=')) && known.has(key)) throw dashed()
      if (DASH_LIKE.test(value) && !['data', 'token-file', 'lang'].includes(name)) throw dashed()
    } else if (name === 'lang' || name === 'host') throw new Error(missingValue(name))
    options.set(name, value)
  }
  return options
}

/** 记忆 CLI 每个命令认得的开关。加开关要同时改这里和帮助文字，tests/entry-input.test.mjs 会核。 */
export const CLI_FLAGS = Object.freeze({
  write: ['text', 'scene', 'feeling', 'thought', 'unfinished', 'quote', 'source', 'weight', 'kind', 'refs'],
  'memory-layers': ['layer', 'limit', 'as-of'],
  'recall-dual': ['port', 'model', 'query', 'embed-port', 'embed-model', 'layer', 'context', 'as-of'],
  'recall-local': ['port', 'model', 'query', 'review', 'context', 'limit', 'as-of'],
  detail: ['query', 'as-of', 'context'],
  recall: ['query', 'limit', 'mark', 'explain', 'mode', 'ranker', 'context', 'as-of', 'sealed'],
  read: ['from', 'to', 'limit', 'id', 'as-of', 'sealed'],
  changed: ['days', 'limit'],
  revise: ['id', 'thought', 'reason', 'feeling'],
  export: ['out'],
  import: ['from', 'force', 'allow-restoring-withdrawn-or-sealed'],
  purge: ['yes'],
  doctor: [],
  unfinished: ['id', 'state', 'note'],
  seal: ['id', 'note', 'dry-run'],
  unseal: ['id', 'note', 'dry-run'],
  recap: ['days', 'as-of'],
  link: ['from', 'to', 'reason'],
  chapter: ['name', 'from', 'to', 'note', 'id', 'as-of'],
  unsaid: ['chat', 'kind', 'text', 'reason', 'all', 'id'],
  imagined: ['chat', 'text', 'all', 'limit', 'before', 'id'],
  book: ['out', 'as-of', 'sealed', 'title'],
  waking: ['chat', 'peek'],
  memory: ['query', 'diary', 'limit'],
  prompt: ['text', 'reason', 'limit', 'version'],
  settings: ['json', 'reason']
})
export const CLI_GLOBAL_FLAGS = Object.freeze(['data', 'lang'])
const WITH_SUBCOMMAND = new Set(['chapter', 'unsaid', 'imagined', 'prompt', 'settings'])
const CLI_BOOLEAN = new Set(['mark', 'explain', 'sealed', 'force', 'allow-restoring-withdrawn-or-sealed', 'yes', 'dry-run', 'all', 'peek', 'diary'])

// 两个入口找命令、子命令时也得用同一条分词规则。
function takesNext(name, next, expectingWord) {
  return next !== undefined && !next.startsWith('--') &&
    (!expectingWord || !CLI_BOOLEAN.has(name) || next === 'true' || next === 'false')
}

export function positionalArgs(argv) {
  const bare = []
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (!a.startsWith('--')) bare.push(a)
    else if (!a.includes('=')) {
      const expectingWord = !bare.length || (bare.length === 1 && WITH_SUBCOMMAND.has(bare[0]))
      if (takesNext(a.slice(2), argv[i + 1], expectingWord)) i++
    }
  }
  return bare
}

export const missingValue = (name) => '--' + name + ' is missing a value（--' + name + ' 缺少参数值）'

/**
 * 按命令检查开关名和参数形状。文档核对只有占位值，实际执行还要由 parseCliArgs 检查取值。
 * 按命令分开核：revise --dry-run true 这种写法里开关是真有的，但这个命令没有预览，忽略它就是真写进去了。
 * 报错不原样带出多出来的词：正文没加引号，或者正文以 -- 开头，多出来的那段就是她写的话。
 */
export function checkCliArgs(argv, cmd) {
  const flags = [...CLI_FLAGS[cmd], ...CLI_GLOBAL_FLAGS]
  const options = new Map()
  let words = WITH_SUBCOMMAND.has(cmd) ? 2 : 1
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i]
    if (!a.startsWith('--')) {
      words -= 1
      if (words < 0) throw new Error('Unexpected extra argument (number ' + (i + 1) + '). Options look like --name value; put quotes around text with spaces.（多出来的参数（第 ' + (i + 1) + ' 个）：开关要写成 --名字 值，带空格的文字要加引号）')
      continue
    }
    const name = a.slice(2).split('=')[0]
    if (!flags.includes(name)) {
      const [en, zh] = /^[A-Za-z][\w-]{0,39}$/.test(name) ? ['--' + name, '--' + name] : ['(argument number ' + (i + 1) + ')', '第 ' + (i + 1) + ' 个参数']
      const known = flags.map((x) => '--' + x).join(' ')
      throw new Error('Unknown option ' + en + ' for ' + cmd + '. It accepts: ' + known + '（' + cmd + ' 不认识 ' + zh + '；可用：' + known + '）')
    }
    let value
    if (a.includes('=')) value = a.slice(name.length + 3)
    else if (takesNext(name, argv[i + 1], words > 0)) value = argv[++i]
    // 清库和允许已撤回的经历重新可见都要写明 true，免得误按。
    else if (CLI_BOOLEAN.has(name) && name !== 'yes' && name !== 'allow-restoring-withdrawn-or-sealed') value = 'true'
    else throw new Error(missingValue(name))
    if (options.has(name) && options.get(name) !== value) {
      throw new Error('--' + name + ' has conflicting values（--' + name + ' 的值前后不一致）')
    }
    options.set(name, value)
  }
  return options
}

export function parseCliArgs(argv, cmd) {
  const options = checkCliArgs(argv, cmd)
  for (const [name, value] of options) {
    if (CLI_BOOLEAN.has(name) && value !== 'true' && value !== 'false') {
      throw new Error('--' + name + ' must be true or false（--' + name + ' 只接受 true 或 false）')
    }
  }
  return options
}
