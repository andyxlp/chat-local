import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readdir, realpath, rename, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { runForegroundCommand } from '../src/core/execution/foreground.mjs'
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
