import assert from 'node:assert/strict'
import { execFileSync, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { request } from 'node:http'
import { createServer } from 'node:https'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { mock } from 'node:test'
import { startLocalAlpha } from '../src/core/local-alpha.mjs'
import { requestControl } from '../src/cli/control.mjs'

const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
const root = await mkdtemp('/tmp/chatlocal-browser-')
const state = join(root, 'state')
const workspace = join(root, 'workspace')
await mkdir(state, { mode: 0o700 })
await mkdir(workspace, { mode: 0o700 })
const key = join(root, 'key.pem')
const cert = join(root, 'cert.pem')
let browser, service, front, callback
const transitions = []
try {
  const config = join(root, 'tls.cnf')
  await writeFile(config, '[req]\ndistinguished_name=dn\nprompt=no\nx509_extensions=ext\n[dn]\nCN=localhost\n[ext]\nsubjectAltName=DNS:localhost\n')
  execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-config', config, '-keyout', key, '-out', cert], { stdio: 'ignore' })
  const tls = { key: await readFile(key), cert: await readFile(cert) }
  const publicKey = execFileSync('/usr/bin/openssl', ['x509', '-in', cert, '-pubkey', '-noout'])
  const spki = execFileSync('/usr/bin/openssl', ['pkey', '-pubin', '-outform', 'DER'], { input: publicKey })
  const pin = createHash('sha256').update(spki).digest('base64')
  const listen = async server => {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    return 'https://localhost:' + server.address().port
  }
  let callbackParameters, callbackReferrer
  callback = createServer(tls, (req, res) => {
    if (!req.url.startsWith('/callback?')) return res.writeHead(404).end()
    callbackParameters = new URL(req.url, 'https://localhost').searchParams
    callbackReferrer = req.headers.referer
    res.writeHead(200, { 'Content-Type': 'text/plain', 'Cache-Control': 'no-store' }).end('Synthetic callback reached')
  })
  const redirect_uri = await listen(callback) + '/callback'
  let dropResume = false
  const label = path => path.startsWith('/auth/') ? 'resume' : path.startsWith('/auth?') ? 'authorize' :
    path.startsWith('/pair/') ? 'pair' : 'other'
  front = createServer(tls, (req, res) => {
    const step = label(req.url)
    if (dropResume && step === 'resume') {
      transitions.push({ method: req.method, step, status: 503 })
      return res.writeHead(503).end('Synthetic interruption')
    }
    const upstream = request({
      hostname: '127.0.0.1', port: service.loopbackUrl.port, path: req.url, method: req.method, headers: req.headers,
    }, incoming => {
      if (step !== 'other') transitions.push({ method: req.method, step, status: incoming.statusCode,
        ...(req.method === 'POST' && { origin: req.headers.origin === origin ? 'same-origin' : req.headers.origin === 'null' ? 'null' : 'other' }) })
      res.writeHead(incoming.statusCode, incoming.headers)
      incoming.pipe(res)
    })
    upstream.on('error', () => res.writeHead(502).end())
    req.pipe(upstream)
  })
  const origin = await listen(front)
  const client_id = 'local-browser-fixture'
  const start = () => startLocalAlpha(state, { workspace, publicOrigin: origin,
    client: { client_id, redirect_uris: [redirect_uri], token_endpoint_auth_method: 'none' } })
  service = await start()
  const owner = (path, payload) => requestControl(service.controlSocketPath, service.controlAuthorization, path, payload)
  const mode = async () => assert.equal((await owner('/mode', { mode: 'review' })).status, 204)
  await mode()
  browser = spawn(chrome, ['--headless=new', '--disable-background-networking', '--disable-component-update',
    '--disable-sync', '--no-first-run', '--no-default-browser-check', '--remote-debugging-pipe',
    '--user-data-dir=' + join(root, 'chrome'), '--ignore-certificate-errors-spki-list=' + pin, 'about:blank'],
  { stdio: ['ignore', 'ignore', 'ignore', 'pipe', 'pipe'] })
  const pending = new Map()
  let nextId = 0, chunk = ''
  browser.stdio[4].setEncoding('utf8').on('data', data => {
    chunk += data
    let boundary
    while ((boundary = chunk.indexOf('\0')) !== -1) {
      const m = JSON.parse(chunk.slice(0, boundary))
      chunk = chunk.slice(boundary+1)
      pending.get(m.id)?.(m)
      if (m.method === 'Log.entryAdded' && m.params.entry.text?.includes('form-action')) {
        transitions.push({ browser: 'form-action blocked navigation' })
      }
    }
  })
  async function cdp(method, params = {}, sessionId) {
    const id = ++nextId
    const result = Promise.withResolvers()
    pending.set(id, result.resolve)
    browser.stdio[3].write(JSON.stringify({ id, method, params, sessionId })+'\0')
    try {
      const response = await Promise.race([result.promise, delay(8000, null, { ref: false })])
      assert.ok(response && !response.error, method + ' failed')
      return response.result
    } finally { pending.delete(id) }
  }
  const { targetId } = await cdp('Target.createTarget', { url: 'about:blank' })
  const { sessionId } = await cdp('Target.attachToTarget', { targetId, flatten: true })
  await cdp('Log.enable', {}, sessionId)
  const navigate = async url => { await cdp('Page.navigate', { url }, sessionId) }
  const evalJS = async expression => {
    const r = await cdp('Runtime.evaluate', { expression, returnByValue: true }, sessionId)
    return r.result.value
  }
  async function pageHas(value) {
    for (let i=0;i<70;i++) {
      const body=await evalJS('document.body?.innerText')
      if (body?.includes(value)) return body
      await delay(100)
    }
    throw new Error('Expected browser state missing: ' + value)
  }
  const click = () => evalJS('document.querySelector("form button").click(); true')
  async function authorize() {
    callbackParameters = undefined
    const verifier = randomBytes(32).toString('base64url')
    const nonce = randomBytes(24).toString('base64url')
    const params = new URLSearchParams({client_id, redirect_uri, state:nonce, resource:origin+'/mcp',
      response_type:'code', scope:'workspace', code_challenge_method:'S256',
      code_challenge:createHash('sha256').update(verifier).digest('base64url')})
    await navigate(origin+'/auth?'+params)
    const page = await pageHas('Pairing code')
    const match=/Request ([\w-]+)\. Pairing code ([a-f0-9]{24})\./.exec(page)
    assert.ok(match)
    assert.ok((JSON.parse((await owner('/pairings')).body)).some(entry=>entry.id===match[1]))
    return { id: match[1], code: match[2], nonce, verifier, page: origin + '/pair/' + match[1] }
  }
  async function decide(pairing, action = 'approve') {
    assert.equal((await owner('/'+action,{id:pairing.id, code:pairing.code})).status,204)
  }
  const first = await authorize()
  await click()
  await pageHas('Waiting for local approval')
  await decide(first)
  dropResume = true
  await click()
  await pageHas('Synthetic interruption')
  assert.equal(callbackParameters, undefined)
  assert.deepEqual(JSON.parse((await owner('/grants')).body), [])
  await cdp('Page.reload', {}, sessionId)
  await pageHas('Synthetic interruption')
  const beforeDoubleSubmit = transitions.length
  // Exercise concurrent browser form requests while the resume route is interrupted.
  await navigate(first.page)
  await pageHas('Synthetic interruption')
  await cdp('Page.navigate', {url: first.page}, sessionId)
  await pageHas('Synthetic interruption')
  assert.ok(transitions.slice(beforeDoubleSubmit).filter(x => x.step === 'resume' && x.status === 503).length >= 2)
  dropResume = false
  await navigate(first.page)
  await pageHas('Synthetic callback reached')
  assert.equal(callbackParameters.get('state'), first.nonce)
  assert.equal(callbackReferrer, undefined)
  const code = callbackParameters.get('code')
  assert.ok(code)
  const grant = JSON.parse((await owner('/grants')).body)[0]
  assert.deepEqual(grant.capabilities,['read'])
  const exchange = () => new Promise((resolve,reject)=>{
    const body = new URLSearchParams({grant_type:'authorization_code',client_id,redirect_uri,resource:origin+'/mcp',code,code_verifier:first.verifier}).toString()
    const req = request(service.loopbackUrl.origin+'/token',{method:'POST',headers:{Host:new URL(origin).host,'content-type':'application/x-www-form-urlencoded'}},res=>{res.resume();resolve(res.statusCode)})
    req.on('error',reject);req.end(body)
  })
  assert.equal(await exchange(),200)
  assert.equal(await exchange(),400)
  assert.equal((await owner('/revoke',{grantId:grant.grantId})).status,204)
  const history = await cdp('Page.getNavigationHistory', {}, sessionId)
  const pairedPage = history.entries.slice(0, history.currentIndex).findLast(entry => entry.url === first.page)
  if (pairedPage) await cdp('Page.navigateToHistoryEntry', { entryId: pairedPage.id }, sessionId)
  else await navigate(first.page)
  try { await pageHas('Pairing completed') } catch (error) {
    console.error(await evalJS("JSON.stringify({pathname:location.pathname.split('/')[1],heading:document.querySelector('h1')?.innerText,requiresResubmit:document.body?.innerText.includes('resubmission')})")); throw error
  }

  const duplicate = await authorize()
  await decide(duplicate)
  const second = await cdp('Target.createTarget', { url: 'about:blank' })
  const secondTab = await cdp('Target.attachToTarget', { targetId: second.targetId, flatten: true })
  await cdp('Page.navigate', { url: duplicate.page }, secondTab.sessionId)
  for (let i=0; i<50; i++) {
    const {result} = await cdp('Runtime.evaluate', { expression: 'Boolean(document.querySelector("form button"))',returnByValue:true }, secondTab.sessionId)
    if (result.value) break
    await delay(100)
  }
  await Promise.all([click(), cdp('Runtime.evaluate',{expression:'document.querySelector("form button")?.click()'},secondTab.sessionId)])
  for(let i=0;i<60 && !callbackParameters;i++) await delay(100)
  assert.ok(callbackParameters?.has('code'))
  await cdp('Target.closeTarget',{targetId:second.targetId})
  const duplicateGrants = JSON.parse((await owner('/grants')).body)
  assert.equal(duplicateGrants.length, 1)
  assert.equal((await owner('/revoke',{grantId:duplicateGrants[0].grantId})).status,204)

  const denied = await authorize()
  await decide(denied, 'deny')
  await navigate(denied.page)
  await pageHas('Pairing denied')
  await click()
  await pageHas('Synthetic callback reached')
  assert.equal(callbackParameters.get('error'),'access_denied')
  assert.equal(callbackParameters.has('code'),false)
  await navigate(denied.page)
  await pageHas('Pairing denied')

  const expires = await authorize()
  mock.timers.enable({ apis: ['Date'], now: Date.now()+181_000 })
  try {
    await navigate(expires.page)
    await pageHas('Pairing expired')
    assert.equal((await owner('/approve',{id:expires.id, code:expires.code})).status,409)
  } finally { mock.timers.reset() }

  const interruptedByRestart = await authorize()
  await decide(interruptedByRestart)
  await service.close()
  service = await start()
  await mode()
  await navigate(interruptedByRestart.page)
  await pageHas('Pairing expired')
  assert.deepEqual(JSON.parse((await owner('/grants')).body),[])
  console.log(JSON.stringify({ browser: (await cdp('Browser.getVersion')).product, transitions },null,2))
} catch (error) {
  console.error(JSON.stringify({transitions}))
  throw error
} finally {
  if (browser && browser.exitCode === null) {
    const exited=once(browser,'exit')
    browser.kill()
    await exited
  }
  await service?.close()
  for (const server of [front,callback]) if (server?.listening) { server.closeAllConnections(); await new Promise(resolve=>server.close(resolve)) }
  await rm(root,{recursive:true,force:true,maxRetries:5})
}
