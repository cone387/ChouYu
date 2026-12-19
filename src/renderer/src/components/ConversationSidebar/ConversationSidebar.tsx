import { useEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent as ReactKeyboardEvent } from 'react'
import { DEFAULT_CHARACTER_ID, DEFAULT_CHARACTER_NAME, type CharacterStats } from '../../../../shared/characters'
import type { ChatSessionSummary } from '../../shared/types'
import CharacterAvatar from '../CharacterAvatar/CharacterAvatar'
import { useConfirm } from '../common/ConfirmProvider'
import './ConversationSidebar.css'
import { formatSessionTime, sessionTimeTitle } from './sessionTime'

interface ConversationSidebarProps {
  sessions: ChatSessionSummary[]
  characters: CharacterStats[]
  activeSessionId: string
  width: number
  streamingSessionIds: Set<string>
  dragHandleProps?: HTMLAttributes<HTMLDivElement>
  onCreate: () => Promise<void>
  onSelect: (id: string, query?: string) => Promise<void>
  onRename: (id: string, title: string) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onExport: (id: string) => Promise<boolean>
}

export default function ConversationSidebar({
  sessions,
  characters,
  activeSessionId,
  width,
  streamingSessionIds,
  dragHandleProps,
  onCreate,
  onSelect,
  onRename,
  onDelete,
  onExport
}: ConversationSidebarProps) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const refresh = () => setNow(Date.now())
    const timer = window.setInterval(refresh, 60_000)
    window.addEventListener('focus', refresh)
    document.addEventListener('visibilitychange', refresh)
    return () => { window.clearInterval(timer); window.removeEventListener('focus', refresh); document.removeEventListener('visibilitychange', refresh) }
  }, [])
  const confirm = useConfirm()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [editingTitle, setEditingTitle] = useState('')
  const [busyId, setBusyId] = useState<string | null>(null)
  const operationPending = useRef(false)
  const [feedback, setFeedback] = useState('')
  const [feedbackType, setFeedbackType] = useState<'success' | 'error'>('error')
  const [menuId, setMenuId] = useState<string | null>(null)
  const [menuFlipUp, setMenuFlipUp] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const itemRefs = useRef<Map<string, HTMLButtonElement | null>>(new Map())
  const renameInputRef = useRef<HTMLInputElement>(null)
  const cancelRenameRef = useRef(false)

  useEffect(() => {
    if (!menuId) return
    const closeMenu = (event: MouseEvent) => {
      if (!(event.target as HTMLElement).closest('.conversation-item-menu')) setMenuId(null)
    }
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopImmediatePropagation()
        setMenuId(null)
      }
    }
    document.addEventListener('mousedown', closeMenu)
    window.addEventListener('keydown', closeOnEscape, true)
    return () => {
      document.removeEventListener('mousedown', closeMenu)
      window.removeEventListener('keydown', closeOnEscape, true)
    }
  }, [menuId])

  const run = async (id: string, action: () => Promise<void>) => {
    if (operationPending.current) return
    operationPending.current = true
    setBusyId(id)
    setFeedback('')
    try {
      await action()
    } catch (error) {
      setFeedbackType('error')
      setFeedback(error instanceof Error ? error.message : '操作失败，请重试。')
    } finally {
      operationPending.current = false
      setBusyId(null)
    }
  }

  const startRename = (session: ChatSessionSummary) => {
    cancelRenameRef.current = false
    setEditingId(session.id)
    setEditingTitle(session.title)
    requestAnimationFrame(() => {
      renameInputRef.current?.focus()
      renameInputRef.current?.select()
    })
  }

  const commitRename = async () => {
    if (!editingId) return
    if (!editingTitle.trim()) {
      setEditingId(null)
      return
    }
    const id = editingId
    await run(id, async () => {
      await onRename(id, editingTitle)
      setEditingId(null)
    })
  }

  const toggleItemMenu = (sessionId: string, trigger: HTMLButtonElement) => {
    if (menuId === sessionId) {
      setMenuId(null)
      return
    }
    const triggerRect = trigger.getBoundingClientRect()
    const listBottom = listRef.current?.getBoundingClientRect().bottom ?? window.innerHeight
    const boundaryBottom = Math.min(listBottom, window.innerHeight)
    setMenuFlipUp(boundaryBottom - triggerRect.bottom < 132)
    setMenuId(sessionId)
  }

  const requestDelete = (session: ChatSessionSummary, displayTitle: string) => {
    setMenuId(null)
    void (async () => {
      const confirmed = await confirm({
        title: `删除“${displayTitle}”？`,
        message: '该会话及其消息将被永久删除。',
        confirmLabel: '确认删除'
      })
      if (confirmed) await run(session.id, () => onDelete(session.id))
    })()
  }

  const handleItemKeyDown = (event: ReactKeyboardEvent<HTMLButtonElement>, index: number) => {
    if (sessions.length <= 1) return
    let nextIndex: number | null = null
    if (event.key === 'ArrowDown') nextIndex = (index + 1) % sessions.length
    else if (event.key === 'ArrowUp') nextIndex = (index - 1 + sessions.length) % sessions.length
    else if (event.key === 'Home') nextIndex = 0
    else if (event.key === 'End') nextIndex = sessions.length - 1
    if (nextIndex === null) return
    event.preventDefault()
    const nextSession = sessions[nextIndex]
    if (!nextSession) return
    itemRefs.current.get(nextSession.id)?.focus()
    if (nextSession.id !== activeSessionId) {
      void run(nextSession.id, () => onSelect(nextSession.id))
    }
  }

  return (
    <aside className="conversation-sidebar" aria-label="对话历史" style={{ width, minWidth: width }}>
      <div className="conversation-sidebar-header chat-panel-drag-handle" {...dragHandleProps}>
        <div className="conversation-sidebar-title">
          <h2>对话</h2>
          <span className="conversation-sidebar-count" aria-label={`${sessions.length} 个会话`}>{sessions.length}</span>
        </div>
        <div className="conversation-sidebar-header-actions">
          <button
            type="button"
            className="conversation-icon-btn primary"
            onClick={() => { void run('new', onCreate) }}
            disabled={busyId === 'new'}
            aria-label="新建对话"
            title="新建对话"
          >
            <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" aria-hidden="true">
              <path d="M8 3v10M3 8h10"/>
            </svg>
          </button>
        </div>
      </div>

      <div className="conversation-list" ref={listRef} role="listbox" aria-label="会话列表">
        {sessions.map((session, index) => {
          const active = session.id === activeSessionId
          const editing = editingId === session.id
          const character = characters.find((item) => item.id === (session.characterId || DEFAULT_CHARACTER_ID))
          const characterName = character?.name ?? DEFAULT_CHARACTER_NAME
          const trimmedTitle = session.title.trim()
          const displayTitle = trimmedTitle && trimmedTitle !== characterName && trimmedTitle !== '新对话' ? trimmedTitle : characterName
          return (
            <div key={session.id} className={`conversation-item${active ? ' active' : ''}`}>
              {editing ? (
                <div className="conversation-item-main is-editing">
                  <span className="conversation-item-avatar">
                    <CharacterAvatar character={character} />
                  </span>
                  <span className="conversation-item-body">
                    <span className="conversation-rename-row">
                      <input
                        ref={renameInputRef}
                        value={editingTitle}
                        maxLength={80}
                        onChange={(event) => setEditingTitle(event.target.value)}
                        onKeyDown={(event) => {
                          if (event.key === 'Enter') { event.preventDefault(); event.currentTarget.blur() }
                          if (event.key === 'Escape') {
                            event.preventDefault()
                            event.stopPropagation()
                            cancelRenameRef.current = true
                            setEditingId(null)
                          }
                        }}
                        onBlur={() => {
                          if (cancelRenameRef.current) {
                            cancelRenameRef.current = false
                            return
                          }
                          void commitRename()
                        }}
                        aria-label="会话标题"
                      />
                    </span>
                    <span className="conversation-item-preview-row">
                      <span className="conversation-item-preview">{session.preview || '暂无消息'}</span>
                    </span>
                  </span>
                </div>
              ) : (
                <button
                  ref={(node) => { itemRefs.current.set(session.id, node) }}
                  type="button"
                  className="conversation-item-main"
                  onClick={() => { if (!active) void run(session.id, () => onSelect(session.id)) }}
                  onKeyDown={(event) => handleItemKeyDown(event, index)}
                  role="option"
                  aria-selected={active}
                  aria-disabled={busyId !== null}
                  aria-busy={busyId === session.id}
                  title={displayTitle === characterName ? characterName : `${displayTitle} · ${characterName}`}
                >
                  <span className="conversation-item-avatar">
                    <CharacterAvatar character={character} />
                    {session.unreadCount
                      ? <span className="conversation-item-unread" aria-label={`${session.unreadCount} 条未读`} title={`${session.unreadCount} 条未读消息`}>{session.unreadCount > 99 ? '99+' : session.unreadCount}</span>
                      : session.pendingReminderCount
                        ? <span className="conversation-item-pending" aria-label={`${session.pendingReminderCount} 条待处理提醒`} title={`${session.pendingReminderCount} 条待处理提醒`}>{session.pendingReminderCount > 99 ? '99+' : session.pendingReminderCount}</span>
                        : null}
                  </span>
                  <span className="conversation-item-body">
                    <span className="conversation-item-title-row">
                      <span className="conversation-item-character">{displayTitle}</span>
                      <time className="conversation-item-time" dateTime={new Date(session.lastMessageAt ?? session.updatedAt).toISOString()} title={sessionTimeTitle(session.lastMessageAt ?? session.updatedAt)}>{formatSessionTime(session.lastMessageAt ?? session.updatedAt, now)}</time>
                    </span>
                    <span className="conversation-item-preview-row">
                      {streamingSessionIds.has(session.id) && <span className="conversation-item-streaming" role="status">回复中</span>}
                      <span className="conversation-item-preview">{session.preview || '暂无消息'}</span>
                    </span>
                  </span>
                </button>
              )}

              {!editing && (
                <div className="conversation-item-menu">
                  <button
                    type="button"
                    className="conversation-menu-trigger"
                    onClick={(event) => { event.stopPropagation(); toggleItemMenu(session.id, event.currentTarget) }}
                    aria-label={`操作 ${displayTitle}`}
                    aria-expanded={menuId === session.id}
                    aria-haspopup="menu"
                    title="会话操作"
                  >
                    <svg width="14" height="14" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true">
                      <circle cx="3" cy="8" r="1.2"/><circle cx="8" cy="8" r="1.2"/><circle cx="13" cy="8" r="1.2"/>
                    </svg>
                  </button>
                  {menuId === session.id && (
                    <div className={`conversation-item-menu-popover${menuFlipUp ? ' flip-up' : ''}`} role="menu" aria-label={`${displayTitle} 操作`}>
                      <button type="button" role="menuitem" onClick={() => { setMenuId(null); startRename(session) }}>重命名</button>
                      <button type="button" role="menuitem" onClick={() => {
                        setMenuId(null)
                        void run(session.id, async () => {
                          if (await onExport(session.id)) {
                            setFeedbackType('success')
                            setFeedback('已导出为 Markdown。')
                          }
                        })
                      }}>导出 Markdown</button>
                      <button type="button" role="menuitem" className="danger" onClick={() => requestDelete(session, displayTitle)}>删除</button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )
        })}

        {sessions.length === 0 && (
          <div className="conversation-empty">
            <svg width="28" height="28" viewBox="0 0 32 32" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" aria-hidden="true">
              <path d="M6 8h20v14H13l-5 4v-4H6V8zM11 13h10M11 17h7"/>
            </svg>
            <strong>还没有对话</strong>
            <span>点击上方加号，开始一个新对话。</span>
          </div>
        )}
      </div>

      {feedback && <div className={`conversation-feedback ${feedbackType}`} role={feedbackType === 'error' ? 'alert' : 'status'}>{feedback}</div>}
    </aside>
  )
}
