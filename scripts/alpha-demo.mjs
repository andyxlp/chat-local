import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { requestControl } from '../src/cli/control.mjs'
import { startLocalAlpha } from '../src/core/local-alpha.mjs'

const redirect = 'https://example.invalid/callback'
const clientId = 'chatlocal-demo'
const fixture = 'ChatLocal synthetic workspace.\n'
const written = 'Created through authenticated MCP.\n'
let stage = 'starting the disposable workspace'

async function demo(directory) {
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace, { mode: 0o700 })
  await writeFile(join(workspace, 'sample.txt'), fixture)
  const service = await startLocalAlpha(state, {
    workspace,
    client: { client_id: clientId, redirect_uris: [redirect], token_endpoint_auth_method: 'none' },
  })
  const control = (path, payload) => requestControl(join(state, 'control.sock'),
    service.controlAuthorization, path, payload)
  try {
    stage = 'requesting OAuth approval'
    const verifier = randomBytes(32).toString('base64url')
    const oauthState = randomBytes(24).toString('base64url')
    const params = new URLSearchParams({
      client_id: clientId, redirect_uri: redirect, response_type: 'code', scope: 'workspace',
      state: oauthState, resource: service.mcpUrl.href, code_challenge_method: 'S256',
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
    })
    const cookies = new Map()
    async function browser(path, method = 'GET') {
      const url = new URL(path, service.mcpUrl)
      assert.equal(url.origin, service.mcpUrl.origin)
      const response = await fetch(url, {
        method, redirect: 'manual', signal: AbortSignal.timeout(5000),
        headers: { cookie: [...cookies.values()].join('; '), ...(method === 'POST' && { origin: url.origin }) },
      })
      for (const value of response.headers.getSetCookie()) {
        const cookie = value.split(';')[0]
        cookies.set(cookie.split('=')[0], cookie)
      }
      return response
    }
    async function redirectLocation(response) {
      assert.equal(response.status, 303)
      const location = response.headers.get('location')
      assert.ok(location)
      await response.body?.cancel()
      return location
    }
    const pairingPath = await redirectLocation(await browser('/auth?' + params))
    const pairingResponse = await browser(pairingPath)
    assert.equal(pairingResponse.status, 200)
    const pairing = await pairingResponse.json()
    console.log('ChatLocal loopback demo uses a disposable workspace.')
    const terminal = createInterface({ input: process.stdin, output: process.stdout })
    let decision
    try {
      decision = await terminal.question('Type approve to allow fixture reads and one write, or press Enter to deny. ')
    } finally {
      terminal.close()
    }
    const approved = decision.trim() === 'approve'
    if (approved) assert.equal((await control('/mode', { mode: 'edit' })).status, 204)
    const response = await control(approved ? '/approve' : '/deny', { id: pairing.id, code: pairing.code })
    assert.equal(response.status, 204)

    const continuation = await redirectLocation(await browser(pairingPath, 'POST'))
    const callback = new URL(await redirectLocation(await browser(continuation)))
    assert.equal(callback.origin + callback.pathname, redirect)
    assert.equal(callback.searchParams.get('state'), oauthState)
    if (!approved) {
      assert.equal(callback.searchParams.get('error'), 'access_denied')
      assert.equal(callback.searchParams.has('code'), false)
      console.log('Pairing denied. No grant issued.')
      return
    }

    stage = 'exchanging the approved OAuth code'
    const code = callback.searchParams.get('code')
    assert.ok(code)
    const tokenResponse = await fetch(new URL('/token', service.mcpUrl), {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      body: new URLSearchParams({
        grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: redirect,
        resource: service.mcpUrl.href, code_verifier: verifier,
      }),
    })
    assert.equal(tokenResponse.status, 200)
    const { access_token: token } = await tokenResponse.json()
    assert.ok(token)
    const authorization = 'Bearer ' + token
    console.log('OAuth grant issued')

    stage = 'calling MCP tools'
    const client = new Client({ name: 'ChatLocal demo', version: '0.0.0' }, {
      versionNegotiation: { mode: { pin: '2026-07-28' } },
    })
    const transport = new StreamableHTTPClientTransport(service.mcpUrl, {
      requestInit: { headers: { authorization } },
    })
    try {
      await client.connect(transport, { timeout: 5000 })
      const read = await client.callTool({ name: 'read_file', arguments: { path: 'sample.txt' } })
      assert.equal(read.content[0].text, fixture)
      console.log('MCP read verified')
      const write = await client.callTool({
        name: 'write_file', arguments: { path: 'output.txt', content: written },
      })
      assert.equal(write.isError, undefined)
      assert.equal(await readFile(join(workspace, 'output.txt'), 'utf8'), written)
      console.log('MCP write verified')
    } finally {
      await client.close()
    }

    stage = 'revoking the demo grant'
    const grants = await control('/grants')
    assert.equal(grants.status, 200)
    const [grant] = JSON.parse(grants.body)
    assert.equal((await control('/revoke', { grantId: grant.grantId })).status, 204)
    const rejected = await fetch(service.mcpUrl, {
      headers: { authorization }, redirect: 'error', signal: AbortSignal.timeout(5000),
    })
    assert.equal(rejected.status, 401)
    console.log('Grant revoked')
    console.log('Demo passed')
  } finally {
    await service.close()
  }
}

try {
  const directory = await mkdtemp('/tmp/chatlocal-demo-')
  try {
    await demo(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
} catch {
  console.error(`Demo failed while ${stage}.`)
  process.exitCode = 1
}
