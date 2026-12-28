import { app, BrowserWindow, dialog, ipcMain, Notification } from 'electron'
import { join } from 'node:path'
import { promises as fs } from 'node:fs'
import { randomUUID } from 'node:crypto'
import type { TaskUISettings } from '../../shared/tasks'
import type { TaskBackup } from './backup'
import { openTasksStore, type TasksStore } from './store'
import { startTaskScheduler } from './scheduler'
import { registerTool, getRegisteredTool } from '../tools/registry'
import { getSession } from '../database'
import { deliverMessage } from '../messaging'
import type { TaskReminderRef } from '../../shared/reminders'
import { createTaskTool } from './task-tool'
import { createTaskAssistantTools } from './assistant-tools'
import { taskCenter } from '../task-center/service'
import { createTodoDomain, type TodoCommands } from '../task-center/todo-domain'
import { resolveTodoReminder, finishTodoReminder } from '../reminders/source-state'
import { reminderSourcesChanged } from '../reminders/source-versions'

let database: TasksStore | undefined
let store: TodoCommands | undefined
let disposeDomain: (() => void) | undefined
let scheduler: { stop(): void } | undefined
let shuttingDown = false
let storeRebuilt = false
let pendingBacklog = 0
let readyDelivered = false
const pendingBackups = new Map<number, { token: string; backup: TaskBackup; expiresAt: number }>()

async function writeBackup(path: string, backup: TaskBackup): Promise<void> {
  const temporary = `${path}.${randomUUID()}.tmp`
  try {
    await fs.writeFile(temporary, JSON.stringify(backup), { encoding: 'utf8', flag: 'wx' })
    await fs.rename(temporary, path)
  } finally { await fs.unlink(temporary).catch(() => {}) }
}

const broadcast = (channel: string, payload?: unknown): void => {
  if (channel === 'tasks:changed') reminderSourcesChanged('@todo')
  if (shuttingDown) return
  for (const window of BrowserWindow.getAllWindows()) {
    if (!window.isDestroyed()) window.webContents.send(channel, payload)
  }
}

export interface TasksModuleOptions {
  notificationsEnabled(): boolean
  openTasksWorkspace(taskId?: string): void
}

