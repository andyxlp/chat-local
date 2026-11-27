import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { openWorkspace } from '../src/core/files/workspace.mjs'

async function withStagedCreate(t, verify) {
  const temp = await realpath(await mkdtemp('/tmp/chatlocal-create-'))
  t.after(() => rm(temp, { force: true, recursive: true }))
  const root = join(temp, 'workspace')
  const state = join(temp, 'state')
  await mkdir(root)
  await mkdir(state, { mode: 0o700 })
  const [workspaceIdentity, stateIdentity] = await Promise.all([lstat(root), lstat(state)])
  const content = Buffer.from('synthetic staged bytes')
  const helper = fileURLToPath(new URL('../build/workspace-file', import.meta.url))
  const child = spawn(helper, [
    'create', root, String(workspaceIdentity.dev), String(workspaceIdentity.ino),
    state, String(stateIdentity.dev), String(stateIdentity.ino), 'new.txt', String(content.length),
  ], { stdio: ['pipe', 'pipe', 'ignore'], timeout: 3000 })
  child.stdin.on('error', () => child.kill())
  const closed = once(child, 'close')
  try {
    child.stdin.write(content)
    const ready = await Promise.race([
      once(child.stdout, 'data').then(([chunk]) => chunk.toString()),
      closed.then(() => 'helper closed'),
    ])
    assert.equal(ready, 'R')
    await verify({ root, state, closed, finish(confirmation) {
      child.stdin.end(confirmation)
      return closed
    } })
  } finally {
    child.stdin.end()
    await closed
  }
}

test('native create discards its staged file if the daemon closes before authorizing commit', async t => {
  await withStagedCreate(t, async ({ root, state, finish }) => {
    assert.equal((await readdir(state)).length, 1)
    await assert.rejects(lstat(join(root, 'new.txt')), { code: 'ENOENT' })
    assert.deepEqual(await finish(), [1, null])
    assert.deepEqual(await readdir(state), [])
    assert.deepEqual(await readdir(root), [])
  })
})

test('native create discards its staged bytes when the daemon stalls before commit', async t => {
  await withStagedCreate(t, async ({ root, state, closed }) => {
    assert.equal((await readdir(state)).length, 1)
    assert.deepEqual(await closed, [1, null])
    assert.deepEqual(await readdir(state), [])
    assert.deepEqual(await readdir(root), [])
  })
})

test('native create denies directory replacement between staging and commit', async t => {
  for (const location of ['root', 'state']) {
    await t.test(location, async t => {
      await withStagedCreate(t, async ({ root, state, finish }) => {
        const replaced = location === 'root' ? root : state
        const moved = replaced + '-moved'
        await rename(replaced, moved)
        await mkdir(replaced, { mode: 0o700 })
        const marker = join(replaced, 'marker.txt')
        await writeFile(marker, 'unrelated fixture')
        assert.deepEqual(await finish('C'), [1, null])
        assert.deepEqual(await readdir(moved), [])
        assert.deepEqual(await readdir(location === 'root' ? state : root), [])
        assert.deepEqual(await readdir(replaced), ['marker.txt'])
        assert.equal(await readFile(marker, 'utf8'), 'unrelated fixture')
      })
    })
  }
})

test('native create denies an occupied symlink without changing the entry or its target', async t => {
  await withStagedCreate(t, async ({ root, state, finish }) => {
    const target = join(root, 'kept.txt')
    const destination = join(root, 'new.txt')
    await writeFile(target, 'unrelated fixture')
    await symlink('kept.txt', destination)
    assert.notEqual((await finish('C'))[0], 0)
    assert.equal((await lstat(destination)).isSymbolicLink(), true)
    assert.equal(await readFile(target, 'utf8'), 'unrelated fixture')
    assert.deepEqual(await readdir(state), [])
  })
})

test('the workspace declines commit for an expired or canceled create', async t => {
  const temp = await mkdtemp('/tmp/chatlocal-create-expiry-')
  t.after(() => rm(temp, { force: true, recursive: true }))
  const root = join(temp, 'workspace')
  const state = join(temp, 'state')
  await mkdir(root)
  await mkdir(state, { mode: 0o700 })
  const workspace = await openWorkspace(root, state)
  await assert.rejects(workspace.create('new.txt', 'synthetic staged bytes', undefined, Date.now() - 1))
  const pause = new AbortController()
  const pending = workspace.create('paused.txt', 'synthetic staged bytes', pause.signal, Date.now() + 5000)
  pause.abort()
  await assert.rejects(pending)
  assert.deepEqual(await readdir(root), [])
  assert.deepEqual(await readdir(state), [])
})
