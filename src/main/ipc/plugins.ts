import { ipcMain } from 'electron'
import { pluginRegistry } from '../plugins/registry'
import { registerDomain } from './registration'

export function registerPluginHandlers(): () => void {
  return registerDomain(ipcMain, ipc => {
    for (const plugin of pluginRegistry.getPlugins()) {
      ipc.handle(`plugin:${plugin.id}:execute`, (_event, content: string) =>
        pluginRegistry.executeById(plugin.id, content)
      )
      if (plugin.login) {
        ipc.handle(`plugin:${plugin.id}:login`, (_event, credentials: Record<string, string>) =>
          pluginRegistry.login(plugin.id, credentials)
        )
      }
      if (plugin.logout) {
        ipc.handle(`plugin:${plugin.id}:logout`, () => pluginRegistry.logout(plugin.id))
      }
      if (plugin.isAuthenticated) {
        ipc.handle(`plugin:${plugin.id}:is-authenticated`, () => pluginRegistry.isAuthenticated(plugin.id))
      }
    }

    ipc.handle('plugin:get-plugins', () => pluginRegistry.getPluginInfos())
  })
}
