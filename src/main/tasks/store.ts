import Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import { existsSync, renameSync } from 'node:fs'
import {
  nextTaskOccurrence,
  nextUnfiredReminderAt,
  remindersFiredSummary,
  repeatRuleFor,
  validateReminderTimes,
  validateRepeatRule
} from '../../shared/taskScheduling'
import type {
  TaskCreateInput,
  TaskDueRange,
  TaskGroup,
  TaskListOptions,
  TaskListResult,
  TaskProject,
  TaskRecord,
  TaskSelectField,
  TaskSelectFieldInput,
  TaskSelectFieldUpdateInput,
  TaskUISettings,
  TaskUpdateInput,
  TaskView,
  TaskViewInput
} from '../../shared/tasks'
import { isOverdue, taskScheduleBounds, validateTaskChecklist, validateTaskSource } from '../../shared/tasks'
import { dashboardDays, type DashboardRange, type TaskStatistics } from '../../shared/dashboard'
import { createTaskBackup, restoreTaskBackup, validateTaskBackup } from './backup'
import { TaskCollections } from './collections'
import { countDoneGroups } from './group-counts'
import { captureDeleted, listTrash, restoreTrash } from './recovery'
import {
  TasksSchemaVersionError,
  assertCustomFieldValues,
  assertDueRange,
  assertIdList,
  assertPriority,
  assertPriorityList,
  assertRecurrence,
  assertText,
  assertTimestamp,
  assertTitle,
  buildReminders,
  isCorruptionError,
  mergeChecklistFired,
  migrateTasksDatabase,
  parseCustomFields,
  rowReminders,
  toTask,
  type TaskRow
} from './schema'

export { TasksSchemaVersionError }

const firedSummary = remindersFiredSummary

/** 被领取的提醒：任务级或某个子项级；itemTitle 存在即子项提醒。 */
export interface ClaimedReminder { task: TaskRecord; itemTitle?: string; itemId?: string; reminderAt?: number }

export class TasksStore {
  readonly quarantinedAt: number | null = null
  private readonly collections: TaskCollections

  private constructor(private readonly database: Database.Database, quarantinedAt: number | null) {
    this.quarantinedAt = quarantinedAt
    this.collections = new TaskCollections(database)
  }

