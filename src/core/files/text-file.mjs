import { createHash } from 'node:crypto'

const signatures = new Map([
  ['utf-8', Buffer.from([0xef, 0xbb, 0xbf])],
  ['utf-16le', Buffer.from([0xff, 0xfe])],
  ['utf-16be', Buffer.from([0xfe, 0xff])],
])
const utf32Signatures = [Buffer.from([0xff, 0xfe, 0, 0]), Buffer.from([0, 0, 0xfe, 0xff])]

export class TextEncodingError extends Error {}

function startsWith(bytes, prefix) {
  return bytes.subarray(0, prefix.length).equals(prefix)
}

function fileMetadata(bytes, encoding, bom) {
  return { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, encoding, bom }
}

export function encodeWorkspaceText(value, { encoding = 'utf-8', bom = encoding !== 'utf-8' } = {}) {
  if (!signatures.has(encoding) || !value.isWellFormed() || value.includes('\0') || (encoding !== 'utf-8' && !bom)) {
    throw new TextEncodingError('Invalid or unsupported text encoding')
  }
  if (!bom && value.startsWith('\ufeff')) {
    throw new TextEncodingError('A literal leading U+FEFF requires a separate byte order mark')
  }
  const content = Buffer.from(value, encoding === 'utf-8' ? 'utf8' : 'utf16le')
  if (encoding === 'utf-16be') content.swap16()
  const prefix = signatures.get(encoding)
  const bytes = bom ? Buffer.concat([prefix, content]) : content
  if (utf32Signatures.some(signature => startsWith(bytes, signature))) {
    throw new TextEncodingError('Unsupported text encoding')
  }
  return { bytes, metadata: fileMetadata(bytes, encoding, Boolean(bom)) }
}

export function decodeWorkspaceText(bytes) {
  if (utf32Signatures.some(signature => startsWith(bytes, signature))) {
    throw new TextEncodingError('Unsupported text encoding')
  }
  const detected = [...signatures].find(([, prefix]) => startsWith(bytes, prefix))
  const encoding = detected?.[0] ?? 'utf-8'
  const bom = detected?.[1].length ?? 0
  const decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: true })
  let content
  try {
    content = decoder.decode(bytes.subarray(bom))
  } catch {
    throw new TextEncodingError('Invalid text encoding')
  }
  if (content.includes('\0')) throw new TextEncodingError('Text contains a NUL character')
  return {
    content,
    metadata: fileMetadata(bytes, encoding, bom !== 0),
    byteRange(offset, limit) {
      const end = Math.min(bytes.length, offset + limit)
      if (offset >= bytes.length) return ''
      if ((offset > 0 && offset < bom) || end < bom ||
          (encoding !== 'utf-8' && (offset % 2 || end % 2))) throw new RangeError('Invalid text range')
      try {
        return decoder.decode(bytes.subarray(Math.max(bom, offset), end))
      } catch {
        throw new RangeError('Invalid text range')
      }
    },
    metadataForEdit(value) {
      return encodeWorkspaceText(value, { encoding, bom: bom !== 0 }).metadata
    },
  }
}
