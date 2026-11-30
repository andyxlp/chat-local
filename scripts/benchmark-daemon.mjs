import assert from 'node:assert/strict'
import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { cpus, release } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const durationSeconds = Number(process.argv[2] ?? 600)
const warmupSeconds = Number(process.argv[3] ?? 10)
const mode = process.argv[4] ?? 'off'
const recoverySeconds = Number(process.argv[5] ?? 0)
if (!Number.isInteger(durationSeconds) || durationSeconds < 1 || durationSeconds > 3600 ||
    !Number.isInteger(warmupSeconds) || warmupSeconds < 0 || warmupSeconds > 60 ||
    !['off', 'review', 'load'].includes(mode) || (mode !== 'off' && durationSeconds > 600) ||
    !Number.isInteger(recoverySeconds) || recoverySeconds < 0 || recoverySeconds > 600 ||
    (mode !== 'load' && recoverySeconds !== 0) ||
    (mode === 'load' && durationSeconds + warmupSeconds + recoverySeconds > 840)) {
  throw new Error('Usage: npm run benchmark:daemon -- [duration seconds] [warmup seconds] [off|review|load] [load recovery seconds]\nReview and load support up to 600 measured seconds. Total load run time is limited to 840 seconds to fit the OAuth token lifetime.')
}

const sampleIntervalMs = Math.min(5000, durationSeconds * 1000)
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

function summarizeSamples(samples) {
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

async function measureIdle(child) {
  await delay(warmupSeconds * 1000)
  const samples = [await reply(child, 'sample')]
  const deadline = performance.now() + durationSeconds * 1000
  while (performance.now() < deadline) {
    await delay(Math.max(0, Math.min(sampleIntervalMs, deadline - performance.now())))
    samples.push(await reply(child, 'sample'))
  }
  return summarizeSamples(samples)
}

async function measureLoad(child, read) {
  await delay(warmupSeconds * 1000)
  const concurrentReads = 4
  const batchIntervalMs = 250
  const samples = [await reply(child, 'sample')]
  const start = performance.now()
  const deadline = start + durationSeconds * 1000
  const readMs = []
  let nextSample = start + sampleIntervalMs
  while (performance.now() < deadline) {
    const started = performance.now()
    readMs.push(...await Promise.all(Array.from({ length: concurrentReads }, read)))
    if (performance.now() >= nextSample && nextSample < deadline) {
      samples.push(await reply(child, 'sample'))
      nextSample += sampleIntervalMs
    }
    await delay(Math.max(0, Math.min(deadline, started + batchIntervalMs) - performance.now()))
  }
  samples.push(await reply(child, 'sample'))
  return {
    ...summarizeSamples(samples), concurrentReads, batchIntervalMs, verifiedReads: readMs.length,
    readMedianMs: percentile(readMs, 0.5), readP95Ms: percentile(readMs, 0.95),
    initialRssBytes: samples[0].rssBytes, finalRssBytes: samples.at(-1).rssBytes,
    initialHeapUsedBytes: samples[0].heapUsedBytes, finalHeapUsedBytes: samples.at(-1).heapUsedBytes,
    heapUsedP95Bytes: percentile(samples.map(sample => sample.heapUsedBytes), 0.95),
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
    if (mode === 'load') {
      const load = await measureLoad(child, read)
      let recovery
      if (recoverySeconds > 0) {
        await delay(recoverySeconds * 1000)
        const { rssBytes, heapUsedBytes } = await reply(child, 'sample')
        recovery = { afterSeconds: recoverySeconds, rssBytes, heapUsedBytes }
      }
      return { connectMs, firstReadMs, load, recovery, postLoadReadMs: await read() }
    }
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
  if (mode !== 'off') await writeFile(join(workspace, 'sample.txt'), fixture, { mode: 0o600 })
  for (let run = 0; run < 5; run++) {
    const state = join(directory, 'state-' + run)
    await mkdir(state, { mode: 0o700 })
    const started = performance.now()
    const measure = run === 4
    const child = fork(worker, [state, workspace, measure && mode !== 'off' ? 'review' : 'off'], {
      stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [],
    })
    const exited = once(child, 'exit')
    try {
      const ready = await reply(child)
      if (!ready.ready) throw new Error('Benchmark daemon did not report readiness')
      coldStartsMs.push(performance.now() - started)
      if (measure) {
        measurement = mode === 'off' ? { idle: await measureIdle(child) } : await measureReview(child, state, ready)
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
  configuration: mode === 'off'
    ? 'Synthetic workspace and OAuth registration, Off mode, no grants or background jobs'
    : 'Synthetic workspace, Review mode with one OAuth grant and verified MCP reads, no background jobs',
  runtime: { node: process.version, platform: process.platform, arch: process.arch, kernel: release(), cpu: cpus()[0]?.model },
  coldStartsMs,
  coldStartMedianMs: percentile(coldStartsMs, 0.5),
  coldStartMaxMs: Math.max(...coldStartsMs),
  warmupSeconds,
  ...measurement,
}, null, 2))
