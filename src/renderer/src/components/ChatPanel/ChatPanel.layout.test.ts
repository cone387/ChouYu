import { readFileSync } from 'fs'
import { resolve } from 'path'
import { describe, expect, it } from 'vitest'

const stylesheet = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/ChatPanel.css'), 'utf8')
const panelSource = ['ChatPanel/ChatPanel.tsx', 'ChatPanel/useChatCommands.ts', 'Workspace/Workspace.tsx', 'Workspace/useWorkspaceNavigation.ts', 'Workspace/useWorkspaceOverlays.ts'].map(path => readFileSync(resolve(process.cwd(), 'src/renderer/src/components', path), 'utf8')).join('\n')
const panelResizeSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/usePanelResize.ts'), 'utf8')
const workspaceSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/useSessionWorkspace.ts'), 'utf8')
const workspaceHookSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/useSessionWorkspace.ts'), 'utf8')
const sidebarSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ConversationSidebar/ConversationSidebar.tsx'), 'utf8')
const workspaceHeaderSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/Workspace/WorkspaceHeader.tsx'), 'utf8')
const sidebarStylesheet = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ConversationSidebar/ConversationSidebar.css'), 'utf8')
const inputSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/InputArea.tsx'), 'utf8')
const messageSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/MessageArea.tsx'), 'utf8')
const memoryServiceSource = readFileSync(resolve(process.cwd(), 'src/main/memory/service.ts'), 'utf8')

