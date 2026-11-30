import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline'
import test from 'node:test'

const provider = `
const [scenario, ...args] = process.argv.slice(1)
if (process.env.TAILSCALE_BE_CLI !== '1' || process.env.CHATLOCAL_TEST_SENTINEL ||
    process.env.HOME !== '/Users/test' || process.env.PATH !== '/usr/bin:/bin' ||
    process.env.LANG !== 'en_US.UTF-8') process.exit(91)
if (scenario === 'timeout') await new Promise(resolve => setTimeout(resolve, 10000))
if (scenario === 'gui') {
  console.log('The Tailscale GUI failed to start: (Tailscale.CLIError error 3.)')
  process.exit(0)
}
if (scenario === 'json') {
  console.log('unexpected output')
  process.exit(0)
}
const host = 'readiness-fixture.example.ts.net'
if (args.join(' ') === 'status --json --peers=false') {
  console.log(JSON.stringify({
    BackendState: {loggedOut:'NeedsLogin', pending:'NeedsMachineAuth', stopped:'Stopped'}[scenario] ?? 'Running',
    Self: {DNSName: host + '.', Capabilities: scenario === 'funnel' ? [] : ['funnel']},
    CertDomains: scenario === 'https' ? [] : [host],
  }))
} else if (args.join(' ') === 'funnel status --json') {
  if (scenario === 'access') {
    console.error('Access denied: permission denied')
    process.exit(1)
  }
  console.log(JSON.stringify(scenario === 'conflict' ? {Foreground:{other:{TCP:{443:{HTTPS:true}}}}} : {}))
} else {
  process.exit(92)
}
`

const preload = `
import assert from 'node:assert/strict'
import child from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
import { join } from 'node:path'
import { promisify } from 'node:util'
const real = promisify(child.execFile)
const scenario = process.env.CHATLOCAL_TEST_PROVIDER
const cli = '/Applications/Tailscale.app/Contents/MacOS/Tailscale'
const fixture = ${JSON.stringify(provider)}
const fake = () => { throw Error('Unexpected subprocess') }
fake[promisify.custom] = (file, args, options) => {
  assert.equal(file, cli)
  if (scenario === 'missing') return real(join(process.argv[2], 'missing'), args, options)
  return real(process.execPath, ['--input-type=module', '-e', fixture, scenario, ...args], options)
}
child.execFile = fake
child.spawn = () => { throw Error('A readiness check must never start a route') }
syncBuiltinESMExports()
`

async function checkReadiness(t, scenario) {
  const state = await mkdtemp('/tmp/chatlocal-readiness-')
  const bridge = spawn(process.execPath, ['--import', 'data:text/javascript,' + encodeURIComponent(preload),
    'desktop/macos/bridge.mjs', state], {
    stdio: ['pipe', 'pipe', 'inherit'],
    env: { PATH:'/usr/bin:/bin', LANG:'en_US.UTF-8', HOME:'/Users/test',
      CHATLOCAL_TEST_PROVIDER:scenario, CHATLOCAL_TEST_SENTINEL:'must not reach Tailscale' },
  })
  const finished = once(bridge, 'exit')
  t.after(async () => {
    bridge.stdin.end(JSON.stringify({id:2,action:'quit'})+'\n')
    await finished
    await rm(state,{recursive:true,force:true})
  })
  const lines = createInterface({input:bridge.stdout})[Symbol.asyncIterator]()
  assert.deepEqual(JSON.parse((await lines.next()).value), {ready:true})
  bridge.stdin.write(JSON.stringify({id:1,action:'readiness'})+'\n')
  const result = JSON.parse((await lines.next()).value)
  assert.deepEqual(await readdir(state), [], 'readiness must leave no persistent registration or daemon state')
  return result
}

test('desktop reports Tailscale readiness through read-only subprocesses', { timeout: 7000 }, async t => {
  const reply = await checkReadiness(t, 'ready')
  assert.equal(reply.error, undefined)
  assert.equal(reply.result.readiness, 'Tailscale connected. HTTPS certificates and Funnel are allowed. Port 443 is clear.')
  assert.equal(reply.result.ready, false)
  assert.equal(reply.result.tunnelReady, false)
})

test('desktop reports distinct Tailscale preflight blockers', { timeout: 10000 }, async t => {
  const scenarios = [
    ['missing', /Tailscale executable was not found/],
    ['loggedOut', /Tailscale is signed out/],
    ['pending', /awaiting tailnet approval/],
    ['stopped', /Tailscale is signed in but disconnected/],
    ['gui', /Tailscale opened its macOS app instead of the CLI/],
    ['timeout', /Tailscale CLI timed out/],
    ['json', /malformed JSON/],
    ['access', /Permission denied/],
    ['https', /HTTPS certificates are unavailable/],
    ['funnel', /Funnel is not allowed/],
    ['conflict', /Port 443 is already configured/],
  ]
  await Promise.all(scenarios.map(([scenario, diagnostic]) => checkReadiness(t, scenario).then(reply => {
    assert.match(reply.error, diagnostic, scenario)
  })))
})
