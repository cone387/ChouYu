import { afterEach, describe, expect, it, vi } from 'vitest'
import { createBbtalkPlugin } from './index'
import type { PluginContext } from '../types'

function makeJwt(expSeconds: number): string {
  const header = Buffer.from(JSON.stringify({ alg: 'HS256', typ: 'JWT' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({ exp: expSeconds })).toString('base64url')
  return `${header}.${payload}.sig`
}

function makeContext() {
  const data = new Map<string, string>()
  const context: PluginContext = {
    getState: (key) => data.get(key) ?? null,
    setState: (key, value) => { data.set(key, value) }
  }
  return { data, context }
}

describe('bbtalk plugin', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  it('logs in via credentials, stores refresh token via PluginContext, publishes, and cleans up on logout', async () => {
    vi.useFakeTimers()
    const now = 1_700_000_000_000
    vi.setSystemTime(now)
    const token = makeJwt(Math.floor((now + 20 * 60_000) / 1000))
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: token, refresh: 'ref-1' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 1 }), { status: 201 }))

    const { data, context } = makeContext()
    const plugin = createBbtalkPlugin({ defaultApiUrl: 'https://bb.test', fetcher, now: () => Date.now() })
    plugin.attachContext?.(context)

    const login = await plugin.login!({ username: 'alice', password: 'secret', apiUrl: 'https://custom.test' })
    expect(login).toEqual({ ok: true, message: '登录成功' })
    expect(plugin.isAuthenticated!()).toBe(true)
    expect(data.get('refresh_token')).toBe('ref-1')
    expect(data.get('api_url')).toBe('https://custom.test')
    expect(vi.getTimerCount()).toBe(1)

    const published = await plugin.execute('hello world')
    expect(published.message).toContain('发布成功')
    expect(fetcher.mock.calls[1][0]).toBe('https://custom.test/api/v1/bbtalk/')

    await plugin.logout!()
    expect(plugin.isAuthenticated!()).toBe(false)
    expect(data.get('refresh_token')).toBe('')
    expect(vi.getTimerCount()).toBe(0)
  })

  it('refreshes token on 401 and retries once, and disposes scheduled timers', async () => {
    vi.useFakeTimers()
    const now = 1_700_000_000_000
    vi.setSystemTime(now)
    const token1 = makeJwt(Math.floor((now + 15 * 60_000) / 1000))
    const token2 = makeJwt(Math.floor((now + 30 * 60_000) / 1000))
    const fetcher = vi.fn<typeof fetch>()
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: token1, refresh: 'ref-a' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ detail: 'expired' }), { status: 401 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ access: token2, refresh: 'ref-b' }), { status: 200 }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ id: 2 }), { status: 201 }))

    const { data, context } = makeContext()
    data.set('refresh_token', 'ref-0')
    const plugin = createBbtalkPlugin({ defaultApiUrl: 'https://bb.test', fetcher, now: () => Date.now() })
    await plugin.init!(context)
    expect(plugin.isAuthenticated!()).toBe(true)

    const result = await plugin.execute('retry post')
    expect(result.message).toContain('发布成功')
    expect(data.get('refresh_token')).toBe('ref-b')

    plugin.dispose!()
    expect(plugin.isAuthenticated!()).toBe(false)
    expect(vi.getTimerCount()).toBe(0)
  })

  it('validates token login errors cleanly', async () => {
    const fetcher = vi.fn<typeof fetch>().mockResolvedValueOnce(new Response('{}', { status: 401 }))
    const { context } = makeContext()
    const plugin = createBbtalkPlugin({ defaultApiUrl: 'https://bb.test', fetcher })
    plugin.attachContext?.(context)

    expect(await plugin.login!({ _authMethod: 'token', token: '' })).toEqual({ ok: false, message: '请输入 Token' })
    expect(await plugin.login!({ _authMethod: 'token', token: 'bad' })).toEqual({ ok: false, message: 'Token 无效或已过期' })
  })
})
