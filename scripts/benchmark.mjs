import { performance } from 'node:perf_hooks'
import { connectHarness, startHarness } from '../tests/support/mcp-harness.mjs'

const startupMs = []
const callMs = []
for (let run = 0; run < 5; run++) {
  const harness = await startHarness()
  try {
    startupMs.push(harness.readyMs)
    const { client } = await connectHarness(harness)
    try {
      const start = performance.now()
      const result = await client.callTool({ name: 'read_fixture', arguments: {} })
      if (result.isError) throw new Error('Fixture read failed')
      callMs.push(performance.now() - start)
    } finally {
      await client.close()
    }
  } finally {
    await harness.close()
  }
}
console.log(JSON.stringify({
  scope: 'Loopback synthetic harness, five listener starts in one process',
  node: process.version,
  platform: process.platform,
  arch: process.arch,
  startupMs,
  callMs,
  finalProcessRssBytes: process.memoryUsage.rss(),
}, null, 2))
