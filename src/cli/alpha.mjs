import { execFile } from 'node:child_process'
import { lstat, open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { homedir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { promisify } from 'node:util'
import { requestControl } from './control.mjs'
import { OAuthStateUnavailable } from '../core/auth/store.mjs'
import { startLocalAlpha } from '../core/local-alpha.mjs'

const usage = 'Usage: npm run alpha -- STATE_DIR WORKSPACE|--remembered-workspace CLIENT_JSON [PORT [HTTPS_ORIGIN]]'
const maxRegistrationBytes = 8192
const [state, workspace, clientPath, portArg = '47382', publicOrigin, extra] = process.argv.slice(2)
if (!state || !workspace || !clientPath || !/^\d{1,5}$/.test(portArg) ||
    Number(portArg) < 1024 || Number(portArg) > 65535 || extra) {
  console.error(usage)
  process.exit(2)
}

async function readClient(stateDirectory) {
  const registrationDirectory = await realpath(dirname(clientPath))
  if (registrationDirectory !== stateDirectory) {
    throw new Error('Client registration must be inside the private state directory')
  }
  const file = await open(join(registrationDirectory, basename(clientPath)),
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat({ bigint: true })
    if (!info.isFile() || info.uid !== BigInt(process.getuid()) || info.nlink !== 1n ||
        (info.mode & 0o777n) !== 0o600n || info.size > maxRegistrationBytes) {
      throw new Error('Client registration must be an owner-only 0600 regular file')
    }
    const bytes = Buffer.alloc(maxRegistrationBytes + 1)
    let length = 0
    while (length < bytes.length) {
      const { bytesRead } = await file.read(bytes, length, bytes.length - length, length)
      if (!bytesRead) break
      length += bytesRead
    }
    const after = await file.stat({ bigint: true })
    if (length > maxRegistrationBytes || BigInt(length) !== info.size ||
        after.size !== info.size || after.ctimeNs !== info.ctimeNs || after.mtimeNs !== info.mtimeNs) {
      throw new Error('Client registration changed during read or exceeds its size limit')
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes.subarray(0, length)))
  } finally {
    await file.close()
  }
}

let service
try {
  if (!(await lstat(state)).isDirectory()) throw new Error('State path must name a directory')
  const stateDirectory = await realpath(state)
  service = await startLocalAlpha(stateDirectory, {
    workspace: workspace === '--remembered-workspace' ? undefined : workspace,
    client: await readClient(stateDirectory), port: Number(portArg), publicOrigin,
  })
} catch (error) {
  if (error.code === 'EADDRINUSE') {
    console.error('ChatLocal startup failed. The loopback port or control socket is in use.')
  } else if (error instanceof OAuthStateUnavailable) {
    console.error('ChatLocal startup failed. The OAuth state database could not be opened or verified. Preserve the state directory and follow OAuth state recovery in the README.')
  } else if (publicOrigin) {
    console.error('ChatLocal startup failed. Check the canonical HTTPS origin, local client registration and state directory.')
  } else {
    console.error('ChatLocal startup failed. Check the local client registration and directories.')
  }
  process.exit(1)
}
const input = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY })
const commands = 'Commands: status, ' + (publicOrigin ? 'tunnel-status, ' : '') +
  'pairings, grants, diagnostics, activity, clear-activity, mode off|review|edit, mode run GRANT, command-approvals, command-approve REQUEST, command-deny REQUEST, jobs, jobs-on, jobs-off, job-stop JOB, fetch-on GRANT, fetch-off, workspace [ABSOLUTE_PATH|--clear], approve REQUEST CODE, deny REQUEST CODE, revoke GRANT, quit'
let stopping = false
function stop(exitCode) {
  if (stopping) return
  stopping = true
  process.exitCode = exitCode
  input.close()
  // Pause immediately, even if the console is awaiting a control response.
  void service.close().catch(() => {})
}
const interrupt = () => stop(130)
const terminate = () => stop(143)
process.on('SIGINT', interrupt)
process.on('SIGTERM', terminate)
input.on('SIGINT', interrupt)

