import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { EventEmitter, once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer, request as httpsRequest } from 'node:https'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import test from 'node:test'
import { createPublicFetch } from '../src/core/network/public-fetch.mjs'

function transport(responses) {
  const calls = []
  function request(options, onResponse) {
    calls.push(options)
    const outgoing = new EventEmitter()
    outgoing.end = () => {
      const { statusCode = 200, headers = { 'content-type': 'text/plain' }, chunks = [] } = responses.shift()
      onResponse(Object.assign(Readable.from(chunks), { statusCode, headers }))
    }
    return outgoing
  }
  return { request, calls }
}

test('public fetch rejects non-HTTPS, credentials, non-public addresses and mixed DNS before connecting', async () => {
  const { request, calls } = transport([])
  const fetch = createPublicFetch({ request, resolve: async () => ['93.184.216.34', 'fd00::1'] })
  for (const url of [
    'http://public.example/', 'https://public.example:8443/', 'https://name:password@public.example/',
    'https://127.0.0.1/', 'https://10.1.2.3/', 'https://169.254.1.2/', 'https://192.0.2.1/',
    'https://[::ffff:127.0.0.1]/', 'https://[2001:db8::1]/', 'https://[fe80::1]/',
    'https://localhost/', 'https://workstation.local/', 'https://public.example/',
  ]) await assert.rejects(fetch(url), { code: 'FETCH_DESTINATION_DENIED' })
  const assigned = createPublicFetch({ request, resolve: async () => ['93.184.216.34'],
    interfaces: () => ({ fixture: [{ address: '93.184.216.34' }] }),
  })
  await assert.rejects(assigned('https://public.example/'), { code: 'FETCH_DESTINATION_DENIED' })
  assert.deepEqual(calls, [])
})

test('public fetch pins each HTTPS hop and retains TLS identity and request bounds', async () => {
  const wire = transport([
    { statusCode: 302, headers: { location: 'https://second.example/docs' } },
    { chunks: [Buffer.from('fixture reply')] },
  ])
  const resolved = []
  const fetch = createPublicFetch({ request: wire.request, resolve: async host => {
    resolved.push(host)
    return [host === 'first.example' ? '93.184.216.34' : '2606:4700::1111']
  } })
  assert.deepEqual(await fetch('https://first.example/start?fixture=1'), {
    status: 200, contentType: 'text/plain', text: 'fixture reply',
  })
  assert.deepEqual(resolved, ['first.example', 'second.example'])
  assert.deepEqual(wire.calls.map(({ hostname, headers, servername, port, rejectUnauthorized, agent }) =>
    [hostname, headers.host, servername, port, rejectUnauthorized, agent]), [
    ['93.184.216.34', 'first.example', 'first.example', 443, true, false],
    ['2606:4700::1111', 'second.example', 'second.example', 443, true, false],
  ])
  assert.equal(wire.calls[0].path, '/start?fixture=1')
  assert.equal(wire.calls[1].path, '/docs')
  assert.equal(wire.calls[0].checkServerIdentity('ignored', { subjectaltname: 'DNS:first.example' }), undefined)
  assert.equal(wire.calls[1].checkServerIdentity('ignored', { subjectaltname: 'DNS:first.example' }).code,
    'ERR_TLS_CERT_ALTNAME_INVALID')
})

test('redirects are revalidated and body, compression, and DNS failures stay bounded', async () => {
  const cases = [
    [{ statusCode: 302, headers: { location: 'https://192.168.1.2/' } }, 'FETCH_DESTINATION_DENIED'],
    [{ chunks: [Buffer.alloc(256 * 1024), Buffer.from('extra')] }, 'FETCH_LIMIT'],
    [{ headers: { 'content-type': 'text/plain', 'content-encoding': 'gzip' } }, 'FETCH_CONTENT_UNSUPPORTED'],
    [{ headers: { 'content-type': 'application/octet-stream' } }, 'FETCH_CONTENT_UNSUPPORTED'],
    [{ chunks: [Buffer.from([0xff])] }, 'FETCH_CONTENT_UNSUPPORTED'],
  ]
  for (const [reply, code] of cases) {
    const wire = transport([reply])
    const fetch = createPublicFetch({ request: wire.request, resolve: async () => ['93.184.216.34'] })
    await assert.rejects(fetch('https://public.example/'), { code })
    assert.equal(wire.calls.length, 1)
  }
  const wire = transport([])
  const fetch = createPublicFetch({ request: wire.request, resolve: async () => { throw new Error('fixture DNS failure') } })
  await assert.rejects(fetch('https://public.example/'), { code: 'FETCH_DNS_UNAVAILABLE' })
  assert.deepEqual(wire.calls, [])
})