export function initializeTasks(options: TasksModuleOptions): void {
  if (store) return
  shuttingDown = false
  database = openTasksStore(join(app.getPath('userData'), 'tasks.db'))
  const registration = taskCenter.register(createTodoDomain(database))
  store = registration.bind('user')
  disposeDomain = registration.dispose
  if (!getRegisteredTool('create_task')) registerTool(createTaskTool(input => {
    if (!store) throw new Error('任务系统尚未就绪。')
    const task = store.createTask(input)
    broadcast('tasks:changed')
    return task
  }, getSession))
  for (const tool of createTaskAssistantTools(() => {
    if (!store) throw new Error('任务系统尚未就绪。')
    return store
  }, () => broadcast('tasks:changed'))) {
    if (!getRegisteredTool(tool.name)) registerTool(tool)
  }
  if (database.quarantinedAt) storeRebuilt = true
  scheduler = startTaskScheduler(
    now => {
      if (store!.generateScheduledOccurrences(now)) broadcast('tasks:changed')
      return store!.claimDueReminders(now, entries => {
        if (!entries.length) return
        const identified = entries.map(entry => ({ entry, id: JSON.stringify([entry.task.id, entry.itemId ?? '', entry.reminderAt, entry.task.updatedAt]) }))
        for (const { entry, id } of identified) {
          deliverMessage({ kind: 'assistant', content: `任务提醒：${entry.itemTitle ? `${entry.task.title} · ${entry.itemTitle}` : entry.task.title}`, messageKind: 'task',
            receiptIds: [id], taskReminder: { taskId: entry.task.id, checklistId: entry.itemId, reminderAt: entry.reminderAt! }
          })
        }
        // Every receipt, including a pending in-memory duplicate, is persisted before SQL commits.
      })
    },
    {
      onBacklog: count => {
        if (readyDelivered) broadcast('tasks:reminder', { backlog: count })
        else pendingBacklog += count
      },
      onReminder: task => {
        if (options.notificationsEnabled() && Notification.isSupported()) {
          try {
            const notification = new Notification({ title: '任务提醒', body: task.title })
            notification.on('click', () => options.openTasksWorkspace(task.id))
            notification.show()
          } catch { /* 显示失败不阻塞消息中心留档 */ }
        }
        broadcast('tasks:reminder', { task })
      }
    }
  )
  const notifyChange = <T>(change: () => T): T => {
    const result = change()
    broadcast('tasks:changed')
    return result
  }
  ipcMain.handle('tasks:list', (_event, options) => store!.listTasks(options ?? {}))
  ipcMain.handle('tasks:todayCount', () => store!.todayCount())
  ipcMain.handle('tasks:statistics', (_event, range) => store!.statistics(range))
  ipcMain.handle('tasks:trash', () => store!.listTrash())
  ipcMain.handle('tasks:restoreTrash', (_event, id: string) => notifyChange(() => store!.restoreTrash(id)))
  ipcMain.handle('tasks:purgeTrash', (_event, id: string) => notifyChange(() => store!.purgeTrash(id)))
  ipcMain.handle('tasks:exportBackup', async (event, settings: TaskUISettings) => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner) throw new Error('任务窗口不可用。')
    const target = await dialog.showSaveDialog(owner, { title: '备份任务与视图配置', defaultPath: `丑鱼任务备份-${new Date().toISOString().slice(0, 10)}.json`, filters: [{ name: '任务备份', extensions: ['json'] }] })
    if (target.canceled || !target.filePath) return false
    await writeBackup(target.filePath, store!.exportBackup(settings))
    return true
  })
  ipcMain.handle('tasks:selectBackup', async event => {
    const owner = BrowserWindow.fromWebContents(event.sender)
    if (!owner) throw new Error('任务窗口不可用。')
    pendingBackups.delete(event.sender.id)
    const target = await dialog.showOpenDialog(owner, { title: '选择任务备份', properties: ['openFile'], filters: [{ name: '任务备份', extensions: ['json'] }] })
    if (target.canceled || !target.filePaths[0]) return null
    const path = target.filePaths[0]
    if ((await fs.stat(path)).size > 100 * 1024 * 1024) throw new Error('备份超过 100 MB，请使用较小的备份。')
    const backup = store!.validateBackup(JSON.parse(await fs.readFile(path, 'utf8')))
    const token = randomUUID()
    pendingBackups.set(event.sender.id, { token, backup, expiresAt: Date.now() + 10 * 60_000 })
    return { token, createdAt: backup.createdAt, taskCount: backup.tables.tasks.length, projectCount: backup.tables.task_projects.length, trashCount: backup.tables.task_trash.length }
  })
  ipcMain.handle('tasks:restoreBackup', async (event, token: string, settings: TaskUISettings) => {
    const pending = pendingBackups.get(event.sender.id)
    if (!pending || pending.token !== token || pending.expiresAt < Date.now()) throw new Error('备份预览已过期，请重新选择文件。')
    const directory = join(app.getPath('userData'), 'task-backups')
    await fs.mkdir(directory, { recursive: true })
    const safetyBackupPath = join(directory, `before-restore-${Date.now()}-${randomUUID()}.json`)
    const before = store!.exportBackup(settings)
    await writeBackup(safetyBackupPath, before)
    if (JSON.stringify(store!.exportBackup(settings).tables) !== JSON.stringify(before.tables)) throw new Error('保存安全备份期间任务数据发生变化，请重新执行恢复。当前任务数据未被替换。')
    const restored = notifyChange(() => store!.restoreBackup(pending.backup))
    pendingBackups.delete(event.sender.id)
    return { settings: restored, safetyBackupPath }
  })
  ipcMain.handle('tasks:create', (_event, input) => notifyChange(() => store!.createTask(input ?? {})))
  ipcMain.handle('tasks:get', (_event, id: string) => store!.getTask(id))
  ipcMain.handle('tasks:update', (_event, id: string, patch) => notifyChange(() => store!.updateTask(id, patch ?? {})))
  ipcMain.handle('tasks:setChecklistItemDone', (_event, id: string, itemId: string, done: boolean) => notifyChange(() => store!.setChecklistItemDone(id, itemId, done)))
  ipcMain.handle('tasks:completeOverdue', (_event, seriesId, ids) => notifyChange(() => store!.completeOverdue(seriesId, ids)))
  ipcMain.handle('tasks:deleteOverdue', (_event, seriesId, ids) => notifyChange(() => store!.deleteOverdue(seriesId, ids)))
  ipcMain.handle('tasks:complete', (_event, id: string) => notifyChange(() => store!.completeTask(id)))
  ipcMain.handle('tasks:reopen', (_event, id: string) => notifyChange(() => store!.reopenTask(id)))
  ipcMain.handle('tasks:delete', (_event, id: string) => notifyChange(() => store!.deleteTask(id)))
  ipcMain.handle('tasks:projects', () => store!.listProjects())
  ipcMain.handle('tasks:groups', () => store!.listGroups())
  ipcMain.handle('tasks:createGroup', (_event, name: string) => notifyChange(() => store!.createGroup(name)))
  ipcMain.handle('tasks:renameGroup', (_event, id: string, name: string) => notifyChange(() => store!.renameGroup(id, name)))
  ipcMain.handle('tasks:deleteGroup', (_event, id: string, deleteContents?: boolean) => notifyChange(() => store!.deleteGroup(id, deleteContents)))
  ipcMain.handle('tasks:moveProject', (_event, id: string, groupId: string | null) => notifyChange(() => store!.moveProject(id, groupId)))
  ipcMain.handle('tasks:createProject', (_event, name: string, groupId?: string | null) => notifyChange(() => store!.createProject(name, groupId)))
  ipcMain.handle('tasks:renameProject', (_event, id: string, name: string) => notifyChange(() => store!.renameProject(id, name)))
  ipcMain.handle('tasks:favoriteProject', (_event, id: string, favorite: boolean) => notifyChange(() => store!.favoriteProject(id, favorite)))
  ipcMain.handle('tasks:archiveProject', (_event, id: string, archived: boolean) => notifyChange(() => store!.archiveProject(id, archived)))
  ipcMain.handle('tasks:deleteProject', (_event, id: string) => notifyChange(() => store!.deleteProject(id)))
  ipcMain.handle('tasks:views', () => store!.listViews())
  ipcMain.handle('tasks:createView', (_event, input) => notifyChange(() => store!.createView(input ?? {})))
  ipcMain.handle('tasks:updateView', (_event, id: string, patch) => notifyChange(() => store!.updateView(id, patch ?? {})))
  ipcMain.handle('tasks:deleteView', (_event, id: string) => notifyChange(() => store!.deleteView(id)))
  ipcMain.handle('tasks:fields', () => store!.listFields())
  ipcMain.handle('tasks:createField', (_event, input) => notifyChange(() => store!.createField(input ?? {})))
  ipcMain.handle('tasks:updateField', (_event, id: string, patch) => notifyChange(() => store!.updateField(id, patch ?? {})))
  ipcMain.handle('tasks:deleteField', (_event, id: string) => notifyChange(() => store!.deleteField(id)))

  ipcMain.on('tasks:ready', () => {
    if (readyDelivered) return
    readyDelivered = true
    if (storeRebuilt) broadcast('tasks:store-rebuilt')
    if (pendingBacklog > 0) broadcast('tasks:reminder', { backlog: pendingBacklog })
  })
}