async function control(path, payload) {
  const result = await requestControl(service.controlSocketPath, service.controlAuthorization, path, payload)
  return result.body || 'OK'
}

const run = promisify(execFile)
async function funnelStatus() {
  const status = { backend: 'unavailable', configuration: 'unknown', publicReachability: 'unverified' }
  const options = { timeout: 1500, maxBuffer: 256 * 1024,
    env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LANG: 'en_US.UTF-8', HOME: homedir(), TAILSCALE_BE_CLI: '1' } }
  try {
    const { stdout } = await run('tailscale', ['status', '--json', '--peers=false'], options)
    const backend = JSON.parse(stdout).BackendState
    if (typeof backend !== 'string') return status
    status.backend = backend === 'Running' ? 'running' : 'not-running'
    const config = JSON.parse((await run('tailscale', ['funnel', 'status', '--json'], options)).stdout)
    const { hostname, port } = service.mcpUrl
    const httpsPort = port || '443'
    const authority = hostname + ':' + httpsPort
    const configured = [config, ...Object.values(config?.Foreground ?? {})].some(entry =>
      entry?.TCP?.[httpsPort]?.HTTPS === true && entry?.AllowFunnel?.[authority] === true &&
      entry?.Web?.[authority]?.Handlers?.['/']?.Proxy === service.loopbackUrl.origin)
    status.configuration = configured ? 'configured' : 'absent'
  } catch {
    // Tailscale is optional for local preparation. Keep unreadable status unknown.
  }
  return status
}

console.log(`${publicOrigin ? 'Canonical' : 'Loopback'} MCP URL: ${service.mcpUrl.href}`)
console.log(commands)
try {
  for await (const line of input) {
    if (stopping) break
    const [command, first, second] = line.trim().split(/\s+/)
    if (command === 'quit') break
    try {
      if (['status', 'pairings', 'grants', 'activity', 'jobs'].includes(command)) console.log(await control('/' + command))
      else if (command === 'tunnel-status' && publicOrigin) console.log(JSON.stringify(await funnelStatus()))
      else if (command === 'diagnostics') {
        const preview = JSON.parse(await control('/diagnostics'))
        console.log(JSON.stringify(preview, null, 2))
      } else if (command === 'clear-activity') console.log(await control('/activity/clear', {}))
      else if (command === 'workspace') {
        const path = line.trim().slice('workspace'.length).trimStart()
        const payload = path ? { path: path === '--clear' ? null : path } : undefined
        console.log(await control('/workspace', payload))
      } else if (command === 'mode') console.log(await control('/mode', { mode: first, grantId: second }))
      else if (command === 'command-approvals') {
        console.log('Native commands use your Mac account permissions and can access other folders and the network.')
        console.log(await control('/command-approvals'))
      } else if (command === 'command-approve' || command === 'command-deny') {
        console.log(await control('/command-decide', { id: first, approved: command === 'command-approve' }))
      } else if (command === 'jobs-on' || command === 'jobs-off') {
        console.log(await control('/jobs-toggle', { enabled: command === 'jobs-on' }))
      } else if (command === 'job-stop') {
        console.log(await control('/job-stop', { id: first }))
      } else if (command === 'fetch-on' || command === 'fetch-off') {
        console.log(await control('/fetch-toggle', { grantId: first, enabled: command === 'fetch-on' }))
      }
      else if (command === 'approve' || command === 'deny') {
        console.log(await control('/' + command, { id: first, code: second }))
      }
      else if (command === 'revoke') console.log(await control('/revoke', { grantId: first }))
      else console.log(commands)
    } catch {
      if (!stopping) console.error('Local control unavailable')
    }
  }
} finally {
  input.close()
  try {
    await service.close()
  } finally {
    process.off('SIGINT', interrupt)
    process.off('SIGTERM', terminate)
  }
}
