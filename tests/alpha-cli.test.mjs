import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const run = promisify(execFile)
const entry = fileURLToPath(new URL('../src/cli/alpha.mjs', import.meta.url))

test('CLI startup failure reports invalid registration without echoing credentials or paths', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-cli-')
  t.after(() => rm(directory, { force: true, recursive: true }))
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  const config = join(state, 'client.json')
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace)
  await writeFile(config, 'BROKEN_SYNTHETIC_CREDENTIAL', { mode: 0o600 })
  await assert.rejects(run(process.execPath, [entry, state, workspace, config]), error => {
    assert.equal(error.code, 1)
    assert.equal(error.stdout, '')
    assert.match(error.stderr, /^ChatLocal startup failed\. Check the local client registration and directories\.\n$/)
    assert.equal(error.stderr.includes('BROKEN_SYNTHETIC_CREDENTIAL'), false)
    assert.equal(error.stderr.includes(directory), false)
    return true
  })
})
