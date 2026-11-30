import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { lstat, mkdir, mkdtemp, open, realpath, rm, writeFile } from 'node:fs/promises'
import { constants } from 'node:fs'
import { join } from 'node:path'
import { homedir, tmpdir } from 'node:os'
import { createInterface } from 'node:readline'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { startLocalAlpha } from '../../src/core/local-alpha.mjs'
import { requestControl } from '../../src/cli/control.mjs'
import { pairSyntheticClient, fixtureRedirect } from '../../scripts/synthetic-oauth.mjs'

const tailscale = '/Applications/Tailscale.app/Contents/MacOS/tailscale'
const run = promisify(execFile)
const port = 47382
const target = 'http://127.0.0.1:' + port
const fixtureText = 'ChatLocal candidate test file.\n'
const stableCallback = 'https://chatgpt.com/connector_platform_oauth_redirect'
const fixtureName = 'sample.txt'
const root = process.argv[2]
const emit = payload => process.stdout.write(JSON.stringify(payload) + '\n')
const input = createInterface({ input: process.stdin, terminal: false })
let service, tunnel, tunnelID, workspace, fixture, demoFixture, profile, registration, origin
let demoEpoch = 0, decision, verified = false, paused = false, tunnelReady = false, closing
let browserState = 'off'
let note = ''
const lifecycle = new AbortController()
const stateError = message => Object.assign(new Error(message), { display: true })

async function privateDirectory(path) {
  await mkdir(path, { mode: 0o700 }).catch(error => {
    if (error.code !== 'EEXIST') throw error
  })
  const info = await lstat(path)
  if (!info.isDirectory() || info.uid !== process.getuid() || (info.mode & 0o777) !== 0o700) {
    throw stateError('ChatLocal state must be an owner-only directory. No service was opened.')
  }
  return realpath(path)
}

async function getRegistration(directory) {
  const file = join(directory, 'client.json')
  try {
    await writeFile(file, JSON.stringify({
      client_id: 'chatlocal-' + randomBytes(16).toString('hex'),
      redirect_uris: [stableCallback], token_endpoint_auth_method: 'client_secret_post',
      client_secret: randomBytes(32).toString('base64url'),
    }), { flag: 'wx', mode: 0o600 })
  } catch (error) { if (error.code !== 'EEXIST') throw error }
  const handle = await open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await handle.stat()
    if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 ||
        (info.mode & 0o777) !== 0o600 || info.size > 2048) throw stateError('OAuth registration is not private.')
    const data = Buffer.alloc(2049)
    const { bytesRead } = await handle.read(data, 0, data.length, 0)
    if (bytesRead !== info.size) throw stateError('OAuth registration changed during read.')
    return JSON.parse(data.subarray(0,bytesRead).toString('utf8'))
  } finally { await handle.close() }
}

async function control(path, payload) {
  const reply = await requestControl(service.controlSocketPath, service.controlAuthorization, path, payload)
  if (reply.status >= 400) throw stateError('ChatLocal rejected this local action. Refresh and check the active folder or request.')
  return reply.body ? JSON.parse(reply.body) : undefined
}

async function ts(args) {
  try {
    const r = await run(tailscale, args, { timeout: 3500, maxBuffer: 256 * 1024 })
    return JSON.parse(r.stdout)
  } catch {
    throw stateError('Open the official Tailscale app and sign in to your tailnet, then retry. ChatLocal has not opened a route.')
  }
}

function routes(config) {
  return [config, ...Object.values(config?.Foreground ?? {})]
}

async function tunnelSource() {
  const [status, config] = await Promise.all([ts(['status','--json','--peers=false']), ts(['funnel','status','--json'])])
  const host = status.Self?.DNSName?.replace(/\.$/, '')
  const caps = new Set([...(status.Self?.Capabilities ?? []), ...Object.keys(status.Self?.CapMap ?? {})])
  if (status.BackendState !== 'Running' || !host?.endsWith('.ts.net')) {
    throw stateError('Sign in to Tailscale and enable MagicDNS. Then retry.')
  }
  if (!status.CertDomains?.includes(host) || !caps.has('funnel')) {
    throw stateError('Enable HTTPS certificates and allow Funnel for this Mac in the Tailscale admin console. Then retry.')
  }
  if (routes(config).some(entry => entry?.TCP?.['443'] || entry?.Web?.[host+':443'] || entry?.AllowFunnel?.[host+':443'])) {
    throw stateError('Port 443 is already configured in Tailscale. Stop that route yourself before starting ChatLocal.')
  }
  return 'https://' + host
}

