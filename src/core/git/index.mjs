import { createHash } from 'node:crypto'
import { isWorkspaceRelativePath } from '../files/workspace.mjs'
import { GitInspectionError } from './errors.mjs'

const sizeLimit = 2 * 1024 * 1024
const entryLimit = 4096
const nameLimit = 4096
const allowedModes = new Set([0o100644, 0o100755, 0o120000, 0o160000])
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true })

const invalid = () => new GitInspectionError('GIT_INDEX_INVALID')
const unsupported = () => new GitInspectionError('GIT_INDEX_UNSUPPORTED')
const limited = () => new GitInspectionError('GIT_LIMIT')

function verifiedObjectFormat(bytes) {
  for (const [algorithm, oidLength] of [['sha1', 20], ['sha256', 32]]) {
    const end = bytes.length - oidLength
    if (end < 12) continue
    const digest = createHash(algorithm).update(bytes.subarray(0, end)).digest()
    if (digest.equals(bytes.subarray(end))) return { algorithm, oidLength, end }
  }
  throw invalid()
}

function removeSuffix(bytes, offset, end, previousLength) {
  let count = 0
  for (let start = offset; offset < end; offset++) {
    const byte = bytes[offset]
    count = (offset === start ? 0 : (count + 1) * 128) + (byte & 127)
    if (count > previousLength) throw invalid()
    if (!(byte & 128)) return { count, offset: offset + 1 }
  }
  throw invalid()
}

function visiblePath(bytes) {
  try {
    const path = decoder.decode(bytes)
    if (isWorkspaceRelativePath(path)) return path
  } catch {
    // Git stores undecodable byte filenames too. Keep them out of tool results.
  }
  return undefined
}

export function parseGitIndex(bytes) {
  if (!Buffer.isBuffer(bytes) || bytes.length < 32) throw invalid()
  if (bytes.length > sizeLimit) throw limited()
  if (bytes.toString('latin1', 0, 4) !== 'DIRC') throw invalid()
  const version = bytes.readUInt32BE(4)
  if (version < 2 || version > 4) throw unsupported()
  const count = bytes.readUInt32BE(8)
  if (count > entryLimit) throw limited()
  const { algorithm, oidLength, end } = verifiedObjectFormat(bytes)
  const entries = []
  let previous = Buffer.alloc(0)
  let previousStage = 0
  let offset = 12

  for (let index = 0; index < count; index++) {
    const start = offset
    if (offset + 42 + oidLength > end) throw invalid()
    const mode = bytes.readUInt32BE(offset + 24)
    const oid = bytes.toString('hex', offset + 40, offset + 40 + oidLength)
    const flags = bytes.readUInt16BE(offset + 40 + oidLength)
    const stage = (flags >>> 12) & 3
    offset += 42 + oidLength
    let extended = 0
    if (flags & 0x4000) {
      if (version === 2 || offset + 2 > end) throw invalid()
      extended = bytes.readUInt16BE(offset)
      if (extended & ~0x6000) throw unsupported()
      offset += 2
    }
    let prefix = Buffer.alloc(0)
    if (version === 4) {
      const removed = removeSuffix(bytes, offset, end, previous.length)
      offset = removed.offset
      prefix = previous.subarray(0, previous.length - removed.count)
    }
    const nul = bytes.indexOf(0, offset)
    if (nul < 0 || nul >= end) throw invalid()
    if (prefix.length + nul - offset > nameLimit) throw limited()
    const name = Buffer.concat([prefix, bytes.subarray(offset, nul)])
    if (name.length === 0 || (flags & 0xfff) !== Math.min(name.length, 0xfff)) throw invalid()
    if (!allowedModes.has(mode)) throw unsupported()
    const order = Buffer.compare(previous, name)
    if (index && (order > 0 || (order === 0 && previousStage >= stage))) throw invalid()
    previous = name
    previousStage = stage
    offset = nul + 1
    if (version !== 4) {
      const padded = start + Math.ceil((offset - start) / 8) * 8
      if (padded > end || bytes.subarray(offset, padded).some(byte => byte !== 0)) throw invalid()
      offset = padded
    }
    const path = visiblePath(name)
    if (path) entries.push({ path, oid, mode, stage, skipWorktree: Boolean(extended & 0x4000),
      intentToAdd: Boolean(extended & 0x2000) })
  }

  while (offset < end) {
    if (offset + 8 > end) throw invalid()
    const size = bytes.readUInt32BE(offset + 4)
    if (bytes[offset] < 65 || bytes[offset] > 90) throw unsupported()
    offset += 8 + size
    if (offset > end) throw invalid()
  }
  return { algorithm, entries }
}
