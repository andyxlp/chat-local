import { execFileSync } from 'node:child_process'
import { mkdirSync } from 'node:fs'

mkdirSync('build', { recursive: true })
execFileSync('/usr/bin/clang', ['-Wall', '-Wextra', '-Werror', '-O2',
  'src/core/files/workspace-file.c', '-o', 'build/workspace-file'], { stdio: 'inherit' })
