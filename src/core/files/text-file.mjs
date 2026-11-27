import { createHash } from 'node:crypto'

const signatures = [
  [Buffer.from([0xef, 0xbb, 0xbf]), 'utf-8'],
  [Buffer.from([0xff, 0xfe]), 'utf-16le'],
  [Buffer.from([0xfe, 0xff]), 'utf-16be'],
]

function startsWith(bytes, prefix) {
  return bytes.subarray(0, prefix.length).equals(prefix)
}

function fileMetadata(bytes, encoding, bom) {
  return { sha256: createHash('sha256').update(bytes).digest('hex'), size: bytes.length, encoding, bom }
}

export function decodeWorkspaceText(bytes) {
  if (startsWith(bytes, Buffer.from([0xff, 0xfe, 0, 0])) || startsWith(bytes, Buffer.from([0, 0, 0xfe, 0xff]))) {
    throw new Error('Unsupported text encoding')
  }
  const [bom, encoding] = signatures.find(([prefix]) => startsWith(bytes, prefix)) ?? [Buffer.alloc(0), 'utf-8']
  const decoder = new TextDecoder(encoding, { fatal: true, ignoreBOM: true })
  const content = decoder.decode(bytes.subarray(bom.length))
  return {
    content,
    metadata: fileMetadata(bytes, encoding, bom.length !== 0),
    byteRange(offset, limit) {
      const end = Math.min(bytes.length, offset + limit)
      if (offset >= bytes.length) return ''
      if ((offset > 0 && offset < bom.length) || end < bom.length ||
          (encoding !== 'utf-8' && (offset % 2 || end % 2))) throw new RangeError('Invalid text range')
      try {
        return decoder.decode(bytes.subarray(Math.max(bom.length, offset), end))
      } catch {
        throw new RangeError('Invalid text range')
      }
    },
    metadataForEdit(value) {
      if (!value.isWellFormed()) throw new Error('Invalid text')
      const encoded = Buffer.from(value, encoding === 'utf-8' ? 'utf8' : 'utf16le')
      if (encoding === 'utf-16be') encoded.swap16()
      const updated = Buffer.concat([bom, encoded])
      return fileMetadata(updated, encoding, bom.length !== 0)
    },
  }
}
