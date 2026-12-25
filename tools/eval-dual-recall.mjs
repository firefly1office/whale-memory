import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { buildCorpus, ROOT } from './lib/eval-v2-corpus.mjs'
import { loadAll } from '../packages/core/lib/self-experience.js'
import { localEmbedder, recallDual } from '../packages/core/lib/dual-recall.js'
import { readEnv } from '../packages/core/lib/env.js'
import { tmpDir, safeRemove } from '../tests/_safety.mjs'

const split = process.argv[2] || 'smoke'
const files = {
  smoke: 'recall-premise-smoke', v3: 'recall-blind-v3', v4: 'recall-pairs-v4',
  layers: 'recall-layer-sources', temporal: 'recall-temporal-sources'
}
if (!Object.hasOwn(files, split)) throw Error('choose ' + Object.keys(files).join(', '))
const base = path.join(ROOT, 'eval', files[split])
const raw = fs.readFileSync(base + '.json', 'utf8').replace(/\r\n/g, '\n')
const checksum = fs.readFileSync(base + '.sha256', 'utf8').trim().split(/\s+/)[0]
if (crypto.createHash('sha256').update(raw).digest('hex') !== checksum) throw Error('fixture digest mismatch')
const { cases, experiences, operations = [] } = JSON.parse(raw)
const port = Number(readEnv('LOCAL_RECALL_PORT'))
const workers = Number(readEnv('EVAL_WORKERS') || 1)
if (!Number.isInteger(workers) || workers < 1 || workers > 4) throw Error('choose 1 to 4 evaluation workers')
const embed = localEmbedder(Number(readEnv('EMBED_PORT')), readEnv('EMBED_MODEL'))
const root = tmpDir('whale-dual-eval-')
try {
  const { memoryDir } = buildCorpus(root, { experiences, operations })
  const sourceFields = new Map()
  if (split === 'layers' || split === 'temporal') {
    for (const c of cases.filter(c => c.expect != null)) {
      const row = loadAll(memoryDir, { asOf: c.asOf }).find(row => row.id === c.expect)
      const parts = c.source?.replace(/\[(\d+)\]/g, '.$1').split('.')
      const field = parts?.reduce((value, key) => value?.[key], row)
      if (typeof c.contains !== 'string' || !c.contains.trim() || typeof field !== 'string' || !field.includes(c.contains)) {
        throw Error('missing reference passage for ' + c.id)
      }
      sourceFields.set(c.id, field)
    }
  }
  const positives = cases.filter(c => c.expect != null).length
  const negatives = cases.length - positives
  let hits = 0, falseRecall = 0, retries = 0, errors = 0
  const queue = cases.values()
  async function worker() {
    for (const c of queue) {
      let out
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          out = await recallDual(memoryDir, c.query, { port, embed, context: c.prev || '', layer: c.layer, asOf: c.asOf })
          break
        } catch (error) {
          if (!/local judge returned HTTP 5\d\d/.test(error.message)) throw error
          if (!attempt) retries++
        }
      }
      if (!out) {
        errors++
        console.log(JSON.stringify({ case: c.id, expected: c.expect, error: 'judge-unavailable' }))
        continue
      }
      const id = out.items[0]?.id || null
      const passage = out.items[0]?.passages[0]
      const supported = !c.source || (passage?.source === c.source && typeof passage.text === 'string' &&
        passage.text.includes(c.contains) && sourceFields.get(c.id)?.includes(passage.text) === true)
      if (c.expect != null && id === c.expect && supported) hits++
      if (c.expect == null && id) falseRecall++
      console.log(JSON.stringify({ case: c.id, expected: c.expect, got: id, route: out.route,
        ...(c.source ? { expectedSource: c.source, returnedSource: passage?.source, supported } : {}) }))
    }
  }
  const finished = await Promise.allSettled(Array.from({ length: workers }, worker))
  const failed = finished.find(result => result.status === 'rejected')
  if (failed) throw failed.reason
  console.log(JSON.stringify({ split, workers, vectors: readEnv('EMBED_MODEL') || 'corpus-ppmi', hits, positives, falseRecall, negatives, retries, errors }))
  if (errors) process.exitCode = 1
} finally { safeRemove(root) }
