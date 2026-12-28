import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import {
  TASK_RECURRENCES,
  nextUnfiredReminderAt,
  parseImportedRepeatRule,
  validateReminderTimes,
  validateReminders,
  validateRepeatRule,
  type TaskReminder
} from '../../shared/taskScheduling'
import type {
  TaskChecklistItem,
  TaskDueRange,
  TaskFieldOption,
  TaskPriority,
  TaskProject,
  TaskRecord,
  TaskRecurrence,
  TaskSelectField,
  TaskView
} from '../../shared/tasks'
import { DUE_RANGE_LABELS, validateTaskChecklist, validateTaskSource } from '../../shared/tasks'
import { addRecurrenceSeries } from './recurrenceSeries'

export const SCHEMA_VERSION = 14
export const PRIORITIES: TaskPriority[] = ['high', 'medium', 'low']
export const RECURRENCES: TaskRecurrence[] = TASK_RECURRENCES
export const DUE_RANGES = Object.keys(DUE_RANGE_LABELS) as TaskDueRange[]

export interface TaskRow {
  id: string; title: string; note: string | null; project_id: string | null; priority: string
  start_at: number | null; status: string; due_at: number | null; remind_at: number | null; remind_fired_at: number | null
  recurrence: string; recurrence_anchor_at: number | null
  created_at: number; updated_at: number; completed_at: number | null
  recurrence_series_id?: string | null
  recurrence_generated?: number
  repeat_rule?: string | null; recurrence_index?: number; reminders?: string
  next_remind_at?: number | null
  custom_fields?: string
  checklist?: string
  source?: string | null
}

export interface ProjectRow {
  is_favorite?: number; is_default?: number; group_id: string | null
  id: string; name: string; archived_at: number | null; created_at: number
}

export interface ViewRow {
  group_id: string | null
  id: string; name: string; project_ids: string; priorities: string
  due_range: string; created_at: number; updated_at: number
}

export interface FieldRow {
  id: string; name: string; options: string; created_at: number; updated_at: number
}

export class TasksSchemaVersionError extends Error {}

export const assertViewGroupId = (value: unknown): string | null => {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new Error('视图分组无效。')
  return value
}

export const assertTitle = (title: unknown): string => {
  const value = typeof title === 'string' ? title.trim() : ''
  if (!value) throw new Error('任务标题不能为空。')
  if (value.length > 200) throw new Error('任务标题过长。')
  return value
}

export const assertProjectName = (name: unknown): string => {
  const value = typeof name === 'string' ? name.trim() : ''
  if (!value) throw new Error('项目名称不能为空。')
  return value
}

export const assertPriority = (priority: unknown): TaskPriority => {
  if (priority === undefined) return 'medium'
  if (typeof priority === 'string' && PRIORITIES.includes(priority as TaskPriority)) return priority as TaskPriority
  throw new Error('优先级无效。')
}

export const assertRecurrence = (recurrence: unknown): TaskRecurrence => {
  if (recurrence === undefined) return 'none'
  if (typeof recurrence === 'string' && RECURRENCES.includes(recurrence as TaskRecurrence)) return recurrence as TaskRecurrence
  throw new Error('重复规则无效。')
}

export const assertViewName = (name: unknown): string => {
  const value = typeof name === 'string' ? name.trim() : ''
  if (!value) throw new Error('视图名称不能为空。')
  if (value.length > 50) throw new Error('视图名称过长。')
  return value
}

export const assertIdList = (value: unknown): string[] => {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error('项目选择无效。')
  return value
}

export const assertPriorityList = (value: unknown): TaskPriority[] => {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some(item => !PRIORITIES.includes(item as TaskPriority))) throw new Error('优先级选择无效。')
  return value as TaskPriority[]
}

export const assertDueRange = (value: unknown): TaskDueRange => {
  if (value === undefined || value === null) return 'any'
  if (typeof value === 'string' && DUE_RANGES.includes(value as TaskDueRange)) return value as TaskDueRange
  throw new Error('截止范围无效。')
}

