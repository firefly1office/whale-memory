// 旧包名留的一层壳，由 tools/old-packages.mjs 生成。东西都在 then-later 里。
import { load } from '../then-later.mjs'

export const { generateTokenFile } = await load('bin/private-token.mjs')
