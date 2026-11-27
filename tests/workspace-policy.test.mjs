import assert from 'node:assert/strict'
import test from 'node:test'
import { workspaceDenial } from '../src/core/policy/workspace.mjs'

const allowedRead = {
  grant: { workspaceId: 'fixture', capabilities: ['read', 'write'], expiresAt: 100 },
  state: { workspaceId: 'fixture', remoteEnabled: true, mode: 'review' },
  workspaceId: 'fixture',
  capability: 'read',
  now: 99,
}

test('workspace access needs a live grant and enabled remote state', () => {
  assert.equal(workspaceDenial(allowedRead), null)
  assert.equal(workspaceDenial({ ...allowedRead, grant: null }), 'AUTH_REQUIRED')
  assert.equal(workspaceDenial({ ...allowedRead, now: 100 }), 'REVOKED')
  assert.equal(workspaceDenial({
    ...allowedRead, grant: { ...allowedRead.grant, revoked: true },
  }), 'REVOKED')
  assert.equal(workspaceDenial({
    ...allowedRead, state: { ...allowedRead.state, remoteEnabled: false },
  }), 'REMOTE_PAUSED')
})

test('a new selected workspace requires its own grant', () => {
  assert.equal(workspaceDenial({
    ...allowedRead, workspaceId: 'other', state: { ...allowedRead.state, workspaceId: 'other' },
  }), 'WORKSPACE_NOT_APPROVED')
})

test('a mode change can narrow access and cannot expand a grant ceiling', () => {
  const write = { ...allowedRead, capability: 'write' }
  assert.equal(workspaceDenial(write), 'POLICY_DENIED')
  const edit = { ...write, state: { ...write.state, mode: 'edit' } }
  assert.equal(workspaceDenial(edit), null)
  assert.equal(workspaceDenial({
    ...edit, grant: { ...edit.grant, capabilities: ['read'] },
  }), 'POLICY_DENIED')
  assert.equal(workspaceDenial({ ...edit, capability: 'execute' }), 'POLICY_DENIED')
})
