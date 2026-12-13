import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { highlightCode, isSupportedLanguage } from '../../core/highlight'

const workspaceSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/useSessionWorkspace.ts'), 'utf8')
const inputSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/InputArea.tsx'), 'utf8')
const panelSource = ['ChatPanel/ChatPanel.tsx', 'ChatPanel/useChatCommands.ts', 'Workspace/Workspace.tsx', 'Workspace/useWorkspaceNavigation.ts', 'Workspace/useWorkspaceOverlays.ts'].map(path => readFileSync(resolve(process.cwd(), 'src/renderer/src/components', path), 'utf8')).join('\n')
const messageAreaSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/MessageArea.tsx'), 'utf8')
const chatPanelCssSource = readFileSync(resolve(process.cwd(), 'src/renderer/src/components/ChatPanel/ChatPanel.css'), 'utf8')

describe('syntax highlighting', () => {
  it('highlights known languages into hljs markup', async () => {
    const html = await highlightCode('const x = 1', 'typescript')
    expect(html).toContain('hljs-')
    expect(html).toContain('const')
  })

  it('resolves common language aliases', async () => {
    expect(await highlightCode('print(1)', 'py')).toContain('hljs-')
    expect(await highlightCode('echo hi', 'sh')).toContain('hljs-')
    expect(await highlightCode('<div></div>', 'html')).toContain('hljs-')
  })

  it('returns null for unknown or empty languages so plain rendering takes over', async () => {
    expect(await highlightCode('hello', 'not-a-language')).toBeNull()
    expect(await highlightCode('hello', '')).toBeNull()
    expect(await highlightCode('hello', '  ')).toBeNull()
  })

  it('reports language support synchronously without loading the highlighter', () => {
    expect(isSupportedLanguage('typescript')).toBe(true)
    expect(isSupportedLanguage('PY')).toBe(true)
    expect(isSupportedLanguage('not-a-language')).toBe(false)
    expect(isSupportedLanguage('')).toBe(false)
  })

  it('skips the async highlight round-trip for unsupported languages', () => {
    expect(messageAreaSource).toContain('isSupportedLanguage(lang)')
  })
})

describe('stream render throttling', () => {
  it('buffers chunks and flushes on a cadence instead of rendering per chunk', () => {
    expect(workspaceSource).toContain('STREAM_RENDER_INTERVAL_MS')
    expect(workspaceSource).toContain('scheduleRender()')
    expect(workspaceSource).toContain('renderAccumulated')
  })

  it('flushes buffered content before done, tool boundaries and manual stop', () => {
    expect(workspaceSource).toContain('generation.flushRender = renderAccumulated')
    expect(workspaceSource).toContain('generation.flushRender?.()')
    const doneIndex = workspaceSource.indexOf('if (done) {')
    const flushIndex = workspaceSource.indexOf('flushSync(() => renderAccumulated())', doneIndex)
    const visibilityIndex = workspaceSource.indexOf('const viewport = replyViewportRef.current', doneIndex)
    const finishIndex = workspaceSource.indexOf('finishGeneration(viewport?', doneIndex)
    expect(flushIndex).toBeGreaterThan(doneIndex)
    expect(flushIndex).toBeLessThan(visibilityIndex)
    expect(visibilityIndex).toBeLessThan(finishIndex)
  })
})

