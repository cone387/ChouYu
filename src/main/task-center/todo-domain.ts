import type { DashboardRange, TaskStatistics } from '../../shared/dashboard'
import type {
  TaskCreateInput,
  TaskGroup,
  TaskListOptions,
  TaskListResult,
  TaskProject,
  TaskRecord,
  TaskSelectField,
  TaskSelectFieldInput,
  TaskSelectFieldUpdateInput,
  TaskTrashEntry,
  TaskUISettings,
  TaskUpdateInput,
  TaskView,
  TaskViewInput
} from '../../shared/tasks'
import { bindOperations, type TaskDomain } from './contracts'

export interface TodoClaimedReminder {
  task: TaskRecord
  itemTitle?: string
  itemId?: string
  reminderAt?: number
}

export interface TodoBackupSnapshot {
  format: 'chouyu-tasks'
  version: 1
  schemaVersion: number
  createdAt: number
  settings: TaskUISettings
  tables: Record<'task_groups' | 'task_projects' | 'task_fields' | 'task_views' | 'tasks' | 'task_trash', Record<string, string | number | null>[]>
}

const operations = [
  'getTask', 'searchTasks', 'listTasks', 'todayCount', 'statistics', 'createTask', 'updateTask', 'setChecklistItemDone', 'completeTask', 'completeOverdue', 'deleteOverdue', 'reopenTask', 'deleteTask',
  'generateScheduledOccurrences', 'claimDueReminders',
  'exportBackup', 'validateBackup', 'restoreBackup', 'listTrash', 'restoreTrash', 'purgeTrash',
  'listProjects', 'listGroups', 'createGroup', 'renameGroup', 'deleteGroup', 'moveProject', 'createProject', 'renameProject',
  'favoriteProject', 'archiveProject', 'deleteProject', 'listViews', 'createView', 'updateView', 'deleteView',
  'listFields', 'createField', 'updateField', 'deleteField'
] as const

export type TodoCommands = {
  getTask(id: string): TaskRecord | null
  searchTasks(input?: { query?: string; status?: string; period?: string; projectId?: string; offset?: number }, now?: number): { items: TaskRecord[]; total: number; nextOffset: number | null }
  listTasks(options?: TaskListOptions): TaskListResult
  todayCount(now?: number): number
  statistics(range: DashboardRange, now?: number): TaskStatistics
  createTask(input: TaskCreateInput): TaskRecord
  updateTask(id: string, patch: TaskUpdateInput): TaskRecord
  setChecklistItemDone(id: string, itemId: string, done: boolean): TaskRecord
  completeTask(id: string): TaskRecord
  completeOverdue(seriesId: string, ids: string[]): void
  deleteOverdue(seriesId: string, ids: string[]): void
  reopenTask(id: string): TaskRecord
  deleteTask(id: string): void
  generateScheduledOccurrences(now?: number): number
  claimDueReminders(now: number, beforeCommit?: (entries: TodoClaimedReminder[]) => void): TodoClaimedReminder[]
  exportBackup(settings: TaskUISettings): TodoBackupSnapshot
  validateBackup(input: unknown): TodoBackupSnapshot
  restoreBackup(input: unknown): TaskUISettings
  listTrash(): TaskTrashEntry[]
  restoreTrash(id: string): void
  purgeTrash(id: string): void
  listProjects(): TaskProject[]
  listGroups(): TaskGroup[]
  createGroup(name: string): TaskGroup
  renameGroup(id: string, name: string): TaskGroup
  deleteGroup(id: string, deleteContents?: boolean): void
  moveProject(id: string, groupId: string | null): TaskProject
  createProject(name: string, groupId?: string | null): TaskProject
  renameProject(id: string, name: string): TaskProject
  favoriteProject(id: string, favorite: boolean): TaskProject
  archiveProject(id: string, archived: boolean): TaskProject
  deleteProject(id: string): void
  listViews(): TaskView[]
  createView(input: TaskViewInput): TaskView
  updateView(id: string, patch: Partial<TaskViewInput>): TaskView
  deleteView(id: string): void
  listFields(): TaskSelectField[]
  createField(input: TaskSelectFieldInput): TaskSelectField
  updateField(id: string, patch: TaskSelectFieldUpdateInput): TaskSelectField
  deleteField(id: string): void
}

export function createTodoDomain(store: TodoCommands): TaskDomain<'todo'> {
  const commands = bindOperations(store, operations)
  return {
    id: 'todo',
    operations,
    assertOwner: owner => { if (owner !== 'user') throw new Error('用户待办归属不匹配。') },
    commands: () => commands,
    list: (_owner, query) => store.listTasks(query as TaskListOptions | undefined),
    read: ref => store.getTask(ref.id)
  }
}
