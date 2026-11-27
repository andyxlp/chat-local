import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { cpus, release } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const idleSeconds = Number(process.argv[2] ?? 600)
const warmupSeconds = Number(process.argv[3] ?? 10)
const mode = process.argv[4] ?? 'off'
if (!Number.isInteger(idleSeconds) || idleSeconds < 1 || idleSeconds > 3600 ||
    !Number.isInteger(warmupSeconds) || warmupSeconds < 0 || warmupSeconds > 60 ||
    !['off', 'review'].includes(mode) || (mode === 'review' && idleSeconds > 600)) {
  throw new Error('Usage: npm run benchmark:daemon -- [idle seconds 1–3600] [warmup seconds 0–60] [off|review]\nReview mode supports up to 600 idle seconds.')
}

const sampleIntervalMs = Math.min(5000, idleSeconds * 1000)
const worker = fileURLToPath(new URL('./benchmark-daemon-worker.mjs', import.meta.url))

async function reply(child, command) {
  const controller = new AbortController()
  const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(5000)])
  try {
    const result = Promise.race([
      once(child, 'message', { signal }).then(([value]) => value),
      once(child, 'exit', { signal }).then(() => { throw new Error('Benchmark worker exited early') }),
    ])
    if (command) child.send(command)
    return await result
  } finally {
    controller.abort()
  }
}

function percentile(values, fraction) {
  const ordered = [...values].sort((a, b) => a - b)
  return ordered[Math.ceil(ordered.length * fraction) - 1]
}

async function measureIdle(child) {
  await delay(warmupSeconds * 1000)
  const samples = [await reply(child, 'sample')]
  const deadline = performance.now() + idleSeconds * 1000
  while (performance.now() < deadline) {
    await delay(Math.max(0, Math.min(sampleIntervalMs, deadline - performance.now())))
    samples.push(await reply(child, 'sample'))
  }
  const first = samples[0]
  const last = samples.at(-1)
  const durationMs = last.atMs - first.atMs
  const rss = samples.map(sample => sample.rssBytes)
  return {
    durationMs,
    samples: samples.length,
    sampleIntervalMs,
    rssMedianBytes: percentile(rss, 0.5),
    rssP95Bytes: percentile(rss, 0.95),
    meanCpuPercent: (last.cpuUs - first.cpuUs) / (durationMs * 10),
  }
}

const fixture = 'ChatLocal synthetic benchmark.\n'
async function measureReview(child, state, { clientId, mcpUrl, controlAuthorization }) {
  const { Client, StreamableHTTPClientTransport } = await import('@modelcontextprotocol/client')
  const { requestControl } = await import('../src/cli/control.mjs')
  const { pairSyntheticClient } = await import('./synthetic-oauth.mjs')
  const url = new URL(mcpUrl)
  const control = (path, payload) => requestControl(join(state, 'control.sock'), controlAuthorization, path, payload)
  assert.equal((await control('/mode', { mode: 'review' })).status, 204)
  const authorization = await pairSyntheticClient({
    mcpUrl: url,
    clientId,
    decide: async ({ id, code }) => {
      assert.equal((await control('/approve', { id, code })).status, 204)
      return true
    },
  })
  const client = new Client({ name: 'ChatLocal benchmark', version: '0.0.0' }, {
    versionNegotiation: { mode: { pin: '2026-07-28' } },
  })
  const transport = new StreamableHTTPClientTransport(url, { requestInit: { headers: { authorization } } })
  async function read() {
    const started = performance.now()
    const response = await client.callTool({ name: 'read_file', arguments: { path: 'sample.txt' } })
    assert.equal(response.content[0].text, fixture)
    return performance.now() - started
  }
  try {
    const connected = performance.now()
    await client.connect(transport, { timeout: 5000 })
    const connectMs = performance.now() - connected
    const firstReadMs = await read()
    const idle = await measureIdle(child)
    const postIdleReadMs = await read()
    return { connectMs, firstReadMs, idle, postIdleReadMs }
  } finally {
    await client.close()
  }
}

const directory = await mkdtemp('/tmp/chatlocal-benchmark-')
const coldStartsMs = []
let measurement
try {
  const workspace = join(directory, 'workspace')
  await mkdir(workspace, { mode: 0o700 })
  if (mode === 'review') await writeFile(join(workspace, 'sample.txt'), fixture, { mode: 0o600 })
  for (let run = 0; run < 5; run++) {
    const state = join(directory, 'state-' + run)
    await mkdir(state, { mode: 0o700 })
    const started = performance.now()
    const measure = run === 4
    const child = fork(worker, [state, workspace, measure ? mode : 'off'], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
    })
    const exited = once(child, 'exit')
    try {
      const ready = await reply(child)
      if (!ready.ready) throw new Error('Benchmark daemon did not report readiness')
      coldStartsMs.push(performance.now() - started)
      if (measure) {
        measurement = mode === 'review' ? await measureReview(child, state, ready) : { idle: await measureIdle(child) }
      }
    } finally {
      if (child.connected) child.send('stop')
      const watchdog = setTimeout(() => child.kill('SIGKILL'), 5000).unref()
      const [code] = await exited.finally(() => clearTimeout(watchdog))
      if (code !== 0) throw new Error('Benchmark daemon did not shut down cleanly')
    }
  }
} finally {
  await rm(directory, { recursive: true, force: true })
}

console.log(JSON.stringify({
  scope: 'Standalone loopback daemon',
  configuration: mode === 'review'
    ? 'Synthetic workspace, Review mode with one OAuth grant and verified MCP reads, no background jobs'
    : 'Synthetic workspace and OAuth registration, Off mode, no grants or background jobs',
  runtime: { node: process.version, platform: process.platform, arch: process.arch, kernel: release(), cpu: cpus()[0]?.model },
  coldStartsMs,
  coldStartMedianMs: percentile(coldStartsMs, 0.5),
  coldStartMaxMs: Math.max(...coldStartsMs),
  warmupSeconds,
  ...measurement,
}, null, 2))