export const assertCustomFieldValues = (value: unknown): Record<string, string | null> => {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('自定义字段无效。')
  return value as Record<string, string | null>
}

export const parseJsonList = (value: string): string[] => {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : []
  } catch {
    return []
  }
}

export const assertFieldName = (name: unknown): string => {
  const value = typeof name === 'string' ? name.trim() : ''
  if (!value) throw new Error('字段名称不能为空。')
  if (value.length > 50) throw new Error('字段名称过长。')
  return value
}

export const assertOptionNames = (value: unknown): string[] => {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error('选项无效。')
  const names = value.map(item => item.trim()).filter(item => item.length > 0)
  if (names.length > 30) throw new Error('选项过多。')
  return [...new Set(names)]
}

export const parseCustomFields = (value: string | null | undefined): Record<string, string> => {
  if (!value) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  } catch {
    return {}
  }
}

export const parseFieldOptions = (value: string): TaskFieldOption[] => {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is TaskFieldOption =>
      Boolean(item) && typeof item === 'object' && typeof (item as TaskFieldOption).id === 'string' && typeof (item as TaskFieldOption).name === 'string')
  } catch {
    return []
  }
}

export const assertTimestamp = (value: unknown, label: string): number | null => {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label}无效。`)
  return Math.round(value)
}

export const assertText = (value: unknown, max: number): string | null => {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new Error('文本内容无效。')
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

export const rowReminders = (row: TaskRow): TaskReminder[] => {
  const reminders = validateReminders(JSON.parse(row.reminders ?? '[]'))
  return reminders.length || row.remind_at === null ? reminders : [{ at: row.remind_at, firedAt: row.remind_fired_at }]
}

export const buildReminders = (times: number[], previous: TaskReminder[] = []): TaskReminder[] =>
  validateReminderTimes(times).map(at => ({ at, firedAt: previous.find(r => r.at === at)?.firedAt ?? null }))

export const mergeChecklistFired = (next: TaskChecklistItem[], previous: TaskChecklistItem[]): TaskChecklistItem[] => {
  if (!previous.length) return next
  const byId = new Map(previous.map(item => [item.id, item]))
  return next.map(item => {
    if (!item.reminders?.length) return item
    const prior = byId.get(item.id)?.reminders
    if (!prior?.length) return item
    return {
      ...item,
      reminders: item.reminders.map(reminder => {
        if (reminder.firedAt !== null) return reminder
        const matched = prior.find(old => old.at === reminder.at && old.firedAt !== null)
        return matched ? { ...reminder, firedAt: matched.firedAt } : reminder
      })
    }
  })
}

export const toTask = (row: TaskRow): TaskRecord => ({
  checklist: validateTaskChecklist(JSON.parse(row.checklist ?? '[]')),
  source: validateTaskSource(row.source ? JSON.parse(row.source) : null),
  id: row.id, title: row.title, note: row.note ?? '', projectId: row.project_id,
  priority: (PRIORITIES.includes(row.priority as TaskPriority) ? row.priority : 'medium') as TaskPriority,
  status: row.status === 'done' ? 'done' : 'open',
  startAt: row.start_at, dueAt: row.due_at, remindAt: row.remind_at, remindFiredAt: row.remind_fired_at,
  recurrence: (TASK_RECURRENCES.includes(row.recurrence as TaskRecurrence) ? row.recurrence : 'none') as TaskRecord['recurrence'],
  recurrenceSeriesId: row.recurrence_series_id ?? row.id,
  recurrenceAnchorAt: row.recurrence_anchor_at,
  repeatRule: validateRepeatRule(row.repeat_rule ? JSON.parse(row.repeat_rule) : null),
  recurrenceIndex: row.recurrence_index ?? 1, reminders: rowReminders(row),
  customFields: parseCustomFields(row.custom_fields),
  createdAt: row.created_at, updatedAt: row.updated_at, completedAt: row.completed_at
})

export const toProject = (row: ProjectRow): TaskProject => ({
  isFavorite: row.is_favorite === 1, isDefault: row.is_default === 1, id: row.id, name: row.name, groupId: row.group_id,
  ...(row.archived_at !== null ? { archivedAt: row.archived_at } : {}), createdAt: row.created_at
})

export const toView = (row: ViewRow): TaskView => ({
  id: row.id, name: row.name, groupId: row.group_id,
  projectIds: parseJsonList(row.project_ids),
  priorities: parseJsonList(row.priorities).filter(item => PRIORITIES.includes(item as TaskPriority)) as TaskPriority[],
  dueRange: (DUE_RANGES.includes(row.due_range as TaskDueRange) ? row.due_range : 'any') as TaskDueRange,
  createdAt: row.created_at, updatedAt: row.updated_at
})

export const toField = (row: FieldRow): TaskSelectField => ({
  id: row.id, name: row.name, options: parseFieldOptions(row.options), createdAt: row.created_at, updatedAt: row.updated_at
})

/** 仅确认的库损坏才允许隔离重建，被锁/磁盘满/权限等其他错误必须原样抛出。 */
export const isCorruptionError = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return code === 'SQLITE_NOTADB' || code === 'SQLITE_CORRUPT'
}

function ensureV14(database: Database.Database): void {
  const columns = database.pragma('table_info(tasks)') as { name: string }[]
  if (!columns.some(column => column.name === 'next_remind_at')) {
    database.exec('ALTER TABLE tasks ADD COLUMN next_remind_at INTEGER')
    const rows = database.prepare("SELECT id, remind_at, remind_fired_at, reminders, checklist FROM tasks WHERE remind_at IS NOT NULL OR reminders <> '[]' OR checklist LIKE '%\"reminders\":%'").all() as TaskRow[]
    const update = database.prepare('UPDATE tasks SET next_remind_at = ? WHERE id = ?')
    for (const row of rows) {
      const reminders = rowReminders(row)
      const checklist = validateTaskChecklist(JSON.parse(row.checklist ?? '[]'))
      update.run(nextUnfiredReminderAt(reminders, checklist), row.id)
    }
  }
  database.exec(`
    CREATE INDEX IF NOT EXISTS tasks_status_completed ON tasks(status, completed_at DESC);
    CREATE INDEX IF NOT EXISTS tasks_recurrence_pending ON tasks(recurrence_generated, recurrence) WHERE recurrence <> 'none' AND recurrence_generated = 0;
    CREATE INDEX IF NOT EXISTS tasks_next_remind ON tasks(status, next_remind_at) WHERE status = 'open' AND next_remind_at IS NOT NULL;
  `)
}

export function migrateTasksDatabase(database: Database.Database): void {
  database.pragma('journal_mode = WAL')
  database.pragma('synchronous = NORMAL')
  database.pragma('foreign_keys = ON')
  const current = database.pragma('user_version', { simple: true }) as number
  if (current > SCHEMA_VERSION) throw new TasksSchemaVersionError(`任务数据库版本过新（${current}），请先更新应用。`)
  if (current >= 12) {
    // Earlier development builds used this version without the favorite column.
    // Check the actual schema before skipping migration.
    database.transaction(() => {
      const projects = database.pragma('table_info(task_projects)') as { name: string }[]
      if (!projects.some(column => column.name === 'is_favorite')) database.exec('ALTER TABLE task_projects ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0')
      if (current < 13) addRecurrenceSeries(database)
      if (current < 14) ensureV14(database)
      if (current < SCHEMA_VERSION) database.pragma(`user_version = ${SCHEMA_VERSION}`)
    })()
    return
  }
  database.exec(`
    CREATE TABLE IF NOT EXISTS task_trash (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
      deleted_at INTEGER NOT NULL, task_count INTEGER NOT NULL, payload TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_projects (
      id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE, archived_at INTEGER, created_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS tasks (
      id TEXT PRIMARY KEY, title TEXT NOT NULL, note TEXT,
      project_id TEXT REFERENCES task_projects(id),
      priority TEXT NOT NULL DEFAULT 'medium', status TEXT NOT NULL DEFAULT 'open',
      due_at INTEGER, remind_at INTEGER, remind_fired_at INTEGER,
      recurrence TEXT NOT NULL DEFAULT 'none', recurrence_anchor_at INTEGER,
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, completed_at INTEGER,
      custom_fields TEXT NOT NULL DEFAULT '{}'
    );
    CREATE INDEX IF NOT EXISTS tasks_status_due ON tasks(status, due_at);
    CREATE INDEX IF NOT EXISTS tasks_remind ON tasks(status, remind_at, remind_fired_at);
    CREATE TABLE IF NOT EXISTS task_views (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      project_ids TEXT NOT NULL DEFAULT '[]', priorities TEXT NOT NULL DEFAULT '[]',
      due_range TEXT NOT NULL DEFAULT 'any',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS task_fields (
      id TEXT PRIMARY KEY, name TEXT NOT NULL,
      options TEXT NOT NULL DEFAULT '[]',
      created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
    );
  `)
  const viewColumns = database.pragma('table_info(task_views)') as { name: string }[]
  if (!viewColumns.some(column => column.name === 'group_id')) database.exec('ALTER TABLE task_views ADD COLUMN group_id TEXT')
  const columns = database.pragma('table_info(tasks)') as { name?: unknown }[]
  database.transaction(() => {
    if (!columns.some(column => column.name === 'repeat_rule')) database.exec('ALTER TABLE tasks ADD COLUMN repeat_rule TEXT')
    if (!columns.some(column => column.name === 'recurrence_index')) database.exec('ALTER TABLE tasks ADD COLUMN recurrence_index INTEGER NOT NULL DEFAULT 1')
    if (!columns.some(column => column.name === 'reminders')) {
      database.exec("ALTER TABLE tasks ADD COLUMN reminders TEXT NOT NULL DEFAULT '[]'")
      database.exec("UPDATE tasks SET reminders = json_array(json_object('at',remind_at,'firedAt',remind_fired_at)) WHERE remind_at IS NOT NULL")
    }
    // Recover supported rules from the one-off Dida import without guessing from task titles.
    for (const row of database.prepare("SELECT id,note FROM tasks WHERE id LIKE 'dida:%' AND status='open' AND recurrence='none' AND repeat_rule IS NULL").all() as { id: string; note: string | null }[]) {
      if (!row.note?.includes('此重复规则仅保留记录，ChouYu 暂不支持自动重复。')) continue
      const flag = /原重复规则：([^\r\n]+)/.exec(row.note ?? '')?.[1]
      const rule = flag ? parseImportedRepeatRule(flag) : null
      if (rule) {
        database.prepare("UPDATE tasks SET recurrence='custom',repeat_rule=?,note=? WHERE id=?")
          .run(JSON.stringify(rule), row.note!.replace('此重复规则仅保留记录，ChouYu 暂不支持自动重复。', '原重复规则已启用。'), row.id)
      }
    }
  })()

  if (!columns.some(column => column.name === 'checklist')) database.exec("ALTER TABLE tasks ADD COLUMN checklist TEXT NOT NULL DEFAULT '[]'")
  if (!columns.some(column => column.name === 'source')) database.exec('ALTER TABLE tasks ADD COLUMN source TEXT')
  if (columns.length > 0 && !columns.some(column => column.name === 'custom_fields')) {
    database.exec("ALTER TABLE tasks ADD COLUMN custom_fields TEXT NOT NULL DEFAULT '{}'")
  }
  if (!columns.some(column => column.name === 'recurrence_generated')) {
    database.transaction(() => {
      database.exec("ALTER TABLE tasks ADD COLUMN recurrence_generated INTEGER NOT NULL DEFAULT 0")
      // 旧版完成实例已经生成过下一期，不靠标题或时间猜测关联。
      database.exec("UPDATE tasks SET recurrence_generated = 1 WHERE status = 'done' AND recurrence <> 'none' AND due_at IS NOT NULL")
    })()
  }
  database.exec('CREATE TABLE IF NOT EXISTS task_groups (id TEXT PRIMARY KEY, name TEXT NOT NULL UNIQUE)')
  const projectColumns = database.pragma('table_info(task_projects)') as { name: string }[]
  if (!projectColumns.some(column => column.name === 'group_id')) {
    database.exec('ALTER TABLE task_projects ADD COLUMN group_id TEXT REFERENCES task_groups(id)')
  }
  database.transaction(() => {
    if (!columns.some(column => column.name === 'start_at')) database.exec('ALTER TABLE tasks ADD COLUMN start_at INTEGER')
    if (!projectColumns.some(column => column.name === 'is_favorite')) database.exec('ALTER TABLE task_projects ADD COLUMN is_favorite INTEGER NOT NULL DEFAULT 0')
    if (!projectColumns.some(column => column.name === 'is_default')) database.exec('ALTER TABLE task_projects ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0')
    if (!database.prepare('SELECT id FROM task_projects WHERE is_default = 1').get()) {
      const existing = database.prepare('SELECT id FROM task_projects WHERE name = ?').get('收集箱') as { id: string } | undefined
      const id = existing?.id ?? randomUUID()
      if (!existing) database.prepare('INSERT INTO task_projects (id, name, created_at) VALUES (?, ?, ?)').run(id, '收集箱', Date.now())
      database.prepare('UPDATE task_projects SET is_default = 1, archived_at = NULL, group_id = NULL WHERE id = ?').run(id)
      database.prepare('UPDATE tasks SET project_id = ? WHERE project_id IS NULL').run(id)
    }
  })()
  database.transaction(() => {
    const groupColumns = database.pragma('table_info(task_groups)') as { name: string }[]
    if (!groupColumns.some(column => column.name === 'is_default')) database.exec('ALTER TABLE task_groups ADD COLUMN is_default INTEGER NOT NULL DEFAULT 0')
    let group = database.prepare('SELECT id FROM task_groups WHERE is_default = 1').get() as { id: string } | undefined
    if (!group) {
      group = database.prepare('SELECT id FROM task_groups WHERE name = ?').get('收集箱') as { id: string } | undefined
      if (!group) {
        group = { id: randomUUID() }
        database.prepare('INSERT INTO task_groups (id, name, is_default) VALUES (?, ?, 1)').run(group.id, '收集箱')
      } else database.prepare('UPDATE task_groups SET is_default = 1 WHERE id = ?').run(group.id)
    }
    const project = database.prepare('SELECT id, name FROM task_projects WHERE is_default = 1').get() as { id: string; name: string }
    // Preserve the old default project's identity, renamed names, and every task association.
    if (project.name === '收集箱') {
      let name = '默认清单'
      let suffix = 2
      while (database.prepare('SELECT id FROM task_projects WHERE name = ? AND id <> ?').get(name, project.id)) name = `默认清单（${suffix++}）`
      database.prepare('UPDATE task_projects SET name = ? WHERE id = ?').run(name, project.id)
    }
    database.prepare('UPDATE task_projects SET group_id = ? WHERE group_id IS NULL OR is_default = 1').run(group.id)
    database.prepare('UPDATE tasks SET project_id = ? WHERE project_id IS NULL').run(project.id)
    addRecurrenceSeries(database)
    ensureV14(database)
    database.pragma(`user_version = ${SCHEMA_VERSION}`)
  })()
}
