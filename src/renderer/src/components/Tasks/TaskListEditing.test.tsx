// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import ConfirmProvider from '../common/ConfirmProvider'
import TasksView from './TasksView'
import { recommendedTaskPreferences, TASK_PREFERENCES_KEY } from './taskViewPreferences'

test('filtered list, field disclosure and child collection dialog preserve single-task editing', async () => {
  const fields = ['阶段', '渠道', '负责人'].map(name => ({ id: name, name, options: [{ id: 'v', name: '示例' }] }))
  const at = new Date().setHours(9, 30, 0, 0)
  const task = { id: 't', title: '排期', status: 'open', projectId: 'p', priority: 'medium', recurrence: 'none',
    dueAt: null, startAt: null, remindAt: at, reminders: [{ at, firedAt: null }], remindFiredAt: null,
    note: '', customFields: Object.fromEntries(fields.map(field => [field.id, 'v'])), createdAt: at, updatedAt: at }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  HTMLElement.prototype.getAnimations = () => []
  const createProject = vi.fn().mockRejectedValueOnce(new Error('保存失败')).mockResolvedValue({ id: 'new', groupId: 'empty', name: '新清单' })
  vi.stubGlobal('electronAPI', { tasks: {
    createProject, list: async () => ({ open: [task], done: [], matchedDone: 0 }), onChanged: () => () => {},
    groups: async () => [{ id: 'g', name: '日常', isDefault: true }, { id: 'empty', name: '空组' }],
    projects: async () => [{ id: 'p', groupId: 'g', name: '工作' }], fields: async () => fields, views: async () => []
  } })
  const selection = 'project:p'
  localStorage.clear()
  localStorage.setItem('chouyu:task-selection', selection)
  localStorage.setItem(TASK_PREFERENCES_KEY, JSON.stringify({ [selection]: { ...recommendedTaskPreferences(selection), mode: 'list' } }))
  const host = document.createElement('div')
  document.body.append(host)
  const root = createRoot(host)
  const click = async (selector: string) => act(async () => host.querySelector<HTMLElement>(selector)!.click())
  try {
    await act(async () => root.render(<ConfirmProvider><TasksView active /></ConfirmProvider>))
    const filter = '[aria-label="筛选优先级"] input'
    await click(filter)
    expect(host.querySelector('.tasks-empty h2')?.textContent).toBe('当前条件下没有匹配的任务')
    await click(filter)
    expect(host.querySelector('.tasks-card-schedule')?.textContent).toBe('设置截止时间')
    expect(host.querySelectorAll('.task-card-fields .tasks-chip')).toHaveLength(2)
    await click('.task-card-fields-toggle')
    expect(host.querySelectorAll('.task-card-fields .tasks-chip')).toHaveLength(3)
    expect(host.querySelector('.tasks-composer')).toBeNull()
    await click('.task-card-fields-toggle')
    expect(host.querySelectorAll('.task-card-fields .tasks-chip')).toHaveLength(2)
    await click('.tasks-item-title')
    expect(host.querySelector('[aria-label="设置任务提醒"]')?.textContent).toBe('今天 09:30')
    await click('[role="option"][data-value="empty"]')
    await click('.tasks-composer-new-project button')
    expect(host.querySelector('.tasks-collection-dialog h2')?.textContent).toBe('新建清单')
    await act(async () => host.querySelector('.tasks-collection-dialog input')!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    expect(host.querySelector<HTMLInputElement>('[aria-label="任务标题"]')?.value).toBe('排期')
    expect(host.querySelector('[role="combobox"][aria-label="任务分组"]')?.getAttribute('data-value')).toBe('empty')
    await click('.tasks-composer-new-project button')
    const name = host.querySelector<HTMLInputElement>('.tasks-collection-dialog input')!
    await act(async () => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(name, '新清单')
      name.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await click('.tasks-collection-dialog button[type=submit]')
    expect(host.querySelector('.tasks-collection-dialog [role=alert]')?.textContent).toContain('保存失败')
    expect(name.value).toBe('新清单')
    await click('.tasks-collection-dialog button[type=submit]')
    expect(createProject).toHaveBeenLastCalledWith('新清单', 'empty')
    expect(host.querySelector('[role="combobox"][aria-label="任务清单"]')?.getAttribute('data-value')).toBe('new')
  } finally {
    await act(async () => root.unmount())
    host.remove()
    localStorage.clear()
    vi.unstubAllGlobals()
  }
})
