import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { join } from 'node:path'
import test from 'node:test'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { startLocalAlpha } from '../src/core/local-alpha.mjs'
import { requestControl } from '../src/cli/control.mjs'
import { fixtureRedirect } from '../scripts/synthetic-oauth.mjs'

const publicOrigin = 'https://chatlocal.fixture.ts.net'
const registration = {
  client_id: 'funnel-fixture', redirect_uris: [fixtureRedirect],
  token_endpoint_auth_method: 'client_secret_post', client_secret: 'synthetic-funnel-test-secret',
}

async function startFixture(t) {
  const directory = await mkdtemp('/tmp/chatlocal-funnel-')
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  let service
  t.after(async () => {
    await service?.close()
    await rm(directory, { recursive: true, force: true })
  })
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace, { mode: 0o700 })
  await writeFile(join(workspace, 'sample.txt'), 'Disposable Funnel fixture\n')
  const start = async (options = {}) => {
    service = await startLocalAlpha(state, { workspace, client: registration, publicOrigin, ...options })
    return service
  }
  await start()
  // Model the HTTP hop from Funnel, preserving the external authority without any public ingress.
  const send = (url, { method = 'GET', headers = {}, body } = {}) => new Promise((resolve, reject) => {
    url = new URL(url, publicOrigin)
    assert.equal(url.origin, publicOrigin)
    const target = service.loopbackUrl ?? service.mcpUrl
    const form = body instanceof URLSearchParams
    const req = request({
      host: '127.0.0.1', port: target.port, path: url.pathname + url.search, method,
      headers: {
        host: url.host,
        ...(form && { 'content-type': 'application/x-www-form-urlencoded' }),
        ...Object.fromEntries(new Headers(headers)),
      },
      signal: AbortSignal.timeout(5000),
    }, async response => {
      try {
        const chunks = []
        for await (const chunk of response) chunks.push(chunk)
        const headers = new Headers()
        for (let i = 0; i < response.rawHeaders.length; i += 2) {
          headers.append(response.rawHeaders[i], response.rawHeaders[i + 1])
        }
        resolve(new Response(chunks.length ? Buffer.concat(chunks) : null, { status: response.statusCode, headers }))
      } catch (error) { reject(error) }
    })
    req.on('error', reject)
    req.end(form ? body.toString() : body)
  })
  return {
    get service() { return service }, start, send,
    owner: (path, payload) => requestControl(service.controlSocketPath, service.controlAuthorization, path, payload),
  }
}

test('Funnel HTTP advertises the fixed HTTPS resource and issuer for anonymous discovery', async t => {
  const { service, send } = await startFixture(t)
  assert.equal(service.mcpUrl.href, publicOrigin + '/mcp')
  const headers = {
    forwarded: 'host=untrusted.invalid;proto=http',
    'x-forwarded-host': 'untrusted.invalid',
    'x-forwarded-proto': 'http',
  }
  const unauthorized = await send('/mcp', { headers })
  assert.equal(unauthorized.status, 401)
  const discovery = publicOrigin + '/.well-known/oauth-protected-resource/mcp'
  assert.equal(unauthorized.headers.get('www-authenticate'), 'Bearer resource_metadata="' + discovery + '", scope="workspace"')
  const resource = await (await send(discovery, { headers })).json()
  assert.equal(resource.resource, service.mcpUrl.href)
  assert.deepEqual(resource.authorization_servers, [publicOrigin])
  const issuer = await (await send('/.well-known/oauth-authorization-server', { headers })).json()
  assert.equal(issuer.issuer, publicOrigin)
  assert.equal(issuer.authorization_endpoint, publicOrigin + '/auth')
  assert.equal(issuer.token_endpoint, publicOrigin + '/token')
  assert.equal(issuer.revocation_endpoint, publicOrigin + '/token/revocation')
  assert.equal(issuer.authorization_response_iss_parameter_supported, true)
  assert.deepEqual(issuer.code_challenge_methods_supported, ['S256'])
})

