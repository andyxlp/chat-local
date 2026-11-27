import { performance } from 'node:perf_hooks'
import { startLocalAlpha } from '../src/core/local-alpha.mjs'

const [state, workspace] = process.argv.slice(2)
const service = await startLocalAlpha(state, {
  workspace,
  client: {
    client_id: 'benchmark-fixture',
    redirect_uris: ['https://example.invalid/callback'],
    token_endpoint_auth_method: 'none',
  },
})

process.on('message', async command => {
  if (command === 'sample') {
    const cpu = process.cpuUsage()
    process.send({ atMs: performance.now(), cpuUs: cpu.user + cpu.system, rssBytes: process.memoryUsage.rss() })
  } else if (command === 'stop') {
    await service.close()
    process.disconnect()
  }
})
process.once('disconnect', () => { void service.close() })
process.send({ ready: true })
