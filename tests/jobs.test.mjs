import assert from 'node:assert/strict'
import test from 'node:test'
import { createJobRegistry } from '../src/core/execution/jobs.mjs'

const binding = { clientId: 'fixture-client', grantId: 'fixture-grant', workspaceId: 'fixture-workspace', expiresAt: 120_000 }
const action = { command: 'printf fixture', timeoutMs: 5000 }

function fixture() {
  const tasks = []
  const jobs = createJobRegistry({ now: () => 1000, launch(_workspace, _action, signal, output) {
    const result = Promise.withResolvers()
    tasks.push({ ...result, signal, output })
    return result.promise
  } })
  return { tasks, jobs, start: (scope = binding, authorize = () => true) => jobs.start(scope, {}, action, authorize) }
}

test('jobs start only after admission, and scoped status pages bounded output', async () => {
  const { jobs, tasks, start } = fixture()
  assert.deepEqual(start(binding, () => false), { code: 'APPROVAL_REJECTED' })
  assert.equal(tasks.length, 0)
  const { id } = start().job
  assert.equal(jobs.status(binding, id).state, 'running')
  for (const scope of [{ clientId: 'other' }, { grantId: 'other' }, { workspaceId: 'other' }]) {
    const other = { ...binding, ...scope }
    assert.equal(jobs.status(other, id), undefined)
    assert.equal(jobs.stop(other, id), undefined)
    assert.deepEqual(jobs.list(other).jobs, [])
  }
  tasks[0].output('stdout', Buffer.from('é'.repeat(20_000)))
  tasks[0].output('stderr', Buffer.from('fixture diagnostic'))
  const first = jobs.status(binding, id)
  assert.equal(first.output.length, 8)
  assert.equal(first.next_cursor, 8)
  assert.ok(first.output.every(chunk => chunk.stream === 'stdout' && !chunk.text.includes('\uFFFD')))
  const second = jobs.status(binding, id, first.next_cursor)
  assert.equal(second.next_cursor, 11)
  assert.equal(second.output.at(-1).text, 'fixture diagnostic')
  tasks[0].output('stderr', Buffer.alloc(256 * 1024, 0x61))
  tasks[0].resolve({ exitCode: 0, termination: 'exited', truncated: false })
  await Promise.resolve()
  const final = jobs.status(binding, id)
  assert.equal(final.state, 'completed')
  assert.equal(final.exitCode, 0)
  assert.equal(final.truncated, true)
  assert.equal(jobs.list(binding).jobs[0].id, id)
  assert.equal('output' in jobs.owner.list().jobs[0], false)
})

test('accepted stops report stopping until the worker settles and respect active caps', async () => {
  const { jobs, tasks, start } = fixture()
  const ids = Array.from({ length: 4 }, () => start().job.id)
  assert.deepEqual(start({ ...binding, grantId: 'other-grant' }), { code: 'JOB_LIMIT' })
  const other = { ...binding, clientId: 'other-client', grantId: 'other-grant' }
  const others = Array.from({ length: 4 }, () => start(other).job.id)
  assert.deepEqual(start({ ...binding, clientId: 'third-client' }), { code: 'JOB_LIMIT' })
  assert.equal(jobs.list(binding, 0, 2).next_offset, 2)
  assert.equal(jobs.owner.stop(ids[0]).state, 'stopping')
  assert.equal(tasks[0].signal.aborted, true)
  assert.equal(tasks[4].signal.aborted, false)
  const revoking = jobs.revoke(other.grantId)
  assert.ok(tasks.slice(4).every(task => task.signal.aborted))
  assert.equal(jobs.status(other, others[0]), undefined)
  assert.deepEqual(start({ ...binding, clientId: 'third-client' }), { code: 'JOB_LIMIT' })
  tasks[0].resolve({ exitCode: 137, termination: 'canceled', truncated: false })
  await Promise.resolve()
  assert.equal(jobs.status(binding, ids[0]).state, 'canceled')
  tasks.slice(4).forEach(task => task.resolve({ exitCode: 137, termination: 'canceled', truncated: false }))
  await revoking
  const draining = jobs.stopAll()
  assert.ok(tasks.every(task => task.signal.aborted))
  tasks.slice(1, 4).forEach(task => task.resolve({ exitCode: 137, termination: 'canceled', truncated: false }))
  await draining
  assert.equal(jobs.owner.list().jobs.filter(job => job.state === 'canceled').length, 4)
})
