import { randomBytes } from 'node:crypto'
import { commandOutputLimit, runBackgroundCommand } from './foreground.mjs'

const globalActiveLimit = 8
const clientActiveLimit = 4
const retainedJobLimit = 64
const frameLimit = 128
const frameBytes = 4096
const framesPerPage = 8
const active = entry => entry.state === 'running' || entry.state === 'stopping'
const owned = (entry, binding) => entry.clientId === binding.clientId && entry.grantId === binding.grantId &&
  entry.workspaceId === binding.workspaceId
const metadata = ({ id, state, startedAt, finishedAt, exitCode }) => ({ id, state, startedAt, finishedAt, exitCode })

function append(entry, stream, bytes) {
  if (entry.hidden || !active(entry)) return
  let offset = 0
  while (offset < bytes.length && entry.output.length < frameLimit) {
    let end = Math.min(bytes.length, offset + frameBytes, offset + commandOutputLimit - entry.bytes)
    while (end > offset && (bytes[end] & 0xc0) === 0x80) end--
    if (end === offset) break
    entry.output.push({ stream, text: bytes.toString('utf8', offset, end) })
    entry.bytes += end - offset
    offset = end
  }
  entry.truncated ||= offset < bytes.length
}

export function createJobRegistry({ now = Date.now, launch = runBackgroundCommand } = {}) {
  const entries = new Map()
  function list(binding, offset = 0, limit = 20) {
    const visible = [...entries.values()].filter(entry => !entry.hidden && (!binding || owned(entry, binding))).reverse()
    const page = visible.slice(offset, offset + limit)
    return { jobs: page.map(entry => binding ? metadata(entry) : {
      ...metadata(entry), clientId: entry.clientId, workspaceId: entry.workspaceId,
    }), next_offset: offset + page.length < visible.length ? offset + page.length : null }
  }
  function requestStop(entry) {
    if (entry.state === 'running') {
      entry.state = 'stopping'
      entry.controller.abort()
    }
    return metadata(entry)
  }
  function stop(binding, id) {
    const entry = entries.get(id)
    if (entry && !entry.hidden && (!binding || owned(entry, binding))) return requestStop(entry)
  }

  return {
    start(binding, workspace, action, authorize) {
      const startedAt = now()
      if (!Number.isSafeInteger(binding.expiresAt) || binding.expiresAt <= startedAt) return { code: 'RUN_REQUIRED' }
      const running = [...entries.values()].filter(active)
      if (running.length >= globalActiveLimit || running.filter(entry => entry.clientId === binding.clientId).length >= clientActiveLimit) {
        return { code: 'JOB_LIMIT' }
      }
      const id = randomBytes(24).toString('hex')
      if (entries.has(id)) throw new Error('Job ID could not be allocated')
      if (!authorize()) return { code: 'APPROVAL_REJECTED' }
      if (entries.size >= retainedJobLimit) {
        const oldest = [...entries.values()].find(entry => !active(entry))
        entries.delete(oldest.id)
      }
      const { clientId, grantId, workspaceId } = binding
      const controller = new AbortController()
      const entry = { id, clientId, grantId, workspaceId, startedAt, state: 'running',
        finishedAt: null, exitCode: null, controller, output: [], bytes: 0, truncated: false }
      entries.set(id, entry)
      const timer = setTimeout(() => requestStop(entry), Math.min(3_600_000, binding.expiresAt - startedAt))
      timer.unref()
      function finish(result) {
        clearTimeout(timer)
        entry.finishedAt = now()
        entry.controller = undefined
        entry.exitCode = result?.exitCode ?? null
        const termination = result?.termination
        if (termination === 'canceled' || termination === 'timeout') entry.state = termination
        else entry.state = entry.exitCode === 0 ? 'completed' : 'failed'
        entry.truncated ||= result?.truncated === true
        if (entry.hidden) entries.delete(id)
      }
      let completion
      try {
        completion = launch(workspace, action, controller.signal, (stream, bytes) => append(entry, stream, bytes))
      } catch (error) {
        completion = Promise.reject(error)
      }
      entry.settled = Promise.resolve(completion).then(finish, () => finish())
      return { job: metadata(entry) }
    },
    status(binding, id, cursor = 0) {
      const entry = entries.get(id)
      if (!entry || entry.hidden || !owned(entry, binding)) return undefined
      if (!Number.isSafeInteger(cursor) || cursor < 0 || cursor > entry.output.length) return { code: 'INVALID_CURSOR' }
      const output = entry.output.slice(cursor, cursor + framesPerPage).map(frame => ({ ...frame }))
      return { ...metadata(entry), output, next_cursor: cursor + output.length, truncated: entry.truncated }
    },
    list,
    stop,
    revoke(grantId) {
      const pending = []
      for (const [id, entry] of entries) {
        if (entry.grantId !== grantId) continue
        if (active(entry)) {
          entry.hidden = true
          entry.output.length = 0
          requestStop(entry)
          pending.push(entry.settled)
        } else entries.delete(id)
      }
      return Promise.all(pending)
    },
    stopAll() {
      const pending = [...entries.values()].filter(active)
      for (const entry of pending) requestStop(entry)
      return Promise.all(pending.map(entry => entry.settled))
    },
    owner: { list: (offset, limit) => list(undefined, offset, limit), stop: id => stop(undefined, id) },
  }
}
