import fs from 'node:fs'
import path from 'node:path'
import { randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'
import { pathToFileURL } from 'node:url'
import { createEntryAuthority } from './grants.mjs'

function freezeGrant(record) {
  return Object.freeze({
    ...record,
    environment: Object.freeze({ ...record.environment }),
    route: Object.freeze({ ...record.route }),
    budget: Object.freeze({ ...record.budget }),
    window: Object.freeze({ ...record.window }),
    revoked: record.revoked === true,
  })
}
const trustFile = (dir) => path.join(dir, 'trust.sqlite')

export function createPersistentTrust(dir) {
  fs.mkdirSync(dir, { recursive: true })
  const db = new DatabaseSync(trustFile(dir))
  db.exec('PRAGMA busy_timeout=5000; PRAGMA synchronous=FULL')
  db.exec(`CREATE TABLE IF NOT EXISTS meta(key TEXT PRIMARY KEY,value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS grants(ref TEXT PRIMARY KEY,record TEXT NOT NULL,revoked INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS nonces(nonce TEXT PRIMARY KEY,created_at INTEGER NOT NULL)`)
  db.exec("INSERT OR IGNORE INTO meta VALUES('secret','')")
  let secretRow = db.prepare("SELECT value FROM meta WHERE key='secret'").get()
  if (!secretRow.value) {
    db.prepare("UPDATE meta SET value=? WHERE key='secret' AND value=''").run(randomBytes(32).toString('base64'))
    secretRow = db.prepare("SELECT value FROM meta WHERE key='secret'").get()
  }
  const core = createEntryAuthority(Buffer.from(secretRow.value, 'base64'))
  const owner = randomUUID()
  let active = false
  let closed = false
  const assertCurrent = () => {
    if (closed || !active) throw Error('stale trust owner')
    if (db.prepare("SELECT value FROM meta WHERE key='current_owner'").get()?.value !== owner) {
      throw Error('stale trust owner')
    }
  }
  const write = (fn) => {
    if (closed || !active) throw Error('stale trust owner')
    db.exec('BEGIN IMMEDIATE')
    try {
      if (db.prepare("SELECT value FROM meta WHERE key='current_owner'").get()?.value !== owner) {
        throw Error('stale trust owner')
      }
      const result = fn()
      db.exec('COMMIT')
      return result
    } catch (error) {
      try { db.exec('ROLLBACK') } catch {}
      throw error
    }
  }
  const registry = Object.freeze({
    issue(record) {
      return write(() => {
        const ref = 'grant-' + randomBytes(16).toString('hex')
        const grant = freezeGrant({ ...record, revoked: false })
        db.prepare('INSERT INTO grants VALUES(?,?,0)').run(ref, JSON.stringify(grant))
        return ref
      })
    },
    get(ref) {
      if (closed || typeof ref !== 'string') return null
      const row = db.prepare('SELECT record,revoked FROM grants WHERE ref=?').get(ref)
      return row ? freezeGrant({ ...JSON.parse(row.record), revoked: row.revoked === 1 }) : null
    },
    revoke(ref) {
      return write(() => {
        const row = db.prepare('SELECT record FROM grants WHERE ref=?').get(ref)
        if (!row) return false
        const grant = freezeGrant({ ...JSON.parse(row.record), revoked: true })
        db.prepare('UPDATE grants SET record=?,revoked=1 WHERE ref=?').run(JSON.stringify(grant), ref)
        return true
      })
    },
    size() { return closed ? 0 : db.prepare('SELECT COUNT(*) count FROM grants').get().count },
    quiesce(fn) { return write(fn) },
  })
  const authority = Object.freeze({
    kind: core.kind,
    issue(fields) { assertCurrent(); return core.issue(fields) },
    verify: core.verify,
    hasNonce(nonce) {
      if (closed) return true
      return db.prepare('SELECT 1 FROM nonces WHERE nonce=?').get(nonce) !== undefined
    },
    consumeNonce(nonce) {
      write(() => {
        const changed = db.prepare('INSERT OR IGNORE INTO nonces VALUES(?,?)').run(nonce, Date.now()).changes
        if (!changed) throw Error('nonce replay')
      })
    },
  })
  return {
    registry, authority,
    activate() {
      if (closed || active) throw Error('trust activation invalid')
      db.exec('BEGIN IMMEDIATE')
      try {
        db.prepare("INSERT INTO meta VALUES('current_owner',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value").run(owner)
        db.exec('COMMIT')
        active = true
      } catch (error) {
        try { db.exec('ROLLBACK') } catch {}
        throw error
      }
    },
    close() {
      if (closed) return
      active = false
      closed = true
      db.close()
    },
  }
}

export function createGrantExecutionGuard(dir, grantRef, schedulerFile) {
  const file = pathToFileURL(trustFile(dir)).href + '?mode=rw'
  const db = new DatabaseSync(file)
  const slots = new DatabaseSync(schedulerFile, { readOnly: true })
  db.exec('PRAGMA busy_timeout=5000')
  slots.exec('PRAGMA busy_timeout=5000; PRAGMA query_only=ON')
  let closed = false
  const valid = (current, expected) => {
    if (!current || current.revoked === 1) return false
    const grant = JSON.parse(current.record)
    const slot = slots.prepare('SELECT state,run_id,deadline,grant_ref FROM slots WHERE id=?').get(expected.slotId)
    return grant.scope === expected.scope && grant.route?.kind === 'synthetic' &&
      slot?.state === 'active' && slot.grant_ref === grantRef && slot.run_id === expected.runId && Date.now() < slot.deadline
  }
  return Object.freeze({
    check(expected = {}) {
      if (closed) return false
      return valid(db.prepare('SELECT record,revoked FROM grants WHERE ref=?').get(grantRef), expected)
    },
    async run(expected, fn) {
      if (closed) return { ok: false, code: 'forbidden' }
      db.exec('BEGIN IMMEDIATE')
      try {
        const current = db.prepare('SELECT record,revoked FROM grants WHERE ref=?').get(grantRef)
        if (!valid(current, expected)) {
          db.exec('ROLLBACK')
          return { ok: false, code: 'forbidden' }
        }
        const result = await fn()
        db.exec('ROLLBACK')
        return result
      } catch (error) {
        try { db.exec('ROLLBACK') } catch {}
        throw error
      }
    },
    close() {
      if (closed) return
      closed = true
      slots.close()
      db.close()
    },
  })
}
