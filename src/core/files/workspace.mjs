import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const limit = 256 * 1024
const helper = fileURLToPath(new URL('../../../build/workspace-file', import.meta.url))
const runHelper = promisify(execFile)
const unsupportedNameCharacter = /[^\p{L}\p{M}\p{N}_. ()-]/u
const secretName = /^(?:id_(?:rsa|dsa|ed25519|ecdsa)(?:\.|$)|authorized_keys$)|(?:password|secret|credential|token|keychain)|\.(?:env|pem|key|p12|pfx|kdbx)$/i

export class WorkspaceConflict extends Error {}
export class WorkspaceLimit extends Error {}
export class WorkspaceOutcomeUnknown extends Error {}

export async function assertPrivateState(path, identity) {
  const canonical = await realpath(path)
  await runHelper(helper, ['check-state', canonical, String(identity.dev), String(identity.ino)], {
    timeout: 3000, env: {},
  }).catch(() => { throw new Error('State directory must be owner-only with mode 0700 and no extended ACL') })
}

function protectedName(name) {
  const normalized = name.normalize('NFKC')
  return normalized.startsWith('.') || /^(?:Library|node_modules)$/i.test(normalized) || secretName.test(normalized)
}

function visibleName(name) {
  if (unsupportedNameCharacter.test(name) || !name.trim() || Buffer.byteLength(name) > 128 ||
      /\p{Default_Ignorable_Code_Point}/u.test(name)) return false
  return !protectedName(name)
}

function decodeEntries(buffer, allowRoot = false) {
  return buffer.toString().split('\n').filter(Boolean).map(line => {
    const [name, kind, size, modified, created, sha256] = line.split('\t')
    const entry = { name, type: kind === 'd' ? 'directory' : 'file', size: Number(size), modified: Number(modified) }
    if (created !== undefined) entry.created = Number(created)
    if (sha256) entry.sha256 = sha256
    return entry
  }).filter(entry => visibleName(entry.name) || (allowRoot && entry.name === '.' && entry.type === 'directory'))
}

export async function openWorkspace(path, stateDirectory) {
  const root = await realpath(path)
  const state = await realpath(stateDirectory)
  const home = await realpath(homedir())
  if (root === '/' || root === home || home.startsWith(root + '/') ||
      root === state || root.startsWith(state + '/') || state.startsWith(root + '/') ||
      root.split('/').some(protectedName)) {
    throw new Error('Workspace overlaps protected storage')
  }
  const identity = await stat(root, { bigint: true })
  if (!identity.isDirectory()) throw new Error('Workspace must be a directory')
  const stagingIdentity = await stat(state, { bigint: true })
  const rootArgs = [root, String(identity.dev), String(identity.ino)]
  const args = [...rootArgs, state, String(stagingIdentity.dev), String(stagingIdentity.ino)]
  const run = (action, name, content, signal, commitExpiresAt) => {
    const parts = name.split('/')
    const rootRequest = (action === 'list' && name === '') || (action === 'info' && name === '.')
    if (!rootRequest &&
        (Buffer.byteLength(name) > 512 || parts.length > 20 || !parts.every(visibleName) || (action === 'create' && parts.length !== 1))) {
      throw new Error('File unavailable')
    }
    const input = Buffer.from(content)
    if (input.length > limit) throw new Error('File too large')
    signal?.throwIfAborted()
    const creating = action === 'create'
    const stagingName = creating ? '.chatlocal-' + randomBytes(12).toString('hex') : undefined
    const command = [action, ...args, name]
    if (creating) command.push(String(input.length), stagingName)
    return new Promise((resolve, reject) => {
      const child = spawn(helper, command, {
        signal: creating ? undefined : signal, timeout: 3000, stdio: ['pipe', 'pipe', 'ignore'], env: {},
      })
      const cancelCreate = () => {
        if (!child.stdin.writableEnded) child.stdin.end()
      }
      if (creating) signal?.addEventListener('abort', cancelCreate, { once: true })
      const chunks = []
      let size = 0
      let ready = ''
      let stagedInode
      let commitRequested = false
      let childError
      child.stdout.on('data', chunk => {
        size += chunk.length
        if (creating) {
          if (size > 22 || stagedInode) return child.kill()
          ready += chunk.toString('latin1')
          if (!ready.endsWith('\n')) return
          const identity = /^R([1-9][0-9]{0,19})\n$/.exec(ready)
          if (!identity) return child.kill()
          stagedInode = identity[1]
          if (!signal?.aborted && Date.now() < commitExpiresAt) {
            commitRequested = true
            child.stdin.end('C')
          } else cancelCreate()
        } else if (size > limit) child.kill()
        else chunks.push(chunk)
      })
      child.stdin.on('error', () => child.kill())
      // Node can report cancellation before the process closes its streams.
      child.on('error', error => { childError ??= error })
      child.on('close', async (code, killedBy) => {
        if (creating) signal?.removeEventListener('abort', cancelCreate)
        if (stagedInode && killedBy) {
          const cleanup = spawn(helper, ['discard', ...args, stagingName, stagedInode], {
            stdio: 'ignore', env: {}, timeout: 1000,
          })
          await new Promise(resolve => {
            cleanup.on('error', () => {})
            cleanup.once('close', resolve)
          })
        }
        const truncated = action === 'list' && code === 3
        if (commitRequested && (code === null || childError)) reject(new WorkspaceOutcomeUnknown())
        else if (childError) reject(childError)
        else if (code === 2 && creating) reject(new WorkspaceConflict('File already exists'))
        else if (code === 3 && !truncated) reject(new WorkspaceLimit('Workspace operation limit reached'))
        else if ((code !== 0 && !truncated) || size > limit) reject(new Error('File unavailable'))
        else resolve({ output: Buffer.concat(chunks), truncated })
      })
      if (creating) child.stdin.write(input)
      else child.stdin.end(input)
    })
  }
  return {
    canCreate: visibleName,
    canonicalPath: root,
    id: createHash('sha256').update(JSON.stringify(rootArgs)).digest('hex'),
    async list(name, signal) {
      const { output, truncated } = await run('list', name, '', signal)
      const entries = decodeEntries(output).sort((a, b) => a.name < b.name ? -1 : Number(a.name > b.name))
      return { entries, truncated }
    },
    async info(name, signal, includeHash = false) {
      const { output } = await run(includeHash ? 'fingerprint' : 'info', name, '', signal)
      const [entry] = decodeEntries(output, name === '.' && !includeHash)
      if (!entry || (includeHash && !entry.sha256)) throw new Error('File unavailable')
      return entry
    },
    async read(name, signal) {
      return (await run('read', name, '', signal)).output
    },
    async create(name, content, signal, commitExpiresAt) {
      await run('create', name, content, signal, commitExpiresAt)
    },
  }
}
