// search-dialogue-neighbor 测试的造库工具：写进系统临时目录，跑完就删。
import fs from 'node:fs'
import path from 'node:path'
import { tmp } from './_memory-search-helpers.mjs'
import { setSealed } from '../packages/core/lib/self-experience.js'
import { searchMemory } from '../packages/core/lib/memory-search.js'

export const rec = (id, text, sec) => {
  const at = new Date(Date.parse('2026-03-01T10:00:00.000Z') + sec * 1000).toISOString()
  return { id, at, day: at.slice(0, 10), source: 'chat', kind: '其它', weight: 'normal', status: 'kept',
    then: { text, scene: '', thought: '', feeling: [], quote: null, state: { at } }, later: [] }
}
export function sandbox(t, rows, { seal = [] } = {}) {
  const dir = tmp(t)
  fs.writeFileSync(path.join(dir, 'self-experience.jsonl'), rows.map(r => JSON.stringify(r)).join('\n') + '\n')
  for (const id of seal) setSealed(dir, { id, sealed: true })
  return dir
}
export const search = (dir, query, options = {}) => searchMemory(dir, query, { allows: () => true, ...options })
