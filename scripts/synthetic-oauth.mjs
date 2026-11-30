import assert from 'node:assert/strict'
import { createHash, randomBytes } from 'node:crypto'

export const fixtureRedirect = 'https://example.invalid/callback'

// Drives the real loopback OAuth routes for disposable developer fixtures.
export async function pairSyntheticClient({ mcpUrl, clientId, decide }) {
  const verifier = randomBytes(32).toString('base64url')
  const oauthState = randomBytes(24).toString('base64url')
  const params = new URLSearchParams({
    client_id: clientId, redirect_uri: fixtureRedirect, response_type: 'code', scope: 'workspace',
    state: oauthState, resource: mcpUrl.href, code_challenge_method: 'S256',
    code_challenge: createHash('sha256').update(verifier).digest('base64url'),
  })
  const cookies = new Map()
  async function browser(path, method = 'GET') {
    const url = new URL(path, mcpUrl)
    assert.equal(url.origin, mcpUrl.origin)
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
  const approved = await decide(pairing)

  const continuation = await redirectLocation(await browser(pairingPath, 'POST'))
  const callback = new URL(await redirectLocation(await browser(continuation)))
  assert.equal(callback.origin + callback.pathname, fixtureRedirect)
  assert.ok(callback.searchParams.get('state') === oauthState, 'Synthetic OAuth state mismatch')
  if (!approved) {
    assert.equal(callback.searchParams.get('error'), 'access_denied')
    assert.equal(callback.searchParams.has('code'), false)
    return null
  }

  const code = callback.searchParams.get('code')
  assert.ok(code)
  const tokenResponse = await fetch(new URL('/token', mcpUrl), {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
    body: new URLSearchParams({
      grant_type: 'authorization_code', client_id: clientId, code, redirect_uri: fixtureRedirect,
      resource: mcpUrl.href, code_verifier: verifier,
    }),
  })
  assert.equal(tokenResponse.status, 200)
  const { access_token: token } = await tokenResponse.json()
  assert.ok(token)
  return 'Bearer ' + token
}
