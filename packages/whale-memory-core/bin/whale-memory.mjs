#!/usr/bin/env node
// 旧包名留的一层壳，由 tools/old-packages.mjs 生成。东西都在 then-later 里。
import { isMainModule, load } from '../then-later.mjs'

export const { COMMANDS, MEMORY_COMMANDS, main } = await load('bin/cli.mjs')

if (isMainModule(import.meta.url)) {
  const args = process.argv.slice(2)
  if ([undefined, 'help', '--help', '-h'].includes(args[0])) console.log('whale-memory is now called then-later. This command still works: type whale-memory where the help says then-later.\n（whale-memory 改名叫 then-later 了。旧命令照样能用：下面写着 then-later 的地方，敲 whale-memory 也一样。）\n')
  await main(args)
}
