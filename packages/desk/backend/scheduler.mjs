// 阶段 A 施工：A-scheduler。隔离作用域时段的持久化、幂等与竞态控制。
// 只存随机引用、代次、窗口、状态、原因与幂等标记；不落正文或作品引用。
import { DatabaseSync } from 'node:sqlite'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID, randomBytes } from 'node:crypto'
import { performance } from 'node:perf_hooks'
import { provisionLease, acquire } from './lease.mjs'
import { stableStringify, digestJSON, isInt, TERMINAL, SOFT_REASONS } from './contracts.mjs'
import { environmentDigest } from './grants.mjs'

const REQUEST_KEY_RE = /^[A-Za-z0-9_.:-]{4,128}$/

export class Scheduler {
  constructor({
    dir, grants, authority, now = Date.now, mono = () => performance.now(),
    graceMs = 2000, maxWindowMs = 3_600_000, onEvent = () => {},
    expectedToolsDigest = null, expectedEntryDigest = null, expectedEnvironment = null,
  }) {
    if (!dir || !path.isAbsolute(dir)) throw new TypeError('dir required')
    if (!grants || !authority) throw new TypeError('grants and authority required')
    this.dir = dir
    this.grants = grants
    this.authority = authority
    this.now = now
    this.mono = mono
    this.graceMs = graceMs
    this.maxWindowMs = maxWindowMs
    this.onEvent = onEvent
    this.expectedToolsDigest = expectedToolsDigest
    this.expectedEntryDigest = expectedEntryDigest
    this.expectedEnvironment = expectedEnvironment
    this.closed = false
    fs.mkdirSync(dir, { recursive: true })
    if (!fs.existsSync(path.join(dir, 'writer.sqlite'))) provisionLease(dir)
    this.leaseGuard = acquire(dir)
    try {
      this.db = new DatabaseSync(path.join(dir, 'slots.sqlite'))
      this.db.exec(
        "PRAGMA synchronous=FULL;" +
        "CREATE TABLE IF NOT EXISTS slots(" +
        "id TEXT PRIMARY KEY, scope TEXT NOT NULL, grant_ref TEXT NOT NULL," +
        "generation TEXT NOT NULL, seq INTEGER NOT NULL, starts INTEGER NOT NULL," +
        "ends INTEGER NOT NULL, state TEXT NOT NULL, reason TEXT," +
        "created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL," +
        "offered_at INTEGER, entered_at INTEGER, closed_at INTEGER," +
        "run_id TEXT, entry_nonce TEXT, subject TEXT, turn_id TEXT, start_claimed_at INTEGER," +
        "deadline INTEGER, supersedes TEXT, resolution TEXT);" +
        "CREATE INDEX IF NOT EXISTS slots_scope ON slots(scope, state);" +
        "CREATE TABLE IF NOT EXISTS requests(" +
        "key TEXT PRIMARY KEY, payload_hash TEXT NOT NULL, result TEXT NOT NULL, at INTEGER NOT NULL);" +
        "CREATE TABLE IF NOT EXISTS events(" +
        "n INTEGER PRIMARY KEY AUTOINCREMENT, slot_id TEXT, state TEXT, reason TEXT, at INTEGER NOT NULL);"
      )
      const columns = this.db.prepare('PRAGMA table_info(slots)').all().map((row) => row.name)
      if (!columns.includes('grant_ref')) this.db.exec('ALTER TABLE slots ADD COLUMN grant_ref TEXT')
      if (!columns.includes('start_claimed_at')) this.db.exec('ALTER TABLE slots ADD COLUMN start_claimed_at INTEGER')
      this.lastWall = this.now()
      this.lastMono = this.mono()
      this._recover()
    } catch (e) {
      try { this.db?.close() } catch {}
      this.leaseGuard.release()
      this.closed = true
      throw e
    }
  }

