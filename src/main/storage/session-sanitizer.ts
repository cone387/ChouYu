import { randomUUID } from 'crypto'
import { sanitizeAgentMessageRef } from '../../shared/agents'
import { normalizeAssistantMessageKind } from '../../shared/assistant-message'
import { ASSISTANT_CHARACTER_ID, DEFAULT_CHARACTER_ID } from '../../shared/characters'
import { sanitizeCitations, validateCitationShapes } from '../../shared/contact-citations'
import { sanitizeContactCommunication } from '../../shared/contact-communication'
import { sanitizeContactContext } from '../../shared/contact-content'
import type { ChatSession, Message } from '../../shared/conversations'
import { normalizeTaskReminderRef } from '../../shared/reminders'
import { deriveSessionTitle, normalizeSessionTitle } from '../../shared/sessions'
import type { ToolActivityData } from '../../shared/tools'
import { isAttachmentReference } from '../attachment-store'

export function sanitizeToolData(value: unknown): ToolActivityData | undefined {
  if (!value || typeof value !== 'object') return undefined
  const input = value as Partial<ToolActivityData>
  if (typeof input.callId !== 'string' || typeof input.name !== 'string' || typeof input.displayName !== 'string') return undefined
  if (!['safe', 'read', 'write'].includes(String(input.risk))) return undefined
  if (!['requested', 'running', 'completed', 'denied', 'expired', 'cancelled', 'error'].includes(String(input.status))) return undefined
  const status = input.status as ToolActivityData['status']
  const interrupted = status === 'requested' || status === 'running'
  return {
    callId: input.callId.slice(0, 128),
    name: input.name.slice(0, 64),
    displayName: input.displayName.slice(0, 100),
    taskId: typeof input.taskId === 'string' ? input.taskId.slice(0, 200) : undefined,
    taskRefs: Array.isArray(input.taskRefs) ? input.taskRefs.slice(0, 20).flatMap(ref =>
      ref && typeof ref.id === 'string' && typeof ref.title === 'string'
        ? [{ id: ref.id.slice(0, 200), title: ref.title.slice(0, 200), detail: typeof ref.detail === 'string' ? ref.detail.slice(0, 300) : undefined }] : []) : undefined,
    risk: input.risk as ToolActivityData['risk'],
    status: interrupted ? 'error' : status,
    summary: interrupted
      ? '上次工具执行已中断'
      : typeof input.summary === 'string' ? input.summary.slice(0, 500) : undefined
  }
}

export function sanitizeMemoryRefs(value: unknown): Message['memoryRefs'] {
  if (!Array.isArray(value)) return undefined
  return value.slice(0, 12).flatMap((item) => {
    if (!item || typeof item !== 'object') return []
    const ref = item as Record<string, unknown>
    if (typeof ref.id !== 'string' || typeof ref.content !== 'string' || typeof ref.type !== 'string') return []
    return [{
      id: ref.id.slice(0, 128),
      content: ref.content.slice(0, 500),
      type: ref.type.slice(0, 40),
      feedback: ref.feedback === 'helpful' || ref.feedback === 'unhelpful' ? ref.feedback : undefined,
      sourceIds: Array.isArray(ref.sourceIds) ? ref.sourceIds.filter((id): id is string => typeof id === 'string').slice(0, 12).map((id) => id.slice(0, 128)) : undefined,
      clusterId: typeof ref.clusterId === 'string' ? ref.clusterId.slice(0, 128) : undefined,
      compressedCount: typeof ref.compressedCount === 'number' && Number.isFinite(ref.compressedCount) ? Math.min(12, Math.max(2, Math.round(ref.compressedCount))) : undefined
    }]
  })
}