describe('chat layout guardrails', () => {
  it('keeps the composer on one row and never enables horizontal scrolling', () => {
    expect(stylesheet).toMatch(/\.input-toolbar\s*\{[\s\S]*flex-wrap:\s*nowrap/)
    // Code blocks and wide markdown tables may scroll horizontally; the panel itself must not.
    const codePre = stylesheet.slice(
      stylesheet.indexOf('.code-block pre {'),
      stylesheet.indexOf('.code-block pre code')
    )
    const tableWrap = stylesheet.slice(
      stylesheet.indexOf('.message-table-wrap {'),
      stylesheet.indexOf('.message-bubble table {')
    )
    expect(stylesheet.replace(codePre, '').replace(tableWrap, '')).not.toMatch(/overflow-x\s*:\s*(auto|scroll)/)
  })

  it('keeps upward menus visible while message content remains clipped safely', () => {
    expect(stylesheet).toMatch(/\.chat-panel-main\s*\{[\s\S]*overflow:\s*visible/)
    expect(stylesheet).toMatch(/\.message-bubble\s*\{[\s\S]*overflow-x:\s*hidden/)
  })

  it('keeps short session workspaces compact and anchors the composer', () => {
    expect(stylesheet).toMatch(/\.chat-panel-workspace\s*\{[\s\S]*height:\s*auto/)
    expect(stylesheet).toMatch(/\.chat-panel-main > \.input-area,\s*\.chat-composer-dock > \.input-area\s*\{\s*margin-top:\s*auto/)
    expect(stylesheet).toMatch(/\.panel-resize-edge\s*\{[\s\S]*cursor:\s*ns-resize/)
    expect(panelResizeSource).toContain('getDefaultPanelHeight(window.innerHeight)')
    expect(panelSource).toContain('height: geometry.height')
    expect(panelSource).toContain('getWorkspaceGeometry(displayMode, maximized')
    expect(panelSource).toContain("(['top', 'bottom'] as const)")
  })

  it('keeps the conversation header cursor consistent with the chat top bar', () => {
    expect(sidebarStylesheet).toMatch(/\.conversation-sidebar-header\.chat-panel-drag-handle\s*\{[\s\S]*cursor:\s*default !important/)
    expect(sidebarStylesheet).toContain('.conversation-sidebar-header.chat-panel-drag-handle:active { cursor: grabbing !important; }')
    expect(sidebarSource).toContain('chat-panel-drag-handle')
  })

  it('keeps workspaces mounted behind shared navigation and resize controls', () => {
    expect(panelSource).toContain('<WorkspaceNav activePage={activePage}')
    expect(panelSource).toContain('hidden={!showMemoryWorkspace}')
    expect(panelSource).toContain('hidden={!isChat}')
    expect(panelSource).toContain('<MemorySettingsTab')
    expect(panelSource).toContain('visitedPages.memory')
    expect(panelSource).toContain("(['top', 'bottom'] as const)")
  })

  it('routes remote memory search through the selected Mem0 engine', () => {
    expect(memoryServiceSource).toContain('searchRemote')
    expect(memoryServiceSource).toContain('return remote.map')
    expect(panelSource).not.toContain('memorySyncProvider')
  })

  it('exposes the header session-list toggle with persisted visibility', () => {
    expect(workspaceHeaderSource).toContain('onToggleSessions?: () => void')
    expect(workspaceHeaderSource).toContain('aria-pressed={sessionsVisible}')
    expect(workspaceHeaderSource).toContain("title={sessionsVisible ? '隐藏对话列表' : '显示对话列表'}")
    expect(panelSource).toContain('sessionsVisible={sessionsVisible}')
    expect(panelSource).toContain('onToggleSessions={isChat ? toggleSessionSidebar : undefined}')
    expect(panelSource).not.toContain('onClose={() => setShowSessions(false)}')
    expect(panelSource).toContain('dragHandleProps={dragHandleProps}')
    expect(sidebarSource).not.toContain('aria-label="关闭对话列表"')
  })

  it('persists forced session visibility when switching to non-chat modes', () => {
    const changeDisplayModeSource = panelSource.slice(
      panelSource.indexOf('const changeDisplayMode'),
      panelSource.indexOf('const refreshPlugins')
    )
    expect(changeDisplayModeSource).toContain('persistSessionsVisible(true)')
    expect(panelSource).toContain('persistSessionsVisible(next)')
  })

  it('places session actions beside the preview without covering the time', () => {
    expect(sidebarStylesheet).toMatch(/\.conversation-item-menu\s*\{[\s\S]*right:\s*10px[\s\S]*top:\s*28px/)
    expect(sidebarStylesheet).toMatch(/\.conversation-menu-trigger\s*\{[\s\S]*width:\s*28px[\s\S]*height:\s*28px/)
    expect(sidebarSource).toContain('aria-haspopup="menu"')
    expect(sidebarSource).toContain('role="menuitem"')
    expect(sidebarStylesheet).toMatch(/\.conversation-item-preview-row\s*\{[^}]*padding-right:\s*28px/)
  })

  it('preserves visible session order while switching the active card', () => {
    expect(workspaceSource).toContain('mergeSessionsInCurrentOrder')
    expect(workspaceSource).toContain('await persistCurrentSession(true)')
    expect(workspaceSource).toContain('const workspace = await window.electronAPI.db.selectSession(id)')
    expect(workspaceSource).toContain('applyWorkspace(workspace, true)')
  })

  it('persists panel height and explicit sidebar visibility changes', () => {
    expect(panelResizeSource).toContain('PANEL_HEIGHT_STATE_KEY')
    expect(panelSource).toContain('SESSION_SIDEBAR_STATE_KEY')
    expect(panelResizeSource).toContain('db.setState(PANEL_HEIGHT_STATE_KEY')
    expect(panelSource).toContain('db.setState(SESSION_SIDEBAR_STATE_KEY')
    expect(panelResizeSource).toContain('SESSION_SIDEBAR_WIDTH_STATE_KEY')
    expect(panelSource).toContain('aria-label="调整会话列表宽度"')
    expect(panelSource).toContain('style={{ left: sessionSidebarWidth - 4 }}')
    expect(panelResizeSource).toContain('CHAT_CONTENT_WIDTH_STATE_KEY')
    expect(panelSource).toContain('aria-label="调整聊天内容区宽度"')
    expect(stylesheet).toMatch(/\.chat-content-resize-edge\s*\{[\s\S]*cursor:\s*ew-resize/)
    expect(stylesheet).toMatch(/\.chat-content-resize-edge:hover,[\s\S]*box-shadow:\s*none/)
  })

  it('keeps panel dimension resizing inside the dedicated hook', () => {
    expect(panelSource).toContain('usePanelResize({')
    expect(panelSource).not.toContain('panelResizeRef')
    expect(panelSource).not.toContain('sidebarResizeRef')
    expect(panelSource).not.toContain('contentResizeRef')
    expect(panelResizeSource).toContain('startTop + startHeight - nextHeight')
  })

  it('focuses the composer only on explicit chat-entry transitions', () => {
    expect(inputSource).toContain('focusRequest?: number')
    expect(inputSource).toContain('isStreaming?: boolean')
    expect(inputSource).toContain('focus({ preventScroll: true })')
    expect(inputSource).toContain('restoreComposerFocus()')
    expect(inputSource).toContain('textarea.disabled) return false')
    expect(inputSource).toContain('if (focusComposer()) focusAfterSendRef.current = false')
    expect(inputSource).not.toContain('setTimeout(tryFocus')
    expect(panelSource).toContain('requestComposerFocus()')
    expect(panelSource).toContain('focusRequest={composerFocusRequest}')
  })

  it('keeps AI generations isolated by session while navigating', () => {
    expect(workspaceSource).toContain('sessionGenerationsRef')
    expect(workspaceSource).toContain('requestSessionRef')
    expect(workspaceSource).toContain('sessionMessagesRef')
    expect(panelSource).toContain('useSessionWorkspace({')
    expect(panelSource).not.toContain('stopActiveResponse()')
    expect(sidebarSource).toContain('streamingSessionIds.has(session.id)')
  })

  it('keeps the composer enabled while a response is streaming and queues follow-up sends', () => {
    expect(panelSource).toContain('disabled={!workspaceLoaded}')
    expect(panelSource).toContain('isStreaming={isStreaming}')
    expect(inputSource).toContain('isStreaming?: boolean')
    expect(workspaceSource).toContain('if (sessionGenerationsRef.current.has(sessionId))')
    expect(workspaceSource).toContain('pendingGenerationsRef')
  })

  it('shows memory extraction status without blocking the composer', () => {
    expect(panelSource).toContain('正在分析这条消息是否需要记住')
    expect(panelSource).toContain('memory-write-notice')
    expect(panelSource).toContain('Mem0 记忆写入失败')
  })

  it('keeps ambiguous identity statements out of assistant claims', () => {
    expect(workspaceSource).toContain('像“我叫不上”这类歧义表达应先询问确认')
    expect(workspaceSource).toContain('记忆写入由系统单独分析并反馈')
  })
})

describe('contacts workspace wiring', () => {
  it('mixes every character’s sessions without re-sorting workspace order', () => {
    expect(panelSource).toContain('const visibleSessions = sessions')
    expect(workspaceSource).toContain('preserveSessionOrder = true')
    expect(panelSource).not.toContain('visibleSessions = useMemo(() => sessions.filter')
  })

  it('aborts generations of sessions removed with their character and keeps sidebar order', () => {
    expect(panelSource).toContain('stopSessionResponse(session.id)')
    expect(panelSource).toContain('applyWorkspace(workspace, true)')
  })

  it('refetches the model list whenever the active session changes provider context', () => {
    expect(inputSource).toContain('}, [refreshModels, sessionId])')
  })
})

describe('contacts presence in the chat surface', () => {
  it('carries the character category through chat-side model switches', () => {
    expect(panelSource).toMatch(/characters\.update\(activeCharacter\.id, \{[\s\S]*?category: activeCharacter\.category/)
  })

  it('renders a clickable contact info bar for every character including the built-in', () => {
    expect(panelSource).not.toContain('character-context-chip')
    expect(panelSource).toContain('character-context-bar')
    expect(panelSource).toContain('data-character-bar={activeCharacter.id}')
    expect(panelSource).toContain('openContactsDetail(activeCharacter.id)')
    expect(panelSource).toContain('focusCharacterId={contactsFocusId}')
    expect(panelSource).toContain('onFocusConsumed={clearContactsFocus}')
    expect(panelSource).toMatch(/activeCharacter\.category && <span className="character-context-category">/)
    expect(panelSource).toContain('!(showOnboarding && !customCharacterActive)')
    expect(stylesheet).toMatch(/\.character-context-main\s*\{[\s\S]*?border-radius:\s*var\(--radius-pill\)/)
    expect(stylesheet).toMatch(/\.character-context-avatar\s*\{[\s\S]*?border-radius:\s*50%/)
    expect(stylesheet).toMatch(/\.character-context-main:hover\s*\{[\s\S]*?border-color/)
  })

  it('shows the character avatar and name on session cards', () => {
    expect(sidebarSource).toContain('characters.find((item) => item.id === (session.characterId || DEFAULT_CHARACTER_ID))')
    expect(sidebarSource).toContain('conversation-item-avatar')
    expect(sidebarSource).toContain('conversation-item-character')
    expect(sidebarSource).toContain('DEFAULT_CHARACTER_NAME')
    expect(sidebarSource).toContain('<CharacterAvatar character={character} />')
    expect(sidebarStylesheet).toMatch(/\.conversation-item-main\s*\{[\s\S]*?flex-direction:\s*row/)
    expect(sidebarStylesheet).toMatch(/\.conversation-item-avatar\s*\{[^}]*border-radius:\s*var\(--radius-round\)/)
    expect(sidebarStylesheet).toMatch(/\.conversation-item-body\s*\{[\s\S]*?min-width:\s*0/)
    expect(sidebarStylesheet).toMatch(/\.conversation-item-character,[^}]*text-overflow:\s*ellipsis/)
  })
})

describe('assistant contact wiring', () => {
  it('focuses the assistant session on demand and follows main-side session updates', () => {
    expect(panelSource).toContain('assistantFocusRequest?: number')
    expect(panelSource).toContain('void focusAssistant().catch')
    expect(panelSource).toContain('createStoredSession(DEFAULT_CHARACTER_ID, current)')
    expect(panelSource).toContain('onSessionsChanged')
    expect(panelSource).toContain('const targetId = messageId ?? messages[messages.length - 1]?.id')
    expect(panelSource).toContain('db.markSessionRead(activeSessionId, targetId)')
    expect(workspaceHookSource).toContain('mergeForeignMessages')
  })

  it('badges assistant unread on session cards', () => {
    expect(sidebarSource).toContain('conversation-item-unread')
    expect(sidebarSource).toContain("session.unreadCount > 99 ? '99+'")
    expect(sidebarStylesheet).toMatch(/\.conversation-item-unread\s*\{[^}]*background: var\(--error\);[^}]*color: var\(--on-error\)/)
  })

  it('offers snooze only on assistant replies', () => {
    expect(messageSource).toContain('canSnooze?: boolean')
    expect(messageSource).toContain('<ReminderActions sessionId={sessionId}')
    expect(panelSource).toContain('canSnooze={activeCharacterId === DEFAULT_CHARACTER_ID}')
    expect(panelSource).toContain('sessionId={activeSessionId}')
    expect(stylesheet).toContain('.message-snooze-btn')
  })

  it('preserves user newlines, wraps work toolbar on narrow widths, and aligns dock overlays', () => {
    const workToolbarStylesheet = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/ContactWorkToolbar.css'), 'utf8')
    expect(stylesheet).toMatch(/\.message-user \.message-bubble\s*\{[\s\S]*white-space:\s*pre-wrap/)
    expect(stylesheet).toMatch(/\.character-context-avatar\s*\{[\s\S]*overflow:\s*hidden/)
    expect(stylesheet).toContain('.character-context-bar-inner')
    expect(stylesheet).toContain('.chat-composer-dock > .clear-session-confirm')
    expect(stylesheet).not.toContain('rgba(106, 92, 231, 0.04)')
    expect(workToolbarStylesheet).toMatch(/\.contact-work-strip\s*\{[^}]*flex-wrap:\s*wrap/)
  })
})
