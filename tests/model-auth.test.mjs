import assert from 'node:assert/strict'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'
import { modelHeaders } from '../packages/core/lib/model-auth.js'

const KEYS = ['THEN_LATER_LOCAL_RECALL_PORT', 'THEN_LATER_LOCAL_RECALL_TOKEN', 'LOCALAPPDATA']

function withEnv(t, env) {
  const saved = Object.fromEntries(KEYS.map(k => [k, process.env[k]]))
  t.after(() => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  })
  for (const k of KEYS) delete process.env[k]
  Object.assign(process.env, env)
}

test('令牌只发给 THEN_LATER_LOCAL_RECALL_PORT 指定的端口', t => {
  withEnv(t, { THEN_LATER_LOCAL_RECALL_PORT: '8080', THEN_LATER_LOCAL_RECALL_TOKEN: 'abc' })
  assert.equal(modelHeaders(8080).Authorization, 'Bearer abc')
  assert.equal(modelHeaders(8081).Authorization, undefined)
})

test('没设令牌就不带鉴权头，任何端口都不去读本机文件', t => {
  withEnv(t, { THEN_LATER_LOCAL_RECALL_PORT: '18473', LOCALAPPDATA: path.join(os.tmpdir(), 'whale-no-such-dir') })
  assert.deepEqual(modelHeaders(18473), { 'Content-Type': 'application/json' })
})

test('只设令牌不设端口时不发令牌', t => {
  withEnv(t, { THEN_LATER_LOCAL_RECALL_TOKEN: 'abc' })
  assert.equal(modelHeaders(18473).Authorization, undefined)
})
