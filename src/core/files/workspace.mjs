import { spawn } from 'node:child_process'
import { createHash } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'

const limit = 256 * 1024
const helper = fileURLToPath(new URL('../../../build/workspace-file', import.meta.url))
const safeName = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/
const secretName = /^(?:id_(?:rsa|dsa|ed25519|ecdsa)(?:\.|$)|authorized_keys$)|(?:password|secret|credential|token|keychain)|\.(?:env|pem|key|p12|pfx|kdbx)$/i

export class WorkspaceConflict extends Error {}

export async function openWorkspace(path, stateDirectory) {
  const root = await realpath(path)
  const state = await realpath(stateDirectory)
  if (root === '/' || root === homedir() || root === state ||
      root.startsWith(state + '/') || state.startsWith(root + '/') ||
      root === '/Users' || /\/(?:Library|\.git|\.ssh|\.aws|\.gnupg|\.codex)(?:\/|$)/i.test(root)) {
    throw new Error('Workspace overlaps protected storage')
  }
  const identity = await stat(root, { bigint: true })
  if (!identity.isDirectory()) throw new Error('Workspace must be a directory')
  const stagingIdentity = await stat(state, { bigint: true })
  const rootArgs = [root, String(identity.dev), String(identity.ino)]
  const args = [...rootArgs, state, String(stagingIdentity.dev), String(stagingIdentity.ino)]
  const run = (action, name, content, signal) => {
    if (!safeName.test(name) || secretName.test(name)) throw new Error('File unavailable')
    const input = Buffer.from(content)
    if (input.length > limit) throw new Error('File too large')
    return new Promise((resolve, reject) => {
      const child = spawn(helper, [action, ...args, name], {
        signal, timeout: 3000, stdio: ['pipe', 'pipe', 'ignore'], env: {},
      })
      const chunks = []
      let size = 0
      child.stdout.on('data', chunk => {
        size += chunk.length
        if (size > limit) child.kill()
        else chunks.push(chunk)
      })
      child.stdin.on('error', () => child.kill())
      child.on('error', reject)
      child.on('close', code => {
        if (code === 2 && action === 'create') reject(new WorkspaceConflict('File already exists'))
        else if (code !== 0 || size > limit) reject(new Error('File unavailable'))
        else resolve(Buffer.concat(chunks))
      })
      child.stdin.end(input)
    })
  }
  return {
    id: createHash('sha256').update(JSON.stringify(rootArgs)).digest('hex'),
    async read(name, signal) {
      return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })
        .decode(await run('read', name, '', signal))
    },
    async create(name, content, signal) {
      await run('create', name, content, signal)
    },
  }
}
