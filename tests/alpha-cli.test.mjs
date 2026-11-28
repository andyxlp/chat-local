import assert from 'node:assert/strict'
import { execFile, spawn } from 'node:child_process'
import { lstat, mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { once } from 'node:events'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'
import { startLocalAlpha } from '../src/core/local-alpha.mjs'
import { requestControl } from '../src/cli/control.mjs'
import { fixtureRedirect, pairSyntheticClient } from '../scripts/synthetic-oauth.mjs'
import { connectHarness } from './support/mcp-harness.mjs'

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

test('CLI rejects an invalid UTF-8 client registration before binding its listeners', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-config-utf8-')
  t.after(() => rm(directory, { force: true, recursive: true }))
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  const config = join(state, 'client.json')
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace)
  const registration = Buffer.from(JSON.stringify({
    client_id: 'fixture', redirect_uris: ['https://example.invalid/callback'],
    token_endpoint_auth_method: 'none', client_name: 'synthetic-~',
  }))
  registration[registration.indexOf('~')] = 0xff
  await writeFile(config, registration, { mode: 0o600 })
  const invocation = run(process.execPath, [entry, state, workspace, config], { timeout: 3000 })
  invocation.child.stdin.end('quit\n')
  await assert.rejects(invocation, error => {
    assert.equal(error.code, 1)
    assert.equal(error.stdout, '')
    assert.equal(error.stderr, 'ChatLocal startup failed. Check the local client registration and directories.\n')
    return true
  })
  await assert.rejects(lstat(join(state, 'oauth.sqlite')), { code: 'ENOENT' })
  await assert.rejects(lstat(join(state, 'control.sock')), { code: 'ENOENT' })
})

test('alpha preserves its state and listening port after an interrupted process', { timeout: 10000 }, async t => {
  const directory = await mkdtemp('/tmp/chatlocal-restart-')
  const workspace = join(directory, 'workspace')
  const state = join(directory, 'state')
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace)
  const moduleUrl = new URL('../src/core/local-alpha.mjs', import.meta.url)
  const script = `
    import { startLocalAlpha } from ${JSON.stringify(moduleUrl.href)}
    const service = await startLocalAlpha(process.argv[1], { workspace: process.argv[2] })
    console.log(service.mcpUrl.href)
  `
  const child = spawn(process.execPath, ['--input-type=module', '-e', script, state, workspace],
    { stdio: ['ignore', 'pipe', 'ignore'] })
  const exited = once(child, 'exit')
  t.after(async () => {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
    await exited
    await rm(directory, { recursive: true, force: true })
  })
  const [line] = await Promise.race([
    once(child.stdout, 'data'),
    exited.then(() => { throw new Error('Fixture daemon exited before listening') }),
  ])
  const url = new URL(line.toString().trim())
  await assert.rejects(startLocalAlpha(state, { workspace }), { code: 'EADDRINUSE' })
  assert.equal((await fetch(url)).status, 401)
  const originalStore = await lstat(join(state, 'oauth.sqlite'))
  child.kill('SIGKILL')
  assert.deepEqual(await exited, [null, 'SIGKILL'])
  assert.equal((await lstat(join(state, 'control.sock'))).isSocket(), true)
  const recovered = await startLocalAlpha(state, { workspace, port: Number(url.port) })
  try {
    assert.equal(recovered.mcpUrl.href, url.href)
    assert.equal((await fetch(url)).status, 401)
    assert.equal((await lstat(join(state, 'oauth.sqlite'))).ino, originalStore.ino)
  } finally {
    await recovered.close()
  }
})

test('alpha refuses to replace a non-socket at the reserved control path', async t => {
  const state = await mkdtemp('/tmp/chatlocal-control-')
  t.after(() => rm(state, { recursive: true, force: true }))
  const unexpected = join(state, 'control.sock')
  await writeFile(unexpected, 'fixture', { mode: 0o600 })
  await assert.rejects(startLocalAlpha(state), { code: 'EADDRINUSE' })
  assert.equal(await readFile(unexpected, 'utf8'), 'fixture')
  await rm(unexpected)
  const service = await startLocalAlpha(state)
  await service.close()
})

test('alpha refuses a state directory with extended permissions before creating state files', async t => {
  const state = await mkdtemp('/tmp/chatlocal-state-acl-')
  t.after(() => rm(state, { recursive: true, force: true }))
  await run('/bin/chmod', ['+a', 'everyone deny delete', state])
  assert.equal((await lstat(state)).mode & 0o777, 0o700)
  try {
    await assert.rejects(async () => {
      const service = await startLocalAlpha(state)
      await service.close()
    }, /State directory must be owner-only/)
    await assert.rejects(lstat(join(state, 'control-lease.sqlite')), { code: 'ENOENT' })
    await assert.rejects(lstat(join(state, 'oauth.sqlite')), { code: 'ENOENT' })
  } finally {
    await run('/bin/chmod', ['-a', 'everyone deny delete', state])
  }
  const service = await startLocalAlpha(state)
  await service.close()
})

