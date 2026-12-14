import UpdateStatus from '../Updates/UpdateStatus'
import ProviderDiagnosticResults from './ProviderDiagnosticResults'
import { useState, useEffect, useCallback, useMemo, useRef } from 'react'
import { AppConfig, PaletteId, PluginInfo } from '../../shared/types'
import { DEFAULT_CONFIG } from '../../shared/constants'
import { DEFAULT_SOUL_MD, isAIConfigured } from '../../../../shared/config'
import type { AIModelListResult, ProviderDiagnostics } from '../../../../shared/ai'
import PluginSettingsTab from './PluginSettingsTab'
import ModelPicker from '../ModelPicker/ModelPicker'
import ToolsSettingsTab from './ToolsSettingsTab'
import MemorySettingsTab from './MemorySettingsTab'
import CapabilitySettingsTab from './CapabilitySettingsTab'
import ProviderProfilesCard from './ProviderProfilesCard'
import AssistantRoutines from '../Contacts/AssistantRoutines'
import { searchSettings, type SettingsSearchEntry } from './settings-search-index'
import brandMark from '../../assets/avatars/fish.png'
import './Settings.css'

const SOUL_HISTORY_STATE_KEY = 'soul-history'
const MAX_SOUL_VERSIONS = 30

const PALETTE_SWATCHES = [
  { id: 'neutral', label: '品牌蓝青（默认）', color: 'linear-gradient(135deg, #1490ff 0%, #00c9a7 58%, #ff7849 100%)' },
  { id: 'purple', label: '紫色', color: '#6c5ce7' },
  { id: 'pink', label: '粉色', color: '#d6336c' },
  { id: 'blue', label: '蓝色', color: '#2563eb' },
  { id: 'green', label: '绿色', color: '#15803d' },
  { id: 'orange', label: '橙色', color: '#c2410c' }
] as const satisfies ReadonlyArray<{ id: PaletteId; label: string; color: string }>

interface SoulVersion {
  id: string
  content: string
  createdAt: number
}

function parseSoulHistory(value: string | null): SoulVersion[] {
  if (!value) return []
  try {
    const parsed = JSON.parse(value)
    if (!Array.isArray(parsed)) return []
    return parsed.filter((item): item is SoulVersion => item && typeof item === 'object' && typeof item.id === 'string' && typeof item.content === 'string' && typeof item.createdAt === 'number').slice(0, MAX_SOUL_VERSIONS)
  } catch {
    return []
  }
}

function formatVersionTime(timestamp: number): string {
  return new Date(timestamp).toLocaleString()
}

function buildSoulDiff(before: string, after: string): string[] {
  const left = before.split('\n')
  const right = after.split('\n')
  const lines: string[] = []
  const total = Math.max(left.length, right.length)
  for (let index = 0; index < total; index += 1) {
    if (left[index] === right[index]) lines.push(`  ${left[index] ?? ''}`)
    else {
      if (left[index] !== undefined) lines.push(`- ${left[index]}`)
      if (right[index] !== undefined) lines.push(`+ ${right[index]}`)
    }
  }
  return lines
}

interface SettingsProps {
  onClose: () => void
  petVisible: boolean
  onPetVisibleChange: (visible: boolean) => void
  dragHandleProps?: React.HTMLAttributes<HTMLDivElement>
  initialNav?: string
  focusMemoryId?: string
  onOpenMemoryWorkspace?: () => void
  onOpenJournalWorkspace?: () => void
  active?: boolean
  embedded?: boolean
}

const NAV_ITEMS = [
  { key: 'ai', label: '连接 AI', icon: 'M4 7a4 4 0 018 0v1a2 2 0 012 2v4a2 2 0 01-2 2H2a2 2 0 01-2-2v-4a2 2 0 012-2V7z' },
  { key: 'tools', label: '操作权限', icon: 'tools' },
  { key: 'memory', label: '记忆中心', icon: 'memory' },
  { key: 'journal', label: '工作日志', icon: 'journal' },
  { key: 'capabilities', label: '能力中心', icon: 'capabilities' },
  { key: 'persona', label: '角色人格', icon: 'M7 1.5a3 3 0 013 3c0 2-3 4-3 4s-3-2-3-4a3 3 0 013-3z' },
  { key: 'general', label: '通用', icon: 'M7 1.5v2M7 10.5v2M1.5 7h2M10.5 7h2M3 3l1.4 1.4M9.6 9.6l1.4 1.4M11 3l-1.4 1.4M4.4 9.6L3 11' },
  { key: 'about', label: '关于', icon: 'M7 4v3M7 9.5v.5' }
]

