import { TASK_RECURRENCES, nextTaskOccurrence, nextUnfiredReminderAt, parseImportedRepeatRule, remindersFiredSummary, repeatRuleFor, validateReminders, validateReminderTimes, validateRepeatRule, type TaskReminder } from '../../shared/taskScheduling'
import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { existsSync, renameSync } from 'node:fs'
import type {
  TaskChecklistItem, TaskGroup, TaskCreateInput, TaskListOptions, TaskSelectFieldUpdateInput, TaskDueRange, TaskFieldOption, TaskListResult, TaskPriority, TaskProject, TaskRecord, TaskSelectField, TaskSelectFieldInput, TaskUpdateInput, TaskRecurrence, TaskView, TaskViewInput
} from '../../shared/tasks'
import { isOverdue, DUE_RANGE_LABELS, taskScheduleBounds, validateTaskChecklist, validateTaskSource } from '../../shared/tasks'
import { countDoneGroups } from './group-counts'
import { dashboardDays, type DashboardRange, type TaskStatistics } from '../../shared/dashboard'
import { captureDeleted, listTrash, restoreTrash } from './recovery'
import { createTaskBackup, restoreTaskBackup, validateTaskBackup } from './backup'
import { type TaskUISettings } from '../../shared/tasks'

import { addRecurrenceSeries } from './recurrenceSeries'

const SCHEMA_VERSION = 14
const PRIORITIES: TaskPriority[] = ['high', 'medium', 'low']
const RECURRENCES: TaskRecurrence[] = TASK_RECURRENCES
const DUE_RANGES = Object.keys(DUE_RANGE_LABELS) as TaskDueRange[]

const assertViewGroupId = (value: unknown): string | null => {
  if (value == null || value === '') return null
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new Error('视图分组无效。')
  return value
}

interface TaskRow {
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
interface ProjectRow { is_favorite?: number; is_default?: number; group_id: string | null; id: string; name: string; archived_at: number | null; created_at: number }
interface ViewRow {
  group_id: string | null
  id: string; name: string; project_ids: string; priorities: string
  due_range: string; created_at: number; updated_at: number
}
interface FieldRow {
  id: string; name: string; options: string; created_at: number; updated_at: number
}

const assertTitle = (title: unknown): string => {
  const value = typeof title === 'string' ? title.trim() : ''
  if (!value) throw new Error('任务标题不能为空。')
  if (value.length > 200) throw new Error('任务标题过长。')
  return value
}
const assertProjectName = (name: unknown): string => {
  const value = typeof name === 'string' ? name.trim() : ''
  if (!value) throw new Error('项目名称不能为空。')
  return value
}
const assertPriority = (priority: unknown): TaskPriority => {
  if (priority === undefined) return 'medium'
  if (typeof priority === 'string' && PRIORITIES.includes(priority as TaskPriority)) return priority as TaskPriority
  throw new Error('优先级无效。')
}
const assertRecurrence = (recurrence: unknown): TaskRecurrence => {
  if (recurrence === undefined) return 'none'
  if (typeof recurrence === 'string' && RECURRENCES.includes(recurrence as TaskRecurrence)) return recurrence as TaskRecurrence
  throw new Error('重复规则无效。')
}
const assertViewName = (name: unknown): string => {
  const value = typeof name === 'string' ? name.trim() : ''
  if (!value) throw new Error('视图名称不能为空。')
  if (value.length > 50) throw new Error('视图名称过长。')
  return value
}
const assertIdList = (value: unknown): string[] => {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error('项目选择无效。')
  return value
}
const assertPriorityList = (value: unknown): TaskPriority[] => {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some(item => !PRIORITIES.includes(item as TaskPriority))) throw new Error('优先级选择无效。')
  return value as TaskPriority[]
}
const assertDueRange = (value: unknown): TaskDueRange => {
  if (value === undefined || value === null) return 'any'
  if (typeof value === 'string' && DUE_RANGES.includes(value as TaskDueRange)) return value as TaskDueRange
  throw new Error('截止范围无效。')
}
const assertCustomFieldValues = (value: unknown): Record<string, string | null> => {
  if (value === undefined || value === null) return {}
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('自定义字段无效。')
  return value as Record<string, string | null>
}
const parseJsonList = (value: string): string[] => {
  try {
    const parsed = JSON.parse(value)
    return Array.isArray(parsed) ? parsed.filter(item => typeof item === 'string') : []
  } catch {
    return []
  }
}
const assertFieldName = (name: unknown): string => {
  const value = typeof name === 'string' ? name.trim() : ''
  if (!value) throw new Error('字段名称不能为空。')
  if (value.length > 50) throw new Error('字段名称过长。')
  return value
}
const assertOptionNames = (value: unknown): string[] => {
  if (value === undefined || value === null) return []
  if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error('选项无效。')
  const names = value.map(item => item.trim()).filter(item => item.length > 0)
  if (names.length > 30) throw new Error('选项过多。')
  return [...new Set(names)]
}
const parseCustomFields = (value: string | null | undefined): Record<string, string> => {
  if (!value) return {}
  try {
    const parsed: unknown = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    return Object.fromEntries(Object.entries(parsed).filter((entry): entry is [string, string] => typeof entry[1] === 'string'))
  } catch {
    return {}
  }
}
const parseFieldOptions = (value: string): TaskFieldOption[] => {
  try {
    const parsed: unknown = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is TaskFieldOption =>
      Boolean(item) && typeof item === 'object' && typeof (item as TaskFieldOption).id === 'string' && typeof (item as TaskFieldOption).name === 'string')
  } catch {
    return []
  }
}
const assertTimestamp = (value: unknown, label: string): number | null => {
  if (value === undefined || value === null) return null
  if (typeof value !== 'number' || !Number.isFinite(value)) throw new Error(`${label}无效。`)
  return Math.round(value)
}
const assertText = (value: unknown, max: number): string | null => {
  if (value === undefined || value === null) return null
  if (typeof value !== 'string') throw new Error('文本内容无效。')
  const trimmed = value.trim()
  return trimmed ? trimmed.slice(0, max) : null
}

export class TasksSchemaVersionError extends Error {}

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

