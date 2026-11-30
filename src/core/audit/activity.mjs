const retentionMs = 7 * 24 * 60 * 60 * 1000
const capacity = 1000
const operations = new Set([
  'pairing_approve', 'pairing_deny', 'grant_revoke', 'mode_off', 'mode_review', 'mode_edit', 'workspace_select', 'get_current_project',
  'read_file', 'read_files', 'write_file', 'write_files', 'edit_file',
  'get_file_info', 'list_directory', 'search_files', 'get_security_status',
  'mode_run', 'request_approval', 'approval_status', 'command_approve', 'command_deny', 'execute_command',
  'jobs_enable', 'jobs_disable', 'job_stop_local', 'start_job', 'stop_job', 'job_status', 'list_jobs',
  'fetch_enable', 'fetch_disable', 'fetch_url',
])
const outcomes = new Set(['success', 'denied', 'failed', 'partial'])

export function openActivity(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY,
      time INTEGER NOT NULL,
      operation TEXT NOT NULL,
      outcome TEXT NOT NULL,
      client_id TEXT
    ) STRICT
  `)
  if (!db.prepare('PRAGMA table_info(activity)').all().some(column => column.name === 'client_id')) {
    db.exec('ALTER TABLE activity ADD COLUMN client_id TEXT')
  }
  const insert = db.prepare('INSERT INTO activity (time, operation, outcome, client_id) VALUES (?, ?, ?, ?)')
  const trim = db.prepare(`
    DELETE FROM activity WHERE time <= ? OR id <= (
      SELECT id FROM activity ORDER BY id DESC LIMIT 1 OFFSET ?
    )
  `)
  const recent = db.prepare('SELECT time, operation, outcome, client_id AS clientId FROM activity ORDER BY id DESC')
  const removeAll = db.prepare('DELETE FROM activity')
  let degraded = false
  return {
    record(operation, outcome, clientId) {
      if (!operations.has(operation) || !outcomes.has(outcome)) return
      const registeredClient = typeof clientId === 'string' && clientId.length > 0 && clientId.length <= 128 &&
        !/[^!-~]/.test(clientId) ? clientId : null
      try {
        const now = Date.now()
        db.exec('BEGIN IMMEDIATE')
        try {
          insert.run(now, operation, outcome, registeredClient)
          trim.run(now - retentionMs, capacity)
          db.exec('COMMIT')
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      } catch {
        // An audit failure cannot retroactively change a completed operation.
        degraded = true
      }
    },
    history() {
      trim.run(Date.now() - retentionMs, capacity)
      return { events: recent.all(), degraded }
    },
    clear() {
      removeAll.run()
      degraded = false
    },
  }
}
