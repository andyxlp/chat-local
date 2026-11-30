import { randomBytes, timingSafeEqual } from 'node:crypto'
import { once } from 'node:events'
import { chmod, lstat } from 'node:fs/promises'
import { createServer } from 'node:http'
import { isAbsolute, join } from 'node:path'
import { createIssuer } from './auth/issuer.mjs'
import { openOAuthStore } from './auth/store.mjs'
import { assertPrivateState, openWorkspace, recoverStagedWrites } from './files/workspace.mjs'
import { acquireControlLease } from './state/control-lease.mjs'
import { workspaceDenial } from './policy/workspace.mjs'
import { createCommandApprovals } from './policy/command-approvals.mjs'
import { runForegroundCommand } from './execution/foreground.mjs'
import { createJobRegistry } from './execution/jobs.mjs'
import { createPublicFetch } from './network/public-fetch.mjs'

function listen(server, options) {
  server.listen(options)
  return once(server, 'listening')
}

function close(server) {
  if (!server.listening) return Promise.resolve()
  return new Promise((resolve, reject) => {
    server.close(error => error ? reject(error) : resolve())
    server.closeAllConnections()
  })
}

function json(response, status, body) {
  response.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  }).end(JSON.stringify(body))
}

const maxControlBody = 2048
const maxOAuthFormBody = 56 * 1024 // Matches the pinned provider's streaming form limit.
const maxActiveTokenRequests = 8
const maxActiveMcpRequests = 16
const maxActiveMcpRequestsPerClient = 4

class ControlBodyTooLarge extends Error {}

async function body(request) {
  if (Number(request.headers['content-length']) > maxControlBody) throw new ControlBodyTooLarge()
  const chunks = []
  let bytes = 0
  for await (const chunk of request.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > maxControlBody) throw new ControlBodyTooLarge()
    chunks.push(chunk)
  }
  return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(Buffer.concat(chunks, bytes)))
}

export function startLocalAlpha(stateDirectory, options) {
  return startAlpha(stateDirectory, options, false)
}

export function startSyntheticLocalAlpha(stateDirectory, options) {
  return startAlpha(stateDirectory, options, true)
}

