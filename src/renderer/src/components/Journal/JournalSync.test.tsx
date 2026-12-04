// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { expect, it, vi } from 'vitest'
import { defaultJournalSync } from '../../../../shared/journal-sync'
import { JournalSync } from './JournalSync'

it('operates the saved connection without opening or saving the connection form', async () => {
  let status = { settings: defaultJournalSync, configured: true, running: false, lastSuccess: null, error: '',
    history: [{ id: 'retry', finishedAt: 123, trigger: 'manual', target: 'test-bucket', uploaded: { days: 1, captures: 2 } }] }
  const api = {
    syncStatus: async () => status,
    saveSync: vi.fn(),
    syncNow: vi.fn(async () => status),
    setSyncAutomatic: vi.fn(async (automatic: boolean) => {
      status = { ...status, settings: { ...status.settings, automatic } }
      return status
    })
  }
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  vi.stubGlobal('electronAPI', { journal: api })
  const container = document.createElement('div')
  const root = createRoot(container)
  try {
    await act(async () => root.render(<JournalSync />))
    expect(container.querySelector('[aria-label="上传记录"]')?.textContent).toContain('已上传 1 份日志、2 张截图')
    expect(container.querySelector('details')?.open).toBe(false)
    const toggle = container.querySelector<HTMLButtonElement>('[role="switch"]')!
    const manual = Array.from(container.querySelectorAll('button')).find(button => button.textContent === '立即同步')!
    await act(async () => manual.click())
    expect(toggle.getAttribute('aria-checked')).toBe('false')
    await act(async () => toggle.click())
    expect(toggle.getAttribute('aria-checked')).toBe('true')
    await act(async () => manual.click())
    expect(api.setSyncAutomatic.mock.calls).toEqual([[true]])
    expect(api.syncNow).toHaveBeenCalledTimes(2)
    expect(api.saveSync).not.toHaveBeenCalled()
  } finally {
    await act(async () => root.unmount())
    vi.unstubAllGlobals()
  }
})