test('same-host redirects cannot reuse an earlier public address and are capped', async () => {
  const reply = { statusCode: 307, headers: { location: '/next' } }
  const mixedWire = transport([reply])
  let attempts = 0
  const sameHost = createPublicFetch({ request: mixedWire.request,
    resolve: async () => ++attempts === 1 ? ['93.184.216.34'] : ['127.0.0.1'],
  })
  await assert.rejects(sameHost('https://public.example/'), { code: 'FETCH_DESTINATION_DENIED' })
  assert.equal(attempts, 2)
  assert.equal(mixedWire.calls.length, 1)

  const loopingWire = transport(Array(4).fill(reply))
  const looping = createPublicFetch({ request: loopingWire.request, resolve: async () => ['93.184.216.34'] })
  await assert.rejects(looping('https://public.example/'), { code: 'FETCH_LIMIT' })
  assert.equal(loopingWire.calls.length, 4)
})

test('the same request signal bounds a stalled socket and owner cancellation', async () => {
  const fetch = createPublicFetch({ timeoutMs: 30, resolve: async () => ['93.184.216.34'], request(options) {
    const outgoing = new EventEmitter()
    outgoing.end = () => {
      const keptAlive = setTimeout(() => outgoing.emit('error', new Error('fixture remained active')), 1000)
      options.signal.addEventListener('abort', () => {
        clearTimeout(keptAlive)
        outgoing.emit('error', options.signal.reason)
      }, { once: true })
    }
    return outgoing
  } })
  await assert.rejects(fetch('https://public.example/'), { code: 'FETCH_TIMEOUT' })
  const controller = new AbortController()
  const pending = fetch('https://public.example/', controller.signal)
  controller.abort()
  await assert.rejects(pending, { code: 'FETCH_CANCELED' })
})

test('a real TLS handshake checks the original host rather than the pinned address', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-fetch-tls-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const config = join(directory, 'openssl.conf')
  const certPath = join(directory, 'fixture.crt')
  const keyPath = join(directory, 'fixture.key')
  await writeFile(config, `[req]
prompt = no
distinguished_name = name
x509_extensions = extensions
[name]
CN = trusted.example
[extensions]
subjectAltName = DNS:trusted.example
`)
  execFileSync('/usr/bin/openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-keyout', keyPath, '-out', certPath, '-config', config], { stdio: 'ignore', timeout: 5000 })
  const [cert, key] = await Promise.all([readFile(certPath), readFile(keyPath)])
  const received = []
  const server = createServer({ cert, key }, (req, res) => {
    received.push({ authority: req.headers.host, servername: req.socket.servername, path: req.url })
    res.writeHead(200, { 'content-type': 'text/plain' }).end('TLS fixture')
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => { server.close(resolve); server.closeAllConnections() }))
  const port = server.address().port
  const fetch = createPublicFetch({ resolve: async () => ['93.184.216.34'], request(options, receive) {
    assert.equal(options.hostname, '93.184.216.34')
    assert.equal(options.port, 443)
    // Only the fixture reroutes the dial. Keep real TLS verification and HTTP authority.
    return httpsRequest({ ...options, hostname: '127.0.0.1', port, ca: cert }, receive)
  } })
  assert.equal((await fetch('https://trusted.example/docs')).text, 'TLS fixture')
  await assert.rejects(fetch('https://different.example/docs'), { code: 'FETCH_UNAVAILABLE' })
  assert.deepEqual(received, [{ authority: 'trusted.example', servername: 'trusted.example', path: '/docs' }])
})
