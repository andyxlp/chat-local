import { lstat, unlink } from 'node:fs/promises'
import { createConnection } from 'node:net'
import { join } from 'node:path'
import { openPrivateDatabase } from './private-database.mjs'

function occupied() {
  return Object.assign(new Error('Control socket is in use'), { code: 'EADDRINUSE' })
}

function noListener(path) {
  return new Promise(resolve => {
    const socket = createConnection(path)
    const finish = result => {
      socket.destroy()
      resolve(result)
    }
    socket.setTimeout(500, () => finish(false))
    socket.once('connect', () => finish(false))
    socket.once('error', error => finish(error.code === 'ECONNREFUSED'))
  })
}

async function removeStaleSocket(path) {
  let before
  try {
    before = await lstat(path)
  } catch (error) {
    if (error.code === 'ENOENT') return
    throw error
  }
  if (!before.isSocket() || before.uid !== process.getuid() || (before.mode & 0o777) !== 0o600 ||
      !await noListener(path)) throw occupied()
  const after = await lstat(path)
  if (!after.isSocket() || after.uid !== before.uid || after.mode !== before.mode ||
      after.dev !== before.dev || after.ino !== before.ino) throw occupied()
  await unlink(path)
}

export async function acquireControlLease(directory, socketPath) {
  // A separate SQLite transaction provides a process-owned lock without blocking OAuth writes.
  const lease = openPrivateDatabase(join(directory, 'control-lease.sqlite'), 0)
  try {
    lease.exec('BEGIN IMMEDIATE')
    await removeStaleSocket(socketPath)
  } catch (error) {
    lease.close()
    if (error.errcode === 5) throw occupied()
    throw error
  }
  return () => lease.close()
}
