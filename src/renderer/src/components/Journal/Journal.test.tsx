// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_JOURNAL_CONFIG, type JournalStatus } from '../../../../shared/journal'
import Journal from './Journal'

function makeJournalApi(statusOverrides: Partial<JournalStatus> = {}) {
  let currentStatus: JournalStatus = {
    quickBookmarkId: '',
    config: { ...DEFAULT_JOURNAL_CONFIG },
    supported: true,
    permissionNotice: '',
    state: 'recording',
    lastCapturedAt: null,
    error: '',
    captureError: '',
    analysis: null,
    ...statusOverrides
  }
  return {
    status: vi.fn(async () => currentStatus),
    configure: vi.fn(async (patch: Partial<typeof DEFAULT_JOURNAL_CONFIG>) => {
      currentStatus = {
        ...currentStatus,
        config: { ...currentStatus.config, ...patch },
        state: patch.paused ? 'paused' : patch.enabled === false ? 'off' : 'recording'
      }
      return currentStatus
    }),
    list: vi.fn(async () => ({ items: [], total: 0, durationMs: 0 })),
    overview: vi.fn(async () => ({
      date: '2026-12-28',
      durationMs: 0,
      captureCount: 0,
      ocrCount: 0,
      failedOcrCount: 0,
      apps: [],
      hourlyMs: Array(24).fill(0)
    })),
    tasks: vi.fn(async () => ({ items: [], total: 0 })),
    captures: vi.fn(async () => ({ items: [], total: 0 })),
    summary: vi.fn(async () => null),
    analysisRecords: vi.fn(async () => []),
    savedItems: vi.fn(async () => []),
    savedUsage: vi.fn(async () => ({ totalBytes: 0, count: 0 })),
    projects: vi.fn(async () => []),
    playbook: vi.fn(async () => []),
    weekly: vi.fn(async () => []),
    onBookmarkSaved: vi.fn(() => () => {}),
    cancelAnalysis: vi.fn(async () => {}),
    deleteRange: vi.fn(async () => ({ deletedActivities: 0, deletedCaptures: 0 }))
  }
}

describe('Journal view behavior', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    Element.prototype.scrollIntoView = vi.fn()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders all 11 journal views and switches active view cleanly', async () => {
    const journal = makeJournalApi({ state: 'recording' })
    vi.stubGlobal('electronAPI', { journal })
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await act(async () => { root.render(<Journal active={true} />) })
      const nav = container.querySelector('[aria-label="日志视图"]')!
      const buttons = Array.from(nav.querySelectorAll<HTMLButtonElement>('button'))
      expect(buttons.map(btn => btn.textContent?.trim())).toEqual([
        '概览', '活动轨迹', '关键画面', '日志总结', '日志问答', 'AI 用量',
        '项目归档', '踩坑手册', '周报草稿', '语义查找', '接着做'
      ])

      const capturesBtn = buttons.find(btn => btn.textContent?.trim() === '关键画面')!
      await act(async () => { capturesBtn.click() })
      expect(capturesBtn.getAttribute('aria-current')).toBe('page')
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('distinguishes paused/error recording states and toggles recording via configure IPC', async () => {
    const journal = makeJournalApi({ state: 'paused', config: { ...DEFAULT_JOURNAL_CONFIG, enabled: true, paused: true } })
    vi.stubGlobal('electronAPI', { journal })
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await act(async () => { root.render(<Journal active={true} />) })
      expect(container.textContent).toContain('已手动暂停')

      const toggleSwitch = container.querySelector<HTMLButtonElement>('button[role="switch"][aria-label="活动记录"]')!
      expect(toggleSwitch).not.toBeNull()
      expect(toggleSwitch.getAttribute('aria-checked')).toBe('false')
      await act(async () => { toggleSwitch.click() })
      expect(journal.configure).toHaveBeenCalledWith(expect.objectContaining({ paused: false }))
    } finally {
      await act(async () => root.unmount())
    }
  })
})