async function stopRoute() {
  tunnelReady = false
  const owned = tunnel
  const id = tunnelID
  tunnelID = undefined
  tunnel = undefined
  if (!owned) return
  if (owned.exitCode === null && owned.signalCode === null) {
    const exited = once(owned, 'exit').catch(() => {})
    owned.kill('SIGINT')
    if (!await Promise.race([exited.then(() => true), delay(3000, false, { ref: false })])) {
      owned.kill('SIGTERM')
      await Promise.race([exited, delay(1500)])
    }
  }
  if (id) {
    try {
      const config = await ts(['funnel','status','--json'])
      if (config?.Foreground?.[id]) note = 'Remote access is off. Tailscale still reports the owned route.'
    } catch { note = 'Remote access is off. ChatLocal could not verify Funnel shutdown.' }
  }
}

async function closeService() {
  demoEpoch++
  decision?.(false)
  decision = undefined
  if (service) await control('/mode', { mode: 'off' }).catch(() => {})
  await stopRoute()
  const current = service
  service = undefined
  await current?.close()
  if (profile) { await rm(profile,{recursive:true,force:true}); profile = undefined }
  origin = undefined
  demoFixture = undefined
  verified = false
  browserState = 'off'
  paused = false
}

function shutdown() {
  closing ??= Promise.resolve().then(async () => {
    lifecycle.abort()
    input.close()
    await closeService()
  })
  return closing
}

async function startRoute() {
  const check = await tunnelSource()
  if (check !== origin) throw stateError('This Mac’s HTTPS hostname changed. Stop and review the configured endpoint.')
  lifecycle.signal.throwIfAborted()
  const owned = spawn(tailscale, ['funnel','--https=443','--set-path=/',target], { stdio: 'ignore' })
  tunnel = owned
  owned.on('error', () => {})
  owned.once('exit', () => {
    if (tunnel !== owned) return
    tunnel = undefined
    tunnelReady = false
    paused = true
    if (service) void control('/mode',{mode:'off'}).catch(() => {})
    note = 'Funnel stopped. ChatLocal paused remote access.'
  })
  for (let i=0; i<8 && tunnel === owned; i++) {
    lifecycle.signal.throwIfAborted()
    const fetchSignal = AbortSignal.any([lifecycle.signal,AbortSignal.timeout(4000)])
    try {
      const config = await ts(['funnel','status','--json'])
      const authority = new URL(origin).host + ':443'
      const exact = Object.entries(config?.Foreground ?? {}).find(([,entry]) => entry?.AllowFunnel?.[authority] === true &&
        entry?.Web?.[authority]?.Handlers?.['/']?.Proxy === target)
      if (exact) {
        tunnelID = exact[0]
        const get = path => fetch(origin + path, { redirect: 'error',signal:fetchSignal })
        const [mcp, resource, issuer] = await Promise.all([get('/mcp'),get('/.well-known/oauth-protected-resource/mcp'),
          get('/.well-known/oauth-authorization-server')])
        const clientResource = await resource.json()
        const metadata = await issuer.json()
        await mcp.body?.cancel()
        if (mcp.status === 401 && mcp.headers.get('www-authenticate')?.includes(origin+'/.well-known/oauth-protected-resource/mcp') &&
            resource.ok && issuer.ok && clientResource.resource === origin+'/mcp' &&
            clientResource.authorization_servers?.includes(origin) && metadata.issuer === origin &&
            metadata.authorization_endpoint === origin+'/auth' && metadata.token_endpoint === origin+'/token' &&
            metadata.code_challenge_methods_supported?.includes('S256')) {
          if (tunnel !== owned) break
          tunnelReady = true
          return
        }
        throw stateError('HTTPS did not return the expected authorization boundaries. ChatLocal stopped its route.')
      }
    } catch (error) {
      if (error.display) throw error
    }
    await delay(800, undefined, { signal: lifecycle.signal })
  }
  throw stateError('Funnel did not pass HTTPS discovery checks. ChatLocal stopped its route.')
}

async function makeFixture() {
  const base = await privateDirectory(join(homedir(),'ChatLocal Test Folders'))
  fixture ??= await realpath(await mkdtemp(join(base,'sample-')))
  await writeFile(join(fixture,fixtureName),fixtureText,{mode:0o600,flag:'wx'}).catch(error=>{
    if (error.code!=='EEXIST') throw error
  })
  return fixture
}

function beginDemo() {
  const epoch = ++demoEpoch
  decision?.(false)
  verified = false
  browserState = 'waiting'
  void (async () => {
    const { mcpUrl } = service
    const authorization = await pairSyntheticClient({ mcpUrl, clientId: 'local-rehearsal',
      decide: () => new Promise(resolve => { decision = resolve }) })
    if (epoch !== demoEpoch || !authorization) return
    const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client')
    const client = new Client({name:'ChatLocal rehearsal',version:'1'}, {versionNegotiation:{mode:'legacy'}})
    try {
      await client.connect(new StreamableHTTPClientTransport(mcpUrl,{requestInit:{headers:{authorization}}}))
      const result = await client.callTool({name:'read_file', arguments:{path:fixtureName}})
      if (epoch !== demoEpoch) return
      verified = !result.isError && result.content[0]?.text === fixtureText
      browserState = verified ? 'completed' : 'failed'
      note = verified ? 'Verified sample.txt through MCP.' : 'Read did not match the synthetic fixture.'
    } finally { await client.close() }
  })().catch(() => {
    if (epoch === demoEpoch) { browserState = 'expired'; note = 'Pairing ended. Pause and resume to start a fresh rehearsal.' }
  })
}

