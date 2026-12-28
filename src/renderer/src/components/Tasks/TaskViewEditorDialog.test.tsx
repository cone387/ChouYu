// @vitest-environment jsdom
import { act, type FormEvent } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import TaskViewEditorDialog, { EMPTY_TASK_VIEW_DRAFT } from './TaskViewEditorDialog'
import TasksEmptyState from './TasksEmptyState'

describe('TaskViewEditorDialog and TasksEmptyState', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('prunes out-of-group projects when changing group scope and preserves multi-project option', async () => {
    const onChange = vi.fn()
    const onSubmit = vi.fn((event: FormEvent) => event.preventDefault())
    const onClose = vi.fn()
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          <TaskViewEditorDialog
            draft={{ ...EMPTY_TASK_VIEW_DRAFT, id: 'v1', name: '高优', groupId: null, projectIds: ['p1', 'p2'] }}
            groups={[{ id: 'g1', name: '工作' }, { id: 'g2', name: '生活' }]}
            projects={[
              { id: 'p1', name: '研发', groupId: 'g1', createdAt: 1 },
              { id: 'p2', name: '家务', groupId: 'g2', createdAt: 2 }
            ]}
            busy={false}
            error=""
            onChange={onChange}
            onSubmit={onSubmit}
            onClose={onClose}
          />
        )
      })

      expect(container.querySelector('#tasks-view-dialog-title')?.textContent).toBe('编辑视图')
      const projectSelect = container.querySelector<HTMLSelectElement>('select[aria-label="视图清单"]')!
      expect(projectSelect.value).toBe('__existing_multiple__')

      const groupSelect = container.querySelector<HTMLSelectElement>('select[aria-label="视图分组"]')!
      await act(async () => {
        groupSelect.value = 'g1'
        groupSelect.dispatchEvent(new Event('change', { bubbles: true }))
      })
      expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ groupId: 'g1', projectIds: ['p1'] }))
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('renders filter-empty and default-empty states with accurate callbacks', async () => {
    const onClearFilters = vi.fn()
    const onClearQuery = vi.fn()
    const onCreate = vi.fn()
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          <TasksEmptyState
            selection="today"
            selectionTitle="今天"
            hasPeriodOptions={true}
            filterCount={2}
            viewFilterSaving={false}
            effectiveStatus="open"
            query="报告"
            onClearFilters={onClearFilters}
            onClearQuery={onClearQuery}
            onCreate={onCreate}
          />
        )
      })
      expect(container.textContent).toContain('当前条件下没有匹配的任务')
      const buttons = Array.from(container.querySelectorAll<HTMLButtonElement>('button'))
      await act(async () => { buttons.find(b => b.textContent === '清除筛选')!.click() })
      await act(async () => { buttons.find(b => b.textContent === '清空搜索')!.click() })
      expect(onClearFilters).toHaveBeenCalledTimes(1)
      expect(onClearQuery).toHaveBeenCalledTimes(1)

      await act(async () => {
        root.render(
          <TasksEmptyState
            selection="all"
            selectionTitle="全部"
            hasPeriodOptions={false}
            filterCount={0}
            viewFilterSaving={false}
            effectiveStatus="open"
            query=""
            onClearFilters={onClearFilters}
            onClearQuery={onClearQuery}
            onCreate={onCreate}
          />
        )
      })
      const createBtn = container.querySelector<HTMLButtonElement>('.tasks-empty-action-primary')!
      await act(async () => { createBtn.click() })
      expect(onCreate).toHaveBeenCalledTimes(1)
    } finally {
      await act(async () => root.unmount())
    }
  })
})
