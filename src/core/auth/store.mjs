import { createHash } from 'node:crypto'
import { openPrivateDatabase } from '../state/private-database.mjs'
import { openActivity } from '../audit/activity.mjs'

const now = () => Math.floor(Date.now() / 1000)
const digest = value => createHash('sha256').update(value).digest('hex')
const credentialModels = new Set(['AuthorizationCode', 'AccessToken', 'RefreshToken'])

export class OAuthStateUnavailable extends Error {}

function validateWorkspaceGrant(grant, id, familyId, { allowLegacy = false } = {}) {
  const capabilities = grant?.capabilities
  if (!grant || typeof grant.grantId !== 'string' || !/^[a-zA-Z0-9_-]{20,256}$/.test(grant.grantId) ||
      id !== familyId || digest(grant.grantId) !== id || typeof grant.workspaceId !== 'string' ||
      !/^[a-f0-9]{64}$/.test(grant.workspaceId) || !Number.isSafeInteger(grant.expiresAt) || grant.expiresAt <= 0 ||
      !Array.isArray(capabilities) || capabilities[0] !== 'read' ||
      (capabilities.length !== 1 && (capabilities.length !== 2 || capabilities[1] !== 'write')) ||
      (grant.clientId !== undefined && (typeof grant.clientId !== 'string' || !grant.clientId)) ||
      (grant.redirectDigest !== undefined && (typeof grant.redirectDigest !== 'string' ||
        !/^[a-f0-9]{64}$/.test(grant.redirectDigest)))) {
    throw new Error('Workspace grant binding is invalid')
  }
  const bound = grant.clientId !== undefined && grant.redirectDigest !== undefined
  if (!bound && !allowLegacy) throw new Error('Workspace grant lacks an exact registration binding')
  return bound
}

export function openOAuthStore(path, onGrantRevoked = () => {}) {
  let db
  let activityDb
  try {
    db = openPrivateDatabase(path, 2000)
    const store = initializeStore(db, onGrantRevoked)
    // Keep routine activity writes on their existing sync policy.
    activityDb = openPrivateDatabase(path, 2000)
    activityDb.exec('PRAGMA secure_delete = ON; PRAGMA synchronous = FULL;')
    const activity = openActivity(activityDb)
    return {
      ...store,
      activity,
      close() {
        try {
          activityDb.close()
        } finally {
          db.close()
        }
      },
    }
  } catch (error) {
    activityDb?.close()
    db?.close()
    throw new OAuthStateUnavailable('OAuth state database could not be opened or verified', { cause: error })
  }
}

