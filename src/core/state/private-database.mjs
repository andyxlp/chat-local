import { closeSync, constants, fstatSync, openSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'

export function openPrivateDatabase(path, timeout) {
  const file = openSync(path, constants.O_CREAT | constants.O_RDWR | constants.O_NOFOLLOW |
    constants.O_NONBLOCK, 0o600)
  try {
    const stat = fstatSync(file)
    if (!stat.isFile() || stat.uid !== process.getuid() || stat.nlink !== 1 ||
        (stat.mode & 0o777) !== 0o600) throw new Error('State database must be a private regular file')
  } finally {
    closeSync(file)
  }
  return new DatabaseSync(path, { timeout })
}
