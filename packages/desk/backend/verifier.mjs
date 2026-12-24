// 阶段 A 施工：真正只读的核验逻辑。
// 输入：只读路径、临时解密材料、机会前已验证状态、本机会有效写入操作（含内部真实参数与 operationId）。
// 不信任执行器提供的最终列表；用独立实现从机会前状态重算，再与静止密文库逐字比对。
import { argsHash, cleanTitle, cleanText, cleanItemId } from './core/util.js'
import { readClosedVault, snapshotRelevantFiles, vaultFiles } from './read-only.mjs'

const clone = (x) => JSON.parse(JSON.stringify(x))
const initialState = () => ({ items: {}, receipts: {}, nextSeq: 1 })
const head = (item) => item.versions[item.versions.length - 1]
const norm = (state) => {
  const receipts = Object.fromEntries(Object.keys(state.receipts ?? {}).sort().map((k) => [k, state.receipts[k]]))
  return { ...clone(state), receipts }
}
const statuses = new Set(['active', 'paused', 'done'])

function apply(expected, op) {
  const kind = op.kind
  const args = op.args
  const operationId = op.operationId
  const state = expected.state
  if (typeof operationId !== 'string' || !operationId) return 'bad_operation'
  if (state.receipts[operationId]) return 'operation_duplicate'
  if (kind === 'workspace_create') {
    const title = cleanTitle(args.title)
    const text = cleanText(args.text)
    if (title === null || text === null) return 'bad_args'
    const itemId = op.itemId
    if (!itemId || !cleanItemId(itemId)) return 'missing_item_id'
    if (state.items[itemId]) return 'duplicate_item'
    state.items[itemId] = {
      title, status: 'active', version: 1, seq: state.nextSeq,
      versions: [{ revision: 1, text, operationId }],
    }
    state.nextSeq += 1
    state.receipts[operationId] = {
      kind, argsHash: argsHash(kind, { ...args, operationId }),
      data: { itemId, revision: 1, version: 1, status: 'active' },
    }
    return null
  }
  if (kind === 'workspace_save') {
    const item = state.items[args.itemId]
    if (!item) return 'missing_item'
    if (cleanText(args.text) === null) return 'bad_args'
    const current = head(item)
    if (item.status !== 'active') return 'inactive'
    if (args.baseVersion !== item.version || args.baseRevision !== current.revision) return 'conflict'
    if (args.text === current.text) {
      state.receipts[operationId] = {
        kind, argsHash: argsHash(kind, { ...args, operationId }),
        data: { itemId: args.itemId, revision: current.revision, version: item.version, status: item.status, unchanged: true },
      }
      return null
    }
    const next = { revision: current.revision + 1, text: args.text, operationId }
    item.versions.push(next)
    item.version += 1
    state.receipts[operationId] = {
      kind, argsHash: argsHash(kind, { ...args, operationId }),
      data: { itemId: args.itemId, revision: next.revision, version: item.version, status: item.status, unchanged: false },
    }
    return null
  }
  if (kind === 'workspace_set_status') {
    const item = state.items[args.itemId]
    if (!item) return 'missing_item'
    if (!statuses.has(args.status)) return 'bad_args'
    if (args.baseVersion !== item.version) return 'conflict'
    const legal = (item.status === 'active' && (args.status === 'paused' || args.status === 'done')) ||
      ((item.status === 'paused' || item.status === 'done') && args.status === 'active')
    if (!legal) return 'bad_status'
    item.status = args.status
    item.version += 1
    state.receipts[operationId] = {
      kind, argsHash: argsHash(kind, { ...args, operationId }),
      data: { itemId: args.itemId, revision: head(item).revision, version: item.version, status: args.status },
    }
    return null
  }
  return 'unknown_operation'
}