export default function Settings({ onClose, petVisible, onPetVisibleChange, dragHandleProps, initialNav, focusMemoryId, onOpenMemoryWorkspace, onOpenJournalWorkspace, embedded = false, active = true }: SettingsProps) {
  const [config, setConfig] = useState<AppConfig>(DEFAULT_CONFIG)
  const [showKey, setShowKey] = useState(false)
  const [activeNav, setActiveNav] = useState<string>(initialNav || 'ai')
  const [visitedTabs, setVisitedTabs] = useState<Record<string, boolean>>({})
  useEffect(() => { setVisitedTabs(previous => previous[activeNav] ? previous : { ...previous, [activeNav]: true }) }, [activeNav])
  const [plugins, setPlugins] = useState<PluginInfo[]>([])
  const [appVersion, setAppVersion] = useState<string>('')
  const [searchHotkeyDraft, setSearchHotkeyDraft] = useState(DEFAULT_CONFIG.searchHotkey)
  const [hotkeyDraft, setHotkeyDraft] = useState(DEFAULT_CONFIG.hotkey)
  const [saveError, setSaveError] = useState('')
  const [saveStatus, setSaveStatus] = useState('')
  const [modelOptions, setModelOptions] = useState<string[]>([])
  const [modelFetchStatus, setModelFetchStatus] = useState<'idle' | 'loading' | 'ready' | 'unavailable'>('idle')
  const [providerCheck, setProviderCheck] = useState<AIModelListResult | null>(null)
  const [manualModelEntry, setManualModelEntry] = useState(false)
  const [diagnostics, setDiagnostics] = useState<ProviderDiagnostics | null>(null)
  const diagnosticEpoch = useRef(0)
  const [navQuery, setNavQuery] = useState('')
  const [soulHistory, setSoulHistory] = useState<SoulVersion[]>([])
  const [selectedSoulVersionId, setSelectedSoulVersionId] = useState('')
  const settingsNavRef = useRef<HTMLElement>(null)
  const settingsContentRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    settingsContentRef.current?.scrollTo({ top: 0 })
  }, [activeNav])

  const fetchAvailableModels = useCallback(async () => {
    const epoch = ++diagnosticEpoch.current
    setDiagnostics(null)
    setModelFetchStatus('loading')
    setSaveError('')
    setSaveStatus('正在保存 AI 配置…')
    try {
      const saved = await window.electronAPI.db.saveConfig({
        provider: config.provider,
        baseUrl: config.baseUrl,
        apiKey: config.apiKey,
        model: config.model
      })
      if (epoch !== diagnosticEpoch.current) return
      setConfig(saved)
      setSaveStatus('配置已保存，将用于下一次对话。')
      const result = await window.electronAPI.diagnoseProvider()
      if (epoch !== diagnosticEpoch.current) return
      setDiagnostics(result)
      setProviderCheck(result.modelList)
      if (result.modelList.baseUrlAdjusted) {
        setConfig((previous) => ({ ...previous, baseUrl: result.modelList.baseUrl }))
      }
      const availableModels = result.modelList.models
      setModelOptions(availableModels)
      setModelFetchStatus(result.modelList.ok ? 'ready' : 'unavailable')
      if (result.modelList.ok) setManualModelEntry(false)
    } catch (error) {
      if (epoch !== diagnosticEpoch.current) return
      setModelOptions([])
      setModelFetchStatus('unavailable')
      setSaveStatus('')
      setSaveError(error instanceof Error ? error.message : 'AI 配置保存失败')
    }
  }, [config.provider, config.baseUrl, config.apiKey, config.model])

  useEffect(() => {
    window.electronAPI.db.getConfig().then((loaded) => {
      setConfig(loaded)
      setHotkeyDraft(loaded.hotkey)
      setSearchHotkeyDraft(loaded.searchHotkey)
      window.electronAPI.db.getState(SOUL_HISTORY_STATE_KEY).then((value) => {
        const history = parseSoulHistory(value)
        if (history.length > 0) {
          setSoulHistory(history)
          setSelectedSoulVersionId((current) => current || history[Math.min(1, history.length - 1)].id)
          return
        }
        const initial: SoulVersion = { id: `${Date.now()}`, content: loaded.soulMd, createdAt: Date.now() }
        setSoulHistory([initial])
        setSelectedSoulVersionId(initial.id)
        void window.electronAPI.db.setState(SOUL_HISTORY_STATE_KEY, JSON.stringify([initial])).catch(() => { /* The persistent storage notice reports disk failures. */ })
      }).catch(() => {})
    })
    window.electronAPI.plugin.getPlugins().then(setPlugins)
    window.electronAPI.getAppVersion().then(setAppVersion)

    return window.electronAPI.onConfigChanged(setConfig)
  }, [])

  const pluginNavItems = plugins
    .filter((p) => p.hasAuth)
    .map((p) => ({
      key: `plugin-${p.id}`,
      label: p.name,
      icon: p.icon || '🔌'
    }))

  const allNavItems = [
    ...NAV_ITEMS.filter(item => item.key !== 'about'),
    ...pluginNavItems,
    ...NAV_ITEMS.filter(item => item.key === 'about')
  ]
  const filteredNavItems = useMemo(() => {
    const query = navQuery.trim().toLocaleLowerCase()
    if (!query) return allNavItems
    return allNavItems.filter((item) => item.label.toLocaleLowerCase().includes(query))
  }, [allNavItems, navQuery])
  const settingsResults = useMemo(() => searchSettings(navQuery), [navQuery])

  const handleSearchResultSelect = useCallback((entry: SettingsSearchEntry) => {
    if (entry.nav === 'journal') { if (onOpenJournalWorkspace) onOpenJournalWorkspace(); else void window.electronAPI.journal.open(); return }
    if (entry.nav === 'memory' && onOpenMemoryWorkspace) {
      onOpenMemoryWorkspace()
      return
    }
    setActiveNav(entry.nav)
    if (!entry.fieldId) return
    // Wait for the target pane to mount, then scroll to the exact control
    // and flash it so the user sees where the setting lives.
    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        const target = document.getElementById(entry.fieldId as string)
        if (!target) return
        const flashTarget = target.closest('.settings-field') ?? target
        flashTarget.scrollIntoView({ block: 'center', behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' })
        flashTarget.classList.add('settings-field-flash')
        window.setTimeout(() => flashTarget.classList.remove('settings-field-flash'), 1600)
        if (target instanceof HTMLElement && typeof target.focus === 'function') target.focus({ preventScroll: true })
      })
    })
  }, [onOpenMemoryWorkspace, onOpenJournalWorkspace])

  const handleNavKeyDown = (event: React.KeyboardEvent<HTMLButtonElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const buttons = Array.from(settingsNavRef.current?.querySelectorAll<HTMLButtonElement>('[data-settings-nav]') || [])
    const currentIndex = buttons.indexOf(event.currentTarget)
    if (currentIndex < 0 || buttons.length === 0) return
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? buttons.length - 1
        : event.key === 'ArrowDown'
          ? (currentIndex + 1) % buttons.length
          : (currentIndex - 1 + buttons.length) % buttons.length
    buttons[nextIndex]?.focus()
  }

  const handleNavSearchKeyDown = (event: React.KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'Enter') {
      if (settingsResults.length > 0) {
        event.preventDefault()
        handleSearchResultSelect(settingsResults[0])
      }
      return
    }
    if (event.key !== 'Escape') return
    if (!navQuery) return
    event.preventDefault()
    event.stopPropagation()
    setNavQuery('')
  }

  const save = async (patch: Partial<AppConfig>) => {
    const updated = { ...config, ...patch }
    setConfig(updated)
    setSaveError('')
    setSaveStatus('正在保存…')
    if (patch.provider !== undefined || patch.baseUrl !== undefined || patch.apiKey !== undefined || patch.model !== undefined || patch.thinkingDisabledModels !== undefined) {
      diagnosticEpoch.current++
      setDiagnostics(null)
      setModelFetchStatus('idle')
    }
    if (patch.provider || patch.baseUrl !== undefined || patch.apiKey !== undefined) {
      setModelOptions([])
      setModelFetchStatus('idle')
      setProviderCheck(null)
      setDiagnostics(null)
      setManualModelEntry(false)
    }
    try {
      const saved = await window.electronAPI.db.saveConfig(patch)
      setConfig(saved)
      setHotkeyDraft(saved.hotkey)
      setSearchHotkeyDraft(saved.searchHotkey)
      setSaveStatus('配置已保存，将用于下一次对话。')
    } catch (error) {
      const current = await window.electronAPI.db.getConfig()
      setConfig(current)
      setHotkeyDraft(current.hotkey)
      setSearchHotkeyDraft(current.searchHotkey)
      setSaveStatus('')
      setSaveError(error instanceof Error ? error.message : '设置保存失败')
    }
  }

  const saveSoulVersion = useCallback(async (content: string) => {
    const trimmed = content
    const latest = soulHistory[0]
    if (latest?.content === trimmed) {
      await save({ soulMd: trimmed })
      return
    }
    const next: SoulVersion[] = [{ id: `${Date.now()}`, content: trimmed, createdAt: Date.now() }, ...soulHistory].slice(0, MAX_SOUL_VERSIONS)
    setSoulHistory(next)
    await window.electronAPI.db.setState(SOUL_HISTORY_STATE_KEY, JSON.stringify(next))
    await save({ soulMd: trimmed })
  }, [save, soulHistory])

  const configuredModelValid = providerCheck?.ok
    ? providerCheck.models.includes(config.model)
    : null
  const aiConfigured = isAIConfigured(config)
  const selectedSoulVersion = soulHistory.find((version) => version.id === selectedSoulVersionId) || null
  const soulDiff = selectedSoulVersion ? buildSoulDiff(selectedSoulVersion.content, config.soulMd) : []

  return (
    <div className="settings-panel">
      {!embedded && <div className="settings-header chat-panel-drag-handle" {...dragHandleProps}>
        <span className="settings-title">设置</span>
        <button className="settings-close" onClick={onClose} aria-label="关闭设置">&times;</button>
      </div>}

      <div className="settings-body">
        <nav ref={settingsNavRef} className="settings-nav" aria-label="设置分类">
          <label className="settings-nav-search search-field" data-filled={Boolean(navQuery)}>
            <svg className="search-field-icon" width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
              <circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/>
            </svg>
            <input
              value={navQuery}
              onChange={(event) => setNavQuery(event.target.value)}
              onKeyDown={handleNavSearchKeyDown}
              placeholder="搜索"
              aria-label="搜索设置"
            />
          </label>
          {navQuery.trim() && (
            <div className="settings-search-results" role="listbox" aria-label="设置项搜索结果">
              {settingsResults.map((entry) => (
                <button
                  key={`${entry.nav}:${entry.label}`}
                  type="button"
                  role="option"
                  aria-selected="false"
                  className="settings-search-result"
                  onClick={() => handleSearchResultSelect(entry)}
                >
                  <span className="settings-search-result-label">{entry.label}</span>
                  <span className="settings-search-result-nav">{entry.navLabel}</span>
                </button>
              ))}
              {settingsResults.length === 0 && filteredNavItems.length === 0 && (
                <span className="settings-nav-empty">没有匹配项</span>
              )}
            </div>
          )}
          <div className="settings-nav-list">
          {(() => {
            const visibleNavItems = filteredNavItems.filter(item => !embedded || !['memory', 'journal'].includes(item.key))
            const coreKeys = new Set(['ai', 'tools', 'memory', 'journal', 'capabilities'])
            let renderedDivider = false
            const hasCore = visibleNavItems.some((item) => coreKeys.has(item.key))
            const hasPersonal = visibleNavItems.some((item) => !coreKeys.has(item.key))
            return visibleNavItems.map((item) => {
              const showDivider = hasCore && hasPersonal && !renderedDivider && !coreKeys.has(item.key)
              if (showDivider) renderedDivider = true
              return (
                <div key={item.key} className="settings-nav-item-wrap">
                  {showDivider && <div className="settings-nav-divider" role="separator" aria-hidden="true" />}
                  <button
                    type="button"
                    data-settings-nav
                    className={`settings-nav-item${activeNav === item.key ? ' active' : ''}`}
                    title={item.key === 'memory' ? '打开记忆工作区（与主导航「记忆」同一入口）' : item.key === 'journal' ? '打开工作日志工作区（与主导航「活动」同一入口）' : undefined}
                    onClick={() => {
                      if (item.key === 'journal') { if (onOpenJournalWorkspace) onOpenJournalWorkspace(); else void window.electronAPI.journal.open() }
                      else if (item.key === 'memory' && onOpenMemoryWorkspace) onOpenMemoryWorkspace()
                      else setActiveNav(item.key)
                    }}
                    onKeyDown={handleNavKeyDown}
                    aria-current={activeNav === item.key ? 'page' : undefined}
                  >
                    {item.key.startsWith('plugin-') ? (
                      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        <path d="M6 2.5v2M10 2.5v2M3.5 6h9M4.5 6v6.5h7V6M6 12.5v1M10 12.5v1" />
                        <path d="M5 4.5h6a2 2 0 012 2v1H3v-1a2 2 0 012-2z" />
                      </svg>
                    ) : (
                      <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="1.3" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        {item.key === 'ai' && <><rect x="2" y="3" width="10" height="9" rx="2"/><circle cx="5" cy="7.5" r="1"/><circle cx="9" cy="7.5" r="1"/><path d="M5 3V1.5M9 3V1.5"/></>}
                        {item.key === 'tools' && <><path d="M3 3.5h8v7H3z"/><path d="M5 1.5v2M9 1.5v2M5 10.5v2M9 10.5v2M1.5 5h1.5M11 5h1.5M1.5 9h1.5M11 9h1.5"/></>}
                        {item.key === 'memory' && <><path d="M4 3.5a3 3 0 016 0v7a3 3 0 01-6 0z"/><path d="M5.5 6h3M5.5 8.5h3"/></>}
                        {item.key === 'journal' && <><rect x="3" y="1.5" width="8" height="11" rx="1"/><path d="M5 4h4M5 7h4M5 10h2"/></>}
                        {item.key === 'capabilities' && <><circle cx="7" cy="7" r="2"/><path d="M7 1.5v2M7 10.5v2M1.5 7h2M10.5 7h2M3 3l1.4 1.4M9.6 9.6l1.4 1.4M11 3l-1.4 1.4M4.4 9.6L3 11"/></>}
                        {item.key === 'persona' && <><circle cx="7" cy="5" r="2.5"/><path d="M2.5 12c.7-2.3 2.2-3.5 4.5-3.5s3.8 1.2 4.5 3.5"/></>}
                        {item.key === 'general' && <><circle cx="7" cy="7" r="2"/><path d={item.icon}/></>}
                        {item.key === 'about' && <><circle cx="7" cy="7" r="5.5"/><path d={item.icon}/></>}
                      </svg>
                    )}
                    <span>{item.label}</span>
                  </button>
                </div>
              )
            })
          })()}
          </div>
          {filteredNavItems.length === 0 && !navQuery.trim() && <span className="settings-nav-empty">没有匹配项</span>}
        </nav>

        <div ref={settingsContentRef} className="settings-content">
          {activeNav === 'ai' && (
            <div className="settings-pane">
              <div className="settings-pane-heading">
                <h2>连接 AI</h2>
                <p>配置用于对话的服务地址、凭据和默认模型。</p>
              </div>
              <div className="settings-card">
                {!aiConfigured && <div className="settings-required-notice" role="alert"><strong>需要完成 AI 配置</strong><span>ChouYu 不提供默认服务。Base URL、API Key 和模型全部填写后才能使用对话。</span></div>}
                <div className="settings-field">
                <label htmlFor="settings-provider">服务类型</label>
                <select
                  id="settings-provider"
                  value={config.provider}
                  onChange={(e) => save({ provider: e.target.value as 'openai' | 'claude' })}
                >
                  <option value="openai">OpenAI 兼容</option>
                  <option value="claude">Claude</option>
                </select>
              </div>
              <div className="settings-field">
                <label htmlFor="settings-base-url">Base URL（必填）</label>
                <input
                  id="settings-base-url"
                  type="text"
                  value={config.baseUrl}
                  onChange={(e) => { setConfig((prev) => ({ ...prev, baseUrl: e.target.value })); setSaveStatus('修改后移出输入框即可保存。') }}
                  onBlur={() => { void save({ baseUrl: config.baseUrl }) }}
                  placeholder="https://api.openai.com/v1"
                />
              </div>
              <div className="settings-field">
                <label htmlFor="settings-api-key">API Key（必填）</label>
                <div className="settings-key-row">
                  <input
                    id="settings-api-key"
                    type={showKey ? 'text' : 'password'}
                    value={config.apiKey}
                    onChange={(e) => { setConfig((prev) => ({ ...prev, apiKey: e.target.value })); setSaveStatus('修改后移出输入框即可保存。') }}
                    onBlur={() => { void save({ apiKey: config.apiKey }) }}
                    placeholder="sk-..."
                  />
                  <button type="button" className="app-button settings-key-toggle" onClick={() => setShowKey(!showKey)} aria-label={showKey ? '隐藏 API Key' : '显示 API Key'}>
                    {showKey ? '隐藏' : '显示'}
                  </button>
                </div>
              </div>
              <div className="settings-field">
                <label htmlFor="settings-model">默认模型（必填）</label>
                <div className="settings-model-row">
                  {modelOptions.length > 0 && !manualModelEntry ? (
                    <ModelPicker
                      id="settings-model"
                      value={config.model}
                      models={modelOptions}
                      status={modelFetchStatus === 'idle' ? 'unavailable' : modelFetchStatus}
                      statusMessage={providerCheck?.message}
                      onChange={(model) => { void save({ model }) }}
                      onRefresh={() => { void fetchAvailableModels() }}
                      onManualRequest={() => setManualModelEntry(true)}
                      variant="field"
                      placement="top"
                      invalid={configuredModelValid === false}
                      describedBy="settings-model-help"
                    />
                  ) : (
                    <div className="settings-model-manual">
                      <input
                        id="settings-model"
                        type="text"
                        value={config.model}
                        onChange={(e) => { setConfig((prev) => ({ ...prev, model: e.target.value })); setSaveStatus('修改后移出输入框即可保存。') }}
                        onBlur={() => { void save({ model: config.model }) }}
                        placeholder="手动输入模型名"
                        aria-describedby="settings-model-help"
                        aria-invalid={configuredModelValid === false}
                      />
                      {modelOptions.length > 0 && (
                        <button
                          type="button"
                          className="app-button settings-model-mode-btn"
                          onClick={() => setManualModelEntry(false)}
                        >返回列表</button>
                      )}
                    </div>
                  )}
                  <button
                    type="button"
                    className="app-button settings-fetch-btn"
                    onClick={() => { void fetchAvailableModels() }}
                    disabled={modelFetchStatus === 'loading'}
                  >
                    {modelFetchStatus === 'loading' ? '对话检测中…' : '测试连接与对话'}
                  </button>
                </div>
                <div id="settings-model-help" className="settings-model-status" role="status">
                  {modelFetchStatus === 'idle' && '测试会发送一条简短对话验证当前模型，可能产生少量用量，不包含聊天历史。'}
                  {modelFetchStatus === 'ready' && `列表返回 ${modelOptions.length} 个模型；对话可用性以实际测试为准。`}
                  {modelFetchStatus === 'unavailable' && (providerCheck?.message || '未获取到模型，请检查配置。')}
                </div>
                {providerCheck && (
                  <div
                    className={`settings-provider-check ${providerCheck.ok ? (configuredModelValid ? 'success' : 'warning') : 'error'}`}
                    role={providerCheck.ok ? 'status' : 'alert'}
                    aria-live="polite"
                  >
                    <span className="settings-provider-check-icon" aria-hidden="true">
                      {providerCheck.ok ? (configuredModelValid ? '✓' : '!') : '×'}
                    </span>
                    <span>
                      <strong>{providerCheck.ok ? `服务连接正常 · ${providerCheck.models.length} 个模型` : '连接检测失败'}</strong>
                      <span>{providerCheck.message}</span>
                      {providerCheck.ok && configuredModelValid === false && (
                        <span>模型列表未包含“{config.model}”；实际可用性以对话诊断为准。</span>
                      )}
                    </span>
                  </div>
                )}
                {diagnostics && <ProviderDiagnosticResults diagnostics={diagnostics} />}
                <div className="settings-save-status" role="status" aria-live="polite">
                  {saveStatus || '设置会自动保存，并在下一次对话时生效。'}
                </div>
              </div>
              <ProviderProfilesCard />
              </div>
            </div>
          )}

          {activeNav === 'persona' && (
            <div className="settings-pane settings-persona-pane">
              <div className="settings-pane-heading">
                <h2>角色人格</h2>
                <p>定义 ChouYu 的性格、语气和回复风格。</p>
              </div>
              <div className="settings-card settings-persona-card">
                <div className="settings-field">
                <label htmlFor="settings-soul">SOUL.md 人格设定</label>
                <div id="settings-soul-help" className="settings-help">保存后会立即应用到下一次 AI 对话。</div>
                <button
                  type="button"
                  className="app-button settings-secondary-btn"
                  onClick={() => { setConfig((prev) => ({ ...prev, soulMd: DEFAULT_SOUL_MD })); void saveSoulVersion(DEFAULT_SOUL_MD) }}
                >恢复默认人格</button>
                <textarea
                  id="settings-soul"
                  className="settings-soul-editor"
                  value={config.soulMd}
                  onChange={(e) => setConfig((prev) => ({ ...prev, soulMd: e.target.value }))}
                  onBlur={() => { void saveSoulVersion(config.soulMd) }}
                  aria-describedby="settings-soul-help"
                />
                <div className="settings-soul-history">
                  <strong>SOUL.md 版本历史（{soulHistory.length}）</strong>
                  <div className="settings-soul-history-panel">
                    <label>
                      对比版本
                      <select value={selectedSoulVersionId} onChange={(event) => setSelectedSoulVersionId(event.target.value)}>
                        {soulHistory.map((version) => <option key={version.id} value={version.id}>{formatVersionTime(version.createdAt)}</option>)}
                      </select>
                    </label>
                    {selectedSoulVersion && (
                      <pre className="settings-soul-diff" aria-label="SOUL.md 版本差异">
                        {soulDiff.length > 0 ? soulDiff.map((line, index) => (
                          <span
                            key={index}
                            className={line.startsWith('+ ') ? 'is-add' : line.startsWith('- ') ? 'is-del' : 'is-ctx'}
                          >{line}</span>
                        )) : '当前版本与所选版本没有差异。'}
                      </pre>
                    )}
                  </div>
                </div>
              </div>
              </div>
            </div>
          )}

          {(visitedTabs.tools || activeNav === 'tools') && <div hidden={activeNav !== 'tools'}>
            <ToolsSettingsTab active={active && activeNav === 'tools'}
              globalEnabled={config.aiToolsEnabled}
              onGlobalChange={(enabled) => { void save({ aiToolsEnabled: enabled }) }}
              permissionMode={config.toolPermissionMode}
              onPermissionModeChange={(mode) => { void save({ toolPermissionMode: mode }) }}
            />
          </div>}

          {(visitedTabs.memory || activeNav === 'memory') && <div hidden={activeNav !== 'memory'}>
            <MemorySettingsTab active={active && activeNav === 'memory'}
              enabled={config.memoryEnabled}
              onEnabledChange={(enabled) => { void save({ memoryEnabled: enabled }) }}
              config={config}
              onSaveConfig={save}
              focusMemoryId={focusMemoryId}
            />
          </div>}

          {(visitedTabs.capabilities || activeNav === 'capabilities') && <div hidden={activeNav !== 'capabilities'}>
            <CapabilitySettingsTab active={active && activeNav === 'capabilities'}
              config={config}
              onSave={save}
              onNavigate={(section) => setActiveNav(section)}
            />
          </div>}

          {activeNav === 'general' && (
            <div className="settings-pane">
              <div className="settings-pane-heading">
                <h2>通用</h2>
                <p>调整启动行为、宠物显示和常用快捷键。</p>
              </div>
              <div className="settings-card">
              <div className="settings-field settings-field-row">
                <div>
                  <label htmlFor="settings-pet-visible">显示桌面悬浮宠物</label>
                  <div className="settings-help">关闭后仍可通过托盘菜单打开聊天窗口。</div>
                </div>
                <label className="settings-switch">
                  <input
                    id="settings-pet-visible"
                    type="checkbox"
                    aria-label="显示桌面悬浮宠物"
                    checked={petVisible}
                    onChange={(event) => onPetVisibleChange(event.target.checked)}
                  />
                  <span className="settings-switch-slider" />
                </label>
              </div>
              <div className="settings-field settings-field-row">
                <label>开机自启</label>
                <label className="settings-switch">
                  <input
                    id="settings-autostart"
                    type="checkbox"
                    aria-label="开机自启"
                    checked={config.autoStart}
                    onChange={(e) => {
                      const enabled = e.target.checked
                      void save({ autoStart: enabled })
                    }}
                  />
                  <span className="settings-switch-slider" />
                </label>
              </div>
              <div className="settings-field">
                <label htmlFor="settings-pet-size">宠物大小 <span className="settings-field-value">{config.petSize}px</span></label>
                <div className="settings-pet-size-control">
                  <input
                    id="settings-pet-size"
                    type="range"
                    min="40"
                    max="160"
                    step="8"
                    value={config.petSize}
                    style={{ '--range-progress': `${((config.petSize - 40) / 120) * 100}%` } as React.CSSProperties}
                    onChange={(e) => setConfig((prev) => ({ ...prev, petSize: Number(e.target.value) }))}
                    onPointerUp={() => { void save({ petSize: config.petSize }) }}
                    onKeyUp={() => { void save({ petSize: config.petSize }) }}
                    onBlur={() => { void save({ petSize: config.petSize }) }}
                    aria-valuetext={`${config.petSize} 像素`}
                  />
                  <div className="settings-pet-size-scale" aria-hidden="true"><span>40px</span><span>160px</span></div>
                </div>
              </div>
              <div className="settings-field">
                <label id="settings-theme-label">外观主题</label>
                <div className="settings-theme-options" role="radiogroup" aria-labelledby="settings-theme-label">
                  {([
                    ['system', '跟随系统'],
                    ['light', '浅色'],
                    ['dark', '深色']
                  ] as const).map(([value, label]) => (
                    <button
                      key={value}
                      type="button"
                      role="radio"
                      aria-checked={config.theme === value}
                      className={`settings-theme-option${config.theme === value ? ' active' : ''}`}
                      onClick={() => { void save({ theme: value }) }}
                    >
                      <svg className="settings-theme-icon" width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                        {value === 'system' ? (
                          <>
                            <rect x="2" y="2.5" width="12" height="8.5" rx="1.5" />
                            <path d="M5.5 13.5h5M8 11v2.5" />
                          </>
                        ) : value === 'light' ? (
                          <>
                            <circle cx="8" cy="8" r="3" />
                            <path d="M8 1.5v1.5M8 13v1.5M1.5 8H3M13 8h1.5M3.4 3.4l1.1 1.1M11.5 11.5l1.1 1.1M12.6 3.4l-1.1 1.1M4.5 11.5l-1.1 1.1" />
                          </>
                        ) : (
                          <path d="M13 9.8A5.5 5.5 0 0 1 6.2 3a5.5 5.5 0 1 0 6.8 6.8Z" />
                        )}
                      </svg>
                      <span>{label}</span>
                    </button>
                  ))}
                </div>
                <div className="settings-help">「跟随系统」会随 Windows 亮暗模式自动切换。</div>
              </div>
              <div className="settings-field">
                <label id="settings-palette-label">配色主题</label>
                <div className="settings-palette-options" role="radiogroup" aria-labelledby="settings-palette-label">
                  {PALETTE_SWATCHES.map(({ id, label, color }) => (
                    <button
                      key={id}
                      type="button"
                      role="radio"
                      aria-checked={config.palette === id}
                      aria-label={label}
                      title={label}
                      className={`settings-palette-swatch${config.palette === id ? ' active' : ''}`}
                      onClick={() => { void save({ palette: id }) }}
                    >
                      <span className="settings-palette-dot" style={{ background: color }} aria-hidden="true" />
                      <span className="settings-palette-name">{label}</span>
                    </button>
                  ))}
                </div>
                <div className="settings-help">切换界面与宠物的主题色，与亮暗模式自由组合。</div>
              </div>
              <div className="settings-field settings-field-row">
                <label htmlFor="settings-hotkey">唤出面板</label>
                <div className="settings-hotkey-row">
                  <input
                    id="settings-hotkey"
                    type="text"
                    value={hotkeyDraft}
                    onChange={(e) => setHotkeyDraft(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter') void save({ hotkey: hotkeyDraft }) }}
                    aria-describedby="settings-hotkey-help"
                  />
                  <button type="button" className="app-button settings-secondary-btn" onClick={() => { void save({ hotkey: hotkeyDraft }) }}>应用</button>
                </div>
              </div>
              <div id="settings-hotkey-help" className="settings-help">示例：Alt+Space、CommandOrControl+Shift+Y</div>
              <div className="settings-field">
                <label htmlFor="settings-search-hotkey">全局搜索快捷键</label>
                <div className="settings-hotkey-row settings-search-hotkey-row">
                  <input id="settings-search-hotkey" value={searchHotkeyDraft} maxLength={128} placeholder="CommandOrControl+K" aria-describedby="settings-search-hotkey-help"
                    onChange={event => setSearchHotkeyDraft(event.target.value)} onKeyDown={event => { if (event.key === 'Enter') void save({ searchHotkey: searchHotkeyDraft }) }} />
                  <button type="button" className="app-button settings-secondary-btn" onClick={() => { void save({ searchHotkey: searchHotkeyDraft }) }}>应用</button>
                  <button type="button" className="app-button settings-secondary-btn" onClick={() => { void save({ searchHotkey: DEFAULT_CONFIG.searchHotkey }) }}>恢复默认</button>
                </div>
                <div id="settings-search-hotkey-help" className="settings-help">在应用面板内生效。默认 Ctrl+K（Mac 为 ⌘K），支持如 Alt+K、CommandOrControl+Shift+K；留空应用可关闭。</div>
              </div>
              </div>

              <div className="settings-section-title">ChouYu 的陪伴与提醒</div>
              <div className="settings-help">问候、回来提示和休息提醒由 ChouYu 发到聊天。每日问候在当天首次活跃时发送。下方可配置定时提醒和联系人晨间总结，与 ChouYu 聊天中的“任务”同步。</div>
              <div className="settings-card settings-toggle-card">
              <div className="settings-field settings-field-row">
                <label htmlFor="settings-proactive-greeting">开机问好</label>
                <label className="settings-switch">
                  <input
                    id="settings-proactive-greeting"
                    type="checkbox"
                    aria-label="开机问好"
                    checked={config.proactiveGreeting}
                    onChange={(e) => save({ proactiveGreeting: e.target.checked })}
                  />
                  <span className="settings-switch-slider" />
                </label>
              </div>
              <div className="settings-field settings-field-row">
                <label htmlFor="settings-proactive-return">回来时打招呼</label>
                <label className="settings-switch"><input id="settings-proactive-return" type="checkbox" aria-label="回来时打招呼" checked={config.proactiveReturn} onChange={e => save({ proactiveReturn: e.target.checked })} /><span className="settings-switch-slider" /></label>
              </div>
              <div className="settings-field settings-field-row">
                <label htmlFor="settings-proactive-rest">休息提醒</label>
                <label className="settings-switch">
                  <input
                    id="settings-proactive-rest"
                    type="checkbox"
                    aria-label="休息提醒"
                    checked={config.proactiveRestReminder}
                    onChange={(e) => save({ proactiveRestReminder: e.target.checked })}
                  />
                  <span className="settings-switch-slider" />
                </label>
              </div>
              <div className="settings-field settings-field-row">
                <label htmlFor="settings-task-notifications">任务系统通知（仍保留聊天提醒）</label>
                <label className="settings-switch">
                  <input
                    id="settings-task-notifications"
                    type="checkbox"
                    aria-label="任务到期通知"
                    checked={config.taskNotifications !== false}
                    onChange={(e) => save({ taskNotifications: e.target.checked })}
                  />
                  <span className="settings-switch-slider" />
                </label>
              </div>
              <div className="settings-field settings-field-row">
                <label htmlFor="settings-clipboard-watch">剪贴板感知</label>
                <label className="settings-switch">
                  <input
                    id="settings-clipboard-watch"
                    type="checkbox"
                    aria-label="剪贴板感知"
                    checked={config.clipboardWatch}
                    onChange={(e) => save({ clipboardWatch: e.target.checked })}
                  />
                  <span className="settings-switch-slider" />
                </label>
              </div>
              <div className="settings-field settings-field-row">
                <div>
                  <label>AI 工具调用</label>
                  <div className="settings-help">当前{config.aiToolsEnabled ? '已开启' : '已关闭'}，可在「操作权限」中统一管理总开关与授权模式。</div>
                </div>
                <button type="button" className="app-button settings-secondary-btn" onClick={() => setActiveNav('tools')}>前往操作权限</button>
              </div>
              </div>
            </div>
          )}

          {activeNav === 'general' && <div id="settings-assistant-routines"><AssistantRoutines active={active} /></div>}

          {activeNav === 'about' && (
            <div className="settings-pane settings-about-pane">
              <div className="settings-about-logo">
                <img src={brandMark} alt="ChouYu" width="56" height="56" draggable={false} />
              </div>
              <div className="settings-about-name">ChouYu</div>
              <div className="settings-about-version">v{appVersion}</div>
              <div className="settings-about-desc">你的桌面 AI 宠物助手</div>
              <div id="settings-about-update"><UpdateStatus /></div>
            </div>
          )}

          {activeNav.startsWith('plugin-') && (() => {
            const pluginId = activeNav.replace('plugin-', '')
            const plugin = plugins.find((p) => p.id === pluginId)
            if (!plugin) return null
            return <PluginSettingsTab plugin={plugin} />
          })()}
        </div>
      </div>
      {saveError && <div className="settings-error" role="alert">{saveError}</div>}
    </div>
  )
}
