// @vitest-environment jsdom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DEFAULT_APP_CONFIG } from '../../../../shared/config'
import ConfirmProvider from '../common/ConfirmProvider'
import Settings from './Settings'

function createElectronApiStub() {
  const state = new Map<string, string>()
  let config = { ...DEFAULT_APP_CONFIG }
  return {
    getAppVersion: vi.fn(async () => '1.4.12'),
    onConfigChanged: vi.fn(() => () => {}),
    diagnoseProvider: vi.fn(async () => ({ ok: true, checks: [] })),
    listModels: vi.fn(async () => ({ models: [], source: 'empty' })),
    db: {
      getConfig: vi.fn(async () => config),
      saveConfig: vi.fn(async (patch: Partial<typeof config>) => {
        config = { ...config, ...patch }
        return config
      }),
      getState: vi.fn(async (key: string) => state.get(key) ?? null),
      setState: vi.fn(async (key: string, value: string) => { state.set(key, value) })
    },
    plugin: {
      getPlugins: vi.fn(async () => [{
        id: 'bbtalk',
        command: 'bb',
        name: 'BBTalk',
        description: '发布碎碎念',
        hasAuth: true,
        authMethods: []
      }]),
      isAuthenticated: vi.fn(async () => false),
      login: vi.fn(async () => ({ ok: true, message: 'ok' })),
      logout: vi.fn(async () => {})
    },
    providerProfiles: {
      list: vi.fn(async () => []),
      save: vi.fn(async () => []),
      remove: vi.fn(async () => [])
    },
    tools: {
      list: vi.fn(async () => []),
      setEnabled: vi.fn(async () => {})
    },
    capabilities: {
      list: vi.fn(async () => [])
    },
    journal: {
      open: vi.fn(async () => {})
    },
    updates: {
      getState: vi.fn(async () => ({ status: 'idle', currentVersion: '1.4.12' })),
      onStateChanged: vi.fn(() => () => {}),
      check: vi.fn(async () => ({ status: 'idle', currentVersion: '1.4.12' })),
      install: vi.fn(async () => {})
    },
    assistantRoutines: {
      list: vi.fn(async () => []),
      onChanged: vi.fn(() => () => {})
    }
  }
}

describe('Settings component behavior', () => {
  beforeEach(() => {
    vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
    Element.prototype.scrollIntoView = vi.fn()
    Element.prototype.scrollTo = vi.fn()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('renders 8 primary navigation items plus plugins in standalone mode, hides workspace tabs when embedded, and supports search jump', async () => {
    const api = createElectronApiStub()
    vi.stubGlobal('electronAPI', api)
    const container = document.createElement('div')
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          <ConfirmProvider>
            <Settings
              onClose={vi.fn()}
              petVisible={true}
              onPetVisibleChange={vi.fn()}
              embedded={false}
            />
          </ConfirmProvider>
        )
      })

      const standaloneLabels = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-settings-nav]'))
        .map(button => button.textContent?.trim())
      expect(standaloneLabels).toEqual(['连接 AI', '操作权限', '记忆中心', '工作日志', '能力中心', '角色人格', '通用', 'BBTalk', '关于'])

      await act(async () => {
        root.render(
          <ConfirmProvider>
            <Settings
              onClose={vi.fn()}
              petVisible={true}
              onPetVisibleChange={vi.fn()}
              embedded={true}
            />
          </ConfirmProvider>
        )
      })
      const embeddedLabels = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-settings-nav]'))
        .map(button => button.textContent?.trim())
      expect(embeddedLabels).toEqual(['连接 AI', '操作权限', '能力中心', '角色人格', '通用', 'BBTalk', '关于'])

      const searchInput = container.querySelector<HTMLInputElement>('input[aria-label="搜索设置"]')!
      expect(searchInput).not.toBeNull()

      await act(async () => {
        const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!
        setter.call(searchInput, 'SOUL.md')
        searchInput.dispatchEvent(new Event('input', { bubbles: true }))
        searchInput.dispatchEvent(new Event('change', { bubbles: true }))
      })

      const resultButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('.settings-search-result'))
      expect(resultButtons.some(btn => btn.textContent?.includes('SOUL.md'))).toBe(true)

      await act(async () => {
        resultButtons[0].click()
      })
      expect(container.querySelector('.settings-soul-editor')).not.toBeNull()

      await act(async () => {
        searchInput.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
      })
      expect(searchInput.value).toBe('')
      const activeButton = container.querySelector<HTMLButtonElement>('[data-settings-nav][aria-current="page"]')
      expect(activeButton?.textContent?.trim()).toBe('角色人格')
    } finally {
      await act(async () => root.unmount())
    }
  })

  it('supports keyboard End/Home navigation across settings tabs', async () => {
    const api = createElectronApiStub()
    vi.stubGlobal('electronAPI', api)
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () => {
        root.render(
          <ConfirmProvider>
            <Settings
              onClose={vi.fn()}
              petVisible={true}
              onPetVisibleChange={vi.fn()}
              embedded={true}
            />
          </ConfirmProvider>
        )
      })

      const navButtons = Array.from(container.querySelectorAll<HTMLButtonElement>('[data-settings-nav]'))
      const firstNav = navButtons[0]
      const lastNav = navButtons[navButtons.length - 1]
      await act(async () => {
        firstNav.focus()
        firstNav.dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true }))
      })
      expect(document.activeElement).toBe(lastNav)

      await act(async () => {
        lastNav.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }))
      })
      expect(document.activeElement).toBe(firstNav)
    } finally {
      await act(async () => root.unmount())
      container.remove()
    }
  })
})
