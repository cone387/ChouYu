import ContactCardHighlights from './ContactCardHighlights'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ASSISTANT_CHARACTER_ID, DEFAULT_CHARACTER_ID, INDUSTRIES, INDUSTRY_LABELS, type CharacterStats } from '../../../../shared/characters'
import { DEFAULT_PROFILE_ID, type AppConfig, type ResolvedProviderProfile } from '../../../../shared/config'
import type { SessionWorkspace } from '../../shared/types'
import CharacterAvatar from '../CharacterAvatar/CharacterAvatar'
import { BUILTIN_AVATARS, builtinAvatar, avatarDraftIdentity } from '../CharacterAvatar/builtinAvatars'
import { ContactAgentPanel, type ContactAgentTab } from './ContactAgentPanel'
import ContactWorkToolbar from '../ChatPanel/ContactWorkToolbar'
import ContactCardStats from './ContactCardStats'
import { useContactsDashboard } from './useContactsDashboard'
import { compareMetrics } from './contactMetrics'
import './Contacts.css'
import type { HarnessEngine } from '../../../../shared/harness'

interface ContactsViewProps {
  active: boolean
  config: AppConfig
  focusCharacterId?: string | null
  onFocusConsumed?: () => void
  detailOnly?: boolean
  onDismiss?: () => void
  onOpenChat: (characterId: string) => void
  onDeleted: (workspace: SessionWorkspace) => void
}

interface FormState {
  harnessEngine: HarnessEngine
  backgroundHarnessEngine: HarnessEngine
  revision?: string
  id: string | null
  name: string
  avatar: string
  category: string
  soulMd: string
  providerProfileId: string
  model: string
}

type CategoryFilter = 'all' | 'other' | string
type SortKey = 'pinyin' | 'popular' | 'recent' | 'tokens' | 'tasks'

const EMPTY_FORM: FormState = { id: null, name: '', avatar: '', category: '', soulMd: '', providerProfileId: DEFAULT_PROFILE_ID, model: '', harnessEngine: 'native', backgroundHarnessEngine: 'native' }

const PINYIN_COLLATOR = new Intl.Collator('zh-Hans-CN-u-co-pinyin', { sensitivity: 'base' })

function sortByName(a: CharacterStats, b: CharacterStats): number {
  return PINYIN_COLLATOR.compare(a.name, b.name)
}

function compareBySort(a: CharacterStats, b: CharacterStats, key: SortKey): number {
  if (key === 'popular') return b.sessionCount - a.sessionCount || sortByName(a, b)
  if (key === 'recent') return (b.lastActiveAt || 0) - (a.lastActiveAt || 0) || sortByName(a, b)
  return sortByName(a, b)
}

function defaultServiceLabel(config: Pick<AppConfig, 'provider'>): string {
  return `全局默认 · ${config.provider === 'claude' ? 'Claude' : 'OpenAI 兼容'}`
}

const SORT_OPTIONS: readonly { value: SortKey; label: string }[] = [
  { value: 'pinyin', label: '拼音' },
  { value: 'popular', label: '最热' },
  { value: 'recent', label: '最新' },
  { value: 'tokens', label: 'Token 消耗' },
  { value: 'tasks', label: '任务数量' }
]


type PanelRect = { left: number; top: number; width: number; height: number | null }
type ResizeEdge = 'n' | 's' | 'e' | 'w'

interface ResizableModalProps {
  initialWidth: number
  initialHeight?: number
  minWidth: number
  minHeight: number
  className: string
  role: string
  label: string
  dataAttributes?: Record<string, string>
  children: ReactNode
}

