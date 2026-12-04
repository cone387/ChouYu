// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, test, vi } from 'vitest'
import ConfirmProvider from '../common/ConfirmProvider'
import TasksView from './TasksView'

test('sidebar disclosures start open and remember each choice across remounts and renames', async () => {
  const groups = [{ id: 'one', name: '工作' }, { id: 'two', name: '生活' }]
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('electronAPI', { tasks: {
    list: async () => ({ open: [], done: [], matchedDone: 0 }), onChanged: () => () => {},
    groups: async () => groups, projects: async () => [{ id: 'p', groupId: 'two', name: '旧清单', archivedAt: 1 }],
    fields: async () => [], views: async () => []
  } })
  localStorage.clear()
  const host = document.createElement('div')
  const root = createRoot(host)
  const mount = async (key: number) => act(async () => root.render(<ConfirmProvider><TasksView key={key} active /></ConfirmProvider>))
  const states = () => Array.from(host.querySelectorAll<HTMLDetailsElement>('.tasks-project-group, .tasks-archived'), group => group.open)
  const toggle = async (selector: string) => act(async () => host.querySelector<HTMLElement>(selector + ' > summary')!.click())
  try {
    await mount(0)
    expect(states()).toEqual([true, true, true])
    await toggle('[data-group-id="one"] .tasks-project-group')
    await toggle('.tasks-archived')
    groups[0].name = '工作安排'
    groups.push({ id: 'three', name: '新组' })
    await mount(1)
    expect(states()).toEqual([false, true, true, false])
    await toggle('[data-group-id="one"] .tasks-project-group')
    await mount(2)
    expect(states()).toEqual([true, true, true, false])
  } finally {
    await act(async () => root.unmount())
    localStorage.clear()
    vi.unstubAllGlobals()
  }
})
