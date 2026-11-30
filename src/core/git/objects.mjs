import { createHash } from 'node:crypto'
import { inflateSync } from 'node:zlib'
import { GitInspectionError } from './errors.mjs'

const objectLimit = 2 * 1024 * 1024
const headerLimit = 32
const invalid = () => new GitInspectionError('GIT_OBJECT_INVALID')
const limited = () => new GitInspectionError('GIT_LIMIT')

export function parseLooseObject(compressed, oid) {
  if (!Buffer.isBuffer(compressed) || typeof oid !== 'string' || !/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/u.test(oid)) {
    throw invalid()
  }
  if (compressed.length > objectLimit + 64 * 1024) throw limited()
  let inflated
  try {
    inflated = inflateSync(compressed, { maxOutputLength: objectLimit + headerLimit, info: true })
  } catch (error) {
    throw error.code === 'ERR_BUFFER_TOO_LARGE' ? limited() : invalid()
  }
  if (inflated.engine.bytesWritten !== compressed.length) throw invalid()
  const bytes = inflated.buffer
  const separator = bytes.indexOf(0)
  if (separator < 0 || separator >= headerLimit) throw invalid()
  const header = /^(blob|tree|commit|tag) (0|[1-9]\d{0,9})$/u.exec(bytes.toString('latin1', 0, separator))
  if (!header) throw invalid()
  const [, type, size] = header
  const content = bytes.subarray(separator + 1)
  if (content.length > objectLimit) throw limited()
  if (content.length !== Number(size)) throw invalid()
  const algorithm = oid.length === 40 ? 'sha1' : 'sha256'
  if (createHash(algorithm).update(bytes).digest('hex') !== oid) throw invalid()
  return { type, bytes: content }
}
