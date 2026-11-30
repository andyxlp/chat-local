import { createHash, generateKeyPairSync, randomBytes, timingSafeEqual } from 'node:crypto'
import Provider, { errors, interactionPolicy } from 'oidc-provider'

const pairingLifetime = 180
const owner = 'local-owner'
const scope = 'workspace'
const fingerprintRedirect = uri => createHash('sha256').update(uri).digest('hex')
const staticClientFields = new Set(['client_id', 'client_name', 'redirect_uris', 'token_endpoint_auth_method', 'client_secret'])
const localClientAuthMethods = ['none', 'client_secret_basic', 'client_secret_post']

function pairingPage(response, status, heading, content, resumePath) {
  return response.writeHead(status, {
    'Content-Type': 'text/html; charset=utf-8',
    'Content-Security-Policy': "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'self'",
    // Keep the same-origin form POST's Origin while withholding cross-origin referrers.
    'Cache-Control': 'no-store', 'Referrer-Policy': 'same-origin',
    'X-Content-Type-Options': 'nosniff',
  }).end(`<!doctype html><html lang="en"><meta charset="utf-8"><title>Pair ChatLocal</title>
${resumePath ? `<meta http-equiv="refresh" content="0;url=${resumePath}">` : ''}
<h1>${heading}</h1>${content}</html>`)
}

function renderPairing(response, pairing, status = 200) {
  const escape = value => value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  const context = pairing.context
  const waiting = pairing.status === 'pending'
  const heading = waiting ? (status === 409 ? 'Waiting for local approval' : 'Pair ChatLocal') : 'Pairing ' + pairing.status
  const description = waiting
    ? `<p>Request <code>${context.id}</code>. Pairing code <code>${pairing.code}</code>.</p>
<p>Approve or deny the matching request in ChatLocal, then continue here.</p>`
    : `<p>The local owner ${pairing.status} this request.</p>`
  return pairingPage(response, status, heading, `<p>Confirm you started this request for ${escape(context.redirectOrigin)}.</p>
<p>Local client registration <code>${escape(context.clientId)}</code>. Scope <code>${escape(context.scope)}</code>.</p>
${description}
<form method="post"><button>Continue</button></form>`)
}

function continueInBrowser(response, path) {
  // Start a GET navigation outside the form redirect chain. Chrome applies form-action
  // to that chain, including the provider's final cross-origin OAuth callback.
  return pairingPage(response, 200, 'Completing pairing',
    `<p>Returning to your OAuth client. <a href="${path}">Continue</a> if this page stays open.</p>`, path)
}

function pairingRedirect(response, id, waiting = false) {
  return response.writeHead(303, {
    Location: '/pair/' + id + (waiting ? '?waiting=1' : ''), 'Cache-Control': 'no-store', 'Content-Length': '0',
  }).end()
}