  _recover() {
    const now = this.now()
    const events = []
    this._tx(() => {
      // 撤授权和停预约写在两个库里，进程可能在两次提交之间退出。
      for (const slot of this.db.prepare(
        "SELECT * FROM slots WHERE state IN ('scheduled','offered')"
      ).all()) {
        const { grant, error } = this._grantUsable(slot.grant_ref)
        if (!error && grant.scope === slot.scope && grant.authGeneration === slot.generation &&
            grant.window.from <= slot.starts && grant.window.until >= slot.ends) continue
        const reason = error === 'grant_revoked' ? error : 'grant_unverified'
        this.db.prepare(
          "UPDATE slots SET state='cancelled', reason=?, seq=seq+1, updated_at=? WHERE id=?"
        ).run(reason, now, slot.id)
        events.push({ slotId: slot.id, state: 'cancelled', reason, at: now })
      }
      const rows = this.db.prepare(
        "SELECT * FROM slots WHERE state IN ('active','closing')"
      ).all()
      for (const row of rows) {
        const changes = this.db.prepare(
          "UPDATE slots SET state='unresolved', reason='process_lost', seq=seq+1, updated_at=? WHERE id=? AND seq=?"
        ).run(now, row.id, row.seq).changes
        if (changes) events.push({ slotId: row.id, state: 'unresolved', reason: 'process_lost', at: now })
      }
      for (const row of this.db.prepare(
        "SELECT * FROM slots WHERE state='offered' AND ends<=?"
      ).all(now)) {
        if (this.db.prepare(
          "UPDATE slots SET state='not_entered', reason='deadline', seq=seq+1, updated_at=? WHERE id=? AND seq=?"
        ).run(now, row.id, row.seq).changes) {
          events.push({ slotId: row.id, state: 'not_entered', reason: 'deadline', at: now })
        }
      }
      for (const row of this.db.prepare(
        "SELECT * FROM slots WHERE state='scheduled' AND ends<=?"
      ).all(now)) {
        if (this.db.prepare(
          "UPDATE slots SET state='expired', reason='deadline', seq=seq+1, updated_at=? WHERE id=? AND seq=?"
        ).run(now, row.id, row.seq).changes) {
          events.push({ slotId: row.id, state: 'expired', reason: 'deadline', at: now })
        }
      }
    })
    this._emit(events)
  }

  close() {
    if (this.closed) return
    this.closed = true
    try { this.db.close() } finally { this.leaseGuard.release() }
  }

  _emit(events) {
    if (!events?.length) return
    for (const e of events) {
      try { this.db.prepare('INSERT INTO events(slot_id,state,reason,at) VALUES(?,?,?,?)')
        .run(e.slotId, e.state, e.reason ?? null, e.at) } catch {}
      try { this.onEvent(e) } catch {}
    }
  }

