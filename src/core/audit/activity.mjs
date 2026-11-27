const retentionMs = 7 * 24 * 60 * 60 * 1000
const capacity = 1000
const operations = new Set([
  'pairing_approve', 'pairing_deny', 'grant_revoke', 'mode_off', 'mode_review', 'mode_edit', 'workspace_select', 'get_current_project',
  'read_file', 'read_files', 'write_file', 'write_files', 'edit_file',
  'get_file_info', 'list_directory', 'search_files',
])
const outcomes = new Set(['success', 'denied', 'failed', 'partial'])

export function openActivity(db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS activity (
      id INTEGER PRIMARY KEY,
      time INTEGER NOT NULL,
      operation TEXT NOT NULL,
      outcome TEXT NOT NULL
    ) STRICT
  `)
  const insert = db.prepare('INSERT INTO activity (time, operation, outcome) VALUES (?, ?, ?)')
  const trim = db.prepare(`
    DELETE FROM activity WHERE time <= ? OR id <= (
      SELECT id FROM activity ORDER BY id DESC LIMIT 1 OFFSET ?
    )
  `)
  const recent = db.prepare('SELECT time, operation, outcome FROM activity ORDER BY id DESC')
  const removeAll = db.prepare('DELETE FROM activity')
  let degraded = false
  return {
    record(operation, outcome) {
      if (!operations.has(operation) || !outcomes.has(outcome)) return
      try {
        const now = Date.now()
        db.exec('BEGIN IMMEDIATE')
        try {
          insert.run(now, operation, outcome)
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