describe('per-session character resolution', () => {
  it('mirrors the session list so generations resolve characters without state churn', () => {
    expect(workspaceSource).toContain('const sessionsRef = useRef<ChatSessionSummary[]>([])')
    expect(workspaceSource).toContain('sessionsRef.current = sessions')
  })

  it('resolves the character from the session being generated, not the active one', () => {
    expect(workspaceSource).toContain('sessionsRef.current.find((session) => session.id === sessionId)?.characterId')
    expect(workspaceSource).toContain('resolveCharacterSoul(character, config)')
    expect(workspaceSource).not.toContain('charactersRef.current.find((character) => character.id === activeCharacterIdRef.current)')
  })

  it('forwards the session character id into streamChat', () => {
    expect(workspaceSource).toContain('character && character.id !== DEFAULT_CHARACTER_ID ? character.id : undefined')
  })

  it('displays the character model and routes model changes through characters.update', () => {
    expect(panelSource).toContain('model={activeCharacter && activeCharacter.id !== DEFAULT_CHARACTER_ID && activeCharacter.model ? activeCharacter.model : config.model}')
    expect(panelSource).toContain('characters.update(activeCharacter.id, {')
  })

  it('derives customCharacterActive instead of re-testing the builtIn flag inline', () => {
    expect(panelSource).toContain('const customCharacterActive = Boolean(activeCharacter && activeCharacter.id !== DEFAULT_CHARACTER_ID)')
  })

  it('does not gate sending on the global AI config while a custom character is active', () => {
    expect(panelSource).toContain('if (!customCharacterActive && !isAIConfigured(config)) {')
    expect(panelSource).not.toContain('if (!isAIConfigured(config)) {')
  })

  it('suppresses the global-config onboarding card for custom characters', () => {
    expect(panelSource).toContain('{showOnboarding && !customCharacterActive && <OnboardingCard')
  })
})

describe('message windowing', () => {
  it('only windows long sessions and keys the reset on the session, not the length', () => {
    expect(messageAreaSource).toContain('messages.length > 40')
    expect(messageAreaSource).toContain('messages[0].id')
    expect(messageAreaSource).toContain('useMessageWindow(scrollRef')
  })

  it('keeps scrollbar geometry with placeholders above and below the window', () => {
    expect(messageAreaSource).toContain('windowed.startOffset')
    expect(messageAreaSource).toContain('windowed.endOffset')
    expect(messageAreaSource).toContain('end < messages.length')
  })
})

describe('code block card styling', () => {
  it('keeps a clean code header without decorative traffic-light dots', () => {
    expect(messageAreaSource).not.toContain('code-block-dots')
    expect(messageAreaSource).toContain('code-block-lang')
    expect(chatPanelCssSource).not.toContain('.code-block-dots')
  })

  it('unwraps the markdown pre so the card is not nested in a second pre', () => {
    expect(messageAreaSource).toContain('pre({ children })')
  })

  it('keeps legacy bubble pre/code rules from restyling the card', () => {
    expect(chatPanelCssSource).not.toContain('.message-assistant .message-bubble pre {')
    expect(chatPanelCssSource).not.toContain('.message-bubble pre,')
    expect(chatPanelCssSource).toContain('.message-assistant .message-bubble :not(pre) > code')
    expect(chatPanelCssSource).toContain('.message-bubble :not(pre) > code')
  })

  it('keeps every code card at one unified width', () => {
    const block = chatPanelCssSource.slice(
      chatPanelCssSource.indexOf('.code-block {'),
      chatPanelCssSource.indexOf('.code-block-header')
    )
    expect(block).not.toContain('fit-content')
    expect(block).toContain('max-width: 100%')
  })

  it('wraps code lines at spaces without breaking tokens mid-word', () => {
    const pre = chatPanelCssSource.slice(
      chatPanelCssSource.indexOf('.code-block pre {'),
      chatPanelCssSource.indexOf('.code-block .hljs-comment')
    )
    expect(pre).toContain('overflow-wrap: normal')
    expect(pre).toContain('word-break: normal')
    expect(pre).not.toContain('anywhere')
    expect(pre).not.toContain('break-word')
  })

  it('uses the card radius, 13px code font and accent copy button', () => {
    const block = chatPanelCssSource.slice(
      chatPanelCssSource.indexOf('.code-block {'),
      chatPanelCssSource.indexOf('.code-block-header')
    )
    expect(block).toContain('var(--radius-xl)')
    expect(block).toContain('box-shadow')

    const code = chatPanelCssSource.slice(
      chatPanelCssSource.indexOf('.code-block pre code'),
      chatPanelCssSource.indexOf('.code-block .hljs-comment')
    )
    expect(code).toContain('var(--font-md)')

    const copyStart = chatPanelCssSource.indexOf('.code-block-header .copy-btn')
    const hoverStart = chatPanelCssSource.indexOf('.code-block-header .copy-btn:hover', copyStart)
    const copyBtn = chatPanelCssSource.slice(copyStart, chatPanelCssSource.indexOf('}', hoverStart) + 1)
    expect(copyBtn).toContain('var(--accent)')
    expect(copyBtn).not.toContain('rgba(255, 255, 255')
  })
})

