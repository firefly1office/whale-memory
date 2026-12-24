// 会改数据的运维命令用的参数解析（备份、恢复演练、两个迁移工具）。不认识的开关、写了两遍的、漏了值的、多出来的词，
// 都报错停下：悄悄忽略的话，--data B 退回当前目录就改错了库，backup --dry-run 会真打一份、真删旧的。

/** values：后面要跟值的（--data B 和 --data=B 都行）；switches：不带值的。返回 { 名字: 值 或 true }；--help 和 -h 总是认，返回 { help: true } */
export function parseFlags(argv, { values = [], switches = [] }) {
  if (argv.includes('--help') || argv.includes('-h')) return { help: true }
  const out = {}
  const known = [...values, ...switches].map((k) => '--' + k).join(' ')
  for (let i = 0; i < argv.length; i += 1) {
    const [, name, , inline] = /^--([^=]+)(=([^]*))?$/.exec(argv[i]) || []
    if (!name) throw new Error('Unexpected argument: ' + argv[i] + '（多出来的参数：' + argv[i] + '。认得的：' + known + '）')
    if (Object.hasOwn(out, name)) throw new Error('--' + name + ' is given more than once（--' + name + ' 写了不止一次）')
    if (switches.includes(name)) {
      if (inline !== undefined) throw new Error('--' + name + ' takes no value（--' + name + ' 后面不带值）')
      out[name] = true
    } else if (values.includes(name)) {
      const next = argv[i + 1]
      const value = inline !== undefined ? inline : next !== undefined && !next.startsWith('--') ? argv[(i += 1)] : ''
      if (!value.trim()) throw new Error('--' + name + ' needs a value（--' + name + ' 后面要写值）')
      out[name] = value
    } else throw new Error('Unknown option --' + name + '（不认识的参数 --' + name + '；认得的：' + known + '）')
  }
  return out
}