export function verifySealed({ paths, keyBase64, scope, before, operations }) {
  const expectedOps = Array.isArray(operations) ? operations : []
  const opCount = expectedOps.length
  const reasons = []
  let files = null
  let snapBefore = null
  let snapAfterRead = null
  let epoch = null
  let value = null
  try {
    files = vaultFiles(paths)
    snapBefore = snapshotRelevantFiles(files)
    const got = readClosedVault({
      root: paths.root, control: paths.control, replica: paths.replica,
      key: Buffer.from(keyBase64, 'base64'), scope,
    })
    epoch = got.epoch
    value = got.value
  } catch (e) {
    const msg = String((e && e.message) || e)
    const map = {
      hot_journal: 'hot_journal', unavailable: 'missing_file',
      pair_mismatch: 'pair_mismatch', signature_mismatch: 'signature_mismatch',
      tag_mismatch: 'tag_mismatch', format_mismatch: 'format_mismatch',
    }
    reasons.push(map[msg] ?? (/ENOENT|no such file/i.test(msg) ? 'missing_file' : 'unreadable'))
  }
  try { if (files) snapAfterRead = snapshotRelevantFiles(files) } catch {}
  const unchangedDuring = snapBefore && snapAfterRead
    ? JSON.stringify(snapBefore) === JSON.stringify(snapAfterRead) : false

  // 未知计数语义：不能取得可认证的封闭快照时，全部期望操作计 still_unknown；
  // 可读但未关闭（epoch 非空）时也不能确认任何操作的最终状态；期望重建失败时同理。
  let categories = new Array(opCount).fill('still_unknown')
  let stateMatched = false
  if (value) {
    if (epoch !== '') {
      reasons.push('epoch_open')
    } else {
      const actual = value
      const pending = actual.pending ?? {}
      const pendingIds = Object.keys(pending)
      const classified = []
      for (const op of expectedOps) {
        const id = op.operationId
        classified.push(
          Object.hasOwn(actual.state.receipts ?? {}, id) ? 'confirmed'
            : Object.hasOwn(pending, id) ? 'staged'
              : Object.hasOwn(actual.state.discarded ?? {}, id) ? 'discarded'
                : 'absent'
        )
      }
      const expected = { state: norm(before ? clone(before) : initialState()) }
      let applyError = null
      if (!Array.isArray(operations)) applyError = 'missing_operations'
      for (const op of expectedOps) {
        if (applyError) break
        const err = apply(expected, op)
        if (err) applyError = err
      }
      if (pendingIds.length) reasons.push('pending_present')
      if (idMismatch(actual.state, expectedOps)) reasons.push('operation_id_mismatch')
      if (applyError) reasons.push('expected_invalid:' + applyError)
      if (!pendingIds.length && !applyError &&
          JSON.stringify(norm(actual.state)) === JSON.stringify(norm(expected.state))) {
        stateMatched = true
      } else if (!pendingIds.length && !applyError) {
        reasons.push('state_mismatch')
      }
      if (Object.keys(actual.state).some((k) => !['items', 'receipts', 'nextSeq', 'discarded'].includes(k)))
        reasons.push('unexpected_state_field')
      categories = classified
    }
  }
  if (!unchangedDuring) reasons.push('files_changed')
  let snapAfter = null
  try { if (files) snapAfter = snapshotRelevantFiles(files) } catch {}
  const filesStable = snapBefore && snapAfter
    ? JSON.stringify(snapBefore) === JSON.stringify(snapAfter) : false
  if (!filesStable) reasons.push('files_changed_after')
  const uncertain = new Set([
    'unreadable', 'missing_file', 'hot_journal', 'epoch_open', 'files_changed',
    'files_changed_after', 'pending_present', 'missing_operations',
  ])
  const unique = [...new Set(reasons)]
  let verdict
  if (!value) verdict = 'indeterminate'
  else if (unique.some((r) => uncertain.has(r) || r.startsWith('expected_invalid:'))) verdict = 'indeterminate'
  else if (unique.length) verdict = 'mismatch'
  else verdict = stateMatched ? 'match' : 'indeterminate'
  return {
    verdict,
    reasons: unique,
    categories,
    counts: {
      confirmed: categories.filter((x) => x === 'confirmed').length,
      staged: categories.filter((x) => x === 'staged').length,
      discarded: categories.filter((x) => x === 'discarded').length,
      absent: categories.filter((x) => x === 'absent').length,
      still_unknown: categories.filter((x) => x === 'still_unknown').length,
    },
    filesStable,
    operations: opCount,
  }
}

function idMismatch(state, operations) {
  if (!operations) return false
  for (const op of operations) {
    const r = state.receipts?.[op.operationId]
    if (r && r.kind !== op.kind) return true
  }
  return false
}
