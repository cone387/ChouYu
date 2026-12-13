/**
 * Settings field-level search index.
 *
 * Each entry maps a user-facing setting to its nav pane (`nav`), the pane
 * label (`navLabel`), and an optional DOM anchor (`fieldId`) used to scroll
 * to and flash the exact control after navigation. `keywords` carry synonyms
 * so queries like “自启” or “快捷键” hit fields whose visible label differs.
 */
export interface SettingsSearchEntry {
  nav: string
  navLabel: string
  label: string
  keywords: string[]
  fieldId?: string
}

export const SETTINGS_SEARCH_INDEX: SettingsSearchEntry[] = [
  { nav: 'journal', navLabel: '工作日志', label: '活动记录与时间线', keywords: ['日志', '记录', '暂停', '排除应用', '保留期限', 'journal'] },
  // 连接 AI
  { nav: 'ai', navLabel: '连接 AI', label: '服务类型', keywords: ['provider', 'openai', 'claude', 'ai 提供者'], fieldId: 'settings-provider' },
  { nav: 'ai', navLabel: '连接 AI', label: 'Base URL', keywords: ['接口地址', 'api 地址', 'endpoint'], fieldId: 'settings-base-url' },
  { nav: 'ai', navLabel: '连接 AI', label: 'API Key', keywords: ['密钥', '凭据', 'token'], fieldId: 'settings-api-key' },
  { nav: 'ai', navLabel: '连接 AI', label: '默认模型', keywords: ['model', '模型选择', '测试连接'], fieldId: 'settings-model' },
  // 操作权限
  { nav: 'tools', navLabel: '操作权限', label: 'AI 工具调用', keywords: ['工具开关', 'tool', 'ai 工具'], fieldId: 'settings-tools-global' },
  { nav: 'tools', navLabel: '操作权限', label: '操作权限模式', keywords: ['权限', '逐次确认', '自动授权', '工具授权模式', '手动确认', '自动审核', '完全访问'], fieldId: 'settings-tools-permission' },
  // 记忆中心
  { nav: 'memory', navLabel: '记忆中心', label: '记忆总开关', keywords: ['长期记忆', 'memory'] },
  { nav: 'memory', navLabel: '记忆中心', label: '记忆引擎', keywords: ['mem0', 'sqlite', '远程同步'] },
  { nav: 'memory', navLabel: '记忆中心', label: '向量检索', keywords: ['embedding', '语义搜索', '嵌入'] },
  { nav: 'memory', navLabel: '记忆中心', label: '记忆生命周期', keywords: ['容量上限', 'ttl', '过期', '清理'] },
  { nav: 'memory', navLabel: '记忆中心', label: '主题聚类', keywords: ['cluster', '摘要压缩', '合并'] },
  // 能力中心
  { nav: 'capabilities', navLabel: '能力中心', label: '记忆引擎能力', keywords: ['记忆引擎', '能力插件', 'sqlite', 'mem0'], fieldId: 'settings-capabilities-memory-engine' },
  { nav: 'capabilities', navLabel: '能力中心', label: 'Embedding 与检索', keywords: ['embedding', '关键词检索', '语义向量', '截图', 'ocr'], fieldId: 'settings-capabilities-embedding' },
  // 角色人格
  { nav: 'persona', navLabel: '角色人格', label: 'SOUL.md 人格设定', keywords: ['性格', '语气', 'prompt', '提示词'], fieldId: 'settings-soul' },
  // 通用
  { nav: 'general', navLabel: '通用', label: '显示桌面悬浮宠物', keywords: ['隐藏宠物', '悬浮窗'], fieldId: 'settings-pet-visible' },
  { nav: 'general', navLabel: '通用', label: '开机自启', keywords: ['自动启动', '登录启动', 'autostart'], fieldId: 'settings-autostart' },
  { nav: 'general', navLabel: '通用', label: '宠物大小', keywords: ['尺寸', '缩放'], fieldId: 'settings-pet-size' },
  { nav: 'general', navLabel: '通用', label: '外观主题', keywords: ['深色', '浅色', '暗夜', 'dark', 'light', '亮暗'], fieldId: 'settings-theme-label' },
  { nav: 'general', navLabel: '通用', label: '配色主题', keywords: ['配色', '主题色', '换色', 'palette'], fieldId: 'settings-palette-label' },
  { nav: 'general', navLabel: '通用', label: '全局搜索快捷键', keywords: ['搜索', '快捷键', 'hotkey', '通讯录', '任务'], fieldId: 'settings-search-hotkey' },
  { nav: 'general', navLabel: '通用', label: '唤出面板', keywords: ['快捷键', 'hotkey', '呼出'], fieldId: 'settings-hotkey' },
  { nav: 'general', navLabel: '通用', label: '开机问好', keywords: ['问候', '主动打招呼'], fieldId: 'settings-proactive-greeting' },
  { nav: 'general', navLabel: '通用', label: 'ChouYu 的助手任务与晨间总结', keywords: ['chouyu', '丑鱼', '助手', '联系人', '晨报', '早上', '每天', '问好', '回来', '休息', '定时提醒', '长期安排'], fieldId: 'settings-assistant-routines' },
  { nav: 'general', navLabel: '通用', label: '休息提醒', keywords: ['久坐提醒', '健康'], fieldId: 'settings-proactive-rest' },
  { nav: 'general', navLabel: '通用', label: '回来时打招呼', keywords: ['欢迎回来', '主动提醒'], fieldId: 'settings-proactive-return' },
  { nav: 'general', navLabel: '通用', label: '任务系统通知', keywords: ['任务提醒', '到期通知'], fieldId: 'settings-task-notifications' },
  { nav: 'general', navLabel: '通用', label: '剪贴板感知', keywords: ['复制', 'clipboard'], fieldId: 'settings-clipboard-watch' },
  // 关于
  { nav: 'about', navLabel: '关于', label: '检查更新', keywords: ['版本', '升级', 'update'], fieldId: 'settings-about-update' }
]

export function searchSettings(query: string, index: SettingsSearchEntry[] = SETTINGS_SEARCH_INDEX): SettingsSearchEntry[] {
  const q = query.trim().toLocaleLowerCase()
  if (!q) return []
  return index.filter((entry) =>
    entry.label.toLocaleLowerCase().includes(q)
    || entry.navLabel.toLocaleLowerCase().includes(q)
    || entry.keywords.some((keyword) => keyword.toLocaleLowerCase().includes(q))
  )
}
