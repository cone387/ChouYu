import type { ToolJsonSchema } from './tools'

export type McpTransport = 'stdio' | 'http'

export interface McpServerConfig {
  id: string
  name: string
  transport: McpTransport
  enabled: boolean
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface McpServerPublicConfig extends Omit<McpServerConfig, 'env' | 'headers'> {
  env?: Record<string, string>
  headers?: Record<string, string>
  maskedEnvKeys: string[]
  maskedHeaderKeys: string[]
}

export interface McpToolInfo {
  serverId: string
  serverName: string
  name: string
  exposedName: string
  description: string
  inputSchema: Record<string, unknown>
  readOnlyHint?: boolean
}

export type McpConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'error'

export interface McpServerState {
  config: McpServerPublicConfig
  status: McpConnectionStatus
  error?: string
  tools: McpToolInfo[]
  lastConnectedAt?: number
}

export interface McpServerDraft {
  id?: string
  name: string
  transport: McpTransport
  enabled?: boolean
  command?: string
  args?: string[]
  env?: Record<string, string>
  url?: string
  headers?: Record<string, string>
  timeoutMs?: number
}

export interface McpAPI {
  list(): Promise<McpServerState[]>
  save(draft: McpServerDraft): Promise<McpServerState[]>
  remove(serverId: string): Promise<McpServerState[]>
  test(serverId: string): Promise<McpServerState>
  refresh(serverId?: string): Promise<McpServerState[]>
}

export const MCP_MASK_SENTINEL = '••••••••'
const SECRET_KEY_RE = /(?:key|token|secret|password|passwd|auth|credential|cookie|bearer)/i
const SERVER_ID_RE = /^[a-z0-9][a-z0-9_-]{0,47}$/

function slugify(value: string, fallback: string): string {
  const slug = value.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '')
  return slug || fallback
}

function shortHash(value: string): string {
  let hash = 2166136261
  for (let i = 0; i < value.length; i++) {
    hash ^= value.charCodeAt(i)
    hash = Math.imul(hash, 16777619)
  }
  return (hash >>> 0).toString(36).slice(0, 6)
}

export function mcpExposedToolName(serverId: string, toolName: string): string {
  const s = slugify(serverId, 'srv').slice(0, 18)
  const t = slugify(toolName, 'tool').slice(0, 32)
  const raw = `mcp_${s}_${t}`
  if (raw.length <= 63 && /^[a-z][a-z0-9_]{1,63}$/.test(raw)) return raw
  const suffix = shortHash(`${serverId}:${toolName}`)
  return `mcp_${s.slice(0, 14)}_${t.slice(0, 30)}_${suffix}`.slice(0, 63)
}

export function isSensitiveMcpKey(key: string): boolean {
  return SECRET_KEY_RE.test(key)
}

function validateStringMap(raw: unknown, label: string, maxEntries: number): Record<string, string> | undefined {
  if (raw === undefined || raw === null) return undefined
  if (typeof raw !== 'object' || Array.isArray(raw)) throw new Error(`${label}格式无效。`)
  const entries = Object.entries(raw as Record<string, unknown>)
  if (entries.length > maxEntries) throw new Error(`${label}最多 ${maxEntries} 项。`)
  const result: Record<string, string> = {}
  for (const [k, v] of entries) {
    const key = k.trim()
    if (!key || key.length > 120 || typeof v !== 'string' || v.length > 4000) {
      throw new Error(`${label}条目「${key || '空键'}」无效。`)
    }
    result[key] = v
  }
  return Object.keys(result).length ? result : undefined
}