/** 居中模态：默认内容自适应高度；拖上/下/左/右边框自然拉伸，不用右下角把手。 */
function ResizableModal({ initialWidth, initialHeight, minWidth, minHeight, className, role, label, dataAttributes, children }: ResizableModalProps) {
  const panelRef = useRef<HTMLDivElement>(null)
  const dragRef = useRef<{ edge: ResizeEdge; x: number; y: number; base: { left: number; top: number; width: number; height: number } } | null>(null)
  const [rect, setRect] = useState<PanelRect | null>(null)

  useLayoutEffect(() => {
    const panel = panelRef.current
    const parent = panel?.offsetParent as HTMLElement | null
    if (!panel || !parent) return
    const width = Math.min(initialWidth, parent.clientWidth - 16)
    panel.style.width = `${width}px`
    const naturalHeight = initialHeight ?? panel.offsetHeight
    const capped = naturalHeight > parent.clientHeight - 16
    setRect({
      left: Math.round((parent.clientWidth - width) / 2),
      top: Math.round((parent.clientHeight - Math.min(naturalHeight, parent.clientHeight - 16)) / 2),
      width,
      height: capped ? parent.clientHeight - 16 : initialHeight ?? null
    })
  }, [initialWidth, initialHeight])

  // Async Agent content and workspace resizing must remain inside the viewport.
  useEffect(() => {
    const panel = panelRef.current
    const parent = panel?.offsetParent as HTMLElement | null
    if (!panel || !parent) return
    const observer = new ResizeObserver(() => {
      if (!panel.getClientRects().length || !parent.clientHeight || !panel.offsetHeight) return
      setRect((current) => {
        if (!current) return current
        const width = Math.min(current.width, Math.max(1, parent.clientWidth - 16))
        const height = current.height === null ? null : Math.min(current.height, Math.max(1, parent.clientHeight - 16))
        const left = Math.max(8, Math.min(current.left, parent.clientWidth - width - 8))
        const top = current.height === null ? Math.max(8, Math.round((parent.clientHeight - panel.offsetHeight) / 2)) : Math.max(8, Math.min(current.top, parent.clientHeight - panel.offsetHeight - 8))
        return top === current.top && left === current.left && width === current.width && height === current.height ? current : { left, top, width, height }
      })
    })
    observer.observe(panel)
    observer.observe(parent)
    return () => observer.disconnect()
  }, [rect?.width])

  const beginDrag = (edge: ResizeEdge) => (event: React.PointerEvent<HTMLDivElement>) => {
    const panel = panelRef.current
    const parent = panel?.offsetParent as HTMLElement | null
    if (!panel || !parent || event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      edge,
      x: event.clientX,
      y: event.clientY,
      base: {
        left: rect?.left ?? panel.offsetLeft,
        top: rect?.top ?? panel.offsetTop,
        width: rect?.width ?? panel.offsetWidth,
        height: rect?.height ?? panel.offsetHeight
      }
    }
  }

  const dragMove = (event: React.PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    const panel = panelRef.current
    const parent = panel?.offsetParent as HTMLElement | null
    if (!drag || !panel || !parent) return
    const dx = event.clientX - drag.x
    const dy = event.clientY - drag.y
    let { left, top, width, height } = drag.base
    if (drag.edge === 'e') width = Math.max(minWidth, Math.min(drag.base.width + dx, parent.clientWidth - drag.base.left - 8))
    if (drag.edge === 'w') {
      width = Math.max(minWidth, Math.min(drag.base.width - dx, drag.base.left + drag.base.width - 8))
      left = drag.base.left + drag.base.width - width
    }
    if (drag.edge === 's') height = Math.max(minHeight, Math.min(drag.base.height + dy, parent.clientHeight - drag.base.top - 8))
    if (drag.edge === 'n') {
      height = Math.max(minHeight, Math.min(drag.base.height - dy, drag.base.top + drag.base.height - 8))
      top = drag.base.top + drag.base.height - height
    }
    setRect({ left, top, width, height })
  }

  const endDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    if (!dragRef.current) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  return <div className="contacts-scrim" role="presentation">
    <div ref={panelRef} className={className} role={role} aria-modal="true" aria-label={label}
      {...dataAttributes}
      style={{ ...(rect ? { left: rect.left, top: rect.top, width: rect.width, height: rect.height ?? undefined } : {}), minWidth: `min(${minWidth}px, calc(100% - 16px))`, maxWidth: 'calc(100% - 16px)', maxHeight: 'calc(100% - 16px)' }}>
      {children}
      {(['n', 's', 'e', 'w'] as const).map((edge) => (
        <div key={edge} className={`contacts-resize contacts-resize-${edge}`} aria-hidden="true"
          onPointerDown={beginDrag(edge)} onPointerMove={dragMove} onPointerUp={endDrag} onPointerCancel={endDrag} />
      ))}
    </div>
  </div>
}

function ContactMenu({ character, active, onEdit, onDelete }: {
  character: CharacterStats
  active: boolean
  onEdit: () => void
  onDelete: () => void
}) {
  const [open, setOpen] = useState(false)
  const rootRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)

  useEffect(() => { if (!active) setOpen(false) }, [active])
  useEffect(() => {
    if (!open) return
    rootRef.current?.querySelector<HTMLButtonElement>('[role="menuitem"]')?.focus()
    const outside = (event: PointerEvent) => {
      if (!rootRef.current?.contains(event.target as Node)) setOpen(false)
    }
    const escape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopPropagation()
      setOpen(false)
      triggerRef.current?.focus()
    }
    document.addEventListener('pointerdown', outside)
    window.addEventListener('keydown', escape, true)
    return () => {
      document.removeEventListener('pointerdown', outside)
      window.removeEventListener('keydown', escape, true)
    }
  }, [open])

  const choose = (action: () => void) => {
    setOpen(false)
    triggerRef.current?.focus()
    action()
  }

  return <div className="contacts-card-menu" ref={rootRef}
    onBlur={(event) => { if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOpen(false) }}>
    <button ref={triggerRef} type="button" className="contacts-menu-trigger" data-contacts-menu={character.id}
      aria-label={`${character.name}的更多操作`} title="更多操作" aria-haspopup="menu" aria-expanded={open}
      aria-controls={open ? `contact-menu-${character.id}` : undefined}
      onClick={() => setOpen((value) => !value)}
      onKeyDown={(event) => {
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') { event.preventDefault(); setOpen(true) }
      }}>
      <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
        <circle cx="3" cy="8" r="1.5" /><circle cx="8" cy="8" r="1.5" /><circle cx="13" cy="8" r="1.5" />
      </svg>
    </button>
    {open && <div className="contacts-menu-popover" id={`contact-menu-${character.id}`} role="menu" aria-label={`${character.name}的操作`}
      onKeyDown={(event) => {
        if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
        event.preventDefault()
        const items = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')]
        const index = items.indexOf(document.activeElement as HTMLButtonElement)
        const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
        items[next]?.focus()
      }}>
      {character.id !== ASSISTANT_CHARACTER_ID && <button type="button" role="menuitem" data-contacts-menu-edit={character.id} onClick={() => choose(onEdit)}>编辑</button>}
      {!character.builtIn && <button type="button" role="menuitem" className="danger" data-contacts-menu-delete={character.id} onClick={() => choose(onDelete)}>删除</button>}
    </div>}
  </div>
}

