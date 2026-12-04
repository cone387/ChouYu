import type Database from 'better-sqlite3'

export function addRecurrenceSeries(database: Database.Database) {
  const columns = database.pragma('table_info(tasks)') as { name: string }[]
  if (columns.some(column => column.name === 'recurrence_series_id')) return
  database.exec('ALTER TABLE tasks ADD COLUMN recurrence_series_id TEXT')
  recoverRecurrenceSeries(database)
}

// Old rows have an anchor and occurrence index but no parent id. Only recover
// complete, unambiguous chains. Independent roots use their own task id.
export function recoverRecurrenceSeries(database: Database.Database) {
  database.exec(`
    WITH chains AS MATERIALIZED (
      SELECT title, project_id, recurrence, repeat_rule, recurrence_anchor_at,
        MAX(CASE WHEN recurrence_index = 1 THEN id END) AS root
      FROM tasks
      WHERE recurrence <> 'none' AND recurrence_anchor_at IS NOT NULL
      GROUP BY title, project_id, recurrence, repeat_rule, recurrence_anchor_at
      HAVING COUNT(*) > 1 AND MIN(recurrence_index) = 1
        AND MAX(recurrence_index) = COUNT(*) AND COUNT(DISTINCT recurrence_index) = COUNT(*)
        AND SUM(recurrence_generated) = COUNT(*) - 1
        AND MAX(CASE WHEN recurrence_generated = 0 THEN recurrence_index END) = COUNT(*)
    )
    UPDATE tasks SET recurrence_series_id = chains.root FROM chains
    WHERE tasks.title = chains.title AND tasks.project_id IS chains.project_id
      AND tasks.recurrence = chains.recurrence AND tasks.repeat_rule IS chains.repeat_rule
      AND tasks.recurrence_anchor_at = chains.recurrence_anchor_at
  `)
}