test('alpha reclaims only recorded staging files when it restarts', async t => {
  const state = await mkdtemp('/tmp/chatlocal-stage-recovery-')
  t.after(() => rm(state, { recursive: true, force: true }))
  const initial = await startLocalAlpha(state)
  await initial.close()
  const tracked = '.chatlocal-' + 'a'.repeat(24)
  const untracked = '.chatlocal-' + 'b'.repeat(24)
  const replacement = '.chatlocal-' + 'c'.repeat(24)
  for (const name of [tracked, untracked, replacement]) {
    await writeFile(join(state, name), name, { mode: 0o600 })
  }
  const identity = await lstat(join(state, tracked), { bigint: true })
  const db = new DatabaseSync(join(state, 'oauth.sqlite'))
  try {
    const record = db.prepare('INSERT INTO staged_writes (name, inode) VALUES (?, ?)')
    record.run(tracked, String(identity.ino))
    record.run(replacement, String(identity.ino))
  } finally {
    db.close()
  }
  const recovered = await startLocalAlpha(state)
  try {
    await assert.rejects(lstat(join(state, tracked)), { code: 'ENOENT' })
    assert.equal(await readFile(join(state, untracked), 'utf8'), untracked)
    assert.equal(await readFile(join(state, replacement), 'utf8'), replacement)
  } finally {
    await recovered.close()
  }
  const journal = new DatabaseSync(join(state, 'oauth.sqlite'), { readOnly: true })
  try {
    assert.equal(journal.prepare('SELECT count(*) AS total FROM staged_writes').get().total, 0)
  } finally {
    journal.close()
  }
})

test('alpha refuses to start with corrupt OAuth state and preserves it for recovery', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-state-recovery-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const workspace = join(directory, 'workspace')
  const state = join(directory, 'state')
  const dbPath = join(state, 'oauth.sqlite')
  await mkdir(workspace)
  await mkdir(state, { mode: 0o700 })
  await writeFile(dbPath, 'synthetic corrupt state', { mode: 0o600 })
  const clientPath = join(state, 'client.json')
  await writeFile(clientPath, JSON.stringify({
    client_id: 'fixture', redirect_uris: ['https://example.invalid/callback'], token_endpoint_auth_method: 'none',
  }), { mode: 0o600 })
  await assert.rejects(run(process.execPath, [entry, state, workspace, clientPath]), error => {
    assert.equal(error.code, 1)
    assert.equal(error.stdout, '')
    assert.equal(error.stderr, 'ChatLocal startup failed. The OAuth state database could not be opened or verified. Preserve the state directory and follow OAuth state recovery in the README.\n')
    return true
  })
  await assert.rejects(startLocalAlpha(state, { workspace }))
  await assert.rejects(lstat(join(state, 'control.sock')), { code: 'ENOENT' })
  assert.equal(await readFile(dbPath, 'utf8'), 'synthetic corrupt state')

  await rm(dbPath)
  const initial = await startLocalAlpha(state, { workspace })
  const port = Number(initial.mcpUrl.port)
  await initial.close()
  const db = new DatabaseSync(dbPath)
  const corrupt = 'not a JSON object'
  try {
    db.prepare('INSERT INTO oauth_records (model, id, payload, expires) VALUES (?, ?, ?, ?)')
      .run('WorkspaceGrant', 'synthetic-record', corrupt, Math.floor(Date.now() / 1000) + 60)
    let unexpected
    try {
      await assert.rejects(async () => { unexpected = await startLocalAlpha(state, { workspace, port }) })
    } finally {
      await unexpected?.close()
    }
    await assert.rejects(lstat(join(state, 'control.sock')), { code: 'ENOENT' })
    await assert.rejects(fetch(initial.mcpUrl, { signal: AbortSignal.timeout(3000) }),
      error => error.cause?.code === 'ECONNREFUSED')
    assert.equal(db.prepare('SELECT payload FROM oauth_records').get().payload, corrupt)
    db.exec('DELETE FROM oauth_records')
  } finally {
    db.close()
  }
  const repaired = await startLocalAlpha(state, { workspace, port })
  try {
    assert.equal((await fetch(repaired.mcpUrl)).status, 401)
  } finally {
    await repaired.close()
  }
})