function initializeStore(db, onGrantRevoked) {
  if (db.prepare('PRAGMA quick_check(1)').get()?.quick_check !== 'ok') {
    throw new Error('OAuth database integrity check failed')
  }
  db.exec(`
    PRAGMA secure_delete = ON;
    PRAGMA synchronous = EXTRA;
    PRAGMA fullfsync = ON;
    CREATE TABLE IF NOT EXISTS oauth_records (
      model TEXT NOT NULL, id TEXT NOT NULL, payload TEXT NOT NULL,
      expires INTEGER NOT NULL, consumed INTEGER, grant_id TEXT, uid TEXT, user_code TEXT,
      PRIMARY KEY (model, id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS oauth_expiry ON oauth_records(expires);
    CREATE INDEX IF NOT EXISTS oauth_grant ON oauth_records(grant_id);
    CREATE TABLE IF NOT EXISTS workspace_selection (
      slot INTEGER PRIMARY KEY CHECK (slot = 1), path TEXT NOT NULL, workspace_id TEXT NOT NULL
    ) STRICT;
    CREATE TABLE IF NOT EXISTS staged_writes (name TEXT PRIMARY KEY, inode TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS public_origin (
      slot INTEGER PRIMARY KEY CHECK (slot = 1), origin TEXT NOT NULL
    ) STRICT;
  `)
  if (db.prepare('PRAGMA synchronous').get()?.synchronous !== 3 ||
      db.prepare('PRAGMA fullfsync').get()?.fullfsync !== 1) {
    throw new Error('OAuth database durability settings are unavailable')
  }
  const invalidPayload = db.prepare(`
    SELECT 1 FROM oauth_records
    WHERE CASE WHEN json_valid(payload) THEN json_type(payload) <> 'object' ELSE 1 END
    LIMIT 1
  `).get()
  if (invalidPayload) throw new Error('OAuth record payload is invalid')
  const models = [...credentialModels]
  db.prepare(`
    UPDATE oauth_records SET payload = json_remove(payload, '$.jti')
    WHERE model IN (${models.map(() => '?').join(', ')}) AND json_type(payload, '$.jti') IS NOT NULL
  `).run(...models)
  const select = 'SELECT id, grant_id, payload, consumed FROM oauth_records'
  const decode = (row, model, suppliedId) => {
    if (!row) return undefined
    const payload = JSON.parse(row.payload)
    if (model === 'WorkspaceGrant') validateWorkspaceGrant(payload, row.id, row.grant_id)
    if (credentialModels.has(model) && suppliedId !== undefined) payload.jti = suppliedId
    if (row.consumed !== null) payload.consumed = row.consumed
    return payload
  }
  const bindings = `${select} WHERE model = 'WorkspaceGrant'`
  const revoke = db.prepare("DELETE FROM oauth_records WHERE grant_id = ? OR (model = 'Grant' AND id = ?)")
  const legacy = []
  for (const row of db.prepare(bindings).iterate()) {
    if (!validateWorkspaceGrant(JSON.parse(row.payload), row.id, row.grant_id, { allowLegacy: true })) legacy.push(row.id)
  }
  if (legacy.length) {
    db.exec('BEGIN IMMEDIATE')
    try {
      for (const key of legacy) revoke.run(key, key)
      db.exec('COMMIT')
    } catch (error) {
      db.exec('ROLLBACK')
      throw error
    }
  }
  const markStage = db.prepare(`
    INSERT INTO staged_writes (name, inode) SELECT ?, ? WHERE (SELECT count(*) FROM staged_writes) < 64
  `)
  const stagedWrites = db.prepare('SELECT name, inode FROM staged_writes ORDER BY rowid LIMIT 64')
  const clearStage = db.prepare('DELETE FROM staged_writes WHERE name = ? AND inode = ?')
  const find = db.prepare(`${select} WHERE model = ? AND id = ? AND expires > ?`)
  const findUid = db.prepare(`${select} WHERE model = ? AND uid = ? AND expires > ?`)
  const findUserCode = db.prepare(`${select} WHERE model = ? AND user_code = ? AND expires > ?`)
  const sweep = db.prepare('DELETE FROM oauth_records WHERE expires <= ?')
  const count = db.prepare('SELECT count(*) AS total FROM oauth_records')
  const put = db.prepare(`
    INSERT INTO oauth_records (model, id, payload, expires, grant_id, uid, user_code)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT (model, id) DO UPDATE SET payload = excluded.payload, expires = excluded.expires,
      grant_id = excluded.grant_id, uid = excluded.uid, user_code = excluded.user_code
  `)
  const listBindings = db.prepare(`${bindings} AND expires > ?`)
  const remove = db.prepare('DELETE FROM oauth_records WHERE model = ? AND id = ?')
  const consume = db.prepare('UPDATE oauth_records SET consumed = ? WHERE model = ? AND id = ? AND consumed IS NULL AND expires > ?')
  const selectedWorkspace = db.prepare('SELECT path, workspace_id AS id FROM workspace_selection WHERE slot = 1')
  const saveWorkspace = db.prepare(`
    INSERT INTO workspace_selection (slot, path, workspace_id) VALUES (1, ?, ?)
    ON CONFLICT(slot) DO UPDATE SET path = excluded.path, workspace_id = excluded.workspace_id
  `)
  const clearWorkspace = db.prepare('DELETE FROM workspace_selection WHERE slot = 1')

  class Adapter {
    constructor(model) { this.model = model }

    async upsert(id, payload, expiresIn) {
      const time = now()
      const key = digest(id)
      if (!Number.isSafeInteger(expiresIn) || expiresIn <= 0) throw new Error('Invalid OAuth record lifetime')
      if (this.model === 'WorkspaceGrant') validateWorkspaceGrant(payload, key, key)
      let stored = payload
      if (credentialModels.has(this.model)) {
        stored = { ...payload }
        delete stored.jti
      }
      db.exec('BEGIN IMMEDIATE')
      try {
        sweep.run(time)
        if (!find.get(this.model, key, time) && count.get().total >= 10_000) {
          throw new Error('OAuth store capacity reached')
        }
        put.run(this.model, key, JSON.stringify(stored), time + expiresIn,
          payload.grantId ? digest(payload.grantId) : null,
          payload.uid ? digest(payload.uid) : null,
          payload.userCode ? digest(payload.userCode) : null)
        db.exec('COMMIT')
      } catch (error) {
        db.exec('ROLLBACK')
        throw error
      }
    }

    // The provider needs jti to consume opaque credentials. Restore it from the validated lookup key.
    async find(id) { return decode(find.get(this.model, digest(id), now()), this.model, id) }
    async findByUid(uid) { return decode(findUid.get(this.model, digest(uid), now()), this.model) }
    async findByUserCode(code) { return decode(findUserCode.get(this.model, digest(code), now()), this.model) }
    async destroy(id) { remove.run(this.model, digest(id)) }

    async consume(id) {
      const time = now()
      if (consume.run(time, this.model, digest(id), time).changes !== 1) {
        throw new Error('OAuth record unavailable or already consumed')
      }
    }

    async revokeByGrantId(id) {
      const key = digest(id)
      if (revoke.run(key, key).changes !== 0) onGrantRevoked(id)
    }
  }

  return {
    Adapter,
    bindPublicOrigin(origin) {
      const saved = db.prepare('SELECT origin FROM public_origin WHERE slot = 1').get()
      if (saved) {
        if (origin !== saved.origin) throw new Error('The state directory is pinned to a different HTTPS origin')
      } else if (origin) {
        if (listBindings.get(now())) throw new Error('Use a separate state directory for the HTTPS origin')
        db.prepare('INSERT INTO public_origin (slot, origin) VALUES (1, ?)').run(origin)
      }
    },
    stagingJournal: {
      add(name, inode) {
        if (markStage.run(name, inode).changes !== 1) throw new Error('Staging recovery journal is full')
      },
      entries: () => stagedWrites.all(),
      remove: (name, inode) => clearStage.run(name, inode),
    },
    workspaceSelection: () => selectedWorkspace.get(),
    rememberWorkspace: workspace => workspace ? saveWorkspace.run(workspace.canonicalPath, workspace.id) : clearWorkspace.run(),
    listGrants: () => listBindings.all(now()).map(row => decode(row, 'WorkspaceGrant')),
  }
}
