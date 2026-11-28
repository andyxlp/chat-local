import assert from 'node:assert/strict'
import test from 'node:test'
import { createCommandApprovals } from '../src/core/policy/command-approvals.mjs'

const binding = { clientId: 'fixture-client', grantId: 'fixture-grant', workspaceId: 'fixture-workspace',
  generation: 1, expiresAt: 1_000_000 }
const action = { tool: 'execute_command', command: 'printf synthetic-fixture', cwd: '/tmp/fixture-workspace', timeoutMs: 5000 }

test('approval is private, exact and atomically consumed once', () => {
  const { client, owner } = createCommandApprovals({ now: () => 1000, monotonic: () => 200 })
  const input = { ...action }
  const pending = client.request(binding, input)
  input.command = 'changed outside the queue'
  assert.match(pending.id, /^[a-f0-9]{48}$/)
  assert.deepEqual(pending, { id: pending.id, status: 'pending', expiresAt: 181_000 })
  assert.deepEqual(owner.pending()[0].action, action)
  assert.equal(client.consume(binding, pending.id, action), false)
  for (const change of [
    { clientId: 'other-client' }, { grantId: 'other-grant' }, { workspaceId: 'other-workspace' }, { generation: 2 },
  ]) assert.equal(client.status({ ...binding, ...change }, pending.id), undefined)
  assert.equal(owner.decide(pending.id, true), true)
  assert.equal(owner.decide(pending.id, true), false)
  assert.deepEqual(owner.pending(), [])
  assert.equal(client.status(binding, pending.id).status, 'approved')
  for (const change of [
    { command: action.command + ' ' }, { cwd: '/tmp/other' }, { timeoutMs: 5001 }, { tool: 'start_job' },
  ]) assert.equal(client.consume(binding, pending.id, { ...action, ...change }), false)
  assert.equal(client.consume({ ...binding, generation: 2 }, pending.id, action), false)
  assert.equal(client.consume(binding, pending.id, action), true)
  assert.equal(client.consume(binding, pending.id, action), false)
  assert.equal(client.status(binding, pending.id).status, 'consumed')
})

test('denial, expiry, pause and revocation discard approvals', () => {
  let time = 1000
  let elapsed = 10
  const { client, owner } = createCommandApprovals({ now: () => time, monotonic: () => elapsed })
  const denied = client.request(binding, action)
  assert.equal(owner.decide(denied.id, false), true)
  assert.equal(owner.decide(denied.id, true), false)
  assert.equal(client.status(binding, denied.id).status, 'denied')
  assert.equal(client.consume(binding, denied.id, action), false)

  const shortGrant = { ...binding, expiresAt: time + 100 }
  const short = client.request(shortGrant, action)
  assert.equal(short.expiresAt, shortGrant.expiresAt)
  assert.equal(owner.decide(short.id, true), true)
  time -= 100
  elapsed += 100
  assert.equal(client.status(shortGrant, short.id).status, 'expired')
  assert.equal(client.consume(shortGrant, short.id, action), false)
  time = shortGrant.expiresAt
  assert.deepEqual(client.request(shortGrant, action), { code: 'REVOKED' })

  const first = client.request(binding, action)
  const other = { ...binding, grantId: 'separate-grant' }
  const second = client.request(other, action)
  owner.revoke(binding.grantId)
  assert.equal(client.status(binding, first.id), undefined)
  assert.equal(client.status(other, second.id).status, 'pending')
  owner.clear()
  assert.equal(client.status(other, second.id), undefined)
})

test('approval requests enforce bounded capacity and reject ambiguous owner-display text', () => {
  let elapsed = 0
  const { client, owner } = createCommandApprovals({ now: () => 1000, monotonic: () => elapsed })
  assert.throws(() => client.request(binding, { ...action, command: 'synthetic\x1b[2J' }), TypeError)
  assert.throws(() => client.request(binding, { ...action, command: '\ud800' }), TypeError)
  assert.throws(() => client.request(binding, { ...action, cwd: '/tmp/fixture/../changed' }), TypeError)
  assert.throws(() => client.request(binding, { ...action, timeoutMs: 600_001 }), TypeError)
  assert.throws(() => client.request(binding, { ...action, tool: 'start_job', timeoutMs: 3_600_001 }), TypeError)
  for (let index = 0; index < 8; index++) client.request({ ...binding, grantId: `fixture-grant-${index}` }, action)
  assert.deepEqual(client.request(binding, action), { code: 'APPROVAL_LIMIT' })
  for (let owner = 1; owner < 8; owner++) {
    for (let index = 0; index < 8; index++) client.request({ ...binding, clientId: `client-${owner}` }, action)
  }
  assert.equal(owner.pending().length, 64)
  assert.deepEqual(client.request({ ...binding, clientId: 'new-client' }, action), { code: 'APPROVAL_LIMIT' })
  elapsed = 180_000
  assert.deepEqual(owner.pending(), [])
  assert.equal(client.request(binding, { ...action, tool: 'start_job', timeoutMs: 3_600_000 }).status, 'pending')
})