/** Stop autonomous writes before draining tools; keep their task domain alive until they settle. */
export function stopTaskScheduling(): void {
  scheduler?.stop()
  scheduler = undefined
}

export function closeTasks(): void {
  shuttingDown = true
  ipcMain.removeHandler('tasks:setChecklistItemDone')
  ipcMain.removeHandler('tasks:statistics')
  pendingBackups.clear()
  for (const channel of ['tasks:get', 'tasks:trash', 'tasks:restoreTrash', 'tasks:purgeTrash', 'tasks:exportBackup', 'tasks:selectBackup', 'tasks:restoreBackup']) ipcMain.removeHandler(channel)
  for (const channel of ['tasks:groups', 'tasks:createGroup', 'tasks:renameGroup', 'tasks:deleteGroup', 'tasks:moveProject', 'tasks:list', 'tasks:todayCount', 'tasks:create', 'tasks:update', 'tasks:complete', 'tasks:completeOverdue', 'tasks:deleteOverdue', 'tasks:reopen', 'tasks:delete', 'tasks:projects', 'tasks:createProject', 'tasks:renameProject', 'tasks:archiveProject', 'tasks:favoriteProject', 'tasks:deleteProject', 'tasks:views', 'tasks:createView', 'tasks:updateView', 'tasks:deleteView', 'tasks:fields', 'tasks:createField', 'tasks:updateField', 'tasks:deleteField']) ipcMain.removeHandler(channel)
  ipcMain.removeAllListeners('tasks:ready')
  storeRebuilt = false
  pendingBacklog = 0
  readyDelivered = false
  stopTaskScheduling()
  disposeDomain?.(); disposeDomain = undefined
  try { database?.close() } catch { /* 退出路径上尽力关闭 */ }
  database = undefined
  store = undefined
}