export function sanitizeMessages(value: unknown): Message[] {
  if (!Array.isArray(value)) return []
  return value
    .filter((message): message is Message => Boolean(
      message && typeof message === 'object' && ['user', 'assistant', 'system'].includes(message.role)
    ))
    .map((message) => ({
      ...message,
      id: String(message.id || randomUUID()).slice(0, 128),
      content: String(message.content ?? ''),
      timestamp: Number.isFinite(message.timestamp) ? message.timestamp : Date.now(),
      editRevision: message.role === 'user' && Number.isSafeInteger(message.editRevision) && message.editRevision! > 0 ? message.editRevision : undefined,
      replyCompletedAt: message.role === 'assistant' && !message.toolData && !message.responseStatus
        && String(message.content ?? '').trim() && Number.isFinite(message.replyCompletedAt) && Number(message.replyCompletedAt) > 0
        ? Number(message.replyCompletedAt) : undefined,
      replyReadAt: Number.isFinite(message.replyReadAt) && Number(message.replyReadAt) > 0 ? Number(message.replyReadAt) : undefined,
      responseStatus: message.responseStatus === 'error' || message.responseStatus === 'stopped'
        ? message.responseStatus
        : undefined,
      snoozeKey: typeof message.snoozeKey === 'string' ? message.snoozeKey.slice(0, 1000) : undefined,
      taskReminder: message.role === 'assistant' ? normalizeTaskReminderRef(message.taskReminder) : undefined,
      assistantKind: message.role === 'assistant' ? normalizeAssistantMessageKind(message.assistantKind) : undefined,
      agentNotice: message.role === 'assistant' ? sanitizeAgentMessageRef(message.agentNotice) : undefined,
      communication: message.role === 'assistant' ? sanitizeContactCommunication(message.communication) : undefined,
      toolData: sanitizeToolData(message.toolData),
      memoryRefs: sanitizeMemoryRefs(message.memoryRefs),
      contactCitations: sanitizeCitations(message.contactCitations),
      contactContext: sanitizeContactContext(message.contactContext),
      imageUrl: typeof message.imageUrl === 'string' ? message.imageUrl : undefined
    }))
}

export function createSession(messages: Message[] = [], title?: string, now = Date.now(), characterId: string = DEFAULT_CHARACTER_ID): ChatSession {
  return {
    id: randomUUID(),
    title: title ? normalizeSessionTitle(title) : deriveSessionTitle(messages),
    messages: sanitizeMessages(messages),
    characterId,
    createdAt: now,
    updatedAt: now
  }
}

