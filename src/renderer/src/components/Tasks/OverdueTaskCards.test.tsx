// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import type { TaskRecord } from '../../../../shared/tasks'
import OverdueTaskCards from './OverdueTaskCards'

test('shows today independently and updates the open detail after completing individual occurrences', async () => {
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  HTMLDialogElement.prototype.showModal = function () { this.open = true }
  const occurrence = (offset: number): TaskRecord => {
    const due = new Date()
    due.setDate(due.getDate() + offset)
    return { id: String(offset), title: '拉伸', recurrence: 'daily', recurrenceSeriesId: 'series',
      status: 'open', dueAt: due.getTime(), recurrenceAnchorAt: null, priority: 'medium',
      remindAt: null, remindFiredAt: null, note: '', customFields: {}, projectId: null,
      createdAt: 0, updatedAt: 0, completedAt: null }
  }
  let tasks = [-3, -2, -1, 0].map(occurrence)
  const host = document.createElement('ul')
  document.body.append(host)
  const root = createRoot(host)
  const complete = vi.fn((id: string) => { tasks = tasks.filter(task => task.id !== id); render() })
  const render = () => root.render(<OverdueTaskCards tasks={tasks} onEdit={vi.fn()} onComplete={complete}
    error="" busy={false} renderTask={task => <li key={task.id} data-single={task.id}>{task.title}</li>} />)
  try {
    await act(render)
    expect(host.querySelector('[data-single="0"]')).toBeTruthy()
    expect(host.textContent).toContain('逾期 ×3')
    await act(() => host.querySelector<HTMLButtonElement>('[aria-haspopup="dialog"]')!.click())
    expect(host.querySelectorAll('dialog li')).toHaveLength(3)
    await act(() => host.querySelector<HTMLButtonElement>('dialog .tasks-complete')!.click())
    expect(complete).toHaveBeenLastCalledWith('-1')
    expect(host.textContent).toContain('逾期 ×2')
    expect(host.querySelectorAll('dialog li')).toHaveLength(2)
    await act(() => host.querySelector<HTMLButtonElement>('dialog .tasks-complete')!.click())
    expect(host.querySelector('dialog')).toBeNull()
    expect(host.querySelector('[data-single="-3"]')).toBeTruthy()
  } finally { await act(() => root.unmount()); host.remove() }
})
