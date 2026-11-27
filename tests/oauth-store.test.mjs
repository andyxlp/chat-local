import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { join } from 'node:path'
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
