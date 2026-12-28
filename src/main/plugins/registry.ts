import type { LoginResult, PluginContext, PluginDefinition, PluginInfo, PluginMessageData } from './types'
import { bbtalkPlugin } from './bbtalk'

/** 已注册内置插件列表 */
const BUILTIN_PLUGINS: PluginDefinition[] = [bbtalkPlugin]

export interface PluginRegistryOptions {
  plugins?: PluginDefinition[]
  state?: PluginContext
}

export class PluginRegistry {
  private readonly definitions: PluginDefinition[]
  private stateStore: PluginContext
  private plugins: Map<string, PluginDefinition> = new Map()
  private contexts: Map<string, PluginContext> = new Map()

  constructor(options: PluginRegistryOptions = {}) {
    this.definitions = options.plugins ?? BUILTIN_PLUGINS
    const fallback = new Map<string, string>()
    this.stateStore = options.state ?? {
      getState: (key: string) => fallback.get(key) ?? null,
      setState: (key: string, value: string) => { fallback.set(key, value) }
    }
  }

  /** 注入持久化状态端口（在主进程装配根注册，避免插件域反向耦合 database） */
  configureStateStore(state: PluginContext): void {
    this.stateStore = state
  }

  /** 同步注册插件与上下文（IPC 通道统一由 src/main/ipc/plugins.ts 注册） */
  register(): void {
    this.checkCommandConflicts()
    this.plugins.clear()
    this.contexts.clear()

    for (const plugin of this.definitions) {
      const context = this.createContext(plugin.id)
      this.contexts.set(plugin.id, context)
      this.plugins.set(plugin.id, plugin)
      plugin.attachContext?.(context)
    }
  }

  /** 异步初始化插件（init 可能涉及网络请求等） */
  async initializePlugins(): Promise<void> {
    for (const plugin of this.getPlugins()) {
      if (plugin.init) {
        try {
          await plugin.init(this.contexts.get(plugin.id))
        } catch (err) {
          console.error(`[Plugin] ${plugin.id} init failed:`, err)
        }
      }
    }
  }

  /** 释放所有插件持有的后台定时器或资源 */
  disposePlugins(): void {
    for (const plugin of this.getPlugins()) {
      try {
        void plugin.dispose?.()
      } catch (err) {
        console.error(`[Plugin] ${plugin.id} dispose failed:`, err)
      }
    }
  }

  getPlugins(): PluginDefinition[] {
    return Array.from(this.plugins.values())
  }

  getPlugin(id: string): PluginDefinition | undefined {
    return this.plugins.get(id)
  }

  getPluginInfos(): PluginInfo[] {
    return this.getPlugins().map((p) => ({
      id: p.id,
      command: p.command,
      name: p.name,
      description: p.description,
      icon: this.stateStore.getState(`plugin:${p.id}:customIcon`) || p.icon,
      inputPlaceholder: p.inputPlaceholder,
      requiresContent: p.requiresContent,
      feedToPet: p.feedToPet,
      hasAuth: !!p.authMethods && p.authMethods.length > 0,
      authMethods: p.authMethods
    }))
  }

  async executeById(pluginId: string, content: string): Promise<PluginMessageData> {
    const plugin = this.getPlugin(pluginId)
    if (!plugin) throw new Error(`插件不存在：${pluginId}`)
    return this.executePlugin(plugin, content)
  }

  async login(pluginId: string, credentials: Record<string, string>): Promise<LoginResult> {
    const plugin = this.getPlugin(pluginId)
    if (!plugin?.login) throw new Error(`插件不支持登录：${pluginId}`)
    return plugin.login(credentials)
  }

  async logout(pluginId: string): Promise<void> {
    const plugin = this.getPlugin(pluginId)
    if (!plugin?.logout) throw new Error(`插件不支持登出：${pluginId}`)
    await plugin.logout()
  }

  isAuthenticated(pluginId: string): boolean {
    const plugin = this.getPlugin(pluginId)
    return plugin?.isAuthenticated ? plugin.isAuthenticated() : false
  }

  private checkCommandConflicts(): void {
    const commands = new Map<string, string>()
    const ids = new Set<string>()
    for (const plugin of this.definitions) {
      if (ids.has(plugin.id)) {
        throw new Error(`[Plugin] Duplicate plugin id: "${plugin.id}"`)
      }
      ids.add(plugin.id)
      if (commands.has(plugin.command)) {
        throw new Error(
          `[Plugin] Command conflict: "/${plugin.command}" is registered by both "${commands.get(plugin.command)}" and "${plugin.id}"`
        )
      }
      commands.set(plugin.command, plugin.id)
    }
  }

  private createContext(pluginId: string): PluginContext {
    return {
      getState: (key: string) => this.stateStore.getState(`plugin:${pluginId}:${key}`),
      setState: (key: string, value: string) => this.stateStore.setState(`plugin:${pluginId}:${key}`, value)
    }
  }

  private async executePlugin(plugin: PluginDefinition, content: string): Promise<PluginMessageData> {
    if (plugin.authMethods && plugin.authMethods.length > 0 && plugin.isAuthenticated && !plugin.isAuthenticated()) {
      return {
        pluginId: plugin.id,
        pluginName: plugin.name,
        pluginIcon: plugin.icon,
        ok: false,
        message: `请先在设置中登录 ${plugin.name}`,
        inputContent: content
      }
    }

    if (plugin.requiresContent && !content.trim()) {
      return {
        pluginId: plugin.id,
        pluginName: plugin.name,
        pluginIcon: plugin.icon,
        ok: false,
        message: `请输入内容：/${plugin.command} ${plugin.description}`,
        inputContent: content
      }
    }

    try {
      const result = await plugin.execute(content)
      return {
        pluginId: plugin.id,
        pluginName: plugin.name,
        pluginIcon: plugin.icon,
        ok: true,
        message: result.message,
        inputContent: content,
        detail: result.detail,
        actions: result.actions
      }
    } catch (err: unknown) {
      const message = err instanceof Error ? err.message : String(err)
      return {
        pluginId: plugin.id,
        pluginName: plugin.name,
        pluginIcon: plugin.icon,
        ok: false,
        message: `插件执行出错：${message}`,
        inputContent: content
      }
    }
  }
}

export const pluginRegistry = new PluginRegistry()