function migrate(database: Database.Database): void {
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
      if (rule) database.prepare("UPDATE tasks SET recurrence='custom',repeat_rule=?,note=? WHERE id=?").run(JSON.stringify(rule), row.note!.replace('此重复规则仅保留记录，ChouYu 暂不支持自动重复。', '原重复规则已启用。'), row.id)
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

const rowReminders = (row: TaskRow): TaskReminder[] => {
  const reminders = validateReminders(JSON.parse(row.reminders ?? '[]'))
  return reminders.length || row.remind_at === null ? reminders : [{ at: row.remind_at, firedAt: row.remind_fired_at }]
}
const buildReminders = (times: number[], previous: TaskReminder[] = []): TaskReminder[] => validateReminderTimes(times).map(at => ({ at, firedAt: previous.find(r => r.at === at)?.firedAt ?? null }))
const firedSummary = remindersFiredSummary
const mergeChecklistFired = (next: TaskChecklistItem[], previous: TaskChecklistItem[]): TaskChecklistItem[] => {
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

const toTask = (row: TaskRow): TaskRecord => ({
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
const toProject = (row: ProjectRow): TaskProject => ({
  isFavorite: row.is_favorite === 1, isDefault: row.is_default === 1, id: row.id, name: row.name, groupId: row.group_id, ...(row.archived_at !== null ? { archivedAt: row.archived_at } : {}), createdAt: row.created_at
})
const toView = (row: ViewRow): TaskView => ({
  id: row.id, name: row.name, groupId: row.group_id,
  projectIds: parseJsonList(row.project_ids),
  priorities: parseJsonList(row.priorities).filter(item => PRIORITIES.includes(item as TaskPriority)) as TaskPriority[],
  dueRange: (DUE_RANGES.includes(row.due_range as TaskDueRange) ? row.due_range : 'any') as TaskDueRange,
  createdAt: row.created_at, updatedAt: row.updated_at
})

const toField = (row: FieldRow): TaskSelectField => ({
  id: row.id, name: row.name, options: parseFieldOptions(row.options), createdAt: row.created_at, updatedAt: row.updated_at
})

/** 仅确认的库损坏才允许隔离重建,被锁/磁盘满/权限等其他错误必须原样抛出。 */
const isCorruptionError = (error: unknown): boolean => {
  const code = (error as { code?: unknown } | null | undefined)?.code
  return code === 'SQLITE_NOTADB' || code === 'SQLITE_CORRUPT'
}

/** 被领取的提醒：任务级或某个子项级；itemTitle 存在即子项提醒。 */
export interface ClaimedReminder { task: TaskRecord; itemTitle?: string; itemId?: string; reminderAt?: number }

export class TasksStore {
  readonly quarantinedAt: number | null = null
  private constructor(private readonly database: Database.Database, quarantinedAt: number | null) {
    this.quarantinedAt = quarantinedAt
  }

  static open(filePath: string): TasksStore {
    let database: Database.Database | undefined
    try {
      database = new Database(filePath)
      migrate(database)
      return new TasksStore(database, null)
    } catch (error) {
      try { database?.close() } catch { /* 尽力关闭 */ }
      // 版本过新与非损坏错误原样抛出,只有确认损坏才隔离重建
      if (error instanceof TasksSchemaVersionError || !isCorruptionError(error)) throw error
      const quarantinedAt = Date.now()
      const quarantine = `${filePath}.corrupt-${quarantinedAt}`
      if (existsSync(filePath)) {
        try { renameSync(filePath, quarantine) } catch { /* 隔离失败则直接覆盖重建 */ }
      }
      for (const suffix of ['-wal', '-shm']) {
        const side = `${filePath}${suffix}`
        if (existsSync(side)) {
          try { renameSync(side, `${quarantine}${suffix}`) } catch { /* 尽力隔离侧文件 */ }
        }
      }
      try {
        database = new Database(filePath)
        migrate(database)
      } catch (rebuildError) {
        try { database?.close() } catch { /* 尽力关闭 */ }
        throw rebuildError
      }
      return new TasksStore(database, quarantinedAt)
    }
  }

  close(): void { this.database.close() }
  getTask(id: string): TaskRecord | null {
    const row = this.database.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined
    return row ? toTask(row) : null
  }

  /** Bounded AI search; filter before pagination, including completed history. */
  searchTasks(input: { query?: string; status?: string; period?: string; projectId?: string; offset?: number } = {}, now = Date.now()): { items: TaskRecord[]; total: number; nextOffset: number | null } {
    const { query = '', status = 'open', period = 'any', projectId, offset = 0 } = input
    if (typeof query !== 'string' || query.length > 200 || !['open', 'done', 'all'].includes(status) ||
      !['any', 'today', 'tomorrow', 'week', 'nextWeek', 'overdue', 'unplanned'].includes(period) || !Number.isSafeInteger(offset) || offset < 0) throw new Error('任务查询条件无效。')
    if (projectId !== undefined && !this.listProjects().some(project => project.id === projectId && !project.archivedAt)) throw new Error('清单不存在或已归档。请先查询清单。')
    const where = ['(project_id IS NULL OR project_id NOT IN (SELECT id FROM task_projects WHERE archived_at IS NOT NULL))']
    const params: (string | number)[] = []
    if (status !== 'all') { where.push('status = ?'); params.push(status) }
    if (query.trim()) {
      const term = query.trim().toLowerCase()
      where.push("(instr(lower(title || ' ' || coalesce(note, '')), ?) > 0 OR EXISTS (SELECT 1 FROM json_each(coalesce(checklist, '[]')) WHERE instr(lower(coalesce(json_extract(value, '$.title'), '')), ?) > 0))")
      params.push(term, term)
    }
    if (projectId !== undefined) { where.push('project_id = ?'); params.push(projectId) }
    if (period === 'overdue') {
      where.push("status = 'open' AND due_at < ?")
      params.push(taskScheduleBounds('today', now)[0])
    } else if (period === 'unplanned') {
      where.push("status = 'open' AND start_at IS NULL AND due_at IS NULL")
    } else if (period !== 'any') {
      const [start, end] = taskScheduleBounds(period as 'today' | 'tomorrow' | 'week' | 'nextWeek', now)
      where.push("((status = 'done' AND completed_at >= ? AND completed_at < ?) OR (status = 'open' AND coalesce(start_at, due_at) < ? AND (due_at IS NULL OR due_at >= ?)))")
      params.push(start, end, end, start)
    }
    const clause = where.join(' AND ')
    const total = (this.database.prepare(`SELECT count(*) AS count FROM tasks WHERE ${clause}`).get(...params) as { count: number }).count
    const items = (this.database.prepare(`SELECT * FROM tasks WHERE ${clause}
      ORDER BY CASE status WHEN 'open' THEN 0 ELSE 1 END,
        CASE priority WHEN 'high' THEN 0 WHEN 'medium' THEN 1 ELSE 2 END,
        due_at IS NULL, due_at, created_at, id LIMIT 20 OFFSET ?`).all(...params, offset) as TaskRow[]).map(toTask)
    return { items, total, nextOffset: offset + items.length < total ? offset + items.length : null }
  }
  exportBackup(settings: TaskUISettings) { return createTaskBackup(this.database, settings) }
  validateBackup(input: unknown) { return validateTaskBackup(this.database, input) }
  restoreBackup(input: unknown) { return restoreTaskBackup(this.database, input) }
  listTrash() { return listTrash(this.database) }
  restoreTrash(id: string): void { restoreTrash(this.database, id) }
  purgeTrash(id: string): void { this.database.prepare('DELETE FROM task_trash WHERE id = ?').run(id) }

  listProjects(): TaskProject[] {
    const rows = this.database.prepare('SELECT * FROM task_projects ORDER BY created_at').all() as ProjectRow[]
    return rows.map(toProject)
  }

  listGroups(): TaskGroup[] {
    return (this.database.prepare('SELECT id, name, is_default FROM task_groups ORDER BY is_default DESC, rowid').all() as { id: string; name: string; is_default: number }[]).map(row => ({ id: row.id, name: row.name, ...(row.is_default ? { isDefault: true } : {}) }))
  }

  createGroup(name: string): TaskGroup {
    const clean = typeof name === 'string' ? name.trim() : ''
    if (!clean || clean.length > 50) throw new Error('分组名称须为 1–50 个字符。')
    const group = { id: randomUUID(), name: clean }
    if (this.database.prepare('SELECT id FROM task_groups WHERE name = ?').get(clean)) throw new Error('同名分组已存在。')
    this.database.prepare('INSERT INTO task_groups (id, name) VALUES (?, ?)').run(group.id, group.name)
    return group
  }

  renameGroup(id: string, name: string): TaskGroup {
    this.requireGroup(id)
    const clean = typeof name === 'string' ? name.trim() : ''
    if (!clean || clean.length > 50) throw new Error('分组名称须为 1–50 个字符。')
    if (this.database.prepare('SELECT id FROM task_groups WHERE name = ? AND id <> ?').get(clean, id)) throw new Error('同名分组已存在。')
    this.database.prepare('UPDATE task_groups SET name = ? WHERE id = ?').run(clean, id)
    return this.listGroups().find(group => group.id === id)!
  }

  deleteGroup(id: string, deleteContents = false): void {
    this.requireGroup(id)
    if (id === this.defaultGroupId()) throw new Error('默认分组不能删除。')
    this.database.transaction(() => {
      captureDeleted(this.database, 'group', id, deleteContents)
      if (deleteContents === true) {
        this.database.prepare('DELETE FROM tasks WHERE project_id IN (SELECT id FROM task_projects WHERE group_id = ?)').run(id)
        this.database.prepare('DELETE FROM task_projects WHERE group_id = ?').run(id)
      } else {
        this.database.prepare('UPDATE task_projects SET group_id = ? WHERE group_id = ?').run(this.defaultGroupId(), id)
      }
      this.database.prepare('DELETE FROM task_groups WHERE id = ?').run(id)
    })()
  }

  private defaultGroupId(): string {
    return (this.database.prepare('SELECT id FROM task_groups WHERE is_default = 1').get() as { id: string }).id
  }

  private requireGroup(id: string | null): void {
    if (id !== null && (typeof id !== 'string' || !this.database.prepare('SELECT id FROM task_groups WHERE id = ?').get(id))) throw new Error('分组不存在。')
  }

  moveProject(id: string, groupId: string | null): TaskProject {
    if (this.requireProject(id).isDefault) throw new Error('默认清单不能移动。')
    groupId = groupId ?? this.defaultGroupId()
    this.requireGroup(groupId)
    this.database.prepare('UPDATE task_projects SET group_id = ? WHERE id = ?').run(groupId, id)
    return this.requireProject(id)
  }

  createProject(name: string, groupId: string | null = null): TaskProject {
    groupId = groupId ?? this.defaultGroupId()
    this.requireGroup(groupId)
    const clean = assertProjectName(name)
    const row: ProjectRow = { group_id: groupId, id: randomUUID(), name: clean, archived_at: null, created_at: Date.now() }
    try {
      this.database.prepare('INSERT INTO task_projects (id, name, archived_at, created_at, group_id) VALUES (?, ?, ?, ?, ?)')
        .run(row.id, row.name, row.archived_at, row.created_at, row.group_id)
    } catch (error) {
      if (String(error).includes('UNIQUE')) throw new Error('同名项目已存在。')
      throw error
    }
    return toProject(row)
  }

  renameProject(id: string, name: string): TaskProject {
    const clean = assertProjectName(name)
    const result = this.database.prepare('UPDATE task_projects SET name = ? WHERE id = ?').run(clean, id)
    if (!result.changes) throw new Error('项目不存在。')
    return this.requireProject(id)
  }

  favoriteProject(id: string, favorite: boolean): TaskProject {
    if (typeof favorite !== 'boolean') throw new Error('喜欢状态无效。')
    this.requireProject(id)
    this.database.prepare('UPDATE task_projects SET is_favorite = ? WHERE id = ?').run(Number(favorite), id)
    return this.requireProject(id)
  }

  archiveProject(id: string, archived: boolean): TaskProject {
    if (this.requireProject(id).isDefault) throw new Error('默认清单不能删除或归档。')
    const result = this.database.prepare('UPDATE task_projects SET archived_at = ? WHERE id = ?')
      .run(archived ? Date.now() : null, id)
    if (!result.changes) throw new Error('项目不存在。')
    return this.requireProject(id)
  }

  deleteProject(id: string): void {
    if (this.requireProject(id).isDefault) throw new Error('默认清单不能删除。')
    this.database.transaction(() => {
      captureDeleted(this.database, 'project', id)
      this.database.prepare('DELETE FROM tasks WHERE project_id = ?').run(id)
      this.database.prepare('DELETE FROM task_projects WHERE id = ?').run(id)
    })()
  }

  private requireProject(id: string): TaskProject {
    const row = this.database.prepare('SELECT * FROM task_projects WHERE id = ?').get(id) as ProjectRow | undefined
    if (!row) throw new Error('项目不存在。')
    return toProject(row)
  }

  private requireActiveProjectId(projectId: unknown): string | null {
    if (projectId === undefined || projectId === null) return (this.database.prepare('SELECT id FROM task_projects WHERE is_default = 1').get() as { id: string }).id
    if (typeof projectId !== 'string') throw new Error('项目无效。')
    const row = this.database.prepare('SELECT id, archived_at FROM task_projects WHERE id = ?').get(projectId) as { id: string; archived_at: number | null } | undefined
    if (!row || row.archived_at !== null) throw new Error('项目不存在或已归档。')
    return row.id
  }

  listViews(): TaskView[] {
    const rows = this.database.prepare('SELECT * FROM task_views ORDER BY created_at, rowid').all() as ViewRow[]
    return rows.map(toView)
  }

  createView(input: TaskViewInput): TaskView {
    const name = assertViewName(input?.name)
    const groupId = assertViewGroupId(input?.groupId)
    const projectIds = assertIdList(input?.projectIds)
    const priorities = assertPriorityList(input?.priorities)
    const dueRange = assertDueRange(input?.dueRange)
    const now = Date.now()
    const row: ViewRow = {
      id: randomUUID(), name, group_id: groupId, project_ids: JSON.stringify(projectIds), priorities: JSON.stringify(priorities),
      due_range: dueRange, created_at: now, updated_at: now
    }
    this.database.prepare(`INSERT INTO task_views (id, name, project_ids, priorities, due_range, created_at, updated_at, group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`)
      .run(row.id, row.name, row.project_ids, row.priorities, row.due_range, row.created_at, row.updated_at, row.group_id)
    return toView(row)
  }

  updateView(id: string, patch: Partial<TaskViewInput>): TaskView {
    const current = this.database.prepare('SELECT * FROM task_views WHERE id = ?').get(id) as ViewRow | undefined
    if (!current) throw new Error('视图不存在。')
    const existing = toView(current)
    const name = patch?.name === undefined ? existing.name : assertViewName(patch.name)
    const groupId = patch?.groupId === undefined ? existing.groupId ?? null : assertViewGroupId(patch.groupId)
    const projectIds = patch?.projectIds === undefined ? existing.projectIds : assertIdList(patch.projectIds)
    const priorities = patch?.priorities === undefined ? existing.priorities : assertPriorityList(patch.priorities)
    const dueRange = patch?.dueRange === undefined ? existing.dueRange : assertDueRange(patch.dueRange)
    this.database.prepare('UPDATE task_views SET name = ?, project_ids = ?, priorities = ?, due_range = ?, updated_at = ?, group_id = ? WHERE id = ?')
      .run(name, JSON.stringify(projectIds), JSON.stringify(priorities), dueRange, Date.now(), groupId, id)
    return this.requireView(id)
  }

  deleteView(id: string): void {
    this.database.prepare('DELETE FROM task_views WHERE id = ?').run(id)
  }

  private requireView(id: string): TaskView {
    const row = this.database.prepare('SELECT * FROM task_views WHERE id = ?').get(id) as ViewRow
    if (!row) throw new Error('视图不存在。')
    return toView(row)
  }

  listFields(): TaskSelectField[] {
    const rows = this.database.prepare('SELECT * FROM task_fields ORDER BY created_at, rowid').all() as FieldRow[]
    return rows.map(toField)
  }

  createField(input: TaskSelectFieldInput): TaskSelectField {
    const name = assertFieldName(input?.name)
    const optionNames = assertOptionNames(input?.options)
    const now = Date.now()
    const row: FieldRow = {
      id: randomUUID(), name,
      options: JSON.stringify(optionNames.map(optionName => ({ id: randomUUID(), name: optionName }))),
      created_at: now, updated_at: now
    }
    this.database.prepare('INSERT INTO task_fields (id, name, options, created_at, updated_at) VALUES (?, ?, ?, ?, ?)')
      .run(row.id, row.name, row.options, row.created_at, row.updated_at)
    return toField(row)
  }

  updateField(id: string, patch: TaskSelectFieldUpdateInput): TaskSelectField {
    const outcome = this.database.transaction((): TaskSelectField | null => {
      const current = this.database.prepare('SELECT * FROM task_fields WHERE id = ?').get(id) as FieldRow | undefined
      if (!current) return null
      const existing = toField(current)
      const name = patch?.name === undefined ? existing.name : assertFieldName(patch.name)
      // 显式 id 保留改名关联；只有移除选项才清理任务引用。
      const options = patch?.options === undefined ? existing.options : this.mergeOptions(existing.options, patch.options)
      this.database.prepare('UPDATE task_fields SET name = ?, options = ?, updated_at = ? WHERE id = ?')
        .run(name, JSON.stringify(options), Date.now(), id)
      if (patch?.options !== undefined) this.pruneFieldValues(id, new Set(options.map(option => option.id)))
      return this.requireField(id)
    })()
    if (!outcome) throw new Error('字段不存在。')
    return outcome
  }

  private mergeOptions(existing: TaskFieldOption[], input: unknown): TaskFieldOption[] {
    if (!Array.isArray(input)) throw new Error('选项无效。')
    if (input.every(item => typeof item === 'string')) {
      return assertOptionNames(input).map(name => ({ id: existing.find(option => option.name === name)?.id ?? randomUUID(), name }))
    }
    if (input.length > 30) throw new Error('选项过多。')
    const ids = new Set<string>()
    const names = new Set<string>()
    return input.map(item => {
      if (!item || typeof item !== 'object' || typeof item.name !== 'string') throw new Error('选项无效。')
      const name = item.name.trim()
      if (!name || names.has(name)) throw new Error('选项名称不能为空或重复。')
      if (item.id !== undefined && (typeof item.id !== 'string' || !existing.some(option => option.id === item.id))) throw new Error('选项不存在。')
      const id = item.id ?? randomUUID()
      if (ids.has(id)) throw new Error('选项重复。')
      ids.add(id)
      names.add(name)
      return { id, name }
    })
  }

  deleteField(id: string): void {
    this.database.transaction(() => {
      this.database.prepare('DELETE FROM task_fields WHERE id = ?').run(id)
      this.pruneFieldValues(id, new Set())
    })()
  }

  /** 移除任务 custom_fields 中指向 fieldId 的值(keep 为空即全部移除)。 */
  private pruneFieldValues(fieldId: string, keepOptionIds: Set<string>): void {
    const rows = this.database.prepare("SELECT id, custom_fields FROM tasks WHERE custom_fields <> '{}'").all() as { id: string; custom_fields: string }[]
    for (const row of rows) {
      const values = parseCustomFields(row.custom_fields)
      const value = values[fieldId]
      if (value === undefined || keepOptionIds.has(value)) continue
      delete values[fieldId]
      this.database.prepare('UPDATE tasks SET custom_fields = ? WHERE id = ?').run(JSON.stringify(values), row.id)
    }
  }

  private requireField(id: string): TaskSelectField {
    const row = this.database.prepare('SELECT * FROM task_fields WHERE id = ?').get(id) as FieldRow
    if (!row) throw new Error('字段不存在。')
    return toField(row)
  }

  createTask(input: TaskCreateInput): TaskRecord {
    const title = assertTitle(input?.title)
    const note = assertText(input?.note, 2_000)
    const projectId = this.requireActiveProjectId(input?.projectId)
    const priority = assertPriority(input?.priority)
    const startAt = assertTimestamp(input?.startAt, '开始时间')
    const dueAt = assertTimestamp(input?.dueAt, '截止时间')
    if (startAt !== null && dueAt !== null && startAt > dueAt) throw new Error('开始时间不能晚于截止时间。')
    const legacyReminder = assertTimestamp(input?.remindAt, '提醒时间')
    const reminders = buildReminders(input?.reminderTimes ?? (legacyReminder === null ? [] : [legacyReminder]))
    const remindAt = reminders[0]?.at ?? null
    const recurrence = assertRecurrence(input?.recurrence)
    const repeatRule = validateRepeatRule(input?.repeatRule)
    repeatRuleFor(recurrence, repeatRule)
    if (recurrence !== 'none' && dueAt === null) throw new Error('设置重复前请先选择截止日期。')
    const customFields = this.cleanCustomFieldValues(assertCustomFieldValues(input?.customFields))
    const validatedChecklist = validateTaskChecklist(input?.checklist)
    const checklist = JSON.stringify(validatedChecklist)
    const nextRemindAt = nextUnfiredReminderAt(reminders, validatedChecklist)
    const source = JSON.stringify(validateTaskSource(input?.source))
    const now = Date.now()
    const info = this.database.prepare(`INSERT INTO tasks
      (id, title, note, project_id, priority, status, start_at, due_at, remind_at, remind_fired_at, next_remind_at, recurrence, recurrence_anchor_at, created_at, updated_at, completed_at, custom_fields, checklist, source, repeat_rule, reminders)
      VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?)`)
      .run(randomUUID(), title, note, projectId, priority, startAt, dueAt, remindAt, nextRemindAt, recurrence, recurrence === 'none' ? null : dueAt, now, now, JSON.stringify(customFields), checklist, source, recurrence === 'custom' ? JSON.stringify(repeatRule) : null, JSON.stringify(reminders))
    return this.requireTaskByRowid(Number(info.lastInsertRowid))
  }

  private requireTaskByRowid(rowid: number): TaskRecord {
    const row = this.database.prepare('SELECT * FROM tasks WHERE rowid = ?').get(rowid) as TaskRow
    return toTask(row)
  }

  updateTask(id: string, patch: TaskUpdateInput): TaskRecord {
    return this.database.transaction(() => {
      const current = this.database.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined
      if (!current) throw new Error('任务不存在。')
      if (patch?.expectedUpdatedAt !== undefined) {
        if (typeof patch.expectedUpdatedAt !== 'number' || !Number.isFinite(patch.expectedUpdatedAt)) throw new Error('任务版本无效。')
        if (current.updated_at !== patch.expectedUpdatedAt) throw new Error('任务已发生变化，请关闭并重新打开后编辑。')
      }
      const title = patch?.title === undefined ? current.title : assertTitle(patch.title)
      const note = patch?.note === undefined ? current.note : assertText(patch.note, 2_000)
      const projectId = patch?.projectId === undefined || patch.projectId === current.project_id ? current.project_id : this.requireActiveProjectId(patch.projectId)
      const priority = patch?.priority === undefined ? current.priority : assertPriority(patch.priority)
      const startAt = patch?.startAt === undefined ? current.start_at : assertTimestamp(patch.startAt, '开始时间')
      const dueAt = patch?.dueAt === undefined ? current.due_at : assertTimestamp(patch.dueAt, '截止时间')
      if (startAt !== null && dueAt !== null && startAt > dueAt) throw new Error('开始时间不能晚于截止时间。')
      const previousReminders = rowReminders(current)
      const datesChanged = dueAt !== current.due_at
      const times = patch.reminderTimes !== undefined ? validateReminderTimes(patch.reminderTimes)
        : patch.remindAt !== undefined ? (patch.remindAt === null ? [] : [assertTimestamp(patch.remindAt, '提醒时间')!])
        : datesChanged && current.due_at !== null ? (dueAt === null ? [] : previousReminders.map(r => r.at + dueAt - current.due_at!)) : previousReminders.map(r => r.at)
      const reminders = buildReminders(times, previousReminders)
      const remindAt = reminders[0]?.at ?? null
      const recurrence = patch.recurrence === undefined ? (dueAt === null && datesChanged ? 'none' : assertRecurrence(current.recurrence)) : assertRecurrence(patch.recurrence)
      const repeatRule = validateRepeatRule(patch.repeatRule === undefined ? (current.repeat_rule ? JSON.parse(current.repeat_rule) : null) : patch.repeatRule)
      repeatRuleFor(recurrence, repeatRule)
      if (recurrence !== 'none' && dueAt === null) throw new Error('设置重复前请先选择截止日期。')
      const ruleJson = recurrence === 'custom' ? JSON.stringify(repeatRule) : null
      const ruleChanged = recurrence !== current.recurrence || ruleJson !== (current.repeat_rule ?? null)
      const anchor = recurrence === 'none' ? null : datesChanged || ruleChanged ? dueAt : current.recurrence_anchor_at ?? dueAt
      const customFields = patch?.customFields === undefined
        ? parseCustomFields(current.custom_fields)
        : this.cleanCustomFieldValues({ ...parseCustomFields(current.custom_fields), ...assertCustomFieldValues(patch.customFields) })
      const currentChecklist = validateTaskChecklist(JSON.parse(current.checklist ?? '[]'))
      const parsedChecklist = patch?.checklist === undefined
        ? currentChecklist
        : mergeChecklistFired(validateTaskChecklist(patch.checklist), currentChecklist)
      const checklist = JSON.stringify(parsedChecklist)
      const nextRemindAt = nextUnfiredReminderAt(reminders, parsedChecklist)
      const source = patch?.source === undefined ? current.source ?? null : JSON.stringify(validateTaskSource(patch.source))
      this.database.prepare(`UPDATE tasks SET title = ?, note = ?, project_id = ?, priority = ?, start_at = ?, due_at = ?, remind_at = ?, remind_fired_at = ?, next_remind_at = ?, recurrence = ?, recurrence_anchor_at = ?, updated_at = ?, custom_fields = ?, checklist = ?, source = ?, repeat_rule = ?, recurrence_index = ?, reminders = ? WHERE id = ?`)
        .run(title, note, projectId, priority, startAt, dueAt, remindAt, firedSummary(reminders), nextRemindAt, recurrence, anchor, Date.now(), JSON.stringify(customFields), checklist, source, ruleJson, ruleChanged ? 1 : current.recurrence_index ?? 1, JSON.stringify(reminders), id)
      return this.requireTask(id)
    }).immediate()
  }

  /** Read and change one item in a transaction, never overwrite a stale checklist from a card. */
  setChecklistItemDone(id: string, itemId: string, done: boolean): TaskRecord {
    if (typeof id !== 'string' || !id || typeof itemId !== 'string' || !itemId || typeof done !== 'boolean') throw new Error('子项状态无效。')
    return this.database.transaction(() => {
      const task = this.requireTask(id)
      const item = task.checklist?.find(value => value.id === itemId)
      if (!item) throw new Error('子项已被删除，请刷新后重试。')
      if (item.done === done) return task
      const checklist = task.checklist!.map(value => value.id === itemId ? { ...value, done } : value)
      const nextRemindAt = nextUnfiredReminderAt(task.reminders ?? [], checklist)
      this.database.prepare('UPDATE tasks SET checklist = ?, next_remind_at = ?, updated_at = ? WHERE id = ?')
        .run(JSON.stringify(checklist), nextRemindAt, Date.now(), id)
      return this.requireTask(id)
    }).immediate()
  }

  /** 过滤空值与字段/选项不存在的引用,顺带清理失效数据。 */
  private cleanCustomFieldValues(values: Record<string, string | null>): Record<string, string> {
    const fields = this.database.prepare('SELECT id, options FROM task_fields').all() as FieldRow[]
    const optionsByField = new Map(fields.map(field => [field.id, new Set(parseFieldOptions(field.options).map(option => option.id))]))
    const result: Record<string, string> = {}
    for (const [fieldId, optionId] of Object.entries(values)) {
      if (typeof optionId !== 'string' || optionId === '') continue
      const options = optionsByField.get(fieldId)
      if (!options || !options.has(optionId)) continue
      result[fieldId] = optionId
    }
    return result
  }

  /** The successor marker and new row must always commit in the same transaction. */
  private createNextOccurrence(current: TaskRow, nextDueAt: number, now: number): TaskRow {
    const recurrence = assertRecurrence(current.recurrence)
    this.database.prepare('UPDATE tasks SET recurrence_generated = 1 WHERE id = ?').run(current.id)
    const nextId = randomUUID()
    const reminders = buildReminders(rowReminders(current).map(r => r.at + nextDueAt - current.due_at!))
    const delta = nextDueAt - current.due_at!
    const nextChecklist = validateTaskChecklist(JSON.parse(current.checklist ?? '[]')).map(item => ({
      ...item, done: false,
      ...(item.dueAt != null ? { dueAt: item.dueAt + delta } : {}),
      ...(item.reminders?.length ? { reminders: item.reminders.map(r => ({ at: r.at + delta, firedAt: null })) } : {})
    }))
    const nextRemindAt = nextUnfiredReminderAt(reminders, nextChecklist)
    this.database.prepare(`INSERT INTO tasks
      (id, title, note, project_id, priority, status, start_at, due_at, remind_at, remind_fired_at, next_remind_at, recurrence, recurrence_anchor_at, created_at, updated_at, completed_at, custom_fields, checklist, source, repeat_rule, recurrence_index, reminders, recurrence_series_id)
      VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?, NULL, ?, ?, ?, ?, ?, NULL, ?, ?, ?, ?, ?, ?, ?)`)
      .run(nextId, current.title, current.note, current.project_id, current.priority, current.start_at === null ? null : nextDueAt - (current.due_at! - current.start_at), nextDueAt, reminders[0]?.at ?? null, nextRemindAt, recurrence, current.recurrence_anchor_at ?? current.due_at, now, now, current.custom_fields ?? '{}', JSON.stringify(nextChecklist), current.source ?? null, current.repeat_rule ?? null, (current.recurrence_index ?? 1) + 1, JSON.stringify(reminders), current.recurrence_series_id ?? current.id)
    return this.database.prepare('SELECT * FROM tasks WHERE id = ?').get(nextId) as TaskRow
  }

  /** Materialize calendar occurrences independently of completion, including missed days. */
  generateScheduledOccurrences(now = Date.now()): number {
    return this.database.transaction(() => {
      const rows = this.database.prepare(`SELECT * FROM tasks WHERE recurrence <> 'none'
        AND due_at IS NOT NULL AND recurrence_generated = 0
        AND (project_id IS NULL OR project_id NOT IN (SELECT id FROM task_projects WHERE archived_at IS NOT NULL))`).all() as TaskRow[]
      let generated = 0
      for (let current of rows) {
        const recurrence = assertRecurrence(current.recurrence)
        const rule = current.repeat_rule ? JSON.parse(current.repeat_rule) : null
        if (repeatRuleFor(recurrence, rule)?.basis !== 'scheduled') continue
        // Bound each series per tick; persisted progress resumes on the next tick.
        for (let i = 0; i < 366; i++) {
          const due = current.due_at!
          const next = nextTaskOccurrence(due, recurrence, rule, current.recurrence_anchor_at ?? due, due, current.recurrence_index ?? 1)
          if (next === null) break
          const day = new Date(next)
          day.setHours(0, 0, 0, 0)
          const delta = next - due
          // Create by the occurrence's local date, or sooner if a start/reminder requires it.
          const checklist = validateTaskChecklist(JSON.parse(current.checklist ?? '[]'))
          const readyAt = Math.min(day.getTime(),
            current.start_at === null ? Infinity : current.start_at + delta,
            ...rowReminders(current).map(r => r.at + delta),
            ...checklist.flatMap(item => [item.dueAt == null ? Infinity : item.dueAt + delta, ...(item.reminders ?? []).map(r => r.at + delta)]))
          if (readyAt > now) break
          current = this.createNextOccurrence(current, next, now)
          generated++
        }
      }
      return generated
    })()
  }

  completeOverdue(seriesId: string, ids: string[]): void {
    if (!seriesId || !Array.isArray(ids) || !ids.length) throw new Error('缺少逾期记录。')
    this.database.transaction(() => {
      const now = Date.now()
      for (const id of new Set(ids)) {
        const task = this.getTask(id)
        if (!task || task.recurrenceSeriesId !== seriesId || repeatRuleFor(task.recurrence, task.repeatRule)?.basis !== 'scheduled') {
          throw new Error('任务系列已变更，请重新查看逾期明细。')
        }
        if (task.status === 'done') continue
        if (!isOverdue(task, now)) throw new Error('任务截止日期已变更，请重新查看逾期明细。')
        this.completeTask(id)
      }
    })()
  }

  deleteOverdue(seriesId: string, ids: string[]): void {
    if (!seriesId || !Array.isArray(ids) || !ids.length) throw new Error('缺少逾期记录。')
    this.database.transaction(() => {
      const now = Date.now()
      for (const id of new Set(ids)) {
        const task = this.getTask(id)
        if (!task || task.recurrenceSeriesId !== seriesId || repeatRuleFor(task.recurrence, task.repeatRule)?.basis !== 'scheduled') {
          throw new Error('任务系列已变更，请重新查看逾期明细。')
        }
        if (task.status !== 'open') continue
        if (!isOverdue(task, now)) throw new Error('任务截止日期已变更，请重新查看逾期明细。')
        this.deleteTask(id)
      }
    })()
  }

  completeTask(id: string): TaskRecord {
    const outcome = this.database.transaction((): TaskRecord | null => {
      const current = this.database.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow | undefined
      if (!current || current.status !== 'open') return null
      const now = Date.now()
      this.database.prepare(`UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ? AND status = 'open'`).run(now, now, id)
      const recurrence = assertRecurrence(current.recurrence)
      const rule = current.repeat_rule ? JSON.parse(current.repeat_rule) : null
      if (current.due_at !== null && !current.recurrence_generated && repeatRuleFor(recurrence, rule)?.basis === 'completed') {
        const next = nextTaskOccurrence(current.due_at, recurrence, rule, current.recurrence_anchor_at ?? current.due_at, now, current.recurrence_index ?? 1)
        if (next !== null) this.createNextOccurrence(current, next, now)
      }
      return this.requireTask(id)
    })()
    if (!outcome) throw new Error('任务不存在或已完成。')
    return outcome
  }

  reopenTask(id: string): TaskRecord {
    const now = Date.now()
    const result = this.database.prepare("UPDATE tasks SET status = 'open', completed_at = NULL, updated_at = ? WHERE id = ? AND status = 'done'").run(now, id)
    if (!result.changes) throw new Error('任务不存在或尚未完成')
    return this.requireTask(id)
  }

  deleteTask(id: string): void {
    this.database.transaction(() => {
      captureDeleted(this.database, 'task', id)
      this.database.prepare('DELETE FROM tasks WHERE id = ?').run(id)
    })()
  }

  private requireTask(id: string): TaskRecord {
    const row = this.database.prepare('SELECT * FROM tasks WHERE id = ?').get(id) as TaskRow
    if (!row) throw new Error('任务不存在。')
    return toTask(row)
  }

  statistics(range: DashboardRange, now = Date.now()): TaskStatistics {
    const days = dashboardDays(range, now)
    const scope = '(project_id IS NULL OR project_id NOT IN (SELECT id FROM task_projects WHERE archived_at IS NOT NULL))'
    const totals = this.database.prepare(`SELECT COALESCE(SUM(status='open'),0) AS open, COALESCE(SUM(status='done'),0) AS done FROM tasks WHERE ${scope}`).get() as { open: number; done: number }
    const rows = this.database.prepare(`SELECT strftime('%Y-%m-%d',completed_at/1000,'unixepoch','localtime') AS date, COUNT(*) AS completed FROM tasks
      WHERE ${scope} AND status='done' AND completed_at>=? AND completed_at<? GROUP BY date`).all(days[0].from, days.at(-1)!.to) as { date: string; completed: number }[]
    return { ...totals, completed: rows.reduce((total, row) => total + row.completed, 0), days: days.map(day => ({ date: day.date, completed: rows.find(row => row.date === day.date)?.completed ?? 0 })) }
  }

  todayCount(now = Date.now()): number {
    const [start, end] = taskScheduleBounds('today', now)
    const row = this.database.prepare(`SELECT COUNT(*) AS count FROM tasks
      WHERE status = 'open'
        AND (project_id IS NULL OR project_id NOT IN (SELECT id FROM task_projects WHERE archived_at IS NOT NULL))
        AND coalesce(start_at, due_at) < ? AND (due_at IS NULL OR due_at >= ?)`).get(end, start) as { count: number }
    return row.count
  }

  listTasks(options: TaskListOptions = {}): TaskListResult {
    const limit = options.doneLimit ?? 50
    if (!Number.isSafeInteger(limit) || limit < 1) throw new Error('加载数量无效。')
    if (options.doneQuery !== undefined && typeof options.doneQuery !== 'string') throw new Error('搜索条件无效。')
    const query = (options.doneQuery ?? '').trim().toLocaleLowerCase()
    const priorities = assertPriorityList(options.donePriorities)
    const includeDone = options.includeDone !== false
    const includeDoneViewCounts = options.includeDoneViewCounts !== false
    const includeArchived = options.includeArchived === true
    const now = Date.now()
    const activeProjects = '(project_id IS NULL OR project_id NOT IN (SELECT id FROM task_projects WHERE archived_at IS NOT NULL))'
    const savedViews = includeDone || includeDoneViewCounts ? this.listViews() : []
    const doneWhere = (selection: string) => {
      const conditions = ["status = 'done'"]
      const params: (string | number)[] = []
      if (query) {
        conditions.push("(instr(lower(title || ' ' || coalesce(note, '')), ?) > 0 OR EXISTS (SELECT 1 FROM json_each(coalesce(checklist, '[]')) WHERE instr(lower(coalesce(json_extract(value, '$.title'), '')), ?) > 0))")
        params.push(query, query)
      }
      if (priorities.length) {
        conditions.push(`priority IN (${priorities.map(() => '?').join(',')})`)
        params.push(...priorities)
      }
      const addProjects = (ids: string[]) => {
        if (!ids.length) return
        conditions.push(`project_id IN (${ids.map(() => '?').join(',')})`)
        params.push(...ids)
      }
      const today = new Date(now); today.setHours(0, 0, 0, 0)
      const addDue = (range: TaskDueRange | 'unplanned') => {
        if (range === 'none') conditions.push('due_at IS NULL')
        else if (range === 'unplanned') conditions.push('due_at IS NULL AND start_at IS NULL')
        else if (range === 'overdue') { conditions.push('due_at < ?'); params.push(today.getTime()) }
        else if (range === 'today' || range === 'tomorrow' || range === 'week' || range === 'nextWeek') {
          const [start, end] = taskScheduleBounds(range, now)
          conditions.push('due_at >= ? AND due_at < ?'); params.push(start, end)
        }
      }
      addProjects(assertIdList(options.doneProjectIds))
      addDue(assertDueRange(options.doneDueRange))
      if (typeof selection !== 'string') throw new Error('任务视图无效。')
      if (!includeArchived && selection !== 'done' && !selection.startsWith('project:')) conditions.push(activeProjects)
      if (selection.startsWith('project:')) addProjects([selection.slice(8)])
      else if (selection.startsWith('view:')) {
        const view = savedViews.find(item => item.id === selection.slice(5))
        if (!view) conditions.push('0 = 1')
        else {
          addProjects(view.projectIds); addDue(view.dueRange)
          if (view.groupId) {
            conditions.push('project_id IN (SELECT id FROM task_projects WHERE group_id = ?)')
            params.push(view.groupId)
          }
          if (view.priorities.length) {
            conditions.push(`priority IN (${view.priorities.map(() => '?').join(',')})`)
            params.push(...view.priorities)
          }
        }
      } else if (selection === 'today' || selection === 'tomorrow' || selection === 'week' || selection === 'nextWeek') {
        const [start, end] = taskScheduleBounds(selection, now)
        conditions.push('completed_at >= ? AND completed_at < ?')
        params.push(start, end)
      } else if (selection === 'overdue' || selection === 'unplanned') addDue(selection)
      else if (selection !== 'all' && selection !== 'done') throw new Error('任务视图无效。')
      return { where: conditions.join(' AND '), params }
    }
    const selection = options.doneSelection ?? 'all'
    const doneViewCounts = includeDoneViewCounts ? Object.fromEntries(['all', 'today', 'tomorrow', 'week', 'nextWeek', 'overdue', 'unplanned', 'done', ...savedViews.map(view => `view:${view.id}`)].map(scope => {
      const filter = doneWhere(scope)
      const { count } = this.database.prepare(`SELECT COUNT(*) AS count FROM tasks WHERE ${filter.where}`).get(...filter.params) as { count: number }
      return [scope, count]
    })) : {}

    const explicitProject = selection.startsWith('project:') ? selection.slice(8) : ''
    const open = (includeArchived
      ? this.database.prepare("SELECT * FROM tasks WHERE status = 'open' ORDER BY created_at, rowid").all()
      : this.database.prepare(`SELECT * FROM tasks WHERE status = 'open' AND (${activeProjects} OR project_id = ?) ORDER BY created_at, rowid`).all(explicitProject)
    ) as TaskRow[]
    const totalDone = (this.database.prepare(`SELECT COUNT(*) AS count FROM tasks WHERE status = 'done'`).get() as { count: number }).count
    if (!includeDone) {
      return { open: open.map(toTask), done: [], totalDone, matchedDone: 0, doneViewCounts, doneGroupCounts: {}, quarantinedAt: this.quarantinedAt }
    }
    const { where, params } = doneWhere(selection)
    const done = (this.database.prepare(`SELECT * FROM tasks WHERE ${where} ORDER BY completed_at DESC, rowid DESC LIMIT ?`).all(...params, limit) as TaskRow[]).map(toTask)
    const matchedDone = (this.database.prepare(`SELECT COUNT(*) AS count FROM tasks WHERE ${where}`).get(...params) as { count: number }).count
    return { open: open.map(toTask), done, totalDone, matchedDone, doneViewCounts, doneGroupCounts: countDoneGroups(this.database, where, params, options.doneGrouping, now, selection === 'nextWeek' ? 'nextWeek' : 'week'), quarantinedAt: this.quarantinedAt }
  }

  /** 原子记录各提醒的发送状态，再由调用方通知。任务级与子项级同轮各自领取，积压由调用方合并。 */
  claimDueReminders(now: number, beforeCommit?: (entries: ClaimedReminder[]) => void): ClaimedReminder[] {
    return this.database.transaction(() => {
      const rows = this.database.prepare(`SELECT * FROM tasks
        WHERE status = 'open'
          AND next_remind_at IS NOT NULL AND next_remind_at <= ?
          AND (project_id IS NULL OR project_id NOT IN (SELECT id FROM task_projects WHERE archived_at IS NOT NULL))`).all(now) as TaskRow[]
      const claimed: ClaimedReminder[] = []
      for (const row of rows) {
        const checklist = validateTaskChecklist(JSON.parse(row.checklist ?? '[]'))
        const firedItems: { id: string; title: string; at: number }[] = []
        const nextChecklist = checklist.map(item => {
          if (item.done || !item.reminders?.some(r => r.firedAt === null && r.at <= now)) return item
          firedItems.push({ id: item.id, title: item.title, at: Math.max(...item.reminders.filter(r => r.firedAt === null && r.at <= now).map(r => r.at)) })
          return { ...item, reminders: item.reminders.map(r => r.firedAt === null && r.at <= now ? { ...r, firedAt: now } : r) }
        })
        const reminders = rowReminders(row)
        const taskDue = reminders.some(r => r.firedAt === null && r.at <= now)
        const updatedReminders = taskDue ? reminders.map(r => r.firedAt === null && r.at <= now ? { ...r, firedAt: now } : r) : reminders
        const nextRemindAt = nextUnfiredReminderAt(updatedReminders, nextChecklist)
        if (taskDue || firedItems.length || nextRemindAt !== (row.next_remind_at ?? null)) {
          this.database.prepare('UPDATE tasks SET reminders = ?, remind_fired_at = ?, next_remind_at = ?, checklist = ? WHERE id = ?')
            .run(JSON.stringify(updatedReminders), taskDue ? firedSummary(updatedReminders) : row.remind_fired_at, nextRemindAt, JSON.stringify(nextChecklist), row.id)
        }
        const snapshot = toTask({ ...row, reminders: JSON.stringify(updatedReminders), remind_fired_at: taskDue ? firedSummary(updatedReminders) : row.remind_fired_at, next_remind_at: nextRemindAt, checklist: JSON.stringify(nextChecklist) })
        if (taskDue) claimed.push({ task: snapshot, reminderAt: Math.max(...reminders.filter(r => r.firedAt === null && r.at <= now).map(r => r.at)) })
        for (const item of firedItems) claimed.push({ task: snapshot, itemTitle: item.title, itemId: item.id, reminderAt: item.at })
      }
      beforeCommit?.(claimed)
      return claimed
    }).immediate()
  }
}

export function openTasksStore(filePath: string): TasksStore {
  return TasksStore.open(filePath)
}
