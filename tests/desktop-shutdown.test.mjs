import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises'
import { createInterface } from 'node:readline'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import test from 'node:test'

const mockTunnel = `
import assert from 'node:assert/strict'
import child from 'node:child_process'
import { EventEmitter } from 'node:events'
import { appendFileSync } from 'node:fs'
import { syncBuiltinESMExports } from 'node:module'
import { promisify } from 'node:util'
const trace = process.env.CHATLOCAL_TEST_TRACE
const host = 'desktop-fixture.example.ts.net'
const origin = 'https://' + host
let foreground = false
const realSpawn = child.spawn
const realExec = promisify(child.execFile)
const fakeExec = (...args) => { throw Error('Unexpected subprocess') }
function checkEnvironment(options) {
  assert.equal(options.env.TAILSCALE_BE_CLI, '1')
  assert.deepEqual(Object.keys(options.env).sort(), ['HOME','LANG','PATH','TAILSCALE_BE_CLI'])
}
fakeExec[promisify.custom] = async (file, args, options) => {
  if (file !== '/Applications/Tailscale.app/Contents/MacOS/Tailscale' &&
      file !== '/Applications/Tailscale.app/Contents/MacOS/tailscale') return realExec(file, args, options)
  checkEnvironment(options)
  appendFileSync(trace, args.join(' ') + '\\n')
  const data = args[0] === 'status'
    ? {BackendState:'Running', Self:{DNSName:host, Capabilities:['funnel']}, CertDomains:[host]}
    : foreground ? {Foreground:{owned:{AllowFunnel:{[host+':443']:true},
        Web:{[host+':443']:{Handlers:{'/':{Proxy:'http://127.0.0.1:47382'}}}}}}} : {}
  return {stdout:JSON.stringify(data)}
}
child.execFile = fakeExec
child.spawn = (file,...args) => {
  if (!file.endsWith('/Tailscale')) return realSpawn(file,...args)
  checkEnvironment(args[1])
  appendFileSync(trace,'activate\\n')
  foreground = true
  const route = new EventEmitter()
  route.exitCode = route.signalCode = null
  route.kill = () => {
    appendFileSync(trace,'stop\\n')
    setTimeout(() => {
      foreground = false
      appendFileSync(trace,'closed\\n')
      route.exitCode = 0
      route.emit('exit',0,null)
    },200)
  }
  return route
}
globalThis.fetch = async url => {
  if (url.endsWith('/mcp') && !url.includes('/.well-known/')) return new Response(null, {
    status:401, headers:{'www-authenticate':'Bearer resource_metadata="'+origin+'/.well-known/oauth-protected-resource/mcp"'}
  })
  return Response.json(url.includes('protected-resource')
    ? {resource:origin+'/mcp',authorization_servers:[origin]}
    : {issuer:origin,authorization_endpoint:origin+'/auth',token_endpoint:origin+'/token',code_challenge_methods_supported:['S256']})
}
syncBuiltinESMExports()
`

test('desktop quit and a signal share one shutdown and wait for the owned route', { timeout: 12000 }, async t => {
  const root = await mkdtemp('/tmp/chatlocal-desk-')
  const trace = join(root, 'trace')
  const state = join(root, 'root')
  const workspace = join(root, 'workspace')
  await mkdir(workspace)
  const bridge = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(mockTunnel),
    'desktop/macos/bridge.mjs', state], { stdio: ['pipe','pipe','inherit'], env: {...process.env, CHATLOCAL_TEST_TRACE:trace} })
  const finished = once(bridge,'exit')
  t.after(async () => {
    if (bridge.exitCode === null && bridge.signalCode === null) bridge.kill('SIGKILL')
    await finished
    await rm(root,{recursive:true,force:true})
  })
  const lines = createInterface({input:bridge.stdout})
  const messages = lines[Symbol.asyncIterator]()
  assert.deepEqual(JSON.parse((await messages.next()).value),{ready:true})
  async function send(command) {
    bridge.stdin.write(JSON.stringify(command)+'\n')
    const result = JSON.parse((await messages.next()).value)
    assert.equal(result.error, undefined)
    return result.result
  }
  await send({id:1,action:'folder',path:workspace})
  const status = await send({id:2,action:'hosted'})
  assert.equal(status.tunnelReady, true)
  bridge.stdin.write(JSON.stringify({id:3,action:'quit'})+'\n')
  // Signal while asynchronous route teardown is still in flight.
  for (let i=0; i<100; i++) {
    if ((await readFile(trace,'utf8').catch(()=>'')).includes('stop')) break
    await new Promise(resolve=>setTimeout(resolve,5))
  }
  bridge.kill('SIGTERM')
  assert.deepEqual(await finished,[0,null])
  assert.deepEqual((await readFile(trace,'utf8')).trim().split('\n'),[
    'status --json --peers=false','funnel status --json',
    'status --json --peers=false','funnel status --json',
    'activate','funnel status --json','stop','closed','funnel status --json',
  ])
  const db = new DatabaseSync(join(state,'service','oauth.sqlite'),{readOnly:true})
  try {
    assert.equal(db.prepare("SELECT count(*) AS n FROM activity WHERE operation = 'mode_off'").get().n,1)
  } finally { db.close() }
})
