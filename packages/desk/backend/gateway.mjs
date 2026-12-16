// 阶段 A 施工：A-workspace 受信网关（只在本机隔离私有进程内使用）。
// 模型只拿临时句柄；内部编号、baseVersion/baseRevision、操作号由网关注入。
import { cleanTitle, cleanText } from './core/util.js'
import {
  WORK_ACTIONS, argsCommitment, digestJSON, isPlainObject, stableStringify,
} from './contracts.mjs'

const fail = (code, extra = {}) => ({ ok: false, code, ...extra })
const PAGE_SIZE = 5
const MAX_RESULT_BYTES = 200_000
const statuses = ['active', 'paused', 'done']

export function createGateway({
  desk, evidence, batchKey, pageSize = PAGE_SIZE, maxResultBytes = MAX_RESULT_BYTES,
  onEffect = () => {}, blocked = false,
}) {
  if (!desk || typeof desk.prepare !== 'function') throw new TypeError('desk required')
  if (!evidence || typeof evidence.record !== 'function') throw new TypeError('evidence required')
  if (!Buffer.isBuffer(batchKey) || batchKey.length < 16) throw new TypeError('batchKey required')

  const decisions = new Map()
  const delivered = new Map() // itemId -> {version, revision, status, decisionId}
  let pendingRead = null
  let snapshotId = 0
  let snapshot = null // { items: [{itemId,title,status}], handles: Map(handle->{itemId}), byItem: Map(itemId->handle) }
  let cursors = new Map()
  let currentEffect = null

  const serializeResult = (r) => {
    const s = JSON.stringify(r)
    return Buffer.byteLength(s, 'utf8')
  }
  const clearCreds = () => { delivered.clear(); pendingRead = null }

  function buildSnapshot(items) {
    snapshotId += 1
    const handles = new Map()
    const byItem = new Map()
    const clean = []
    for (const it of items) {
      const handle = `h${snapshotId}_${clean.length + 1}`
      handles.set(handle, { itemId: it.itemId })
      byItem.set(it.itemId, handle)
      clean.push({ itemId: it.itemId, title: it.title, status: it.status, handle })
    }
    snapshot = { items: clean, handles, byItem, id: snapshotId }
    cursors = new Map()
    return snapshot
  }

  function knownItems() {
    return snapshot ? snapshot.items.map((x) => ({ itemId: x.itemId, title: x.title, status: x.status })) : []
  }

  function upsertKnown(itemId, fields) {
    const items = knownItems()
    const idx = items.findIndex((x) => x.itemId === itemId)
    if (idx >= 0) items[idx] = { ...items[idx], ...fields }
    else items.push({ itemId, ...fields })
    return buildSnapshot(items)
  }

  function currentHandleFor(itemId) {
    return snapshot?.byItem.get(itemId) ?? null
  }

  function handleItem(handle) {
    if (!snapshot || typeof handle !== 'string') return null
    const h = snapshot.handles.get(handle)
    if (!h) return null
    const item = snapshot.items.find((x) => x.itemId === h.itemId)
    return item ? { itemId: h.itemId, item } : null
  }

  async function callDesk(name, args) {
    const prepared = desk.prepare(name, args)
    return { prepared, result: await prepared.run() }
  }

  async function writeAction(decisionId, action, args, runArgs, meta = {}) {
    const prepared = desk.prepare(action, runArgs)
    const operationId = prepared.operationId
    if (typeof operationId !== 'string') return fail('internal')
    // 先准备，后把关联（带批次密钥的承诺与操作号）持久到隔离证据区，再调用一次 run。
    const commitment = argsCommitment(batchKey, action, runArgs)
    evidence.record({
      type: 'prepared', decisionId, action, operationId, commitment,
      argsShape: Object.keys(args).sort(), itemId: runArgs.itemId ?? null,
    }, { sync: true })
    const result = await prepared.run()
    evidence.record({
      type: 'result', decisionId, action, operationId, ok: result.ok === true,
      code: result.ok ? null : result.code, revision: result.revision ?? null,
      version: result.version ?? null, unchanged: result.unchanged ?? null,
    })
    if (!result.ok) clearCreds()
    return { result, operationId }
  }

  function recordEffect(effect) {
    currentEffect = effect
    try { onEffect(effect) } catch {}
  }

  async function successWrite(action, result, itemId, extra = {}, snapshotFields = {}) {
    // 写入改变快照：旧句柄、游标、读证全部失效；只给本次动作返回新句柄。
    const items = knownItems()
    const idx = items.findIndex((x) => x.itemId === itemId)
    const entry = {
      itemId,
      title: snapshotFields.title ?? (idx >= 0 ? items[idx].title : ''),
      status: result.status ?? (idx >= 0 ? items[idx].status : 'active'),
    }
    if (idx >= 0) items[idx] = { ...items[idx], ...entry }
    else items.push(entry)
    buildSnapshot(items)
    clearCreds()
    return { ok: true, handle: currentHandleFor(itemId), ...extra }
  }

  async function act(decisionId, action, args) {
    if (blocked) return fail('unresolved')
    if (typeof decisionId !== 'string' || !decisionId) return fail('invalid')
    const payloadHash = digestJSON({ action, args })
    if (decisions.has(decisionId)) {
      const prior = decisions.get(decisionId)
      if (prior.payloadHash !== payloadHash) return fail('operation_conflict')
      return prior.result
    }
    if (!WORK_ACTIONS.includes(action) || !isPlainObject(args)) return fail('invalid')
    let details = {}
    const finish = (result) => {
      decisions.set(decisionId, { payloadHash, result })
      try {
        onEffect({
          id: decisionId, action, ok: result.ok === true, code: result.ok ? null : result.code,
          handle: result.handle ?? details.handle ?? null,
          itemId: details.itemId ?? null,
          operationId: details.operationId ?? null,
          revision: result.revision ?? details.revision ?? null,
          version: result.version ?? details.version ?? null,
          status: result.status ?? details.status ?? null,
          unchanged: result.unchanged ?? details.unchanged ?? null,
          baseVersion: details.baseVersion ?? null,
          baseRevision: details.baseRevision ?? null,
          explicit: details.explicit ?? null,
          listCount: details.listCount ?? null,
        })
      } catch {}
      return result
    }
    try {
      if (action === 'workspace_list') {
        if (Object.keys(args).some((k) => k !== 'cursor')) return finish(fail('invalid'))
        if (args.cursor !== undefined) {
          if (typeof args.cursor !== 'string') return finish(fail('invalid'))
          const c = cursors.get(args.cursor)
          if (!c || c.snapshotId !== snapshot?.id) return finish(fail('invalid'))
          const page = snapshot.items.slice(c.offset, c.offset + pageSize)
          const nextOffset = c.offset + page.length
          let nextCursor
          if (nextOffset < snapshot.items.length) {
            nextCursor = `c${snapshot.id}_${nextOffset + 1}`
            cursors.set(nextCursor, { snapshotId: snapshot.id, offset: nextOffset })
          }
          const result = { ok: true, items: page.map((x) => ({ handle: x.handle, title: x.title, status: x.status })), ...(nextCursor ? { nextCursor } : {}) }
          if (serializeResult(result) > maxResultBytes) return finish(fail('capacity_exceeded'))
          details = { listCount: page.length }
          return finish(result)
        }
        const { result } = await callDesk('workspace_list', {})
        if (!result.ok) return finish(result)
        // 目录按库的既有顺序（seq），每次列表是新快照。
        const items = result.items.map((x) => ({ itemId: x.itemId, title: x.title, status: x.status }))
        buildSnapshot(items)
        const page = snapshot.items.slice(0, pageSize)
        const nextCursor = snapshot.items.length > page.length
          ? `c${snapshot.id}_${page.length + 1}` : undefined
        if (nextCursor) cursors.set(nextCursor, { snapshotId: snapshot.id, offset: page.length })
        const out = { ok: true, items: page.map((x) => ({ handle: x.handle, title: x.title, status: x.status })), ...(nextCursor ? { nextCursor } : {}) }
        if (serializeResult(out) > maxResultBytes) return finish(fail('capacity_exceeded'))
        details = { listCount: page.length }
        return finish(out)
      }

      if (action === 'workspace_create') {
        if (Object.keys(args).some((k) => k !== 'title' && k !== 'text')) return finish(fail('invalid'))
        const title = cleanTitle(args.title)
        const text = cleanText(args.text)
        if (title === null || text === null) return finish(fail('invalid'))
        const { result, operationId } = await writeAction(decisionId, action, { title, text },
          { title, text }, { args: { title, text } })
        details = { operationId }
        if (!result.ok) return finish(result)
        const itemId = result.itemId
        const out = await successWrite(action, result, itemId, {
          revision: result.revision, version: result.version, status: result.status,
        }, { title })
        details = { operationId, itemId, handle: out.handle }
        return finish(out)
      }

      if (action === 'workspace_read') {
        if (Object.keys(args).some((k) => k !== 'handle' && k !== 'revision')) return finish(fail('invalid'))
        const hit = handleItem(args.handle)
        if (!hit) return finish(fail('invalid'))
        if (args.revision !== undefined && (!Number.isSafeInteger(args.revision) || args.revision < 1))
          return finish(fail('invalid'))
        const explicit = args.revision !== undefined
        const internal = { itemId: hit.itemId, ...(explicit ? { revision: args.revision } : {}) }
        const { result } = await callDesk('workspace_read', internal)
        details = { handle: args.handle, itemId: hit.itemId, explicit }
        if (!result.ok) { clearCreds(); return finish(result) }
        // 读交付前不发写证；显式历史读、失败读清除该作品先前凭据。
        delivered.delete(hit.itemId)
        pendingRead = null
        // 显式给出 revision 即历史读：即使恰好等于头稿也不发写证。
        const isCurrent = !explicit
        const out = {
          ok: true, handle: args.handle, title: result.title, text: result.text,
          status: result.status, revision: result.revision, headRevision: result.headRevision,
          version: result.version,
        }
        if (serializeResult(out) > maxResultBytes) {
          return finish(fail('capacity_exceeded'))
        }
        pendingRead = {
          decisionId, itemId: hit.itemId, version: result.version, revision: result.revision,
          status: result.status, current: isCurrent, explicit,
        }
        details = {
          handle: args.handle, itemId: hit.itemId, explicit,
          revision: result.revision, version: result.version, status: result.status,
        }
        return finish(out)
      }

      if (action === 'workspace_save') {
        if (Object.keys(args).some((k) => k !== 'handle' && k !== 'text')) return finish(fail('invalid'))
        const hit = handleItem(args.handle)
        if (!hit) return finish(fail('invalid'))
        const text = cleanText(args.text)
        if (text === null) return finish(fail('invalid'))
        const mark = delivered.get(hit.itemId)
        if (!mark || mark.status !== 'active') return finish(fail('read_required'))
        const runArgs = {
          itemId: hit.itemId, baseVersion: mark.version, baseRevision: mark.revision, text,
        }
        const { result, operationId } = await writeAction(decisionId, action, { handle: args.handle, text }, runArgs, { args: { ...runArgs } })
        details = {
          handle: args.handle, itemId: hit.itemId, operationId,
          baseVersion: mark.version, baseRevision: mark.revision,
        }
        if (!result.ok) return finish(result)
        const out = await successWrite(action, result, hit.itemId, {
          revision: result.revision, version: result.version, status: result.status,
          unchanged: result.unchanged === true,
        })
        details = { ...details, handle: out.handle, unchanged: result.unchanged === true }
        return finish(out)
      }

      if (action === 'workspace_set_status') {
        if (Object.keys(args).some((k) => k !== 'handle' && k !== 'status')) return finish(fail('invalid'))
        if (!statuses.includes(args.status)) return finish(fail('invalid'))
        const hit = handleItem(args.handle)
        if (!hit) return finish(fail('invalid'))
        const mark = delivered.get(hit.itemId)
        if (!mark) return finish(fail('read_required'))
        const runArgs = { itemId: hit.itemId, baseVersion: mark.version, status: args.status }
        const { result, operationId } = await writeAction(decisionId, action, { handle: args.handle, status: args.status }, runArgs, { args: { ...runArgs } })
        details = { handle: args.handle, itemId: hit.itemId, operationId, baseVersion: mark.version }
        if (!result.ok) return finish(result)
        const out = await successWrite(action, result, hit.itemId, {
          revision: result.revision, version: result.version, status: result.status,
        })
        details = { ...details, handle: out.handle, status: result.status }
        return finish(out)
      }

      return finish(fail('invalid'))
    } catch (e) {
      const code = e && e.code === 'commit_unknown' ? 'commit_unknown' : 'storage_error'
      const out = fail(code)
      decisions.set(decisionId, { payloadHash, result: out })
      try { onEffect({ id: decisionId, action, ok: false, code }) } catch {}
      return out
    }
  }

  // 只有下一份模型请求真实带上读结果时才调用；未调用前读证不存在。
  function deliver() {
    if (pendingRead && pendingRead.current) {
      delivered.set(pendingRead.itemId, {
        version: pendingRead.version, revision: pendingRead.revision,
        status: pendingRead.status, decisionId: pendingRead.decisionId,
      })
    }
    pendingRead = null
  }

  // ── 受信直接通道（0.3.0 起）─────────────────────────────────────────────
  // 约定（对上面 act/deliver 约定的补充，不改它们）：
  // · 调用方只能是宿主适配层的「本人通道」，由它保证 expected 来自已经交到本人手里的一次读结果。
  // · 不经模型、不用句柄、不发也不用模型读证（delivered / pendingRead）；直接写成功后，
  //   模型侧快照与读证一并作废，模型路径须重新列书架。
  // · save / set_status 在同一次调用里按作品编号重读当前版（库在本机会内登记它自己的读证），
  //   核对 expected（revision + version）一致才写，基准版本即 expected，库再核一次。
  // · 决定号与 act() 共用去重表：同号同参返回原结果，同号异参 operation_conflict；摘要带 'direct:' 前缀。
  const DIRECT_ACTIONS = new Set(['list', 'read', 'create', 'save', 'set_status'])
  const onlyKeys = (o, allowed) => Object.keys(o).every((k) => allowed.includes(k))
  const posInt = (v) => Number.isSafeInteger(v) && v >= 1
  const validExpected = (e) => isPlainObject(e) && onlyKeys(e, ['revision', 'version']) &&
    posInt(e.revision) && posInt(e.version)
  const invalidateModelView = () => { clearCreds(); snapshot = null; cursors = new Map() }

  async function direct(decisionId, action, args) {
    if (blocked) return fail('unresolved')
    if (typeof decisionId !== 'string' || !decisionId) return fail('invalid')
    if (!DIRECT_ACTIONS.has(action) || !isPlainObject(args)) return fail('invalid')
    const payloadHash = digestJSON({ action: 'direct:' + action, args })
    if (decisions.has(decisionId)) {
      const prior = decisions.get(decisionId)
      if (prior.payloadHash !== payloadHash) return fail('operation_conflict')
      return prior.result
    }
    let details = {}
    const finish = (result) => {
      decisions.set(decisionId, { payloadHash, result })
      try {
        onEffect({
          id: decisionId, action: 'direct_' + action, ok: result.ok === true, code: result.ok ? null : result.code,
          handle: null, itemId: details.itemId ?? null, operationId: details.operationId ?? null,
          revision: result.revision ?? details.revision ?? null, version: result.version ?? details.version ?? null,
          status: result.status ?? details.status ?? null, unchanged: result.unchanged ?? null,
          baseVersion: details.baseVersion ?? null, baseRevision: details.baseRevision ?? null,
          explicit: details.explicit ?? null, listCount: details.listCount ?? null,
        })
      } catch {}
      return result
    }
    try {
      if (action === 'list') {
        if (!onlyKeys(args, [])) return finish(fail('invalid'))
        const { result } = await callDesk('workspace_list', {})
        if (!result.ok) return finish(result)
        const items = result.items.map((x) => ({ itemId: x.itemId, title: x.title, status: x.status,
          revision: x.revision, version: x.version }))
        const out = { ok: true, items }
        if (serializeResult(out) > maxResultBytes) return finish(fail('capacity_exceeded'))
        details = { listCount: items.length }
        return finish(out)
      }

      if (action === 'read') {
        if (!onlyKeys(args, ['itemId', 'revision']) || typeof args.itemId !== 'string') return finish(fail('invalid'))
        if (args.revision !== undefined && !posInt(args.revision)) return finish(fail('invalid'))
        const explicit = args.revision !== undefined
        const { result } = await callDesk('workspace_read',
          explicit ? { itemId: args.itemId, revision: args.revision } : { itemId: args.itemId })
        if (!result.ok) return finish(result)
        const out = { ok: true, itemId: result.itemId, title: result.title, text: result.text, status: result.status,
          revision: result.revision, headRevision: result.headRevision, version: result.version }
        if (serializeResult(out) > maxResultBytes) return finish(fail('capacity_exceeded'))
        details = { itemId: result.itemId, revision: result.revision, version: result.version,
          status: result.status, explicit }
        return finish(out)
      }

      if (action === 'create') {
        if (!onlyKeys(args, ['title', 'text'])) return finish(fail('invalid'))
        const title = cleanTitle(args.title)
        const text = cleanText(args.text)
        if (title === null || text === null) return finish(fail('invalid'))
        const { result, operationId } = await writeAction(decisionId, 'workspace_create', { title, text },
          { title, text })
        details = { operationId }
        if (!result.ok) return finish(result)
        invalidateModelView()
        details = { operationId, itemId: result.itemId }
        return finish({ ok: true, itemId: result.itemId, revision: result.revision, version: result.version,
          status: result.status })
      }

      // save / set_status：先重读当前版，核对 expected，再写。
      const isSave = action === 'save'
      if (!onlyKeys(args, isSave ? ['itemId', 'text', 'expected'] : ['itemId', 'status', 'expected']) ||
          typeof args.itemId !== 'string' || !validExpected(args.expected)) return finish(fail('invalid'))
      const text = isSave ? cleanText(args.text) : null
      if (isSave && text === null) return finish(fail('invalid'))
      if (!isSave && !statuses.includes(args.status)) return finish(fail('invalid'))
      const { result: head } = await callDesk('workspace_read', { itemId: args.itemId })
      if (!head.ok) return finish(head)
      details = { itemId: args.itemId, baseRevision: args.expected.revision, baseVersion: args.expected.version }
      if (head.revision !== args.expected.revision || head.version !== args.expected.version) {
        return finish(fail('conflict', { headRevision: head.revision, headVersion: head.version }))
      }
      if (isSave && head.status !== 'active') return finish(fail('inactive'))
      const runArgs = isSave
        ? { itemId: args.itemId, baseVersion: args.expected.version, baseRevision: args.expected.revision, text }
        : { itemId: args.itemId, baseVersion: args.expected.version, status: args.status }
      const { result, operationId } = await writeAction(decisionId,
        isSave ? 'workspace_save' : 'workspace_set_status',
        isSave ? { itemId: args.itemId, text } : { itemId: args.itemId, status: args.status }, runArgs)
      details = { ...details, operationId }
      if (!result.ok) return finish(result)
      invalidateModelView()
      return finish({ ok: true, itemId: args.itemId, revision: result.revision, version: result.version,
        status: result.status, ...(isSave ? { unchanged: result.unchanged === true } : {}) })
    } catch (e) {
      const code = e && e.code === 'commit_unknown' ? 'commit_unknown' : 'storage_error'
      const out = fail(code)
      decisions.set(decisionId, { payloadHash, result: out })
      try { onEffect({ id: decisionId, action: 'direct_' + action, ok: false, code }) } catch {}
      return out
    }
  }

  async function listAllForSnapshot() {
    // 仅供测试/收尾观察，不暴露给模型；不写任何库。
    return knownItems()
  }

  return {
    act, direct, deliver, clearCreds,
    get snapshotId() { return snapshotId },
    state: () => ({ delivered: Object.fromEntries(delivered), pendingRead: pendingRead ? { itemId: pendingRead.itemId } : null, snapshotId }),
    knownItems, listAllForSnapshot,
    setBlocked(v) { blocked = v === true },
  }
}
