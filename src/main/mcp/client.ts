import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import type { McpServerConfig } from '../../shared/mcp'

export interface McpRemoteTool {
  name: string
  description?: string
  inputSchema?: Record<string, unknown>
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean }
}

export interface McpCallResult {
  content: string
  isError?: boolean
}

export interface McpClient {
  connect(signal?: AbortSignal): Promise<void>
  listTools(signal?: AbortSignal): Promise<McpRemoteTool[]>
  callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult>
  close(): Promise<void>
}

interface JsonRpcResponse {
  jsonrpc?: string
  id?: number | string | null
  result?: unknown
  error?: { code?: number; message?: string; data?: unknown }
}

const PROTOCOL_VERSION = '2024-11-05'
const CLIENT_INFO = { name: 'ChouYu', version: '1.4.12' }
const MAX_RESULT_CHARS = 24000

function formatToolContent(result: unknown): McpCallResult {
  if (!result || typeof result !== 'object') {
    return { content: String(result ?? '') }
  }
  const value = result as { content?: unknown[]; isError?: boolean; structuredContent?: unknown }
  const parts: string[] = []
  if (Array.isArray(value.content)) {
    for (const block of value.content) {
      if (!block || typeof block !== 'object') continue
      const b = block as { type?: string; text?: string; mimeType?: string; uri?: string }
      if (b.type === 'text' && typeof b.text === 'string') parts.push(b.text)
      else if (b.type === 'resource' && b.uri) parts.push(`[resource: ${b.uri}]`)
      else if (b.type === 'image') parts.push(`[image: ${b.mimeType || 'binary'}]`)
      else parts.push(JSON.stringify(block))
    }
  }
  if (!parts.length && value.structuredContent !== undefined) {
    parts.push(JSON.stringify(value.structuredContent))
  }
  if (!parts.length) parts.push(JSON.stringify(result))
  const joined = parts.join('\n')
  return {
    content: joined.length > MAX_RESULT_CHARS ? `${joined.slice(0, MAX_RESULT_CHARS)}\n…（内容已截断）` : joined,
    isError: Boolean(value.isError)
  }
}

export class StdioMcpClient implements McpClient {
  private child: ChildProcessWithoutNullStreams | null = null
  private nextId = 1
  private pending = new Map<number, { resolve: (v: unknown) => void; reject: (e: Error) => void; timer: ReturnType<typeof setTimeout> }>()
  private buffer = Buffer.alloc(0)
  private stderrTail = ''
  private closed = false

