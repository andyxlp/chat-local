import { performance } from 'node:perf_hooks'
import { startLocalAlpha } from '../src/core/local-alpha.mjs'

const [state, workspace, mode] = process.argv.slice(2)
const clientId = 'benchmark-fixture'
const service = await startLocalAlpha(state, {
  workspace,
  client: {
    client_id: clientId,
    redirect_uris: ['https://example.invalid/callback'],
    token_endpoint_auth_method: 'none',
  },
})

process.on('message', async command => {
  if (command === 'sample') {
    const cpu = process.cpuUsage()
    const { rss, heapUsed } = process.memoryUsage()
    process.send({ atMs: performance.now(), cpuUs: cpu.user + cpu.system, rssBytes: rss, heapUsedBytes: heapUsed })
  } else if (command === 'stop') {
    await service.close()
    process.disconnect()
  }
})
process.once('disconnect', () => { void service.close() })
process.send({
  ready: true,
  ...(mode === 'review' && { clientId, mcpUrl: service.mcpUrl.href, controlAuthorization: service.controlAuthorization }),
})
