// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import type { TaskRecord } from '../../../../shared/tasks'
import ConfirmProvider from '../common/ConfirmProvider'
import TasksView from './TasksView'
import { recommendedTaskPreferences, TASK_PREFERENCES_KEY } from './taskViewPreferences'

function occurrence(offset: number): TaskRecord {
  const due = new Date()
  due.setDate(due.getDate() + offset)
  return { id: String(offset), title: '拉伸', recurrence: 'daily', recurrenceSeriesId: 'series',
    status: 'open', dueAt: due.getTime(), recurrenceAnchorAt: null, priority: 'medium',
    remindAt: null, remindFiredAt: null, note: '保持十秒', customFields: {}, projectId: 'p',
    createdAt: 0, updatedAt: 0, completedAt: null }
}

test.each([
  ['today', 'list'], ['week', 'board'], ['overdue', 'grouped'], ['all', 'list'],
  ['project:p', 'board'], ['view:v', 'grouped'], ['done', 'list'],
])('%s in %s mode uses the original task card and counts overdue occurrences across date groups', async (selection, layout) => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} disconnect() {} })
  HTMLElement.prototype.getAnimations = () => []
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  let open = [-20, -10, -1, 0].map(occurrence)
  const done = { ...occurrence(-30), status: 'done', completedAt: Date.now() }
  const complete = vi.fn(async (id: string) => { open = open.filter(task => task.id !== id) })
  vi.stubGlobal('electronAPI', { tasks: {
    list: async () => ({ open, done: [done], matchedDone: 1 }), complete,
    onChanged: () => () => {}, groups: async () => [{ id: 'g', name: '生活' }],
    projects: async () => [{ id: 'p', groupId: 'g', name: '日常' }], fields: async () => [],
    views: async () => [{ id: 'v', name: '习惯', projectIds: ['p'], priorities: [], dueRange: 'any' }]
  } })
  localStorage.clear()
  localStorage.setItem('chouyu:task-selection', selection)
  localStorage.setItem(TASK_PREFERENCES_KEY, JSON.stringify({ [selection]: {
    ...recommendedTaskPreferences(selection), mode: layout === 'board' ? 'board' : 'list',
    listGrouped: layout === 'grouped', groupMode: 'overdue', statusFilter: 'open'
  } }))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  try {
    await act(async () => root.render(<ConfirmProvider><TasksView active /></ConfirmProvider>))
    const badge = host.querySelector<HTMLButtonElement>('.tasks-overdue-count')
    expect(badge?.textContent).toBe('×3')
    expect(badge!.previousElementSibling?.classList.contains('task-card-due')).toBe(true)
    const card = badge!.closest(layout === 'board' ? '.tasks-board-card' : '.tasks-item')!
    expect(card.getAttribute('data-task-id')).toBe(selection === 'done' ? '-30' : selection === 'overdue' ? '-1' : '0')
    expect(card.querySelector('.tasks-complete')).toBeTruthy()
    expect(card.querySelector('.task-card-due')).toBeTruthy()
    expect(card.querySelector('.tasks-item-menu')).toBeTruthy()
    expect(card.textContent).toContain('保持十秒')
    expect(host.querySelectorAll('[data-task-id]')).toHaveLength(1)
    await act(async () => badge!.click())
    expect(host.querySelectorAll('dialog[open] .tasks-series-details li')).toHaveLength(3)
    expect(host.querySelector('.tasks-series-summary')?.textContent).toContain('3 期未完成')
    expect(host.querySelectorAll('.tasks-series-details time[datetime]')).toHaveLength(3)
    expect(host.querySelectorAll('.tasks-series-details .tasks-occurrence-edit')).toHaveLength(3)
    expect(host.querySelectorAll('.tasks-series-details .tasks-occurrence-delete')).toHaveLength(3)
    expect(host.querySelector('.tasks-series-delete-all')).toBeTruthy()
    expect(host.querySelector('[data-view-selection="done"] .tasks-count')?.textContent).toBe('1')
    await act(async () => host.querySelector<HTMLButtonElement>('dialog .tasks-complete')!.click())
    expect(complete).toHaveBeenLastCalledWith('-1')
    expect(host.querySelector('.tasks-overdue-count')?.textContent).toBe('×2')
    await act(async () => host.querySelector<HTMLButtonElement>('dialog .tasks-complete')!.click())
    expect(host.querySelector('.tasks-overdue-count')).toBeNull()
    expect(host.querySelector('dialog[open]')).toBeNull()
  } finally {
    await act(async () => root.unmount())
    host.remove()
    vi.unstubAllGlobals()
  }
})