function oauthBrowser(send) {
  const verifier = randomBytes(32).toString('base64url')
  const state = randomBytes(24).toString('base64url')
  const resource = publicOrigin + '/mcp'
  const cookies = new Map()
  async function browse(path, method = 'GET') {
    const headers = {
      cookie: [...cookies.values()].join('; '), ...(method === 'POST' && { origin: publicOrigin }),
    }
    const response = await send(path, { method, headers })
    for (const value of response.headers.getSetCookie()) {
      assert.match(value, /; Secure(?:;|$)/i)
      assert.match(value, /; HttpOnly(?:;|$)/i)
      assert.match(value, /; SameSite=Lax(?:;|$)/i)
      const cookie = value.split(';')[0]
      cookies.set(cookie.split('=')[0], cookie)
    }
    return response
  }
  return {
    browse, cookies, state,
    authorize(overrides = {}) {
      return browse('/auth?' + new URLSearchParams({
        client_id: registration.client_id, redirect_uri: fixtureRedirect, response_type: 'code',
        scope: 'workspace', state, resource, code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(verifier).digest('base64url'), ...overrides,
      }))
    },
    exchange(code, overrides = {}) {
      return send('/token', { method: 'POST', body: new URLSearchParams({
        client_id: registration.client_id, client_secret: registration.client_secret, grant_type: 'authorization_code', code,
        redirect_uri: fixtureRedirect, resource, code_verifier: verifier, ...overrides,
      }) })
    },
    refresh(refreshToken) {
      return send('/token', { method: 'POST', body: new URLSearchParams({
        client_id: registration.client_id, client_secret: registration.client_secret,
        grant_type: 'refresh_token', refresh_token: refreshToken, resource,
      }) })
    },
  }
}

function redirect(response) {
  assert.equal(response.status, 303)
  const location = response.headers.get('location')
  assert.ok(location)
  return location
}

async function beginPairing(browser) {
  const path = redirect(await browser.authorize())
  assert.match(path, /^\/pair\/[\w-]+$/)
  assert.ok(browser.cookies.size)
  const response = await browser.browse(path)
  assert.equal(response.status, 200)
  return { path, pairing: await response.json() }
}

async function approvePairing(browser, owner, { path, pairing }) {
  assert.equal((await owner('/approve', { id: pairing.id, code: pairing.code })).status, 204)
  const resume = redirect(await browser.browse(path, 'POST'))
  assert.equal(new URL(resume).origin, publicOrigin)
  const callback = new URL(redirect(await browser.browse(resume)))
  assert.equal(callback.origin + callback.pathname, fixtureRedirect)
  assert.equal(callback.searchParams.get('iss'), publicOrigin)
  assert.equal(callback.searchParams.get('state'), browser.state)
  const code = callback.searchParams.get('code')
  assert.ok(code)
  return code
}

test('Funnel OAuth uses secure cookies and requires an exact redirect, resource and local approval', async t => {
  const { owner, send } = await startFixture(t)
  const browser = oauthBrowser(send)
  assert.equal((await owner('/mode', { mode: 'review' })).status, 204)

  const badCallback = await browser.authorize({ redirect_uri: fixtureRedirect + '/' })
  assert.equal(badCallback.status, 400)
  assert.equal(badCallback.headers.get('location'), null)
  const badResource = new URL(redirect(await browser.authorize({ resource: publicOrigin + '/other' })))
  assert.equal(badResource.searchParams.get('error'), 'invalid_target')

  const pending = await beginPairing(browser)
  const waiting = await browser.browse(pending.path, 'POST')
  assert.equal(waiting.status, 409)
  assert.equal((await waiting.json()).error, 'APPROVAL_REQUIRED')
  assert.equal(waiting.headers.get('location'), null)
  assert.equal((await browser.exchange('A'.repeat(40))).status, 400)

  const code = await approvePairing(browser, owner, pending)
  assert.equal((await browser.exchange(code, { client_secret: 'synthetic-wrong-secret' })).status, 401)
  assert.equal((await browser.exchange(code, { resource: publicOrigin + '/other' })).status, 400)
  // Start a new approved flow in case the provider consumes a code on a failed exchange.
  const fresh = oauthBrowser(send)
  const validCode = await approvePairing(fresh, owner, await beginPairing(fresh))
  const exchange = await fresh.exchange(validCode)
  assert.equal(exchange.status, 200)
  const tokens = await exchange.json()
  assert.ok(tokens.access_token)
  assert.ok(tokens.refresh_token)
})