  static open(filePath: string): TasksStore {
    let database: Database.Database | undefined
    try {
      database = new Database(filePath)
      migrateTasksDatabase(database)
      return new TasksStore(database, null)
    } catch (error) {
      try { database?.close() } catch { /* 尽力关闭 */ }
      // 版本过新与非损坏错误原样抛出，只有确认损坏才隔离重建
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
        migrateTasksDatabase(database)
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
      !['any', 'today', 'tomorrow', 'week', 'nextWeek', 'overdue', 'unplanned'].includes(period) || !Number.isSafeInteger(offset) || offset < 0) {
      throw new Error('任务查询条件无效。')
    }
    if (projectId !== undefined && !this.listProjects().some(project => project.id === projectId && !project.archivedAt)) {
      throw new Error('清单不存在或已归档。请先查询清单。')
    }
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

  listProjects(): TaskProject[] { return this.collections.listProjects() }
  listGroups(): TaskGroup[] { return this.collections.listGroups() }
  createGroup(name: string): TaskGroup { return this.collections.createGroup(name) }
  renameGroup(id: string, name: string): TaskGroup { return this.collections.renameGroup(id, name) }
  deleteGroup(id: string, deleteContents = false): void { this.collections.deleteGroup(id, deleteContents) }
  moveProject(id: string, groupId: string | null): TaskProject { return this.collections.moveProject(id, groupId) }
  createProject(name: string, groupId: string | null = null): TaskProject { return this.collections.createProject(name, groupId) }
  renameProject(id: string, name: string): TaskProject { return this.collections.renameProject(id, name) }
  favoriteProject(id: string, favorite: boolean): TaskProject { return this.collections.favoriteProject(id, favorite) }
  archiveProject(id: string, archived: boolean): TaskProject { return this.collections.archiveProject(id, archived) }
  deleteProject(id: string): void { this.collections.deleteProject(id) }
  listViews(): TaskView[] { return this.collections.listViews() }
  createView(input: TaskViewInput): TaskView { return this.collections.createView(input) }
  updateView(id: string, patch: Partial<TaskViewInput>): TaskView { return this.collections.updateView(id, patch) }
  deleteView(id: string): void { this.collections.deleteView(id) }
  listFields(): TaskSelectField[] { return this.collections.listFields() }
  createField(input: TaskSelectFieldInput): TaskSelectField { return this.collections.createField(input) }
  updateField(id: string, patch: TaskSelectFieldUpdateInput): TaskSelectField { return this.collections.updateField(id, patch) }
  deleteField(id: string): void { this.collections.deleteField(id) }

  createTask(input: TaskCreateInput): TaskRecord {
    const title = assertTitle(input?.title)
    const note = assertText(input?.note, 2_000)
    const projectId = this.collections.requireActiveProjectId(input?.projectId)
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
    const customFields = this.collections.cleanCustomFieldValues(assertCustomFieldValues(input?.customFields))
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
      const projectId = patch?.projectId === undefined || patch.projectId === current.project_id ? current.project_id : this.collections.requireActiveProjectId(patch.projectId)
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
        : this.collections.cleanCustomFieldValues({ ...parseCustomFields(current.custom_fields), ...assertCustomFieldValues(patch.customFields) })
      const currentChecklist = validateTaskChecklist(JSON.parse(current.checklist ?? '[]'))
      const parsedChecklist = patch?.checklist === undefined
        ? currentChecklist
        : mergeChecklistFired(validateTaskChecklist(patch.checklist), currentChecklist)
      const checklist = JSON.stringify(parsedChecklist)
      const nextRemindAt = nextUnfiredReminderAt(reminders, parsedChecklist)
      const source = patch?.source === undefined ? current.source ?? null : JSON.stringify(validateTaskSource(patch.source))
      this.database.prepare('UPDATE tasks SET title = ?, note = ?, project_id = ?, priority = ?, start_at = ?, due_at = ?, remind_at = ?, remind_fired_at = ?, next_remind_at = ?, recurrence = ?, recurrence_anchor_at = ?, updated_at = ?, custom_fields = ?, checklist = ?, source = ?, repeat_rule = ?, recurrence_index = ?, reminders = ? WHERE id = ?')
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
      this.database.prepare("UPDATE tasks SET status = 'done', completed_at = ?, updated_at = ? WHERE id = ? AND status = 'open'").run(now, now, id)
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
    return {
      ...totals,
      completed: rows.reduce((total, row) => total + row.completed, 0),
      days: days.map(day => ({ date: day.date, completed: rows.find(row => row.date === day.date)?.completed ?? 0 }))
    }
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
    const totalDone = (this.database.prepare("SELECT COUNT(*) AS count FROM tasks WHERE status = 'done'").get() as { count: number }).count
    if (!includeDone) {
      return { open: open.map(toTask), done: [], totalDone, matchedDone: 0, doneViewCounts, doneGroupCounts: {}, quarantinedAt: this.quarantinedAt }
    }
    const { where, params } = doneWhere(selection)
    const done = (this.database.prepare(`SELECT * FROM tasks WHERE ${where} ORDER BY completed_at DESC, rowid DESC LIMIT ?`).all(...params, limit) as TaskRow[]).map(toTask)
    const matchedDone = (this.database.prepare(`SELECT COUNT(*) AS count FROM tasks WHERE ${where}`).get(...params) as { count: number }).count
    return {
      open: open.map(toTask), done, totalDone, matchedDone, doneViewCounts,
      doneGroupCounts: countDoneGroups(this.database, where, params, options.doneGrouping, now, selection === 'nextWeek' ? 'nextWeek' : 'week'),
      quarantinedAt: this.quarantinedAt
    }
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
