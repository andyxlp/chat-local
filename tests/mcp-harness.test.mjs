import assert from 'node:assert/strict'
import test from 'node:test'
import { connectHarness, fakeClock, fixtureText, mockTunnel, startHarness } from './support/mcp-harness.mjs'

test('SDK client lists and reads only the synthetic fixture', async t => {
  const harness = await startHarness()
  t.after(() => harness.close())
  const { client, transport } = await connectHarness(harness)
  t.after(() => client.close())
  assert.equal(transport.protocolVersion, '2026-07-28')
  assert.equal(transport.sessionId, undefined)
  assert.deepEqual((await client.listTools()).tools.map(tool => tool.name), ['read_fixture'])
  const result = await client.callTool({ name: 'read_fixture', arguments: {} })
  assert.equal(result.content[0].text, fixtureText)
})

test('2025-era Streamable HTTP initializes and calls the fixture tool', async t => {
  const harness = await startHarness()
  t.after(() => harness.close())
  const protocolVersion = '2025-11-25'
  const send = async (method, params) => {
    const response = await fetch(harness.url, {
      method: 'POST',
      headers: {
        authorization: harness.authorization,
        accept: 'application/json, text/event-stream',
        'content-type': 'application/json',
        'mcp-protocol-version': protocolVersion,
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    })
    assert.equal(response.status, 200)
    assert.equal(response.headers.get('mcp-session-id'), null)
    const body = await response.text()
    return JSON.parse(response.headers.get('content-type').startsWith('text/event-stream')
      ? body.split('\n').find(line => line.startsWith('data: ')).slice(6)
      : body).result
  }
  const initialized = await send('initialize', {
    protocolVersion, capabilities: {}, clientInfo: { name: 'legacy fixture', version: '0' },
  })
  assert.equal(initialized.protocolVersion, protocolVersion)
  const result = await send('tools/call', { name: 'read_fixture', arguments: {} })
  assert.equal(result.content[0].text, fixtureText)
})

test('harness rejects unauthenticated access and has no control interface', async t => {
  const harness = await startHarness()
  t.after(() => harness.close())
  assert.equal((await fetch(harness.url)).status, 401)
  const sessionOnly = await fetch(harness.url, {
    method: 'DELETE', headers: { 'mcp-session-id': 'synthetic-session' },
  })
  assert.equal(sessionOnly.status, 401)
  await sessionOnly.body.cancel()
  assert.equal((await fetch(harness.url, { headers: { origin: 'https://example.invalid' } })).status, 403)
  assert.equal((await fetch(new URL('/admin', harness.url))).status, 404)
})

test('recovery fixtures require explicit clock and tunnel changes', () => {
  const clock = fakeClock()
  const tunnel = mockTunnel()
  assert.equal(tunnel.status(), false)
  tunnel.start()
  clock.advance(30_000)
  assert.equal(clock.now(), 30_000)
  assert.equal(tunnel.status(), true)
  tunnel.stop()
  assert.equal(tunnel.status(), false)
})
