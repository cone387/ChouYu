// @vitest-environment jsdom
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { act } from 'react'
import PendingRemindersButton, { foldRepeatedReminders } from './PendingRemindersButton'
import type { ReminderView } from '../../../../shared/reminder-followups'
import type { Message } from '../../shared/types'

let container: HTMLDivElement
let root: Root

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
  if (typeof HTMLDialogElement !== 'undefined') {
    HTMLDialogElement.prototype.showModal = function showModal() { this.setAttribute('open', '') }
    HTMLDialogElement.prototype.close = function close() { this.removeAttribute('open') }
  }
})

afterEach(() => {
  act(() => { root.unmount() })
  container.remove()
  document.querySelectorAll('dialog').forEach(node => node.remove())
})

const pendingA: ReminderView = {
  id: 'rem-a', owner: 'chouyu', sessionId: 's1', messageId: 'm1', label: '早上好，开始今天的工作吧',
  source: { kind: 'message' }, acknowledgement: 'received', status: 'pending',
  intervalMinutes: 30, nextAt: 4000, createdAt: 1000, revision: 1, read: false
}
const pendingB: ReminderView = {
  id: 'rem-b', owner: 'chouyu', sessionId: 's1', messageId: 'm2', label: '喝水休息一下',
  source: { kind: 'message' }, acknowledgement: 'done', status: 'pending',
  intervalMinutes: 30, nextAt: 5000, createdAt: 2000, revision: 1, read: true
}
const processedC: ReminderView = {
  id: 'rem-c', owner: 'chouyu', sessionId: 's1', messageId: 'm3', label: '已处理旧提醒',
  source: { kind: 'message' }, acknowledgement: 'received', status: 'processed',
  intervalMinutes: 30, nextAt: 6000, createdAt: 500, revision: 2, read: true, reason: '已明确接收'
}
const messages: Message[] = [
  { id: 'm1', role: 'assistant', content: '早上好', timestamp: 1000, assistantKind: 'greeting', reminderIds: ['rem-a'] },
  { id: 'm2', role: 'assistant', content: '喝水休息一下', timestamp: 2000, assistantKind: 'rest', reminderIds: ['rem-b'] },
  { id: 'm3', role: 'assistant', content: '旧提醒', timestamp: 500, assistantKind: 'notification', reminderIds: ['rem-c'] }
]

it('hides the button when there are no pending reminders', () => {
  act(() => {
    root.render(<PendingRemindersButton sessionId="s1" items={[processedC]} messages={messages} active onUpdated={() => {}} onRetry={() => {}} />)
  })
  expect(container.querySelector('[data-pending-reminders]')).toBeNull()
})

it('shows pending count and lists only pending items with single-item actions and no batch controls', () => {
  const onRetry = vi.fn()
  act(() => {
    root.render(<PendingRemindersButton sessionId="s1" items={[pendingA, pendingB, processedC]} messages={messages} active onUpdated={() => {}} onRetry={onRetry} />)
  })
  const trigger = container.querySelector<HTMLButtonElement>('[data-pending-reminders="s1"]')
  expect(trigger).not.toBeNull()
  expect(trigger?.textContent).toContain('待处理提醒')
  expect(trigger?.textContent).toContain('2')

  act(() => { trigger!.click() })
  expect(onRetry).toHaveBeenCalledTimes(1)

  const dialog = document.body.querySelector<HTMLDialogElement>('dialog.pending-reminders-dialog')
  expect(dialog?.hasAttribute('open')).toBe(true)
  expect(dialog?.hasAttribute('data-interactive')).toBe(true)
  expect(dialog?.hasAttribute('data-interactive-bounds')).toBe(true)
  expect(dialog?.textContent).toContain('早上好，开始今天的工作吧')
  expect(dialog?.textContent).toContain('喝水休息一下')
  expect(dialog?.textContent).not.toContain('已处理旧提醒')
  expect(dialog?.textContent).not.toContain('全部已读')
  expect(dialog?.textContent).not.toContain('全部知道了')
  expect(dialog?.textContent).not.toContain('批量')

  // Closing restores focus to the trigger button.
  const closeBtn = dialog?.querySelector<HTMLButtonElement>('[aria-label="关闭待处理提醒"]')
  act(() => { closeBtn!.click() })
  expect(dialog?.hasAttribute('open')).toBe(false)
  expect(document.activeElement).toBe(trigger)
})

it('closes the dialog when navigating to a source message', () => {
  act(() => {
    root.render(<PendingRemindersButton sessionId="s1" items={[pendingA]} messages={messages} active onUpdated={() => {}} onRetry={() => {}} />)
  })
  act(() => { container.querySelector<HTMLButtonElement>('[data-pending-reminders]')!.click() })
  const dialog = document.body.querySelector<HTMLDialogElement>('dialog.pending-reminders-dialog')
  expect(dialog?.hasAttribute('open')).toBe(true)

  act(() => { window.dispatchEvent(new Event('chouyu:contact-navigation-opened')) })
  expect(dialog?.hasAttribute('open')).toBe(false)
})

