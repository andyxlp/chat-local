import { createHash, randomBytes } from 'node:crypto'
import { isAbsolute, normalize } from 'node:path'

const lifetimeMs = 180_000
const capacity = 64
const clientCapacity = 8
const unsafeDisplay = /[\x00-\x08\x0b-\x1f\x7f-\x9f]|\p{Bidi_Control}/u

function snapshotAction(input) {
  const { tool, command, cwd, timeoutMs } = input
  const timeoutLimit = tool === 'start_job' ? 3_600_000 : 600_000
  if (Object.keys(input).length !== 4 || !['execute_command', 'start_job'].includes(tool) ||
      typeof command !== 'string' || !command.trim() || !command.isWellFormed() ||
      Buffer.byteLength(command) > 8192 || unsafeDisplay.test(command) ||
      typeof cwd !== 'string' || !cwd.isWellFormed() || !isAbsolute(cwd) || cwd !== normalize(cwd) ||
      Buffer.byteLength(cwd) > 1024 || unsafeDisplay.test(cwd) || /[\t\n]/u.test(cwd) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > timeoutLimit) {
    throw new TypeError('Invalid command approval action')
  }
  return Object.freeze({ tool, command, cwd, timeoutMs })
}

function digest({ tool, command, cwd, timeoutMs }) {
  return createHash('sha256').update(JSON.stringify([tool, command, cwd, timeoutMs])).digest('hex')
}

export function createCommandApprovals({ now = Date.now, monotonic = () => performance.now() } = {}) {
  const requests = new Map()
  const expired = entry => now() >= entry.expiresAt || monotonic() >= entry.deadline
  function lookup(binding, id) {
    const entry = requests.get(id)
    if (entry && entry.grantId === binding.grantId && entry.clientId === binding.clientId &&
        entry.workspaceId === binding.workspaceId && entry.generation === binding.generation &&
        Number.isSafeInteger(binding.expiresAt) && now() < binding.expiresAt) return entry
  }
  function publicStatus(entry) {
    if (expired(entry)) {
      entry.status = 'expired'
      entry.action = undefined
    }
    return { id: entry.id, status: entry.status, expiresAt: entry.expiresAt }
  }

  return {
    client: {
      request(binding, input) {
        const { clientId, grantId, workspaceId, generation, expiresAt: grantExpiry } = binding
        if (![clientId, grantId, workspaceId].every(value => typeof value === 'string' && value.length) ||
            !Number.isSafeInteger(generation) || generation < 0) throw new TypeError('Invalid approval binding')
        const time = now()
        if (!Number.isSafeInteger(grantExpiry) || grantExpiry <= time) return { code: 'REVOKED' }
        const action = snapshotAction(input)
        let clientCount = 0
        for (const [id, entry] of requests) {
          if (expired(entry)) requests.delete(id)
          else if (entry.clientId === clientId) clientCount++
        }
        if (requests.size >= capacity || clientCount >= clientCapacity) return { code: 'APPROVAL_LIMIT' }
        const ttl = Math.min(lifetimeMs, grantExpiry - time)
        const id = randomBytes(24).toString('hex')
        if (requests.has(id)) throw new Error('Approval ID could not be allocated')
        const entry = { id, clientId, grantId, workspaceId, generation, tool: action.tool, action, digest: digest(action),
          expiresAt: time + ttl, deadline: monotonic() + ttl, status: 'pending' }
        requests.set(id, entry)
        return publicStatus(entry)
      },
      status(binding, id) {
        const entry = lookup(binding, id)
        return entry && publicStatus(entry)
      },
      consume(binding, id, input) {
        const entry = lookup(binding, id)
        if (!entry || publicStatus(entry).status !== 'approved' || entry.digest !== digest(snapshotAction(input))) {
          return false
        }
        entry.status = 'consumed'
        return true
      },
    },
    owner: {
      pending() {
        const pending = []
        for (const entry of requests.values()) {
          const status = publicStatus(entry)
          if (status.status === 'pending') pending.push({ ...status, clientId: entry.clientId,
            workspaceId: entry.workspaceId, action: entry.action })
        }
        return pending
      },
      decide(id, approved) {
        const entry = requests.get(id)
        if (typeof approved !== 'boolean' || !entry || publicStatus(entry).status !== 'pending') return false
        entry.status = approved ? 'approved' : 'denied'
        entry.action = undefined
        return true
      },
      revoke(grantId) {
        for (const [id, entry] of requests) if (entry.grantId === grantId) requests.delete(id)
      },
      clearTool(tool) {
        for (const [id, entry] of requests) if (entry.tool === tool) requests.delete(id)
      },
      clear() { requests.clear() },
    },
  }
}
