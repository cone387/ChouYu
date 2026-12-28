import type { IpcRenderer } from 'electron'
import type { McpAPI, McpServerDraft } from '../../shared/mcp'

export function createMcpBridge(ipcRenderer: IpcRenderer): { mcp: McpAPI } {
  return {
    mcp: {
      list: () => ipcRenderer.invoke('mcp:list'),
      save: (draft: McpServerDraft) => ipcRenderer.invoke('mcp:save', draft),
      remove: (serverId: string) => ipcRenderer.invoke('mcp:remove', serverId),
      test: (serverId: string) => ipcRenderer.invoke('mcp:test', serverId),
      refresh: (serverId?: string) => ipcRenderer.invoke('mcp:refresh', serverId)
    }
  }
}
