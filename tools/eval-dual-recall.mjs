import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { buildCorpus, ROOT } from './lib/eval-v2-corpus.mjs'
import { localEmbedder, recallDual } from '../packages/core/lib/dual-recall.js'
import { tmpDir, safeRemove } from '../tests/_safety.mjs'

const split = process.argv[2] || 'smoke'
const files = { smoke: 'recall-premise-smoke', v3: 'recall-blind-v3' }
if (!Object.hasOwn(files, split)) throw Error('choose smoke or v3')
const base = path.join(ROOT, 'eval', files[split])
const raw = fs.readFileSync(base + '.json', 'utf8').replace(/\r\n/g, '\n')
const checksum = fs.readFileSync(base + '.sha256', 'utf8').trim().split(/\s+/)[0]
if (crypto.createHash('sha256').update(raw).digest('hex') !== checksum) throw Error('fixture digest mismatch')
const { cases, experiences } = JSON.parse(raw)
const port = Number(process.env.WHALE_LOCAL_RECALL_PORT)
const workers = Number(process.env.WHALE_EVAL_WORKERS || 1)
if (!Number.isInteger(workers) || workers < 1 || workers > 4) throw Error('choose 1 to 4 evaluation workers')
const embed = localEmbedder(Number(process.env.WHALE_EMBED_PORT), process.env.WHALE_EMBED_MODEL)
const root = tmpDir('whale-dual-eval-')
try {
  const { memoryDir } = buildCorpus(root, { experiences, operations: [] })
  let hits = 0, positives = 0, negatives = 0, falseRecall = 0, retries = 0, errors = 0
  const queue = cases.values()
  async function worker() {
    for (const c of queue) {
      let out
      for (let attempt = 0; attempt < 2; attempt++) {
        try {
          out = await recallDual(memoryDir, c.query, { port, embed, context: c.prev || '' })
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
      if (c.expect) { positives++; if (id === c.expect) hits++ }
      else { negatives++; if (id) falseRecall++ }
      console.log(JSON.stringify({ case: c.id, expected: c.expect, got: id, route: out.route }))
    }
  }
  const finished = await Promise.allSettled(Array.from({ length: workers }, worker))
  const failed = finished.find(result => result.status === 'rejected')
  if (failed) throw failed.reason
  console.log(JSON.stringify({ split, workers, vectors: process.env.WHALE_EMBED_MODEL || 'corpus-ppmi', hits, positives, falseRecall, negatives, retries, errors }))
  if (errors) process.exitCode = 1
} finally { safeRemove(root) }
