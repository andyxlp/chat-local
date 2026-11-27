import { fork } from 'node:child_process'
import { once } from 'node:events'
import { mkdir, mkdtemp, rm } from 'node:fs/promises'
import { cpus, release } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

const idleSeconds = Number(process.argv[2] ?? 600)
const warmupSeconds = Number(process.argv[3] ?? 10)
if (!Number.isInteger(idleSeconds) || idleSeconds < 1 || idleSeconds > 3600 ||
    !Number.isInteger(warmupSeconds) || warmupSeconds < 0 || warmupSeconds > 60) {
  throw new Error('Usage: npm run benchmark:daemon -- [idle seconds 1–3600] [warmup seconds 0–60]')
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

const directory = await mkdtemp('/tmp/chatlocal-benchmark-')
const coldStartsMs = []
let idle
try {
  const workspace = join(directory, 'workspace')
  await mkdir(workspace, { mode: 0o700 })
  for (let run = 0; run < 5; run++) {
    const state = join(directory, 'state-' + run)
    await mkdir(state, { mode: 0o700 })
    const started = performance.now()
    const child = fork(worker, [state, workspace], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], execArgv: [] })
    const exited = once(child, 'exit')
    try {
      if (!(await reply(child)).ready) throw new Error('Benchmark daemon did not report readiness')
      coldStartsMs.push(performance.now() - started)
      if (run === 4) idle = await measureIdle(child)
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
  configuration: 'Synthetic workspace and OAuth registration, Off mode, no grants or background jobs',
  runtime: { node: process.version, platform: process.platform, arch: process.arch, kernel: release(), cpu: cpus()[0]?.model },
  coldStartsMs,
  coldStartMedianMs: percentile(coldStartsMs, 0.5),
  coldStartMaxMs: Math.max(...coldStartsMs),
  warmupSeconds,
  idle,
}, null, 2))
