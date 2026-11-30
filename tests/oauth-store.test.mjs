import assert from 'node:assert/strict'
import { chmod, lstat, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { openOAuthStore, OAuthStateUnavailable } from '../src/core/auth/store.mjs'

test('OAuth and staging records use the macOS durability settings', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-durable-state-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const exec = DatabaseSync.prototype.exec
  const settings = {}
  t.mock.method(DatabaseSync.prototype, 'exec', function (sql) {
    const result = exec.call(this, sql)
    const table = /CREATE TABLE IF NOT EXISTS (staged_writes|activity)\b/.exec(sql)?.[1]
    if (table) {
      settings[table] = {
        synchronous: this.prepare('PRAGMA synchronous').get().synchronous,
        fullfsync: this.prepare('PRAGMA fullfsync').get().fullfsync,
      }
    }
    return result
  })
  openOAuthStore(join(directory, 'oauth.sqlite')).close()
  assert.deepEqual(settings, {
    staged_writes: { synchronous: 3, fullfsync: 1 },
    activity: { synchronous: 2, fullfsync: 0 },
  })
})

test('OAuth adapter persists atomic consumption and family revocation across restart', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-oauth-')
  t.after(() => rm(directory, { force: true, recursive: true }))
  const path = join(directory, 'oauth.sqlite')
  let store = openOAuthStore(path)
  try {
    let refresh = new store.Adapter('RefreshToken')
    await refresh.upsert('old', { grantId: 'grant' }, 60)
    await refresh.upsert('new', { grantId: 'grant' }, 60)
    const consumed = await Promise.allSettled([refresh.consume('old'), refresh.consume('old')])
    assert.equal(consumed.filter(result => result.status === 'fulfilled').length, 1)
    store.close()
    store = openOAuthStore(path)
    refresh = new store.Adapter('RefreshToken')
    assert.ok((await refresh.find('old')).consumed)
    await refresh.revokeByGrantId('grant')
    assert.equal(await refresh.find('new'), undefined)
    store.close()
    store = openOAuthStore(path)
    assert.equal(await new store.Adapter('RefreshToken').find('old'), undefined)
  } finally {
    store.close()
  }
})

test('database startup preserves and rejects untrusted SQLite sidecars', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-sidecars-')
  t.after(() => rm(directory, { force: true, recursive: true }))
  const path = join(directory, 'oauth.sqlite')
  openOAuthStore(path).close()
  const kept = join(directory, 'unrelated.txt')
  await writeFile(kept, 'synthetic unrelated bytes', { mode: 0o600 })
  const rejectOpen = () => assert.throws(() => openOAuthStore(path).close(), OAuthStateUnavailable)
  for (const suffix of ['-shm', '-wal', '-journal']) {
    const sidecar = path + suffix
    await symlink(kept, sidecar)
    rejectOpen()
    assert.equal((await lstat(sidecar)).isSymbolicLink(), true)
    assert.equal(await readFile(kept, 'utf8'), 'synthetic unrelated bytes')
    await rm(sidecar)
  }
  const sidecar = path + '-shm'
  await writeFile(sidecar, 'synthetic sidecar bytes', { mode: 0o644 })
  await chmod(sidecar, 0o644)
  rejectOpen()
  assert.equal(await readFile(sidecar, 'utf8'), 'synthetic sidecar bytes')
  await rm(sidecar)
  openOAuthStore(path).close()
})

test('opening an older store removes duplicate plaintext credentials and preserves lookup', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-opaque-keys-')
  t.after(() => rm(directory, { force: true, recursive: true }))
  const path = join(directory, 'oauth.sqlite')
  const credentials = new Map([
    ['AuthorizationCode', 'synthetic-authorization-code'],
    ['AccessToken', 'synthetic-access-token'],
    ['RefreshToken', 'synthetic-refresh-token'],
  ])
  const initial = openOAuthStore(path)
  try {
    for (const [model, id] of credentials) await new initial.Adapter(model).upsert(id, { jti: id }, 60)
  } finally {
    initial.close()
  }
  const legacy = new DatabaseSync(path)
  try {
    const restore = legacy.prepare("UPDATE oauth_records SET payload = json_set(payload, '$.jti', ?) WHERE model = ?")
    for (const [model, id] of credentials) restore.run(id, model)
  } finally {
    legacy.close()
  }
  const snapshot = await readFile(path)
  for (const id of credentials.values()) assert.equal(snapshot.includes(id), true)

  const migrated = openOAuthStore(path)
  try {
    for (const [model, id] of credentials) {
      assert.equal((await new migrated.Adapter(model).find(id)).jti, id)
    }
  } finally {
    migrated.close()
  }
  const cleaned = await readFile(path)
  for (const id of credentials.values()) assert.equal(cleaned.includes(id), false)
})