test('Funnel keeps the state directory bound to its original HTTPS origin', async t => {
  const fixture = await startFixture(t)
  await fixture.service.close()
  await assert.rejects(fixture.start({ publicOrigin: 'https://other.fixture.ts.net' }), /origin/)
  await assert.rejects(fixture.start({ publicOrigin: undefined }), /origin/)
  await assert.rejects(fixture.start({ publicOrigin: publicOrigin + '/mcp' }), /origin/)
  await assert.rejects(fixture.start({ publicOrigin: 'http://chatlocal.fixture.ts.net' }), /origin/)
  assert.equal((await fixture.start()).mcpUrl.href, publicOrigin + '/mcp')
})

test('Funnel pairing form preserves same-origin submission and blocks untrusted origins', async t => {
  const { owner, send } = await startFixture(t)
  const browser = oauthBrowser(send)
  assert.equal((await owner('/mode', { mode: 'review' })).status, 204)
  const pending = await beginPairing(browser)
  const headers = { accept: 'text/html', cookie: [...browser.cookies.values()].join('; ') }
  const page = await send(pending.path, { headers })
  assert.equal(page.status, 200)
  assert.match(await page.text(), /<form method="post">/)
  assert.match(page.headers.get('content-security-policy'), /form-action 'self'/)
  // The Fetch Standard serializes the Origin as null for a form POST with no-referrer.
  assert.equal(page.headers.get('referrer-policy'), 'same-origin')

  const waitingRedirect = await send(pending.path, { method: 'POST', headers: { ...headers, origin: publicOrigin } })
  const waiting = await send(redirect(waitingRedirect), { headers })
  assert.equal(waiting.status, 409)
  assert.equal(waiting.headers.get('referrer-policy'), 'same-origin')

  assert.equal((await owner('/approve', pending.pairing)).status, 204)
  for (const origin of [undefined, 'null', 'https://other.fixture.ts.net']) {
    const denied = await send(pending.path, { method: 'POST', headers: { ...headers, ...(origin && { origin }) } })
    assert.equal(denied.status, 403)
    assert.equal((await denied.json()).error, 'ORIGIN_DENIED')
    assert.equal(denied.headers.get('location'), null)
  }
  const allowedRedirect = await send(pending.path, { method: 'POST', headers: { ...headers, origin: publicOrigin } })
  const allowed = await send(redirect(allowedRedirect), { headers })
  assert.equal(allowed.status, 200)
  const pageText = await allowed.text()
  assert.match(pageText, /Completing pairing/)
  assert.match(pageText, /http-equiv="refresh"/)
  const resume = /href="(\/auth\/[a-zA-Z0-9_-]+)"/.exec(pageText)?.[1]
  assert.ok(resume)
  assert.ok(new URL(redirect(await browser.browse(resume))).searchParams.has('code'))
})

async function connectFixture({ service, send }, token) {
  const client = new Client({ name: 'Synthetic Funnel client', version: '1.0.0' }, {
    versionNegotiation: { mode: 'legacy' },
  })
  await client.connect(new StreamableHTTPClientTransport(service.mcpUrl, {
    fetch: send, requestInit: { headers: { authorization: 'Bearer ' + token } },
  }))
  return client
}

