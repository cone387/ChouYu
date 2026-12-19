import { DEFAULT_CHARACTER_ID } from '../../../../shared/characters'
import { interactionReferences } from '../../../../shared/contact-interactions'
import ContactInteractionCard from './ContactInteractionCard'
import AgentProgressCard from './AgentProgressCard'
import { legacyProgressUpdate } from '../../../../shared/agent-progress'
import ReminderActions, { TrackedReminderActions } from './ReminderActions'
import type { ReminderView } from '../../../../shared/reminder-followups'
import AgentQuestionState from './AgentQuestionState'
import { useReminderRead, isLatestMessageVisible, type ReplyViewport } from './useReminderRead'
import type { AssistantSnooze } from '../../../../shared/reminders'
import type { AgentMessageRef } from '../../../../shared/agents'
import { legacyAssistantMessageKind, normalizeAssistantMessageKind } from '../../../../shared/assistant-message'
import AssistantMessageLabel from './AssistantMessageLabel'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type MutableRefObject } from 'react'
import { isUnreadMessage } from '../../../../shared/conversation-projection'
import type { ChatSession } from '../../../../shared/conversations'
import { useSessionReminders } from './useSessionReminders'
import ReactMarkdown from 'react-markdown'
import ContactCitation from '../Contacts/ContactCitation'
import ContactContextReferences from '../Contacts/ContactContextReferences'
import ContactDeliveryReceipt from '../Contacts/ContactDeliveryReceipt'
import ContactMessageOutput from '../Contacts/ContactMessageOutput'
import { ContactLink } from '../Contacts/contactNavigation'
import remarkGfm from 'remark-gfm'
import { findTextMatch, searchExcerpt, searchableMessageText } from '../../../../shared/conversation-search'
import { useChatScroll } from './useChatScroll'
import { Message } from '../../shared/types'
import type { MemoryFeedbackValue } from '../../../../shared/memory'
import PluginMessageCard from './PluginMessageCard'
import ToolActivityCard from './ToolActivityCard'
import { getConversationForRetry } from '../../core/conversation-actions'
import { highlightCode, isSupportedLanguage } from '../../core/highlight'
import { useMessageWindow } from './useMessageWindow'
import CharacterAvatar, { type AvatarIdentity } from '../CharacterAvatar/CharacterAvatar'

interface MessageAreaProps {
  replyViewportRef?: MutableRefObject<ReplyViewport | null>
  sessionId?: string
  focusMessageId?: string
  onClearMessageFocus?: () => void
  onRead?: (messageId?: string) => void
  onAgentNotice?: (ref: AgentMessageRef, tab: 'work' | 'history') => void
  active?: boolean
  hideEmptyState?: boolean
  character?: AvatarIdentity | null
  searchOpen?: boolean
  initialSearch?: string
  onCloseSearch?: () => void
  messages: Message[]
  lastReadAt?: number
  isStreaming: boolean
  onRetry?: (messageId: string) => void
  onEditMessage?: (messageId: string, newContent: string) => void
  onContinueMessage?: (messageId: string) => void
  contextLimit?: number
  onMemoryFeedback?: (messageId: string, memoryId: string, sourceIds: string[] | undefined, value: MemoryFeedbackValue) => Promise<void>
  onCorrectMemory?: (memoryId: string) => void
  canSnooze?: boolean
  reminderItems?: ReminderView[]
  reminderError?: string
  onReminderUpdated?: (item: ReminderView) => void
  onRetryReminders?: () => void
}

function formatTime(ts: number) {
  const d = new Date(ts)
  return `${d.getHours().toString().padStart(2, '0')}:${d.getMinutes().toString().padStart(2, '0')}`
}

function sameLocalDay(a: number, b: number) {
  const da = new Date(a)
  const db = new Date(b)
  return da.getFullYear() === db.getFullYear() && da.getMonth() === db.getMonth() && da.getDate() === db.getDate()
}

function formatDateDivider(ts: number, nowTs: number) {
  const target = new Date(ts)
  const today = new Date(nowTs)
  const startOfToday = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime()
  const startOfTarget = new Date(target.getFullYear(), target.getMonth(), target.getDate()).getTime()
  const dayDiff = Math.round((startOfToday - startOfTarget) / 86_400_000)
  if (dayDiff === 0) return '今天'
  if (dayDiff === 1) return '昨天'
  if (target.getFullYear() === today.getFullYear()) return `${target.getMonth() + 1}月${target.getDate()}日`
  return `${target.getFullYear()}年${target.getMonth() + 1}月${target.getDate()}日`
}

