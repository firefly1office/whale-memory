import fs from 'node:fs'
import * as sealEvents from '../packages/core/lib/seal-events.js'
import { checkSealStorage } from '../packages/core/lib/seal-storage.js'

const dir = process.argv.slice(2).find((arg) => !arg.startsWith('--'))
try {
  if (!dir || !fs.statSync(dir, { throwIfNoEntry: false })?.isDirectory()) {
    console.error('Provide an existing memory directory.（请指定已有的记忆目录。）node tools/check-seal-storage.mjs <memory-dir>')
    process.exit(2)
  }
  const got = checkSealStorage(dir, { useCache: false })
  // 默认读路径没有 SQLite 时跳过比对，单独核对仍要数封存日志里的坏行。
  if (!got.present) {
    const file = sealEvents.readAll(dir)
    got.jsonl = file.rows
    got.bad = file.bad
  }
  console.log(JSON.stringify({ present: got.present, relation: got.relation, jsonl: got.jsonl.length, store: got.store.length, bad: got.bad || 0, storeBad: got.storeBad || 0 }))
  if (got.relation === 'jsonl-prefix' || got.relation === 'diverged' || got.bad || got.storeBad) process.exit(1)
} catch (error) {
  console.error('Cannot verify seal history.（无法核对封存历史。）', error?.code || 'CHECK_FAILED')
  process.exit(1)
}
