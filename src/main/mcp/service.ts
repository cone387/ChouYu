import {
  mcpExposedToolName,
  normalizeMcpToolSchema,
  redactMcpConfig,
  validateMcpServerDraft,
  type McpConnectionStatus,
  type McpServerConfig,
  type McpServerDraft,
  type McpServerState,
  type McpToolInfo
} from '../../shared/mcp'
import type { RegisteredTool } from '../tools/registry'
import { createMcpClient, type McpClient } from './client'

export interface McpStorageAdapter {
  read(): string | null
  write(value: string): void
}

interface RuntimeEntry {
  config: McpServerConfig
  client?: McpClient
  status: McpConnectionStatus
  error?: string
  tools: McpToolInfo[]
  lastConnectedAt?: number
}

const MAX_SERVERS = 20

export class McpService {
  private entries = new Map<string, RuntimeEntry>()
  private loaded = false

  constructor(
    private storage: McpStorageAdapter,
    private clientFactory: (config: McpServerConfig) => McpClient = createMcpClient
  ) {}

  private ensureLoaded(): void {
    if (this.loaded) return
    this.loaded = true
    const raw = this.storage.read()
    if (!raw) return
    try {
      const parsed = JSON.parse(raw) as McpServerConfig[]
      if (!Array.isArray(parsed)) return
      for (const item of parsed.slice(0, MAX_SERVERS)) {
        try {
          const valid = validateMcpServerDraft(item)
          this.entries.set(valid.id, { config: valid, status: 'disconnected', tools: [] })
        } catch {
          /* skip malformed persisted entry */
        }
      }
    } catch {
      /* ignore corrupt storage */
    }
  }

  private persist(): void {
    const configs = [...this.entries.values()].map(entry => entry.config)
    this.storage.write(JSON.stringify(configs))
  }

  private toPublicState(entry: RuntimeEntry): McpServerState {
    return {
      config: redactMcpConfig(entry.config),
      status: entry.status,
      ...(entry.error ? { error: entry.error } : {}),
      tools: entry.tools.map(tool => ({ ...tool })),
      ...(entry.lastConnectedAt !== undefined ? { lastConnectedAt: entry.lastConnectedAt } : {})
    }
  }

  listStates(): McpServerState[] {
    this.ensureLoaded()
    return [...this.entries.values()].map(entry => this.toPublicState(entry))
  }

  async saveServer(draft: McpServerDraft): Promise<McpServerState[]> {
    this.ensureLoaded()
    const existing = draft.id ? this.entries.get(draft.id) : undefined
    if (!existing && this.entries.size >= MAX_SERVERS) {
      throw new Error(`最多配置 ${MAX_SERVERS} 个 MCP 服务器。`)
    }
    const nextConfig = validateMcpServerDraft(draft, existing?.config)
    if (existing?.client) {
      await existing.client.close().catch(() => {})
    }
    const entry: RuntimeEntry = {
      config: nextConfig,
      status: 'disconnected',
      tools: []
    }
    this.entries.set(nextConfig.id, entry)
    this.persist()

    if (nextConfig.enabled) {
      await this.connectEntry(entry).catch(() => {})
    }
    return this.listStates()
  }

  async removeServer(serverId: string): Promise<McpServerState[]> {
    this.ensureLoaded()
    const existing = this.entries.get(serverId)
    if (!existing) return this.listStates()
    if (existing.client) {
      await existing.client.close().catch(() => {})
    }
    this.entries.delete(serverId)
    this.persist()
    return this.listStates()
  }

  async testServer(serverId: string): Promise<McpServerState> {
    this.ensureLoaded()
    const entry = this.entries.get(serverId)
    if (!entry) throw new Error('找不到指定的 MCP 服务器。')
    if (entry.client) {
      await entry.client.close().catch(() => {})
      entry.client = undefined
    }
    await this.connectEntry(entry)
    return this.toPublicState(entry)
  }

  async refresh(serverId?: string): Promise<McpServerState[]> {
    this.ensureLoaded()
    if (serverId) {
      const entry = this.entries.get(serverId)
      if (!entry) throw new Error('找不到指定的 MCP 服务器。')
      if (entry.config.enabled) await this.connectEntry(entry).catch(() => {})
      return this.listStates()
    }
    await Promise.allSettled(
      [...this.entries.values()]
        .filter(entry => entry.config.enabled)
        .map(entry => this.connectEntry(entry))
    )
    return this.listStates()
  }

  private async connectEntry(entry: RuntimeEntry): Promise<void> {
    entry.status = 'connecting'
    entry.error = undefined
    const client = entry.client ?? this.clientFactory(entry.config)
    entry.client = client
    try {
      const remoteTools = await client.listTools()
      entry.tools = remoteTools.map(tool => ({
        serverId: entry.config.id,
        serverName: entry.config.name,
        name: tool.name,
        exposedName: mcpExposedToolName(entry.config.id, tool.name),
        description: (tool.description || `调用 ${entry.config.name} 的 ${tool.name} 工具`).slice(0, 400),
        inputSchema: tool.inputSchema ?? { type: 'object', properties: {} },
        readOnlyHint: tool.annotations?.readOnlyHint === true && tool.annotations?.destructiveHint !== true
      }))
      entry.status = 'connected'
      entry.lastConnectedAt = Date.now()
    } catch (error) {
      entry.status = 'error'
      entry.error = error instanceof Error ? error.message : String(error)
      entry.tools = []
      await client.close().catch(() => {})
      entry.client = undefined
      throw error
    }
  }

  /** Ensures enabled authorized servers are connected and returns RegisteredTool wrappers scoped to the caller. */
  async getToolsForServers(serverIds: readonly string[]): Promise<RegisteredTool[]> {
    this.ensureLoaded()
    if (!serverIds.length) return []
    const uniqueIds = [...new Set(serverIds)]
    const result: RegisteredTool[] = []
    const seenNames = new Set<string>()

    for (const id of uniqueIds) {
      const entry = this.entries.get(id)
      if (!entry || !entry.config.enabled) continue
      if (entry.status !== 'connected') {
        try {
          await this.connectEntry(entry)
        } catch {
          continue
        }
      }
      for (const tool of entry.tools) {
        if (seenNames.has(tool.exposedName)) continue
        seenNames.add(tool.exposedName)
        result.push({
          name: tool.exposedName,
          displayName: `${entry.config.name} · ${tool.name}`,
          description: `[MCP:${entry.config.name}] ${tool.description}`,
          inputSchema: normalizeMcpToolSchema(tool.inputSchema),
          risk: tool.readOnlyHint ? 'read' : 'write',
          requiresConfirmation: true,
          source: 'mcp',
          execute: async (arguments_) => {
            if (!entry.client || entry.status !== 'connected') {
              await this.connectEntry(entry)
            }
            const res = await entry.client!.callTool(tool.name, arguments_)
            if (res.isError) throw new Error(res.content || `MCP 工具 ${tool.name} 执行失败。`)
            return {
              content: res.content,
              summary: `${entry.config.name} · ${tool.name} 执行完成（${res.content.length} 字符）`
            }
          }
        })
      }
    }
    return result
  }

  async dispose(): Promise<void> {
    const clients = [...this.entries.values()].map(entry => entry.client).filter((c): c is McpClient => Boolean(c))
    for (const entry of this.entries.values()) {
      entry.client = undefined
      entry.status = 'disconnected'
    }
    await Promise.allSettled(clients.map(client => client.close()))
  }
}