function SearchMatch({ text, query }: { text: string; query: string }) {
  const excerpt = searchExcerpt(text, query)
  return <div className="message-search-snippet"><SearchHighlight text={excerpt} query={query} /></div>
}

function SearchHighlight({ text, query }: { text: string; query: string }) {
  const match = findTextMatch(text, query)
  return <>{match ? <>{text.slice(0, match.start)}<mark>{text.slice(match.start, match.end)}</mark>{text.slice(match.end)}</> : text}</>
}

function CopyButton({ text, showLabel = false }: { text: string; showLabel?: boolean }) {
  const [copied, setCopied] = useState(false)
  const handleCopy = () => {
    navigator.clipboard.writeText(text)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }
  return (
    <button className="copy-btn" onClick={handleCopy} title={copied ? '已复制' : '复制'} aria-label={copied ? '已复制' : '复制内容'}>
      <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" aria-hidden="true">
        {copied ? (
          <path d="m3 8 3 3 7-7" strokeLinecap="round" strokeLinejoin="round" />
        ) : (
          <><rect x="6" y="6" width="8" height="8" rx="1"/><path d="M4 12H3.5A1.5 1.5 0 012 10.5v-7A1.5 1.5 0 013.5 2h7A1.5 1.5 0 0112 3.5V4"/></>
        )}
      </svg>
      {showLabel && <span>{copied ? '已复制' : '复制'}</span>}
    </button>
  )
}

function CodeBlock({ className, children }: { className?: string; children: string }) {
  const lang = className?.replace('language-', '') || ''
  const raw = children.replace(/\n$/, '')
  // Highlighting loads lazily: plain text shows immediately, colors arrive once
  // the highlighter chunk is ready (first code block in a session pays the cost).
  const [highlightedHtml, setHighlightedHtml] = useState<string | null>(null)
  useEffect(() => {
    // Unsupported languages render plain text; also clear stale colors when
    // the block's language changes to one we cannot highlight.
    if (!isSupportedLanguage(lang)) {
      setHighlightedHtml(null)
      return
    }
    let cancelled = false
    void highlightCode(raw, lang).then((html) => {
      if (!cancelled) setHighlightedHtml(html)
    })
    return () => { cancelled = true }
  }, [raw, lang])
  return (
    <div className="code-block">
      <div className="code-block-header">
        <span className="code-block-lang">{lang || 'code'}</span>
        <CopyButton text={raw} />
      </div>
      {highlightedHtml !== null ? (
        <pre><code className="hljs" dangerouslySetInnerHTML={{ __html: highlightedHtml }} /></pre>
      ) : (
        <pre><code>{children}</code></pre>
      )}
    </div>
  )
}

function ImagePreview({ src, onClose }: { src: string; onClose: () => void }) {
  useEffect(() => {
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopImmediatePropagation()
        onClose()
      }
    }
    window.addEventListener('keydown', handleKey, true)
    return () => window.removeEventListener('keydown', handleKey, true)
  }, [onClose])

  return (
    <div className="image-preview-overlay" onClick={onClose} role="dialog" aria-modal="true" aria-label="图片预览">
      <img src={src} className="image-preview-img" alt="对话附件预览" onClick={(e) => e.stopPropagation()} />
      <button className="image-preview-close" onClick={onClose} aria-label="关闭图片预览">×</button>
    </div>
  )
}

