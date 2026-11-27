import { open, realpath } from 'node:fs/promises'
import { constants } from 'node:fs'
import { request } from 'node:http'
import { dirname, join } from 'node:path'
import { createInterface } from 'node:readline'
import { startLocalAlpha } from '../core/local-alpha.mjs'

const usage = 'Usage: npm run alpha -- STATE_DIR WORKSPACE CLIENT_JSON [PORT]'
const [state, workspace, clientPath, portArg = '47382', extra] = process.argv.slice(2)
if (!state || !workspace || !clientPath || !/^\d{1,5}$/.test(portArg) ||
    Number(portArg) < 1024 || Number(portArg) > 65535 || extra) {
  console.error(usage)
  process.exit(2)
}

async function readClient() {
  if (await realpath(dirname(clientPath)) !== await realpath(state)) {
    throw new Error('Client registration must be inside the private state directory')
  }
  const file = await open(clientPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK)
  try {
    const info = await file.stat()
    if (!info.isFile() || info.uid !== process.getuid() || info.nlink !== 1 ||
        (info.mode & 0o777) !== 0o600 || info.size > 8192) {
      throw new Error('Client registration must be an owner-only 0600 regular file')
    }
    return JSON.parse(await file.readFile({ encoding: 'utf8' }))
  } finally {
    await file.close()
  }
}

let service
try {
  service = await startLocalAlpha(state, { workspace, client: await readClient(), port: Number(portArg) })
} catch (error) {
  if (error.code === 'EADDRINUSE') {
    console.error('ChatLocal startup failed. The loopback port or control socket is in use.')
  } else {
    console.error('ChatLocal startup failed. Check the local client registration and directories.')
  }
  process.exit(1)
}
const input = createInterface({ input: process.stdin, output: process.stdout, terminal: process.stdin.isTTY })
const commands = 'Commands: status, grants, diagnostics, activity, clear-activity, mode off|review|edit, workspace ABSOLUTE_PATH, approve REQUEST CODE, deny REQUEST CODE, revoke GRANT, quit'

function control(path, payload) {
  return new Promise((resolve, reject) => {
    const req = request({
      socketPath: join(state, 'control.sock'), path, method: payload ? 'POST' : 'GET',
      headers: { authorization: service.controlAuthorization, 'content-type': 'application/json' },
    }, async response => {
      let body = ''
      try {
        for await (const chunk of response) body += chunk
        resolve(body || 'OK')
      } catch (error) {
        reject(error)
      }
    })
    req.on('error', reject)
    req.end(payload ? JSON.stringify(payload) : undefined)
  })
}

console.log(`Loopback MCP URL: ${service.mcpUrl.href}`)
console.log(commands)
try {
  for await (const line of input) {
    const [command, first, second] = line.trim().split(/\s+/)
    if (command === 'quit') break
    try {
      if (['status', 'grants', 'activity'].includes(command)) console.log(await control('/' + command))
      else if (command === 'diagnostics') {
        const preview = JSON.parse(await control('/diagnostics'))
        console.log(JSON.stringify(preview, null, 2))
      } else if (command === 'clear-activity') console.log(await control('/activity/clear', {}))
      else if (command === 'workspace') {
        console.log(await control('/workspace', { path: line.trim().slice('workspace'.length).trimStart() }))
      } else if (command === 'mode') console.log(await control('/mode', { mode: first }))
      else if (command === 'approve' || command === 'deny') {
        console.log(await control('/' + command, { id: first, code: second }))
      }
      else if (command === 'revoke') console.log(await control('/revoke', { grantId: first }))
      else console.log(commands)
    } catch {
      console.error('Local control unavailable')
    }
  }
} finally {
  input.close()
  await service.close()
}
