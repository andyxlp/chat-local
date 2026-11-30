import { execFile, spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { realpath, stat } from 'node:fs/promises'
import { homedir } from 'node:os'
import { fileURLToPath } from 'node:url'
import { promisify } from 'node:util'

const limit = 256 * 1024
const unconfirmedPublication = 5
const helper = fileURLToPath(new URL('../../../build/workspace-file', import.meta.url))
const runHelper = promisify(execFile)
const unsupportedNameCharacter = /[^\p{L}\p{M}\p{N}\p{P} +&=%~$]/u
const forbiddenNameCharacter = /[\\/:]/u
const secretName = /^(?:id_(?:rsa|dsa|ed25519|ecdsa)(?:\.|$)|authorized_keys$)|(?:password|secret|credential|token|keychain)|\.(?:env|pem|key|p12|pfx|kdbx)$/i
const browserStoreNames = new Set([
  'cookies', 'extension cookies', 'local state', 'login data', 'login data for account', 'web data',
  'current session', 'last session', 'current tabs', 'last tabs', 'sessions_encrypted',
  'key3.db', 'key4.db', 'logins.json', 'cookies.sqlite', 'sessionstore.jsonlz4', 'sessionstore-backups',
])

export class WorkspaceConflict extends Error {}
export class WorkspaceLimit extends Error {}
export class WorkspaceOutcomeUnknown extends Error {}

export async function assertPrivateState(path, identity) {
  const canonical = await realpath(path)
  const stateArgs = [canonical, String(identity.dev), String(identity.ino)]
  await runHelper(helper, ['check-state', ...stateArgs], {
    timeout: 3000, env: {},
  }).catch(() => { throw new Error('State directory must be owner-only with mode 0700, no extended ACL, and trusted ancestors') })
  return stateArgs
}

async function discardStage(stateArgs, name, inode) {
  try {
    await runHelper(helper, ['discard', ...stateArgs, name, inode], { env: {}, timeout: 1000 })
    return true
  } catch (error) {
    return error.code === 4 // The recorded identity is no longer at the staging name.
  }
}

export async function recoverStagedWrites(stateArgs, journal) {
  const deadline = performance.now() + 2000
  for (const { name, inode } of journal.entries()) {
    if (performance.now() >= deadline) break
    if (await discardStage(stateArgs, name, inode)) journal.remove(name, inode)
  }
}

function protectedName(name) {
  const normalized = name.normalize('NFKC')
  const storeName = normalized.toLowerCase().replace(/-(?:journal|wal|shm)$/u, '')
  return normalized.startsWith('.') || /^(?:Library|node_modules)$/i.test(normalized) || secretName.test(normalized) ||
    browserStoreNames.has(storeName) || /^(?:session|tabs|apps)_\d+$/u.test(storeName)
}

function visibleName(name) {
  if (unsupportedNameCharacter.test(name) || forbiddenNameCharacter.test(name.normalize('NFKC')) ||
      !name.trim() || Buffer.byteLength(name) > 128 ||
      /\p{Default_Ignorable_Code_Point}/u.test(name)) return false
  return !protectedName(name)
}

export function isWorkspaceRelativePath(name) {
  if (Buffer.byteLength(name) > 512) return false
  const parts = name.split('/')
  return parts.length <= 20 && parts.every(visibleName)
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

export async function openWorkspace(path, stateDirectory, { stagingJournal, stateArgs: pinnedState } = {}) {
  const root = await realpath(path)
  const state = pinnedState?.[0] ?? await realpath(stateDirectory)
  const home = await realpath(homedir())
  if (root === '/' || root === home || home.startsWith(root + '/') ||
      root === state || root.startsWith(state + '/') || state.startsWith(root + '/') ||
      root.split('/').some(protectedName)) {
    throw new Error('Workspace overlaps protected storage')
  }
  const identity = await stat(root, { bigint: true })
  if (!identity.isDirectory()) throw new Error('Workspace must be a directory')
  const rootArgs = [root, String(identity.dev), String(identity.ino)]
  const stateArgs = pinnedState ?? await assertPrivateState(state, await stat(state, { bigint: true }))
  const args = [...rootArgs, ...stateArgs]
  const run = (action, name, content, signal, commitExpiresAt, expectedHash) => {
    const rootRequest = (action === 'list' && name === '') || (action === 'info' && name === '.')
    if (!rootRequest && !isWorkspaceRelativePath(name)) {
      throw new Error('File unavailable')
    }
    const input = Buffer.from(content)
    if (input.length > limit) throw new Error('File too large')
    signal?.throwIfAborted()
    const writing = action === 'create' || action === 'replace'
    const stagingName = writing ? '.chatlocal-' + randomBytes(12).toString('hex') : undefined
    const command = [action, ...args, name]
    if (writing) command.push(String(input.length), stagingName)
    if (action === 'replace') command.push(expectedHash.toLowerCase())
    return new Promise((resolve, reject) => {
      const child = spawn(helper, command, {
        signal: writing ? undefined : signal, timeout: 3000, stdio: ['pipe', 'pipe', 'ignore'], env: {},
      })
      const cancelWrite = () => {
        if (!child.stdin.writableEnded) child.stdin.end()
      }
      if (writing) signal?.addEventListener('abort', cancelWrite, { once: true })
      const chunks = []
      let size = 0
      let ready = ''
      let stagedInode
      let recorded = false
      let commitRequested = false
      let childError
      child.stdout.on('data', chunk => {
        if (writing) {
          ready += chunk.toString('latin1')
          if (ready.length > (stagedInode ? 2 : 22) || commitRequested) return child.kill()
          if (!ready.endsWith('\n')) return
          if (!stagedInode) {
            const identity = /^S([1-9][0-9]{0,19})\n$/.exec(ready)
            if (!identity) return child.kill()
            stagedInode = identity[1]
            ready = ''
            if (stagingJournal) {
              try {
                stagingJournal.add(stagingName, stagedInode)
                recorded = true
              } catch (error) {
                childError = error
                return cancelWrite()
              }
            }
            if (signal?.aborted || Date.now() >= commitExpiresAt) return cancelWrite()
            return child.stdin.write('J')
          }
          if (ready !== 'R\n') return child.kill()
          if (!signal?.aborted && Date.now() < commitExpiresAt) {
            commitRequested = true
            child.stdin.end('C')
          } else cancelWrite()
        } else {
          size += chunk.length
          if (size > limit) child.kill()
          else chunks.push(chunk)
        }
      })
      child.stdin.on('error', () => child.kill())
      // Node can report cancellation before the process closes its streams.
      child.on('error', error => { childError ??= error })
      child.on('close', async (code, killedBy) => {
        if (writing) signal?.removeEventListener('abort', cancelWrite)
        if (stagedInode && (recorded || killedBy)) {
          const cleared = code === 0 || await discardStage(stateArgs, stagingName, stagedInode)
          if (recorded && cleared) {
            try {
              stagingJournal.remove(stagingName, stagedInode)
            } catch {
              // A stale record can be reconciled on restart.
            }
          }
        }
        const truncated = action === 'list' && code === 3
        if (commitRequested && (code === null || code === unconfirmedPublication || childError)) {
          reject(new WorkspaceOutcomeUnknown())
        } else if (childError) reject(childError)
        else if (code === 2 && writing) reject(new WorkspaceConflict('File version changed'))
        else if (code === 3 && !truncated) reject(new WorkspaceLimit('Workspace operation limit reached'))
        else if ((code !== 0 && !truncated) || size > limit) reject(new Error('File unavailable'))
        else resolve({ output: Buffer.concat(chunks), truncated })
      })
      if (writing) child.stdin.write(input)
      else child.stdin.end(input)
    })
  }
  return {
    canCreate: isWorkspaceRelativePath,
    canPublish: rootArgs[1] === stateArgs[1],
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
    async read(name, signal, { legacyPath = false } = {}) {
      if (legacyPath) {
        if (name.startsWith(root + '/')) name = name.slice(root.length + 1)
        else if (name.startsWith('./')) name = name.slice(2)
      }
      return (await run('read', name, '', signal)).output
    },
    async create(name, content, signal, commitExpiresAt) {
      await run('create', name, content, signal, commitExpiresAt)
    },
    async replace(name, content, expectedHash, signal, commitExpiresAt) {
      await run('replace', name, content, signal, commitExpiresAt, expectedHash)
    },
    spawnCommand(command) {
      return spawn(helper, ['execute', ...args, command], { detached: true, env: {}, stdio: ['pipe', 'pipe', 'pipe'] })
    },
  }
}
