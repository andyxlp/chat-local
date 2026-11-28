const outputLimit = 256 * 1024

export function runForegroundCommand(workspace, { command, timeoutMs }, signal) {
  signal?.throwIfAborted()
  if (typeof command !== 'string' || !command.trim() || !command.isWellFormed() ||
      command.includes('\0') || Buffer.byteLength(command) > 8192 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600_000) {
    throw new TypeError('Invalid foreground command')
  }
  return new Promise((resolve, reject) => {
    const child = workspace.spawnCommand(command)
    const stdout = []
    const stderr = []
    let retained = 0
    let truncated = false
    let termination = 'exited'
    let drainTimer
    let childError
    const retain = (target, text) => {
      const bytes = Buffer.from(text, 'utf8')
      let count = Math.min(bytes.length, outputLimit - retained)
      while (count > 0 && (bytes[count] & 0xc0) === 0x80) count--
      if (count) target.push(bytes.subarray(0, count))
      retained += count
      truncated ||= count !== bytes.length
    }
    function stop(reason) {
      if (termination !== 'exited' || child.exitCode !== null || child.signalCode !== null) return
      termination = reason
      child.stdin.end()
    }
    const cancel = () => stop('canceled')
    const deadline = setTimeout(() => stop('timeout'), timeoutMs)
    signal?.addEventListener('abort', cancel, { once: true })
    child.stdin.on('error', () => {})
    child.stdout.setEncoding('utf8').on('data', text => retain(stdout, text))
    child.stderr.setEncoding('utf8').on('data', text => retain(stderr, text))
    child.once('error', error => { childError = error })
    child.once('exit', () => {
      // A detached process can keep an inherited output pipe open after the group exits.
      drainTimer = setTimeout(() => {
        truncated = true
        child.stdout.destroy()
        child.stderr.destroy()
      }, 250)
    })
    child.once('close', (exitCode, killedBy) => {
      clearTimeout(deadline)
      clearTimeout(drainTimer)
      signal?.removeEventListener('abort', cancel)
      if (childError || killedBy) return reject(new Error('Command supervisor unavailable'))
      resolve({ exitCode, termination, stdout: Buffer.concat(stdout).toString('utf8'),
        stderr: Buffer.concat(stderr).toString('utf8'), truncated })
    })
  })
}
