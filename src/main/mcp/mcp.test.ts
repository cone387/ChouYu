import { describe, expect, it } from 'vitest'
import { createServer } from 'node:http'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { MCP_MASK_SENTINEL, validateMcpServerDraft } from '../../shared/mcp'
import { McpService } from './service'

const STDIO_MOCK_SCRIPT = `
let buf = '';
process.stdin.setEncoding('utf8');
process.stdin.on('data', chunk => {
  buf += chunk;
  let idx;
  while ((idx = buf.indexOf('\\n')) !== -1) {
    const line = buf.slice(0, idx).trim();
    buf = buf.slice(idx + 1);
    if (!line) continue;
    const msg = JSON.parse(line);
    if (msg.method === 'initialize') {
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} }, serverInfo: { name: 'mock-stdio', version: '1.0' } } }) + '\\n');
    } else if (msg.method === 'tools/list') {
      process.stdout.write(JSON.stringify({
        jsonrpc: '2.0',
        id: msg.id,
        result: {
          tools: [
            { name: 'read_note', description: 'Read a note', inputSchema: { type: 'object', properties: { slug: { type: 'string' } }, required: ['slug'] }, annotations: { readOnlyHint: true } },
            { name: 'write_note', description: 'Write a note', inputSchema: { type: 'object', properties: { slug: { type: 'string' }, body: { type: 'string' } }, required: ['slug', 'body'] } }
          ]
        }
      }) + '\\n');
    } else if (msg.method === 'tools/call') {
      const { name, arguments: args } = msg.params;
      if (name === 'read_note') {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'note:' + args.slug + ':env=' + (process.env.DEMO_API_KEY || '') }] } }) + '\\n');
      } else {
        process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { content: [{ type: 'text', text: 'saved:' + args.slug }] } }) + '\\n');
      }
    }
  }
});
`

function memoryStorage() {
  let value: string | null = null
  return {
    read: () => value,
    write: (next: string) => { value = next },
    raw: () => value
  }
}

describe('MCP client & service with per-contact authorization', () => {
  it('connects to a real stdio MCP process, enforces secret masking, classifies risk, and isolates contacts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'chouyu-mcp-stdio-'))
    const scriptPath = join(dir, 'mock-mcp.cjs')
    writeFileSync(scriptPath, STDIO_MOCK_SCRIPT, 'utf8')
    const storage = memoryStorage()
    const service = new McpService(storage)
    try {
      const states = await service.saveServer({
        id: 'notes-stdio',
        name: '本地笔记',
        transport: 'stdio',
        command: process.execPath,
        args: [scriptPath],
        env: { DEMO_API_KEY: 'super-secret-token-123', PUBLIC_MODE: '1' },
        enabled: true
      })
      expect(states).toHaveLength(1)
      expect(states[0].status).toBe('connected')
      expect(states[0].tools).toHaveLength(2)
      expect(states[0].config.env?.DEMO_API_KEY).toBe(MCP_MASK_SENTINEL)
      expect(states[0].config.env?.PUBLIC_MODE).toBe('1')
      expect(states[0].config.maskedEnvKeys).toEqual(['DEMO_API_KEY'])

      // Re-saving with masked sentinel preserves the real secret
      await service.saveServer({
        ...states[0].config,
        name: '本地笔记服务'
      })

      // Unauthorized contact receives zero MCP tools
      expect(await service.getToolsForServers([])).toEqual([])
      expect(await service.getToolsForServers(['other-server'])).toEqual([])

      // Authorized contact receives scoped tools with conservative risk & confirmation
      const tools = await service.getToolsForServers(['notes-stdio'])
      expect(tools.map(t => t.name)).toEqual(['mcp_notes_stdio_read_note', 'mcp_notes_stdio_write_note'])
      expect(tools[0].risk).toBe('read')
      expect(tools[0].requiresConfirmation).toBe(true)
      expect(tools[0].source).toBe('mcp')
      expect(tools[1].risk).toBe('write')
      expect(tools[1].requiresConfirmation).toBe(true)

      const res = await tools[0].execute({ slug: 'roadmap' }, {} as never)
      expect(res.content).toBe('note:roadmap:env=super-secret-token-123')
    } finally {
      await service.dispose()
      rmSync(dir, { recursive: true, force: true })
    }
  }, 15000)

  it('connects to an HTTP JSON-RPC MCP server including SSE response and session header', async () => {
    let seenSession = ''
    let seenAuth = ''
    const server = createServer(async (req, res) => {
      const chunks: Buffer[] = []
      for await (const c of req) chunks.push(c)
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8'))
      seenAuth = String(req.headers.authorization || '')
      if (req.headers['mcp-session-id']) seenSession = String(req.headers['mcp-session-id'])

      if (body.method === 'notifications/initialized') {
        res.writeHead(204).end()
        return
      }
      if (body.method === 'initialize') {
        res.writeHead(200, { 'Content-Type': 'application/json', 'Mcp-Session-Id': 'sess-42' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { protocolVersion: '2024-11-05', capabilities: { tools: {} } } }))
        return
      }
      if (body.method === 'tools/list') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' })
        res.end(`data: ${JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { tools: [{ name: 'ping', description: 'Ping service', inputSchema: { type: 'object', properties: { msg: { type: 'string' } } }, annotations: { readOnlyHint: true } }] } })}\n\n`)
        return
      }
      if (body.method === 'tools/call') {
        res.writeHead(200, { 'Content-Type': 'application/json' })
        res.end(JSON.stringify({ jsonrpc: '2.0', id: body.id, result: { content: [{ type: 'text', text: `pong:${body.params.arguments.msg}` }] } }))
      }
    })
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const port = (server.address() as { port: number }).port
    const service = new McpService(memoryStorage())
    try {
      const states = await service.saveServer({
        id: 'remote-http',
        name: '远程测试',
        transport: 'http',
        url: `http://127.0.0.1:${port}/mcp`,
        headers: { Authorization: 'Bearer top-secret' },
        enabled: true
      })
      expect(states[0].status).toBe('connected')
      expect(states[0].config.headers?.Authorization).toBe(MCP_MASK_SENTINEL)
      const tools = await service.getToolsForServers(['remote-http'])
      expect(tools).toHaveLength(1)
      const output = await tools[0].execute({ msg: 'hello' }, {} as never)
      expect(output.content).toBe('pong:hello')
      expect(seenSession).toBe('sess-42')
      expect(seenAuth).toBe('Bearer top-secret')
    } finally {
      await service.dispose()
      await new Promise<void>(resolve => server.close(() => resolve()))
    }
  })

  it('rejects malformed URLs and invalid server IDs', () => {
    expect(() => validateMcpServerDraft({ name: 'bad', transport: 'http', url: 'ftp://example.com' })).toThrow()
    expect(() => validateMcpServerDraft({ name: 'bad', transport: 'http', url: 'https://user:pass@example.com' })).toThrow()
    expect(() => validateMcpServerDraft({ id: '../escape', name: 'bad', transport: 'stdio', command: 'node' })).toThrow()
  })
})
