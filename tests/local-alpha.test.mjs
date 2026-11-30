import assert from 'node:assert/strict'
import childProcess, { execFileSync, spawn } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { createServer, request, ServerResponse } from 'node:http'
import https from 'node:https'
import { Readable } from 'node:stream'
import { syncBuiltinESMExports } from 'node:module'
import { DatabaseSync } from 'node:sqlite'
import { setTimeout as delay } from 'node:timers/promises'
import fsPromises, { chmod, link, mkdtemp, mkdir, readdir, readFile, realpath, rename, rm, stat, symlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import Provider from 'oidc-provider'
import { connectHarness } from './support/mcp-harness.mjs'
import { startLocalAlpha, startSyntheticLocalAlpha } from '../src/core/local-alpha.mjs'
import { fixtureRedirect, pairSyntheticClient } from '../scripts/synthetic-oauth.mjs'

function control(socketPath, path, options = {}) {
  return new Promise((resolve, reject) => {
    const { body, ...requestOptions } = options
    const req = request({ socketPath, path, ...requestOptions }, async response => {
      let body = ''
      for await (const chunk of response) body += chunk
      resolve({ status: response.statusCode, headers: response.headers, body })
    })
    req.on('error', reject)
    req.end(body)
  })
}

async function startIncompleteUpload(url, headers, partial = '{"jsonrpc":"2.0",') {
  const queued = request(url, {
    method: 'POST',
    headers: {
      accept: 'application/json, text/event-stream',
      'content-type': 'application/json',
      'mcp-protocol-version': '2025-11-25',
      ...headers,
    },
  })
  const canceled = new Promise(resolve => {
    queued.on('error', error => resolve(error.code))
    queued.on('response', response => {
      response.resume()
      resolve(response.statusCode)
    })
  })
  await new Promise(resolve => queued.write(partial, resolve))
  return { queued, canceled }
}

test('the daemon bounds total active MCP requests across approved clients', { timeout: 10000 }, async t => {
  const directory = await mkdtemp('/tmp/chatlocal-cap-')
  const workspace = join(directory, 'workspace')
  const state = join(directory, 'state')
  await mkdir(workspace)
  await mkdir(state, { mode: 0o700 })
  const registrations = Array.from({ length: 5 }, (_, index) => ({
    client_id: 'cap-fixture-' + index, redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none',
  }))
  const service = await startLocalAlpha(state, { workspace, client: registrations })
  t.after(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true })
  })
  const post = (path, payload) => control(join(state, 'control.sock'), path, {
    method: 'POST', headers: { authorization: service.controlAuthorization }, body: JSON.stringify(payload),
  })
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  const bearers = []
  for (const registration of registrations) {
    const authorization = await pairSyntheticClient({
      mcpUrl: service.mcpUrl, clientId: registration.client_id,
      decide: async ({ id, code }) => {
        assert.equal((await post('/approve', { id, code })).status, 204)
        return true
      },
    })
    bearers.push({ authorization })
  }
  const pending = []
  try {
    for (const bearer of bearers.slice(0, 4)) {
      for (let slot = 0; slot < 4; slot++) pending.push(await startIncompleteUpload(service.mcpUrl, bearer))
    }
    await delay(50)
    const excess = await fetch(service.mcpUrl, { headers: bearers[4] })
    assert.equal(excess.status, 429)
    assert.equal((await excess.json()).error, 'MCP_BUSY')
  } finally {
    for (const { queued } of pending) queued.destroy()
  }
  await delay(50)
  assert.equal((await fetch(service.mcpUrl, { headers: bearers[4] })).status, 405)
})

test('an admitted create holds capacity through disconnect and daemon shutdown', { timeout: 5000 }, async t => {
  const directory = await mkdtemp('/tmp/chatlocal-drain-')
  const workspace = join(directory, 'workspace')
  const state = join(directory, 'state')
  await mkdir(workspace)
  await mkdir(state, { mode: 0o700 })
  const clientId = 'drain-fixture'
  const service = await startSyntheticLocalAlpha(state, {
    workspace, client: { client_id: clientId, redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none' },
  })
  t.after(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true })
  })
  const post = (path, payload) => control(join(state, 'control.sock'), path, {
    method: 'POST', headers: { authorization: service.controlAuthorization }, body: JSON.stringify(payload),
  })
  assert.equal((await post('/mode', { mode: 'edit' })).status, 204)
  const authorization = await pairSyntheticClient({
    mcpUrl: service.mcpUrl, clientId,
    decide: async pairing => (await post('/approve', pairing)).status === 204,
  })
  const identified = Promise.withResolvers()
  const staged = Promise.withResolvers()
  const nativeClosed = Promise.withResolvers()
  const originalSpawn = spawn
  let authorizeStaging
  let releaseClose
  const intercept = t.mock.method(childProcess, 'spawn', (command, args, options) => {
    const child = originalSpawn(command, args, options)
    if (args[0] === 'create') {
      const emit = child.emit.bind(child)
      child.emit = (event, ...values) => {
        if (event !== 'close') return emit(event, ...values)
        releaseClose = () => emit(event, ...values)
        nativeClosed.resolve()
        return true
      }
      const write = child.stdin.write.bind(child.stdin)
      child.stdin.write = (chunk, ...options) => {
        if (chunk !== 'J') return write(chunk, ...options)
        authorizeStaging = () => write(chunk, ...options)
        identified.resolve()
        return true
      }
      const end = child.stdin.end.bind(child.stdin)
      child.stdin.end = (chunk, ...options) => {
        if (chunk !== 'C') return end(chunk, ...options)
        staged.resolve()
        return child.stdin
      }
    }
    return child
  })
  syncBuiltinESMExports()
  const uploads = []
  const writingClient = new AbortController()
  try {
    const writing = fetch(service.mcpUrl, {
      method: 'POST', signal: writingClient.signal,
      headers: {
        authorization, accept: 'application/json, text/event-stream', 'content-type': 'application/json',
        'mcp-protocol-version': '2025-11-25',
      },
      body: JSON.stringify({
        jsonrpc: '2.0', id: 1, method: 'tools/call',
        params: { name: 'write_file', arguments: { path: 'pending.txt', content: 'synthetic' } },
      }),
    }).catch(error => error)
    await identified.promise
    const journal = new DatabaseSync(join(state, 'oauth.sqlite'), { readOnly: true })
    try {
      const entry = journal.prepare('SELECT name, inode FROM staged_writes').get()
      assert.match(entry.name, /^\.chatlocal-[a-f0-9]{24}$/)
      const emptyStage = await stat(join(state, entry.name), { bigint: true })
      assert.equal(entry.inode, String(emptyStage.ino))
      assert.equal(emptyStage.size, 0n)
    } finally {
      journal.close()
    }
    authorizeStaging()
    await staged.promise
    for (let slot = 0; slot < 3; slot++) uploads.push(await startIncompleteUpload(service.mcpUrl, { authorization }))
    await delay(50)
    assert.equal((await fetch(service.mcpUrl, { headers: { authorization } })).status, 429)

    writingClient.abort()
    await nativeClosed.promise
    assert.equal((await fetch(service.mcpUrl, { headers: { authorization } })).status, 429)
    const shutdown = service.close()
    assert.equal(await Promise.race([shutdown.then(() => 'closed'), delay(25, 'draining')]), 'draining')
    await assert.rejects(startLocalAlpha(state), { code: 'EADDRINUSE' })
    releaseClose()
    releaseClose = undefined
    await shutdown
    await writing
    await assert.rejects(readFile(join(workspace, 'pending.txt')), { code: 'ENOENT' })
    assert.equal((await readdir(state)).some(name => name.startsWith('.chatlocal-')), false)
  } finally {
    writingClient.abort()
    for (const { queued } of uploads) queued.destroy()
    releaseClose?.()
    intercept.mock.restore()
    syncBuiltinESMExports()
  }
})

test('shutdown retains the daemon lease while an accepted OAuth request settles', { timeout: 5000 }, async t => {
  const state = await mkdtemp('/tmp/chatlocal-oauth-drain-')
  const entered = Promise.withResolvers()
  const finish = Promise.withResolvers()
  const callback = Provider.prototype.callback
  t.mock.method(Provider.prototype, 'callback', function () {
    const handle = callback.call(this)
    return async (request, response) => {
      if (request.url !== '/token') return handle(request, response)
      entered.resolve()
      try {
        return await handle(request, response)
      } finally {
        await finish.promise
      }
    }
  })
  const service = await startLocalAlpha(state, { client: {
    client_id: 'oauth-drain-fixture', redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none',
  } })
  t.after(async () => {
    finish.resolve()
    await service.close()
    await rm(state, { recursive: true, force: true })
  })
  const token = request(new URL('/token', service.mcpUrl), {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
  })
  t.after(() => token.destroy())
  const disconnected = once(token, 'error')
  token.write('client_id=oauth-drain-fixture&')
  await entered.promise
  const shutdown = service.close()
  assert.equal((await disconnected)[0].code, 'ECONNRESET')
  assert.equal(await Promise.race([shutdown.then(() => 'closed'), delay(25, 'draining')]), 'draining')
  await assert.rejects(startLocalAlpha(state), { code: 'EADDRINUSE' })
  finish.resolve()
  await shutdown
})

test('local OAuth accepts only static client registration metadata', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-client-metadata-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const state = join(directory, 'state')
  await mkdir(state, { mode: 0o700 })
  const client = { client_id: 'metadata-fixture', redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none' }
  for (const registration of [
    { ...client, jwks_uri: 'https://example.invalid/client-keys' },
    { ...client, token_endpoint_auth_method: 'client_secret_jwt', client_secret: 'synthetic-secret-1234567890123' },
  ]) {
    await assert.rejects(async () => {
      const service = await startLocalAlpha(state, { client: registration })
      await service.close()
    }, /Use static OAuth client metadata and a supported token authentication method/)
    await assert.rejects(stat(join(state, 'control.sock')), { code: 'ENOENT' })
  }
})

test('fresh local service keeps remote disabled and control private', async t => {
  const stateDirectory = await mkdtemp('/tmp/chatlocal-alpha-')
  t.after(() => rm(stateDirectory, { recursive: true, force: true }))
  const service = await startLocalAlpha(stateDirectory)
  t.after(() => service.close())
  const socket = join(stateDirectory, 'control.sock')
  assert.equal((await control(socket, '/status')).status, 401)
  const headers = { authorization: service.controlAuthorization }
  const status = await control(socket, '/status', { headers })
  assert.equal(status.status, 200)
  const oversized = JSON.stringify({ mode: 'off', filler: 'x'.repeat(2048) })
  for (const bodyHeaders of [{ 'content-length': Buffer.byteLength(oversized) }, { 'transfer-encoding': 'chunked' }]) {
    const rejected = await control(socket, '/mode', {
      method: 'POST', headers: { ...headers, ...bodyHeaders }, body: oversized,
    })
    assert.equal(rejected.status, 413)
  }
  const malformed = await control(socket, '/mode', { method: 'POST', headers, body: '{' })
  assert.equal(malformed.status, 400)
  assert.deepEqual(JSON.parse(status.body), {
    remoteEnabled: false, mode: 'review', workspaceId: null, filePublicationEnabled: false, publicFetchEnabled: false,
  })
  assert.equal((await control(socket, '/status', { headers: { ...headers, origin: 'https://example.invalid' } })).status, 403)
  assert.equal((await control(socket, '/status', { headers: { ...headers, host: 'example.invalid' } })).status, 403)
  assert.equal((await control(socket, '/status', { headers: { ...headers, 'sec-fetch-site': 'same-origin' } })).status, 403)
  assert.equal((await fetch(new URL('/status', service.mcpUrl))).status, 404)
  assert.equal((await fetch(service.mcpUrl)).status, 401)
  for (const method of ['tools/list', 'tools/call']) {
    assert.equal((await fetch(service.mcpUrl, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params: {} }),
    })).status, 401)
  }
})

test('loopback command approval requires a timed owner Run grant and exact local decision', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-command-consent-')
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace)
  const clientId = 'command-consent-fixture'
  const service = await startLocalAlpha(state, {
    workspace, client: { client_id: clientId, redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none' },
  })
  t.after(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true })
  })
  const socket = service.controlSocketPath
  const headers = { authorization: service.controlAuthorization }
  const owner = (path, payload) => control(socket, path, payload === undefined ? { headers } : {
    headers, method: 'POST', body: JSON.stringify(payload),
  })
  assert.equal((await owner('/mode', { mode: 'edit' })).status, 204)
  const pair = () => pairSyntheticClient({ mcpUrl: service.mcpUrl, clientId,
    decide: async pairing => (await owner('/approve', pairing)).status === 204,
  })
  const authorization = await pair()
  const [{ grantId }] = JSON.parse((await owner('/grants')).body)
  const otherAuthorization = await pair()
  const { client } = await connectHarness({ url: service.mcpUrl, authorization })
  const other = await connectHarness({ url: service.mcpUrl, authorization: otherAuthorization })
  try {
    const requestArgs = { tool: 'execute_command', command: '/bin/sleep 10.2; printf synthetic-approval-marker', timeout_ms: 15_000 }
    const call = (name, args) => client.callTool({ name, arguments: args })
    assert.equal((await call('request_approval', requestArgs)).structuredContent?.code, 'RUN_REQUIRED')
    const beforeRun = Date.now()
    assert.equal((await owner('/mode', { mode: 'run', grantId })).status, 204)
    const runStatus = JSON.parse((await owner('/status')).body)
    assert.equal(runStatus.mode, 'run')
    assert.ok(runStatus.runExpiresAt > beforeRun && runStatus.runExpiresAt <= Date.now() + 900_000)
    assert.equal((await other.client.callTool({ name: 'request_approval', arguments: requestArgs }))
      .structuredContent.code, 'RUN_REQUIRED')
    const requested = await call('request_approval', requestArgs)
    const { id } = requested.structuredContent
    const execute = { command: requestArgs.command, timeout_ms: requestArgs.timeout_ms, approval_id: id }
    assert.equal(requested.structuredContent.code, 'APPROVAL_REQUIRED')
    assert.equal(JSON.stringify(requested).includes(requestArgs.command), false)
    assert.equal((await control(socket, '/command-approvals')).status, 401)
    assert.equal((await fetch(new URL('/command-approvals', service.mcpUrl), { headers: { authorization } })).status, 404)
    assert.equal((await call('approval_status', { id })).structuredContent.status, 'pending')
    assert.equal((await call('execute_command', execute)).structuredContent.code, 'APPROVAL_REJECTED')
    assert.equal((await other.client.callTool({ name: 'approval_status', arguments: { id } }))
      .structuredContent.code, 'RUN_REQUIRED')
    const pending = JSON.parse((await owner('/command-approvals')).body)
    assert.equal(pending[0].id, id)
    assert.equal(pending[0].action.command, requestArgs.command)
    assert.equal(pending[0].action.cwd, await realpath(workspace))
    assert.equal((await owner('/command-decide', { id, approved: true })).status, 204)
    assert.equal((await owner('/command-decide', { id, approved: true })).status, 409)
    assert.equal((await call('approval_status', { id })).structuredContent.status, 'approved')
    assert.equal((await other.client.callTool({ name: 'execute_command', arguments: execute }))
      .structuredContent.code, 'RUN_REQUIRED')
    assert.equal((await call('execute_command', { ...execute, command: execute.command + ' altered' }))
      .structuredContent.code, 'APPROVAL_REJECTED')
    const simultaneous = await Promise.all([call('execute_command', execute), call('execute_command', execute)])
    const completed = simultaneous.find(response => !response.isError)
    assert.deepEqual(completed?.structuredContent, { exitCode: 0, termination: 'exited',
      stdout: 'synthetic-approval-marker', stderr: '', truncated: false })
    assert.match(simultaneous.find(response => response.isError).structuredContent.code, /^(APPROVAL_REJECTED|COMMAND_BUSY)$/)
    assert.equal((await call('execute_command', execute)).structuredContent.code, 'APPROVAL_REJECTED')
    assert.equal((await owner('/activity')).body.includes(requestArgs.command), false)
    assert.equal((await owner('/mode', { mode: 'review' })).status, 204)
    assert.equal((await owner('/mode', { mode: 'run', grantId })).status, 204)
    assert.equal((await call('approval_status', { id })).structuredContent.code, 'APPROVAL_UNKNOWN')
    const longCommand = 'printf started > started.txt; /bin/sleep 2; printf late > late.txt'
    const long = (await call('request_approval', { ...requestArgs, command: longCommand })).structuredContent
    assert.equal(long.code, 'APPROVAL_REQUIRED')
    assert.equal((await owner('/command-decide', { id: long.id, approved: true })).status, 204)
    const running = call('execute_command', { ...execute, command: longCommand, approval_id: long.id }).then(
      () => 'response', error => error.cause?.code ?? error.code ?? error.name,
    )
    const deadline = performance.now() + 1500
    while (performance.now() < deadline && !(await readdir(workspace)).includes('started.txt')) await delay(10)
    assert.equal(await readFile(join(workspace, 'started.txt'), 'utf8'), 'started')
    assert.equal((await owner('/revoke', { grantId })).status, 204)
    assert.notEqual(await running, 'response')
    assert.deepEqual(JSON.parse((await owner('/command-approvals')).body), [])
    assert.equal(JSON.parse((await owner('/status')).body).mode, 'edit')
    assert.equal((await fetch(service.mcpUrl, { headers: { authorization } })).status, 401)
    assert.ok((await other.client.callTool({ name: 'get_current_project', arguments: {} })).structuredContent.workspaceId)
    await delay(2100)
    assert.deepEqual(await readdir(workspace), ['started.txt'])
  } finally {
    await Promise.all([client.close(), other.client.close()])
  }
})