export default function ContactsView({ active, config, focusCharacterId, onFocusConsumed, detailOnly = false, onDismiss, onOpenChat, onDeleted }: ContactsViewProps) {
  const [characters, setCharacters] = useState<CharacterStats[]>([])
  const [directoryLoaded, setDirectoryLoaded] = useState(false)
  const [directoryError, setDirectoryError] = useState('')
  const [profiles, setProfiles] = useState<ResolvedProviderProfile[]>([])
  const [query, setQuery] = useState('')
  const [category, setCategory] = useState<CategoryFilter>('all')
  const [modelFilter, setModelFilter] = useState('all')
  const [sort, setSort] = useState<SortKey>('pinyin')
  const [sortDirection, setSortDirection] = useState<'asc' | 'desc'>('asc')
  const stableOrder = useRef<{ key: string; ids: string[] }>({ key: '', ids: [] })
  const { data: dashboard, error: dashboardError } = useContactsDashboard(active && !detailOnly)
  const [detail, setDetail] = useState<CharacterStats | null>(null)
  const [expandedTab, setExpandedTab] = useState<ContactAgentTab | null>(null)
  const [detailTab, setDetailTab] = useState<ContactAgentTab>('overview')
  useEffect(() => { setDetailTab('overview') }, [detail?.id])
  useEffect(() => { setExpandedTab(null) }, [detail?.id])
  const [form, setForm] = useState<FormState | null>(null)
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [models, setModels] = useState<string[]>([])
  const [modelStatus, setModelStatus] = useState('')
  const [confirmDelete, setConfirmDelete] = useState<CharacterStats | null>(null)

  const refresh = useCallback(() => {
    void window.electronAPI.characters.list().then(items => {
      setCharacters(items); setDirectoryLoaded(true); setDirectoryError('')
    }).catch(() => setDirectoryError('联系人读取失败，请重新读取。'))
    void window.electronAPI.providerProfiles.list().then(setProfiles).catch(() => {})
  }, [])

  useEffect(() => {
    if (!active) return
    refresh()
    return window.electronAPI.characters.onChanged(refresh)
  }, [active, refresh])

  // 聊天页信息条请求详情：打开对应角色后消费焦点，再次点击可重新触发。
  // 角色列表异步加载，找不到时先等待，加载完成后依赖变化会再次进入。
  // 助手可查看详情，但不提供编辑入口。
  useEffect(() => {
    if (!active || !focusCharacterId) return
    const character = characters.find((item) => item.id === focusCharacterId)
    if (!character) return
    setDetail(character)
    onFocusConsumed?.()
  }, [active, focusCharacterId, characters, onFocusConsumed])

  useEffect(() => {
    if (detailOnly && !focusCharacterId && !detail && !form && !confirmDelete) onDismiss?.()
  }, [detailOnly, focusCharacterId, detail, form, confirmDelete, onDismiss])

  const assistant = characters.find((character) => character.id === DEFAULT_CHARACTER_ID)

  const distinctModels = useMemo(
    () => [...new Set(characters.map((character) => character.id === DEFAULT_CHARACTER_ID || !character.model ? config.model : character.model).filter(Boolean))]
      .sort((a, b) => a.localeCompare(b)),
    [characters, config.model])

  // 行业 tab：只列出已有角色的行业，顺序固定；未归类的角色落在「其他」。
  const industryTabs = useMemo(
    () => INDUSTRIES.filter((industry) => characters.some((character) => character.category === industry.id)),
    [characters])

  const filtered = useMemo(() => {
    const normalized = query.trim().toLowerCase()
    const ordered = characters
      .filter((character) => character.id !== ASSISTANT_CHARACTER_ID && character.id !== DEFAULT_CHARACTER_ID)
      .filter((character) => category === 'all'
        || (category === 'other' ? !character.category : character.category === category))
      .filter((character) => modelFilter === 'all' || (character.id === DEFAULT_CHARACTER_ID || !character.model ? config.model : character.model) === modelFilter)
      .filter((character) => !normalized
        || character.name.toLowerCase().includes(normalized)
        || (character.id === DEFAULT_CHARACTER_ID || !character.model ? config.model : character.model).toLowerCase().includes(normalized))
      .sort((a, b) => sort === 'tokens' || sort === 'tasks'
        ? compareMetrics(dashboard?.contacts[a.id]?.summary, dashboard?.contacts[b.id]?.summary, `${sort}-${sortDirection}`) || sortByName(a, b)
        : compareBySort(a, b, sort) * (sort === 'pinyin' ? sortDirection === 'asc' ? 1 : -1 : sortDirection === 'desc' ? 1 : -1))
    const key = JSON.stringify([query, category, modelFilter, sort, sortDirection])
    if (stableOrder.current.key !== key) stableOrder.current = { key, ids: ordered.map(item => item.id) }
    else stableOrder.current.ids = [...stableOrder.current.ids.filter(id => ordered.some(item => item.id === id)), ...ordered.filter(item => !stableOrder.current.ids.includes(item.id)).map(item => item.id)]
    const ranks = new Map(stableOrder.current.ids.map((id, rank) => [id, rank]))
    return ordered.sort((a, b) => ranks.get(a.id)! - ranks.get(b.id)!)
  }, [characters, query, category, modelFilter, sort, dashboard, sortDirection, config.model])

  const profileNameOf = useCallback((character: CharacterStats): string => {
    const id = character.id === DEFAULT_CHARACTER_ID ? DEFAULT_PROFILE_ID : character.providerProfileId
    if (id === DEFAULT_PROFILE_ID) return defaultServiceLabel(config)
    const profile = profiles.find((item) => item.id === id)
    return profile?.name ?? '未找到服务配置'
  }, [profiles, config.provider])

  const openForm = useCallback((character?: CharacterStats) => {
    setError('')
    setModels([])
    setModelStatus('')
    if (!character) {
      setForm({ ...EMPTY_FORM, providerProfileId: profiles[0]?.id ?? DEFAULT_PROFILE_ID })
      return
    }
    setForm({
      id: character.id,
      harnessEngine: character.harnessEngine ?? 'native',
      backgroundHarnessEngine: character.backgroundHarnessEngine ?? 'native',
      revision: character.profileRevision,
      name: character.name,
      avatar: character.avatar,
      category: character.category,
      soulMd: character.id === DEFAULT_CHARACTER_ID ? config.soulMd : character.soulMd,
      providerProfileId: character.id === DEFAULT_CHARACTER_ID ? DEFAULT_PROFILE_ID : character.providerProfileId,
      model: character.id === DEFAULT_CHARACTER_ID ? config.model : character.model
    })
  }, [profiles, config])

  const loadModels = useCallback(async () => {
    if (!form) return
    setBusy(true)
    setModelStatus('正在获取模型列表…')
    try {
      const result = await window.electronAPI.characters.fetchModels(form.providerProfileId)
      setModels(result.models)
      setModelStatus(result.ok ? `获取到 ${result.models.length} 个模型` : result.message)
    } catch (loadError) {
      setModels([])
      setModelStatus(loadError instanceof Error ? loadError.message : '获取模型列表失败。')
    } finally {
      setBusy(false)
    }
  }, [form])

  const saveForm = useCallback(async () => {
    if (!form) return
    setBusy(true)
    setError('')
    try {
      const draft = { ...form, avatar: avatarDraftIdentity(form).avatar }
      if (form.id) await window.electronAPI.characters.update(form.id, draft)
      else await window.electronAPI.characters.create(draft)
      setForm(null)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '保存失败，请重试。')
    } finally {
      setBusy(false)
    }
  }, [form])

  const deleteCharacter = useCallback(async () => {
    if (!confirmDelete) return
    setBusy(true)
    try {
      const workspace = await window.electronAPI.characters.remove(confirmDelete.id)
      onDeleted(workspace)
      setConfirmDelete(null)
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : '删除失败，请重试。')
    } finally {
      setBusy(false)
    }
  }, [confirmDelete, onDeleted])

  // 捕获阶段拦截 Escape，避免冒泡到 ChatPanel 把整个面板收起。
  useEffect(() => {
    if (!active || (!detail && !form && !confirmDelete && !(detailOnly && focusCharacterId))) return
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return
      // Native task/skill dialogs own Escape; keep the contact detail underneath.
      if (document.querySelector('dialog[open]:not([aria-modal="false"])')) return
      event.preventDefault()
      event.stopPropagation()
      if (expandedTab) setExpandedTab(null)
      else if (form) setForm(null)
      else if (confirmDelete) setConfirmDelete(null)
      else if (!detail && detailOnly) onDismiss?.()
      else setDetail(null)
    }
    window.addEventListener('keydown', closeOnEscape, true)
    return () => window.removeEventListener('keydown', closeOnEscape, true)
  }, [active, detail, form, confirmDelete, expandedTab, detailOnly, focusCharacterId, onDismiss])

  const detailProfile = detail && (
    <section className="contacts-profile-details" aria-label="人设">
      <div className="contacts-detail-soul">{(detail.id === DEFAULT_CHARACTER_ID ? config.soulMd : detail.soulMd) || '尚未设置人设'}</div>
    </section>
  )

  return <div className={detailOnly ? 'contacts-view contacts-view-overlay' : 'contacts-view'} data-contacts-root>
    {detailOnly && !detail && focusCharacterId && <ResizableModal className="contacts-detail" role="dialog" label="联系人详情"
      initialWidth={480} minWidth={280} minHeight={160} dataAttributes={{ 'data-contact-load-dialog': '' }}>
      <div className="contacts-detail-body">
        <h3>联系人详情</h3>
        {directoryError || (directoryLoaded && !characters.some(character => character.id === focusCharacterId))
          ? <p role="alert">{directoryError || '这位联系人已不存在，请关闭后重新选择。'}</p>
          : <p role="status">正在读取联系人…</p>}
        <div className="contacts-detail-actions"><button type="button" onClick={onDismiss}>关闭</button>
          <button type="button" onClick={refresh}>重新读取</button></div>
      </div>
    </ResizableModal>}
    {!detailOnly && <>
    <div className="contacts-toolbar">
      <div className="contacts-search-box">
        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><circle cx="11" cy="11" r="7" /><path d="m20 20-3.5-3.5" /></svg>
        <input data-contacts-search className="contacts-search" type="search" placeholder="搜索"
          value={query} onChange={(event) => setQuery(event.target.value)} aria-label="搜索角色" />
        {query && <button type="button" className="contacts-search-clear" aria-label="清空搜索" title="清空搜索" onClick={() => setQuery('')}>
          <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M4 4l8 8M12 4l-8 8" /></svg>
        </button>}
      </div>
      <div className="contacts-sort" data-contacts-sort role="group" aria-label="排序方式">
        {SORT_OPTIONS.map((option) => <button key={option.value} type="button"
          className="contacts-sort-option" aria-pressed={sort === option.value}
          data-contacts-sort-key={option.value}
          title={sort === option.value ? '再次点击切换升序／降序' : `按${option.label}排序`}
          onClick={() => {
            if (sort === option.value) setSortDirection(direction => direction === 'asc' ? 'desc' : 'asc')
            else { setSort(option.value); setSortDirection(option.value === 'pinyin' ? 'asc' : 'desc') }
          }}>{option.label}</button>)}
        <button type="button" className="contacts-sort-option contacts-sort-direction" data-contacts-sort-direction={sortDirection}
          aria-label={`当前${sortDirection === 'asc' ? '升序' : '降序'}，点击切换为${sortDirection === 'asc' ? '降序' : '升序'}`}
          onClick={() => setSortDirection(direction => direction === 'asc' ? 'desc' : 'asc')}>{sortDirection === 'asc' ? '升序 ↑' : '降序 ↓'}</button>
      </div>
      <button type="button" data-contacts-new className="contacts-new" onClick={() => openForm()}>
        <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14" /></svg>
        <span>新建</span>
      </button>
    </div>
    <div className="contacts-tabs">
      <div className="contacts-tab-list" data-contacts-filter-category role="group" aria-label="按行业筛选">
        <button type="button" className="contacts-tab" aria-pressed={category === 'all'}
          onClick={() => setCategory('all')}>全部</button>
        {industryTabs.map((industry) => <button key={industry.id} type="button"
          className="contacts-tab" aria-pressed={category === industry.id}
          onClick={() => setCategory(industry.id)}>{industry.label}</button>)}
        <button type="button" className="contacts-tab" aria-pressed={category === 'other'}
          onClick={() => setCategory('other')}>其他</button>
      </div>
      {distinctModels.length > 0 && <div className="contacts-tab-models" data-contacts-filter-model role="group" aria-label="按模型筛选">
        <button type="button" className="contacts-chip" aria-pressed={modelFilter === 'all'}
          onClick={() => setModelFilter('all')}>全部模型</button>
        {distinctModels.map((model) => <button key={model} type="button" className="contacts-chip"
          aria-pressed={modelFilter === model} onClick={() => setModelFilter(model)}>{model}</button>)}
      </div>}
    </div>
    {error && !form && !confirmDelete && <div className="contacts-error" role="alert">{error}</div>}
    {directoryError && <div className="contacts-error" role="alert">{directoryError}<button type="button" onClick={refresh}>重新读取</button></div>}
    <div className="contacts-body">
    <div className="contacts-columns">
    <div className="contacts-scroll">
      <div className="contacts-grid">
        <div className="contacts-card-container">
        <button type="button" className="contacts-card" data-contacts-item={DEFAULT_CHARACTER_ID}
          onClick={() => onOpenChat(DEFAULT_CHARACTER_ID)}>
          <span className="contacts-card-head">
            <span className="contacts-card-avatar">
              <span aria-hidden="true"><CharacterAvatar character={assistant || { id: DEFAULT_CHARACTER_ID, name: 'ChouYu', avatar: '' }} /></span>
              {(assistant?.pendingReminderCount ?? 0) > 0 && (
                <span className="contacts-card-pending-badge" aria-label={`${assistant!.pendingReminderCount} 条待处理提醒`} title={`${assistant!.pendingReminderCount} 条待处理提醒`}>
                  {assistant!.pendingReminderCount! > 99 ? '99+' : assistant!.pendingReminderCount}
                </span>
              )}
            </span>
            <span className="contacts-card-title">
              <span className="contacts-card-name">{assistant?.name || 'ChouYu'}<em className="contacts-builtin">专属助手</em></span>
              <span className="contacts-card-subtitle">陪伴、提醒与每日总结</span>
            </span>
          </span>
          <span className="contacts-card-tags"><span className="contacts-card-tag" data-contact-work-mode={DEFAULT_CHARACTER_ID}>{dashboard?.contacts[DEFAULT_CHARACTER_ID] ? dashboard.contacts[DEFAULT_CHARACTER_ID].settings.enabled ? '自动推进' : '按需推进' : '工作方式加载中'}</span></span>
          <span className="contacts-card-desc">我会记住你的安排，到点提醒你，也能检查各联系人的进展后向你汇报。</span>
        </button>
        <ContactCardHighlights characterId={DEFAULT_CHARACTER_ID} highlights={dashboard?.contacts[DEFAULT_CHARACTER_ID]?.highlights} />
        {assistant && <button type="button" className="contacts-card-detail" data-contacts-card-detail={assistant.id} onClick={() => setDetail(assistant)}>详情</button>}
        </div>
        {filtered.map((character) => {
          const model = character.id === DEFAULT_CHARACTER_ID || !character.model ? `跟随默认 · ${config.model}` : character.model
          return <div key={character.id} className="contacts-card-container">
          <button type="button" data-contacts-item={character.id}
            className="contacts-card" onClick={() => onOpenChat(character.id)}>
            <span className="contacts-card-head">
              <span className="contacts-card-avatar">
                <span aria-hidden="true"><CharacterAvatar character={character} /></span>
                {(character.pendingReminderCount ?? 0) > 0 && (
                  <span className="contacts-card-pending-badge" aria-label={`${character.pendingReminderCount} 条待处理提醒`} title={`${character.pendingReminderCount} 条待处理提醒`}>
                    {character.pendingReminderCount! > 99 ? '99+' : character.pendingReminderCount}
                  </span>
                )}
              </span>
              <span className="contacts-card-title">
                <span className="contacts-card-name">{character.name}{character.builtIn && <em className="contacts-builtin">内置</em>}</span>
                <span className="contacts-card-subtitle">{model}</span>
              </span>
            </span>
            <ContactCardStats data={dashboard?.contacts[character.id]?.summary} error={dashboardError} lastWorkedAt={dashboard?.contacts[character.id]?.lastWorkedAt} />
            <span className="contacts-card-tags">
              <span className="contacts-card-tag" data-contact-work-mode={character.id}>{dashboard?.contacts[character.id] ? dashboard.contacts[character.id].settings.enabled ? '自动推进' : '按需推进' : '工作方式加载中'}</span>
              {character.category && <span className="contacts-card-tag">{INDUSTRY_LABELS[character.category]}</span>}
              <span className="contacts-card-tag" title={`AI 服务：${profileNameOf(character)}`}>{profileNameOf(character)}</span>
              <span className="contacts-card-tag">{character.sessionCount} 个会话</span>
            </span>
          </button>
          <ContactCardHighlights characterId={character.id} highlights={dashboard?.contacts[character.id]?.highlights} />
          <button type="button" className="contacts-card-detail" data-contacts-card-detail={character.id} aria-label={`查看${character.name}的详情`} onClick={() => setDetail(character)}>详情</button>
          <ContactMenu character={character} active={active}
            onEdit={() => openForm(character)}
            onDelete={() => { setError(''); setConfirmDelete(character) }} />
          </div>
        })}
      </div>
      {filtered.length === 0 && <p className="contacts-empty">没有匹配的角色</p>}
    </div>
    </div>
    </div>
    </>}
    {detail && <ResizableModal className={`contacts-detail${detailTab === 'work' ? ' contacts-task-focused' : ''}`} role="dialog" label={`角色详情 ${detail.name}`}
      initialWidth={860} initialHeight={680} minWidth={300} minHeight={200} dataAttributes={{ 'data-contacts-detail': detail.id }}>
      <div className="contacts-detail-topbar">
        <div className="contacts-detail-head">
          <span className="contacts-detail-avatar" aria-hidden="true"><CharacterAvatar character={detail} /></span>
          <div>
            <p className="contacts-detail-title">{detail.name}{detail.builtIn && <em className="contacts-builtin">内置</em>}</p>
            <p className="contacts-detail-subtitle">{detail.id === DEFAULT_CHARACTER_ID ? '你的专属助手' : detail.builtIn ? '内置角色' : '自定义角色'}</p>
          </div>
        </div>
        <div className="contacts-detail-actions">
          <button type="button" data-contacts-close onClick={() => setDetail(null)}>关闭</button>
          <button type="button" className="primary" data-contacts-start-chat={detail.id}
            onClick={() => { onOpenChat(detail.id); setDetail(null) }}>开始对话</button>
          {detail.id !== ASSISTANT_CHARACTER_ID && <button type="button" data-contacts-edit={detail.id} onClick={() => { setDetail(null); openForm(detail) }}>编辑</button>}
          {!detail.builtIn && <button type="button" className="danger" data-contacts-delete={detail.id}
            onClick={() => { setDetail(null); setError(''); setConfirmDelete(detail) }}>删除</button>}
        </div>
      </div>
      <div className="contacts-detail-body">
        <section className="contacts-profile-details" aria-label="角色资料" hidden={detailTab === 'work'}>
          <dl className="contacts-detail-fields">
            <div><dt>模型</dt><dd>{detail.id === DEFAULT_CHARACTER_ID || !detail.model ? `跟随默认 · ${config.model}` : detail.model}</dd></div>
            <div><dt>行业</dt><dd>{detail.category ? INDUSTRY_LABELS[detail.category] : '—'}</dd></div>
            <div><dt>AI 服务</dt><dd title={`角色使用的服务连接：${profileNameOf(detail)}；模型由模型字段指定。`}>{profileNameOf(detail)}</dd></div>
            <div><dt>会话</dt><dd>{detail.sessionCount} 个</dd></div>
            <div><dt>最近活跃</dt><dd>{detail.lastActiveAt ? new Date(detail.lastActiveAt).toLocaleString() : '—'}</dd></div>
          </dl>
        </section>
        {detail.id === ASSISTANT_CHARACTER_ID && <section className="contact-agent">
          <div className="agent-tabs"><button type="button" data-agent-tab="profile" aria-pressed="true">人设</button></div>
          {detailProfile}
        </section>}
        {detail.id !== ASSISTANT_CHARACTER_ID && <ContactAgentPanel visible={active} key={detail.id} characterId={detail.id} name={detail.name} profile={detailProfile} selectedTab={detailTab} onTabChange={setDetailTab} onExpand={setExpandedTab} onChat={() => { onOpenChat(detail.id); setDetail(null) }} />}
      </div>
    </ResizableModal>}
    {detail && expandedTab && <ContactWorkToolbar key={detail.id} characterId={detail.id} name={detail.name} standalone suspended={!active} profile={detailProfile} initialTab={expandedTab} onClose={() => setExpandedTab(null)} />}
    {confirmDelete && <div className="contacts-scrim" role="presentation">
      <div className="contacts-confirm" role="alertdialog" aria-modal="true" aria-label="删除角色确认">
        <p className="contacts-confirm-title">删除角色</p>
        <p>删除「{confirmDelete.name}」将同时停止它的工作，并删除 {confirmDelete.sessionCount} 个会话、工作记录和独立记忆，无法恢复。</p>
        {error && <div className="contacts-error" role="alert">{error}</div>}
        <div className="contacts-confirm-actions">
          <button type="button" autoFocus onClick={() => setConfirmDelete(null)}>取消</button>
          <button type="button" className="danger" data-contacts-confirm-delete disabled={busy} onClick={() => { void deleteCharacter() }}>删除</button>
        </div>
      </div>
    </div>}
    {form && <ResizableModal className="contacts-form" role="dialog" label={form.id ? '编辑角色' : '新建角色'}
      initialWidth={520} minWidth={340} minHeight={220} dataAttributes={{ 'data-contacts-form': '' }}>
      <form onSubmit={(event) => { event.preventDefault(); void saveForm() }}>
        <div className="contacts-form-header">
          <h3>{form.id ? '编辑角色' : '新建角色'}</h3>
        </div>
        <div className="contacts-form-body">
          <label className="contacts-field"><span className="contacts-field-name">名字</span>
            <input data-contacts-name value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required maxLength={24} /></label>
          <div className="contacts-field contacts-field-avatar"><span className="contacts-field-name">头像</span>
            <span className="contacts-avatar-preview" aria-hidden="true"><CharacterAvatar character={avatarDraftIdentity(form)} /></span>
            <span>{builtinAvatar(avatarDraftIdentity(form))?.label}</span></div>
          <div className="contacts-avatar-palette contacts-avatar-artwork" role="group" aria-label="内置头像">
            {BUILTIN_AVATARS.map(item => <button key={item.token} type="button" className="contacts-avatar-option"
              title={item.label} aria-label={`使用${item.label}头像`}
              aria-pressed={builtinAvatar(avatarDraftIdentity(form))?.token === item.token}
              onClick={() => setForm({ ...form, avatar: item.token })}>
              <CharacterAvatar character={{ id: form.id ?? 'draft', name: item.label, avatar: item.token }} />
            </button>)}
          </div>
          <label className="contacts-field"><span className="contacts-field-name">AI 服务</span>
            <select data-contacts-profile value={form.providerProfileId} disabled={busy || form.id === DEFAULT_CHARACTER_ID}
              onChange={(event) => { setModels([]); setModelStatus(''); setForm({ ...form, providerProfileId: event.target.value }) }}>
              {profiles.map((profile) => <option key={profile.id} value={profile.id}>{profile.builtIn ? defaultServiceLabel(config) : profile.name}</option>)}
            </select></label>
          <label className="contacts-field"><span className="contacts-field-name">行业</span>
            <select data-contacts-category value={form.category}
              onChange={(event) => setForm({ ...form, category: event.target.value })}>
              <option value="">未分类</option>
              {INDUSTRIES.map((industry) => <option key={industry.id} value={industry.id}>{industry.label}</option>)}
            </select></label>
          <div className="contacts-field contacts-field-model">
            <label className="contacts-field-name" htmlFor="contacts-model-input">模型</label>
            <div className="contacts-model-controls">
              <input id="contacts-model-input" data-contacts-model value={form.model} onChange={(event) => setForm({ ...form, model: event.target.value })} required={form.id === DEFAULT_CHARACTER_ID || form.providerProfileId !== DEFAULT_PROFILE_ID} placeholder={form.providerProfileId === DEFAULT_PROFILE_ID ? `留空跟随系统默认（${config.model}）` : '填写模型名称'} />
              <div className="contacts-model-actions">
                {models.length > 0 && <select data-contacts-model-options aria-label="从列表选择模型" value={models.includes(form.model) ? form.model : ''} onChange={(event) => setForm({ ...form, model: event.target.value })}>
                  <option value="" disabled>选择模型</option>
                  {models.map((model) => <option key={model} value={model}>{model}</option>)}
                </select>}
                {form.id !== DEFAULT_CHARACTER_ID && form.providerProfileId === DEFAULT_PROFILE_ID && <button type="button" className="contacts-fetch" data-contacts-model-default aria-pressed={!form.model} title={`跟随系统默认：${config.model}`} onClick={() => setForm({ ...form, model: '' })}>跟随默认</button>}
                <button type="button" className="contacts-fetch" data-contacts-fetch-models onClick={() => { void loadModels() }} disabled={busy}>获取模型</button>
              </div>
            </div>
          </div>
          {modelStatus && <p className="contacts-hint" role="status">{modelStatus}</p>}
          <label className="contacts-field"><span className="contacts-field-name">聊天执行引擎</span>
            <select data-contacts-harness value={form.harnessEngine} aria-describedby="contact-harness-hint"
              onChange={(event) => setForm({ ...form, harnessEngine: event.target.value as HarnessEngine })}>
              <option value="native">ChouYu 原生</option>
              <option value="dsh" disabled={!navigator.platform.startsWith('Win')}>DeepSeek Harness（实验性）</option>
            </select></label>
          <p id="contact-harness-hint" className="contacts-hint">用于这位联系人的普通聊天，保存后下一次聊天生效。
            {form.harnessEngine === 'dsh' && ' DSH 使用上方的 AI 服务与模型，目前支持文字聊天、读取资料和阅读偏好确认，暂不支持图片。'}
            {!navigator.platform.startsWith('Win') && ' DSH 目前仅支持 Windows。'}</p>
          <label className="contacts-field"><span className="contacts-field-name">后台执行引擎</span>
            <select data-contacts-background-harness value={form.backgroundHarnessEngine} aria-describedby="contact-background-harness-hint"
              onChange={event => setForm({ ...form, backgroundHarnessEngine: event.target.value as HarnessEngine })}>
              <option value="native">ChouYu 原生</option>
              <option value="dsh" disabled={!navigator.platform.startsWith('Win')}>DeepSeek Harness（实验性）</option>
            </select></label>
          <p id="contact-background-harness-hint" className="contacts-hint">用于这位联系人的持续工作，保存后下一轮生效，当前轮次保持原引擎。提醒与晨报仍按原安排执行。</p>
          {form.id === DEFAULT_CHARACTER_ID && <p className="contacts-hint">内置角色的人设与模型会写回设置页的全局配置。</p>}
          <label className="contacts-field contacts-field-multiline"><span className="contacts-field-name">人设</span>
            <textarea data-contacts-soulmd rows={3} value={form.soulMd}
              onChange={(event) => setForm({ ...form, soulMd: event.target.value })} placeholder="描述这位联系人的身份和交流风格，可留空" /></label>
          {error && <div className="contacts-error" role="alert">{error}</div>}
        </div>
        <div className="contacts-form-actions">
          <button type="button" onClick={() => setForm(null)}>取消</button>
          <button type="submit" className="primary" data-contacts-save disabled={busy}>保存</button>
        </div>
      </form>
    </ResizableModal>}
  </div>
}