async function start(kind) {
  if (service || !workspace) throw stateError('Choose a folder or stop the current session first.')
  if (kind === 'demo') {
    if (workspace !== fixture) {
      throw stateError('Select the test folder created by ChatLocal for the local rehearsal.')
    }
    profile = await mkdtemp(join(tmpdir(),'chatlocal-app-'))
    demoFixture = workspace
    service = await startLocalAlpha(profile,{workspace,client:{client_id:'local-rehearsal',
      redirect_uris:[fixtureRedirect],token_endpoint_auth_method:'none'}})
  } else {
    origin = await tunnelSource()
    const state = await privateDirectory(join(root,'service'))
    registration = await getRegistration(state)
    service = await startLocalAlpha(state,{workspace,client:registration,port,publicOrigin:origin})
    await startRoute()
  }
  lifecycle.signal.throwIfAborted()
  await control('/mode',{mode:'review'})
  if (kind === 'demo') beginDemo()
  else browserState = 'waiting'
}

async function snapshot() {
  let pending = []
  let granted = false
  let hostedReadObserved = false
  if (service) {
    const pairing = await control('/pairing-challenges')
    pending = pairing.pending
    const status = await control('/status')
    if (origin) {
      granted = status.connection?.authorization.activeGrants > 0
      if (!paused && pairing.phase) browserState = pairing.phase
      const activity = status.connection?.clientActivity
      hostedReadObserved = granted && !paused && activity?.operation === 'read_file' && activity.outcome === 'success'
    } else {
      granted = (await control('/grants')).some(grant => grant.workspaceId === status.workspaceId &&
        grant.clientId === 'local-rehearsal')
    }
  }
  return { workspace, fixture, ready: !!service, paused, tunnelReady, test: !!demoFixture,
    endpoint: origin && origin+'/mcp', clientId: registration?.client_id, callback: registration?.redirect_uris[0],
    phase: browserState, note, verified, hostedReadObserved, pending, granted }
}

async function handle(command) {
  switch(command.action) {
    case 'fixture': await makeFixture(); break
    case 'folder':
      if (service || typeof command.path !== 'string') throw stateError('Stop the session before changing folders.')
      workspace = await realpath(command.path)
      verified = false
      break
    case 'demo':
    case 'hosted':
      note = ''
      try { await start(command.action) }
      catch (error) { await closeService(); throw error }
      break
    case 'pause':
      if (!service) break
      demoEpoch++
      await control('/mode',{mode:'off'})
      decision?.(false)
      decision = undefined
      await stopRoute()
      paused = true
      break
    case 'resume':
      if (!service || !paused) break
      if (origin) {
        try { await startRoute() } catch (error) { await stopRoute(); throw error }
      }
      await control('/mode',{mode:'review'})
      paused = false
      if (demoFixture && !verified) beginDemo()
      break
    case 'approve':
    case 'deny': {
      if (paused || !service) throw stateError('Start Review before deciding.')
      const current = (await control('/pairing-challenges')).pending.find(entry => entry.id===command.request &&
        entry.expiresAt>Date.now() && entry.code===command.code)
      if (!current) throw stateError('This request expired or changed. Start a fresh connection.')
      const approve = command.action === 'approve'
      await control('/'+command.action,{id:current.id,code:current.code})
      browserState = approve ? 'completing' : 'denied'
      decision?.(approve)
      decision = undefined
      break
    }
    case 'secret':
      if (!registration || !origin) throw stateError('Start the HTTPS connection first.')
      return { secret:registration.client_secret }
    case 'revoke':
      if (service) {
        for (const grant of await control('/grants')) await control('/revoke',{grantId:grant.grantId})
        verified = false
        browserState = 'waiting'
        note = 'Access revoked. Start a fresh connection to approve again.'
      }
      break
    case 'stop': await closeService(); break
    case 'status': break
    case 'quit': await shutdown(); break
    default: throw stateError('Unknown local control.')
  }
  return snapshot()
}

await privateDirectory(root)
emit({ ready: true })
const closeNow = () => { void shutdown().then(()=>process.exit(0),()=>process.exit(1)) }
for (const signal of ['SIGTERM','SIGINT','SIGHUP']) process.on(signal,closeNow)
input.on('close',closeNow)
for await (const line of input) {
  let command
  try {
    command = JSON.parse(line)
    const result = await handle(command)
    emit({ id:command.id, result })
  } catch (error) {
    emit({ id:command?.id, error:error.display ? error.message : 'ChatLocal could not complete the local action. Check the selected folder and connection state.' })
  }
}
await shutdown()