test('Funnel isolates owner routes and preserves one Review grant through pause, restart, refresh and revocation', async t => {
  const fixture = await startFixture(t)
  const { owner, send } = fixture
  const status = async () => JSON.parse((await owner('/status')).body)
  assert.deepEqual((await status()).connection, {
    daemon: 'ready',
    endpoint: publicOrigin + '/mcp',
    tunnel: { provider: 'tailscale-funnel', publicReachability: 'unverified' },
    authorization: { activeGrants: 0, pendingPairings: 0 },
    clientActivity: null,
  })

  const ownerBearer = fixture.service.controlAuthorization
  for (const path of ['/status', '/workspace', '/diagnostics', '/activity', '/pairings', '/pairing-challenges',
    '/command-approvals', '/jobs', '/grants']) {
    assert.equal((await send(path, { headers: { authorization: ownerBearer } })).status, 404, path)
  }
  for (const path of ['/mode', '/approve', '/deny', '/revoke', '/workspace', '/command-decide',
    '/jobs-toggle', '/job-stop', '/fetch-toggle', '/activity/clear']) {
    assert.equal((await send(path, { method: 'POST', headers: { authorization: ownerBearer }, body: '{}' })).status, 404, path)
  }
  assert.equal((await send('/mcp', { headers: { authorization: ownerBearer } })).status, 401)
  assert.equal((await send('/mcp', { headers: { host: '127.0.0.1', 'x-forwarded-host': new URL(publicOrigin).host } })).status, 403)
  for (const path of ['/mcp', '/auth', '/token', '/.well-known/oauth-authorization-server']) {
    assert.equal((await send(path, { headers: { origin: 'https://untrusted.invalid', 'x-forwarded-host': new URL(publicOrigin).host } })).status, 403, path)
  }

  assert.equal((await owner('/mode', { mode: 'review' })).status, 204)
  const browser = oauthBrowser(send)
  const pending = await beginPairing(browser)
  assert.equal((await status()).connection.authorization.pendingPairings, 1)
  const code = await approvePairing(browser, owner, pending)
  const exchange = await browser.exchange(code)
  assert.equal(exchange.status, 200)
  const tokens = await exchange.json()
  const headers = { authorization: 'Bearer ' + tokens.access_token }
  assert.equal((await status()).connection.authorization.activeGrants, 1)
  assert.equal((await status()).connection.clientActivity, null)

  const client = await connectFixture(fixture, tokens.access_token)
  t.after(() => client.close())
  assert.ok((await client.listTools()).tools.some(tool => tool.name === 'get_security_status'))
  assert.equal((await status()).connection.clientActivity, null)
  const security = (await client.callTool({ name: 'get_security_status' })).structuredContent
  assert.equal(security.publicTransport, 'tailscale-funnel')
  assert.equal(security.mode, 'review')
  assert.equal(security.permissions.readFiles, true)
  assert.equal(security.permissions.publishFiles, false)
  assert.equal(security.permissions.executeCommand, false)
  assert.equal(security.permissions.startJob, false)
  const activity = (await status()).connection.clientActivity
  assert.equal(activity.operation, 'get_security_status')
  assert.equal(activity.outcome, 'success')
  assert.ok(Number.isSafeInteger(activity.time))

  const listing = await client.callTool({ name: 'list_directory' })
  assert.ok(listing.structuredContent.entries.some(entry => entry.name === 'sample.txt'))
  const read = await client.callTool({ name: 'read_file', arguments: { path: 'sample.txt' } })
  assert.equal(read.content[0].text, 'Disposable Funnel fixture\n')
  for (const [name, args] of [
    ['write_file', { path: 'denied.txt', content: 'discard' }],
    ['execute_command', { command: 'printf fixture', approval_id: 'a'.repeat(48) }],
  ]) {
    const denial = await client.callTool({ name, arguments: args })
    assert.equal(denial.structuredContent.code, 'POLICY_DENIED')
  }
  assert.equal((await owner('/mode', { mode: 'off' })).status, 204)
  assert.equal((await (await send('/mcp', { headers })).json()).error, 'REMOTE_PAUSED')
  assert.equal((await owner('/mode', { mode: 'review' })).status, 204)
  assert.equal((await client.callTool({ name: 'get_security_status' })).isError ?? false, false)
  await client.close()

  const port = Number(fixture.service.loopbackUrl.port)
  await fixture.service.close()
  await assert.rejects(send('/mcp', { headers }), { code: 'ECONNREFUSED' })
  await fixture.start({ port })
  assert.equal(fixture.service.mcpUrl.href, publicOrigin + '/mcp')
  assert.equal((await status()).remoteEnabled, false)
  assert.equal((await status()).connection.clientActivity, null)
  assert.equal((await status()).connection.authorization.activeGrants, 1)
  assert.equal((await (await send('/mcp', { headers })).json()).error, 'REMOTE_PAUSED')
  assert.equal((await owner('/mode', { mode: 'review' })).status, 204)
  const reconnected = await connectFixture(fixture, tokens.access_token)
  assert.equal((await reconnected.callTool({ name: 'get_security_status' })).isError ?? false, false)
  await reconnected.close()
  const refresh = await browser.refresh(tokens.refresh_token)
  assert.equal(refresh.status, 200)
  const rotated = await refresh.json()
  assert.notEqual(rotated.refresh_token, tokens.refresh_token)
  const refreshed = await connectFixture(fixture, rotated.access_token)
  assert.equal((await refreshed.callTool({ name: 'get_security_status' })).isError ?? false, false)
  await refreshed.close()

  const [{ grantId }] = JSON.parse((await owner('/grants')).body)
  assert.equal((await owner('/revoke', { grantId })).status, 204)
  for (const token of [tokens.access_token, rotated.access_token, 'a'.repeat(48)]) {
    assert.equal((await send('/mcp', { headers: { authorization: 'Bearer ' + token } })).status, 401)
  }
  assert.equal((await browser.refresh(rotated.refresh_token)).status, 400)
  assert.equal((await status()).connection.authorization.activeGrants, 0)
  assert.equal((await status()).connection.clientActivity, null)
})