export default function MessageArea({ sessionId = '', focusMessageId, onClearMessageFocus, replyViewportRef, onRead, onAgentNotice, active = true, hideEmptyState = false, character, searchOpen = false, initialSearch = '', onCloseSearch, messages, lastReadAt = 0, isStreaming, onRetry, onEditMessage, onContinueMessage, contextLimit, onMemoryFeedback, onCorrectMemory, canSnooze, reminderItems: externalReminderItems, reminderError: externalReminderError, onReminderUpdated, onRetryReminders }: MessageAreaProps) {
  const bottomRef = useRef<HTMLDivElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const [query, setQuery] = useState(initialSearch)
  const [searchPage, setSearchPage] = useState(0)
  const searchInput = useRef<HTMLInputElement>(null)
  const normalizedQuery = searchOpen ? query.trim() : ''
  const searching = Boolean(normalizedQuery || focusMessageId)
  const matches = useMemo(() => messages.map((message, index) => ({ message, index })).filter(({ message }) => focusMessageId ? message.id === focusMessageId : findTextMatch(searchableMessageText(message), normalizedQuery)), [messages, normalizedQuery, focusMessageId])
  useEffect(() => { setQuery(initialSearch) }, [initialSearch])
  useEffect(() => { if (searchOpen) searchInput.current?.focus() }, [searchOpen])
  useEffect(() => { setSearchPage(0); if (normalizedQuery && scrollRef.current) scrollRef.current.scrollTop = 0 }, [normalizedQuery])
  const scrollRef = useRef<HTMLDivElement>(null)
  const [previewImage, setPreviewImage] = useState<string | null>(null)
  const [feedbackBusy, setFeedbackBusy] = useState('')
  const [feedbackError, setFeedbackError] = useState('')
  const [editingId, setEditingId] = useState('')
  const [editDraft, setEditDraft] = useState('')
  const commitEdit = (messageId: string) => {
    if (isStreaming) return
    const draft = editDraft
    setEditingId('')
    if (!draft.trim()) return
    onEditMessage?.(messageId, draft)
  }
  // Identify the session by its earliest message id: switching sessions resets
  // the window, while streaming (appending) must not.
  const sessionKey = messages.length > 0 ? messages[0].id : ''
  const { hasNewContent, isAwayFromBottom, scrollToLatest, detachFollowing } = useChatScroll(scrollRef, listRef, sessionKey, messages, searching, active)
  const windowed = useMessageWindow(scrollRef, messages.length, [sessionKey, searching], active)
  const unreadMessages = useMemo(
    () => messages.filter(message => isUnreadMessage({ lastReadAt } as ChatSession, message)),
    [messages, lastReadAt]
  )
  const unreadIds = useMemo(() => new Set(unreadMessages.map(message => message.id)), [unreadMessages])
  const firstUnreadId = unreadMessages[0]?.id ?? ''
  const firstUnreadIndex = useMemo(
    () => firstUnreadId ? messages.findIndex(message => message.id === firstUnreadId) : -1,
    [messages, firstUnreadId]
  )
  const [unreadDivider, setUnreadDivider] = useState<{ messageId: string; count: number } | null>(null)
  const [unreadAboveViewport, setUnreadAboveViewport] = useState(false)
  const didInitialUnreadScrollRef = useRef(false)
  const pendingScrollTargetRef = useRef('')

  useEffect(() => {
    setUnreadDivider(null)
    setUnreadAboveViewport(false)
    didInitialUnreadScrollRef.current = false
    pendingScrollTargetRef.current = ''
  }, [sessionId, sessionKey])

  useEffect(() => {
    if (!active && unreadMessages.length === 0) {
      setUnreadDivider(null)
      setUnreadAboveViewport(false)
      didInitialUnreadScrollRef.current = false
    }
  }, [active, unreadMessages.length])

  useEffect(() => {
    if (!active || searching || unreadMessages.length === 0) return
    setUnreadDivider(previous => previous ?? { messageId: unreadMessages[0].id, count: unreadMessages.length })
  }, [active, searching, unreadMessages])

  const findAnchorNode = (area: HTMLElement, messageId: string): HTMLElement | null => {
    const dividers = area.querySelectorAll<HTMLElement>('[data-unread-divider]')
    for (const node of dividers) if (node.dataset.unreadDivider === messageId) return node
    const nodes = area.querySelectorAll<HTMLElement>('[data-message-id]')
    for (const node of nodes) if (node.dataset.messageId === messageId) return node
    return null
  }

  const scrollToMessage = useCallback((messageId: string) => {
    const area = scrollRef.current
    if (!area) return
    const targetIndex = messages.findIndex(message => message.id === messageId)
    if (targetIndex < 0) return
    detachFollowing()
    const rendered = findAnchorNode(area, messageId)
    if (rendered) {
      const areaRect = area.getBoundingClientRect()
      const targetRect = rendered.getBoundingClientRect()
      area.scrollTop = Math.max(0, area.scrollTop + (targetRect.top - areaRect.top) - 12)
      return
    }
    area.scrollTop = Math.max(0, windowed.offsetForIndex(targetIndex) - 12)
    pendingScrollTargetRef.current = messageId
  }, [messages, detachFollowing, windowed])

  useLayoutEffect(() => {
    if (!active || searching || focusMessageId || didInitialUnreadScrollRef.current) return
    if (firstUnreadIndex < 0 || !firstUnreadId) return
    const area = scrollRef.current
    if (!area || !area.clientHeight) return
    didInitialUnreadScrollRef.current = true
    if (isAwayFromBottom) return
    const rendered = findAnchorNode(area, firstUnreadId)
    if (rendered) {
      const areaRect = area.getBoundingClientRect()
      const rect = rendered.getBoundingClientRect()
      if (rect.top >= areaRect.top && rect.bottom <= areaRect.bottom) return
    }
    scrollToMessage(firstUnreadId)
  }, [active, searching, focusMessageId, firstUnreadId, firstUnreadIndex, isAwayFromBottom, scrollToMessage])

  useReminderRead(scrollRef, unreadIds, active && !searching && !previewImage, onRead)
  useLayoutEffect(() => {
    if (!replyViewportRef) return
    const viewport = { sessionId, isVisible: () => isLatestMessageVisible(scrollRef.current, bottomRef.current, active && !searching && !previewImage) }
    replyViewportRef.current = viewport
    return () => { if (replyViewportRef.current === viewport) replyViewportRef.current = null }
  }, [replyViewportRef, sessionId, active, searching, previewImage])
  const [snoozes, setSnoozes] = useState<AssistantSnooze[]>([])
  const hasTrackedReminders = messages.some(message => message.reminderIds?.length)
  const localReminders = useSessionReminders(
    sessionId,
    active && externalReminderItems === undefined,
    hasTrackedReminders
  )
  const reminderItems = externalReminderItems ?? localReminders.reminderItems
  const reminderError = externalReminderError ?? localReminders.reminderError
  const updateReminder = onReminderUpdated ?? localReminders.updateReminder
  const retryReminders = onRetryReminders ?? localReminders.refreshReminders
  useEffect(() => {
    if (!active || !canSnooze) return
    let disposed = false, revision = 0
    const refresh = () => {
      const request = ++revision
      void window.electronAPI.reminders.list().then(items => { if (!disposed && request === revision) setSnoozes(items) }).catch(() => {})
    }
    refresh()
    const off = window.electronAPI.onSessionsChanged(refresh)
    return () => { disposed = true; off() }
  }, [active, canSnooze, sessionId])


  const submitMemoryFeedback = async (messageId: string, memoryId: string, sourceIds: string[] | undefined, value: MemoryFeedbackValue) => {
    if (!onMemoryFeedback) return
    const key = `${messageId}:${memoryId}`
    setFeedbackBusy(key)
    setFeedbackError('')
    try {
      await onMemoryFeedback(messageId, memoryId, sourceIds, value)
    } catch (error) {
      setFeedbackError(error instanceof Error ? error.message : '记忆反馈保存失败。')
    } finally {
      setFeedbackBusy('')
    }
  }

  // Short lists render directly: windowing only pays off with many messages.
  const useWindowing = messages.length > 40 && !searching
  const start = useWindowing ? windowed.start : 0
  const end = useWindowing ? windowed.end : messages.length

  useLayoutEffect(() => {
    const targetId = pendingScrollTargetRef.current
    const area = scrollRef.current
    if (!targetId || !area || !active) return
    const rendered = findAnchorNode(area, targetId)
    if (!rendered) return
    pendingScrollTargetRef.current = ''
    const areaRect = area.getBoundingClientRect()
    const targetRect = rendered.getBoundingClientRect()
    area.scrollTop = Math.max(0, area.scrollTop + (targetRect.top - areaRect.top) - 12)
  }, [active, start, end])

  useEffect(() => {
    const area = scrollRef.current
    if (!active || searching || !area || firstUnreadIndex < 0 || !firstUnreadId) {
      setUnreadAboveViewport(false)
      return
    }
    const update = () => {
      if (!area.clientHeight) { setUnreadAboveViewport(false); return }
      if (useWindowing && firstUnreadIndex < start) { setUnreadAboveViewport(true); return }
      const rendered = findAnchorNode(area, firstUnreadId)
      if (!rendered) { setUnreadAboveViewport(false); return }
      const areaRect = area.getBoundingClientRect()
      const rect = rendered.getBoundingClientRect()
      setUnreadAboveViewport(rect.bottom < areaRect.top + 8)
    }
    update()
    area.addEventListener('scroll', update, { passive: true })
    return () => area.removeEventListener('scroll', update)
  }, [active, searching, firstUnreadId, firstUnreadIndex, useWindowing, start])
  const page = Math.min(searchPage, Math.max(0, Math.ceil(matches.length / 25) - 1))
  const visibleMessages = searching ? matches.slice(page * 25, (page + 1) * 25) : messages.slice(start, end).map((message, offset) => ({ message, index: start + offset }))

  return (
    <>
      {focusMessageId && <div className="message-search-summary message-focus-banner" role="status">正在查看这次任务发来的消息<button type="button" onClick={onClearMessageFocus}>返回完整会话</button></div>}
      {searchOpen && !focusMessageId && <div className="message-search" role="search" aria-label="搜索当前对话">
        <div className="message-search-controls search-field" data-filled={Boolean(query)}>
          <svg className="search-field-icon" width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><circle cx="7" cy="7" r="4.5"/><path d="M10.5 10.5L14 14"/></svg>
          <input ref={searchInput} value={query} maxLength={500} aria-label="搜索当前对话全文" placeholder="搜索当前对话全文…" onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onCloseSearch?.() } }} />
          <button type="button" className="search-field-action" onClick={onCloseSearch} aria-label="关闭对话内搜索" title="关闭搜索（Esc）"><svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true"><path d="m4.5 4.5 7 7m0-7-7 7"/></svg></button>
        </div>
        <div className="message-search-summary" role="status">{searching ? `匹配 ${matches.length} 条消息 · 正在筛选本会话全部消息` : '输入关键词查找全部历史消息'}</div>
        {matches.length > 25 && <div className="message-search-pages">
          <button type="button" disabled={page === 0} onClick={() => { setSearchPage(page - 1); if (scrollRef.current) scrollRef.current.scrollTop = 0 }}>上一页</button>
          <span>{page + 1} / {Math.ceil(matches.length / 25)}</span>
          <button type="button" disabled={(page + 1) * 25 >= matches.length} onClick={() => { setSearchPage(page + 1); if (scrollRef.current) scrollRef.current.scrollTop = 0 }}>下一页</button>
        </div>}
      </div>}
    <div className="message-stage">
    <div className="message-area" ref={scrollRef} aria-live={searching ? 'off' : 'polite'} aria-busy={isStreaming}>
      {!searching && messages.length === 0 && !isStreaming && !hideEmptyState && (
        <div className="message-empty-state">
          <div className="message-empty-avatar" aria-hidden="true">
            <CharacterAvatar character={character} />
          </div>
          <h3 className="message-empty-name">{character?.name || 'ChouYu'}</h3>
          <p className="message-empty-hint">开始新的对话，或输入 <kbd>/</kbd> 查看可用指令</p>
        </div>
      )}
      <div className="message-list" ref={listRef}
        style={useWindowing && windowed.dragContentHeight != null ? { height: windowed.dragContentHeight, overflow: 'clip' } : undefined}>
      {searching && matches.length === 0 && <p className="message-search-empty" role="status">{focusMessageId ? '对应消息已删除，执行结果仍可在任务历史中查看。' : '没有匹配的消息，试试其他关键词。'}</p>}
      {!searching && contextLimit && messages.length > contextLimit && (
        <div className="context-limit-notice" role="status">
          <svg width="13" height="13" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" aria-hidden="true">
            <circle cx="8" cy="8" r="6"/><path d="M8 7v4M8 4.5v.5"/>
          </svg>
          当前会话共 {messages.length} 条消息；发送给模型时仅使用最近 {contextLimit} 条。
        </div>
      )}
      {useWindowing && start > 0 && (
        <div style={{ height: windowed.startOffset }} aria-hidden="true" />
      )}
      {visibleMessages.map(({ message: msg, index }) => {
        const previousMessage = index > 0 ? messages[index - 1] : undefined
        const showDateDivider = !searching && Boolean(msg.timestamp) && (!previousMessage?.timestamp || !sameLocalDay(previousMessage.timestamp, msg.timestamp))
        const assistantKind = canSnooze && msg.role === 'assistant' && !msg.agentNotice && !msg.toolData && !msg.pluginData
          ? normalizeAssistantMessageKind(msg.assistantKind) ?? legacyAssistantMessageKind(msg.content) : undefined
        const progressUpdate = msg.agentNotice?.kind === 'progress' ? msg.agentNotice.update ?? legacyProgressUpdate(msg.content) : undefined
        const canRetry = !msg.agentNotice && !isStreaming && getConversationForRetry(messages, msg.id) !== null
        const linkedInteractions = character?.id === DEFAULT_CHARACTER_ID && msg.role === 'assistant' && !msg.toolData && !msg.agentNotice && !searching ? interactionReferences(msg.content) : { content: msg.content, refs: [] }
        const memorySourceCount = msg.memoryRefs?.reduce((total, memory) => total + (memory.compressedCount || 1), 0) || 0
        const isCompactTrackedNotice = Boolean(msg.reminderIds?.length) && msg.communication?.intent !== 'delivery'
        const persistentActions = index === messages.length - 1 || msg.responseStatus === 'error' || msg.responseStatus === 'stopped' || (Boolean(assistantKind) && !isCompactTrackedNotice)
        return (
        <div
          key={msg.id}
          className="message-row"
          ref={(node) => {
            if (node && useWindowing) windowed.measureRow(index, node.offsetHeight)
          }}
        >
        {showDateDivider && (
          <div className="message-date-divider" role="separator">
            <span>{formatDateDivider(msg.timestamp, Date.now())}</span>
          </div>
        )}
        {!searching && unreadDivider?.messageId === msg.id && (
          <div className="message-unread-divider" role="separator" data-unread-divider={msg.id}>
            <span>以下为新消息（{unreadDivider.count} 条未读）</span>
          </div>
        )}
        <div
          data-message-id={msg.id}
          data-assistant-kind={assistantKind}
          className={`message message-${msg.role}${msg.responseStatus ? ` message-${msg.responseStatus}` : ''}`}
        >
          {msg.role === 'assistant' && (
            <div className="message-avatar" aria-hidden="true">
              <CharacterAvatar character={character} />
            </div>
          )}
          <div className="message-body">
            {msg.role === 'assistant' && (
              <div className="message-header">
                <span className="message-sender">{character?.name || '联系人'}</span>
                <span className="message-time">{formatTime(msg.timestamp)}</span>
              </div>
            )}
            {searching && !focusMessageId && (msg.role !== 'user' || msg.toolData) && <SearchMatch text={searchableMessageText(msg)} query={normalizedQuery} />}
            <TrackedReminderActions message={msg} allMessages={messages} items={reminderItems} error={reminderError} active={active} onUpdated={updateReminder} onRetry={retryReminders}>
            <div className={`message-bubble${msg.agentNotice?.kind === 'question' ? ' agent-confirmation-card' : ''}`}>
              {msg.agentNotice?.kind === 'question' && !msg.agentNotice.interactionId && <><strong className="agent-confirmation-heading">任务确认</strong>{character?.id && <AgentQuestionState characterId={character.id} runId={msg.agentNotice.runId} content={msg.content} />}</>}
              {assistantKind && !msg.reminderIds?.length && <AssistantMessageLabel kind={assistantKind} />}
              {msg.imageUrl && (
                <img src={msg.imageUrl} className="message-image" alt="截图" onClick={() => setPreviewImage(msg.imageUrl!)} />
              )}
              {msg.communication?.source.kind === 'interaction' && msg.communication.characterId === character?.id && msg.role === 'assistant' && !searching ? (
                <ContactInteractionCard characterId={character.id} interactionId={msg.communication.source.interactionId} fallback={msg.content} />
              ) : msg.agentNotice?.interactionId && character?.id && !searching ? (
                <ContactInteractionCard characterId={character.id} interactionId={msg.agentNotice.interactionId} fallback={msg.content} onOpen={onAgentNotice ? () => onAgentNotice(msg.agentNotice!, 'work') : undefined} />
              ) : msg.toolData ? (
                <ToolActivityCard data={msg.toolData} />
              ) : msg.pluginData ? (
                <PluginMessageCard data={msg.pluginData} />
              ) : progressUpdate && !searching ? (
                <AgentProgressCard update={progressUpdate} />
              ) : msg.role === 'assistant' && msg.communication?.characterId === character?.id && (msg.communication?.intent === 'delivery' || msg.communication?.source.kind === 'proactive') ? (
                <><ContactMessageOutput body={linkedInteractions.content} communication={msg.communication} active={active} />{linkedInteractions.refs.map(ref => <ContactInteractionCard key={`${ref.characterId}:${ref.id}`} characterId={ref.characterId} interactionId={ref.id} fallback="待处理事项" showOwner />)}</>
              ) : msg.role === 'assistant' ? (
                <> <ReactMarkdown
                  remarkPlugins={[remarkGfm]}
                  components={{
                    a: ({ href, children }) => <ContactLink href={href}>{children}</ContactLink>,
                    table: ({ children }) => <div className="message-table-wrap"><table>{children}</table></div>,
                    code({ className, children }) {
                      const isBlock = className || String(children).includes('\n')
                      if (isBlock) {
                        return <CodeBlock className={className}>{String(children)}</CodeBlock>
                      }
                      return <code>{children}</code>
                    },
                    // react-markdown keeps its own <pre> around fenced code; the card
                    // renders its own pre, so unwrap to avoid nesting card-in-pre.
                    pre({ children }) {
                      return <>{children}</>
                    }
                  }}
                >{linkedInteractions.content}</ReactMarkdown>
                {linkedInteractions.refs.map(ref => <ContactInteractionCard key={`${ref.characterId}:${ref.id}`} characterId={ref.characterId} interactionId={ref.id} fallback="待处理事项" showOwner />)}
                </>
              ) : msg.id === editingId ? (
                <div className="message-edit">
                  <textarea
                    className="message-edit-textarea"
                    value={editDraft}
                    autoFocus
                    aria-label="编辑消息内容"
                    onChange={(e) => setEditDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Escape') {
                        e.preventDefault()
                        setEditingId('')
                      } else if (e.key === 'Enter' && !e.shiftKey) {
                        e.preventDefault()
                        commitEdit(msg.id)
                      }
                    }}
                  />
                  {index < messages.length - 1 && (
                    <div className="message-edit-warning" role="status">
                      保存将删除之后的 {messages.length - 1 - index} 条消息
                    </div>
                  )}
                  <div className="message-edit-actions">
                    <button type="button" onClick={() => setEditingId('')}>取消</button>
                    <button type="button" className="primary" onClick={() => commitEdit(msg.id)} disabled={!editDraft.trim() || isStreaming}>保存并重发</button>
                  </div>
                </div>
              ) : (
                msg.content && <span>{searching ? <SearchHighlight text={msg.content} query={normalizedQuery} /> : msg.content}</span>
              )}
              {msg.agentNotice?.kind === 'question' && !msg.agentNotice.interactionId && onAgentNotice && <div className="agent-message-links" role="group" aria-label="任务确认操作">
                <button type="button" onClick={() => onAgentNotice(msg.agentNotice!, 'work')}>查看并回复</button>
                <button type="button" onClick={() => onAgentNotice(msg.agentNotice!, 'history')}>查看本轮记录</button>
              </div>}
            </div>
            {msg.agentNotice && !msg.agentNotice.interactionId && msg.agentNotice.kind !== 'question' && onAgentNotice && <div className="agent-message-links" role="group" aria-label="工作进展来源">
              <button type="button" onClick={() => onAgentNotice(msg.agentNotice!, 'work')}>查看任务</button>
              <ContactDeliveryReceipt communication={msg.communication} />
              <button type="button" onClick={() => onAgentNotice(msg.agentNotice!, 'history')}>查看本轮记录</button>
            </div>}
            </TrackedReminderActions>
              {!msg.reminderIds?.length && sessionId && assistantKind && ['rest', 'task', 'snooze', 'task-backlog'].includes(assistantKind) && <ReminderActions sessionId={sessionId} message={msg} pending={snoozes} canPostpone={assistantKind !== 'task-backlog'} />}
            <div className={`message-meta${persistentActions ? ' is-persistent' : ''}`}>
              {msg.role !== 'assistant' && <span className="message-time">{formatTime(msg.timestamp)}</span>}
              {msg.responseStatus === 'stopped' && <span className="message-state">已停止</span>}
              <span className="message-meta-actions">
                {msg.role === 'assistant' && msg.content && !msg.toolData && (
                  <CopyButton text={msg.content} showLabel />
                )}
                {msg.role === 'user' && !isStreaming && !msg.agentNotice && !msg.toolData && !msg.pluginData && onEditMessage && msg.id !== editingId && (
                  <button
                    className="message-edit-btn"
                    onClick={() => { setEditingId(msg.id); setEditDraft(msg.content) }}
                    aria-label="编辑这条消息"
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M11.3 2.7l2 2L6 12l-3 1 1-3z"/>
                    </svg>
                    编辑
                  </button>
                )}
                {canRetry && (
                  <button
                    className="message-retry-btn"
                    onClick={() => onRetry?.(msg.id)}
                    aria-label={msg.responseStatus === 'error' ? '重试失败的回复' : '重新生成回复'}
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M13 5V2l-2 2A5.5 5.5 0 1013.5 8"/>
                    </svg>
                    {msg.responseStatus === 'error' ? '重试' : '重新生成'}
                  </button>
                )}
                {!isStreaming && index === messages.length - 1 && msg.role === 'assistant' && msg.responseStatus === 'stopped' && !msg.agentNotice && !msg.toolData && !msg.pluginData && onContinueMessage && (
                  <button
                    className="message-continue-btn"
                    onClick={() => onContinueMessage(msg.id)}
                    aria-label="继续生成这条回复"
                  >
                    <svg width="12" height="12" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                      <path d="M4 2.5v11l9-5.5z"/>
                    </svg>
                    继续生成
                  </button>
                )}
              </span>
            </div>
            {msg.contactCitations?.map((citation, index) => <ContactCitation key={index} citation={citation} />)}
            {msg.contactContext && <ContactContextReferences record={msg.contactContext} />}
            {msg.role === 'assistant' && msg.memoryRefs && msg.memoryRefs.length > 0 && (
              <details className="message-memory-refs">
                <summary>使用了 {memorySourceCount} 条长期记忆{memorySourceCount > msg.memoryRefs.length ? ` · 压缩为 ${msg.memoryRefs.length} 个主题` : ''}</summary>
                <ul>
                  {msg.memoryRefs.map((memory) => {
                    const key = `${msg.id}:${memory.id}`
                    return <li key={memory.id}>
                      <div><span>{memory.type}</span><p>{memory.content}</p>{memory.compressedCount && <em>合并 {memory.compressedCount} 条</em>}</div>
                      <div className="memory-ref-feedback" aria-label="评价这条记忆来源">
                        <button type="button" className={memory.feedback === 'helpful' ? 'selected' : ''} disabled={feedbackBusy === key || memory.feedback === 'helpful'} onClick={() => { void submitMemoryFeedback(msg.id, memory.id, memory.sourceIds, 'helpful') }} aria-label="这条记忆有帮助" title="有帮助">
                          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5.5 7L8 2.5c.5-.8 1.7-.4 1.6.6L9.3 6h3.1a1.4 1.4 0 011.3 1.8l-1.4 4.3a1.5 1.5 0 01-1.4 1H5.5M2 6.5h3.5v7H2z"/></svg>
                          有帮助
                        </button>
                        <button type="button" className={memory.feedback === 'unhelpful' ? 'selected negative' : ''} disabled={feedbackBusy === key || memory.feedback === 'unhelpful'} onClick={() => { void submitMemoryFeedback(msg.id, memory.id, memory.sourceIds, 'unhelpful') }} aria-label="这条记忆不准确" title="不准确">
                          <svg width="11" height="11" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d="M5.5 9L8 13.5c.5.8 1.7.4 1.6-.6L9.3 10h3.1a1.4 1.4 0 001.3-1.8l-1.4-4.3a1.5 1.5 0 00-1.4-1H5.5M2 2.5h3.5v7H2z"/></svg>
                          不准确
                        </button>
                        {memory.feedback === 'unhelpful' && <button type="button" className="correct" onClick={() => onCorrectMemory?.(memory.sourceIds?.[0] || memory.id)}>去修正</button>}
                      </div>
                    </li>
                  })}
                </ul>
                {feedbackError && <div className="memory-ref-feedback-error" role="alert">{feedbackError}</div>}
              </details>
            )}
          </div>
        </div>
        </div>
        )
      })}
      {useWindowing && end < messages.length && (
        <div style={{ height: windowed.endOffset }} aria-hidden="true" />
      )}
      {!searching && isStreaming && messages[messages.length - 1]?.role !== 'assistant' && (
        <div className="message message-assistant">
          <div className="message-avatar" aria-hidden="true">
            <CharacterAvatar character={character} />
          </div>
          <div className="message-body">
            <div className="message-bubble typing-indicator" role="status" aria-label={`${character?.name || '联系人'}正在回复`}>
              <span></span><span></span><span></span>
            </div>
          </div>
        </div>
      )}
      <div ref={bottomRef} style={{ height: 1 }} />
      </div>
    </div>
      {!searching && unreadAboveViewport && firstUnreadId && (
        <button type="button" className="message-jump-unread" onClick={() => scrollToMessage(firstUnreadId)}>
          ↑ 跳到第一条未读（{unreadMessages.length} 条未读）
        </button>
      )}
      {!searching && (hasNewContent || isAwayFromBottom) && (
        <button type="button" className={`message-jump-latest${hasNewContent || unreadMessages.length > 0 ? ' has-new' : ''}`} onClick={scrollToLatest}>
          {unreadMessages.length > 0 ? `还有 ${unreadMessages.length} 条未读 · 回到最新 ↓` : hasNewContent ? '有新内容 · 回到最新消息 ↓' : '回到底部 ↓'}
        </button>
      )}
    </div>
      {previewImage && <ImagePreview src={previewImage} onClose={() => setPreviewImage(null)} />}
    </>
  )
}