export function createIssuer(resource, registration, adapter, workspaceAvailable) {
  const secure = resource.protocol === 'https:'
  const clients = Array.isArray(registration) ? registration : [registration]
  if (!clients.length || clients.length > 8) throw new Error('Register between one and eight OAuth clients')
  const clientRedirects = new Map()
  for (const client of clients) {
    if (!client || typeof client.client_id !== 'string' || !client.client_id ||
        clientRedirects.has(client.client_id) || !Array.isArray(client.redirect_uris) ||
        !client.redirect_uris.length || !client.redirect_uris.every(uri => {
          if (typeof uri !== 'string') return false
          const url = new URL(uri)
          return url.protocol === 'https:' && !url.username && !url.password && !url.hash
        })) throw new Error('Each OAuth client needs a unique ID and exact HTTPS redirect')
    const { token_endpoint_auth_method = 'client_secret_basic' } = client
    if (!localClientAuthMethods.includes(token_endpoint_auth_method) ||
        Object.keys(client).some(key => !staticClientFields.has(key))) {
      throw new Error('Use static OAuth client metadata and a supported token authentication method')
    }
    clientRedirects.set(client.client_id, new Set(client.redirect_uris.map(fingerprintRedirect)))
  }
  const workspaceGrants = new adapter('WorkspaceGrant')
  function matchesRegistration(binding, clientId) {
    return binding && binding.clientId === clientId && clientRedirects.get(clientId)?.has(binding.redirectDigest)
  }
  const policy = interactionPolicy.base()
  policy.add(new interactionPolicy.Prompt({ name: 'chatlocal' },
    new interactionPolicy.Check('local_approval', 'Local approval required',
      ({ oidc }) => !oidc.result?.chatlocal)), 0)
  const { privateKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const provider = new Provider(resource.origin, {
    adapter,
    clientAuthMethods: localClientAuthMethods,
    async fetch() { throw new Error('OAuth outbound HTTP is disabled') },
    clients: clients.map(client => ({
      ...client, id_token_signed_response_alg: 'ES256', application_type: 'web', response_types: ['code'],
      grant_types: ['authorization_code', 'refresh_token'],
    })),
    jwks: { keys: [{ ...privateKey.export({ format: 'jwk' }), use: 'sig', alg: 'ES256' }] },
    features: {
      devInteractions: { enabled: false },
      userinfo: { enabled: false },
      revocation: {
        enabled: true,
        async allowedPolicy(_ctx, client, token) {
          if (!token.grantId || token.clientId !== client.clientId) return false
          const target = token.kind === 'RefreshToken' ? token.resource : token.aud
          if (![target].flat().includes(resource.href)) return false
          return Boolean(matchesRegistration(await workspaceGrants.find(token.grantId), client.clientId))
        },
      },
      resourceIndicators: {
        enabled: true,
        defaultResource() {
          throw new errors.InvalidTarget('Exactly one resource indicator is required')
        },
        async getResourceServerInfo(ctx, indicator) {
          if (indicator !== resource.href || ctx.oidc.params.resource !== resource.href) {
            throw new errors.InvalidTarget('Unexpected resource indicator')
          }
          const grant = ctx.oidc.grant
          if (ctx.oidc.route === 'token' && grant) {
            const binding = await workspaceGrants.find(grant.jti)
            if (!matchesRegistration(binding, grant.clientId) || binding.expiresAt <= Date.now()) {
              throw new errors.InvalidGrant('Workspace approval unavailable')
            }
          }
          return { scope, audience: resource.href, accessTokenFormat: 'opaque', accessTokenTTL: 900 }
        },
      },
    },
    renderError(ctx) {
      ctx.type = 'text/plain'
      ctx.body = 'Authorization request rejected'
    },
    scopes: [],
    pkce: { required: () => true },
    ttl: {
      Session: pairingLifetime, Interaction: pairingLifetime, AuthorizationCode: 60, AccessToken: 900,
      Grant: 90 * 86400, RefreshToken: 30 * 86400,
    },
    clockTolerance: 0,
    // Tokens follow the explicit owner grant, not the browser pairing session.
    expiresWithSession: () => false,
    issueRefreshToken: () => true,
    rotateRefreshToken: true,
    interactions: { policy, url: (_ctx, interaction) => '/pair/' + interaction.uid },
    cookies: {
      keys: [randomBytes(32).toString('hex')],
      short: { secure, httpOnly: true, sameSite: 'lax' },
      long: { secure, httpOnly: true, sameSite: 'lax' },
    },
    findAccount: (_ctx, id) => id === owner ? { accountId: owner, claims: () => ({ sub: owner }) } : undefined,
  })
  // Koa's default error listener prints exceptions for client disconnects.
  provider.silent = true
  provider.proxy = secure
  const tokenLifetime = 90 * 86400
  const pending = new Map()
  const authorizationCodes = new WeakSet()
  async function cancelPairing(entry) {
    entry.status = 'canceled'
    if (entry.grantId) await workspaceGrants.revokeByGrantId(entry.grantId)
  }
  async function persistApproval(entry, grant, response) {
    const canComplete = () => entry.status === 'awaiting-browser' && entry.expiry > Date.now() && !response.destroyed
    try {
      if (!canComplete()) return
      const available = await workspaceAvailable(entry.binding.workspaceId)
      if (!available || !canComplete()) return
      grant.exp = Math.floor(Date.now() / 1000) + tokenLifetime
      await grant.save()
      if (!canComplete()) return
      await workspaceGrants.upsert(entry.grantId, {
        ...entry.binding, grantId: entry.grantId, clientId: entry.context.clientId,
        redirectDigest: entry.redirectDigest, expiresAt: grant.exp * 1000,
      }, tokenLifetime)
      if (canComplete()) entry.status = 'consumed'
    } finally {
      if (entry.status !== 'consumed') await cancelPairing(entry)
    }
  }
  provider.use(async (ctx, next) => {
    const resumeId = /^\/auth\/([a-zA-Z0-9_-]+)$/.exec(ctx.path)?.[1]
    const entry = pending.get(resumeId)
    if (entry?.status === 'awaiting-browser' && ctx.cookies.get(provider.cookieName('resume'), { signed: true }) === resumeId) {
      if (entry.resuming) {
        ctx.status = 409
        ctx.body = 'Pairing is already completing. Return to ChatLocal.'
        return
      }
      entry.resuming = true
      try {
        await next()
        if (entry.status === 'awaiting-browser' && authorizationCodes.has(ctx)) {
          await persistApproval(entry, ctx.oidc.grant, ctx.res)
        }
        if (entry.status === 'awaiting-browser' && entry.denied && ctx.status === 303) entry.status = 'consumed'
      } finally {
        entry.resuming = false
      }
    } else if (entry?.status !== 'canceled') {
      await next()
    }
    if (entry?.status === 'canceled') {
      ctx.remove('Location')
      ctx.remove('Content-Length')
      ctx.set('Cache-Control', 'no-store')
      ctx.status = 410
      ctx.body = { error: 'PAIRING_CLOSED' }
    }
  })
  provider.on('authorization.success', (ctx, result) => {
    const entry = pending.get(ctx.oidc.entities.Interaction?.uid)
    if (entry?.status === 'awaiting-browser' && ctx.oidc.grant?.jti === entry.grantId && result.code) {
      authorizationCodes.add(ctx)
    }
  })
  const handle = provider.callback()
  const activePairing = id => {
    const entry = pending.get(id)
    return entry && entry.expiry > Date.now() ? entry : undefined
  }

  return {
    handle,
    hasRegistration: grant => Boolean(matchesRegistration(grant, grant.clientId)),
    pendingPairings(includeCode = false) {
      const now = Date.now()
      return [...pending.values()].filter(entry => entry.status === 'pending' && entry.expiry > now)
        .map(entry => ({ ...entry.context, expiresAt: entry.expiry, ...(includeCode && { code: entry.code }) }))
    },
    pairingProgress() {
      const entry = [...pending.values()].at(-1)
      if (!entry) return null
      if (entry.status === 'consumed') return entry.denied ? 'denied' : 'completed'
      if (entry.status === 'canceled' || entry.expiry <= Date.now()) return 'expired'
      if (entry.status === 'denied') return 'denied'
      return entry.status === 'pending' ? 'waiting' : 'completing'
    },
    async clearPending() {
      const revoke = []
      for (const entry of pending.values()) {
        if (!['pending', 'approved', 'finishing', 'awaiting-browser'].includes(entry.status)) continue
        revoke.push(cancelPairing(entry))
      }
      await Promise.all(revoke)
    },
    async grantFor(authorization) {
      const match = /^Bearer ([a-zA-Z0-9_-]{20,256})$/.exec(authorization ?? '')
      if (!match) return undefined
      const token = await provider.AccessToken.find(match[1])
      if (!token || token.aud !== resource.href || !clientRedirects.has(token.clientId) ||
          !token.scopes.has(scope) || !token.grantId) return undefined
      const oauthGrant = await provider.Grant.find(token.grantId)
      if (oauthGrant?.clientId !== token.clientId) return undefined
      const grant = await workspaceGrants.find(token.grantId)
      if (!matchesRegistration(grant, token.clientId)) return undefined
      return { ...grant, clientId: token.clientId, expiresAt: Math.min(grant.expiresAt, token.exp * 1000) }
    },
    async revoke(id) {
      const grant = await workspaceGrants.find(id)
      await workspaceGrants.revokeByGrantId(id)
      return grant?.clientId
    },
    decidePairing(id, code, binding) {
      const entry = activePairing(id)
      if (entry?.status !== 'pending' || typeof code !== 'string' || !/^[a-f0-9]{24}$/.test(code) ||
          !timingSafeEqual(Buffer.from(code), Buffer.from(entry.code))) return false
      entry.status = binding ? 'approved' : 'denied'
      entry.binding = binding
      return entry.context
    },
    async pair(request, response, id, json) {
      const wantsHtml = request.headers.accept?.includes('text/html')
      const entry = activePairing(id)
      if (wantsHtml && request.method !== 'GET' && (request.method !== 'POST' || request.headers.origin !== resource.origin)) {
        return json(response, 403, { error: 'ORIGIN_DENIED' })
      }
      let details
      try {
        details = await provider.interactionDetails(request, response)
      } catch {
        if (wantsHtml) {
          const verified = provider.createContext(request, response).cookies
            .get(provider.cookieName('interaction'), { signed: true }) === id
          if (verified && entry?.status === 'consumed') {
            if (request.method === 'POST') return pairingRedirect(response, id)
            return pairingPage(response, 200, entry.denied ? 'Pairing denied' : 'Pairing completed',
              '<p>Return to your OAuth client. Start a fresh connection there if it still needs access.</p>')
          }
          return pairingPage(response, 410, 'Pairing expired',
            '<p>Start a fresh connection from your OAuth client.</p>')
        }
        return json(response, 404, { error: 'PAIRING_UNKNOWN' })
      }
      if (details.uid !== id || details.prompt.name !== 'chatlocal' ||
          details.params.resource !== resource.href || details.params.scope !== scope) {
        return json(response, 404, { error: 'PAIRING_UNKNOWN' })
      }
      if (wantsHtml && entry?.status === 'awaiting-browser') {
        return request.method === 'POST' ? pairingRedirect(response, id) : continueInBrowser(response, entry.resumePath)
      }
      if (wantsHtml && entry?.status === 'finishing') {
        if (request.method === 'POST') return pairingRedirect(response, id)
        return pairingPage(response, 409, 'Completing pairing', '<p>Return to ChatLocal or refresh this page.</p>')
      }
      if (wantsHtml && entry?.status === 'canceled') {
        return pairingPage(response, 410, 'Pairing expired', '<p>Start a fresh connection from your OAuth client.</p>')
      }
      if (['finishing', 'awaiting-browser', 'consumed', 'canceled'].includes(entry?.status)) {
        return json(response, 410, { error: 'PAIRING_CLOSED' })
      }
      if (request.method === 'GET') {
        for (const [key, value] of pending) if (value.expiry <= Date.now()) pending.delete(key)
        if (!entry && pending.size >= 32) return json(response, 429, { error: 'PAIRING_LIMIT' })
        const pairing = entry ?? {
          status: 'pending',
          context: {
            id, clientId: details.params.client_id, registration: 'local',
            redirectOrigin: new URL(details.params.redirect_uri).origin, scope,
          },
          code: randomBytes(12).toString('hex'),
          expiry: Math.min(details.exp * 1000, Date.now() + pairingLifetime * 1000),
        }
        pending.set(id, pairing)
        const redirect = pairing.context.redirectOrigin
        if (wantsHtml) return renderPairing(response, pairing, pairing.status === 'pending' && request.url.endsWith('?waiting=1') ? 409 : 200)
        if (pairing.status !== 'pending') return json(response, 200, { id, status: pairing.status })
        return json(response, 200, { id, code: pairing.code, clientId: pairing.context.clientId, redirect })
      }
      if (request.method !== 'POST' || request.headers.origin !== resource.origin) {
        return json(response, 403, { error: 'ORIGIN_DENIED' })
      }
      if (!entry || !['approved', 'denied'].includes(entry.status)) {
        if (wantsHtml && entry?.status === 'pending') return pairingRedirect(response, id, true)
        return json(response, 409, { error: 'APPROVAL_REQUIRED' })
      }
      const denied = entry.status === 'denied'
      entry.denied = denied
      entry.status = denied && !wantsHtml ? 'consumed' : 'finishing'
      if (denied && !wantsHtml) return provider.interactionFinished(request, response, { error: 'access_denied' })
      const grant = new provider.Grant({
        accountId: owner, clientId: details.params.client_id,
        expiresIn: Math.max(1, Math.ceil((entry.expiry - Date.now()) / 1000)),
      })
      grant.addResourceScope(resource.href, scope)
      const canFinish = () => entry.status === 'finishing' && Date.now() < entry.expiry && !response.destroyed
      let returnTo
      try {
        if (!denied) entry.grantId = await grant.save()
        if (canFinish()) {
          returnTo = await provider.interactionResult(request, response, denied ? { error: 'access_denied' } : {
            login: { accountId: owner, remember: false },
            consent: { grantId: entry.grantId },
            chatlocal: true,
          })
        }
      } finally {
        if (wantsHtml && returnTo !== resource.origin + '/auth/' + id) returnTo = undefined
        if (!returnTo || !canFinish()) {
          returnTo = undefined
          await cancelPairing(entry)
          await details.destroy()
        }
      }
      if (response.destroyed) return
      if (!returnTo) return json(response, 410, { error: 'PAIRING_CLOSED' })
      entry.status = 'awaiting-browser'
      entry.resumePath = '/auth/' + id
      entry.redirectDigest = fingerprintRedirect(details.params.redirect_uri)
      if (wantsHtml) return pairingRedirect(response, id)
      return response.writeHead(303, { Location: returnTo, 'Content-Length': '0' }).end()
    },
  }
}