it('folds repeated todo reminders into one card with an expandable ×N badge', () => {
  const planDay1: ReminderView = {
    id: 'plan-1', owner: 'chouyu', sessionId: 's1', messageId: 'mp1', label: '早间规划：确定今天最重要的事',
    source: { kind: 'todo', ref: { taskId: 'task-1', reminderAt: 1000 } }, acknowledgement: 'task', status: 'pending',
    intervalMinutes: 30, nextAt: 4000, createdAt: 1000, revision: 1, read: false
  }
  const planDay2: ReminderView = {
    id: 'plan-2', owner: 'chouyu', sessionId: 's1', messageId: 'mp2', label: '早间规划：确定今天最重要的事',
    source: { kind: 'todo', ref: { taskId: 'task-2', reminderAt: 2000 } }, acknowledgement: 'task', status: 'pending',
    intervalMinutes: 30, nextAt: 5000, createdAt: 2000, revision: 1, read: false
  }
  const planDay3: ReminderView = {
    id: 'plan-3', owner: 'chouyu', sessionId: 's1', messageId: 'mp3', label: '早间规划：确定今天最重要的事',
    source: { kind: 'todo', ref: { taskId: 'task-3', reminderAt: 3000 } }, acknowledgement: 'task', status: 'pending',
    intervalMinutes: 30, nextAt: 6000, createdAt: 3000, revision: 1, read: false
  }

  const folded = foldRepeatedReminders([planDay1, planDay2, planDay3, pendingA])
  expect(folded).toHaveLength(2)
  expect(folded[0].primary.id).toBe('plan-3')
  expect(folded[0].members.map(m => m.id)).toEqual(['plan-3', 'plan-2', 'plan-1'])
  expect(folded[0].pendingCount).toBe(3)

  act(() => {
    root.render(<PendingRemindersButton sessionId="s1" items={[planDay1, planDay2, planDay3, pendingA]} messages={messages} active onUpdated={() => {}} onRetry={() => {}} />)
  })
  act(() => { container.querySelector<HTMLButtonElement>('[data-pending-reminders]')!.click() })
  const dialog = document.body.querySelector<HTMLDialogElement>('dialog.pending-reminders-dialog')!
  // Header badge shows total pending count (4), while the 3 repeated todos fold into one ×3 card.
  expect(dialog.querySelectorAll('.pending-reminder-group')).toHaveLength(2)
  const repeatBtn = dialog.querySelector<HTMLButtonElement>('.pending-reminder-repeat-count')
  expect(repeatBtn?.textContent).toBe('×3')
  expect(dialog.querySelector('.pending-reminder-group-details')).toBeNull()

  // Clicking ×3 expands all 3 occurrences with individual actions and a scoped one-click action.
  act(() => { repeatBtn!.click() })
  expect(dialog.querySelectorAll('.pending-reminder-occurrence')).toHaveLength(3)
  const handleAllBtn = dialog.querySelector<HTMLButtonElement>('.pending-reminder-group-handle-all')
  expect(handleAllBtn?.textContent).toBe('完成全部 3 期')
  act(() => { repeatBtn!.click() })
  expect(dialog.querySelector('.pending-reminder-group-details')).toBeNull()
})

it('handles all pending occurrences in an expanded ×N group with one click without touching other reminders', async () => {
  const planDay1: ReminderView = {
    id: 'plan-1', owner: 'chouyu', sessionId: 's1', messageId: 'mp1', label: '早间规划：确定今天最重要的事',
    source: { kind: 'todo', ref: { taskId: 'task-1', reminderAt: 1000 } }, acknowledgement: 'task', status: 'pending',
    intervalMinutes: 30, nextAt: 4000, createdAt: 1000, revision: 1, read: false
  }
  const planDay2: ReminderView = {
    id: 'plan-2', owner: 'chouyu', sessionId: 's1', messageId: 'mp2', label: '早间规划：确定今天最重要的事',
    source: { kind: 'todo', ref: { taskId: 'task-2', reminderAt: 2000 } }, acknowledgement: 'task', status: 'pending',
    intervalMinutes: 30, nextAt: 5000, createdAt: 2000, revision: 2, read: false
  }
  const actMock = vi.fn(async (id: string, revision: number) => ({
    ...(id === 'plan-1' ? planDay1 : planDay2),
    revision: revision + 1,
    status: 'processed' as const
  }))
  const prevApi = (window as unknown as { electronAPI?: unknown }).electronAPI
  ;(window as unknown as { electronAPI: unknown }).electronAPI = { reminders: { act: actMock } }
  const onUpdated = vi.fn()
  try {
    act(() => {
      root.render(<PendingRemindersButton sessionId="s1" items={[planDay1, planDay2, pendingA]} messages={messages} active onUpdated={onUpdated} onRetry={() => {}} />)
    })
    act(() => { container.querySelector<HTMLButtonElement>('[data-pending-reminders]')!.click() })
    const dialog = document.body.querySelector<HTMLDialogElement>('dialog.pending-reminders-dialog')!
    act(() => { dialog.querySelector<HTMLButtonElement>('.pending-reminder-repeat-count')!.click() })
    await act(async () => {
      dialog.querySelector<HTMLButtonElement>('.pending-reminder-group-handle-all')!.click()
    })
    expect(actMock).toHaveBeenCalledTimes(2)
    expect(actMock).toHaveBeenNthCalledWith(1, 'plan-2', 2, 'complete')
    expect(actMock).toHaveBeenNthCalledWith(2, 'plan-1', 1, 'complete')
    expect(onUpdated).toHaveBeenCalledTimes(2)
  } finally {
    ;(window as unknown as { electronAPI?: unknown }).electronAPI = prevApi
  }
})