  _tx(fn) {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const out = fn()
      this.db.exec('COMMIT')
      return out
    } catch (e) {
      try { this.db.exec('ROLLBACK') } catch {}
      throw e
    }
  }

  _clockOk() {
    if (this.closed) return false
    const wall = this.now()
    const mono = this.mono()
    if (!isInt(wall) || !Number.isFinite(mono)) return false
    const dw = wall - this.lastWall
    const dm = mono - this.lastMono
    if (Math.abs(dw - dm) > this.graceMs) {
      const events = []
      this._tx(() => {
        for (const row of this.db.prepare(
          "SELECT * FROM slots WHERE state IN ('active','closing')"
        ).all()) {
          if (this.db.prepare(
            "UPDATE slots SET state='unresolved', reason='clock', seq=seq+1, updated_at=? WHERE id=? AND seq=?"
          ).run(wall, row.id, row.seq).changes) {
            events.push({ slotId: row.id, state: 'unresolved', reason: 'clock', at: wall })
          }
        }
      })
      this._emit(events)
      // 时间不可信后不更新基线：后续时间相关操作继续拒绝，直到受信重开。
      return false
    }
    this.lastWall = wall
    this.lastMono = mono
    return true
  }

  _windowError(window, grant) {
    if (!window || typeof window !== 'object' || Array.isArray(window)) return 'invalid'
    const { from, until } = window
    if (!isInt(from) || !isInt(until) || from >= until) return 'invalid'
    if (until - from > this.maxWindowMs) return 'invalid'
    if (from <= this.now()) return 'invalid'
    if (grant.window) {
      if (from < grant.window.from || until > grant.window.until) return 'outside_grant'
    }
    return null
  }

  _requestKeyOk(key) {
    return typeof key === 'string' && REQUEST_KEY_RE.test(key) && key !== '__proto__'
  }

  _requestHit(key, payloadHash) {
    const row = this.db.prepare('SELECT payload_hash,result FROM requests WHERE key=?').get(key)
    if (!row) return null
    if (row.payload_hash !== payloadHash) return { ok: false, code: 'request_conflict' }
    return JSON.parse(row.result)
  }

  _requestStore(key, payloadHash, result, at) {
    this.db.prepare('INSERT INTO requests(key,payload_hash,result,at) VALUES(?,?,?,?)')
      .run(key, payloadHash, JSON.stringify(result), at)
  }

  _count(sql, ...params) {
    return this.db.prepare(sql).get(...params)?.c ?? 0
  }

  _overlap(scope, from, until, exclude = null) {
    const row = exclude
      ? this.db.prepare(
        "SELECT 1 FROM slots WHERE scope=? AND id<>? AND state IN ('scheduled','offered','active','closing') AND starts<? AND ends>? LIMIT 1"
      ).get(scope, exclude, until, from)
      : this.db.prepare(
        "SELECT 1 FROM slots WHERE scope=? AND state IN ('scheduled','offered','active','closing') AND starts<? AND ends>? LIMIT 1"
      ).get(scope, until, from)
    return !!row
  }

  _grantUsable(grantRef) {
    const g = this.grants.get(grantRef)
    if (!g) return { error: 'grant' }
    if (g.revoked) return { error: 'grant_revoked' }
    // 本隔离构建只允许合成路线；不实现云端回退或换路。
    if (g.route?.kind !== 'synthetic') return { error: 'route_not_supported' }
    // 只传引用，不能凭编号换根：授权里绑定的环境必须等于本调度器所在环境。
    if (this.expectedEnvironment && digestJSON(g.environment) !== this.expectedEnvironment)
      return { error: 'environment_mismatch' }
    if (this.expectedToolsDigest && g.route?.toolsDigest !== this.expectedToolsDigest)
      return { error: 'tools_mismatch' }
    if (this.expectedEntryDigest && g.route?.entryDigest !== this.expectedEntryDigest)
      return { error: 'entry_mismatch' }
    return { grant: g }
  }

  schedule(grantRef, window, requestKey) {
    if (this.closed) return { ok: false, code: 'closed' }
    if (!this._requestKeyOk(requestKey)) return { ok: false, code: 'invalid' }
    if (!this._clockOk()) return { ok: false, code: 'clock' }
    const now = this.now()
    const payloadHash = digestJSON({ op: 'schedule', grantRef, window })
    const events = []
    const out = this._tx(() => {
      const hit = this._requestHit(requestKey, payloadHash)
      if (hit) return hit
      const { grant, error } = this._grantUsable(grantRef)
      if (error) return { ok: false, code: error }
      const why = this._windowError(window, grant)
      if (why) return { ok: false, code: why }
      if (this._count("SELECT COUNT(*) c FROM slots WHERE scope=? AND state='unresolved'", grant.scope))
        return { ok: false, code: 'scope_unresolved' }
      const used = this._count(
        'SELECT COUNT(*) c FROM slots WHERE grant_ref=? AND offered_at IS NOT NULL', grantRef
      )
      if (used >= (grant.maxOpportunities ?? 1)) return { ok: false, code: 'quota' }
      if (this._overlap(grant.scope, window.from, window.until)) return { ok: false, code: 'overlap' }
      const id = randomUUID()
      this.db.prepare(
        'INSERT INTO slots(id,scope,grant_ref,generation,seq,starts,ends,state,reason,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)'
      ).run(id, grant.scope, grantRef, grant.authGeneration, 1, window.from, window.until, 'scheduled', null, now, now)
      events.push({ slotId: id, state: 'scheduled', reason: null, at: now })
      const result = { ok: true, slotRef: id }
      this._requestStore(requestKey, payloadHash, result, now)
      return result
    })
    this._emit(events)
    return out
  }

  revise(slotRef, expectedSeq, window, requestKey) {
    if (this.closed) return { ok: false, code: 'closed' }
    if (!this._requestKeyOk(requestKey)) return { ok: false, code: 'invalid' }
    if (!this._clockOk()) return { ok: false, code: 'clock' }
    const now = this.now()
    const payloadHash = digestJSON({ op: 'revise', slotRef, expectedSeq, window })
    const events = []
    const out = this._tx(() => {
      const hit = this._requestHit(requestKey, payloadHash)
      if (hit) return hit
      const slot = this.db.prepare('SELECT * FROM slots WHERE id=?').get(slotRef)
      if (!slot) return { ok: false, code: 'not_found' }
      if (slot.state !== 'scheduled') return { ok: false, code: 'too_late' }
      if (slot.seq !== expectedSeq) return { ok: false, code: 'stale' }
      if (now >= slot.starts) return { ok: false, code: 'too_late' }
      const { grant, error } = this._grantUsable(slot.grant_ref)
      if (error) return { ok: false, code: error }
      const why = this._windowError(window, grant)
      if (why) return { ok: false, code: why }
      if (this._overlap(grant.scope, window.from, window.until, slot.id)) return { ok: false, code: 'overlap' }
      this.db.prepare(
        "UPDATE slots SET state='cancelled', reason='revised', seq=seq+1, updated_at=? WHERE id=? AND seq=? AND state='scheduled'"
      ).run(now, slot.id, slot.seq)
      events.push({ slotId: slot.id, state: 'cancelled', reason: 'revised', at: now })
      const id = randomUUID()
      this.db.prepare(
        'INSERT INTO slots(id,scope,grant_ref,generation,seq,starts,ends,state,reason,created_at,updated_at,supersedes) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)'
      ).run(id, grant.scope, slot.grant_ref, grant.authGeneration, 1, window.from, window.until, 'scheduled', null, now, now, slot.id)
      events.push({ slotId: id, state: 'scheduled', reason: null, at: now })
      const result = { ok: true, slotRef: id }
      this._requestStore(requestKey, payloadHash, result, now)
      return result
    })
    this._emit(events)
    return out
  }

  stop(target, reason, requestKey) {
    if (this.closed) return { ok: false, code: 'closed' }
    if (!this._requestKeyOk(requestKey)) return { ok: false, code: 'invalid' }
    if (typeof target !== 'string' || !target.length) return { ok: false, code: 'invalid' }
    if (typeof reason !== 'string' || !reason.length) return { ok: false, code: 'invalid' }
    const now = this.now()
    const payloadHash = digestJSON({ op: 'stop', target, reason })
    const events = []
    const out = this._tx(() => {
      const hit = this._requestHit(requestKey, payloadHash)
      if (hit) return hit
      const grant = this.grants.get(target)
      if (grant) {
        this.grants.revoke(target)
        for (const slot of this.db.prepare('SELECT * FROM slots WHERE grant_ref=?').all(target)) {
          if (slot.state === 'unresolved' || TERMINAL.has(slot.state)) continue
          if (slot.state === 'active' || slot.state === 'closing') {
            if (this.db.prepare(
              "UPDATE slots SET state='closing', reason=?, seq=seq+1, updated_at=? WHERE id=? AND seq=?"
            ).run(reason, now, slot.id, slot.seq).changes) {
              events.push({ slotId: slot.id, state: 'closing', reason, at: now })
            }
          } else if (this.db.prepare(
            "UPDATE slots SET state='cancelled', reason=?, seq=seq+1, updated_at=? WHERE id=? AND seq=?"
          ).run(reason, now, slot.id, slot.seq).changes) {
            events.push({ slotId: slot.id, state: 'cancelled', reason, at: now })
          }
        }
        const result = { ok: true, result: 'accepted' }
        this._requestStore(requestKey, payloadHash, result, now)
        return result
      }
      return this.grants.quiesce(() => {
      const slot = this.db.prepare('SELECT * FROM slots WHERE id=?').get(target)
      if (!slot) return { ok: true, result: 'stale' }
      if (slot.state === 'unresolved') {
        const result = { ok: true, result: 'unresolved' }
        this._requestStore(requestKey, payloadHash, result, now)
        return result
      }
      if (TERMINAL.has(slot.state)) {
        const result = { ok: true, result: 'alreadyStopped' }
        this._requestStore(requestKey, payloadHash, result, now)
        return result
      }
      if (slot.state === 'active' && SOFT_REASONS.has(reason)) {
        const result = { ok: true, result: 'accepted' }
        this._requestStore(requestKey, payloadHash, result, now)
        return result
      }
      const next = slot.state === 'active' || slot.state === 'closing' ? 'closing' : 'cancelled'
      if (this.db.prepare(
        'UPDATE slots SET state=?, reason=?, seq=seq+1, updated_at=? WHERE id=? AND seq=?'
      ).run(next, reason, now, slot.id, slot.seq).changes) {
        events.push({ slotId: slot.id, state: next, reason, at: now })
      }
      const result = { ok: true, result: 'accepted' }
      this._requestStore(requestKey, payloadHash, result, now)
      return result
      })
    })
    this._emit(events)
    return out
  }

  offer(slotRef, expectedSeq) {
    if (this.closed) return { ok: false, code: 'closed' }
    if (!this._clockOk()) return { ok: false, code: 'clock' }
    const now = this.now()
    const events = []
    const out = this._tx(() => {
      const slot = this.db.prepare('SELECT * FROM slots WHERE id=?').get(slotRef)
      if (!slot) return { ok: true, result: 'stale' }
      if (slot.state !== 'scheduled') {
        return { ok: true, result: slot.state === 'offered' ? 'alreadyOffered' : 'stale' }
      }
      if (slot.seq !== expectedSeq) return { ok: true, result: 'stale' }
      const { grant, error } = this._grantUsable(slot.grant_ref)
      if (error) return { ok: true, result: 'blocked', reason: error }
      if (now < slot.starts) return { ok: true, result: 'blocked', reason: 'not_due' }
      if (now >= slot.ends) {
        this.db.prepare(
          "UPDATE slots SET state='expired', reason='deadline', seq=seq+1, updated_at=? WHERE id=? AND seq=?"
        ).run(now, slot.id, slot.seq)
        events.push({ slotId: slot.id, state: 'expired', reason: 'deadline', at: now })
        return { ok: true, result: 'expired' }
      }
      if (this._count(
        "SELECT COUNT(*) c FROM slots WHERE scope=? AND id<>? AND state IN ('offered','active','closing')",
        slot.scope, slot.id
      ) > 0) return { ok: true, result: 'blocked', reason: 'busy' }
      if (this._count("SELECT COUNT(*) c FROM slots WHERE scope=? AND state='unresolved'", slot.scope) > 0)
        return { ok: true, result: 'blocked', reason: 'unresolved' }
      const offeredCount = this._count(
        'SELECT COUNT(*) c FROM slots WHERE grant_ref=? AND offered_at IS NOT NULL', slot.grant_ref
      )
      if (offeredCount >= (grant.maxOpportunities ?? 1)) {
        this.db.prepare(
          "UPDATE slots SET state='blocked', reason='quota', seq=seq+1, updated_at=? WHERE id=? AND seq=? AND state='scheduled'"
        ).run(now, slot.id, slot.seq)
        events.push({ slotId: slot.id, state: 'blocked', reason: 'quota', at: now })
        return { ok: true, result: 'blocked', reason: 'quota' }
      }
      this.db.prepare(
        "UPDATE slots SET state='offered', offered_at=?, seq=seq+1, updated_at=? WHERE id=? AND seq=? AND state='scheduled'"
      ).run(now, now, slot.id, slot.seq)
      events.push({ slotId: slot.id, state: 'offered', reason: null, at: now })
      return { ok: true, result: 'offered' }
    })
    this._emit(events)
    return out
  }

  enter(slotRef, proof) {
    if (this.closed) return { ok: true, result: 'denied', reason: 'closed' }
    if (!this._clockOk()) return { ok: true, result: 'denied', reason: 'clock' }
    const now = this.now()
    const events = []
    const out = this._tx(() => {
      const slot = this.db.prepare('SELECT * FROM slots WHERE id=?').get(slotRef)
      if (!slot) return { ok: true, result: 'denied', reason: 'slot' }
      if (slot.state !== 'offered') return { ok: true, result: 'denied', reason: 'state' }
      const { grant, error } = this._grantUsable(slot.grant_ref)
      if (error) return { ok: true, result: 'denied', reason: error }
      if (now < slot.starts || now >= slot.ends) return { ok: true, result: 'denied', reason: 'window' }
      const v = this.authority.verify(proof)
      if (!v.ok) return { ok: true, result: 'denied', reason: 'proof' }
      const f = v.fields
      if (f.slotId !== slot.id || f.generation !== slot.generation || f.scope !== slot.scope ||
          f.subject !== grant.subject || f.environment !== environmentDigest(grant)) {
        return { ok: true, result: 'denied', reason: 'binding' }
      }
      if (now < f.notBefore || now > f.notAfter) return { ok: true, result: 'denied', reason: 'validity' }
      if (this.authority.hasNonce(f.nonce) || slot.entry_nonce === f.nonce)
        return { ok: true, result: 'denied', reason: 'replay' }
      if (this._count(
        "SELECT COUNT(*) c FROM slots WHERE scope=? AND id<>? AND state IN ('active','closing')", slot.scope, slot.id
      ) > 0) return { ok: true, result: 'denied', reason: 'busy' }
      const deadline = Math.min(slot.ends, now + (grant.budget?.maxWallMs ?? 80_000))
      const runId = randomUUID()
      this.authority.consumeNonce(f.nonce)
      this.db.prepare(
        "UPDATE slots SET state='active', seq=seq+1, entered_at=?, updated_at=?, run_id=?, entry_nonce=?, subject=?, turn_id=?, deadline=? WHERE id=? AND seq=? AND state='offered'"
      ).run(now, now, runId, f.nonce, f.subject, f.turnId, deadline, slot.id, slot.seq)
      events.push({ slotId: slot.id, state: 'active', reason: null, at: now })
      return {
        ok: true,
        result: 'accepted',
        runId,
        leaseSeed: {
          slotId: slot.id, generation: slot.generation, runId, scope: slot.scope,
          deadline, route: grant.route, grantRef: slot.grant_ref,
        },
      }
    })
    this._emit(events)
    return out
  }

  claimRun(slotRef, runId) {
    if (this.closed) return { ok: false, code: 'closed' }
    if (!this._clockOk()) return { ok: false, code: 'clock' }
    const now = this.now()
    return this._tx(() => {
      const slot = this.db.prepare('SELECT * FROM slots WHERE id=?').get(slotRef)
      if (!slot || slot.state !== 'active') return { ok: false, code: 'state' }
      if (slot.run_id !== runId) return { ok: false, code: 'run_mismatch' }
      if (slot.start_claimed_at !== null) return { ok: false, code: 'already_claimed' }
      if (now >= slot.deadline) return { ok: false, code: 'deadline' }
      const { error } = this._grantUsable(slot.grant_ref)
      if (error) return { ok: false, code: error }
      const changed = this.db.prepare(
        'UPDATE slots SET start_claimed_at=?, updated_at=? WHERE id=? AND run_id=? AND start_claimed_at IS NULL AND state=\'active\''
      ).run(now, now, slot.id, runId).changes
      return changed ? { ok: true } : { ok: false, code: 'already_claimed' }
    })
  }

  finish(runId, outcome = 'closed', reason = null) {
    if (this.closed) return { ok: false, code: 'closed' }
    if (typeof runId !== 'string' || !runId) return { ok: false, code: 'invalid' }
    const now = this.now()
    const events = []
    const out = this._tx(() => {
      const slot = this.db.prepare('SELECT * FROM slots WHERE run_id=?').get(runId)
      if (!slot || !['active', 'closing'].includes(slot.state)) return { ok: true, result: 'stale' }
      const unresolved = outcome === 'unresolved'
      const state = unresolved ? 'unresolved' : 'closed'
      const why = reason ?? (unresolved ? slot.reason ?? 'unresolved' : slot.reason ?? 'ended')
      if (this.db.prepare(
        'UPDATE slots SET state=?, reason=?, seq=seq+1, closed_at=?, updated_at=? WHERE id=? AND seq=?'
      ).run(state, why, now, now, slot.id, slot.seq).changes) {
        events.push({ slotId: slot.id, state, reason: why, at: now })
      }
      return { ok: true, result: state }
    })
    this._emit(events)
    return out
  }

  resolve(slotRef, verdict, requestKey) {
    return { ok: false, code: 'trusted_resolution_required' }
  }

  tick() {
    if (this.closed) return
    if (!this._clockOk()) return
    const now = this.now()
    for (const row of this.db.prepare(
      "SELECT * FROM slots WHERE state='active' AND deadline<=?"
    ).all(now)) {
      const next = row.start_claimed_at === null ? 'closed' : 'closing'
      if (this.db.prepare(
        'UPDATE slots SET state=?, reason=\'deadline\', seq=seq+1, closed_at=CASE WHEN ?=\'closed\' THEN ? ELSE closed_at END, updated_at=? WHERE id=? AND seq=? AND state=\'active\''
      ).run(next, next, now, now, row.id, row.seq).changes) {
        this._emit([{ slotId: row.id, state: next, reason: 'deadline', at: now }])
      }
    }
    for (const row of this.db.prepare(
      "SELECT * FROM slots WHERE state='scheduled' AND starts<=? AND ends>? ORDER BY starts"
    ).all(now, now)) {
      this.offer(row.id, row.seq)
    }
    for (const row of this.db.prepare(
      "SELECT * FROM slots WHERE state='offered' AND ends<=?"
    ).all(now)) {
      if (this.db.prepare(
        "UPDATE slots SET state='not_entered', reason='deadline', seq=seq+1, updated_at=? WHERE id=? AND seq=? AND state='offered'"
      ).run(now, row.id, row.seq).changes) {
        this._emit([{ slotId: row.id, state: 'not_entered', reason: 'deadline', at: now }])
      }
    }
    for (const row of this.db.prepare(
      "SELECT * FROM slots WHERE state='scheduled' AND ends<=?"
    ).all(now)) {
      if (this.db.prepare(
        "UPDATE slots SET state='expired', reason='deadline', seq=seq+1, updated_at=? WHERE id=? AND seq=? AND state='scheduled'"
      ).run(now, row.id, row.seq).changes) {
        this._emit([{ slotId: row.id, state: 'expired', reason: 'deadline', at: now }])
      }
    }
  }

  get(slotRef) {
    return this.db.prepare('SELECT * FROM slots WHERE id=?').get(slotRef) ?? null
  }

  list(scope = null) {
    return scope
      ? this.db.prepare('SELECT * FROM slots WHERE scope=? ORDER BY created_at, id').all(scope)
      : this.db.prepare('SELECT * FROM slots ORDER BY created_at, id').all()
  }

  events(slotRef = null) {
    return slotRef
      ? this.db.prepare('SELECT * FROM events WHERE slot_id=? ORDER BY n').all(slotRef)
      : this.db.prepare('SELECT * FROM events ORDER BY n').all()
  }

  scopeBlocked(scope) {
    return this._count("SELECT COUNT(*) c FROM slots WHERE scope=? AND state='unresolved'", scope) > 0
  }

  decline(slotRef, requestKey) {
    if (this.closed) return { ok: false, code: 'closed' }
    if (!this._requestKeyOk(requestKey)) return { ok: false, code: 'invalid' }
    const now = this.now()
    const payloadHash = digestJSON({ op: 'decline', slotRef })
    const events = []
    const out = this._tx(() => {
      const hit = this._requestHit(requestKey, payloadHash)
      if (hit) return hit
      const slot = this.db.prepare('SELECT * FROM slots WHERE id=?').get(slotRef)
      if (!slot) return { ok: false, code: 'not_found' }
      if (slot.state !== 'offered') return { ok: false, code: 'state' }
      this.db.prepare(
        "UPDATE slots SET state='declined', reason='declined', seq=seq+1, updated_at=? WHERE id=? AND seq=?"
      ).run(now, slot.id, slot.seq)
      events.push({ slotId: slot.id, state: 'declined', reason: 'declined', at: now })
      const result = { ok: true, result: 'declined' }
      this._requestStore(requestKey, payloadHash, result, now)
      return result
    })
    this._emit(events)
    return out
  }

  guard() { return this._clockOk() }
}

export function createScheduler(options) {
  return new Scheduler(options)
}
