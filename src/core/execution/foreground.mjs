export const commandOutputLimit = 256 * 1024

export function runForegroundCommand(workspace, { command, timeoutMs }, signal) {
  return runCommand(workspace, command, timeoutMs, 600_000, signal)
}

export function runBackgroundCommand(workspace, { command, timeoutMs }, signal, onOutput) {
  return runCommand(workspace, command, timeoutMs, 3_600_000, signal, onOutput)
}

function runCommand(workspace, command, timeoutMs, maxTimeout, signal, onOutput) {
  signal?.throwIfAborted()
  if (typeof command !== 'string' || !command.trim() || !command.isWellFormed() ||
      command.includes('\0') || Buffer.byteLength(command) > 8192 ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeout) {
    throw new TypeError('Invalid command')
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
    const retain = (stream, target, text) => {
      const bytes = Buffer.from(text, 'utf8')
      let count = Math.min(bytes.length, commandOutputLimit - retained)
      while (count > 0 && (bytes[count] & 0xc0) === 0x80) count--
      if (count) {
        const chunk = bytes.subarray(0, count)
        if (onOutput) onOutput(stream, chunk)
        else target.push(chunk)
      }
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
    child.stdout.setEncoding('utf8').on('data', text => retain('stdout', stdout, text))
    child.stderr.setEncoding('utf8').on('data', text => retain('stderr', stderr, text))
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
