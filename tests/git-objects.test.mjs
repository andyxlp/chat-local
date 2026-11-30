import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import test from 'node:test'
import { deflateSync } from 'node:zlib'
import { parseLooseObject } from '../src/core/git/objects.mjs'

function fixture(bytes, algorithm = 'sha1') {
  return { compressed: deflateSync(bytes), oid: createHash(algorithm).update(bytes).digest('hex') }
}

test('loose objects verify the expected object ID and exact type and size', () => {
  for (const algorithm of ['sha1', 'sha256']) {
    const { compressed, oid } = fixture(Buffer.from('blob 7\0fixture'), algorithm)
    assert.deepEqual(parseLooseObject(compressed, oid), { type: 'blob', bytes: Buffer.from('fixture') })
    assert.throws(() => parseLooseObject(compressed, 'f'.repeat(oid.length)), { code: 'GIT_OBJECT_INVALID' })
  }
  for (const invalid of ['blob 6\0fixture', 'blob 07\0fixture', 'unknown 7\0fixture', 'blob 7fixture']) {
    const { compressed, oid } = fixture(Buffer.from(invalid))
    assert.throws(() => parseLooseObject(compressed, oid), { code: 'GIT_OBJECT_INVALID' })
  }
})

test('loose objects reject extra compressed bytes and bound decompression', () => {
  const { compressed, oid } = fixture(Buffer.from('blob 2\0ok'))
  assert.throws(() => parseLooseObject(Buffer.concat([compressed, Buffer.from('extra')]), oid), { code: 'GIT_OBJECT_INVALID' })
  const oversized = fixture(Buffer.alloc(2 * 1024 * 1024 + 128, 0x61))
  assert.throws(() => parseLooseObject(oversized.compressed, oversized.oid), { code: 'GIT_LIMIT' })
})