describe('composer history navigation', () => {
  it('exposes a history prop and browses it with arrow keys', () => {
    expect(inputSource).toContain('history?: string[]')
    expect(inputSource).toContain('historyIndex')
    expect(inputSource).toContain("e.key === 'ArrowUp' && history.length > 0")
    expect(inputSource).toContain("e.key === 'ArrowDown' && historyIndex !== null")
  })

  it('feeds session user messages into the composer history', () => {
    expect(panelSource).toContain('inputHistory')
    expect(panelSource).toContain("message.role === 'user' && !message.toolData")
    expect(panelSource).toContain('history={inputHistory}')
  })
})

describe('message edit and continue generation', () => {
  it('seeds append-mode generations with the stopped message content', () => {
    expect(workspaceSource).toContain("options.appendTo?.seedContent ?? ''")
    expect(workspaceSource).toContain('options.appendTo?.messageId ??')
    expect(workspaceSource).toContain('appendTo?: GenerationAppend')
    expect(workspaceSource).toContain('从中断处自然地继续写完剩余内容')
  })

  it('exposes edit and continue handlers guarded like retry', () => {
    expect(workspaceSource).toContain('const editUserMessage = useCallback')
    expect(workspaceSource).toContain('const continueAssistantMessage = useCallback')
    expect(workspaceSource).toContain('getEditedConversation(messages, messageId, newContent)')
    expect(workspaceSource).toContain('getContinuationSeed(messages, messageId)')
    expect(workspaceSource).toMatch(/editUserMessage,\r?\n\s+continueAssistantMessage/)
  })

  it('reuses the stopped placeholder constant', () => {
    expect(workspaceSource).toContain('STOPPED_PLACEHOLDER_CONTENT')
    expect(workspaceSource).not.toContain("'已停止生成。'")
  })

  it('preserves partial content when a continuation errors out', () => {
    expect(workspaceSource).toContain('content: options.appendTo ? (accumulated || STOPPED_PLACEHOLDER_CONTENT) : `请求失败：${message}`')
  })

  it('keeps a failed continuation continuable instead of degrading to retry', () => {
    expect(workspaceSource).toContain("responseStatus: options.appendTo ? 'stopped' : 'error'")
    expect(workspaceSource).toContain('继续生成失败：')
  })

  it('keeps the original memory refs while continuing', () => {
    expect(workspaceSource).toContain('memoryRefs: options.appendTo ? message.memoryRefs : memoryRefs')
  })

  it('re-proposes memory for edited text and wires both actions into MessageArea', () => {
    expect(panelSource).toContain('const proposeMemories = useCallback')
    expect(panelSource).toContain('proposeMemories(newContent, sessionId, messageId)')
    expect(panelSource).toContain('const handleEditMessage = useCallback')
    expect(panelSource).toContain('onEditMessage={handleEditMessage}')
    expect(panelSource).toContain('onContinueMessage={continueAssistantMessage}')
  })

  it('edits user messages inline with a truncation warning', () => {
    expect(messageAreaSource).toContain('onEditMessage?: (messageId: string, newContent: string) => void')
    expect(messageAreaSource).toContain('const [editingId, setEditingId]')
    expect(messageAreaSource).toContain('保存并重发')
    expect(messageAreaSource).toContain('保存将删除之后的')
    expect(messageAreaSource).toContain("e.key === 'Escape'")
    expect(messageAreaSource).toContain("e.key === 'Enter' && !e.shiftKey")
  })

  it('continues stopped assistant messages in place', () => {
    expect(messageAreaSource).toContain('onContinueMessage?: (messageId: string) => void')
    expect(messageAreaSource).toContain('继续生成')
    expect(messageAreaSource).toContain("msg.responseStatus === 'stopped' && !msg.agentNotice && !msg.toolData")
  })
})