/** Revalidate against live task state before postponing or re-delivering a reminder. */
export function resolveTaskReminder(ref: TaskReminderRef): string | null {
  if (!store) throw new Error('任务系统尚未就绪。')
  const task = store.getTask(ref.taskId)
  if (!task || task.status !== 'open') return null
  if (task.projectId && store.listProjects().some(p => p.id === task.projectId && p.archivedAt)) return null
  if (ref.checklistId) {
    const item = task.checklist?.find(i => i.id === ref.checklistId)
    return item && !item.done && item.reminders?.some(r => r.at === ref.reminderAt) ? `${task.title} · ${item.title}` : null
  }
  return task.reminders?.some(r => r.at === ref.reminderAt) ? task.title : null
}

export function taskReminderState(ref: TaskReminderRef) {
  if (!store) throw new Error('任务系统尚未就绪。')
  return resolveTodoReminder(store, ref)
}
export async function finishTaskReminder(ref: TaskReminderRef): Promise<void> {
  if (!store) throw new Error('任务系统尚未就绪。')
  finishTodoReminder(store, ref); broadcast('tasks:changed')
}

export interface TasksBriefingSnapshot {
  available: boolean
  reason?: string
  openTotal?: number
  todayDueCount?: number
  overdueCount?: number
  highlights?: Array<{ title: string; priority: string; overdue: boolean; dueAt: number | null }>
}

/** Strictly read-only user todo summary for ChouYu briefings. */
export function readTasksBriefingSnapshot(now = Date.now()): TasksBriefingSnapshot {
  if (!store) return { available: false, reason: '用户待办尚未就绪。' }
  try {
    const startOfToday = new Date(now)
    startOfToday.setHours(0, 0, 0, 0)
    const endOfToday = new Date(now)
    endOfToday.setHours(23, 59, 59, 999)
    const open = store.listTasks({ includeDone: false }).open
    const overdue = open.filter(task => task.dueAt !== null && task.dueAt < startOfToday.getTime())
    const dueToday = open.filter(task => task.dueAt !== null && task.dueAt >= startOfToday.getTime() && task.dueAt <= endOfToday.getTime())
    const priorityRank = (p: string) => p === 'high' ? 3 : p === 'medium' ? 2 : 1
    const prioritized = [...overdue, ...dueToday]
      .sort((a, b) => Number(a.dueAt! < startOfToday.getTime()) !== Number(b.dueAt! < startOfToday.getTime())
        ? Number(b.dueAt! < startOfToday.getTime()) - Number(a.dueAt! < startOfToday.getTime())
        : priorityRank(b.priority) - priorityRank(a.priority) || (a.dueAt ?? 0) - (b.dueAt ?? 0))
      .slice(0, 5)
      .map(task => ({
        title: task.title.slice(0, 80),
        priority: task.priority,
        overdue: task.dueAt !== null && task.dueAt < startOfToday.getTime(),
        dueAt: task.dueAt
      }))
    return {
      available: true,
      openTotal: open.length,
      todayDueCount: dueToday.length,
      overdueCount: overdue.length,
      highlights: prioritized
    }
  } catch (error) {
    return { available: false, reason: error instanceof Error ? error.message : '用户待办暂时无法读取。' }
  }
}