export function normalizeSessions(value: unknown): ChatSession[] {
  if (!Array.isArray(value)) return []
  const ids = new Set<string>()
  return value
    .filter((item) => item && typeof item === 'object')
    .map((item) => {
      const input = item as Partial<ChatSession>
      const id = typeof input.id === 'string' && input.id && !ids.has(input.id) ? input.id.slice(0, 128) : randomUUID()
      ids.add(id)
      const messages = sanitizeMessages(input.messages)
      // Preserve unread history when the former notification-only contact joins ChouYu.
      if (input.characterId === ASSISTANT_CHARACTER_ID) {
        for (const message of messages) if (message.role === 'assistant' && !message.assistantKind) message.assistantKind = 'notification'
      }
      const createdAt = Number.isFinite(input.createdAt) ? Number(input.createdAt) : Date.now()
      const updatedAt = Number.isFinite(input.updatedAt) ? Number(input.updatedAt) : createdAt
      const lastReadAt = Number.isFinite(input.lastReadAt) ? Number(input.lastReadAt) : undefined
      return {
        id,
        title: normalizeSessionTitle(typeof input.title === 'string' ? input.title : deriveSessionTitle(messages)),
        messages,
        characterId: input.characterId === ASSISTANT_CHARACTER_ID ? DEFAULT_CHARACTER_ID : typeof input.characterId === 'string' && input.characterId.trim() ? input.characterId.trim().slice(0, 128) : DEFAULT_CHARACTER_ID,
        createdAt,
        updatedAt,
        ...(lastReadAt !== undefined ? { lastReadAt } : {})
      }
    })
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function parseStoreJson<T extends { version?: unknown; sessions?: unknown; messages?: unknown }>(text: string, maxVersion: number): T {
  const data = JSON.parse(text) as T
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid store')
  if (typeof data.version === 'number' && data.version > maxVersion) throw new Error('NEWER_STORE_VERSION')
  if (!Array.isArray(data.sessions) && !Array.isArray(data.messages)) throw new Error('Invalid conversations')
  if (data.sessions !== undefined && (!Array.isArray(data.sessions) || data.sessions.some((session) =>
    !session || typeof session !== 'object' || !Array.isArray((session as { messages?: unknown }).messages)
  ))) throw new Error('Invalid session')
  return data
}

/** Merge renderer-submitted messages with authoritative durable receipts, attachments, and proactive deliveries. */
export function reconcileSavedSessionMessages(
  session: ChatSession,
  messages: Message[],
  readState: (key: string) => string | null
): Message[] {
  const verifiedContexts = new Map<string, Message['contactContext']>()
  for (const message of messages) {
    const previous = session.messages.find(m => m.id === message.id)?.contactContext
    if (previous) verifiedContexts.set(message.id, previous)
    if (message.contactContext) {
      let actual: Message['contactContext']
      try { actual = sanitizeContactContext(JSON.parse(readState(`contact-context:${message.contactContext.requestId}`) || 'null')) } catch { /* malformed receipts are not evidence */ }
      if (actual?.characterId === session.characterId && message.role === 'assistant') verifiedContexts.set(message.id, actual)
    }
  }
  for (const message of messages) if (message.contactCitations !== undefined) {
    const refs = validateCitationShapes(message.contactCitations)
    if (refs.some(c => c.ref.characterId !== session.characterId)) throw new Error('正文引用与会话联系人不匹配。')
  }
  const previousImages = new Map(session.messages.filter((message) => message.imageUrl && isAttachmentReference(message.imageUrl)).map((message) => [message.id, message.imageUrl]))
  const previousSnoozeKeys = new Map(session.messages.filter(m => m.snoozeKey).map(m => [m.id, m.snoozeKey]))
  const previousReminders = new Map(session.messages.filter(m => m.taskReminder).map(m => [m.id, m.taskReminder]))
  const previousProactive = new Map(session.messages.filter(m => m.reminderIds?.length || m.agentNotice || m.assistantKind || m.communication?.source.kind === 'interaction').map(m => [m.id, m]))
  const previousNotices = new Map(session.messages.filter(message => message.agentNotice).map(message => [message.id, message.agentNotice]))
  const previousKinds = new Map(session.messages.filter(message => message.assistantKind).map(message => [message.id, message.assistantKind]))
  const previousReplies = new Map(session.messages.filter(message => message.replyReadAt).map(message => [message.id, message]))
  let nextMessages: Message[] = sanitizeMessages(messages).map((message) => previousProactive.get(message.id) ?? ({
    ...message,
    reminderIds: undefined,
    reminderFollowup: undefined,
    reminderReadIds: undefined,
    contactContext: verifiedContexts.get(message.id),
    communication: message.role === 'assistant' && !message.toolData && !message.pluginData && message.content.trim()
      ? { version: 1, characterId: session.characterId, intent: 'reply', source: { kind: 'conversation', sessionId: session.id } }
      : undefined,
    // Preserve the receipt when an autosave still carries the pre-receipt renderer snapshot.
    replyReadAt: previousReplies.get(message.id)?.replyCompletedAt === message.replyCompletedAt
      ? previousReplies.get(message.id)?.replyReadAt : undefined,
    agentNotice: message.role === 'assistant' ? previousNotices.get(message.id) : undefined,
    assistantKind: message.role === 'assistant' ? previousKinds.get(message.id) ?? message.assistantKind : undefined,
    taskReminder: message.role === 'assistant' ? previousReminders.get(message.id) : undefined,
    snoozeKey: message.role === 'assistant' ? previousSnoozeKeys.get(message.id) : undefined,
    // A missing file must not erase its durable reference when the renderer saves text updates.
    imageUrl: message.imageUrl ?? previousImages.get(message.id)
  }))
  // Durable proactive messages may arrive during a streamed reply; stale autosaves
  // must preserve them without resurrecting ordinary replies dropped on retry.
  if (nextMessages.length > 0) {
    const known = new Set(nextMessages.map(message => message.id))
    nextMessages = [...nextMessages, ...session.messages.filter(message => previousProactive.has(message.id) && !known.has(message.id))].sort((a, b) => a.timestamp - b.timestamp)
  }
  return nextMessages
}
