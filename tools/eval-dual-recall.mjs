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
const embed = localEmbedder(Number(process.env.WHALE_EMBED_PORT), process.env.WHALE_EMBED_MODEL)
const root = tmpDir('whale-dual-eval-')
try {
  const { memoryDir } = buildCorpus(root, { experiences, operations: [] })
  let hits = 0, positives = 0, negatives = 0, falseRecall = 0
  for (const c of cases) {
    const out = await recallDual(memoryDir, c.query, { port, embed, context: c.prev || '' })
    const id = out.items[0]?.id || null
    if (c.expect) { positives++; if (id === c.expect) hits++ }
    else { negatives++; if (id) falseRecall++ }
    console.log(JSON.stringify({ case: c.id, expected: c.expect, got: id }))
  }
  console.log(JSON.stringify({ split, vectors: process.env.WHALE_EMBED_MODEL || 'corpus-ppmi', hits, positives, falseRecall, negatives }))
} finally { safeRemove(root) }
