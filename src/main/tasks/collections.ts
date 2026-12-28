import type Database from 'better-sqlite3'
import { randomUUID } from 'node:crypto'
import type {
  TaskFieldOption,
  TaskGroup,
  TaskProject,
  TaskSelectField,
  TaskSelectFieldInput,
  TaskSelectFieldUpdateInput,
  TaskView,
  TaskViewInput
} from '../../shared/tasks'
import { captureDeleted } from './recovery'
import {
  assertDueRange,
  assertFieldName,
  assertIdList,
  assertOptionNames,
  assertPriorityList,
  assertProjectName,
  assertViewGroupId,
  assertViewName,
  parseCustomFields,
  parseFieldOptions,
  toField,
  toProject,
  toView,
  type FieldRow,
  type ProjectRow,
  type ViewRow
} from './schema'

/** Encapsulates SQL CRUD for task groups, projects, custom views, and custom select fields. */
export class TaskCollections {
  constructor(private readonly database: Database.Database) {}

  listProjects(): TaskProject[] {
    const rows = this.database.prepare('SELECT * FROM task_projects ORDER BY created_at').all() as ProjectRow[]
    return rows.map(toProject)
  }

  listGroups(): TaskGroup[] {
    return (this.database.prepare('SELECT id, name, is_default FROM task_groups ORDER BY is_default DESC, rowid').all() as { id: string; name: string; is_default: number }[])
      .map(row => ({ id: row.id, name: row.name, ...(row.is_default ? { isDefault: true } : {}) }))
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
    if (id !== null && (typeof id !== 'string' || !this.database.prepare('SELECT id FROM task_groups WHERE id = ?').get(id))) {
      throw new Error('分组不存在。')
    }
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

  requireProject(id: string): TaskProject {
    const row = this.database.prepare('SELECT * FROM task_projects WHERE id = ?').get(id) as ProjectRow | undefined
    if (!row) throw new Error('项目不存在。')
    return toProject(row)
  }

  requireActiveProjectId(projectId: unknown): string | null {
    if (projectId === undefined || projectId === null) {
      return (this.database.prepare('SELECT id FROM task_projects WHERE is_default = 1').get() as { id: string }).id
    }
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
    this.database.prepare('INSERT INTO task_views (id, name, project_ids, priorities, due_range, created_at, updated_at, group_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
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
      if (!item || typeof item !== 'object' || typeof (item as { name?: unknown }).name !== 'string') throw new Error('选项无效。')
      const candidate = item as { id?: unknown; name: string }
      const name = candidate.name.trim()
      if (!name || names.has(name)) throw new Error('选项名称不能为空或重复。')
      if (candidate.id !== undefined && (typeof candidate.id !== 'string' || !existing.some(option => option.id === candidate.id))) {
        throw new Error('选项不存在。')
      }
      const id = candidate.id ?? randomUUID()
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

  /** 移除任务 custom_fields 中指向 fieldId 的值（keep 为空即全部移除）。 */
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

  /** 过滤空值与字段/选项不存在的引用，顺带清理失效数据。 */
  cleanCustomFieldValues(values: Record<string, string | null>): Record<string, string> {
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
}