test('recovering to fresh state on the original resource requires a new approval', { timeout: 5000 }, async t => {
  const directory = await mkdtemp('/tmp/chatlocal-reauthorize-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const workspace = join(directory, 'workspace')
  const oldState = join(directory, 'state')
  const newState = join(directory, 'new-state')
  await mkdir(workspace)
  await mkdir(oldState, { mode: 0o700 })
  await writeFile(join(workspace, 'sample.txt'), 'recovery fixture')
  const clientId = 'recovery-fixture'
  const clientRegistration = { client_id: clientId, redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none' }
  const initial = await startLocalAlpha(oldState, { workspace, client: clientRegistration })
  const pair = async (service, state) => {
    const ownerPost = (path, payload) => requestControl(join(state, 'control.sock'), service.controlAuthorization, path, payload)
    assert.equal((await ownerPost('/mode', { mode: 'review' })).status, 204)
    return pairSyntheticClient({
      mcpUrl: service.mcpUrl, clientId,
      decide: async ({ id, code }) => (await ownerPost('/approve', { id, code })).status === 204,
    })
  }
  let oldAuthorization
  try {
    oldAuthorization = await pair(initial, oldState)
    assert.equal((await fetch(initial.mcpUrl, { headers: { authorization: oldAuthorization } })).status, 405)
  } finally {
    await initial.close()
  }

  const damaged = join(oldState, 'oauth.sqlite')
  const db = new DatabaseSync(damaged)
  try {
    db.prepare('INSERT INTO oauth_records (model, id, payload, expires) VALUES (?, ?, ?, ?)')
      .run('WorkspaceGrant', 'synthetic-damage', 'invalid state', Math.floor(Date.now() / 1000) + 60)
  } finally {
    db.close()
  }
  const port = Number(initial.mcpUrl.port)
  await assert.rejects(startLocalAlpha(oldState, { workspace, port, client: clientRegistration }))
  const preserved = await readFile(damaged)
  await mkdir(newState, { mode: 0o700 })
  const registrationPath = join(newState, 'client.json')
  await writeFile(registrationPath, JSON.stringify(clientRegistration), { mode: 0o600 })
  const launch = run(process.execPath, [entry, newState, workspace, registrationPath, String(port)], { timeout: 3000 })
  launch.child.stdin.end('status\nquit\n')
  const { stdout } = await launch
  assert.ok(stdout.includes(initial.mcpUrl.href))
  assert.match(stdout, /"remoteEnabled":false/)
  const recovered = await startLocalAlpha(newState, { workspace, port, client: clientRegistration })
  try {
    assert.equal(recovered.mcpUrl.href, initial.mcpUrl.href)
    const status = await requestControl(join(newState, 'control.sock'), recovered.controlAuthorization, '/status')
    assert.equal(JSON.parse(status.body).remoteEnabled, false)
    assert.equal((await fetch(recovered.mcpUrl, { headers: { authorization: oldAuthorization } })).status, 401)
    const authorization = await pair(recovered, newState)
    assert.equal((await fetch(recovered.mcpUrl, { headers: { authorization: oldAuthorization } })).status, 401)
    const { client } = await connectHarness({ url: recovered.mcpUrl, authorization })
    try {
      const result = await client.callTool({ name: 'read_file', arguments: { path: 'sample.txt' } })
      assert.equal(result.content[0].text, 'recovery fixture')
    } finally {
      await client.close()
    }
    assert.deepEqual(await readFile(damaged), preserved)
  } finally {
    await recovered.close()
  }
})

async function runDemo(decision) {
  const demo = fileURLToPath(new URL('../scripts/alpha-demo.mjs', import.meta.url))
  const child = execFile(process.execPath, [demo], { timeout: 9000 })
  const [result] = await Promise.all([
    new Promise((resolve, reject) => {
      let output = ''
      child.stdout.setEncoding('utf8')
      child.stdout.on('data', chunk => { output += chunk })
      child.once('error', reject)
      child.once('close', code => resolve({ code, output }))
    }),
    new Promise((resolve, reject) => {
      child.stdin.once('error', reject)
      child.stdin.end(decision + '\n', resolve)
    }),
  ])
  assert.equal(result.code, 0, result.output)
  return result.output
}

test('one-command demo exercises approval, MCP reads, writes and revocation', { timeout: 10000 }, async () => {
  const output = await runDemo('approve')
  for (const step of ['OAuth grant issued', 'MCP read verified', 'MCP write verified', 'Grant revoked', 'Demo passed']) {
    assert.ok(output.includes(step), output)
  }
})

test('one-command demo defaults to denying the pairing', { timeout: 10000 }, async () => {
  const output = await runDemo('')
  assert.match(output, /Pairing denied\. No grant issued\./)
  assert.doesNotMatch(output, /OAuth grant issued|MCP write verified/)
})

test('daemon benchmark reports five fresh process starts and independent idle samples', { timeout: 10000 }, async () => {
  const script = fileURLToPath(new URL('../scripts/benchmark-daemon.mjs', import.meta.url))
  const { stdout } = await run(process.execPath, [script, '1', '0'])
  const report = JSON.parse(stdout)
  assert.equal(report.scope, 'Standalone loopback daemon')
  assert.equal(report.coldStartsMs.length, 5)
  assert.ok(report.coldStartMedianMs > 0)
  assert.ok(report.idle.samples >= 2)
  assert.ok(report.idle.rssP95Bytes > 0)
  assert.ok(report.idle.meanCpuPercent >= 0)
})

test('daemon benchmark verifies authorized MCP reads around Review-mode idle samples', { timeout: 10000 }, async () => {
  const script = fileURLToPath(new URL('../scripts/benchmark-daemon.mjs', import.meta.url))
  const { stdout } = await run(process.execPath, [script, '1', '0', 'review'])
  const report = JSON.parse(stdout)
  assert.match(report.configuration, /Review mode/)
  assert.ok(report.firstReadMs > 0)
  assert.ok(report.postIdleReadMs > 0)
  assert.ok(report.idle.samples >= 2)
})
