import type { PluginContext, PluginDefinition, ExecuteResult, LoginResult } from '../types'

const PLUGIN_ID = 'bbtalk'
const FALLBACK_API_URL = 'https://bbtalk.cone387.top'
const REFRESH_LEAD_MS = 5 * 60 * 1000

interface TokenResponse {
  access: string
  refresh: string
}

interface ErrorResponse {
  detail?: string
  error?: string
}

export interface BbtalkPluginOptions {
  defaultApiUrl?: string
  fetcher?: typeof fetch
  now?: () => number
}

function parseJwtExp(token: string): number | null {
  try {
    const segment = token.split('.')[1]
    if (!segment) return null
    const payload = JSON.parse(Buffer.from(segment, 'base64url').toString()) as { exp?: unknown }
    return typeof payload.exp === 'number' && Number.isFinite(payload.exp) ? payload.exp : null
  } catch {
    return null
  }
}

export function createBbtalkPlugin(options: BbtalkPluginOptions = {}): PluginDefinition {
  const defaultApiUrl = options.defaultApiUrl || process.env.CHOUYU_BBTALK_API_URL || FALLBACK_API_URL
  const fetcher = options.fetcher ?? fetch
  const now = options.now ?? Date.now

  let context: PluginContext | null = null
  const fallbackState = new Map<string, string>()
  let accessToken: string | null = null
  let refreshTimer: ReturnType<typeof setTimeout> | null = null

  const getPluginState = (key: string): string | null =>
    context ? context.getState(key) : (fallbackState.get(key) ?? null)

  const setPluginState = (key: string, value: string): void => {
    if (context) context.setState(key, value)
    else fallbackState.set(key, value)
  }

  const getApiUrl = (): string => getPluginState('api_url') || defaultApiUrl

  const clearRefreshTimer = (): void => {
    if (refreshTimer) {
      clearTimeout(refreshTimer)
      refreshTimer = null
    }
  }

  const scheduleRefresh = (token: string): void => {
    clearRefreshTimer()
    const exp = parseJwtExp(token)
    if (!exp) return
    const delay = exp * 1000 - now() - REFRESH_LEAD_MS
    if (delay <= 0) return
    refreshTimer = setTimeout(() => {
      refreshTimer = null
      void refreshAccessToken()
    }, delay)
    refreshTimer.unref?.()
  }

  const refreshAccessToken = async (): Promise<boolean> => {
    const refreshToken = getPluginState('refresh_token')
    if (!refreshToken) return false

    try {
      const res = await fetcher(`${getApiUrl()}/api/v1/bbtalk/auth/token/refresh/`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ refresh: refreshToken })
      })
      if (!res.ok) {
        accessToken = null
        clearRefreshTimer()
        return false
      }
      const data = (await res.json()) as TokenResponse
      accessToken = data.access
      if (data.refresh) {
        setPluginState('refresh_token', data.refresh)
      }
      scheduleRefresh(data.access)
      return true
    } catch {
      accessToken = null
      clearRefreshTimer()
      return false
    }
  }

  return {
    id: PLUGIN_ID,
    command: 'bb',
    name: 'BBTalk',
    description: '发布内容到 BBTalk',
    icon: '📝',
    inputPlaceholder: '记点什么...',
    requiresContent: true,
    authMethods: [
      {
        id: 'credentials',
        label: '账号密码',
        fields: [
          {
            key: 'apiUrl',
            label: 'API 地址',
            type: 'url',
            placeholder: defaultApiUrl,
            required: false,
            persistent: true
          },
          { key: 'username', label: '用户名', type: 'text', required: true },
          { key: 'password', label: '密码', type: 'password', required: true }
        ]
      },
      {
        id: 'token',
        label: 'Token',
        fields: [
          {
            key: 'apiUrl',
            label: 'API 地址',
            type: 'url',
            placeholder: defaultApiUrl,
            required: false,
            persistent: true
          },
          { key: 'token', label: 'Refresh Token', type: 'password', required: true }
        ]
      }
    ],

    attachContext(nextContext: PluginContext): void {
      context = nextContext
    },

    async init(nextContext?: PluginContext): Promise<void> {
      if (nextContext) context = nextContext
      const refreshToken = getPluginState('refresh_token')
      if (refreshToken) {
        await refreshAccessToken()
      }
    },

    dispose(): void {
      clearRefreshTimer()
      accessToken = null
    },

    async login(credentials: Record<string, string>): Promise<LoginResult> {
      const authMethod = credentials._authMethod || 'credentials'
      const apiUrl = credentials.apiUrl || defaultApiUrl

      if (credentials.apiUrl) {
        setPluginState('api_url', credentials.apiUrl)
      }

      if (authMethod === 'token') {
        const token = credentials.token
        if (!token) {
          return { ok: false, message: '请输入 Token' }
        }
        setPluginState('refresh_token', token)
        const refreshed = await refreshAccessToken()
        if (!refreshed) {
          return { ok: false, message: 'Token 无效或已过期' }
        }
        return { ok: true, message: '登录成功' }
      }

      const { username, password } = credentials

      try {
        const res = await fetcher(`${apiUrl}/api/v1/bbtalk/auth/token/`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ username, password })
        })

        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as ErrorResponse
          return { ok: false, message: err.detail || err.error || `HTTP ${res.status}` }
        }

        const data = (await res.json()) as TokenResponse
        accessToken = data.access
        setPluginState('refresh_token', data.refresh)
        setPluginState('username', username)
        scheduleRefresh(data.access)

        return { ok: true, message: '登录成功' }
      } catch (e: unknown) {
        const message = e instanceof Error ? e.message : '网络错误'
        return { ok: false, message }
      }
    },

    async logout(): Promise<void> {
      accessToken = null
      clearRefreshTimer()
      setPluginState('refresh_token', '')
    },

    isAuthenticated(): boolean {
      return !!accessToken
    },

    async execute(content: string): Promise<ExecuteResult> {
      if (!accessToken) {
        const refreshed = await refreshAccessToken()
        if (!refreshed) {
          throw new Error('登录已过期，请重新登录')
        }
      }

      try {
        const res = await fetcher(`${getApiUrl()}/api/v1/bbtalk/`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${accessToken}`
          },
          body: JSON.stringify({ content, visibility: 'private' })
        })

        if (res.status === 401) {
          const refreshed = await refreshAccessToken()
          if (!refreshed) {
            throw new Error('登录已过期，请重新登录')
          }
          const retry = await fetcher(`${getApiUrl()}/api/v1/bbtalk/`, {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${accessToken}`
            },
            body: JSON.stringify({ content, visibility: 'private' })
          })
          if (!retry.ok) {
            throw new Error(`发布失败：HTTP ${retry.status}`)
          }
          return { message: '发布成功 ✓' }
        }

        if (!res.ok) {
          const err = (await res.json().catch(() => ({}))) as ErrorResponse
          throw new Error(`发布失败：${err.detail || err.error || `HTTP ${res.status}`}`)
        }

        return { message: '发布成功 ✓' }
      } catch (e: unknown) {
        if (e instanceof Error) throw e
        throw new Error('网络错误')
      }
    }
  }
}

export const bbtalkPlugin: PluginDefinition = createBbtalkPlugin()