  constructor(private config: McpServerConfig) {}

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.child && !this.closed) return
    if (!this.config.command) throw new Error('MCP stdio 缺少启动命令。')
    this.closed = false
    this.buffer = Buffer.alloc(0)
    this.stderrTail = ''

    const child = spawn(this.config.command, this.config.args ?? [], {
      stdio: ['pipe', 'pipe', 'pipe'],
      shell: false,
      windowsHide: true,
      env: { ...process.env, ...(this.config.env ?? {}) }
    })
    this.child = child

    child.stdout.on('data', (chunk: Buffer) => this.handleStdout(chunk))
    child.stderr.on('data', (chunk: Buffer) => {
      this.stderrTail = (this.stderrTail + chunk.toString('utf8')).slice(-2000)
    })
    child.on('error', (error) => {
      this.failAll(new Error(`MCP 进程启动失败：${error.message}`))
      this.child = null
    })
    child.on('exit', (code, sig) => {
      const detail = this.stderrTail.trim() ? `（${this.stderrTail.trim().slice(-300)}）` : ''
      this.failAll(new Error(`MCP 进程已退出（code=${code ?? 'null'}, signal=${sig ?? 'none'}）${detail}`))
      this.child = null
    })

    await this.request('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO
    }, signal)
    this.notify('notifications/initialized', {})
  }

  async listTools(signal?: AbortSignal): Promise<McpRemoteTool[]> {
    await this.connect(signal)
    const result = await this.request('tools/list', {}, signal) as { tools?: McpRemoteTool[] }
    return Array.isArray(result?.tools) ? result.tools.filter(t => t && typeof t.name === 'string') : []
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult> {
    await this.connect(signal)
    const result = await this.request('tools/call', { name, arguments: args }, signal)
    return formatToolContent(result)
  }

  async close(): Promise<void> {
    this.closed = true
    const child = this.child
    this.child = null
    this.failAll(new Error('MCP 连接已关闭。'))
    if (!child) return
    try { child.stdin.end() } catch { /* ignore */ }
    try { child.kill() } catch { /* ignore */ }
  }

  private notify(method: string, params: Record<string, unknown>): void {
    if (!this.child || this.closed) return
    const payload = JSON.stringify({ jsonrpc: '2.0', method, params }) + '\n'
    try { this.child.stdin.write(payload, 'utf8') } catch { /* ignore */ }
  }

  private request(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    if (!this.child || this.closed) return Promise.reject(new Error('MCP 进程未连接。'))
    if (signal?.aborted) return Promise.reject(new Error('MCP 请求已取消。'))
    const id = this.nextId++
    const timeoutMs = this.config.timeoutMs ?? 30000

    return new Promise((resolve, reject) => {
      const onAbort = () => {
        const entry = this.pending.get(id)
        if (!entry) return
        clearTimeout(entry.timer)
        this.pending.delete(id)
        reject(new Error('MCP 请求已取消。'))
      }
      signal?.addEventListener('abort', onAbort, { once: true })

      const timer = setTimeout(() => {
        signal?.removeEventListener('abort', onAbort)
        this.pending.delete(id)
        reject(new Error(`MCP 请求 ${method} 超时（${timeoutMs}ms）。`))
      }, timeoutMs)

      this.pending.set(id, {
        resolve: (value) => { signal?.removeEventListener('abort', onAbort); resolve(value) },
        reject: (err) => { signal?.removeEventListener('abort', onAbort); reject(err) },
        timer
      })

      const payload = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n'
      try {
        this.child!.stdin.write(payload, 'utf8')
      } catch (error) {
        clearTimeout(timer)
        signal?.removeEventListener('abort', onAbort)
        this.pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
    })
  }

  private handleStdout(chunk: Buffer): void {
    this.buffer = Buffer.concat([this.buffer, chunk])
    while (this.buffer.length > 0) {
      // Support Content-Length framed messages if a server emits them
      if (this.buffer.subarray(0, 15).toString('ascii').toLowerCase().startsWith('content-length:')) {
        const sep = this.buffer.indexOf('\r\n\r\n')
        if (sep === -1) return
        const header = this.buffer.subarray(0, sep).toString('ascii')
        const match = /content-length:\s*(\d+)/i.exec(header)
        if (!match) {
          this.buffer = this.buffer.subarray(sep + 4)
          continue
        }
        const length = Number(match[1])
        const bodyStart = sep + 4
        if (this.buffer.length < bodyStart + length) return
        const body = this.buffer.subarray(bodyStart, bodyStart + length).toString('utf8')
        this.buffer = this.buffer.subarray(bodyStart + length)
        this.handleLine(body)
        continue
      }

      const newline = this.buffer.indexOf(0x0a)
      if (newline === -1) return
      const line = this.buffer.subarray(0, newline).toString('utf8').trim()
      this.buffer = this.buffer.subarray(newline + 1)
      if (line) this.handleLine(line)
    }
  }

  private handleLine(raw: string): void {
    let msg: JsonRpcResponse
    try {
      msg = JSON.parse(raw) as JsonRpcResponse
    } catch {
      return
    }
    if (typeof msg.id !== 'number') return
    const entry = this.pending.get(msg.id)
    if (!entry) return
    clearTimeout(entry.timer)
    this.pending.delete(msg.id)
    if (msg.error) {
      entry.reject(new Error(msg.error.message || `MCP 错误（code=${msg.error.code ?? -1}）`))
    } else {
      entry.resolve(msg.result)
    }
  }

  private failAll(error: Error): void {
    for (const [, entry] of this.pending) {
      clearTimeout(entry.timer)
      entry.reject(error)
    }
    this.pending.clear()
  }
}

export class HttpMcpClient implements McpClient {
  private nextId = 1
  private sessionId: string | null = null
  private initialized = false

  constructor(private config: McpServerConfig) {}

  async connect(signal?: AbortSignal): Promise<void> {
    if (this.initialized) return
    if (!this.config.url) throw new Error('MCP HTTP 缺少服务地址。')
    await this.rpc('initialize', {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: CLIENT_INFO
    }, signal)
    this.initialized = true
    try {
      await this.rpcNotification('notifications/initialized', {}, signal)
    } catch {
      /* Some stateless HTTP MCP servers do not accept notifications. */
    }
  }

  async listTools(signal?: AbortSignal): Promise<McpRemoteTool[]> {
    await this.connect(signal)
    const result = await this.rpc('tools/list', {}, signal) as { tools?: McpRemoteTool[] }
    return Array.isArray(result?.tools) ? result.tools.filter(t => t && typeof t.name === 'string') : []
  }

  async callTool(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<McpCallResult> {
    await this.connect(signal)
    const result = await this.rpc('tools/call', { name, arguments: args }, signal)
    return formatToolContent(result)
  }

  async close(): Promise<void> {
    this.initialized = false
    this.sessionId = null
  }

  private buildHeaders(): Record<string, string> {
    return {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...(this.config.headers ?? {}),
      ...(this.sessionId ? { 'Mcp-Session-Id': this.sessionId } : {})
    }
  }

  private async rpcNotification(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<void> {
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), Math.min(this.config.timeoutMs ?? 30000, 10000))
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    try {
      await fetch(this.config.url!, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({ jsonrpc: '2.0', method, params }),
        signal: combined
      })
    } finally {
      clearTimeout(timer)
    }
  }

  private async rpc(method: string, params: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const id = this.nextId++
    const timeoutMs = this.config.timeoutMs ?? 30000
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), timeoutMs)
    const combined = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal
    try {
      const response = await fetch(this.config.url!, {
        method: 'POST',
        headers: this.buildHeaders(),
        body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
        signal: combined
      })
      const sid = response.headers.get('mcp-session-id')
      if (sid) this.sessionId = sid
      if (!response.ok) {
        const text = (await response.text().catch(() => '')).slice(0, 300)
        throw new Error(`MCP HTTP ${response.status}${text ? `：${text}` : ''}`)
      }
      const contentType = response.headers.get('content-type') || ''
      const rawText = await response.text()
      let parsed: JsonRpcResponse | undefined
      if (contentType.includes('text/event-stream')) {
        for (const line of rawText.split(/\r?\n/)) {
          if (!line.startsWith('data:')) continue
          const data = line.slice(5).trim()
          if (!data || data === '[DONE]') continue
          try {
            const candidate = JSON.parse(data) as JsonRpcResponse
            if (candidate.id === id || candidate.result !== undefined || candidate.error) {
              parsed = candidate
              if (candidate.id === id) break
            }
          } catch { /* ignore partial */ }
        }
      } else {
        parsed = JSON.parse(rawText) as JsonRpcResponse
      }
      if (!parsed) throw new Error('MCP HTTP 返回了无效的 JSON-RPC 响应。')
      if (parsed.error) throw new Error(parsed.error.message || `MCP 错误（code=${parsed.error.code ?? -1}）`)
      return parsed.result
    } catch (error) {
      if (controller.signal.aborted) throw new Error(`MCP 请求 ${method} 超时（${timeoutMs}ms）。`)
      throw error instanceof Error ? error : new Error(String(error))
    } finally {
      clearTimeout(timer)
    }
  }
}

export function createMcpClient(config: McpServerConfig): McpClient {
  return config.transport === 'stdio' ? new StdioMcpClient(config) : new HttpMcpClient(config)
}
