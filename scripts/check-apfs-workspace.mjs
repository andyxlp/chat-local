import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdir, mkdtemp, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { openWorkspace } from '../src/core/files/workspace.mjs'

const diskImage = promisify(execFile)
const hdiutil = (...args) => diskImage('/usr/bin/hdiutil', args, { timeout: 30_000 })
const directory = await realpath(await mkdtemp('/tmp/chatlocal-apfs-'))
const device = (await stat(directory, { bigint: true })).dev
const mount = join(directory, 'mounted')
const state = join(directory, 'state')
const image = join(directory, 'fixture.dmg')
const mounted = async () => {
  try {
    return (await stat(mount, { bigint: true })).dev !== device
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return false
  }
}

try {
  await mkdir(mount)
  await mkdir(state, { mode: 0o700 })
  await hdiutil('create', '-size', '64m', '-fs', 'APFS', '-volname', 'ChatLocalFixture', image)
  await hdiutil('attach', '-nobrowse', '-mountpoint', mount, image)
  assert.equal(await mounted(), true)
  await writeFile(join(mount, 'sample.txt'), 'approved APFS fixture')
  const workspace = await openWorkspace(mount, state)
  assert.equal((await workspace.read('sample.txt')).toString(), 'approved APFS fixture')
  await assert.rejects(workspace.create('output.txt', 'cross-volume fixture', undefined, Date.now() + 10_000))
  assert.equal((await readdir(mount)).includes('output.txt'), false)
  assert.deepEqual(await readdir(state), [])

  await hdiutil('detach', mount)
  assert.equal(await mounted(), false)
  await assert.rejects(workspace.read('sample.txt'))
  await mkdir(mount, { recursive: true })
  await writeFile(join(mount, 'sample.txt'), 'replacement folder fixture')
  await assert.rejects(workspace.read('sample.txt'))
  await assert.rejects(workspace.list(''))
  await assert.rejects(workspace.info('.'))
  await assert.rejects(workspace.create('output.txt', 'rejected fixture', undefined, Date.now() + 10_000))
  assert.deepEqual(await readdir(mount), ['sample.txt'])
  assert.deepEqual(await readdir(state), [])
  console.log('APFS verification passed. Reads worked on the approved volume, and cross-volume writes and replacement-root access were denied.')
} finally {
  // Preserve the temporary directory if unmount fails. Never recurse into a mounted volume.
  if (await mounted()) await hdiutil('detach', mount)
  assert.equal(await mounted(), false)
  await rm(directory, { force: true, recursive: true })
}
