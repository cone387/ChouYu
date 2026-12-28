import { describe, expect, it, vi } from 'vitest'
import { PluginRegistry } from './registry'
import type { PluginContext, PluginDefinition } from './types'

function memoryState() {
  const map = new Map<string, string>()
  return {
    map,
    store: {
      getState: (key: string) => map.get(key) ?? null,
      setState: (key: string, value: string) => { map.set(key, value) }
    } satisfies PluginContext
  }
}

function makePlugin(overrides: Partial<PluginDefinition> = {}): PluginDefinition {
  return {
    id: 'demo',
    command: 'demo',
    name: 'Demo',
    description: '演示插件',
    requiresContent: true,
    execute: async (content) => ({ message: `done:${content}` }),
    ...overrides
  }
}

describe('PluginRegistry', () => {
  it('attaches isolated namespaced state contexts and disposes plugins cleanly', async () => {
    const { map, store } = memoryState()
    let attached: PluginContext | undefined
    const init = vi.fn(async (ctx?: PluginContext) => { ctx?.setState('token', 'abc') })
    const dispose = vi.fn()
    const registry = new PluginRegistry({
      state: store,
      plugins: [makePlugin({
        id: 'alpha',
        command: 'a',
        attachContext(ctx) { attached = ctx },
        init,
        dispose
      })]
    })

    registry.register()
    expect(attached).toBeDefined()
    attached!.setState('api_url', 'https://example.test')
    expect(map.get('plugin:alpha:api_url')).toBe('https://example.test')

    await registry.initializePlugins()
    expect(init).toHaveBeenCalledTimes(1)
    expect(map.get('plugin:alpha:token')).toBe('abc')

    store.setState('plugin:alpha:customIcon', 'custom-icon')
    expect(registry.getPluginInfos()[0].icon).toBe('custom-icon')

    registry.disposePlugins()
    expect(dispose).toHaveBeenCalledTimes(1)
  })

  it('rejects duplicate commands or duplicate plugin ids on register', () => {
    const { store } = memoryState()
    const duplicateCmd = new PluginRegistry({
      state: store,
      plugins: [makePlugin({ id: 'p1', command: 'same' }), makePlugin({ id: 'p2', command: 'same' })]
    })
    expect(() => duplicateCmd.register()).toThrow(/Command conflict/)

    const duplicateId = new PluginRegistry({
      state: store,
      plugins: [makePlugin({ id: 'same', command: 'c1' }), makePlugin({ id: 'same', command: 'c2' })]
    })
    expect(() => duplicateId.register()).toThrow(/Duplicate plugin id/)
  })

  it('validates auth, required content, and wraps execution errors safely', async () => {
    const { store } = memoryState()
    let authed = false
    const registry = new PluginRegistry({
      state: store,
      plugins: [makePlugin({
        id: 'secure',
        command: 'sec',
        name: 'Secure',
        authMethods: [{ id: 'token', label: 'Token', fields: [] }],
        isAuthenticated: () => authed,
        execute: async (content) => {
          if (content === 'boom') throw new Error('upstream failed')
          return { message: `ok:${content}`, detail: 'raw' }
        }
      })]
    })
    registry.register()

    const unauth = await registry.executeById('secure', 'hello')
    expect(unauth.ok).toBe(false)
    expect(unauth.message).toContain('请先在设置中登录')

    authed = true
    const empty = await registry.executeById('secure', '   ')
    expect(empty.ok).toBe(false)
    expect(empty.message).toContain('请输入内容')

    const failed = await registry.executeById('secure', 'boom')
    expect(failed.ok).toBe(false)
    expect(failed.message).toContain('upstream failed')

    const ok = await registry.executeById('secure', 'hi')
    expect(ok).toMatchObject({ ok: true, message: 'ok:hi', detail: 'raw', inputContent: 'hi' })
  })
})
