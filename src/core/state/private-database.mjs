import { closeSync, constants, fstatSync, lstatSync, openSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

function requirePrivateFile(info) {
  if (!info.isFile() || info.uid !== BigInt(process.getuid()) || info.nlink !== 1n ||
      (info.mode & 0o777n) !== 0o600n) throw new Error('State database files must be private regular files')
}

function checkSidecars(path) {
  for (const suffix of ['-journal', '-wal', '-shm']) {
    const info = lstatSync(path + suffix, { bigint: true, throwIfNoEntry: false })
    if (info) requirePrivateFile(info)
  }
}

function databaseIdentity(path) {
  const existing = lstatSync(path, { bigint: true, throwIfNoEntry: false })
  if (existing) {
    requirePrivateFile(existing)
    return existing
  }
  const file = openSync(path, constants.O_CREAT | constants.O_EXCL | constants.O_RDWR | constants.O_NOFOLLOW |
    constants.O_NONBLOCK, 0o600)
  try {
    const expected = fstatSync(file, { bigint: true })
    requirePrivateFile(expected)
    return expected
  } finally {
    closeSync(file)
  }
}

export function openPrivateDatabase(path, timeout) {
  checkSidecars(path)
  const expected = databaseIdentity(path)
  const database = new DatabaseSync(path, { timeout })
  try {
    const named = lstatSync(path, { bigint: true })
    requirePrivateFile(named)
    if (named.dev !== expected.dev || named.ino !== expected.ino) {
      throw new Error('State database identity changed during startup')
    }
    checkSidecars(path)
    return database
  } catch (error) {
    database.close()
    throw error
  }
}