async function startAlpha(statePath, { client, workspace: workspacePath, port = 0, publicOrigin } = {}, synthetic) {
  if (publicOrigin !== undefined) {
    const origin = new URL(publicOrigin)
    if (origin.protocol !== 'https:' || origin.origin !== publicOrigin || !client) {
      throw new Error('Funnel requires a canonical HTTPS origin and a local OAuth registration')
    }
  }
  const directory = await lstat(statePath, { bigint: true })
  if (!directory.isDirectory() || directory.uid !== BigInt(process.getuid()) || (directory.mode & 0o777n) !== 0o700n) {
    throw new Error('State directory must be owned by the current user with mode 0700')
  }
  const stateArgs = await assertPrivateState(statePath, directory)
  const [stateDirectory] = stateArgs
  const controlAuthorization = 'Bearer ' + randomBytes(32).toString('hex')
  const controlCredential = Buffer.from(controlAuthorization)
  let workspace
  let publicationWorkspaceId
  const state = { remoteEnabled: false, mode: 'review', workspaceId: null }
  const canPublishIn = candidate => Boolean(candidate?.canPublish && (!synthetic || candidate.id === publicationWorkspaceId))
  const filePublicationEnabled = () => state.remoteEnabled && state.mode === 'edit' && canPublishIn(workspace)
  const selectWorkspace = path => openWorkspace(path, stateDirectory, { stagingJournal: store.stagingJournal, stateArgs })
  async function resolveWorkspace(selection) {
    if (!selection) return undefined
    const candidate = await selectWorkspace(selection.path).catch(() => undefined)
    return candidate?.id === selection.id ? candidate : undefined
  }
  async function workspaceAvailable(id) {
    const selected = workspace
    if (!state.remoteEnabled || !selected || selected.id !== id) return false
    const available = await resolveWorkspace({ path: selected.canonicalPath, id })
    return Boolean(available && workspace === selected && state.remoteEnabled)
  }
  let pause = new AbortController()
  let modeRevision = 0
  let workspaceRevision = 0
  const approvals = createCommandApprovals()
  const jobs = createJobRegistry()
  const fetchPublic = createPublicFetch()
  let fetchPermission
  let fetchRunning = false
  function disableFetch() {
    fetchPermission?.controller.abort()
    fetchPermission = undefined
  }
  let runWindow
  let foregroundRunning = false
  function closeRunWindow() {
    clearTimeout(runWindow?.timer)
    runWindow = undefined
    approvals.owner.clear()
    void jobs.stopAll()
  }
  const runTimeRemaining = () => runWindow
    ? Math.min(runWindow.expiresAt - Date.now(), runWindow.deadline - performance.now()) : 0
  function commandBinding(grant) {
    const remaining = runTimeRemaining()
    if (state.mode !== 'run' || !state.remoteEnabled || remaining <= 0 ||
        runWindow?.grantId !== grant.grantId || workspace?.id !== grant.workspaceId) return undefined
    return { ...grant, generation: runWindow.generation,
      expiresAt: Math.min(grant.expiresAt, Date.now() + Math.floor(remaining)) }
  }
  const activeByGrant = new Map()
  const activeByClient = new Map()
  const pendingWorkspaceOperations = new Set()
  let activeRequests = 0
  function endRunForGrant(id) {
    for (const controller of activeByGrant.get(id) ?? []) controller.abort()
    if (runWindow?.grantId === id) {
      closeRunWindow()
      disableFetch()
      modeRevision++
      state.mode = 'edit'
    }
  }
  function cancelGrant(id) {
    approvals.owner.revoke(id)
    void jobs.revoke(id)
    if (fetchPermission?.grantId === id) disableFetch()
    endRunForGrant(id)
  }
  function trackGrant({ grantId: id, clientId, expiresAt }, response) {
    const clientRequests = activeByClient.get(clientId) ?? 0
    if (activeRequests >= maxActiveMcpRequests || clientRequests >= maxActiveMcpRequestsPerClient) return
    const controller = new AbortController()
    const active = activeByGrant.get(id) ?? new Set()
    active.add(controller)
    activeByGrant.set(id, active)
    activeByClient.set(clientId, clientRequests + 1)
    activeRequests++
    const signal = AbortSignal.any([pause.signal, controller.signal])
    const disconnect = () => response.destroy()
    const expires = setTimeout(() => controller.abort(), Math.max(0, expiresAt - Date.now()))
    expires.unref()
    signal.addEventListener('abort', disconnect, { once: true })
    let responseClosed = false
    let operations = 0
    function releaseIfSettled() {
      // A disconnected request still owns its slot while its file operations settle.
      if (!responseClosed || operations) return
      const remaining = activeByClient.get(clientId) - 1
      if (remaining) activeByClient.set(clientId, remaining)
      else activeByClient.delete(clientId)
      activeRequests--
    }
    response.once('close', () => {
      clearTimeout(expires)
      signal.removeEventListener('abort', disconnect)
      active.delete(controller)
      if (!active.size) activeByGrant.delete(id)
      controller.abort()
      responseClosed = true
      releaseIfSettled()
    })
    return {
      signal,
      async trackOperation(operation) {
        signal.throwIfAborted()
        operations++
        const pending = operation()
        pendingWorkspaceOperations.add(pending)
        try {
          return await pending
        } finally {
          pendingWorkspaceOperations.delete(pending)
          operations--
          releaseIfSettled()
        }
      },
    }
  }
  function setMode(mode) {
    modeRevision++
    const cancelsAccess = mode === 'off' || state.mode === 'run' || (state.mode === 'edit' && mode !== 'edit')
    closeRunWindow()
    disableFetch()
    state.remoteEnabled = mode !== 'off'
    state.mode = mode === 'off' ? 'review' : mode
    if (cancelsAccess) {
      pause.abort()
      pause = new AbortController()
      return issuer?.clearPending()
    }
  }
  const limits = {
    maxHeaderSize: 8192, requestTimeout: 10_000, headersTimeout: 5000, keepAliveTimeout: 1000,
    connectionsCheckingInterval: 1000,
  }
  let issuer
  let store
  let resource
  let lastToolCall = null
  const connectionStatus = () => {
    const grants = store.listGrants().filter(grant => grant.workspaceId === state.workspaceId &&
      issuer.hasRegistration(grant))
    const activity = grants.some(grant => grant.grantId === lastToolCall?.grantId) ? lastToolCall.activity : null
    return {
      daemon: 'ready',
      endpoint: resource.href,
      tunnel: { provider: 'tailscale-funnel', publicReachability: 'unverified' },
      authorization: {
        activeGrants: grants.length,
        pendingPairings: issuer.pendingPairings().length,
      },
      clientActivity: activity,
    }
  }
  let authorizationWindowEnds = 0
  let authorizationStarts = 0
  let activeTokenRequests = 0
  const pendingHttpHandlers = new Set()
  let stopping = false
  function trackedHandler(handler) {
    return (request, response) => {
      if (stopping) return response.destroy()
      const pending = handler(request, response)
      pendingHttpHandlers.add(pending)
      void pending.catch(() => response.destroy()).finally(() => pendingHttpHandlers.delete(pending))
    }
  }
  const control = createServer(limits, trackedHandler(async (request, response) => {
    if (request.headers.host !== 'localhost' || request.headers.origin !== undefined ||
        request.headers['sec-fetch-site'] !== undefined) {
      return json(response, 403, { error: 'ORIGIN_DENIED' })
    }
    const presented = Buffer.from(request.headers.authorization ?? '')
    if (presented.length !== controlCredential.length || !timingSafeEqual(presented, controlCredential)) {
      return json(response, 401, { error: 'AUTH_REQUIRED' })
    }
    if (request.url === '/status' && request.method === 'GET') {
      return json(response, 200, { ...state, filePublicationEnabled: filePublicationEnabled(), publicFetchEnabled: Boolean(fetchPermission),
        ...(publicOrigin && { connection: connectionStatus() }),
        ...(runTimeRemaining() > 0 && { runExpiresAt: runWindow.expiresAt, jobsEnabled: runWindow.jobsEnabled }) })
    }
    if (request.url === '/workspace' && request.method === 'GET') {
      try {
        const revision = workspaceRevision
        const remembered = store.workspaceSelection()
        const selected = workspace
        const choice = selected ? { path: selected.canonicalPath, id: selected.id } : remembered
        const available = Boolean(await resolveWorkspace(choice))
        if (response.destroyed) return
        if (workspaceRevision !== revision || workspace !== selected) {
          return json(response, 409, { error: 'CONTROL_REJECTED' })
        }
        return json(response, 200, {
          path: choice?.path ?? null,
          selected: Boolean(selected),
          remembered: Boolean(choice && choice.id === remembered?.id),
          available,
        })
      } catch {
        return json(response, 503, { error: 'WORKSPACE_UNAVAILABLE' })
      }
    }
    if (request.url === '/diagnostics' && request.method === 'GET') {
      try {
        const { events, degraded } = store.activity.history()
        return json(response, 200, {
          format: 1,
          service: {
            listener: 'loopback',
            mode: state.remoteEnabled ? state.mode : 'off',
            workspaceSelected: state.workspaceId !== null,
            filePublicationEnabled: filePublicationEnabled(),
            publicFetchEnabled: Boolean(fetchPermission),
          },
          runtime: { node: process.version, platform: process.platform, arch: process.arch },
          oauth: { configured: Boolean(issuer), activeGrants: store.listGrants().length },
          activity: { available: true, degraded, events: events.length },
        })
      } catch {
        return json(response, 503, { error: 'DIAGNOSTICS_UNAVAILABLE' })
      }
    }
    if (request.url === '/activity' && request.method === 'GET') {
      try {
        return json(response, 200, store.activity.history())
      } catch {
        return json(response, 503, { error: 'ACTIVITY_UNAVAILABLE' })
      }
    }
    if (request.url === '/activity/clear' && request.method === 'POST') {
      try {
        store.activity.clear()
        return response.writeHead(204).end()
      } catch {
        return json(response, 503, { error: 'ACTIVITY_UNAVAILABLE' })
      }
    }
    if (request.url === '/pairings' && request.method === 'GET') {
      return json(response, 200, issuer?.pendingPairings() ?? [])
    }
    if (request.url === '/pairing-challenges' && request.method === 'GET') {
      return json(response, 200, {
        pending: issuer?.pendingPairings(true) ?? [], phase: issuer?.pairingProgress() ?? null,
      })
    }
    if (request.url === '/command-approvals' && request.method === 'GET') {
      return json(response, 200, runTimeRemaining() > 0 ? approvals.owner.pending() : [])
    }
    if (request.url === '/jobs' && request.method === 'GET') return json(response, 200, jobs.owner.list(0, 64))
    if (request.url === '/grants' && request.method === 'GET') {
      try {
        return json(response, 200, store?.listGrants() ?? [])
      } catch {
        return json(response, 500, { error: 'AUTH_UNAVAILABLE' })
      }
    }
    if (request.method === 'POST' && ['/mode', '/approve', '/deny', '/revoke', '/workspace', '/command-decide',
      '/jobs-toggle', '/job-stop', '/fetch-toggle'].includes(request.url)) {
      try {
        const input = await body(request)
        if (stopping || response.destroyed) return
        if (request.url === '/fetch-toggle' && typeof input.enabled === 'boolean') {
          if (input.enabled) {
            const grant = store.listGrants().find(entry => entry.grantId === input.grantId)
            if (workspaceDenial({ grant, state, workspaceId: workspace?.id, capability: 'read', now: Date.now() })) {
              return json(response, 409, { error: 'CONTROL_REJECTED' })
            }
            if (fetchPermission?.grantId !== grant.grantId) {
              disableFetch()
              fetchPermission = { grantId: grant.grantId, controller: new AbortController() }
            }
          } else disableFetch()
          store.activity.record(input.enabled ? 'fetch_enable' : 'fetch_disable', 'success')
          return response.writeHead(204).end()
        }
        if (request.url === '/jobs-toggle' && typeof input.enabled === 'boolean' && runTimeRemaining() > 0) {
          runWindow.jobsEnabled = input.enabled
          if (!input.enabled) {
            approvals.owner.clearTool('start_job')
            void jobs.stopAll()
          }
          store.activity.record(input.enabled ? 'jobs_enable' : 'jobs_disable', 'success')
          return response.writeHead(204).end()
        }
        if (request.url === '/job-stop') {
          const job = jobs.owner.stop(input.id)
          if (!job) return json(response, 404, { error: 'JOB_UNKNOWN' })
          store.activity.record('job_stop_local', 'success')
          return json(response, 200, job)
        }
        if (request.url === '/workspace') {
          try {
            if (input.path !== null && (typeof input.path !== 'string' || !isAbsolute(input.path))) {
              return json(response, 400, { error: 'INVALID_WORKSPACE' })
            }
            const revision = ++workspaceRevision
            const selected = input.path === null ? undefined : await selectWorkspace(input.path)
            if (stopping || response.destroyed) return
            if (workspaceRevision !== revision) return json(response, 409, { error: 'CONTROL_REJECTED' })
            store.rememberWorkspace(selected)
            workspace = selected
            state.workspaceId = selected?.id ?? null
            await setMode('off')
            store.activity.record('workspace_select', 'success')
            return response.writeHead(204).end()
          } catch {
            store.activity.record('workspace_select', 'denied')
            return json(response, 409, { error: 'WORKSPACE_UNAVAILABLE' })
          }
        }
        if (request.url === '/command-decide') {
          const window = runWindow
          const available = input.approved !== true || (window && await workspaceAvailable(state.workspaceId))
          const decided = available && !response.destroyed && window === runWindow && runTimeRemaining() > 0 &&
            approvals.owner.decide(input.id, input.approved)
          if (decided) {
            store.activity.record(input.approved ? 'command_approve' : 'command_deny', 'success')
            return response.writeHead(204).end()
          }
        }
        if (request.url === '/mode' && ['off', 'review', 'edit', 'run'].includes(input.mode) &&
            (input.mode === 'off' || (workspace && issuer))) {
          const reducingAccess = state.remoteEnabled && input.mode === 'review' && state.mode !== 'review'
          if (input.mode !== 'off' && !reducingAccess) {
            const revision = ++modeRevision
            const available = await resolveWorkspace({ path: workspace.canonicalPath, id: workspace.id })
            // A newer mode decision, workspace change, or shutdown takes precedence.
            if (modeRevision !== revision || response.destroyed) {
              return json(response, 409, { error: 'CONTROL_REJECTED' })
            }
            if (!available) {
              await setMode('off')
              store.activity.record('mode_' + input.mode, 'denied')
              return json(response, 409, { error: 'WORKSPACE_UNAVAILABLE' })
            }
          }
          if (input.mode === 'run') {
            const grant = store.listGrants().find(entry => entry.grantId === input.grantId &&
              entry.workspaceId === workspace.id && entry.capabilities.includes('write'))
            const duration = Math.min(15 * 60_000, (grant?.expiresAt ?? 0) - Date.now())
            if (duration <= 0) return json(response, 409, { error: 'CONTROL_REJECTED' })
            const clearing = setMode('run')
            const generation = modeRevision
            const timer = setTimeout(() => {
              if (runWindow?.generation === generation) endRunForGrant(grant.grantId)
            }, duration)
            timer.unref()
            runWindow = { grantId: grant.grantId, expiresAt: Date.now() + duration,
              deadline: performance.now() + duration, generation, timer, jobsEnabled: false }
            await clearing
          } else await setMode(input.mode)
          store.activity.record('mode_' + input.mode, 'success')
          return response.writeHead(204).end()
        }
        if (request.url === '/approve' || request.url === '/deny') {
          const approve = request.url === '/approve'
          let binding
          if (approve && state.remoteEnabled) {
            const revision = modeRevision
            const available = await resolveWorkspace({ path: workspace.canonicalPath, id: workspace.id })
            if (response.destroyed) return
            if (modeRevision !== revision) return json(response, 409, { error: 'CONTROL_REJECTED' })
            if (!available) {
              await setMode('off')
              store.activity.record('pairing_approve', 'denied')
              return json(response, 409, { error: 'WORKSPACE_UNAVAILABLE' })
            }
            binding = {
              workspaceId: available.id,
              capabilities: state.mode === 'review' ? ['read'] : ['read', 'write'],
            }
          }
          const decided = (!approve || binding) && issuer?.decidePairing(input.id, input.code, binding)
          store.activity.record(approve ? 'pairing_approve' : 'pairing_deny',
            decided ? 'success' : 'denied', decided?.clientId)
          if (decided) return response.writeHead(204).end()
        }
        if (request.url === '/revoke' && issuer && typeof input.grantId === 'string' &&
            /^[a-zA-Z0-9_-]{20,256}$/.test(input.grantId)) {
          const clientId = await issuer.revoke(input.grantId)
          store.activity.record('grant_revoke', 'success', clientId)
          return response.writeHead(204).end()
        }
        return json(response, 409, { error: 'CONTROL_REJECTED' })
      } catch (error) {
        if (error instanceof ControlBodyTooLarge) {
          response.setHeader('Connection', 'close')
          return json(response, 413, { error: 'REQUEST_TOO_LARGE' })
        }
        return json(response, 400, { error: 'INVALID_REQUEST' })
      }
    }
    return json(response, 404, { error: 'NOT_FOUND' })
  }))
  const mcp = createServer(limits, trackedHandler(async (request, response) => {
    const headers = request.headers
    if (!resource || headers.host !== resource.host || request.headersDistinct.host?.length !== 1) {
      return json(response, 403, { error: 'HOST_DENIED' })
    }
    if (!request.url.startsWith('/') || request.url.startsWith('//')) {
      return json(response, 400, { error: 'INVALID_REQUEST' })
    }
    if (publicOrigin) {
      if (headers.origin !== undefined && headers.origin !== publicOrigin) {
        return json(response, 403, { error: 'ORIGIN_DENIED' })
      }
      // Funnel preserves Host and terminates HTTPS before the loopback hop.
      // Supply only our configured scheme to the provider's Koa proxy mode.
      for (const name of Object.keys(headers)) {
        if (name === 'forwarded' || name.startsWith('x-forwarded-')) delete headers[name]
      }
      headers['x-forwarded-proto'] = 'https'
    }
    const path = request.url.split('?')[0]
    let failure = 'AUTH_UNAVAILABLE'
    try {
      if (issuer && (path === '/token' || path === '/token/revocation') && request.method === 'POST') {
        if (Number(request.headers['content-length']) > maxOAuthFormBody) {
          response.setHeader('Connection', 'close')
          return json(response, 413, { error: 'invalid_request' })
        }
        if (activeTokenRequests >= maxActiveTokenRequests) {
          response.setHeader('Connection', 'close')
          response.setHeader('Retry-After', '1')
          return json(response, 429, { error: 'temporarily_unavailable' })
        }
        activeTokenRequests++
        try {
          return await issuer.handle(request, response)
        } finally {
          activeTokenRequests--
        }
      }
      if (issuer && path === '/auth') {
        const now = performance.now()
        if (now >= authorizationWindowEnds) {
          authorizationStarts = 0
          authorizationWindowEnds = now + 60_000
        }
        if (authorizationStarts >= 20) {
          response.setHeader('Retry-After', Math.ceil((authorizationWindowEnds - now) / 1000))
          return json(response, 429, { error: 'AUTH_RATE_LIMIT' })
        }
        authorizationStarts++
      }
      if (issuer && path === '/.well-known/oauth-protected-resource/mcp') {
        return json(response, 200, {
          resource: resource.href, authorization_servers: [resource.origin],
          scopes_supported: ['workspace'], bearer_methods_supported: ['header'],
        })
      }
      if (issuer && /^\/pair\/[a-zA-Z0-9_-]+$/.test(path)) {
        return await issuer.pair(request, response, path.slice(6), json)
      }
      if (issuer && (['/auth', '/token', '/.well-known/oauth-authorization-server'].includes(path) ||
          /^\/auth\/[a-zA-Z0-9_-]+$/.test(path))) return await issuer.handle(request, response)
      failure = 'MCP_UNAVAILABLE'
      if (request.url !== '/mcp') return json(response, 404, { error: 'NOT_FOUND' })
      if (request.headers.origin !== undefined && request.headers.origin !== resource.origin) {
        return json(response, 403, { error: 'ORIGIN_DENIED' })
      }
      const grant = await issuer?.grantFor(request.headers.authorization)
      if (response.destroyed) return
      if (!grant) {
        const discovery = issuer ? ` resource_metadata="${resource.origin}/.well-known/oauth-protected-resource/mcp"` : ''
        const scope = publicOrigin ? ', scope="workspace"' : ''
        response.setHeader('WWW-Authenticate', 'Bearer' + discovery + scope)
        return json(response, 401, { error: 'AUTH_REQUIRED' })
      }
      const denial = workspaceDenial({
        grant, state, workspaceId: workspace?.id, capability: 'read', now: Date.now(),
      })
      if (denial) return json(response, 403, { error: denial })
      const selected = workspace
      const admitted = trackGrant(grant, response)
      if (!admitted) {
        response.setHeader('Connection', 'close')
        response.setHeader('Retry-After', '1')
        return json(response, 429, { error: 'MCP_BUSY' })
      }
      const { workspaceHandler } = await import('./files/mcp.mjs')
      const { signal, trackOperation } = admitted
      if (signal.aborted) return
      const publicationEnabled = state.mode === 'edit' && canPublishIn(selected)
      const binding = () => commandBinding(grant)
      const jobsEnabled = () => Boolean(binding() && runWindow.jobsEnabled)
      const fetchEnabled = () => fetchPermission?.grantId === grant.grantId
      function consume(current, id, action) {
        try {
          return approvals.client.consume(current, id, action)
        } catch (error) {
          if (error instanceof TypeError) return false
          throw error
        }
      }
      const commands = {
        client: approvals.client, binding, jobsEnabled,
        async execute(action, id, executionSignal) {
          const current = binding()
          if (!current) return { code: 'RUN_REQUIRED' }
          if (foregroundRunning) return { code: 'COMMAND_BUSY' }
          const remaining = current.expiresAt - Date.now()
          if (remaining <= 0 || executionSignal.aborted) return { code: 'RUN_REQUIRED' }
          if (!consume(current, id, action)) return { code: 'APPROVAL_REJECTED' }
          foregroundRunning = true
          try {
            response.setTimeout(Math.max(10_000, Math.min(action.timeoutMs, remaining) + 2000))
            const lifetime = AbortSignal.any([executionSignal, AbortSignal.timeout(remaining)])
            return await runForegroundCommand(selected, action, lifetime)
          } finally {
            foregroundRunning = false
          }
        },
        startJob(action, id, executionSignal) {
          const current = binding()
          if (!current || executionSignal.aborted) return { code: 'RUN_REQUIRED' }
          if (!runWindow.jobsEnabled) return { code: 'JOBS_DISABLED' }
          return jobs.start(current, selected, action, () => consume(current, id, action))
        },
        jobStatus: (id, cursor) => jobs.status(grant, id, cursor),
        listJobs: (offset, limit) => jobs.list(grant, offset, limit),
        stopJob: id => jobs.stop(grant, id),
      }
      async function fetchUrl(url, operationSignal) {
        const permission = fetchPermission
        if (!fetchEnabled()) return { code: 'FETCH_DISABLED' }
        if (fetchRunning) return { code: 'FETCH_BUSY' }
        fetchRunning = true
        const lifetime = AbortSignal.any([operationSignal, permission.controller.signal])
        try {
          await selected.info('.', lifetime)
          return await fetchPublic(url, lifetime)
        } finally {
          fetchRunning = false
        }
      }
      const toolActivity = {
        record(operation, outcome, clientId) {
          lastToolCall = { grantId: grant.grantId, activity: { operation, outcome, time: Date.now() } }
          store.activity.record(operation, outcome, clientId)
        },
      }
      return await workspaceHandler(selected, grant, state, signal, toolActivity, trackOperation,
        { publicationEnabled, commands, fetchEnabled, fetchUrl, tunneled: Boolean(publicOrigin) })(request, response)
    } catch {
      if (response.headersSent || response.destroyed) return response.destroy()
      return json(response, 500, { error: failure })
    }
  }))
  control.maxConnections = 8
  mcp.maxConnections = 32
  control.setTimeout(10_000, socket => socket.destroy())
  mcp.setTimeout(10_000, socket => socket.destroy())
  const socketPath = join(stateDirectory, 'control.sock')
  if (Buffer.byteLength(socketPath) >= 104) throw new Error('Control socket path exceeds macOS limit')
  const releaseControl = await acquireControlLease(stateDirectory, socketPath)
  let loopbackUrl
  try {
    store = openOAuthStore(join(stateDirectory, 'oauth.sqlite'), cancelGrant)
    await recoverStagedWrites(stateArgs, store.stagingJournal)
    workspace = workspacePath ? await selectWorkspace(workspacePath) : await resolveWorkspace(store.workspaceSelection())
    if (synthetic && workspacePath) publicationWorkspaceId = workspace.id
    state.workspaceId = workspace?.id ?? null
    await listen(control, { path: socketPath })
    await chmod(socketPath, 0o600)
    await listen(mcp, { port, host: '127.0.0.1' })
    loopbackUrl = new URL(`http://127.0.0.1:${mcp.address().port}/mcp`)
    resource = publicOrigin ? new URL('/mcp', publicOrigin) : loopbackUrl
    if (client) issuer = createIssuer(resource, client, store.Adapter, workspaceAvailable)
    store.bindPublicOrigin(publicOrigin)
  } catch (error) {
    try {
      stopping = true
      await Promise.allSettled([close(control), close(mcp)])
      await Promise.allSettled(pendingHttpHandlers)
      store?.close()
    } finally {
      releaseControl()
    }
    throw error
  }
  let closing
  return {
    controlAuthorization,
    controlSocketPath: socketPath,
    mcpUrl: new URL(resource),
    loopbackUrl: new URL(loopbackUrl),
    close() {
      closing ??= (async () => {
        stopping = true
        try {
          const results = await Promise.allSettled([setMode('off'), jobs.stopAll(), close(control), close(mcp)])
          // The transport can unwind before a canceled tool finishes native cleanup.
          await Promise.allSettled([...pendingHttpHandlers, ...pendingWorkspaceOperations])
          store.close()
          const failed = results.find(result => result.status === 'rejected')
          if (failed) throw failed.reason
        } finally {
          releaseControl()
        }
      })()
      return closing
    },
  }
}
