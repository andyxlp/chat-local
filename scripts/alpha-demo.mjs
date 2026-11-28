import assert from 'node:assert/strict'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createInterface } from 'node:readline/promises'
import { Client, StreamableHTTPClientTransport } from '@modelcontextprotocol/client'
import { requestControl } from '../src/cli/control.mjs'
import { startSyntheticLocalAlpha } from '../src/core/local-alpha.mjs'
import { fixtureRedirect, pairSyntheticClient } from './synthetic-oauth.mjs'

const clientId = 'chatlocal-demo'
const fixture = 'ChatLocal synthetic workspace.\n'
const ownerNote = 'Updated locally during the demo.\n'
const revised = 'Reviewed through authenticated MCP.\n'
let stage = 'starting the disposable workspace'

async function demo(directory) {
  const state = join(directory, 'state')
  const workspace = join(directory, 'workspace')
  await mkdir(state, { mode: 0o700 })
  await mkdir(workspace, { mode: 0o700 })
  await writeFile(join(workspace, 'sample.txt'), fixture)
  const service = await startSyntheticLocalAlpha(state, {
    workspace,
    client: { client_id: clientId, redirect_uris: [fixtureRedirect], token_endpoint_auth_method: 'none' },
  })
  const control = (path, payload) => requestControl(join(state, 'control.sock'),
    service.controlAuthorization, path, payload)
  try {
    stage = 'requesting OAuth approval'
    const authorization = await pairSyntheticClient({
      mcpUrl: service.mcpUrl, clientId,
      decide: async pairing => {
        console.log('ChatLocal loopback demo uses a disposable workspace.')
        const terminal = createInterface({ input: process.stdin, output: process.stdout })
        let decision
        try {
          decision = await terminal.question('Type approve to read, preview an edit, and save one fixture copy. Press Enter to deny. ')
        } finally {
          terminal.close()
        }
        const approved = decision.trim() === 'approve'
        if (approved) assert.equal((await control('/mode', { mode: 'edit' })).status, 204)
        const response = await control(approved ? '/approve' : '/deny', { id: pairing.id, code: pairing.code })
        assert.equal(response.status, 204)
        return approved
      },
    })
    if (authorization === null) {
      console.log('Pairing denied. No grant issued.')
      return
    }
    console.log('OAuth grant issued')

    stage = 'calling MCP tools'
    const client = new Client({ name: 'ChatLocal demo', version: '0.0.0' }, {
      versionNegotiation: { mode: { pin: '2026-07-28' } },
    })
    const transport = new StreamableHTTPClientTransport(service.mcpUrl, {
      requestInit: { headers: { authorization } },
    })
    try {
      await client.connect(transport, { timeout: 5000 })
      const read = await client.callTool({ name: 'read_file', arguments: { path: 'sample.txt' } })
      assert.equal(read.content[0].text, fixture)
      console.log('MCP read verified')

      stage = 'verifying a stale edit and preview'
      const current = fixture + ownerNote
      const sourcePath = join(workspace, 'sample.txt')
      await writeFile(sourcePath, current)
      const edit = expected_sha256 => client.callTool({ name: 'edit_file', arguments: {
        path: 'sample.txt', expected_sha256, old_text: fixture, new_text: revised, preview: true,
      } })
      const stale = await edit(read.structuredContent.sha256)
      assert.equal(stale.structuredContent.code, 'VERSION_CONFLICT')
      console.log('Stale edit rejected')
      const fresh = await client.callTool({ name: 'read_file', arguments: { path: 'sample.txt' } })
      assert.equal(fresh.content[0].text, current)
      const preview = await edit(fresh.structuredContent.sha256)
      assert.equal(preview.content[0].text, revised + ownerNote)
      console.log('MCP edit preview verified')

      stage = 'saving the preview as a new file'
      const { encoding, bom } = preview.structuredContent
      const write = await client.callTool({
        name: 'write_file', arguments: { path: 'output.txt', content: preview.content[0].text, encoding, bom },
      })
      assert.equal(write.isError, undefined)
      assert.deepEqual(write.structuredContent, preview.structuredContent)
      assert.equal(await readFile(join(workspace, 'output.txt'), 'utf8'), revised + ownerNote)
      assert.equal(await readFile(sourcePath, 'utf8'), current)
      console.log('MCP preview copy verified')
    } finally {
      await client.close()
    }

    stage = 'revoking the demo grant'
    const grants = await control('/grants')
    assert.equal(grants.status, 200)
    const [grant] = JSON.parse(grants.body)
    assert.equal((await control('/revoke', { grantId: grant.grantId })).status, 204)
    const rejected = await fetch(service.mcpUrl, {
      headers: { authorization }, redirect: 'error', signal: AbortSignal.timeout(5000),
    })
    assert.equal(rejected.status, 401)
    console.log('Grant revoked')
    console.log('Demo passed')
  } finally {
    await service.close()
  }
}

try {
  const directory = await mkdtemp('/tmp/chatlocal-demo-')
  try {
    await demo(directory)
  } finally {
    await rm(directory, { recursive: true, force: true })
  }
} catch {
  console.error(`Demo failed while ${stage}.`)
  process.exitCode = 1
}
