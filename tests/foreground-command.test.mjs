import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, realpath, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { runForegroundCommand } from '../src/core/execution/foreground.mjs'
import { createJobRegistry } from '../src/core/execution/jobs.mjs'
import { openWorkspace } from '../src/core/files/workspace.mjs'

async function fixture(t) {
  const directory = await mkdtemp('/tmp/chatlocal-foreground-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const root = join(directory, 'workspace')
  const state = join(directory, 'state')
  await mkdir(root)
  await mkdir(state, { mode: 0o700 })
  return { directory, root, workspace: await openWorkspace(root, state) }
}

test('native foreground command starts in the pinned workspace with a clean environment', async t => {
  const { directory, root, workspace } = await fixture(t)
  process.env.CHATLOCAL_WORKER_FIXTURE = 'secret fixture'
  t.after(() => { delete process.env.CHATLOCAL_WORKER_FIXTURE })
  const outcome = await runForegroundCommand(workspace, {
    command: 'pwd; printf "%s\\n" "$PATH"; printf "%s" "${CHATLOCAL_WORKER_FIXTURE-unset}" >&2; exit 7',
    timeoutMs: 3000,
  })
  assert.deepEqual(outcome, { exitCode: 7, termination: 'exited',
    stdout: `${await realpath(root)}\n/usr/bin:/bin:/usr/sbin:/sbin\n`, stderr: 'unset', truncated: false })
  await rename(root, join(directory, 'detached'))
  await mkdir(root)
  const refused = await runForegroundCommand(workspace, { command: 'printf fixture > unexpected.txt', timeoutMs: 3000 })
  assert.notEqual(refused.exitCode, 0)
  assert.deepEqual(await readdir(root), [])
  assert.deepEqual(await readdir(join(directory, 'detached')), [])
})

test('native background job exposes incremental output before completion', { timeout: 5000 }, async t => {
  const { root, workspace } = await fixture(t)
  const jobs = createJobRegistry()
  const binding = { clientId: 'fixture-client', grantId: 'fixture-grant', workspaceId: workspace.id,
    expiresAt: Date.now() + 4000 }
  const { job } = jobs.start(binding, workspace, {
    command: 'printf first; while [ ! -f release ]; do /bin/sleep 0.05; done; printf second >&2', timeoutMs: 3500,
  }, () => true)
  try {
    const waitFor = async predicate => {
      const deadline = performance.now() + 1500
      let status
      do {
        status = jobs.status(binding, job.id)
        if (predicate(status)) return status
        await delay(10)
      } while (performance.now() < deadline)
      throw new Error('Native background job did not reach the expected state')
    }
    const running = await waitFor(status => status.output.length > 0)
    assert.equal(running.state, 'running')
    assert.deepEqual(running.output, [{ stream: 'stdout', text: 'first' }])
    await writeFile(join(root, 'release'), '')
    const completed = await waitFor(status => status.state === 'completed')
    assert.equal(completed.exitCode, 0)
    assert.deepEqual(jobs.status(binding, job.id, running.next_cursor).output, [{ stream: 'stderr', text: 'second' }])
  } finally {
    await jobs.stopAll()
  }
})

test('foreground output is bounded and unfinished in-group children are stopped', async t => {
  const { root, workspace } = await fixture(t)
  const large = await runForegroundCommand(workspace, { command: '/usr/bin/head -c 300000 /dev/zero', timeoutMs: 3000 })
  assert.equal(large.exitCode, 0)
  assert.equal(Buffer.byteLength(large.stdout), 256 * 1024)
  assert.equal(large.truncated, true)
  const binary = await runForegroundCommand(workspace, {
    command: "/usr/bin/head -c 100000 /dev/zero | LC_ALL=C /usr/bin/tr '\\000' '\\377'",
    timeoutMs: 3000,
  })
  assert.equal(binary.exitCode, 0)
  assert.equal(binary.truncated, true)
  assert.ok(Buffer.byteLength(binary.stdout) > 256 * 1024 - 4 && Buffer.byteLength(binary.stdout) <= 256 * 1024)
  const processGroup = await runForegroundCommand(workspace, {
    command: '(/bin/sleep 0.4; printf unexpected > survived.txt) & printf finished', timeoutMs: 3000,
  })
  assert.equal(processGroup.stdout, 'finished')
  assert.equal(processGroup.exitCode, 0)
  const timed = await runForegroundCommand(workspace, {
    command: '/bin/sleep 0.4; printf unexpected > timed.txt', timeoutMs: 50,
  })
  assert.equal(timed.termination, 'timeout')
  const abort = new AbortController()
  const pending = runForegroundCommand(workspace, {
    command: '/bin/sleep 0.4; printf unexpected > canceled.txt', timeoutMs: 3000,
  }, abort.signal)
  await delay(50)
  abort.abort()
  assert.equal((await pending).termination, 'canceled')
  await delay(450)
  assert.deepEqual(await readdir(root), [])
})
