import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import test from 'node:test'
import { parseGitIndex } from '../src/core/git/index.mjs'

function fixture({ version = 2, algorithm = 'sha1', entries = [], extensions = [] } = {}) {
  const header = Buffer.alloc(12)
  header.write('DIRC')
  header.writeUInt32BE(version, 4)
  header.writeUInt32BE(entries.length, 8)
  const oidLength = algorithm === 'sha256' ? 32 : 20
  const data = entries.map(({ name, stage = 0, mode = 0o100644, byte = 1, remove = 0, prefix = '', extended = 0 }) => {
    const filename = Buffer.from(name)
    const fixed = Buffer.alloc(42 + oidLength + (extended ? 2 : 0))
    fixed.writeUInt32BE(mode, 24)
    fixed.fill(byte, 40, 40 + oidLength)
    fixed.writeUInt16BE(Buffer.byteLength(prefix) + filename.length | stage << 12 | (extended ? 0x4000 : 0), 40 + oidLength)
    if (extended) fixed.writeUInt16BE(extended, 42 + oidLength)
    if (version === 4) return Buffer.concat([fixed, Buffer.from([remove]), filename, Buffer.alloc(1)])
    const padded = 8 - (fixed.length + filename.length) % 8
    return Buffer.concat([fixed, filename, Buffer.alloc(padded)])
  })
  const payload = Buffer.concat([header, ...data, ...extensions.map(label => Buffer.concat([Buffer.from(label), Buffer.alloc(4)]))])
  return Buffer.concat([payload, createHash(algorithm).update(payload).digest()])
}

test('Git index decodes stages and object format while excluding protected paths', () => {
  const bytes = fixture({ version: 3, algorithm: 'sha256', extensions: ['TREE'], entries: [
    { name: '.env' },
    { name: 'docs/report.txt', stage: 1 },
    { name: 'docs/report.txt', stage: 2, byte: 2 },
    { name: 'docs/report.txt', stage: 3, byte: 3 },
    { name: 'source.txt', mode: 0o100755, byte: 4, extended: 0x4000 },
  ] })
  const index = parseGitIndex(bytes)
  assert.equal(index.algorithm, 'sha256')
  assert.deepEqual(index.entries.map(({ path, stage, oid }) => [path, stage, oid]), [
    ['docs/report.txt', 1, '01'.repeat(32)], ['docs/report.txt', 2, '02'.repeat(32)],
    ['docs/report.txt', 3, '03'.repeat(32)], ['source.txt', 0, '04'.repeat(32)],
  ])
  assert.equal(index.entries.at(-1).mode, 0o100755)
  assert.equal(index.entries.at(-1).skipWorktree, true)
})

test('Git index v4 reconstructs paths using the previous raw path', () => {
  const index = parseGitIndex(fixture({ version: 4, entries: [
    { name: 'docs/.hidden' },
    { name: 'a.txt', prefix: 'docs/', remove: 7 },
    { name: 'b.txt', prefix: 'docs/', remove: 5 },
  ] }))
  assert.deepEqual(index.entries.map(entry => entry.path), ['docs/a.txt', 'docs/b.txt'])
})

test('Git index rejects corruption, impossible compression, and unknown required extensions', () => {
  const corrupted = fixture({ entries: [{ name: 'sample.txt' }] })
  corrupted[13] ^= 1
  assert.throws(() => parseGitIndex(corrupted), { code: 'GIT_INDEX_INVALID' })
  assert.throws(() => parseGitIndex(fixture({ version: 4, entries: [{ name: 'impossible.txt', remove: 1 }] })),
    { code: 'GIT_INDEX_INVALID' })
  assert.throws(() => parseGitIndex(fixture({ entries: [{ name: 'z.txt' }, { name: 'a.txt' }] })),
    { code: 'GIT_INDEX_INVALID' })
  for (const extension of ['link', 'sdir']) {
    assert.throws(() => parseGitIndex(fixture({ extensions: [extension] })), { code: 'GIT_INDEX_UNSUPPORTED' })
  }
  assert.throws(() => parseGitIndex(Buffer.alloc(2 * 1024 * 1024 + 1)), { code: 'GIT_LIMIT' })
})

test('Git-generated v2 and v4 indexes decode the same staged files', async t => {
  const directory = await mkdtemp('/tmp/chatlocal-git-index-')
  t.after(() => rm(directory, { recursive: true, force: true }))
  const git = (...args) => execFileSync('/usr/bin/git', args, {
    cwd: directory, env: { PATH: '/usr/bin:/bin', GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null' },
  })
  git('init', '--quiet', '--template=', '--object-format=sha1')
  const deep = `docs/${'a'.repeat(80)}/${'b'.repeat(80)}`
  await mkdir(join(directory, deep), { recursive: true })
  await writeFile(join(directory, deep, 'data.txt'), 'deep fixture\n')
  await writeFile(join(directory, 'docs', 'draft.txt'), 'draft\n')
  await writeFile(join(directory, 'docs', 'report.txt'), 'report\n')
  await writeFile(join(directory, '.env'), 'synthetic-marker\n')
  git('add', '--', '.')
  git('update-index', '--index-version=2')
  const indexPath = join(directory, '.git', 'index')
  const v2 = parseGitIndex(await readFile(indexPath))
  git('update-index', '--index-version=4')
  const v4 = await readFile(indexPath)
  assert.equal(v4.readUInt32BE(4), 4)
  assert.deepEqual(parseGitIndex(v4), v2)
  assert.deepEqual(v2.entries.map(entry => entry.path), [`${deep}/data.txt`, 'docs/draft.txt', 'docs/report.txt'])
  assert.equal(v2.entries.find(entry => entry.path === 'docs/draft.txt').oid, git('rev-parse', ':docs/draft.txt').toString().trim())
})
