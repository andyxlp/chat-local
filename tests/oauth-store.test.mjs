import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { openOAuthStore } from '../src/core/auth/store.mjs'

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