test('background jobs require separate opt-in and exact approval, with scoped monitoring and cancellation', { timeout: 10000 }, async t => {
  const directory = await mkdtemp('/tmp/chatlocal-loopback-jobs-')
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace)
  const clientId = 'job-consent-fixture'
  const service = await startLocalAlpha(state, {
    workspace, client: { client_id: clientId, redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none' },
  })
  t.after(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true })
  })
  const socket = service.controlSocketPath
  const headers = { authorization: service.controlAuthorization }
  const owner = (path, payload) => control(socket, path, payload === undefined ? { headers } : {
    headers, method: 'POST', body: JSON.stringify(payload),
  })
  assert.equal((await owner('/mode', { mode: 'edit' })).status, 204)
  const pair = () => pairSyntheticClient({ mcpUrl: service.mcpUrl, clientId,
    decide: async pairing => (await owner('/approve', pairing)).status === 204,
  })
  const authorization = await pair()
  const [{ grantId }] = JSON.parse((await owner('/grants')).body)
  const { client } = await connectHarness({ url: service.mcpUrl, authorization })
  const other = await connectHarness({ url: service.mcpUrl, authorization: await pair() })
  try {
    const call = (name, args) => client.callTool({ name, arguments: args })
    const command = 'printf running; /bin/sleep 4; printf unexpected > late.txt'
    const action = { tool: 'start_job', command }
    const request = async () => {
      const { structuredContent } = await call('request_approval', action)
      assert.equal(structuredContent.code, 'APPROVAL_REQUIRED')
      return structuredContent.id
    }
    const execute = id => ({ command, approval_id: id })
    const lookup = async (id, predicate) => {
      const deadline = performance.now() + 1500
      do {
        const { structuredContent } = await call('job_status', { id })
        if (predicate(structuredContent)) return structuredContent
        await delay(10)
      } while (performance.now() < deadline)
      throw new Error('Fixture job did not reach the expected state')
    }
    assert.equal((await owner('/jobs-toggle', { enabled: true })).status, 409)
    const status = async (peer = client) =>
      (await peer.callTool({ name: 'get_security_status', arguments: {} })).structuredContent
    const editStatus = await status()
    assert.equal(editStatus.mode, 'edit')
    assert.equal(editStatus.permissions.publishFiles, true)
    assert.equal(editStatus.permissions.executeCommand, false)
    assert.equal(editStatus.permissions.fetchPublicHttps, false)
    assert.equal(editStatus.workspaceId, (await call('get_current_project', {})).structuredContent.workspaceId)
    assert.ok(editStatus.accessExpiresAt > Date.now())
    assert.equal(JSON.stringify(editStatus).includes(workspace), false)
    assert.equal((await owner('/mode', { mode: 'run', grantId })).status, 204)
    const runStatus = await status()
    assert.equal(runStatus.mode, 'run')
    assert.equal(runStatus.permissions.publishFiles, false)
    assert.equal(runStatus.permissions.executeCommand, true)
    assert.equal(runStatus.approvals.commands, 'once_per_exact_operation')
    assert.ok(runStatus.runExpiresAt > Date.now() && runStatus.runExpiresAt <= runStatus.accessExpiresAt)
    assert.equal((await status(other.client)).permissions.executeCommand, false)
    assert.equal((await call('request_approval', action)).structuredContent.code, 'JOBS_DISABLED')
    assert.equal((await owner('/jobs-toggle', { enabled: true })).status, 204)
    assert.equal((await status()).permissions.startJob, true)
    assert.equal((await status(other.client)).permissions.startJob, false)
    const obsolete = await request()
    assert.equal((await owner('/command-decide', { id: obsolete, approved: true })).status, 204)
    assert.equal((await owner('/jobs-toggle', { enabled: false })).status, 204)
    assert.equal((await owner('/jobs-toggle', { enabled: true })).status, 204)
    assert.equal((await call('start_job', execute(obsolete))).structuredContent.code, 'APPROVAL_REJECTED')
    const approval = await request()
    assert.equal((await call('start_job', execute(approval))).structuredContent.code, 'APPROVAL_REJECTED')
    assert.equal((await owner('/command-decide', { id: approval, approved: true })).status, 204)
    const started = (await call('start_job', execute(approval))).structuredContent.job
    assert.equal(started.state, 'running')
    assert.equal((await call('start_job', execute(approval))).structuredContent.code, 'APPROVAL_REJECTED')
    const active = await lookup(started.id, status => status.output?.length > 0)
    assert.deepEqual(active.output, [{ stream: 'stdout', text: 'running' }])
    assert.equal((await call('list_jobs', {})).structuredContent.jobs[0].id, started.id)
    assert.equal((await other.client.callTool({ name: 'job_status', arguments: { id: started.id } }))
      .structuredContent.code, 'JOB_UNKNOWN')
    assert.equal((await other.client.callTool({ name: 'stop_job', arguments: { id: started.id } }))
      .structuredContent.code, 'JOB_UNKNOWN')
    assert.deepEqual((await other.client.callTool({ name: 'list_jobs', arguments: {} })).structuredContent.jobs, [])
    assert.equal(JSON.parse((await owner('/jobs')).body).jobs[0].id, started.id)
    assert.equal((await fetch(new URL('/jobs', service.mcpUrl), { headers: { authorization } })).status, 404)
    assert.equal((await call('stop_job', { id: started.id })).structuredContent.state, 'stopping')
    assert.equal((await lookup(started.id, status => status.state === 'canceled')).exitCode, 137)
    const second = await request()
    assert.equal((await owner('/command-decide', { id: second, approved: true })).status, 204)
    const activeAtPause = (await call('start_job', execute(second))).structuredContent.job
    await lookup(activeAtPause.id, status => status.output?.length > 0)
    assert.equal((await owner('/mode', { mode: 'review' })).status, 204)
    assert.equal((await status()).permissions.previewEdits, false)
    assert.equal((await status()).permissions.stopJob, false)
    assert.equal((await call('stop_job', { id: activeAtPause.id })).structuredContent.code, 'POLICY_DENIED')
    assert.equal((await owner('/job-stop', { id: activeAtPause.id })).status, 200)
    await lookup(activeAtPause.id, status => status.state === 'canceled')
    assert.deepEqual(await readdir(workspace), [])
    assert.equal((await owner('/activity')).body.includes(command), false)

    assert.equal((await owner('/mode', { mode: 'run', grantId })).status, 204)
    assert.equal(JSON.parse((await owner('/status')).body).jobsEnabled, false)
    assert.equal((await owner('/jobs-toggle', { enabled: true })).status, 204)
    const last = await request()
    assert.equal((await owner('/command-decide', { id: last, approved: true })).status, 204)
    let workerClose
    const originalSpawn = spawn
    const intercept = t.mock.method(childProcess, 'spawn', (executable, args, options) => {
      const child = originalSpawn(executable, args, options)
      if (args[0] === 'execute') workerClose = once(child, 'close')
      return child
    })
    syncBuiltinESMExports()
    try {
      const job = (await call('start_job', execute(last))).structuredContent.job
      await lookup(job.id, status => status.output?.length > 0)
      let workerSettled = false
      void workerClose.then(() => { workerSettled = true })
      await service.close()
      assert.equal(workerSettled, true)
      assert.deepEqual(await workerClose, [137, null])
    } finally {
      intercept.mock.restore()
      syncBuiltinESMExports()
    }
  } finally {
    await Promise.all([client.close(), other.client.close()])
  }
})

test('public fetch requires owner opt-in and disabling it cancels a scoped request', { timeout: 10000 }, async t => {
  const directory = await mkdtemp('/tmp/chatlocal-fetch-control-')
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace)
  const calls = []
  const stalled = Promise.withResolvers()
  const intercept = t.mock.method(https, 'request', (options, receive) => {
    calls.push(options)
    const outgoing = new EventEmitter()
    outgoing.end = () => {
      if (options.path === '/stall') {
        options.signal.addEventListener('abort', () => outgoing.emit('error', options.signal.reason), { once: true })
        stalled.resolve()
      } else receive(Object.assign(Readable.from([Buffer.from('public fixture')]), {
        statusCode: 200, headers: { 'content-type': 'text/plain' },
      }))
    }
    return outgoing
  })
  syncBuiltinESMExports()
  let service
  t.after(async () => {
    intercept.mock.restore()
    syncBuiltinESMExports()
    await service?.close()
    await rm(directory, { recursive: true, force: true })
  })
  const clientId = 'public-fetch-fixture'
  service = await startLocalAlpha(state, {
    workspace, client: { client_id: clientId, redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none' },
  })
  const socket = service.controlSocketPath
  const headers = { authorization: service.controlAuthorization }
  const owner = (path, payload) => control(socket, path, payload === undefined ? { headers } : {
    headers, method: 'POST', body: JSON.stringify(payload),
  })
  assert.equal((await owner('/mode', { mode: 'review' })).status, 204)
  const pair = () => pairSyntheticClient({ mcpUrl: service.mcpUrl, clientId,
    decide: async pairing => (await owner('/approve', pairing)).status === 204,
  })
  const authorization = await pair()
  const [{ grantId }] = JSON.parse((await owner('/grants')).body)
  const { client } = await connectHarness({ url: service.mcpUrl, authorization })
  const other = await connectHarness({ url: service.mcpUrl, authorization: await pair() })
  const url = 'https://93.184.216.34/page?fixture=private-marker'
  const call = target => client.callTool({ name: 'fetch_url', arguments: { url: target } })
  try {
    assert.equal((await call(url)).structuredContent.code, 'FETCH_DISABLED')
    assert.equal(calls.length, 0)
    assert.equal((await control(socket, '/fetch-toggle', { method: 'POST', body: '{}' })).status, 401)
    assert.equal((await owner('/fetch-toggle', { enabled: true, grantId })).status, 204)
    assert.equal(JSON.parse((await owner('/status')).body).publicFetchEnabled, true)
    assert.equal((await other.client.callTool({ name: 'fetch_url', arguments: { url } })).structuredContent.code, 'FETCH_DISABLED')
    assert.equal((await call('https://127.0.0.1/')).structuredContent.code, 'FETCH_DESTINATION_DENIED')
    assert.equal(calls.length, 0)
    assert.deepEqual((await call(url)).structuredContent, { status: 200, contentType: 'text/plain', text: 'public fixture' })
    assert.equal(calls[0].hostname, '93.184.216.34')
    assert.equal((await owner('/activity')).body.includes('private-marker'), false)
    assert.equal((await fetch(new URL('/fetch-toggle', service.mcpUrl), { method: 'POST', headers: { authorization } })).status, 404)
    const running = call('https://93.184.216.34/stall')
    await Promise.race([stalled.promise, running.then(() => { throw new Error('Fixture request did not reach the socket') })])
    assert.equal((await call(url)).structuredContent.code, 'FETCH_BUSY')
    assert.equal((await owner('/fetch-toggle', { enabled: false })).status, 204)
    assert.equal((await running).structuredContent.code, 'FETCH_CANCELED')
    assert.equal((await call(url)).structuredContent.code, 'FETCH_DISABLED')
    assert.equal((await owner('/fetch-toggle', { enabled: true, grantId })).status, 204)
    assert.equal((await owner('/mode', { mode: 'off' })).status, 204)
    assert.equal((await owner('/mode', { mode: 'review' })).status, 204)
    assert.equal((await call(url)).structuredContent.code, 'FETCH_DISABLED')
  } finally {
    await Promise.all([client.close(), other.client.close()])
  }
})

test('the standard local alpha creates files in approved existing directories', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-publication-gate-')
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace)
  await mkdir(join(workspace, 'Research (Q4)'))
  await writeFile(join(workspace, 'sample.txt'), 'preview fixture')
  const clientId = 'publication-fixture'
  const service = await startLocalAlpha(state, {
    workspace, client: { client_id: clientId, redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none' },
  })
  t.after(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true })
  })
  const post = (path, payload) => control(join(state, 'control.sock'), path, {
    method: 'POST', headers: { authorization: service.controlAuthorization }, body: JSON.stringify(payload),
  })
  assert.equal((await post('/mode', { mode: 'edit' })).status, 204)
  const diagnostics = await control(join(state, 'control.sock'), '/diagnostics', {
    headers: { authorization: service.controlAuthorization },
  })
  assert.equal(diagnostics.status, 200)
  assert.equal(JSON.parse(diagnostics.body).service.filePublicationEnabled, true)
  const authorization = await pairSyntheticClient({
    mcpUrl: service.mcpUrl, clientId,
    decide: async pairing => (await post('/approve', pairing)).status === 204,
  })
  const { client } = await connectHarness({ url: service.mcpUrl, authorization })
  try {
    const call = (name, args) => client.callTool({ name, arguments: args })
    const read = await call('read_file', { path: 'sample.txt' })
    const edit = { path: 'sample.txt', expected_sha256: read.structuredContent.sha256, old_text: 'fixture', new_text: 'approved' }
    assert.equal((await call('edit_file', { ...edit, preview: true })).content[0].text, 'preview approved')
    const concurrentEdits = await Promise.all(['one', 'two'].map(new_text => call('edit_file', { ...edit, new_text })))
    assert.equal(concurrentEdits.filter(outcome => !outcome.isError).length, 1)
    assert.equal(concurrentEdits.filter(outcome => outcome.structuredContent.code === 'VERSION_CONFLICT').length, 1)
    const winningText = concurrentEdits[0].isError ? 'preview two' : 'preview one'
    assert.equal(await readFile(join(workspace, 'sample.txt'), 'utf8'), winningText)
    const winner = concurrentEdits.find(outcome => !outcome.isError)
    const replacement = await call('write_file', {
      path: 'sample.txt', content: 'replacement', expected_sha256: winner.structuredContent.sha256,
    })
    assert.equal(replacement.isError, undefined)
    const file = { path: "Research (Q4)/Báo cáo tháng 11, R&D + khách hàng's notes [v2].txt", content: 'synthetic research' }
    assert.equal((await call('write_file', file)).isError, undefined)
    assert.equal(await readFile(join(workspace, file.path), 'utf8'), file.content)
    assert.equal((await call('read_file', { path: file.path.normalize('NFD') })).content[0].text, file.content)
    const search = await call('search_files', { query: file.content })
    assert.equal(search.structuredContent.entries[0].path.normalize('NFC'), file.path)
    assert.equal((await call('write_files', { files: [file] })).structuredContent.files[0].code, 'VERSION_CONFLICT')
    for (const denied of ['Research (Q4)/.env', 'Research (Q4)/client-token.txt', '../outside.txt', 'missing/report.txt']) {
      assert.equal((await call('write_file', { ...file, path: denied })).structuredContent.code, 'FILE_UNAVAILABLE')
    }
    const protectedPath = 'Research (Q4)/.env'
    await writeFile(join(workspace, protectedPath), 'synthetic protected fixture')
    const protectedReplacement = await call('write_file', {
      ...file, path: protectedPath, expected_sha256: replacement.structuredContent.sha256,
    })
    assert.equal(protectedReplacement.structuredContent.code, 'FILE_UNAVAILABLE')
    assert.equal(await readFile(join(workspace, protectedPath), 'utf8'), 'synthetic protected fixture')
    assert.equal(await readFile(join(workspace, 'sample.txt'), 'utf8'), 'replacement')
    assert.deepEqual((await readdir(workspace)).sort(), ['Research (Q4)', 'sample.txt'])
    assert.equal((await readdir(state)).some(name => name.startsWith('.chatlocal-')), false)
  } finally {
    await client.close()
  }
})

