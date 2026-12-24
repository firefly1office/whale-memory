// 会改数据的运维命令用的参数解析（备份、恢复演练、两个迁移工具）。不认识的开关、前后写得不一样的、漏了值的、多出来的词，
// 都报错停下：悄悄忽略的话，--data B 退回当前目录就改错了库，backup --dry-run 会真打一份、真删旧的。
// 加了也不改变结果的开关照收（备份的 --json、迁移的 --dry-run）：写在定时任务里的旧命令不能因为它们就不备份了。

/** values：后面要跟值的（--data B 和 --data=B 都行）；switches：不带值的。返回 { 名字: 值 或 true }；--help 和 -h 总是认，返回 { help: true } */
export function parseFlags(argv, { values = [], switches = [] }) {
  if (argv.includes('--help') || argv.includes('-h')) return { help: true }
  const out = {}
  const known = [...values, ...switches].map((k) => '--' + k).join(' ')
  const put = (name, value) => {
    if (Object.hasOwn(out, name) && out[name] !== value) throw new Error('--' + name + ' has conflicting values（--' + name + ' 写了两次，值不一样；留一个）')
    out[name] = value
  }
  for (let i = 0; i < argv.length; i += 1) {
    const [, name, , inline] = /^--([^=]+)(=([^]*))?$/.exec(argv[i]) || []
    if (!name) throw new Error('Unexpected argument: ' + argv[i] + '. Write it as --name value; accepted: ' + known + '（多出来的参数：' + argv[i] + '。要写成 --名字 值；认得的：' + known + '）')
    if (switches.includes(name)) {
      if (inline !== undefined) throw new Error('--' + name + ' takes no value; write just --' + name + '（--' + name + ' 后面不带值，只写 --' + name + '）')
      put(name, true)
    } else if (values.includes(name)) {
      const next = argv[i + 1]
      const value = inline !== undefined ? inline : next !== undefined && !next.startsWith('--') ? argv[(i += 1)] : ''
      if (!value.trim()) throw new Error('--' + name + ' needs a value（--' + name + ' 后面要写值）')
      put(name, value)
    } else throw new Error('Unknown option --' + name + '. Nothing was done; remove it and run again. Accepted: ' + known + '（不认识的参数 --' + name + '，什么都没做；去掉它再跑。认得的：' + known + '）')
  }
  return out
}
