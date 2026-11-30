import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rename, rm, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { syncBuiltinESMExports } from 'node:module'
import { setTimeout as delay } from 'node:timers/promises'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { openWorkspace, WorkspaceOutcomeUnknown } from '../src/core/files/workspace.mjs'

async function withStagedCreate(t, verify, { path = 'new.txt', original } = {}) {
  const temp = await realpath(await mkdtemp('/tmp/chatlocal-create-'))
  t.after(() => rm(temp, { force: true, recursive: true }))
  const root = join(temp, 'workspace')
  const state = join(temp, 'state')
  await mkdir(root)
  await mkdir(state, { mode: 0o700 })
  if (path.includes('/')) await mkdir(join(root, path.slice(0, path.lastIndexOf('/'))), { recursive: true })
  if (original !== undefined) await writeFile(join(root, path), original)
  const [workspaceIdentity, stateIdentity] = await Promise.all([lstat(root), lstat(state)])
  const content = Buffer.from('synthetic staged bytes')
  const helper = fileURLToPath(new URL('../build/workspace-file', import.meta.url))
  const dirs = [root, String(workspaceIdentity.dev), String(workspaceIdentity.ino),
    state, String(stateIdentity.dev), String(stateIdentity.ino)]
  const stageName = '.chatlocal-0123456789abcdef01234567'
  const action = original === undefined ? 'create' : 'replace'
  const expectedHash = original === undefined ? [] : [createHash('sha256').update(original).digest('hex')]
  const child = spawn(helper, [action, ...dirs, path, String(content.length), stageName, ...expectedHash], {
    stdio: ['pipe', 'pipe', 'ignore'], timeout: 3000,
  })
  child.stdin.on('error', () => child.kill())
  const closed = once(child, 'close')
  try {
    child.stdin.write(content)
    const ready = await Promise.race([
      once(child.stdout, 'data').then(([chunk]) => chunk.toString()),
      closed.then(() => 'helper closed'),
    ])
    const identity = /^S([1-9][0-9]{0,19})\n$/.exec(ready)
    assert.ok(identity, ready)
    assert.equal((await lstat(join(state, stageName))).size, 0)
    const prepared = once(child.stdout, 'data')
    child.stdin.write('J')
    assert.equal(await Promise.race([
      prepared.then(([chunk]) => chunk.toString()), closed.then(() => 'helper closed'),
    ]), 'R\n')
    await verify({
      root, state, closed, stageName,
      kill: () => child.kill('SIGKILL'),
      discard: () => execFileSync(helper, ['discard', ...dirs.slice(3), stageName, identity[1]], { timeout: 1000 }),
      finish(confirmation) {
        child.stdin.end(confirmation)
        return closed
      },
    })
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

test('native replacement detects a local edit made after staging', async t => {
  const path = 'drafts/report.txt'
  await withStagedCreate(t, async ({ root, state, finish }) => {
    const target = join(root, path)
    await writeFile(target, 'intervening local draft')
    assert.deepEqual(await finish('C'), [2, null])
    assert.equal(await readFile(target, 'utf8'), 'intervening local draft')
    assert.deepEqual(await readdir(state), [])
  }, { path, original: 'original draft' })
})

test('native nested create refuses a parent moved outside the workspace before commit', async t => {
  await withStagedCreate(t, async ({ root, state, finish }) => {
    const outside = root + '-outside'
    await rename(join(root, 'drafts'), outside)
    await symlink(outside, join(root, 'drafts'))
    assert.deepEqual(await finish('C'), [1, null])
    assert.deepEqual(await readdir(outside), [])
    assert.deepEqual(await readdir(state), [])
  }, { path: 'drafts/report.txt' })
})

test('canceled or killed native replacement leaves the destination intact and recovers its stage', async t => {
  for (const interrupted of [false, true]) {
    await t.test(interrupted ? 'helper killed' : 'commit canceled', async t => {
      await withStagedCreate(t, async ({ root, state, closed, finish, kill, discard }) => {
        if (interrupted) {
          assert.equal(kill(), true)
          assert.deepEqual(await closed, [null, 'SIGKILL'])
          discard()
        } else {
          assert.deepEqual(await finish(), [1, null])
        }
        assert.equal(await readFile(join(root, 'new.txt'), 'utf8'), 'original draft')
        assert.deepEqual(await readdir(state), [])
      }, { original: 'original draft' })
    })
  }
})

test('the native recovery action removes only the assigned file left by a killed helper', async t => {
  await withStagedCreate(t, async ({ root, state, stageName, closed, kill, discard }) => {
    assert.throws(discard)
    assert.equal(await readFile(join(state, stageName), 'utf8'), 'synthetic staged bytes')
    assert.equal(kill(), true)
    assert.deepEqual(await closed, [null, 'SIGKILL'])
    assert.equal(await readFile(join(state, stageName), 'utf8'), 'synthetic staged bytes')
    const kept = '.chatlocal-abcdef0123456789abcdef01'
    await writeFile(join(state, kept), 'unrelated fixture', { mode: 0o600 })
    const staged = join(state, stageName)
    const moved = join(state, 'moved-stage')
    await rename(staged, moved)
    await writeFile(staged, 'replacement fixture', { mode: 0o600 })
    assert.throws(discard)
    assert.equal(await readFile(staged, 'utf8'), 'replacement fixture')
    await rm(staged)
    await rename(moved, staged)
    discard()
    assert.deepEqual(await readdir(state), [kept])
    assert.equal(await readFile(join(state, kept), 'utf8'), 'unrelated fixture')
    await symlink(kept, join(state, stageName))
    assert.throws(discard)
    assert.equal((await lstat(join(state, stageName))).isSymbolicLink(), true)
    assert.equal(await readFile(join(state, kept), 'utf8'), 'unrelated fixture')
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

test('native create rejects an extended ACL added to the state directory before commit', async t => {
  await withStagedCreate(t, async ({ root, state, finish }) => {
    execFileSync('/bin/chmod', ['+a', 'everyone deny delete', state])
    try {
      assert.deepEqual(await finish('C'), [1, null])
      assert.deepEqual(await readdir(root), [])
      assert.deepEqual(await readdir(state), [])
    } finally {
      execFileSync('/bin/chmod', ['-a', 'everyone deny delete', state])
    }
  })
})

test('native create preserves an unrelated file that replaces its staging entry', async t => {
  await withStagedCreate(t, async ({ root, state, stageName, finish }) => {
    const staging = join(state, stageName)
    const moved = join(state, 'moved-fixture')
    await rename(staging, moved)
    await writeFile(staging, 'unrelated fixture', { mode: 0o600 })
    assert.deepEqual(await finish('C'), [1, null])
    assert.equal(await readFile(staging, 'utf8'), 'unrelated fixture')
    assert.equal(await readFile(moved, 'utf8'), 'synthetic staged bytes')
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

test('native create preserves a file published by the owner after staging', async t => {
  await withStagedCreate(t, async ({ root, state, finish }) => {
    const destination = join(root, 'new.txt')
    const ownerBytes = Buffer.from('owner edit while ChatLocal was staging')
    await writeFile(destination, ownerBytes, { flag: 'wx', mode: 0o640 })
    const before = await lstat(destination, { bigint: true })

    assert.deepEqual(await finish('C'), [2, null])
    const after = await lstat(destination, { bigint: true })
    assert.equal(after.ino, before.ino)
    assert.equal(after.mode, before.mode)
    assert.equal(after.mtimeNs, before.mtimeNs)
    assert.deepEqual(await readFile(destination), ownerBytes)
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

test('a killed helper at the commit handoff leaves the create outcome unconfirmed', async t => {
  const temp = await mkdtemp('/tmp/chatlocal-create-unknown-')
  t.after(() => rm(temp, { force: true, recursive: true }))
  const root = join(temp, 'workspace')
  const state = join(temp, 'state')
  await mkdir(root)
  await mkdir(state, { mode: 0o700 })
  const workspace = await openWorkspace(root, state)
  const originalSpawn = spawn
  const intercept = t.mock.method(childProcess, 'spawn', (command, args, options) => {
    const child = originalSpawn(command, args, options)
    if (args[0] === 'create') {
      const end = child.stdin.end.bind(child.stdin)
      child.stdin.end = (...args) => {
        if (args[0] === 'C') {
          child.kill('SIGKILL')
          return end()
        }
        return end(...args)
      }
    }
    return child
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(workspace.create('new.txt', 'synthetic staged bytes', undefined, Date.now() + 5000),
      WorkspaceOutcomeUnknown)
    assert.deepEqual(await readdir(root), [])
    assert.deepEqual(await readdir(state), [])
  } finally {
    intercept.mock.restore()
    syncBuiltinESMExports()
  }
})

test('a canceled native read settles only after the helper closes', { timeout: 5000 }, async t => {
  const temp = await mkdtemp('/tmp/chatlocal-read-cancel-')
  t.after(() => rm(temp, { force: true, recursive: true }))
  const root = join(temp, 'workspace')
  const state = join(temp, 'state')
  await mkdir(root)
  await mkdir(state, { mode: 0o700 })
  const workspace = await openWorkspace(root, state)
  const started = Promise.withResolvers()
  const closed = Promise.withResolvers()
  const originalSpawn = spawn
  let releaseClose
  const intercept = t.mock.method(childProcess, 'spawn', (command, args, options) => {
    if (args[0] !== 'read') return originalSpawn(command, args, options)
    const child = originalSpawn(process.execPath, ['-e', 'setTimeout(() => {}, 3000)'], options)
    child.once('spawn', started.resolve)
    const emit = child.emit.bind(child)
    child.emit = (event, ...values) => {
      if (event !== 'close') return emit(event, ...values)
      releaseClose = () => emit(event, ...values)
      closed.resolve()
      return true
    }
    return child
  })
  syncBuiltinESMExports()
  const controller = new AbortController()
  try {
    const reading = workspace.read('fixture.txt', controller.signal).catch(error => error)
    await started.promise
    controller.abort()
    await closed.promise
    assert.equal(await Promise.race([reading, delay(25, 'settling')]), 'settling')
    releaseClose()
    releaseClose = undefined
    assert.equal((await reading).name, 'AbortError')
  } finally {
    controller.abort()
    releaseClose?.()
    intercept.mock.restore()
    syncBuiltinESMExports()
  }
})

test('a published create with an unconfirmed flush has an unknown outcome', async t => {
  const temp = await mkdtemp('/tmp/chatlocal-publish-flush-')
  t.after(() => rm(temp, { force: true, recursive: true }))
  const root = join(temp, 'workspace')
  const state = join(temp, 'state')
  await mkdir(root)
  await mkdir(state, { mode: 0o700 })
  const workspace = await openWorkspace(root, state)
  const originalSpawn = spawn
  const intercept = t.mock.method(childProcess, 'spawn', (command, args, options) => {
    const child = originalSpawn(command, args, options)
    if (args[0] === 'create') {
      const emit = child.emit.bind(child)
      child.emit = (event, ...values) => event === 'close' && values[0] === 0
        ? emit(event, 5, null) : emit(event, ...values)
    }
    return child
  })
  syncBuiltinESMExports()
  try {
    await assert.rejects(workspace.create('created.txt', 'published fixture', undefined, Date.now() + 5000),
      WorkspaceOutcomeUnknown)
    assert.equal(await readFile(join(root, 'created.txt'), 'utf8'), 'published fixture')
    assert.deepEqual(await readdir(state), [])
  } finally {
    intercept.mock.restore()
    syncBuiltinESMExports()
  }
})
