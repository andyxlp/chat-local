import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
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
