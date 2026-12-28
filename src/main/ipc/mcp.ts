import { ipcMain } from 'electron'
import type { McpServerDraft } from '../../shared/mcp'
import { mcpService } from '../mcp'
import { registerDomain } from './registration'

export function registerMcpHandlers(): () => void {
  return registerDomain(ipcMain, ipc => {
    ipc.handle('mcp:list', () => mcpService.listStates())
    ipc.handle('mcp:save', (_event, draft: McpServerDraft) => mcpService.saveServer(draft))
    ipc.handle('mcp:remove', (_event, serverId: string) => mcpService.removeServer(String(serverId || '')))
    ipc.handle('mcp:test', (_event, serverId: string) => mcpService.testServer(String(serverId || '')))
    ipc.handle('mcp:refresh', (_event, serverId?: string) => mcpService.refresh(serverId ? String(serverId) : undefined))
  })
}