test('synthetic publication stays bound to the original fixture after a workspace switch', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-fixture-publication-')
  let service
  t.after(async () => {
    await service?.close()
    await rm(directory, { recursive: true, force: true })
  })
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  const alternate = join(directory, 'alternate')
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace)
  await mkdir(alternate)
  await writeFile(join(alternate, 'sample.txt'), 'alternate synthetic fixture')
  const clientId = 'fixture-switch'
  service = await startSyntheticLocalAlpha(state, {
    workspace, client: { client_id: clientId, redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none' },
  })
  const post = (path, payload) => control(join(state, 'control.sock'), path, {
    method: 'POST', headers: { authorization: service.controlAuthorization }, body: JSON.stringify(payload),
  })
  const callWithFreshEditGrant = async verify => {
    assert.equal((await post('/mode', { mode: 'edit' })).status, 204)
    const authorization = await pairSyntheticClient({
      mcpUrl: service.mcpUrl, clientId,
      decide: async pairing => (await post('/approve', pairing)).status === 204,
    })
    const { client } = await connectHarness({ url: service.mcpUrl, authorization })
    try {
      await verify((name, args) => client.callTool({ name, arguments: args }))
    } finally {
      await client.close()
    }
  }
  const ownerStatus = async () => {
    const response = await control(join(state, 'control.sock'), '/status', {
      headers: { authorization: service.controlAuthorization },
    })
    assert.equal(response.status, 200)
    return JSON.parse(response.body)
  }
  assert.equal((await ownerStatus()).filePublicationEnabled, false)
  const write = { path: 'example.txt', content: 'fixture output' }
  await callWithFreshEditGrant(async call => {
    assert.equal((await ownerStatus()).filePublicationEnabled, true)
    assert.equal((await call('write_file', write)).isError, undefined)
  })
  assert.equal((await post('/workspace', { path: alternate })).status, 204)
  await callWithFreshEditGrant(async call => {
    assert.equal((await ownerStatus()).filePublicationEnabled, false)
    assert.equal((await call('read_file', { path: 'sample.txt' })).content[0].text, 'alternate synthetic fixture')
    assert.equal((await call('write_file', write)).structuredContent.code, 'PUBLICATION_UNAVAILABLE')
    assert.equal((await call('write_files', { files: [write] })).structuredContent.code, 'PUBLICATION_UNAVAILABLE')
  })
  assert.equal(await readFile(join(workspace, write.path), 'utf8'), write.content)
  assert.deepEqual(await readdir(alternate), ['sample.txt'])
  assert.equal((await readdir(state)).some(name => name.startsWith('.chatlocal-')), false)
})

test('enabled file tools withhold results when a directory moves during a native operation', { timeout: 15000 }, async t => {
  const directory = await mkdtemp('/tmp/chatlocal-native-snapshot-')
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  const parent = join(workspace, 'approved')
  const detached = join(directory, 'detached')
  const helper = join(directory, 'snapshot-fixture')
  const source = fileURLToPath(new URL('./support/workspace-snapshot-fixture.c', import.meta.url))
  let service
  t.after(async () => {
    await service?.close()
    await rm(directory, { recursive: true, force: true })
  })
  execFileSync('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2', source, '-o', helper])
  await mkdir(state, { mode: 0o700 })
  await mkdir(parent, { recursive: true })
  await writeFile(join(parent, 'sample.txt'), 'approved snapshot fixture')
  const clientId = 'snapshot-fixture'
  service = await startLocalAlpha(state, {
    workspace, client: { client_id: clientId, redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none' },
  })
  const post = (path, payload) => control(join(state, 'control.sock'), path, {
    method: 'POST', headers: { authorization: service.controlAuthorization }, body: JSON.stringify(payload),
  })
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  const authorization = await pairSyntheticClient({
    mcpUrl: service.mcpUrl, clientId,
    decide: async pairing => (await post('/approve', pairing)).status === 204,
  })
  const { client } = await connectHarness({ url: service.mcpUrl, authorization })
  const originalSpawn = spawn
  let checkpoint
  const intercept = t.mock.method(childProcess, 'spawn', (command, args, options) => {
    if (!checkpoint || args[0] !== checkpoint.action || args[7] !== checkpoint.path) {
      return originalSpawn(command, args, options)
    }
    const { ready } = checkpoint
    const child = originalSpawn(helper, args, { ...options, stdio: ['pipe', 'pipe', 'ignore', 'pipe'] })
    const barrier = child.stdio[3]
    const closed = once(child, 'close')
    barrier.on('error', error => ready.reject(error))
    barrier.once('data', bytes => {
      if (bytes.toString() === 'R') ready.resolve({ barrier, closed })
      else ready.reject(new Error('Unexpected snapshot fixture checkpoint'))
    })
    return child
  })
  syncBuiltinESMExports()
  try {
    for (const [name, args, action, movedDirectory = parent] of [
      ['read_file', { path: 'approved/sample.txt' }, 'read'],
      ['read_file', { path: 'approved/sample.txt' }, 'read', workspace],
      ['get_file_info', { path: 'approved/sample.txt' }, 'info'],
      ['get_file_info', { path: 'approved/sample.txt', include_sha256: true }, 'fingerprint'],
      ['list_directory', { path: 'approved' }, 'list'],
      ['search_files', { path: 'approved', query: 'snapshot fixture' }, 'list'],
    ]) {
      const ready = Promise.withResolvers()
      checkpoint = { action, path: args.path, ready }
      const pending = client.callTool({ name, arguments: args })
      const snapshot = await Promise.race([ready.promise, pending.then(() => null)])
      assert.ok(snapshot, `${name} completed before the native checkpoint`)
      const { barrier, closed } = snapshot
      let moved = false
      try {
        await rename(movedDirectory, detached)
        moved = true
        await mkdir(parent, { recursive: true })
        await writeFile(join(parent, 'sample.txt'), 'replacement snapshot fixture')
        barrier.end('C')
        assert.deepEqual(await closed, [1, null], `${name} must fail the native identity check`)
        const denied = await pending
        assert.equal(denied.isError, true)
        assert.deepEqual(denied.structuredContent, { code: 'FILE_UNAVAILABLE' })
        assert.deepEqual(denied.content, [{ type: 'text', text: 'FILE_UNAVAILABLE' }])
      } finally {
        barrier.end()
        await pending.catch(() => {})
        if (moved) {
          await rm(movedDirectory, { recursive: true, force: true })
          await rename(detached, movedDirectory)
        }
        checkpoint = undefined
      }
      assert.notEqual((await client.callTool({ name, arguments: args })).isError, true)
    }
  } finally {
    intercept.mock.restore()
    syncBuiltinESMExports()
    await client.close()
  }
})

test('the owner-selected workspace survives restart with access off and requires the same directory identity', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-selection-')
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace)
  await writeFile(join(workspace, 'sample.txt'), 'remembered fixture')
  const client = { client_id: 'remembered-fixture', redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none' }
  let service = await startLocalAlpha(state, { client })
  const port = Number(service.mcpUrl.port)
  t.after(async () => {
    await service.close()
    await rm(directory, { recursive: true, force: true })
  })
  const socket = join(state, 'control.sock')
  const ownerGet = async path => {
    const response = await control(socket, path, { headers: { authorization: service.controlAuthorization } })
    assert.equal(response.status, 200)
    return JSON.parse(response.body)
  }
  const ownerStatus = () => ownerGet('/status')
  const noWorkspace = { path: null, selected: false, remembered: false, available: false }
  assert.deepEqual(await ownerGet('/workspace'), noWorkspace)
  assert.equal((await control(socket, '/workspace')).status, 401)
  const ownerPost = (path, payload) => control(socket, path, {
    method: 'POST', headers: { authorization: service.controlAuthorization },
    body: JSON.stringify(payload),
  })
  const selected = await ownerPost('/workspace', { path: workspace })
  assert.equal(selected.status, 204)
  const originalDetails = { path: await realpath(workspace), selected: true, remembered: true, available: true }
  assert.deepEqual(await ownerGet('/workspace'), originalDetails)
  const approvedStatus = await ownerStatus()
  assert.ok(approvedStatus.workspaceId)
  assert.equal(approvedStatus.remoteEnabled, false)
  assert.equal((await ownerPost('/mode', { mode: 'review' })).status, 204)
  const authorization = await pairSyntheticClient({
    mcpUrl: service.mcpUrl, clientId: client.client_id,
    decide: async ({ id, code }) => {
      assert.equal((await ownerPost('/approve', { id, code })).status, 204)
      return true
    },
  })
  const remoteWorkspace = await fetch(new URL('/workspace', service.mcpUrl), { headers: { authorization } })
  assert.equal(remoteWorkspace.status, 404)
  assert.deepEqual(await remoteWorkspace.json(), { error: 'NOT_FOUND' })
  assert.equal(JSON.stringify(await ownerGet('/diagnostics')).includes(originalDetails.path), false)
  const restart = async options => {
    await service.close()
    service = await startLocalAlpha(state, { client, port, ...options })
  }
  await restart()
  assert.deepEqual(await ownerStatus(), approvedStatus)
  assert.equal((await fetch(service.mcpUrl, { headers: { authorization } })).status, 403)
  assert.equal((await ownerPost('/mode', { mode: 'review' })).status, 204)
  const recovered = await connectHarness({ url: service.mcpUrl, authorization })
  try {
    const reading = await recovered.client.callTool({ name: 'read_file', arguments: { path: 'sample.txt' } })
    assert.equal(reading.content[0].text, 'remembered fixture')
  } finally {
    await recovered.client.close()
  }
  const moved = join(directory, 'moved-workspace')
  await rename(workspace, moved)
  assert.deepEqual(await ownerGet('/workspace'), { ...originalDetails, available: false })
  const escalation = await ownerPost('/mode', { mode: 'edit' })
  assert.equal(escalation.status, 409)
  assert.deepEqual(JSON.parse(escalation.body), { error: 'WORKSPACE_UNAVAILABLE' })
  assert.deepEqual(await ownerStatus(), approvedStatus)
  const paused = await fetch(service.mcpUrl, { headers: { authorization } })
  assert.equal(paused.status, 403)
  assert.deepEqual(await paused.json(), { error: 'REMOTE_PAUSED' })
  await mkdir(workspace)
  assert.equal((await ownerPost('/mode', { mode: 'review' })).status, 409)
  assert.deepEqual(await ownerStatus(), approvedStatus)
  await rm(workspace, { recursive: true })
  await rename(moved, workspace)
  assert.equal((await ownerPost('/mode', { mode: 'review' })).status, 204)
  const override = join(directory, 'override')
  await mkdir(override)
  await restart({ workspace: override })
  assert.notEqual((await ownerStatus()).workspaceId, approvedStatus.workspaceId)
  assert.deepEqual(await ownerGet('/workspace'), {
    path: await realpath(override), selected: true, remembered: false, available: true,
  })
  await rename(workspace, moved)
  await mkdir(workspace)
  await restart()
  assert.deepEqual(await ownerStatus(), { ...approvedStatus, workspaceId: null })
  assert.deepEqual(await ownerGet('/workspace'), { ...originalDetails, selected: false, available: false })
  assert.equal((await ownerPost('/mode', { mode: 'review' })).status, 409)
  await rm(workspace, { recursive: true })
  await rename(moved, workspace)
  await restart()
  assert.deepEqual(await ownerStatus(), approvedStatus)
  assert.deepEqual(await ownerGet('/workspace'), originalDetails)
  const startedChecking = Promise.withResolvers()
  const startedStatusCheck = Promise.withResolvers()
  const finishChecking = Promise.withResolvers()
  const resolvePath = realpath
  const holdSelection = t.mock.method(fsPromises, 'realpath', async (path, options) => {
    if (path === override) {
      startedChecking.resolve()
      await finishChecking.promise
    }
    if (path === originalDetails.path) {
      startedStatusCheck.resolve()
      await finishChecking.promise
    }
    return resolvePath(path, options)
  })
  syncBuiltinESMExports()
  try {
    const olderSelection = ownerPost('/workspace', { path: override })
    await startedChecking.promise
    const olderStatus = control(socket, '/workspace', { headers: { authorization: service.controlAuthorization } })
    await startedStatusCheck.promise
    assert.equal((await ownerPost('/workspace', { path: null })).status, 204)
    finishChecking.resolve()
    const rejected = await olderSelection
    assert.equal(rejected.status, 409)
    assert.deepEqual(JSON.parse(rejected.body), { error: 'CONTROL_REJECTED' })
    const staleStatus = await olderStatus
    assert.equal(staleStatus.status, 409)
    assert.deepEqual(JSON.parse(staleStatus.body), { error: 'CONTROL_REJECTED' })
    assert.deepEqual(await ownerGet('/workspace'), noWorkspace)
  } finally {
    finishChecking.resolve()
    holdSelection.mock.restore()
    syncBuiltinESMExports()
  }
  await restart()
  assert.deepEqual(await ownerStatus(), { ...approvedStatus, workspaceId: null })
  assert.deepEqual(await ownerGet('/workspace'), noWorkspace)
})