export function validateMcpServerDraft(raw: unknown, existing?: McpServerConfig): McpServerConfig {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('MCP 服务器配置无效。')
  const draft = raw as Partial<McpServerDraft>
  if (typeof draft.name !== 'string' || !draft.name.trim() || draft.name.trim().length > 80) {
    throw new Error('请填写 1–80 字的 MCP 服务器名称。')
  }
  const name = draft.name.trim()
  const transport = draft.transport
  if (transport !== 'stdio' && transport !== 'http') {
    throw new Error('MCP 传输协议仅支持 stdio 或 http。')
  }
  let id = typeof draft.id === 'string' && draft.id.trim() ? draft.id.trim().toLowerCase() : existing?.id
  if (!id) {
    const base = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 32)
    id = base ? `${base}-${shortHash(name + Date.now())}` : `mcp-${shortHash(name + Date.now())}`
  }
  if (!SERVER_ID_RE.test(id)) throw new Error('MCP 服务器 ID 仅允许小写字母、数字、下划线或连字符（1–48 位）。')

  const enabled = typeof draft.enabled === 'boolean' ? draft.enabled : (existing?.enabled ?? true)
  const timeoutMs = draft.timeoutMs === undefined ? (existing?.timeoutMs ?? 30000) : draft.timeoutMs
  if (!Number.isInteger(timeoutMs) || timeoutMs < 3000 || timeoutMs > 120000) {
    throw new Error('超时时间须为 3000–120000 毫秒的整数。')
  }

  const preserveMasked = (next: Record<string, string> | undefined, prev: Record<string, string> | undefined) => {
    if (!next) return undefined
    const merged: Record<string, string> = {}
    for (const [k, v] of Object.entries(next)) {
      if (v === MCP_MASK_SENTINEL && prev && prev[k] !== undefined) merged[k] = prev[k]
      else merged[k] = v
    }
    return merged
  }

  if (transport === 'stdio') {
    if (typeof draft.command !== 'string' || !draft.command.trim() || draft.command.trim().length > 300) {
      throw new Error('stdio 模式需要填写有效的启动命令。')
    }
    const args = draft.args === undefined ? [] : draft.args
    if (!Array.isArray(args) || args.length > 32 || args.some(a => typeof a !== 'string' || a.length > 500)) {
      throw new Error('启动参数最多 32 项，每项不超过 500 字符。')
    }
    const env = preserveMasked(validateStringMap(draft.env, '环境变量', 32), existing?.env)
    return {
      id,
      name,
      transport,
      enabled,
      command: draft.command.trim(),
      args: args.map(a => a.trim()).filter(Boolean),
      ...(env ? { env } : {}),
      timeoutMs
    }
  }

  if (typeof draft.url !== 'string' || !draft.url.trim() || draft.url.trim().length > 2000) {
    throw new Error('http 模式需要填写有效的服务地址。')
  }
  let parsed: URL
  try {
    parsed = new URL(draft.url.trim())
  } catch {
    throw new Error('服务地址必须是合法的 http:// 或 https:// URL。')
  }
  if ((parsed.protocol !== 'http:' && parsed.protocol !== 'https:') || parsed.username || parsed.password) {
    throw new Error('服务地址仅支持不带内嵌账号密码的 http:// 或 https:// 地址。')
  }
  const headers = preserveMasked(validateStringMap(draft.headers, '请求头', 24), existing?.headers)
  return {
    id,
    name,
    transport,
    enabled,
    url: parsed.href,
    ...(headers ? { headers } : {}),
    timeoutMs
  }
}

export function redactMcpConfig(config: McpServerConfig): McpServerPublicConfig {
  const maskedEnvKeys: string[] = []
  const maskedHeaderKeys: string[] = []
  const env = config.env
    ? Object.fromEntries(Object.entries(config.env).map(([k, v]) => {
        if (isSensitiveMcpKey(k)) {
          maskedEnvKeys.push(k)
          return [k, MCP_MASK_SENTINEL]
        }
        return [k, v]
      }))
    : undefined
  const headers = config.headers
    ? Object.fromEntries(Object.entries(config.headers).map(([k, v]) => {
        if (isSensitiveMcpKey(k)) {
          maskedHeaderKeys.push(k)
          return [k, MCP_MASK_SENTINEL]
        }
        return [k, v]
      }))
    : undefined
  return {
    id: config.id,
    name: config.name,
    transport: config.transport,
    enabled: config.enabled,
    ...(config.command !== undefined ? { command: config.command } : {}),
    ...(config.args !== undefined ? { args: [...config.args] } : {}),
    ...(env ? { env } : {}),
    ...(config.url !== undefined ? { url: config.url } : {}),
    ...(headers ? { headers } : {}),
    ...(config.timeoutMs !== undefined ? { timeoutMs: config.timeoutMs } : {}),
    maskedEnvKeys,
    maskedHeaderKeys
  }
}

export function normalizeMcpToolSchema(raw: unknown): ToolJsonSchema {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { type: 'object', properties: {}, additionalProperties: true }
  }
  const obj = raw as Record<string, unknown>
  const rawProps = obj.properties && typeof obj.properties === 'object' && !Array.isArray(obj.properties)
    ? (obj.properties as Record<string, Record<string, unknown>>)
    : {}
  const properties: ToolJsonSchema['properties'] = {}
  for (const [key, prop] of Object.entries(rawProps)) {
    if (!prop || typeof prop !== 'object') continue
    const desc = typeof prop.description === 'string' ? prop.description.slice(0, 300) : undefined
    if (prop.type === 'number' || prop.type === 'integer') {
      properties[key] = { type: 'number', ...(desc ? { description: desc } : {}) }
    } else if (prop.type === 'boolean') {
      properties[key] = { type: 'boolean', ...(desc ? { description: desc } : {}) }
    } else if (prop.type === 'array') {
      properties[key] = { type: 'array', ...(desc ? { description: desc } : {}), items: { type: 'string', maxLength: 2000 }, maxItems: 50 }
    } else {
      const enumValues = Array.isArray(prop.enum) && prop.enum.every(v => typeof v === 'string') ? prop.enum as string[] : undefined
      properties[key] = { type: 'string', ...(desc ? { description: desc } : {}), ...(enumValues ? { enum: enumValues } : {}) }
    }
  }
  const required = Array.isArray(obj.required)
    ? obj.required.filter((item): item is string => typeof item === 'string' && item in properties)
    : undefined
  return {
    type: 'object',
    properties,
    ...(required?.length ? { required } : {}),
    additionalProperties: true
  }
}