test('workspace grant records fail closed when a stored binding has invalid shape or identity', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-grant-integrity-')
  t.after(() => rm(directory, { force: true, recursive: true }))
  const path = join(directory, 'oauth.sqlite')
  const grantId = 'synthetic-workspace-grant-id'
  const grant = { grantId, workspaceId: 'a'.repeat(64), capabilities: ['read'], expiresAt: Date.now() + 60_000,
    clientId: 'fixture-client', redirectDigest: 'b'.repeat(64) }
  const initial = openOAuthStore(path)
  try {
    await new initial.Adapter('WorkspaceGrant').upsert(grantId, grant, 60)
    assert.deepEqual(initial.listGrants(), [grant])
  } finally {
    initial.close()
  }
  for (const change of [
    { expiresAt: String(grant.expiresAt) },
    { capabilities: ['read', 'unexpected'] },
    { grantId: 'unrelated-workspace-grant' },
  ]) {
    const live = openOAuthStore(path)
    const fixture = new DatabaseSync(path)
    const update = fixture.prepare("UPDATE oauth_records SET payload = ? WHERE model = 'WorkspaceGrant'")
    const invalid = JSON.stringify({ ...grant, ...change })
    try {
      try {
        update.run(invalid)
        const adapter = new live.Adapter('WorkspaceGrant')
        await assert.rejects(adapter.find(grantId))
        assert.throws(live.listGrants)
      } finally {
        live.close()
      }
      assert.throws(() => {
        const unexpected = openOAuthStore(path)
        unexpected.close()
      }, OAuthStateUnavailable)
      assert.equal(fixture.prepare("SELECT payload FROM oauth_records WHERE model = 'WorkspaceGrant'").get().payload,
        invalid)
    } finally {
      update.run(JSON.stringify(grant))
      fixture.close()
    }
  }
  const recovered = openOAuthStore(path)
  try {
    assert.deepEqual(await new recovered.Adapter('WorkspaceGrant').find(grantId), grant)
  } finally {
    recovered.close()
  }
})

test('startup revokes OAuth families that lack an exact local registration binding', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-legacy-grant-')
  t.after(() => rm(directory, { force: true, recursive: true }))
  const path = join(directory, 'oauth.sqlite')
  const valid = { grantId: 'current-synthetic-grant-id', workspaceId: 'a'.repeat(64), capabilities: ['read'],
    expiresAt: Date.now() + 60_000, clientId: 'fixture-client', redirectDigest: 'b'.repeat(64) }
  const legacy = { ...valid, grantId: 'legacy-synthetic-grant-id' }
  const credentials = [['AccessToken', 'legacy-access'], ['RefreshToken', 'legacy-refresh'], ['AuthorizationCode', 'legacy-code']]
  const initial = openOAuthStore(path)
  try {
    for (const binding of [valid, legacy]) await new initial.Adapter('WorkspaceGrant').upsert(binding.grantId, binding, 60)
    await new initial.Adapter('Grant').upsert(legacy.grantId, { clientId: legacy.clientId }, 60)
    for (const [model, id] of credentials) await new initial.Adapter(model).upsert(id, { grantId: legacy.grantId }, 60)
    await new initial.Adapter('AccessToken').upsert('current-access', { grantId: valid.grantId }, 60)
  } finally {
    initial.close()
  }
  const fixture = new DatabaseSync(path)
  try {
    fixture.prepare(`UPDATE oauth_records SET payload = json_remove(payload, '$.redirectDigest')
      WHERE model = 'WorkspaceGrant' AND json_extract(payload, '$.grantId') = ?`).run(legacy.grantId)
  } finally {
    fixture.close()
  }
  const migrated = openOAuthStore(path)
  try {
    assert.deepEqual(migrated.listGrants(), [valid])
    assert.equal(await new migrated.Adapter('Grant').find(legacy.grantId), undefined)
    for (const [model, id] of credentials) assert.equal(await new migrated.Adapter(model).find(id), undefined)
    assert.equal((await new migrated.Adapter('AccessToken').find('current-access')).grantId, valid.grantId)
    const { redirectDigest, ...unbound } = legacy
    await assert.rejects(new migrated.Adapter('WorkspaceGrant').upsert(unbound.grantId, unbound, 60))
  } finally {
    migrated.close()
  }
})

test('activity history retains at most 1000 events for seven days', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-activity-')
  t.after(() => rm(directory, { force: true, recursive: true }))
  t.mock.timers.enable({ apis: ['Date'], now: 1000 })
  const store = openOAuthStore(join(directory, 'oauth.sqlite'))
  try {
    for (let event = 0; event < 1002; event++) {
      store.activity.record('read_file', 'success')
      t.mock.timers.tick(1)
    }
    store.activity.record('workspace-path-should-never-be-stored', 'success')
    const { events, degraded } = store.activity.history()
    assert.equal(degraded, false)
    assert.equal(events.length, 1000)
    assert.equal(events.at(-1).time, 1002)
    assert.equal(events[0].time, 2001)
    t.mock.timers.tick(7 * 24 * 60 * 60 * 1000)
    assert.deepEqual(store.activity.history().events, [])
  } finally {
    store.close()
  }
})

test('activity migration preserves entries that predate client attribution', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-activity-migration-')
  t.after(() => rm(directory, { force: true, recursive: true }))
  const path = join(directory, 'oauth.sqlite')
  const time = Date.now()
  await writeFile(path, '', { mode: 0o600 })
  const old = new DatabaseSync(path)
  try {
    old.exec(`
      CREATE TABLE activity (
        id INTEGER PRIMARY KEY, time INTEGER NOT NULL, operation TEXT NOT NULL, outcome TEXT NOT NULL
      ) STRICT
    `)
    old.prepare('INSERT INTO activity (time, operation, outcome) VALUES (?, ?, ?)').run(time, 'mode_review', 'success')
  } finally {
    old.close()
  }
  const store = openOAuthStore(path)
  try {
    assert.deepEqual({ ...store.activity.history().events[0] },
      { time, operation: 'mode_review', outcome: 'success', clientId: null })
    store.activity.record('read_file', 'success', 'registered-client')
    assert.equal(store.activity.history().events[0].clientId, 'registered-client')
  } finally {
    store.close()
  }
})