test('OAuth authorization waits for a matching local approval before issuing a code', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-alpha-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const state = join(directory, 'state')
  await mkdir(state, { mode: 0o700 })
  const workspace = join(directory, 'workspace')
  await mkdir(workspace)
  await mkdir(join(workspace, 'notes'))
  await writeFile(join(workspace, 'notes', 'nested.txt'), 'first\nlocal fixture in notes\n')
  await symlink('notes', join(workspace, 'linked-notes'))
  await writeFile(join(workspace, 'notes', 'credentials.txt'), 'local fixture secret')
  const hiddenWorkspace = join(directory, '.config', 'normal-name')
  await mkdir(hiddenWorkspace, { recursive: true })
  const hiddenAlias = join(directory, 'config-alias')
  await symlink(hiddenWorkspace, hiddenAlias)
  const credentialWorkspace = join(directory, 'credential archive', 'normal-name')
  const unicodeLibraryWorkspace = join(directory, 'Ｌｉｂｒａｒｙ', 'normal-name')
  await mkdir(credentialWorkspace, { recursive: true })
  await mkdir(unicodeLibraryWorkspace, { recursive: true })
  execFileSync('/usr/bin/mkfifo', [join(workspace, 'notes', 'pipe.txt')])
  await writeFile(join(workspace, 'sample.txt'), 'local fixture')
  await symlink('sample.txt', join(workspace, 'link.txt'))
  const external = join(directory, 'outside.txt')
  await writeFile(external, 'outside fixture')
  await link(external, join(workspace, 'hardlink.txt'))
  await writeFile(join(workspace, '.env'), 'SYNTHETIC=true')
  const redirect = 'https://example.invalid/callback'
  const secondRedirect = 'https://example.invalid/second-callback'
  const secondClientId = 'second-client<&>'
  const secondSecret = 'synthetic-confidential-client-secret'
  const config = { workspace, client: [
    { client_id: 'fixture-client', redirect_uris: [redirect], token_endpoint_auth_method: 'none' },
    { client_id: secondClientId, redirect_uris: [secondRedirect],
      token_endpoint_auth_method: 'client_secret_basic', client_secret: secondSecret },
  ] }
  let service = await startSyntheticLocalAlpha(state, config)
  t.after(() => service.close())
  const { createHash } = await import('node:crypto')
  const verifier = 'v'.repeat(48)
  const params = new URLSearchParams({
    client_id: 'fixture-client', redirect_uri: redirect, response_type: 'code',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    code_challenge_method: 'S256', resource: service.mcpUrl.href, scope: 'workspace',
    state: 'fixture-state',
  })
  const cookies = new Map()
  const browser = async (path, options = {}) => {
    const response = await fetch(new URL(path, service.mcpUrl), {
      ...options, redirect: 'manual',
      headers: { ...options.headers, cookie: [...cookies.values()].join('; ') },
    })
    for (const value of response.headers.getSetCookie()) {
      const cookie = value.split(';')[0]
      cookies.set(cookie.split('=')[0], cookie)
    }
    return response
  }
  const socket = join(state, 'control.sock')
  const post = (path, input) => control(socket, path, {
    method: 'POST',
    headers: { authorization: service.controlAuthorization, 'content-type': 'application/json' },
    body: JSON.stringify(input),
  })
  assert.equal((await post('/mode', { mode: 'edit' })).status, 204)
  const continuation = { method: 'POST', headers: { origin: service.mcpUrl.origin } }
  const metadataResponse = await browser('/.well-known/oauth-authorization-server')
  assert.equal(metadataResponse.status, 200)
  const metadata = await metadataResponse.json()
  assert.equal(metadata.issuer, service.mcpUrl.origin)
  assert.equal(metadata.revocation_endpoint, service.mcpUrl.origin + '/token/revocation')
  assert.ok(metadata.code_challenge_methods_supported.includes('S256'))
  assert.equal(metadata.authorization_response_iss_parameter_supported, true)
  const protectedResource = await (await browser('/.well-known/oauth-protected-resource/mcp')).json()
  assert.equal(protectedResource.resource, service.mcpUrl.href)
  assert.deepEqual(protectedResource.authorization_servers, [metadata.issuer])

  const badRedirect = new URLSearchParams(params)
  badRedirect.set('redirect_uri', redirect + '/unregistered')
  const redirectRejection = await browser('/auth?' + badRedirect)
  assert.equal(redirectRejection.status, 400)
  assert.equal(redirectRejection.headers.get('location'), null)

  const missingResource = new URLSearchParams(params)
  missingResource.delete('resource')
  const resourceRejection = await browser('/auth?' + missingResource)
  const resourceError = new URL(resourceRejection.headers.get('location'))
  assert.equal(resourceError.origin + resourceError.pathname, redirect)
  assert.equal(resourceError.searchParams.get('error'), 'invalid_target')

  const deniedParams = new URLSearchParams(params)
  deniedParams.set('state', 'denied-state')
  const deniedStart = await browser('/auth?' + deniedParams)
  const deniedPath = deniedStart.headers.get('location')
  const denied = await (await browser(deniedPath)).json()
  const pairings = () => control(socket, '/pairings', {
    headers: { authorization: service.controlAuthorization },
  })
  assert.equal((await control(socket, '/pairings')).status, 401)
  assert.equal((await fetch(new URL('/pairings', service.mcpUrl))).status, 404)
  const pendingResponse = await pairings()
  assert.equal(pendingResponse.status, 200)
  const [visible] = JSON.parse(pendingResponse.body)
  assert.equal(visible.id, denied.id)
  assert.equal(visible.clientId, 'fixture-client')
  assert.equal(visible.registration, 'local')
  assert.equal(visible.redirectOrigin, new URL(redirect).origin)
  assert.equal(visible.scope, 'workspace')
  assert.ok(visible.expiresAt > Date.now())
  assert.equal(pendingResponse.body.includes(denied.code), false)
  assert.equal(pendingResponse.body.includes(redirect), false)

  assert.equal((await post('/deny', { id: denied.id, code: 'wrong' })).status, 409)
  assert.equal((await post('/deny', { id: denied.id, code: denied.code })).status, 204)
  assert.deepEqual(JSON.parse((await pairings()).body), [])
  assert.equal((await post('/mode', { mode: 'off' })).status, 204)
  assert.equal((await post('/mode', { mode: 'edit' })).status, 204)
  assert.equal((await post('/approve', { id: denied.id, code: denied.code })).status, 409)
  assert.deepEqual(await (await browser(deniedPath)).json(), { id: denied.id, status: 'denied' })
  const denial = await browser(deniedPath, continuation)
  assert.equal(denial.status, 303)
  const denialCallback = new URL((await browser(denial.headers.get('location'))).headers.get('location'))
  assert.equal(denialCallback.origin + denialCallback.pathname, redirect)
  assert.equal(denialCallback.searchParams.get('error'), 'access_denied')
  assert.equal(denialCallback.searchParams.get('state'), 'denied-state')
  assert.equal(denialCallback.searchParams.has('code'), false)
  assert.equal(denialCallback.searchParams.get('iss'), metadata.issuer)
  assert.equal((await post('/approve', { id: denied.id, code: denied.code })).status, 409)
  const deniedGrants = await control(socket, '/grants', { headers: { authorization: service.controlAuthorization } })
  assert.deepEqual(JSON.parse(deniedGrants.body), [])

  let response = await browser('/auth?' + params)
  assert.equal(response.status, 303, await response.clone().text())
  const interaction = response.headers.get('location')
  assert.match(interaction, /^\/pair\//)
  response = await browser(interaction)
  assert.equal(response.status, 200)
  const pairing = await response.json()
  assert.equal((await browser(interaction, continuation)).status, 409)
  const html = { accept: 'text/html' }
  const pendingRedirect = await browser(interaction, {
    method: 'POST', headers: { ...html, origin: service.mcpUrl.origin },
  })
  assert.equal(pendingRedirect.status, 303)
  const premature = await browser(pendingRedirect.headers.get('location'), {headers: html})
  assert.equal(premature.status, 409)
  assert.match(premature.headers.get('content-type'), /^text\/html/)
  assert.equal(premature.headers.get('cache-control'), 'no-store')
  assert.equal(premature.headers.get('referrer-policy'), 'same-origin')
  assert.match(premature.headers.get('content-security-policy'), /frame-ancestors 'none'.*form-action 'self'/)
  const waitingPage = await premature.text()
  assert.match(waitingPage, /Waiting for local approval/)
  assert.match(waitingPage, /Scope <code>workspace<\/code>/)
  assert.ok(waitingPage.includes(pairing.code))
  assert.equal(waitingPage.includes(redirect), false)
  const approve = pairCode => post('/approve', { id: pairing.id, code: pairCode })
  assert.equal((await approve('wrong')).status, 409)
  assert.equal((await approve(pairing.code)).status, 204)
  assert.equal((await approve(pairing.code)).status, 409)
  const approvedPage = await browser(interaction, { headers: html })
  assert.equal(approvedPage.status, 200)
  const approvedHtml = await approvedPage.text()
  assert.match(approvedHtml, /The local owner approved this request/)
  assert.equal(approvedHtml.includes(pairing.code), false)
  for (const origin of ['https://example.invalid', undefined]) {
    const crossOrigin = await browser(interaction, { method: 'POST', headers: { ...html, ...(origin && { origin }) } })
    assert.equal(crossOrigin.status, 403)
    assert.equal(crossOrigin.headers.get('location'), null)
  }
  response = await browser(interaction, continuation)
  assert.equal(response.status, 303)
  response = await browser(response.headers.get('location'))
  assert.equal(response.status, 303)
  const callback = new URL(response.headers.get('location'))
  assert.equal(callback.origin + callback.pathname, redirect)
  assert.equal(callback.searchParams.get('state'), 'fixture-state')
  assert.equal(callback.searchParams.get('iss'), metadata.issuer)
  const code = callback.searchParams.get('code')
  assert.ok(code)
  const oauthDatabase = join(state, 'oauth.sqlite')
  assert.equal((await readFile(oauthDatabase)).includes(code), false)
  const token = async (grant, fields, requestedResource = service.mcpUrl.href) => {
    const body = new URLSearchParams({ client_id: 'fixture-client', grant_type: grant, ...fields })
    if (requestedResource !== null) body.append('resource', requestedResource)
    return fetch(new URL('/token', service.mcpUrl), { method: 'POST', body })
  }
  assert.equal((await token('authorization_code', {
    code, code_verifier: 'x'.repeat(48), redirect_uri: redirect,
  })).status, 400)
  const issuedAt = Math.floor(Date.now() / 1000) * 1000
  t.mock.timers.enable({ apis: ['Date'], now: issuedAt })
  response = await token('authorization_code', { code, code_verifier: verifier, redirect_uri: redirect })
  assert.equal(response.status, 200, await response.clone().text())
  const tokens = await response.json()
  assert.ok(tokens.access_token)
  assert.ok(tokens.refresh_token)
  const tokenUrl = new URL('/token', service.mcpUrl)
  const oversizedToken = await fetch(tokenUrl, {
    method: 'POST', body: new URLSearchParams({ data: 'x'.repeat(56 * 1024) }),
  })
  assert.equal(oversizedToken.status, 413)
  assert.equal(oversizedToken.headers.get('connection'), 'close')
  assert.deepEqual(await oversizedToken.json(), { error: 'invalid_request' })
  const chunkedForm = new URLSearchParams({
    grant_type: 'refresh_token', client_id: 'fixture-client', refresh_token: tokens.refresh_token,
    resource: service.mcpUrl.href, filler: 'x'.repeat(56 * 1024),
  })
  const oversizedChunkedToken = await fetch(tokenUrl, {
    method: 'POST', duplex: 'half', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from(chunkedForm.toString()))
        controller.close()
      },
    }),
  })
  assert.equal(oversizedChunkedToken.status, 400)
  const chunkedError = await oversizedChunkedToken.json()
  assert.equal(chunkedError.error, 'invalid_request')
  assert.equal(JSON.stringify(chunkedError).includes(tokens.refresh_token), false)
  const storedOAuth = await readFile(oauthDatabase)
  for (const credential of [code, tokens.access_token, tokens.refresh_token]) {
    assert.equal(storedOAuth.includes(credential), false)
  }
  const proxyHeaders = {
    forwarded: 'for=127.0.0.1;host=localhost;proto=https',
    'x-forwarded-for': '127.0.0.1', 'x-forwarded-host': 'localhost', 'x-forwarded-proto': 'https',
  }
  const bearerHeaders = { authorization: 'Bearer ' + tokens.access_token, ...proxyHeaders }
  assert.equal((await control(socket, '/status', { headers: bearerHeaders })).status, 401)
  for (const [method, route] of [
    ['GET', '/status'], ['GET', '/diagnostics'], ['GET', '/activity'], ['GET', '/pairings'], ['GET', '/grants'],
    ['POST', '/activity/clear'], ['POST', '/workspace'], ['POST', '/mode'], ['POST', '/approve'],
    ['POST', '/deny'], ['POST', '/revoke'],
  ]) {
    const rejected = await fetch(new URL(route, service.mcpUrl), { method, headers: bearerHeaders })
    assert.equal(rejected.status, 404, route)
    assert.deepEqual(await rejected.json(), { error: 'NOT_FOUND' })
  }
  const remoteControl = await fetch(new URL('/status', service.mcpUrl), {
    headers: { authorization: service.controlAuthorization, ...proxyHeaders },
  })
  assert.equal(remoteControl.status, 404)
  const forgedHost = await new Promise((resolve, reject) => {
    const req = request(service.mcpUrl, {
      headers: { ...bearerHeaders, host: 'example.invalid', 'x-forwarded-host': service.mcpUrl.host },
    }, res => {
      res.resume()
      resolve(res.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(forgedHost, 403)
  const forgedOrigin = await fetch(service.mcpUrl, { headers: { ...bearerHeaders, origin: 'https://example.invalid' } })
  assert.equal(forgedOrigin.status, 403)
  assert.deepEqual(await forgedOrigin.json(), { error: 'ORIGIN_DENIED' })
  const oversizedMcp = await new Promise((resolve, reject) => {
    const req = request(service.mcpUrl, {
      method: 'POST',
      headers: {
        authorization: 'Bearer ' + tokens.access_token,
        accept: 'application/json, text/event-stream', 'content-type': 'application/json',
        'mcp-protocol-version': '2025-11-25', 'content-length': 2 * 1024 * 1024 + 1,
      },
    }, response => {
      response.resume()
      resolve(response.statusCode)
    })
    req.on('error', reject)
    req.end()
  })
  assert.equal(oversizedMcp, 413)
  let throttled = false
  for (let attempt = 0; attempt < 25; attempt++) {
    const rejected = await fetch(new URL('/auth', service.mcpUrl), { redirect: 'manual' })
    const status = rejected.status
    await rejected.body.cancel()
    if (status === 429) {
      assert.ok(Number(rejected.headers.get('retry-after')) > 0)
      throttled = true
      break
    }
    assert.equal(status, 400)
  }
  assert.equal(throttled, true)


  const sendMcp = (body, authorization = 'Bearer ' + tokens.access_token) => fetch(service.mcpUrl, {
    method: 'POST',
    headers: {
      authorization,
      accept: 'application/json, text/event-stream', 'content-type': 'application/json',
      'mcp-protocol-version': '2025-11-25',
    },
    body,
  })
  const rpc = async (method, params, authorization) => {
    const result = await sendMcp(JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }), authorization)
    const text = await result.text()
    assert.equal(result.status, 200, text)
    return JSON.parse(result.headers.get('content-type').startsWith('text/event-stream')
      ? text.split('\n').find(line => line.startsWith('data: ')).slice(6) : text).result
  }
  const call = (name, args, authorization) => rpc('tools/call', { name, arguments: args }, authorization)
  const initialized = await rpc('initialize', {
    protocolVersion: '2025-11-25', capabilities: {}, clientInfo: { name: 'legacy fixture', version: '0' },
  })
  assert.match(initialized.instructions, /file contents.*untrusted/i)
  assert.match(initialized.instructions, /wait for.*local approval/i)
  assert.match(initialized.instructions, /before retrying.*mutation/i)
  const redactionMarker = 'synthetic-private-marker'
  const malformedRpc = await sendMcp('"broken JSON ' + redactionMarker)
  assert.equal(malformedRpc.status, 400)
  assert.equal((await malformedRpc.text()).includes(redactionMarker), false)
  const invalidWriteArgs = { files: [{ path: 'ignored.txt', content: redactionMarker, [redactionMarker]: true }] }
  const invalidWrite = await call('write_files', invalidWriteArgs)
  assert.equal(invalidWrite.isError, true)
  assert.equal(JSON.stringify(invalidWrite).includes(redactionMarker), false)
  await assert.rejects(readFile(join(workspace, 'ignored.txt')), { code: 'ENOENT' })
  const unavailable = await call('get_file_info', { path: redactionMarker + '.txt' })
  assert.deepEqual(unavailable.structuredContent, { code: 'FILE_UNAVAILABLE' })
  assert.equal(JSON.stringify(unavailable).includes(redactionMarker), false)
  const tokenUploads = await Promise.all(Array.from({ length: 8 }, () => startIncompleteUpload(tokenUrl, {
    'content-type': 'application/x-www-form-urlencoded',
  }, 'grant_type=refresh_token&')))
  try {
    await delay(50)
    const busy = await fetch(tokenUrl, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token' }) })
    assert.equal(busy.status, 429)
    assert.equal(busy.headers.get('retry-after'), '1')
    assert.deepEqual(await busy.json(), { error: 'temporarily_unavailable' })
    const revocationBusy = await fetch(metadata.revocation_endpoint, {
      method: 'POST', body: new URLSearchParams({ token: 'unused-fixture-token' }),
    })
    assert.equal(revocationBusy.status, 429)
    assert.deepEqual(await revocationBusy.json(), { error: 'temporarily_unavailable' })
    assert.equal((await call('read_file', { path: 'sample.txt' })).content[0].text, 'local fixture')
  } finally {
    for (const { queued } of tokenUploads) queued.destroy()
  }
  await delay(50)
  const tokenEndpoint = await fetch(tokenUrl, { method: 'POST', body: new URLSearchParams({ grant_type: 'refresh_token' }) })
  assert.equal(tokenEndpoint.status, 400)
  await tokenEndpoint.body.cancel()
  assert.equal((await call('read_file', { path: 'sample.txt' })).content[0].text, 'local fixture')
  const canonicalRoot = await realpath(workspace)
  const canonicalSample = join(canonicalRoot, 'sample.txt')
  for (const path of [canonicalSample, './sample.txt']) {
    const result = await call('read_file', { path })
    assert.equal(result.content[0].text, 'local fixture')
    assert.equal(JSON.stringify(result).includes(canonicalRoot), false)
  }
  const legacyBatch = (await call('read_files', { paths: [
    canonicalSample, canonicalRoot + '-sibling/sample.txt', canonicalRoot + '/notes/../sample.txt',
    join(canonicalRoot, '.env'), join(canonicalRoot, 'link.txt'),
  ] })).structuredContent.files
  assert.equal(legacyBatch[0].content, 'local fixture')
  assert.deepEqual(legacyBatch.slice(1), Array.from({ length: 4 }, () => ({ code: 'FILE_UNAVAILABLE' })))
  const rootListing = (await call('list_directory', {})).structuredContent
  assert.deepEqual(rootListing.entries.map(entry => entry.name), ['notes', 'sample.txt'])
  assert.equal(rootListing.truncated, false)
  const nested = (await call('read_files', { paths: ['notes/nested.txt', 'linked-notes/nested.txt'] })).structuredContent
  assert.equal(nested.files[0].content, 'first\nlocal fixture in notes\n')
  assert.equal(nested.files[1].code, 'FILE_UNAVAILABLE')
  const binary = Buffer.from('fixture binary\0data')
  await writeFile(join(workspace, 'notes', 'binary.dat'), binary)
  await writeFile(join(workspace, 'notes', 'invalid.dat'), Buffer.from([0xc3, 0x28]))
  assert.equal((await call('read_file', { path: 'notes/binary.dat', offset: 0, limit: 7 }))
    .structuredContent.code, 'INVALID_TEXT_ENCODING')
  assert.deepEqual((await call('read_files', { paths: ['notes/binary.dat', 'notes/invalid.dat'] }))
    .structuredContent.files, [{ code: 'INVALID_TEXT_ENCODING' }, { code: 'INVALID_TEXT_ENCODING' }])
  const largeBatchContent = 'x'.repeat(80 * 1024)
  await writeFile(join(workspace, 'notes', 'batch-large.txt'), largeBatchContent)
  await writeFile(join(workspace, 'notes', 'batch-escaped.txt'), '\t'.repeat(28 * 1024))
  const boundedBatch = (await call('read_files', { paths: [
    'notes/batch-large.txt', 'notes/batch-escaped.txt', 'notes/invalid.dat', 'sample.txt', 'notes/credentials.txt',
  ] })).structuredContent
  assert.equal(boundedBatch.files?.[0].sha256, createHash('sha256').update(largeBatchContent).digest('hex'))
  assert.ok(boundedBatch.files[0].content === largeBatchContent)
  assert.deepEqual(boundedBatch.files[1], { code: 'LIMIT_EXCEEDED' })
  assert.deepEqual(boundedBatch.files[2], { code: 'INVALID_TEXT_ENCODING' })
  assert.equal(boundedBatch.files[3].content, 'local fixture')
  assert.deepEqual(boundedBatch.files[4], { code: 'FILE_UNAVAILABLE' })
  assert.ok(Buffer.byteLength(JSON.stringify(boundedBatch)) <= 128 * 1024)
  assert.deepEqual((await call('search_files', { path: 'notes', query: 'fixture binary' }))
    .structuredContent.entries, [])
  assert.equal((await call('edit_file', {
    path: 'notes/binary.dat', expected_sha256: createHash('sha256').update(binary).digest('hex'),
    old_text: 'fixture', new_text: 'changed', preview: true,
  })).structuredContent.code, 'INVALID_TEXT_ENCODING')
  assert.equal((await call('write_file', { path: 'binary-new.dat', content: 'fixture\0data' }))
    .structuredContent.code, 'INVALID_TEXT_ENCODING')
  await assert.rejects(readFile(join(workspace, 'binary-new.dat')), { code: 'ENOENT' })
  assert.equal((await call('read_file', { path: 'notes/nested.txt', start_line: 2, end_line: 2 })).content[0].text,
    'local fixture in notes')
  const classicText = 'First record\rClassic second\rThird record\r'
  await writeFile(join(workspace, 'notes', 'classic.txt'), classicText)
  assert.equal((await call('read_file', { path: 'notes/classic.txt', start_line: 2, end_line: 3 })).content[0].text,
    'Classic second\rThird record')
  assert.deepEqual((await call('search_files', { path: 'notes/classic.txt', query: 'Classic second' }))
    .structuredContent.entries, [{ path: 'notes/classic.txt', line: 2, text: 'Classic second' }])
  const classicPreview = await call('edit_file', {
    path: 'notes/classic.txt', expected_sha256: createHash('sha256').update(classicText).digest('hex'),
    old_text: 'Classic second', new_text: 'Revised\nExtra\r\nLast', preview: true,
  })
  const classicUpdated = 'First record\rRevised\rExtra\rLast\rThird record\r'
  assert.equal(classicPreview.content[0].text, classicUpdated)
  assert.equal(classicPreview.structuredContent.sha256, createHash('sha256').update(classicUpdated).digest('hex'))
  assert.equal(await readFile(join(workspace, 'notes', 'classic.txt'), 'utf8'), classicText)
  const reportName = 'Báo cáo 2026.txt'
  await writeFile(join(workspace, 'notes', reportName), 'fixture budget')
  assert.equal((await call('read_file', { path: 'notes/' + reportName })).content[0].text, 'fixture budget')
  const visibleNotes = await call('list_directory', { path: 'notes' })
  assert.ok(visibleNotes.structuredContent.entries.some(entry => entry.name.normalize('NFC') === reportName))
  const searchUnicode = await call('search_files', { path: 'notes', query: 'fixture budget' })
  assert.equal(searchUnicode.structuredContent.entries[0].path.normalize('NFC'), 'notes/' + reportName)
  const createdUnicode = await call('write_file', { path: 'Bản sao.txt', content: 'fixture copy' })
  assert.equal(createdUnicode.isError, undefined)
  assert.equal(await readFile(join(workspace, 'Bản sao.txt'), 'utf8'), 'fixture copy')
  const equivalent = 'Bản mới.txt'
  const aliasBatch = await call('write_files', { files: [
    { path: equivalent, content: 'first' }, { path: equivalent.normalize('NFD'), content: 'second' },
  ] })
  assert.equal(aliasBatch.structuredContent.code, 'INVALID_BATCH')
  await assert.rejects(readFile(join(workspace, equivalent)), { code: 'ENOENT' })
  await writeFile(join(workspace, 'notes', 'unsafe\nname.txt'), 'fixture budget')
  assert.equal((await call('read_file', { path: 'notes/unsafe\nname.txt' })).isError, true)
  const unsafeNames = await call('list_directory', { path: 'notes' })
  assert.equal(unsafeNames.structuredContent.entries.some(entry => entry.name.includes('unsafe')), false)
  const utf16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from('Alpha\r\nBravo', 'utf16le')])
  await writeFile(join(workspace, 'notes', 'wide.txt'), utf16)
  const expectedWideHash = createHash('sha256').update(utf16).digest('hex')
  const wide = await call('read_file', { path: 'notes/wide.txt' })
  assert.equal(wide.content[0].text, 'Alpha\r\nBravo')
  assert.deepEqual(wide.structuredContent, { sha256: expectedWideHash, size: utf16.length, encoding: 'utf-16le', bom: true })
  assert.equal((await call('read_file', { path: 'notes/wide.txt', start_line: 2 })).content[0].text, 'Bravo')
  const rawRange = await call('read_file', { path: 'notes/wide.txt', offset: 2, limit: 10 })
  assert.equal(rawRange.content[0].text, 'Alpha')
  assert.equal(rawRange.structuredContent.sha256, expectedWideHash)
  const split = await call('read_file', { path: 'notes/wide.txt', offset: 3, limit: 1 })
  assert.equal(split.structuredContent.code, 'INVALID_RANGE')
  const utf16be = Buffer.concat([Buffer.from([0xfe, 0xff]), Buffer.from('Alpha\r\nBravo', 'utf16le').swap16()])
  await writeFile(join(workspace, 'notes', 'big-endian.txt'), utf16be)
  const wideBatch = (await call('read_files', { paths: ['notes/wide.txt', 'notes/big-endian.txt'] }))
    .structuredContent.files
  assert.deepEqual(wideBatch.map(file => file.encoding), ['utf-16le', 'utf-16be'])
  assert.deepEqual(wideBatch.map(file => file.content), ['Alpha\r\nBravo', 'Alpha\r\nBravo'])
  const wideEdit = await call('edit_file', {
    path: 'notes/big-endian.txt', expected_sha256: wideBatch[1].sha256,
    old_text: 'Bravo', new_text: 'Charlie\nDelta\r\nEcho', preview: true,
  })
  assert.equal(wideEdit.content[0].text, 'Alpha\r\nCharlie\r\nDelta\r\nEcho')
  const previewBytes = Buffer.concat([
    Buffer.from([0xfe, 0xff]), Buffer.from('Alpha\r\nCharlie\r\nDelta\r\nEcho', 'utf16le').swap16(),
  ])
  assert.deepEqual(wideEdit.structuredContent, {
    sha256: createHash('sha256').update(previewBytes).digest('hex'),
    size: previewBytes.length, encoding: 'utf-16be', bom: true,
  })
  assert.deepEqual(await readFile(join(workspace, 'notes', 'big-endian.txt')), utf16be)
  const committedWide = await call('edit_file', {
    path: 'notes/big-endian.txt', expected_sha256: wideBatch[1].sha256,
    old_text: 'Bravo', new_text: 'Charlie\nDelta\r\nEcho',
  })
  assert.deepEqual(committedWide.structuredContent, wideEdit.structuredContent)
  assert.deepEqual(await readFile(join(workspace, 'notes', 'big-endian.txt')), previewBytes)
  const copy = await call('write_file', {
    path: 'wide-copy.txt', content: wideEdit.content[0].text,
    encoding: wideEdit.structuredContent.encoding, bom: wideEdit.structuredContent.bom,
  })
  assert.deepEqual(copy.structuredContent, wideEdit.structuredContent)
  assert.deepEqual(await readFile(join(workspace, 'wide-copy.txt')), previewBytes)
  assert.equal((await call('write_file', {
    path: 'wide-copy.txt', content: 'another edit', encoding: 'utf-16be',
  })).structuredContent.code, 'VERSION_CONFLICT')
  assert.deepEqual(await readFile(join(workspace, 'wide-copy.txt')), previewBytes)
  assert.equal((await call('write_file', {
    path: 'unmarked.txt', content: 'ambiguous', encoding: 'utf-16le', bom: false,
  })).structuredContent.code, 'INVALID_TEXT_ENCODING')
  const leadingMarker = '\ufeffliteral text'
  const ambiguousWrite = await call('write_file', { path: 'ambiguous-bom.txt', content: leadingMarker })
  assert.equal(ambiguousWrite.structuredContent.code, 'INVALID_TEXT_ENCODING')
  await assert.rejects(readFile(join(workspace, 'ambiguous-bom.txt')), { code: 'ENOENT' })
  const ambiguousBatch = await call('write_files', { files: [
    { path: 'bom-batch-first.txt', content: 'ordinary text' }, { path: 'bom-batch-second.txt', content: leadingMarker },
  ] })
  assert.equal(ambiguousBatch.structuredContent.code, 'INVALID_BATCH')
  await assert.rejects(readFile(join(workspace, 'bom-batch-first.txt')), { code: 'ENOENT' })
  const marked = await call('write_file', { path: 'literal-bom.txt', content: leadingMarker, bom: true })
  const markedBytes = Buffer.from('\ufeff' + leadingMarker)
  assert.equal(marked.structuredContent.sha256, createHash('sha256').update(markedBytes).digest('hex'))
  assert.deepEqual(await readFile(join(workspace, 'literal-bom.txt')), markedBytes)
  assert.equal((await call('read_file', { path: 'literal-bom.txt' })).content[0].text, leadingMarker)
  const ambiguousPreview = await call('edit_file', {
    path: 'sample.txt', old_text: 'local', new_text: '\ufefflocal', preview: true,
    expected_sha256: createHash('sha256').update('local fixture').digest('hex'),
  })
  assert.equal(ambiguousPreview.structuredContent.code, 'INVALID_TEXT_ENCODING')
  assert.equal(await readFile(join(workspace, 'sample.txt'), 'utf8'), 'local fixture')
  const tooWide = { path: 'too-wide.txt', content: 'x'.repeat(128 * 1024), encoding: 'utf-16le' }
  assert.equal((await call('write_files', { files: [
    { path: 'wide-preflight.txt', content: 'never written' }, tooWide,
  ] })).structuredContent.code, 'INVALID_BATCH')
  await assert.rejects(readFile(join(workspace, 'wide-preflight.txt')), { code: 'ENOENT' })
  const wideSearch = await call('search_files', { path: 'notes', query: 'Bravo' })
  assert.deepEqual(wideSearch.structuredContent.entries.map(entry => entry.path), ['notes/wide.txt'])
  const editedWideSearch = await call('search_files', { path: 'notes', query: 'Charlie' })
  assert.deepEqual(editedWideSearch.structuredContent.entries.map(entry => entry.path), ['notes/big-endian.txt'])
  const mixedEndings = 'first\r\nsecond\nthird'
  await writeFile(join(workspace, 'notes', 'mixed.txt'), mixedEndings)
  const mixedEdit = await call('edit_file', {
    path: 'notes/mixed.txt', expected_sha256: createHash('sha256').update(mixedEndings).digest('hex'),
    old_text: 'second', new_text: 'next\nlast', preview: true,
  })
  assert.equal(mixedEdit.content[0].text, 'first\r\nnext\nlast\nthird')

  assert.equal((await call('get_file_info', { path: 'notes' })).structuredContent.type, 'directory')
  const rootInfo = await call('get_file_info', { path: '.' })
  const rootStat = await stat(workspace)
  assert.deepEqual(rootInfo.structuredContent, {
    name: '.', type: 'directory', size: 0,
    modified: Math.floor(rootStat.mtimeMs / 1000), created: Math.floor(rootStat.birthtimeMs / 1000),
  })
  assert.equal((await call('get_file_info', { path: '..' })).structuredContent.code, 'FILE_UNAVAILABLE')
  assert.equal((await call('get_file_info', { path: '.', include_sha256: true })).structuredContent.code,
    'FILE_UNAVAILABLE')
  const plainInfo = (await call('get_file_info', { path: 'notes/binary.dat' })).structuredContent
  const binaryStat = await stat(join(workspace, 'notes', 'binary.dat'))
  assert.equal(plainInfo.created, Math.floor(binaryStat.birthtimeMs / 1000))
  assert.equal(plainInfo.sha256, undefined)
  assert.equal(plainInfo.size, binary.length)
  const binaryInfo = await call('get_file_info', { path: 'notes/binary.dat', include_sha256: true })
  assert.deepEqual(binaryInfo.structuredContent, {
    ...plainInfo, sha256: createHash('sha256').update(binary).digest('hex'),
  })
  const oversizedFile = Buffer.alloc(256 * 1024 + 1)
  await writeFile(join(workspace, 'notes', 'large.dat'), oversizedFile)
  assert.equal((await call('get_file_info', { path: 'notes/large.dat' })).structuredContent.size, oversizedFile.length)
  assert.equal((await call('get_file_info', { path: 'notes/large.dat', include_sha256: true }))
    .structuredContent.code, 'LIMIT_EXCEEDED')
  await writeFile(join(workspace, 'notes', 'large.pem'), oversizedFile)
  await symlink('large.dat', join(workspace, 'notes', 'large-alias.dat'))
  assert.deepEqual((await call('read_file', { path: 'notes/large.dat', offset: 0, limit: 8 })).structuredContent,
    { code: 'LIMIT_EXCEEDED' })
  const oversizedBatch = await call('read_files', { paths: [
    'notes/large.dat', 'notes/large.pem', 'notes/large-alias.dat', 'sample.txt',
  ] })
  assert.deepEqual(oversizedBatch.structuredContent.files.slice(0, 3), [
    { code: 'LIMIT_EXCEEDED' }, { code: 'FILE_UNAVAILABLE' }, { code: 'FILE_UNAVAILABLE' },
  ])
  assert.equal(oversizedBatch.structuredContent.files[3].content, 'local fixture')
  assert.deepEqual((await call('search_files', { path: 'notes/large.dat', query: 'search fixture' })).structuredContent,
    { code: 'LIMIT_EXCEEDED' })
  const profile = 'profile-fixture'
  await mkdir(join(workspace, profile))
  const protectedStores = ['Login Data', 'Cookies-wal', 'Ｌｏｇｉｎ Ｄａｔａ-shm', 'key4.db', 'logins.json',
    'cookies.sqlite-journal', 'sessionstore.jsonlz4', 'Session_1234567890']
  for (const name of protectedStores) {
    const path = `${profile}/${name}`
    await writeFile(join(workspace, path), 'synthetic store marker')
    assert.deepEqual((await call('read_file', { path })).structuredContent, { code: 'FILE_UNAVAILABLE' })
    assert.deepEqual((await call('get_file_info', { path })).structuredContent, { code: 'FILE_UNAVAILABLE' })
    assert.deepEqual((await call('search_files', { path, query: 'synthetic store marker' })).structuredContent,
      { code: 'FILE_UNAVAILABLE' })
  }
  await writeFile(join(workspace, profile, 'Cookies Guide.txt'), 'synthetic store marker')
  assert.deepEqual((await call('list_directory', { path: profile })).structuredContent.entries.map(entry => entry.name),
    ['Cookies Guide.txt'])
  assert.deepEqual((await call('search_files', { path: profile, query: 'synthetic store marker' })).structuredContent, {
    entries: [{ path: `${profile}/Cookies Guide.txt`, line: 1, text: 'synthetic store marker' }],
    next_offset: null, truncated: false,
  })
  assert.equal((await call('write_file', { path: 'Login Data', content: 'denied fixture' })).structuredContent.code,
    'FILE_UNAVAILABLE')
  await assert.rejects(stat(join(workspace, 'Login Data')), { code: 'ENOENT' })
  await writeFile(join(workspace, profile, 'large.txt'), 'x'.repeat(256 * 1024 + 1))
  const boundedSearch = (await call('search_files', { path: profile, query: 'synthetic store marker' })).structuredContent
  assert.deepEqual(boundedSearch, {
    entries: [{ path: `${profile}/Cookies Guide.txt`, line: 1, text: 'synthetic store marker' }],
    next_offset: null, truncated: true,
  })
  for (const path of ['notes', 'link.txt', 'hardlink.txt', 'notes/credentials.txt', 'notes/pipe.txt']) {
    assert.equal((await call('get_file_info', { path, include_sha256: true })).structuredContent.code,
      'FILE_UNAVAILABLE')
  }
  assert.equal((await call('get_file_info', { path: 'notes/credentials.txt' })).isError, true)
  assert.equal((await call('read_file', { path: 'notes/pipe.txt' })).structuredContent.code, 'FILE_UNAVAILABLE')
  assert.equal((await call('get_file_info', { path: 'notes/pipe.txt' })).structuredContent.code, 'FILE_UNAVAILABLE')
  assert.equal((await call('write_file', { path: 'notes/pipe.txt', content: 'denied' })).isError, true)
  const names = (await call('list_directory', { path: 'notes' })).structuredContent.entries.map(entry => entry.name)
  assert.equal(names.includes('pipe.txt') || names.includes('credentials.txt'), false)
  assert.deepEqual((await call('search_files', { query: 'local fixture' })).structuredContent.entries
    .map(entry => entry.path), ['notes/nested.txt', 'sample.txt'])
  await mkdir(join(workspace, 'search-fixture', 'z-large'), { recursive: true })
  await writeFile(join(workspace, 'search-fixture', 'a-matches.txt'), 'page match one\npage match two\n')
  for (let start = 0; start < 1024; start += 32) {
    await Promise.all(Array.from({ length: 32 }, (_, index) => {
      const entry = start + index
      const name = join(workspace, 'search-fixture', 'z-large', String(entry).padStart(4, '0'))
      return entry < 8 ? writeFile(name, 'page match in the bounded listing') : mkdir(name)
    }))
  }
  const largeListing = { path: 'search-fixture/z-large', limit: 2 }
  const firstListing = (await call('list_directory', largeListing)).structuredContent
  assert.equal(firstListing.truncated, true)
  assert.equal(firstListing.next_offset, 2)
  assert.equal(firstListing.entries.length, 2)
  assert.ok(firstListing.entries.every(entry => entry.type === 'file' && /^\d+$/.test(entry.name)))
  const nextListing = (await call('list_directory', { ...largeListing, offset: firstListing.next_offset })).structuredContent
  assert.equal(nextListing.truncated, true)
  assert.equal(nextListing.next_offset, 4)
  assert.equal(nextListing.entries.length, 2)
  assert.ok(firstListing.entries[1].name < nextListing.entries[0].name)
  const lastListing = (await call('list_directory', { ...largeListing, offset: 1000, limit: 100 })).structuredContent
  assert.equal(lastListing.truncated, true)
  assert.equal(lastListing.next_offset, null)
  const searchPage = { query: 'page match', path: 'search-fixture', limit: 1 }
  const firstPage = (await call('search_files', searchPage)).structuredContent
  assert.deepEqual(firstPage, {
    entries: [{ path: 'search-fixture/a-matches.txt', line: 1, text: 'page match one' }],
    next_offset: 1, truncated: false,
  })
  const secondPage = (await call('search_files', { ...searchPage, offset: firstPage.next_offset })).structuredContent
  assert.deepEqual(secondPage, {
    entries: [{ path: 'search-fixture/a-matches.txt', line: 2, text: 'page match two' }],
    next_offset: 2, truncated: true,
  })
  const thirdPage = (await call('search_files', { ...searchPage, offset: secondPage.next_offset })).structuredContent
  assert.equal(thirdPage.truncated, true)
  assert.equal(thirdPage.next_offset, 3)
  assert.match(thirdPage.entries[0].path, /^search-fixture\/z-large\/000[0-7]$/)
  for (const [base, segments] of [
    ['depth-fixture', Array(20).fill('a')],
    ['length-fixture', Array(5).fill('a'.repeat(110))],
  ]) {
    const excluded = join(workspace, base, ...segments)
    await mkdir(excluded, { recursive: true })
    await writeFile(join(excluded, 'excluded.txt'), 'reachable match must stay hidden')
    await writeFile(join(workspace, base, 'z-match.txt'), 'reachable match')
    assert.deepEqual((await call('search_files', { path: base, query: 'reachable match' })).structuredContent, {
      entries: [{ path: `${base}/z-match.txt`, line: 1, text: 'reachable match' }],
      next_offset: null, truncated: true,
    })
  }
  const { client } = await connectHarness({ url: service.mcpUrl, authorization: 'Bearer ' + tokens.access_token })
  try {
    assert.equal(client.getInstructions(), initialized.instructions)
    const modernInvalidWrite = await client.callTool({ name: 'write_files', arguments: invalidWriteArgs })
    assert.equal(modernInvalidWrite.isError, true)
    assert.equal(JSON.stringify(modernInvalidWrite).includes(redactionMarker), false)
    await assert.rejects(readFile(join(workspace, 'ignored.txt')), { code: 'ENOENT' })
    assert.equal((await client.callTool({ name: 'read_file', arguments: { path: 'sample.txt' } })).content[0].text,
      'local fixture')
  } finally {
    await client.close()
  }
  for (const path of ['link.txt', 'hardlink.txt', '.env', '../outside.txt', external]) {
    assert.equal((await call('read_file', { path })).isError, true)
  }
  assert.equal((await call('write_file', { path: 'new.txt', content: 'new fixture' })).isError, undefined)
  assert.equal(await readFile(join(workspace, 'new.txt'), 'utf8'), 'new fixture')
  const race = await Promise.all(['first', 'second'].map(content =>
    call('write_file', { path: 'race.txt', content })))
  assert.equal(race.filter(result => !result.isError).length, 1)
  assert.equal(race.filter(result => result.structuredContent.code === 'VERSION_CONFLICT').length, 1)
  const winningBytes = await readFile(join(workspace, 'race.txt'))
  assert.equal(winningBytes.toString(), race[0].isError ? 'second' : 'first')
  assert.equal(race.find(result => !result.isError).structuredContent.sha256,
    createHash('sha256').update(winningBytes).digest('hex'))
  assert.equal((await readdir(state)).some(name => name.startsWith('.chatlocal-')), false)
  assert.equal((await call('write_file', { path: 'sample.txt', content: 'overwrite' })).structuredContent.code,
    'VERSION_CONFLICT')
  const expected_sha256 = createHash('sha256').update('local fixture').digest('hex')
  const edit = { path: 'sample.txt', expected_sha256, old_text: 'fixture', new_text: 'edit' }
  assert.equal((await call('edit_file', { ...edit, preview: true })).content[0].text, 'local edit')
  assert.equal((await call('edit_file', { ...edit, old_text: 'absent', preview: true })).structuredContent.code,
    'EDIT_NOT_UNIQUE')
  assert.equal((await call('edit_file', edit)).isError, undefined)
  assert.equal(await readFile(join(workspace, 'sample.txt'), 'utf8'), 'local edit')
  assert.equal((await call('write_file', {
    path: 'sample.txt', content: 'replaced', expected_sha256: createHash('sha256').update('local edit').digest('hex'),
  })).isError, undefined)
  assert.equal(await readFile(join(workspace, 'sample.txt'), 'utf8'), 'replaced')
  await writeFile(join(workspace, 'sample.txt'), 'changed by owner')
  assert.equal((await call('edit_file', { ...edit, preview: true })).structuredContent.code, 'VERSION_CONFLICT')
  assert.equal((await call('write_file', {
    path: 'sample.txt', content: 'replaced', expected_sha256,
  })).structuredContent.code, 'VERSION_CONFLICT')
  assert.equal(await readFile(join(workspace, 'sample.txt'), 'utf8'), 'changed by owner')
  const nonTextUpdate = Buffer.from([0x00, 0xff, 0x01, 0xfe])
  await writeFile(join(workspace, 'sample.txt'), nonTextUpdate)
  for (const preview of [true, false]) {
    assert.equal((await call('edit_file', { ...edit, preview })).structuredContent.code, 'VERSION_CONFLICT')
  }
  assert.equal((await call('edit_file', {
    ...edit, expected_sha256: createHash('sha256').update(nonTextUpdate).digest('hex'), preview: true,
  })).structuredContent.code, 'INVALID_TEXT_ENCODING')
  assert.deepEqual(await readFile(join(workspace, 'sample.txt')), nonTextUpdate)
  await writeFile(join(workspace, 'sample.txt'), 'local fixture')
  assert.equal((await call('write_files', { files: [
    { path: 'must-not-create.txt', content: 'no side effects' }, { path: '.env', content: 'denied' },
  ] })).structuredContent.code, 'INVALID_BATCH')
  await assert.rejects(readFile(join(workspace, 'must-not-create.txt')), { code: 'ENOENT' })
  const batch = (await call('write_files', { files: [
    { path: 'batch.txt', content: 'created' }, { path: 'sample.txt', content: 'conflict' },
  ] })).structuredContent.files
  assert.ok(batch[0].sha256)
  assert.equal(batch[1].code, 'VERSION_CONFLICT')
  assert.equal(await readFile(join(workspace, 'batch.txt'), 'utf8'), 'created')
  const batchDeadline = new AbortController()
  const originalTimeout = AbortSignal.timeout
  const timeoutMock = t.mock.method(AbortSignal, 'timeout', delay =>
    delay === 8000 ? batchDeadline.signal : originalTimeout(delay))
  const originalSpawn = spawn
  const spawnMock = t.mock.method(childProcess, 'spawn', (command, args, options) => {
    if (args[0] === 'create' && args[7] === 'deadline-current.txt') {
      queueMicrotask(() => batchDeadline.abort(new DOMException('Fixture deadline', 'TimeoutError')))
    }
    return originalSpawn(command, args, options)
  })
  syncBuiltinESMExports()
  try {
    const timedBatch = (await call('write_files', { files: [
      { path: 'deadline-first.txt', content: 'already published' },
      { path: 'deadline-current.txt', content: 'deadline during this write' },
      { path: 'deadline-last.txt', content: 'must not run' },
    ] })).structuredContent
    assert.ok(timedBatch.files?.[0].sha256, JSON.stringify(timedBatch))
    assert.deepEqual(timedBatch.files.slice(1), [{ code: 'OPERATION_TIMEOUT' }, { code: 'NOT_ATTEMPTED' }])
    assert.equal(await readFile(join(workspace, 'deadline-first.txt'), 'utf8'), 'already published')
    await assert.rejects(readFile(join(workspace, 'deadline-current.txt')), { code: 'ENOENT' })
    await assert.rejects(readFile(join(workspace, 'deadline-last.txt')), { code: 'ENOENT' })
  } finally {
    timeoutMock.mock.restore()
    spawnMock.mock.restore()
    syncBuiltinESMExports()
  }
  assert.equal((await call('list_directory', { limit: 1 })).structuredContent.next_offset, 1)
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  assert.equal((await call('write_file', { path: 'review.txt', content: 'denied' })).structuredContent.code,
    'POLICY_DENIED')
  const history = () => control(socket, '/activity', {
    headers: { authorization: service.controlAuthorization },
  })
  assert.equal((await fetch(new URL('/activity', service.mcpUrl))).status, 404)
  assert.equal((await control(socket, '/activity')).status, 401)
  const diagnostics = () => control(socket, '/diagnostics', {
    headers: { authorization: service.controlAuthorization },
  })
  assert.equal((await fetch(new URL('/diagnostics', service.mcpUrl))).status, 404)
  assert.equal((await control(socket, '/diagnostics')).status, 401)
  const preview = await diagnostics()
  assert.equal(preview.status, 200)
  assert.deepEqual(preview.headers['cache-control'], 'no-store')
  const report = JSON.parse(preview.body)
  assert.deepEqual(report.service, {
    listener: 'loopback', mode: 'review', workspaceSelected: true, filePublicationEnabled: false, publicFetchEnabled: false,
  })
  assert.deepEqual(report.oauth, { configured: true, activeGrants: 1 })
  assert.equal(report.activity.available, true)
  assert.ok(report.activity.events > 0)
  for (const privateValue of [
    tokens.access_token, tokens.refresh_token, pairing.code, service.controlAuthorization,
    service.mcpUrl.href, redirect, workspace, 'fixture-client', 'sample.txt', 'local fixture',
  ]) {
    assert.equal(preview.body.includes(privateValue), false)
  }
  const beforeRestart = await history()
  assert.equal(beforeRestart.status, 200)
  const events = JSON.parse(beforeRestart.body).events
  assert.ok(events.some(event => event.operation === 'read_file' && event.outcome === 'success' && event.clientId === 'fixture-client'))
  assert.ok(events.some(event => event.operation === 'write_file' && event.outcome === 'denied'))
  assert.ok(events.some(event => event.operation === 'pairing_approve' && event.outcome === 'success' && event.clientId === 'fixture-client'))
  for (const secret of [tokens.access_token, tokens.refresh_token, pairing.code, 'sample.txt', workspace, 'local fixture', redactionMarker]) {
    assert.equal(beforeRestart.body.includes(secret), false)
  }
  const port = Number(service.mcpUrl.port)
  await service.close()
  service = await startSyntheticLocalAlpha(state, { ...config, port })
  assert.deepEqual(JSON.parse((await history()).body).events, events)
  assert.equal((await post('/activity/clear', {})).status, 204)
  assert.deepEqual(JSON.parse((await history()).body).events, [])
  const bearer = { authorization: 'Bearer ' + tokens.access_token }
  assert.equal((await fetch(service.mcpUrl, { headers: bearer })).status, 403)
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  assert.equal((await call('read_file', { path: 'sample.txt' })).content[0].text, 'local fixture')
  const originalProject = (await call('get_current_project', {})).structuredContent
  assert.ok(originalProject.workspaceId)
  assert.equal(JSON.stringify(originalProject).includes(workspace), false)
  const searchFolder = join(workspace, 'cancel-search')
  await mkdir(searchFolder)
  for (let index = 0; index < 128; index++) {
    await writeFile(join(searchFolder, index + '.txt'), 'synthetic search fixture')
  }
  const cancelActiveSearch = async (authorization, cancel) => {
    const nativeHelperActive = () => process.getActiveResourcesInfo().includes('ProcessWrap')
    const interrupted = call('search_files', { path: 'cancel-search', query: 'missing value' }, authorization).then(
      () => 'search completed', error => error.cause?.code ?? error.code,
    )
    const startDeadline = performance.now() + 1000
    while (!nativeHelperActive() && performance.now() < startDeadline) await delay(1)
    assert.equal(nativeHelperActive(), true)
    assert.equal((await cancel()).status, 204)
    assert.match(await interrupted, /^(UND_ERR_SOCKET|ECONNRESET)$/)
    const stopDeadline = performance.now() + 1000
    while (nativeHelperActive() && performance.now() < stopDeadline) await delay(1)
    assert.equal(nativeHelperActive(), false)
  }
  await cancelActiveSearch(bearer.authorization, () => post('/mode', { mode: 'off' }))
  assert.deepEqual(JSON.parse((await history()).body).events.filter(event => event.operation === 'search_files')
    .map(({ outcome }) => outcome), ['failed'])
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  const nextWorkspace = join(directory, 'next workspace')
  await mkdir(nextWorkspace)
  await writeFile(join(nextWorkspace, 'sample.txt'), 'second workspace')
  assert.equal((await post('/workspace', { path: state })).status, 409)
  assert.equal((await post('/workspace', { path: hiddenWorkspace })).status, 409)
  assert.equal((await post('/workspace', { path: hiddenAlias })).status, 409)
  assert.equal((await post('/workspace', { path: credentialWorkspace })).status, 409)
  assert.equal((await post('/workspace', { path: unicodeLibraryWorkspace })).status, 409)
  assert.equal((await call('read_file', { path: 'sample.txt' })).content[0].text, 'local fixture')
  const switching = await startIncompleteUpload(service.mcpUrl, bearer)
  try {
    await delay(50)
    assert.equal((await post('/workspace', { path: nextWorkspace })).status, 204)
    assert.equal(await Promise.race([
      switching.canceled, delay(600, 'still connected', { ref: false }),
    ]), 'ECONNRESET')
  } finally {
    switching.queued.destroy()
  }
  const paused = await fetch(service.mcpUrl, { headers: bearer })
  assert.equal((await paused.json()).error, 'REMOTE_PAUSED')
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  const outOfScope = await fetch(service.mcpUrl, { headers: bearer })
  assert.equal(outOfScope.status, 403)
  assert.equal((await outOfScope.json()).error, 'WORKSPACE_NOT_APPROVED')
  assert.equal((await post('/workspace', { path: workspace })).status, 204)
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  assert.deepEqual((await call('get_current_project', {})).structuredContent, originalProject)
  const workspaceApprovalStart = await browser('/auth?' + params)
  assert.equal(workspaceApprovalStart.status, 303)
  const workspaceApprovalPath = workspaceApprovalStart.headers.get('location')
  const workspaceApproval = await (await browser(workspaceApprovalPath)).json()
  const moved = join(directory, 'moved-workspace')
  await rename(workspace, moved)
  assert.deepEqual((await call('get_current_project', {})).structuredContent, { code: 'FILE_UNAVAILABLE' })
  await mkdir(workspace)
  await writeFile(join(workspace, 'sample.txt'), 'replacement root')
  assert.deepEqual((await call('get_current_project', {})).structuredContent, { code: 'FILE_UNAVAILABLE' })
  assert.equal((await call('read_file', { path: 'sample.txt' })).structuredContent.code, 'FILE_UNAVAILABLE')
  assert.equal((await call('list_directory', {})).structuredContent.code, 'FILE_UNAVAILABLE')
  assert.equal((await call('get_file_info', { path: '.' })).structuredContent.code, 'FILE_UNAVAILABLE')
  await rm(workspace, { recursive: true, force: true })
  await symlink(moved, workspace)
  assert.deepEqual((await call('get_current_project', {})).structuredContent, { code: 'FILE_UNAVAILABLE' })
  assert.equal((await call('read_file', { path: 'sample.txt' })).structuredContent.code, 'FILE_UNAVAILABLE')
  const rejectedApproval = await post('/approve', { id: workspaceApproval.id, code: workspaceApproval.code })
  assert.equal(rejectedApproval.status, 409)
  assert.deepEqual(JSON.parse(rejectedApproval.body), { error: 'WORKSPACE_UNAVAILABLE' })
  assert.equal((await browser(workspaceApprovalPath, continuation)).status, 410)
  const pausedForUnavailableWorkspace = await fetch(service.mcpUrl, { headers: bearer })
  assert.equal(pausedForUnavailableWorkspace.status, 403)
  assert.deepEqual(await pausedForUnavailableWorkspace.json(), { error: 'REMOTE_PAUSED' })
  await rm(workspace)
  await rename(moved, workspace)
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  assert.deepEqual((await call('get_current_project', {})).structuredContent, originalProject)
  const movedState = join(directory, 'moved-state')
  await rename(state, movedState)
  try {
    for (const [tool, args] of [
      ['read_file', { path: 'sample.txt' }],
      ['get_file_info', { path: 'sample.txt', include_sha256: true }],
      ['list_directory', {}],
    ]) {
      assert.equal((await call(tool, args)).structuredContent.code, 'FILE_UNAVAILABLE')
    }
    await mkdir(state, { mode: 0o700 })
    assert.equal((await call('read_file', { path: 'sample.txt' })).structuredContent.code, 'FILE_UNAVAILABLE')
  } finally {
    await rm(state, { recursive: true, force: true })
    await rename(movedState, state)
  }
  await chmod(state, 0o750)
  try {
    assert.equal((await call('read_file', { path: 'sample.txt' })).structuredContent.code, 'FILE_UNAVAILABLE')
  } finally {
    await chmod(state, 0o700)
  }
  assert.equal((await call('read_file', { path: 'sample.txt' })).content[0].text, 'local fixture')
  const nearExpiry = issuedAt + tokens.expires_in * 1000 - 150
  t.mock.timers.setTime(nearExpiry)
  const expiring = await startIncompleteUpload(service.mcpUrl, bearer)
  try {
    await delay(50)
    t.mock.timers.setTime(issuedAt + tokens.expires_in * 1000)
    assert.equal(await Promise.race([
      expiring.canceled, delay(600, 'still connected', { ref: false }),
    ]), 'ECONNRESET')
    assert.equal((await fetch(service.mcpUrl, { headers: bearer })).status, 401)
  } finally {
    expiring.queued.destroy()
  }

  for (const requestedResource of [null, 'https://example.invalid/other-mcp']) {
    const rejected = await token('refresh_token', { refresh_token: tokens.refresh_token }, requestedResource)
    assert.equal(rejected.status, 400)
    const error = await rejected.json()
    assert.equal(error.error, 'invalid_target')
    assert.equal('access_token' in error, false)
  }
  const waitingStart = await browser('/auth?' + params)
  assert.equal(waitingStart.status, 303)
  const waitingPath = waitingStart.headers.get('location')
  const waitingPairing = await (await browser(waitingPath)).json()
  assert.equal((await post('/approve', { id: waitingPairing.id, code: waitingPairing.code })).status, 204)
  assert.equal((await post('/mode', { mode: 'off' })).status, 204)
  const canceledPairing = await browser(waitingPath, continuation)
  assert.equal(canceledPairing.status, 410)
  assert.equal(canceledPairing.headers.get('location'), null)
  const renewed = await token('refresh_token', { refresh_token: tokens.refresh_token })
  assert.equal(renewed.status, 200)
  const refreshed = await renewed.json()
  const renewedBearer = { authorization: 'Bearer ' + refreshed.access_token }
  const renewedWhileOff = await fetch(service.mcpUrl, { headers: renewedBearer })
  assert.equal(renewedWhileOff.status, 403)
  assert.deepEqual(await renewedWhileOff.json(), { error: 'REMOTE_PAUSED' })
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  assert.equal((await fetch(service.mcpUrl, { headers: renewedBearer })).status, 405)
  const finishingStart = await browser('/auth?' + params)
  const finishingPath = finishingStart.headers.get('location')
  const finishingPairing = await (await browser(finishingPath)).json()
  assert.equal((await post('/approve', { id: finishingPairing.id, code: finishingPairing.code })).status, 204)
  const existingGrants = async () => JSON.parse((await control(socket, '/grants', {
    headers: { authorization: service.controlAuthorization },
  })).body)
  const grantsBefore = await existingGrants()
  const resultSaved = Promise.withResolvers()
  const releaseResult = Promise.withResolvers()
  const interactionResult = Provider.prototype.interactionResult
  const holdConsent = t.mock.method(Provider.prototype, 'interactionResult', async function (req, res, result, options) {
    const next = await interactionResult.call(this, req, res, result, options)
    if (result.chatlocal) {
      resultSaved.resolve(next)
      await releaseResult.promise
    }
    return next
  })
  try {
    const finishing = browser(finishingPath, continuation)
    const savedContinuation = await resultSaved.promise
    assert.equal((await post('/mode', { mode: 'off' })).status, 204)
    releaseResult.resolve()
    const canceled = await finishing
    assert.equal(canceled.status, 410)
    assert.equal(canceled.headers.get('location'), null)
    assert.deepEqual(await existingGrants(), grantsBefore)
    const rejectedContinuation = await browser(savedContinuation)
    const callback = rejectedContinuation.headers.get('location')
    assert.ok(!callback || !new URL(callback, service.mcpUrl).searchParams.has('code'))
  } finally {
    releaseResult.resolve()
    holdConsent.mock.restore()
  }
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  const handoffStart = await browser('/auth?' + params)
  const handoffPath = handoffStart.headers.get('location')
  const handoffPairing = await (await browser(handoffPath)).json()
  assert.equal((await post('/approve', { id: handoffPairing.id, code: handoffPairing.code })).status, 204)
  const handedOff = await browser(handoffPath, continuation)
  assert.equal(handedOff.status, 303)
  assert.deepEqual(await existingGrants(), grantsBefore)
  assert.equal((await post('/mode', { mode: 'off' })).status, 204)
  const canceledHandoff = await browser(handedOff.headers.get('location'))
  assert.equal(canceledHandoff.status, 410)
  assert.equal(canceledHandoff.headers.get('location'), null)
  assert.deepEqual(await existingGrants(), grantsBefore)
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  const movedAfterApproval = await browser('/auth?' + params)
  const movedAfterApprovalPath = movedAfterApproval.headers.get('location')
  const movedAfterApprovalPairing = await (await browser(movedAfterApprovalPath)).json()
  assert.equal((await post('/approve', { id: movedAfterApprovalPairing.id, code: movedAfterApprovalPairing.code })).status, 204)
  const approvedBeforeMove = await browser(movedAfterApprovalPath, continuation)
  assert.equal(approvedBeforeMove.status, 303)
  const detachedWorkspace = join(directory, 'detached-after-approval')
  await rename(workspace, detachedWorkspace)
  try {
    const canceledAfterMove = await browser(approvedBeforeMove.headers.get('location'))
    assert.equal(canceledAfterMove.status, 410)
    assert.equal(canceledAfterMove.headers.get('location'), null)
    assert.deepEqual(await existingGrants(), grantsBefore)
  } finally {
    await rename(detachedWorkspace, workspace)
  }
  const abandonedStart = await browser('/auth?' + params)
  const abandonedPath = abandonedStart.headers.get('location')
  const abandonedPairing = await (await browser(abandonedPath)).json()
  assert.equal((await post('/approve', { id: abandonedPairing.id, code: abandonedPairing.code })).status, 204)
  const abandoned = await browser(abandonedPath, continuation)
  assert.equal(abandoned.status, 303)
  assert.deepEqual(await existingGrants(), grantsBefore)
  t.mock.timers.setTime(Date.now() + 180_000)
  const expiredHandoff = await browser(abandoned.headers.get('location'))
  const expiredRedirect = expiredHandoff.headers.get('location')
  assert.ok(!expiredRedirect || !new URL(expiredRedirect, service.mcpUrl).searchParams.has('code'))
  assert.deepEqual(await existingGrants(), grantsBefore)
  const codeStart = await browser('/auth?' + params)
  assert.equal(codeStart.status, 303)
  const codePath = codeStart.headers.get('location')
  const codePairing = await (await browser(codePath)).json()
  assert.equal((await post('/approve', { id: codePairing.id, code: codePairing.code })).status, 204)
  const codeHandoff = await browser(codePath, continuation)
  assert.equal(codeHandoff.status, 303)
  const codeSaved = Promise.withResolvers()
  const releaseCode = Promise.withResolvers()
  const getCode = Object.getOwnPropertyDescriptor(Provider.prototype, 'AuthorizationCode').get
  let saveCode
  const holdCode = t.mock.getter(Provider.prototype, 'AuthorizationCode', function () {
    const model = getCode.call(this)
    if (!saveCode) {
      const save = model.prototype.save
      saveCode = t.mock.method(model.prototype, 'save', async function () {
        const code = await save.call(this)
        codeSaved.resolve(code)
        await releaseCode.promise
        return code
      })
    }
    return model
  })
  try {
    const browserCallback = browser(codeHandoff.headers.get('location'))
    const savedCode = await Promise.race([
      codeSaved.promise,
      browserCallback.then(() => { throw new Error('OAuth callback completed before saving a code') }),
    ])
    assert.equal((await post('/mode', { mode: 'off' })).status, 204)
    releaseCode.resolve()
    const canceledCode = await browserCallback
    assert.equal(canceledCode.status, 410)
    assert.equal(canceledCode.headers.get('location'), null)
    const refusedExchange = await token('authorization_code', {
      code: savedCode, code_verifier: verifier, redirect_uri: redirect,
    })
    assert.equal(refusedExchange.status, 400)
    assert.equal((await refusedExchange.json()).error, 'invalid_grant')
    assert.deepEqual(await existingGrants(), grantsBefore)
  } finally {
    releaseCode.resolve()
    saveCode?.mock.restore()
    holdCode.mock.restore()
  }
  assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  const secondClientParams = new URLSearchParams(params)
  secondClientParams.set('client_id', secondClientId)
  secondClientParams.set('redirect_uri', secondRedirect)
  secondClientParams.set('state', 'second-client-state')
  const otherStart = await browser('/auth?' + secondClientParams)
  const otherPath = otherStart.headers.get('location')
  const otherPairing = await (await browser(otherPath)).json()
  assert.equal(otherPairing.clientId, secondClientId)
  const otherHtml = await (await browser(otherPath, { headers: html })).text()
  assert.match(otherHtml, /second-client&lt;&amp;&gt;/)
  assert.equal(otherHtml.includes(secondClientId), false)
  assert.equal((await browser(otherPath, continuation)).status, 409)
  assert.equal((await post('/approve', { id: otherPairing.id, code: otherPairing.code })).status, 204)
  const otherContinue = await browser(otherPath, continuation)
  const otherCallback = new URL((await browser(otherContinue.headers.get('location'))).headers.get('location'))
  assert.equal(otherCallback.origin + otherCallback.pathname, secondRedirect)
  const otherCode = otherCallback.searchParams.get('code')
  assert.ok(otherCode)
  const exchangeOther = secret => fetch(new URL('/token', service.mcpUrl), {
    method: 'POST', headers: { authorization: 'Basic ' + Buffer.from(secondClientId + ':' + secret).toString('base64') },
    body: new URLSearchParams({
      grant_type: 'authorization_code', code: otherCode, redirect_uri: secondRedirect,
      resource: service.mcpUrl.href, code_verifier: verifier,
    }),
  })
  assert.equal((await token('authorization_code', {
    code: otherCode, code_verifier: verifier, redirect_uri: secondRedirect,
  })).status, 400)
  assert.equal((await exchangeOther('wrong')).status, 401)
  const otherTokens = await exchangeOther(secondSecret)
  assert.equal(otherTokens.status, 200)
  const otherBearer = { authorization: 'Bearer ' + (await otherTokens.json()).access_token }
  const revokeToken = (credential, hint, auth) => fetch(new URL('/token/revocation', service.mcpUrl), {
    method: 'POST', headers: auth ? { authorization: auth } : undefined,
    body: new URLSearchParams({ token: credential, token_type_hint: hint, ...(!auth && { client_id: 'fixture-client' }) }),
  })
  const basic = secret => 'Basic ' + Buffer.from(secondClientId + ':' + secret).toString('base64')
  const unrelated = await revokeToken(otherBearer.authorization.slice(7), 'access_token')
  assert.equal(unrelated.status, 200)
  assert.equal(await unrelated.text(), '')
  assert.equal((await revokeToken(otherBearer.authorization.slice(7), 'access_token', basic('wrong'))).status, 401)
  const foreign = await revokeToken(renewedBearer.authorization.slice(7), 'access_token', basic(secondSecret))
  assert.equal(foreign.status, 200)
  assert.equal(await foreign.text(), '')
  const granted = await control(socket, '/grants', { headers: { authorization: service.controlAuthorization } })
  assert.deepEqual(JSON.parse(granted.body).map(grant => grant.clientId).sort(), ['fixture-client', secondClientId])
  const pending = await Promise.all(Array.from({ length: 4 }, () =>
    startIncompleteUpload(service.mcpUrl, renewedBearer)))
  try {
    await delay(50)
    const excess = await fetch(service.mcpUrl, { headers: renewedBearer })
    assert.equal(excess.status, 429)
    assert.equal(excess.headers.get('retry-after'), '1')
    assert.equal((await excess.json()).error, 'MCP_BUSY')
    assert.equal((await call('read_file', { path: 'sample.txt' }, otherBearer.authorization)).content[0].text,
      'local fixture')
  } finally {
    for (const { queued } of pending) queued.destroy()
  }
  await delay(50)
  assert.equal((await call('read_file', { path: 'sample.txt' }, renewedBearer.authorization)).content[0].text,
    'local fixture')
  const { queued, canceled } = await startIncompleteUpload(service.mcpUrl, renewedBearer)
  try {
    // Give the loopback server time to admit the request while its body is incomplete.
    await delay(50)
    const concurrent = await Promise.all(Array.from({ length: 4 }, () =>
      token('refresh_token', { refresh_token: refreshed.refresh_token })))
    assert.deepEqual(concurrent.map(result => result.status).sort(), [200, 400, 400, 400])
    const rotated = await concurrent.find(result => result.ok).json()
    assert.notEqual(rotated.refresh_token, refreshed.refresh_token)
    assert.equal((await token('refresh_token', { refresh_token: rotated.refresh_token })).status, 400)
    assert.equal(await Promise.race([canceled, delay(500, 'still connected', { ref: false })]), 'ECONNRESET')
  } finally {
    queued.destroy()
  }
  assert.equal((await fetch(service.mcpUrl, { headers: renewedBearer })).status, 401)
  const otherClient = await connectHarness({ url: service.mcpUrl, authorization: otherBearer.authorization })
  try {
    const read = await otherClient.client.callTool({ name: 'read_file', arguments: { path: 'sample.txt' } })
    assert.equal(read.content[0].text, 'local fixture')
  } finally {
    await otherClient.client.close()
  }

  const otherEvents = JSON.parse((await history()).body).events
  assert.ok(otherEvents.some(event => event.operation === 'read_file' && event.outcome === 'success' &&
    event.clientId === secondClientId))
  assert.equal((await diagnostics()).body.includes(secondClientId), false)
  const otherGrant = JSON.parse(granted.body).find(grant => grant.clientId === secondClientId)
  await cancelActiveSearch(otherBearer.authorization, () => post('/revoke', { grantId: otherGrant.grantId }))
  assert.equal((await fetch(service.mcpUrl, { headers: otherBearer })).status, 401)
  assert.ok(JSON.parse((await history()).body).events.some(event => event.operation === 'search_files' &&
    event.outcome === 'failed' && event.clientId === secondClientId))

  const issueFixtureCode = async () => {
    const start = await browser('/auth?' + params)
    assert.equal(start.status, 303)
    const path = start.headers.get('location')
    const pairing = await (await browser(path)).json()
    assert.equal((await post('/approve', { id: pairing.id, code: pairing.code })).status, 204)
    const result = await browser(path, continuation)
    assert.equal(result.status, 303)
    const finish = await browser(result.headers.get('location'))
    assert.equal(finish.status, 303)
    const issued = new URL(finish.headers.get('location')).searchParams.get('code')
    assert.ok(issued)
    return issued
  }
  // Use a fresh code for the malformed exchange. It must never produce a token.
  const missingExchange = await token('authorization_code', {
    code: await issueFixtureCode(), code_verifier: verifier, redirect_uri: redirect,
  }, null)
  assert.equal(missingExchange.status, 400)
  const missingError = await missingExchange.json()
  assert.equal(missingError.error, 'invalid_target')
  assert.equal('access_token' in missingError, false)

  const expiringStart = await browser('/auth?' + params)
  const expiringPath = expiringStart.headers.get('location')
  const expiringPairing = await (await browser(expiringPath)).json()
  const [openPairing] = JSON.parse((await pairings()).body)
  assert.equal(openPairing.id, expiringPairing.id)
  t.mock.timers.setTime(openPairing.expiresAt)
  assert.deepEqual(JSON.parse((await pairings()).body), [])
  assert.equal((await post('/approve', { id: expiringPairing.id, code: expiringPairing.code })).status, 409)
  assert.equal((await browser(expiringPath, continuation)).status, 404)

  const expiredCode = await issueFixtureCode()
  t.mock.timers.setTime(Date.now() + 60_000)
  const rejectedExpired = await token('authorization_code', {
    code: expiredCode, code_verifier: verifier, redirect_uri: redirect,
  })
  assert.equal(rejectedExpired.status, 400)
  const expiredError = await rejectedExpired.json()
  assert.equal(expiredError.error, 'invalid_grant')
  assert.equal('access_token' in expiredError, false)

  const replayFields = { code: await issueFixtureCode(), code_verifier: verifier, redirect_uri: redirect }
  const originalExchange = await token('authorization_code', replayFields)
  assert.equal(originalExchange.status, 200)
  assert.ok((await originalExchange.json()).access_token)
  const replayed = await token('authorization_code', replayFields)
  assert.equal(replayed.status, 400)
  const replayError = await replayed.json()
  assert.equal(replayError.error, 'invalid_grant')
  assert.equal('access_token' in replayError, false)

  const unusedExchange = await token('authorization_code', {
    code: await issueFixtureCode(), code_verifier: verifier, redirect_uri: redirect,
  })
  assert.equal(unusedExchange.status, 200)
  const unusedRefresh = (await unusedExchange.json()).refresh_token
  assert.ok(unusedRefresh)
  const rollingExchange = await token('authorization_code', {
    code: await issueFixtureCode(), code_verifier: verifier, redirect_uri: redirect,
  })
  assert.equal(rollingExchange.status, 200)
  let rollingRefresh = (await rollingExchange.json()).refresh_token
  const refreshStartedAt = Date.now()
  const day = 86400 * 1000
  t.mock.timers.setTime(refreshStartedAt + 28 * day)
  const firstRotation = await token('refresh_token', { refresh_token: rollingRefresh })
  assert.equal(firstRotation.status, 200)
  rollingRefresh = (await firstRotation.json()).refresh_token
  t.mock.timers.setTime(refreshStartedAt + 30 * day)
  const rejectedRefresh = await token('refresh_token', { refresh_token: unusedRefresh })
  assert.equal(rejectedRefresh.status, 400)
  const refreshError = await rejectedRefresh.json()
  assert.equal(refreshError.error, 'invalid_grant')
  assert.equal('access_token' in refreshError || 'refresh_token' in refreshError, false)
  for (const elapsedDays of [56, 84]) {
    t.mock.timers.setTime(refreshStartedAt + elapsedDays * day)
    const rotation = await token('refresh_token', { refresh_token: rollingRefresh })
    assert.equal(rotation.status, 200)
    rollingRefresh = (await rotation.json()).refresh_token
  }
  t.mock.timers.setTime(refreshStartedAt + 90 * day)
  const rejectedAtCeiling = await token('refresh_token', { refresh_token: rollingRefresh })
  assert.equal(rejectedAtCeiling.status, 400)
  const ceilingError = await rejectedAtCeiling.json()
  assert.equal(ceilingError.error, 'invalid_grant')
  assert.equal('access_token' in ceilingError || 'refresh_token' in ceilingError, false)

  const registeredExchange = await token('authorization_code', {
    code: await issueFixtureCode(), code_verifier: verifier, redirect_uri: redirect,
  })
  assert.equal(registeredExchange.status, 200)
  const originalCredentials = await registeredExchange.json()
  const originalAuthorization = 'Bearer ' + originalCredentials.access_token
  const replacementRedirect = 'https://example.invalid/new-callback'
  const restartWithRedirects = async (redirect_uris, listenPort = port) => {
    await service.close()
    service = await startSyntheticLocalAlpha(state, {
      ...config, port: listenPort,
      client: [{ ...config.client[0], redirect_uris }, config.client[1]],
    })
    cookies.clear()
    assert.equal((await post('/mode', { mode: 'review' })).status, 204)
  }
  await restartWithRedirects([redirect, replacementRedirect])
  assert.equal((await call('read_file', { path: 'sample.txt' }, originalAuthorization)).content[0].text,
    'local fixture')
  await restartWithRedirects([replacementRedirect])
  assert.equal((await fetch(service.mcpUrl, { headers: { authorization: originalAuthorization } })).status, 401)
  const rejectedRemovedRedirect = await token('refresh_token', { refresh_token: originalCredentials.refresh_token })
  assert.equal(rejectedRemovedRedirect.status, 400)
  const removedRedirectError = await rejectedRemovedRedirect.json()
  assert.equal(removedRedirectError.error, 'invalid_grant')
  assert.equal('access_token' in removedRedirectError || 'refresh_token' in removedRedirectError, false)
  params.set('redirect_uri', replacementRedirect)
  const newExchange = await token('authorization_code', {
    code: await issueFixtureCode(), code_verifier: verifier, redirect_uri: replacementRedirect,
  })
  assert.equal(newExchange.status, 200)
  const newCredentials = await newExchange.json()
  const newAuthorization = 'Bearer ' + newCredentials.access_token
  assert.equal((await call('read_file', { path: 'sample.txt' }, newAuthorization)).content[0].text, 'local fixture')
  assert.equal((await post('/mode', { mode: 'edit' })).status, 204)
  const beyondCeiling = await call('write_file', { path: 'unapproved-edit.txt', content: 'synthetic' }, newAuthorization)
  assert.equal(beyondCeiling.structuredContent.code, 'POLICY_DENIED')
  await assert.rejects(readFile(join(workspace, 'unapproved-edit.txt')), { code: 'ENOENT' })

  const originalResource = service.mcpUrl.href
  const spareListener = createServer()
  spareListener.listen(0, '127.0.0.1')
  await once(spareListener, 'listening')
  const alternatePort = spareListener.address().port
  await new Promise((resolve, reject) => spareListener.close(error => error ? reject(error) : resolve()))
  await restartWithRedirects([replacementRedirect], alternatePort)
  assert.notEqual(service.mcpUrl.href, originalResource)
  assert.equal((await fetch(service.mcpUrl, { headers: { authorization: newAuthorization } })).status, 401)
  const refreshAtDifferentResource = await token('refresh_token', { refresh_token: newCredentials.refresh_token })
  assert.equal(refreshAtDifferentResource.status, 400)
  const resourceMismatch = await refreshAtDifferentResource.json()
  assert.equal(resourceMismatch.error, 'invalid_target')
  assert.equal('access_token' in resourceMismatch || 'refresh_token' in resourceMismatch, false)
  const wrongResourceRevocation = await revokeToken(newCredentials.refresh_token, 'refresh_token')
  assert.equal(wrongResourceRevocation.status, 200)
  assert.equal(await wrongResourceRevocation.text(), '')
  await restartWithRedirects([replacementRedirect])
  assert.equal(service.mcpUrl.href, originalResource)
  const refreshAtOriginalResource = await token('refresh_token', { refresh_token: newCredentials.refresh_token })
  assert.equal(refreshAtOriginalResource.status, 200)
  const recoveredTokens = await refreshAtOriginalResource.json()
  const recoveredAuthorization = 'Bearer ' + recoveredTokens.access_token
  assert.equal((await call('read_file', { path: 'sample.txt' }, recoveredAuthorization)).content[0].text, 'local fixture')

  let discardedTokens
  const endResponse = ServerResponse.prototype.end
  const dropResponse = t.mock.method(ServerResponse.prototype, 'end', function (chunk, ...options) {
    if (this.req.url === '/token' && this.statusCode === 200) {
      discardedTokens = JSON.parse(chunk.toString())
      return this.destroy()
    }
    return endResponse.call(this, chunk, ...options)
  })
  try {
    await assert.rejects(token('refresh_token', { refresh_token: recoveredTokens.refresh_token }))
  } finally {
    dropResponse.mock.restore()
  }
  assert.ok(discardedTokens?.refresh_token && discardedTokens?.access_token)
  assert.notEqual(discardedTokens.refresh_token, recoveredTokens.refresh_token)
  const discardedAuthorization = 'Bearer ' + discardedTokens.access_token
  await restartWithRedirects([replacementRedirect])
  assert.equal((await call('read_file', { path: 'sample.txt' }, discardedAuthorization)).content[0].text, 'local fixture')
  const replayAfterLoss = await token('refresh_token', { refresh_token: recoveredTokens.refresh_token })
  assert.equal(replayAfterLoss.status, 400)
  assert.equal((await replayAfterLoss.json()).error, 'invalid_grant')
  assert.equal((await fetch(service.mcpUrl, { headers: { authorization: discardedAuthorization } })).status, 401)
  const revokedRefresh = await token('refresh_token', { refresh_token: discardedTokens.refresh_token })
  assert.equal(revokedRefresh.status, 400)
  assert.equal((await revokedRefresh.json()).error, 'invalid_grant')
  const reauthorized = await token('authorization_code', {
    code: await issueFixtureCode(), code_verifier: verifier, redirect_uri: replacementRedirect,
  })
  assert.equal(reauthorized.status, 200)
  const finalTokens = await reauthorized.json()
  const reauthorizedBearer = 'Bearer ' + finalTokens.access_token
  assert.equal((await call('read_file', { path: 'sample.txt' }, reauthorizedBearer)).content[0].text, 'local fixture')
  const finalUpload = await startIncompleteUpload(service.mcpUrl, { authorization: reauthorizedBearer })
  try {
    await delay(50)
    const revoked = await revokeToken(finalTokens.refresh_token, 'refresh_token')
    assert.equal(revoked.status, 200)
    assert.equal(await revoked.text(), '')
    assert.equal(await Promise.race([finalUpload.canceled, delay(600, 'still connected', { ref: false })]), 'ECONNRESET')
  } finally {
    finalUpload.queued.destroy()
  }
  const repeated = await revokeToken(finalTokens.refresh_token, 'refresh_token')
  assert.equal(repeated.status, 200)
  assert.equal(await repeated.text(), '')
  await restartWithRedirects([replacementRedirect])
  assert.equal((await fetch(service.mcpUrl, { headers: { authorization: reauthorizedBearer } })).status, 401)
  const afterRestart = await token('refresh_token', { refresh_token: finalTokens.refresh_token })
  assert.equal(afterRestart.status, 400)
  assert.equal((await afterRestart.json()).error, 'invalid_grant')
  const accessRevocationExchange = await token('authorization_code', {
    code: await issueFixtureCode(), code_verifier: verifier, redirect_uri: replacementRedirect,
  })
  assert.equal(accessRevocationExchange.status, 200)
  const accessFamily = await accessRevocationExchange.json()
  const revokedAccess = await revokeToken(accessFamily.access_token, 'access_token')
  assert.equal(revokedAccess.status, 200)
  assert.equal(await revokedAccess.text(), '')
  assert.equal((await fetch(service.mcpUrl, { headers: { authorization: 'Bearer ' + accessFamily.access_token } })).status, 401)
  assert.equal((await token('refresh_token', { refresh_token: accessFamily.refresh_token })).status, 400)
})