test('Funnel preserves the Edit grant and exact local command approval gates', async t => {
  const fixture = await startFixture(t)
  const { owner, send } = fixture
  assert.equal((await owner('/mode', { mode: 'edit' })).status, 204)
  const browser = oauthBrowser(send)
  const code = await approvePairing(browser, owner, await beginPairing(browser))
  const response = await browser.exchange(code)
  assert.equal(response.status, 200)
  const { access_token: token } = await response.json()
  const client = await connectFixture(fixture, token)
  t.after(() => client.close())
  const call = (name, args) => client.callTool({ name, arguments: args })

  const created = await call('write_file', { path: 'created.txt', content: 'fixture before\n' })
  assert.equal(created.isError ?? false, false)
  const edited = await call('edit_file', {
    path: 'created.txt', expected_sha256: created.structuredContent.sha256,
    old_text: 'before', new_text: 'after',
  })
  assert.equal(edited.isError ?? false, false)
  assert.equal((await call('read_file', { path: 'created.txt' })).content[0].text, 'fixture after\n')

  const [{ grantId }] = JSON.parse((await owner('/grants')).body)
  assert.equal((await owner('/mode', { mode: 'run', grantId })).status, 204)
  const command = 'printf chatlocal-m2'
  const action = { command, timeout_ms: 5000 }
  const approval = await call('request_approval', { ...action, tool: 'execute_command' })
  const id = approval.structuredContent.id
  assert.ok(id)
  assert.equal((await call('execute_command', { ...action, approval_id: id })).structuredContent.code, 'APPROVAL_REJECTED')
  assert.equal((await owner('/command-decide', { id, approved: true })).status, 204)
  const result = await call('execute_command', { ...action, approval_id: id })
  assert.equal(result.structuredContent.exitCode, 0)
  assert.equal(result.structuredContent.stdout, 'chatlocal-m2')
  assert.equal((await call('execute_command', { ...action, approval_id: id })).structuredContent.code, 'APPROVAL_REJECTED')
  const security = (await call('get_security_status')).structuredContent
  assert.equal(security.permissions.startJob, false)
  assert.equal((await owner('/mode', { mode: 'off' })).status, 204)
})
