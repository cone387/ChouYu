import { normalizeTaskReminderRef, type TaskReminderRef } from '../shared/reminders'
import { enrollReminders } from './reminders/enrollment'
import { reminderSourcesChanged } from './reminders/source-versions'
import { REMINDER_STATE_PREFIX, parseReminderItem, type ReminderItem } from '../shared/reminder-followups'
import { normalizeAssistantMessageKind, type AssistantMessageKind } from '../shared/assistant-message'
import { sanitizeCitations, validateCitationShapes } from '../shared/contact-citations'
import { sanitizeContactContext } from '../shared/contact-content'
import { app, safeStorage } from 'electron'
import { randomUUID } from 'crypto'
import path from 'path'
import fs from 'fs'
import { EventEmitter } from 'events'
import type { StorageStatus } from '../shared/storage'
import { AttachmentStore, isAttachmentReference } from './attachment-store'
import { readStoreFile } from './store-file'
import { openApplicationDatabase, type ApplicationDatabase } from './storage/application-database'
import { migrateLegacyStore } from './storage/legacy-migration'
import { ConversationCache } from './storage/conversation-cache'
import { DeliveryMessageConflictError } from './storage/conversations'
import { projectConversation, messageReadTimestamp, isUnreadMessage, type ConversationProjection } from '../shared/conversation-projection'
import { findTextMatch, searchExcerpt, searchableMessageText } from '../shared/conversation-search'
import { AppConfig, DEFAULT_APP_CONFIG, DEFAULT_PROFILE_ID, getProviderProfiles, normalizeConfig } from '../shared/config'
import {
  ASSISTANT_CHARACTER_ID, Character, CharacterStats, DEFAULT_CHARACTER_ID, MAX_CHARACTER_COUNT, PRESET_CHARACTERS,
  isAssistantCharacter, normalizeCharacters, sanitizeCharacterDraft, resolveCharacterConfig, resolveCharacterSoul
} from '../shared/characters'
import {
  DEFAULT_SESSION_TITLE,
  buildSessionPreview,
  deriveSessionTitle,
  normalizeSessionTitle
} from '../shared/sessions'
import type { ToolActivityData } from '../shared/tools'
import type { MemoryFeedbackValue } from '../shared/memory'
import type { AgentMessageRef, AgentNotice } from '../shared/agents'
import { sanitizeAgentMessageRef } from '../shared/agents'
import { sanitizeContactCommunication, validateContactMessage, type ContactCommunication } from '../shared/contact-communication'
import { applyContactProfilePatch, contactProfileSnapshot, type ContactProfilePatch } from '../shared/contact-profile-settings'
import { containsSecret } from '../shared/memory'

import type { Message, ChatSession, ChatSessionSummary, SessionWorkspace, MessageCursor, MessagePage } from '../shared/conversations'
export type { Message, ChatSession, ChatSessionSummary, SessionWorkspace, MessageCursor, MessagePage } from '../shared/conversations'

interface StoreData {
  version: number
  config: AppConfig
  characters: Character[]
  sessions: ChatSession[]
  activeSessionId: string
  state: Record<string, string>
}

interface PersistedStoreData extends Partial<StoreData> {
  messages?: Message[]
}

const STORE_VERSION = 4
const ENCRYPTED_PREFIX = 'safe:v1:'

let store: StoreData
let filePath: string
let attachments: AttachmentStore
let writesBlocked = false
let application: ApplicationDatabase | null = null
let migrationBarrierReady = false
let backupTimer: ReturnType<typeof setTimeout> | null = null
let backupRevision = 0
let backedUpRevision = 0
let backupFlight: Promise<void> | null = null
let databaseClosing = false
function markBackupDirty(): void {
  backupRevision++
  scheduleBackup()
}
function scheduleBackup(): void {
  if (!backupTimer && !databaseClosing) {
    backupTimer = setTimeout(() => { backupTimer = null; void backupDatabase() }, 60000)
    backupTimer.unref()
  }
}
const dirtySessions = new Set<string>()
const savedSessions = new Map<string, string>()
const sessionProjections = new Map<string, ConversationProjection>()
const messageRevisions = new Map<string, number>()
function markMessagesDirty(id: string): void {
  dirtySessions.add(id)
  messageRevisions.set(id, (messageRevisions.get(id) ?? 0) + 1)
}
let conversationCache: ConversationCache
function sessionMetadata(session: ChatSession): string {
  return JSON.stringify({ id: session.id, title: session.title, characterId: session.characterId,
    createdAt: session.createdAt, updatedAt: session.updatedAt, ...(session.lastReadAt !== undefined ? { lastReadAt: session.lastReadAt } : {}) })
}
function sessionChanged(session: ChatSession): boolean {
  return dirtySessions.has(session.id) || savedSessions.get(session.id) !== sessionMetadata(session)
}
function sessionBodyChanged(session: ChatSession): boolean {
  return dirtySessions.has(session.id) || !savedSessions.has(session.id)
}
function canPersistConversationIncrementally(): boolean {
  return Boolean(application && migrationBarrierReady && !writesBlocked && !storageStatus.error
    && !store.sessions.some(sessionChanged))
}
function publishConversationCommit(session: ChatSession, committed: { session: Omit<ChatSession, 'messages'>; projection: ConversationProjection }): void {
  Object.assign(session, committed.session)
  savedSessions.set(session.id, sessionMetadata(session))
  sessionProjections.set(session.id, committed.projection)
  markBackupDirty()
  updateStorageStatus({ error: null })
  publishIdentityChanges()
}
function projection(session: ChatSession): ConversationProjection {
  return !sessionChanged(session) && sessionProjections.has(session.id) ? sessionProjections.get(session.id)! : projectConversation(session)
}
let storageStatus: StorageStatus = { error: null, notice: null, revision: 0 }
const storageEvents = new EventEmitter()
const identityListeners = new Set<(owner: string) => void>()
const identityPublished = new Map<string, string>()
let toolPolicyRevision = 0
export function onContactIdentityChanged(listener: (owner: string) => void): () => void {
  identityListeners.add(listener); return () => { identityListeners.delete(listener) }
}
/** No message body traversal: edits replace the message array; appends change its length. */
export function getContactIdentityRevision(owner: string): string {
  const character = store.characters.find(value => value.id === owner)
  if (!character) return 'missing'
  const sessions = store.sessions.filter(session => session.characterId === owner).map(session =>
    [session.id, session.updatedAt, messageRevisions.get(session.id) ?? 0, projection(session).summary.messageCount])
  return JSON.stringify([character, contactProfileSnapshot(character, store.config).revision, resolveCharacterConfig(character, store.config), resolveCharacterSoul(character, store.config),
    store.config.aiToolsEnabled, store.config.thinkingDisabledModels, sessions, toolPolicyRevision,
    store.state[`agent-search:${owner}:api_key`], store.state[`agent-search:${owner}:revision`]])
}
function publishIdentityChanges() {
  const owners = new Set([...identityPublished.keys(), ...store.characters.map(character => character.id)])
  for (const owner of owners) {
    const revision = getContactIdentityRevision(owner)
    if (identityPublished.get(owner) === revision) continue
    identityPublished.set(owner, revision)
    reminderSourcesChanged(owner)
    for (const listener of identityListeners) { try { listener(owner) } catch { /* A committed save cannot be undone by an observer. */ } }
  }
}
export function getContactIdentityConversation(owner: string) {
  const sessions = store.sessions.filter(session => session.characterId === owner).sort((a, b) => b.updatedAt - a.updatedAt)
  return { sessionIds: sessions.map(session => session.id),
    messages: sessions.slice(0, 2).flatMap(session => session.messages.map(message => ({ ...message }))),
    visibleNoticeIds: application?.conversations.noticeIds(owner) ?? [] }
}

export function getStorageStatus(): StorageStatus { return { ...storageStatus } }

export function onStorageStatus(listener: (status: StorageStatus) => void): () => void {
  storageEvents.on('change', listener)
  return () => { storageEvents.off('change', listener) }
}

function updateStorageStatus(patch: Partial<Omit<StorageStatus, 'revision'>>): void {
  if (Object.entries(patch).every(([key, value]) => storageStatus[key as 'error' | 'notice'] === value)) return
  storageStatus = { ...storageStatus, ...patch, revision: storageStatus.revision + 1 }
  storageEvents.emit('change', getStorageStatus())
}

export function dismissStorageNotice(): StorageStatus {
  updateStorageStatus({ notice: null })
  return getStorageStatus()
}

let persistTimer: ReturnType<typeof setTimeout> | null = null

function protect(value: string): string {
  if (!value || value.startsWith(ENCRYPTED_PREFIX)) return value
  if (!safeStorage.isEncryptionAvailable()) return value
  return ENCRYPTED_PREFIX + safeStorage.encryptString(value).toString('base64')
}

function unprotect(value: unknown): string {
  if (typeof value !== 'string') return ''
  if (!value.startsWith(ENCRYPTED_PREFIX)) return value
  try {
    return safeStorage.decryptString(Buffer.from(value.slice(ENCRYPTED_PREFIX.length), 'base64'))
  } catch {
    return ''
  }
}

function isSecretStateKey(key: string): boolean {
  const normalized = key.toLowerCase()
  return normalized.includes('token') || normalized.includes('password') || normalized.includes('api_key')
}

function sanitizeToolData(value: unknown): ToolActivityData | undefined {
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

function sanitizeMemoryRefs(value: unknown): Message['memoryRefs'] {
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

function sanitizeMessages(value: unknown): Message[] {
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

function createSession(messages: Message[] = [], title?: string, now = Date.now(), characterId: string = DEFAULT_CHARACTER_ID): ChatSession {
  return {
    id: randomUUID(),
    title: title ? normalizeSessionTitle(title) : deriveSessionTitle(messages),
    messages: sanitizeMessages(messages),
    characterId,
    createdAt: now,
    updatedAt: now
  }
}

function normalizeSessions(value: unknown): ChatSession[] {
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

function cloneSession(session: ChatSession): ChatSession {
  return { ...session, messages: session.messages.map((message) => {
    try {
      return { ...message, imageUrl: attachments.read(message.imageUrl) }
    } catch {
      updateStorageStatus({ notice: '部分图片附件缺失或损坏，文字记录仍可使用。请从备份恢复 attachments 文件夹。' })
      return { ...message, imageUrl: undefined }
    }
  }) }
}

function toSummary(session: ChatSession): ChatSessionSummary { return { ...projection(session).summary } }

function getActiveSessionInternal(): ChatSession {
  let session = store.sessions.find((candidate) => candidate.id === store.activeSessionId)
  if (!session) {
    session = store.sessions[0] || createSession()
    if (!store.sessions.some((candidate) => candidate.id === session!.id)) store.sessions.push(session)
    store.activeSessionId = session.id
  }
  return session
}

function parseStore(text: string): PersistedStoreData {
  const data = JSON.parse(text) as PersistedStoreData
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid store')
  if (typeof data.version === 'number' && data.version > STORE_VERSION) throw new Error('NEWER_STORE_VERSION')
  if (!Array.isArray(data.sessions) && !Array.isArray(data.messages)) throw new Error('Invalid conversations')
  if (data.sessions !== undefined && (!Array.isArray(data.sessions) || data.sessions.some((session) =>
    !session || typeof session !== 'object' || !Array.isArray(session.messages)
  ))) throw new Error('Invalid session')
  return data
}

function load(): StoreData {
  let loaded: ReturnType<typeof readStoreFile<PersistedStoreData>>
  try {
    application = openApplicationDatabase(path.dirname(filePath))
    if (application.metadata.get('migration')) {
      migrateLegacyStore(path.dirname(filePath), application)
      migrationBarrierReady = true
      const records = application.conversations.listMetadata()
      const sessions = records.map(({ summary, unread, ...metadata }) => {
        const session = conversationCache.attach(metadata)
        sessionProjections.set(session.id, { summary, unread })
        savedSessions.set(session.id, sessionMetadata(session))
        return session
      })
      loaded = { data: { sessions, config: application.metadata.get('config'), characters: application.metadata.get('characters'),
        activeSessionId: application.metadata.get<string>('activeSessionId') ?? '', state: application.metadata.readState() } as PersistedStoreData,
        blocked: false, notice: application.notice }
    } else loaded = readStoreFile(filePath, parseStore)
  } catch {
    application?.close(); application = null
    loaded = { blocked: true, notice: null }
  }
  writesBlocked = loaded.blocked
  updateStorageStatus({
    notice: loaded.notice,
    error: loaded.blocked ? '无法安全读取聊天数据，已停止写入原文件。请检查数据目录权限或使用较新版本，然后重新启动。' : null
  })
  if (loaded.data) {
    const data = loaded.data
    const persistedConfig: Partial<AppConfig> = data.config && typeof data.config === 'object' ? data.config : {}
    const persistedState = data.state && typeof data.state === 'object' ? data.state : {}
    let sessions = migrationBarrierReady ? data.sessions! : normalizeSessions(data.sessions)

    // Version 2 stored one global messages array. Preserve it as the first session.
    if (sessions.length === 0) {
      const legacyMessages = sanitizeMessages(data.messages)
      sessions = [createSession(legacyMessages, legacyMessages.length ? undefined : DEFAULT_SESSION_TITLE)]
    }

    const requestedActiveId = typeof data.activeSessionId === 'string' ? data.activeSessionId : ''
    const activeSessionId = sessions.some((session) => session.id === requestedActiveId)
      ? requestedActiveId
      : sessions[0].id

    const persistedProfiles: Partial<AppConfig> = {
      ...persistedConfig,
      providerProfiles: Array.isArray(persistedConfig.providerProfiles)
        ? persistedConfig.providerProfiles.map((profile) => ({ ...profile, apiKey: unprotect(profile.apiKey) }))
        : []
    }

    return {
      version: STORE_VERSION,
      config: normalizeConfig({
        ...persistedProfiles,
        apiKey: unprotect(persistedConfig.apiKey),
        embeddingApiKey: unprotect(persistedConfig.embeddingApiKey),
        memorySyncApiKey: unprotect(persistedConfig.memorySyncApiKey)
      }),
      characters: normalizeCharacters(data.characters),
      sessions,
      activeSessionId,
      state: Object.fromEntries(
        Object.entries(persistedState).map(([key, value]) => [key, isSecretStateKey(key) ? unprotect(value) : value])
      )
    }
  }

  const session = createSession()
  return {
    version: STORE_VERSION,
    config: { ...DEFAULT_APP_CONFIG },
    characters: normalizeCharacters(undefined),
    sessions: [session],
    activeSessionId: session.id,
    state: {}
  }
}

function serializeStore(): StoreData {
  return {
    version: STORE_VERSION,
    config: {
      ...store.config,
      apiKey: protect(store.config.apiKey),
      embeddingApiKey: protect(store.config.embeddingApiKey),
      memorySyncApiKey: protect(store.config.memorySyncApiKey),
      providerProfiles: store.config.providerProfiles.map((profile) => ({ ...profile, apiKey: protect(profile.apiKey) }))
    },
    characters: store.characters,
    sessions: store.sessions.map((session) => sessionBodyChanged(session) ? ({
      ...session,
      messages: session.messages.map((message) => ({ ...message, imageUrl: attachments.persist(message.imageUrl) }))
    }) : session),
    activeSessionId: store.activeSessionId,
    state: Object.fromEntries(
      Object.entries(store.state).map(([key, value]) => [key, isSecretStateKey(key) ? protect(value) : value])
    )
  }
}

function persist(throwOnError = true): boolean {
  if (persistTimer) {
    clearTimeout(persistTimer)
    persistTimer = null
  }
  try {
    if (writesBlocked || !application) throw new Error('Protected store')
    fs.mkdirSync(path.dirname(filePath), { recursive: true })
    const serialized = serializeStore()
    const metadataProjections = new Map<string, ConversationProjection>()
    if (!migrationBarrierReady) {
      migrateLegacyStore(path.dirname(filePath), application, serialized)
      migrationBarrierReady = true
    }
    {
      application.transaction(() => {
        for (const session of serialized.sessions) if (sessionChanged(session)) {
          if (sessionBodyChanged(session)) application!.conversations.saveSession(session)
          else metadataProjections.set(session.id, application!.conversations.saveMetadata(JSON.parse(sessionMetadata(session))).projection)
        }
        for (const id of savedSessions.keys()) if (!serialized.sessions.some(s => s.id === id)) application!.conversations.deleteSession(id)
        application!.conversations.orderSessions(serialized.sessions.map(s => s.id))
        application!.metadata.set('config', serialized.config)
        application!.metadata.set('characters', serialized.characters)
        application!.metadata.set('activeSessionId', serialized.activeSessionId)
        application!.metadata.saveState(serialized.state)
      })
    }
    // Retain file references in memory after a successful commit; UI receives data URLs on demand.
    const liveIds = new Set(serialized.sessions.map(session => session.id))
    for (const id of savedSessions.keys()) if (!liveIds.has(id)) { conversationCache.remove(id); sessionProjections.delete(id); messageRevisions.delete(id) }
    store.sessions = serialized.sessions.map(session => {
      if (!sessionChanged(session)) return session
      if (!sessionBodyChanged(session)) {
        sessionProjections.set(session.id, metadataProjections.get(session.id)!)
        return session
      }
      sessionProjections.set(session.id, projectConversation(session))
      return conversationCache.attach(JSON.parse(sessionMetadata(session)), session.messages)
    })
    savedSessions.clear()
    for (const session of store.sessions) savedSessions.set(session.id, sessionMetadata(session))
    dirtySessions.clear()
    conversationCache.trim()
    markBackupDirty()
    updateStorageStatus({ error: null })
    publishIdentityChanges()
    return true
  } catch {
    const message = writesBlocked
      ? '无法安全读取聊天数据，已停止写入原文件。请检查数据目录权限或使用较新版本，然后重新启动。'
      : '聊天数据保存失败，最新修改尚未写入磁盘。请检查剩余空间和目录权限后重试；恢复前请勿退出。'
    updateStorageStatus({ error: message })
    if (throwOnError) throw new Error(message)
    return false
  }
}

function schedulePersist(): void {
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = setTimeout(() => persist(false), 500)
}

/** 首次启动播种各行业预设联系人：一次性 flag 保证删除后不会复活。 */
function seedPresetCharacters(): void {
  if (store.state['presetCharactersSeeded']) return
  const names = new Set(store.characters.map((item) => item.name.toLowerCase()))
  const model = store.config.model.trim() || 'gpt-4o'
  const now = Date.now()
  let seeded = 0
  for (const preset of PRESET_CHARACTERS) {
    if (store.characters.filter((item) => !item.builtIn).length >= MAX_CHARACTER_COUNT - 1) break
    if (store.characters.some((item) => item.id === preset.id) || names.has(preset.name.toLowerCase())) continue
    store.characters.push({
      id: preset.id, name: preset.name, avatar: preset.avatar, category: preset.category, soulMd: preset.soulMd,
      providerProfileId: DEFAULT_PROFILE_ID, model, builtIn: false, createdAt: now, updatedAt: now
    })
    names.add(preset.name.toLowerCase())
    seeded += 1
  }
  store.state['presetCharactersSeeded'] = String(Date.now())
  if (seeded > 0) persist(false)
}

/** 旧版本播种的预设没有行业分类：按 id 幂等补齐，已手动归类或已删除的不动。 */
function backfillPresetCategories(): void {
  const categoryById = new Map(PRESET_CHARACTERS.map((preset) => [preset.id, preset.category]))
  let changed = false
  for (const character of store.characters) {
    const category = categoryById.get(character.id)
    if (!category || character.category) continue
    character.category = category
    changed = true
  }
  if (changed) persist(false)
}

/** 旧版消息中心的 proactive-messages 历史一次性迁入助手会话，幂等。 */
function migrateProactiveMessages(): void {
  if (store.state['proactive-migrated']) return
  const raw = store.state['proactive-messages']
  store.state['proactive-migrated'] = String(Date.now())
  if (!raw) return
  let entries: unknown[] = []
  try {
    const parsed = JSON.parse(raw)
    if (Array.isArray(parsed)) entries = parsed
  } catch { /* malformed legacy payload: drop it */ }
  const legacy = entries
    .flatMap((item): { message: string; createdAt: number }[] => {
      if (!item || typeof item !== 'object') return []
      const message = (item as Record<string, unknown>).message
      const createdAt = (item as Record<string, unknown>).createdAt
      if (typeof message !== 'string' || message.trim().length === 0 || !Number.isFinite(createdAt)) return []
      return [{ message, createdAt: Number(createdAt) }]
    })
    .sort((a, b) => a.createdAt - b.createdAt)
  // 迁移的历史消息保持未读：用户从未见过它们，升级后首次启动的未读爆发是预期行为。
  for (const item of legacy) appendAssistantMessage(item.message, item.createdAt)
}

export function initDatabase(): void {
  if (backupFlight) throw new Error('Wait for the application backup before reopening storage')
  void application?.close(); application = null
  if (backupTimer) clearTimeout(backupTimer)
  backupTimer = null; backupRevision = 0; backedUpRevision = 0; databaseClosing = false; migrationBarrierReady = false; savedSessions.clear(); dirtySessions.clear()
  sessionProjections.clear(); messageRevisions.clear()
  conversationCache = new ConversationCache(id => application?.conversations.readSession(id)?.messages ?? [], id => dirtySessions.has(id), markMessagesDirty)
  filePath = path.join(app.getPath('userData'), 'chouyu-data.json')
  if (persistTimer) clearTimeout(persistTimer)
  persistTimer = null
  attachments = new AttachmentStore(path.join(app.getPath('userData'), 'attachments'))
  store = load()
  seedPresetCharacters()
  backfillPresetCategories()
  migrateProactiveMessages()
  persist(false)
}

export function getConfig(): AppConfig {
  return { ...store.config }
}

export function saveConfig(patch: Partial<AppConfig>): void {
  store.config = normalizeConfig({ ...store.config, ...patch })
  persist()
}

export function getSessions(): ChatSessionSummary[] {
  return store.sessions
    .map(toSummary)
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

export function getActiveSession(): ChatSession {
  return cloneSession(getActiveSessionInternal())
}

export function searchSessions(query: string): ChatSessionSummary[] {
  if (!query.trim()) return getSessions()
  const saved = new Map((application?.conversations.search(query) ?? []).map(summary => [summary.id, summary]))
  return store.sessions.flatMap((session) => {
    if (!sessionChanged(session)) return saved.has(session.id) ? [saved.get(session.id)!] : []
    const message = session.messages.find((item) => findTextMatch(searchableMessageText(item), query))
    if (!message && !findTextMatch(session.title, query)) return []
    return [{ ...toSummary(session), preview: message ? searchExcerpt(searchableMessageText(message), query) : buildSessionPreview(session.messages) }]
  }).sort((a, b) => b.updatedAt - a.updatedAt)
}

export function readSessionMessages(id: string, before?: MessageCursor, limit = 100): MessagePage {
  const session = store.sessions.find(candidate => candidate.id === id)
  if (!session) throw new Error('会话不存在或已被删除。')
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error('Invalid page limit')
  let page: MessagePage
  if (sessionChanged(session)) {
    const messages = session.messages
    if (before && (!Number.isSafeInteger(before.position) || before.position < 0 || messages[before.position]?.id !== before.id)) throw new Error('Conversation changed; reload history')
    const end = before?.position ?? messages.length, start = Math.max(0, end - limit)
    page = { messages: messages.slice(start, end), before: start > 0 ? { position: start, id: messages[start].id } : null }
  } else page = application!.conversations.readMessages(id, before, limit)
  return { ...page, messages: cloneSession({ ...JSON.parse(sessionMetadata(session)), messages: page.messages }).messages }
}

export function getSession(id: string): ChatSession | null {
  const session = store.sessions.find((candidate) => candidate.id === id)
  return session ? cloneSession(session) : null
}

export function getSessionWorkspace(): SessionWorkspace {
  return { sessions: getSessions(), activeSession: getActiveSession() }
}

export function createChatSession(title?: string, characterId: string = DEFAULT_CHARACTER_ID): SessionWorkspace {
  const owner = getCharacter(characterId) ? characterId : DEFAULT_CHARACTER_ID
  // Interactive new-chat requests are idempotent while a default blank exists.
  // Named sessions are intentional workspaces and must not be repurposed.
  if (title === undefined) {
    const blanks = store.sessions.filter(candidate => candidate.characterId === owner && toSummary(candidate).messageCount === 0 && candidate.title === DEFAULT_SESSION_TITLE)
    const reusable = blanks.find(candidate => candidate.id === store.activeSessionId)
      ?? blanks.sort((a, b) => b.updatedAt - a.updatedAt)[0]
    if (reusable) return selectChatSession(reusable.id)
  }
  const session = createSession([], title, Date.now(), owner)
  store.sessions.unshift(session)
  store.activeSessionId = session.id
  persist()
  return getSessionWorkspace()
}

export function selectChatSession(id: string): SessionWorkspace {
  const session = store.sessions.find((candidate) => candidate.id === id)
  if (!session) throw new Error('会话不存在或已被删除。')

  store.activeSessionId = id
  persist()
  return getSessionWorkspace()
}

/** 显式已读回执包含回复完成时间，避免流式生成时的旧时间戳吞掉新回复。 */
function markSessionReadUpToNow(session: ChatSession): void {
  const latest = session.messages.reduce((latest, message) => Math.max(latest, messageReadTimestamp(message)), 0)
  session.lastReadAt = Math.max(Date.now(), latest)
}

/** Shared durable delivery. Existing receipt keys remain compatible across upgrades. */
function appendContactMessage(input: {
  content: string; communication: ContactCommunication; receiptKeys: string[]; messageId: string; timestamp?: number
  title: string; sessionId?: string; metadata?: Pick<Message, 'assistantKind' | 'agentNotice' | 'taskReminder' | 'snoozeKey' | 'reminderIds' | 'reminderFollowup'>
  taskReminders?: { ref: TaskReminderRef; title: string }[]
  state?: Record<string, string>
}): SessionWorkspace {
  const owner = input.communication.characterId
  if (!getCharacter(owner) || owner === ASSISTANT_CHARACTER_ID) throw new Error('联系人不存在。')
  if (input.receiptKeys.length && input.receiptKeys.every(key => store.state[key])) {
    persist() // A prior in-memory receipt may still need its failed disk write retried.
    return getSessionWorkspace()
  }
  const communication = validateContactMessage(input.content, input.communication, owner)
  // Drain pending ordinary edits first so they cannot force a clean delivery target
  // back through full-history replacement. A failed drain keeps the existing retry path.
  if (application && migrationBarrierReady && !writesBlocked && (storageStatus.error || store.sessions.some(sessionChanged))) persist(false)
  let at = Number.isFinite(input.timestamp) ? Number(input.timestamp) : Date.now()
  let session = input.sessionId ? store.sessions.find(candidate => candidate.id === input.sessionId && candidate.characterId === owner) ?? null : store.sessions.filter(candidate => owner === DEFAULT_CHARACTER_ID
    ? isAssistantCharacter(candidate.characterId) : candidate.characterId === owner)
    .reduce<ChatSession | null>((latest, candidate) => !latest || candidate.updatedAt > latest.updatedAt ? candidate : latest, null)
  if (!session) { session = createSession([], input.title, at, owner); store.sessions.unshift(session) }
  const incremental = canPersistConversationIncrementally()
  // Followups have no new generated body to preserve. Keep their attempt fully
  // transactional so a failed group cannot be replayed alongside a newer group.
  if (input.metadata?.reminderFollowup && !incremental) throw new Error('应用存储尚未就绪，持续提醒将在恢复后重试。')
  if (!Number.isFinite(input.timestamp)) at = Math.max(at, (session.lastReadAt ?? 0) + 1,
    incremental ? application!.conversations.lastMessageTimestamp(session.id) + 1 : (session.messages.at(-1)?.timestamp ?? 0) + 1)
  const message: Message = { id: input.messageId, role: 'assistant', content: input.content, timestamp: at, communication, ...input.metadata }
  const enrollment = enrollReminders(message, session.id, owner, getState, input.taskReminders)
  const initialEnrollment = { ...enrollment.values }
  const previousDomainState = Object.fromEntries(Object.keys(input.state ?? {}).map(key => [key, store.state[key]]))
  Object.assign(enrollment.values, input.state ?? {})
  message.reminderIds = enrollment.ids
  if (incremental) {
    let committed: ReturnType<NonNullable<typeof application>['conversations']['appendDelivered']>
    try {
      fs.mkdirSync(path.dirname(filePath), { recursive: true })
      committed = application!.conversations.appendDelivered({ sessionId: session.id, message, receiptKeys: input.receiptKeys, state: enrollment.values })
    } catch (failure) {
      if (failure instanceof DeliveryMessageConflictError) throw failure
      if (message.reminderFollowup) throw failure
      // Preserve the failed delivery in the same pinned dirty state used by ordinary edits.
      session.messages.push(message)
      markMessagesDirty(session.id)
      session.updatedAt = at
      for (const key of input.receiptKeys) store.state[key] = 'delivered'
      Object.assign(store.state, initialEnrollment)
      const error = '聊天数据保存失败，最新修改尚未写入磁盘。请检查剩余空间和目录权限后重试；恢复前请勿退出。'
      updateStorageStatus({ error })
      throw new Error(error)
    }
    if (committed.appended) {
      conversationCache.append(session.id, message)
      messageRevisions.set(session.id, (messageRevisions.get(session.id) ?? 0) + 1)
    }
    for (const key of input.receiptKeys) store.state[key] = 'delivered'
    Object.assign(store.state, enrollment.values)
    publishConversationCommit(session, committed)
    return getSessionWorkspace()
  }
  if (session.messages.some(previous => previous.id === message.id)) throw new DeliveryMessageConflictError('消息 ID 已存在，不能覆盖已投递正文。')
  session.messages.push(message)
  markMessagesDirty(session.id)
  session.updatedAt = at
  for (const key of input.receiptKeys) store.state[key] = 'delivered'
  Object.assign(store.state, enrollment.values)
  try { persist() } catch (error) {
    if (message.reminderFollowup) Object.assign(store.state, previousDomainState)
    throw error
  }
  return getSessionWorkspace()
}

/** Assistant reminders adapt to the same contact delivery contract. */
export function appendAssistantMessage(content: string, timestamp?: number, kind?: AssistantMessageKind, delivery?: { receiptIds: string[]; taskReminder?: TaskReminderRef; taskReminders?: { ref: TaskReminderRef; title: string }[]; snoozeKey?: string; messageId?: string }): SessionWorkspace {
  const messageId = delivery?.messageId ?? randomUUID()
  const normalizedKind = normalizeAssistantMessageKind(kind) ?? 'notification'
  return appendContactMessage({ content, timestamp, messageId, title: 'ChouYu 的消息', taskReminders: delivery?.taskReminders,
    receiptKeys: (delivery?.receiptIds ?? []).map(id => `reminder-receipt:${id}`),
    communication: { version: 1, characterId: DEFAULT_CHARACTER_ID,
      intent: ['greeting', 'return'].includes(normalizedKind) ? 'check-in' : normalizedKind === 'notification' ? 'status' : 'reminder',
      source: { kind: 'proactive', eventIds: delivery?.receiptIds.length ? delivery.receiptIds : [messageId] } },
    metadata: { assistantKind: normalizedKind, taskReminder: delivery?.taskReminder, snoozeKey: delivery?.snoozeKey }
  })
}

/** Task outbox ownership is checked again at the process boundary. */
export function appendAgentNotice(notice: AgentNotice): SessionWorkspace {
  const ref = sanitizeAgentMessageRef(notice)
  if (!ref || typeof notice.id !== 'string' || !notice.id.trim()) throw new Error('任务消息来源无效，未发送。')
  const communication = validateContactMessage(notice.content, notice.communication ?? {
    version: 1, characterId: notice.characterId,
    intent: notice.kind === 'question' ? 'question' : ['failure', 'resources'].includes(notice.purpose ?? '') ? 'blocker' : 'status',
    source: { kind: 'task', topicId: notice.topicId, runId: notice.runId }
  }, notice.characterId)
  if (communication.source.kind !== 'task' || communication.source.topicId !== ref.topicId || communication.source.runId !== ref.runId) throw new Error('任务消息来源不匹配，未发送。')
  return appendContactMessage({ content: notice.content, communication, title: '工作进展', messageId: `agent:${notice.id}`,
    receiptKeys: [`agent-notice:${notice.characterId}:${notice.id}`], metadata: { agentNotice: ref } })
}
export function appendResultDesignNotice(notice:import('../shared/result-design').ResultDesignNotice):SessionWorkspace {
  const owner='result-designer',href=`#contact-task?${new URLSearchParams({characterId:notice.task.ownerId,topicId:notice.task.domain==='assistant'?`routine:${notice.task.taskId}`:notice.task.taskId})}`
  return appendContactMessage({content:`《${notice.title}》的成果界面已做好，可以打开阅读了。\n\n[查看任务成果](${href})`,title:'成果界面',timestamp:notice.createdAt,messageId:`result-design:${notice.id}`,
    receiptKeys:[`result-design:${notice.id}`],communication:{version:1,characterId:owner,intent:'status',source:{kind:'proactive',eventIds:[`result-design:${notice.id}`]}}})
}

/** A durable action can belong directly to a contact; it has no invented task/run. */
export function appendContactAction(card: import('../shared/contact-actions').ContactActionInteraction): SessionWorkspace {
  if (card.kind !== 'action' || !card.id.startsWith('action:') || store.sessions.find(session => session.id === card.request.sessionId)?.characterId !== card.characterId) throw new Error('交互事项会话来源不匹配。')
  return appendContactMessage({ content: `${card.request.title}\n\n${card.request.body}`, title: '待你回应', messageId: card.id, sessionId: card.request.sessionId,
    receiptKeys: [`contact-action:${card.characterId}:${card.id}`],
    communication: { version: 1, characterId: card.characterId, intent: 'question', source: { kind: 'interaction', interactionId: card.id } } })
}

/** Retire an undeliverable card durably before its source outbox is acknowledged. */
export function retireContactAction(card: import('../shared/contact-actions').ContactActionInteraction): SessionWorkspace {
  if (card.kind !== 'action' || !card.id.startsWith('action:') || !getCharacter(card.characterId) || card.characterId === ASSISTANT_CHARACTER_ID || !card.request.sessionId) throw new Error('交互事项来源无效。')
  if (getSession(card.request.sessionId)) throw new Error('交互事项的原会话仍存在，不能丢弃。')
  store.state[`contact-action:${card.characterId}:${card.id}`] = 'obsolete'
  persist()
  return getSessionWorkspace()
}

function markSessionReadThrough(session: ChatSession, messageId: string): void {
  const index = session.messages.findIndex(m => m.id === messageId)
  if (index < 0) return
  session.lastReadAt = session.messages.slice(0, index + 1)
    .reduce((latest, message) => Math.max(latest, messageReadTimestamp(message)), session.lastReadAt ?? 0)
}

export function markSessionRead(id: string, messageId?: string): SessionWorkspace {
  const session = store.sessions.find((candidate) => candidate.id === id)
  if (!session) throw new Error('会话不存在或已被删除。')
  if (canPersistConversationIncrementally()) {
    try {
      publishConversationCommit(session, application!.conversations.markRead(id, messageId))
      return getSessionWorkspace()
    } catch { /* Retain the pending read watermark for the normal failed-save retry. */ }
  }
  if (messageId) {
    markSessionReadThrough(session, messageId)
  } else markSessionReadUpToNow(session)
  persist(false)
  return getSessionWorkspace()
}

export function getAssistantUnreadCount(): number {
  return store.sessions
    .reduce((total, session) => total + toSummary(session).unreadCount, 0)
}

export function getAssistantUnreadPreview(): string {
  let latest: { session: ChatSession; unread: NonNullable<ConversationProjection['unread']> } | undefined
  for (const session of store.sessions) {
    const unread = projection(session).unread
    if (unread && (!latest || unread.at > latest.unread.at)) latest = { session, unread }
  }
  if (!latest) return ''
  const name = getCharacter(latest.session.characterId)?.name || '助手'
  return `${name.slice(0, 24)}：${latest.unread.preview}`
}

export function renameChatSession(id: string, title: string): ChatSessionSummary[] {
  const session = store.sessions.find((candidate) => candidate.id === id)
  if (!session) throw new Error('会话不存在或已被删除。')
  session.title = normalizeSessionTitle(title)
  session.updatedAt = Date.now()
  persist()
  return getSessions()
}

export function deleteChatSession(id: string): SessionWorkspace {
  const index = store.sessions.findIndex((candidate) => candidate.id === id)
  if (index < 0) throw new Error('会话不存在或已被删除。')
  const deletingActive = store.activeSessionId === id
  store.sessions.splice(index, 1)
  if (store.sessions.length === 0) store.sessions.push(createSession())
  if (deletingActive) store.activeSessionId = store.sessions[Math.min(index, store.sessions.length - 1)].id
  persist()
  return getSessionWorkspace()
}

export function listCharacters(): CharacterStats[] {
  return store.characters.map((character) => {
    const sessions = store.sessions.filter((session) => session.characterId === character.id)
    return {
      ...character,
      profileRevision: contactProfileSnapshot(character, store.config).revision,
      sessionCount: sessions.length,
      lastActiveAt: sessions.reduce((latest, session) => Math.max(latest, session.updatedAt), character.createdAt)
    }
  })
}

export function getCharacter(id: string): Character | null {
  const character = store.characters.find((item) => item.id === id)
  return character ? { ...character } : null
}

function findCharacterByIdOrThrow(id: string): Character {
  const character = store.characters.find((item) => item.id === id)
  if (!character) throw new Error('角色不存在或已被删除。')
  return character
}

export function createCharacter(draft: unknown): CharacterStats {
  const input = sanitizeCharacterDraft(draft)
  if (!input) throw new Error('角色名称和模型为必填项。')
  const customCount = store.characters.filter((item) => !item.builtIn).length
  if (customCount >= MAX_CHARACTER_COUNT - 1) throw new Error(`最多支持 ${MAX_CHARACTER_COUNT} 个角色。`)
  if (!getProviderProfiles(store.config).some((profile) => profile.id === input.providerProfileId)) {
    throw new Error('所选供应商档案不存在，请先到设置页创建。')
  }
  if (store.characters.some((character) => character.name.toLowerCase() === input.name.toLowerCase())) {
    throw new Error('已存在同名角色，请换一个名字。')
  }
  const now = Date.now()
  const character: Character = { id: randomUUID(), ...input, builtIn: false, createdAt: now, updatedAt: now }
  store.characters.push(character)
  persist()
  return listCharacters().find((item) => item.id === character.id)!
}

export function getContactProfile(id: string) {
  return contactProfileSnapshot(findCharacterByIdOrThrow(id), store.config)
}

export function updateContactProfile(id: string, patch: ContactProfilePatch, revision: string, reason: string) {
  const before = getContactProfile(id)
  if (typeof revision !== 'string' || revision !== before.revision) throw new Error('联系人资料已变化，请重新读取。')
  if (typeof reason !== 'string' || !reason.trim() || reason.length > 2000 || containsSecret(reason)) throw new Error('联系人修改要求无效或包含凭据。')
  if (containsSecret(JSON.stringify(patch))) throw new Error('请通过安全输入设置凭据，不要写入联系人资料。')
  const next = applyContactProfilePatch(before, patch)
  updateCharacter(id, { ...next, revision }, reason)
  return getContactProfile(id)
}

export function updateCharacter(id: string, draft: unknown, requestReason?: string): CharacterStats {
  const character = findCharacterByIdOrThrow(id)
  if (id === ASSISTANT_CHARACTER_ID) throw new Error('旧版助手已合并到 ChouYu。')
  const expected = draft && typeof draft === 'object' ? (draft as { revision?: unknown }).revision : undefined
  if (expected !== undefined && (typeof expected !== 'string' || expected !== getContactProfile(id).revision)) throw new Error('联系人资料已变化，请重新打开后修改。')
  const input = sanitizeCharacterDraft(draft && typeof draft === 'object' ? { harnessEngine: character.harnessEngine ?? 'native', backgroundHarnessEngine: character.backgroundHarnessEngine ?? 'native', ...draft } : draft)
  if (!input) throw new Error('角色名称和模型为必填项。')
  if (character.id === DEFAULT_CHARACTER_ID && input.providerProfileId !== DEFAULT_PROFILE_ID) throw new Error('内置助手固定使用默认档案。')
  if (!getProviderProfiles(store.config).some((profile) => profile.id === input.providerProfileId)) {
    throw new Error('所选供应商档案不存在，请先到设置页创建。')
  }
  if (store.characters.some((item) => item.id !== id && item.name.toLowerCase() === input.name.toLowerCase())) {
    throw new Error('已存在同名角色，请换一个名字。')
  }
  const previous = { ...character }, previousConfig = store.config, previousState = store.state
  try {
    const updatedAt = Math.max(Date.now(), character.updatedAt + 1)
    if (character.id === DEFAULT_CHARACTER_ID) {
      Object.assign(character, { name: input.name, avatar: input.avatar, category: input.category, harnessEngine: input.harnessEngine, backgroundHarnessEngine: input.backgroundHarnessEngine, updatedAt })
      // Built-in effective fields and receipt commit together, without a second save.
      store.config = normalizeConfig({ ...store.config, soulMd: input.soulMd, model: input.model })
    } else Object.assign(character, input, { updatedAt })
    if (requestReason !== undefined) store.state = { ...store.state, [`contact-profile-change:${id}`]: JSON.stringify({ reason: requestReason, revision: getContactProfile(id).revision, at: updatedAt }) }
    persist()
  } catch (error) {
    Object.assign(character, previous, { harnessEngine: previous.harnessEngine, backgroundHarnessEngine: previous.backgroundHarnessEngine }); store.config = previousConfig; store.state = previousState
    throw error
  }
  return listCharacters().find((item) => item.id === id)!
}

export function deleteCharacter(id: string): SessionWorkspace {
  const character = findCharacterByIdOrThrow(id)
  if (character.builtIn) throw new Error('内置角色不可删除。')
  const hadActive = store.sessions.some((session) => session.characterId === id && session.id === store.activeSessionId)
  store.sessions = store.sessions.filter((session) => session.characterId !== id)
  store.characters = store.characters.filter((item) => item.id !== id)
  for (const key of Object.keys(store.state)) if (key.startsWith(`agent-notice:${id}:`)) delete store.state[key]
  if (store.sessions.length === 0) store.sessions.push(createSession())
  if (hadActive || !store.sessions.some((session) => session.id === store.activeSessionId)) {
    store.activeSessionId = store.sessions[0].id
  }
  persist()
  return getSessionWorkspace()
}

export function saveSessionMessages(id: string, messages: Message[], readMessageId?: string): SessionWorkspace {
  const session = store.sessions.find((candidate) => candidate.id === id)
  if (!session) throw new Error('会话不存在或已被删除。')
  const verifiedContexts = new Map<string, Message['contactContext']>()
  for (const message of messages) {
    const previous = session.messages.find(m => m.id === message.id)?.contactContext
    if (previous) verifiedContexts.set(message.id, previous)
    if (message.contactContext) {
      let actual: Message['contactContext']
      try { actual = sanitizeContactContext(JSON.parse(getState(`contact-context:${message.contactContext.requestId}`) || 'null')) } catch { /* malformed receipts are not evidence */ }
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
  session.messages = nextMessages
  markMessagesDirty(session.id)
  reminderSourcesChanged(session.characterId)
  // A receipt for this reply must not acknowledge unrelated proactive deliveries.
  const readReply = readMessageId ? session.messages.find(message => message.id === readMessageId) : undefined
  if (readReply?.replyCompletedAt) readReply.replyReadAt = readReply.replyCompletedAt
  session.updatedAt = Date.now()
  // Saving/streaming can happen in the background; only a visible read receipt clears unread.
  if (session.title === DEFAULT_SESSION_TITLE) session.title = deriveSessionTitle(session.messages)
  schedulePersist()
  return getSessionWorkspace()
}

export function clearActiveSessionMessages(): SessionWorkspace {
  const session = getActiveSessionInternal()
  session.messages = []
  session.title = DEFAULT_SESSION_TITLE
  session.updatedAt = Date.now()
  persist()
  return getSessionWorkspace()
}

// Compatibility wrappers for older renderer calls and plugins.
export function getMessages(): Message[] {
  return getActiveSession().messages
}

export function saveMessages(messages: Message[]): void {
  saveSessionMessages(store.activeSessionId, messages)
}

export function clearMessages(): void {
  clearActiveSessionMessages()
}

export function getState(key: string): string | null {
  return store.state[key] ?? null
}

export function getReminderItems(): ReminderItem[] {
  return Object.entries(store.state).filter(([key]) => key.startsWith(REMINDER_STATE_PREFIX)).map(([, value]) => parseReminderItem(value))
}
/** Indexed original-message reads keep periodic checks independent of conversation body size. */
export function getReminderLocations(item: ReminderItem): { sessionId: string; messageId: string; read: boolean }[] {
  return (item.locations ?? [{ sessionId: item.sessionId, messageId: item.messageId }]).flatMap(location => {
    const session = store.sessions.find(session => session.id === location.sessionId && session.characterId === item.owner)
    if (!session) return []
    const message = application && !sessionChanged(session) ? application.conversations.readMessage(session.id, location.messageId) : session.messages.find(message => message.id === location.messageId)
    return message ? [{ ...location, read: !isUnreadMessage(session, message) }] : []
  })
}
export function saveReminderItems(items: ReminderItem[]): void {
  commitApplicationState(Object.fromEntries(items.map(item => [REMINDER_STATE_PREFIX + item.id, JSON.stringify(item)])))
}
export function hasPersistedReminderReceipt(receipt: string): boolean {
  if (!application) throw new Error('应用存储不可用。')
  return Boolean(application.metadata.getState(`reminder-receipt:followup:${receipt}`))
}
export function markReminderRead(item: ReminderItem): void {
  if (!application || writesBlocked) throw new Error('应用存储不可用，未保存已读状态。')
  const sessions = store.sessions.filter(session => session.characterId === item.owner && (session.id === item.sessionId || item.locations?.some(location => location.sessionId === session.id)))
  if (!sessions.length) throw new Error('原会话已删除。')
  if (!canPersistConversationIncrementally()) persist(false)
  for (const session of sessions) {
    const committed = application.conversations.markReminderRead(session.id, item.id)
    conversationCache.remove(session.id)
    messageRevisions.set(session.id, (messageRevisions.get(session.id) ?? 0) + 1)
    publishConversationCommit(session, committed)
  }
}
/** Re-check revisions synchronously at the delivery boundary, after asynchronous source checks. */
export function appendReminderFollowup(items: ReminderItem[], receipt: string): void {
  const current = getReminderItems()
  const valid = items.filter(item => current.some(v => v.id === item.id && v.revision === item.revision && v.status === 'pending'))
  if (valid.length !== items.length || !items.length) throw new Error('提醒状态已变化，未发送旧提醒。')
  const first = items[0]
  if (items.some(item => item.sessionId !== first.sessionId || item.owner !== first.owner)) throw new Error('提醒归属不一致。')
  if (items.some(item => !getReminderLocations(item).some(location => location.sessionId === item.sessionId && location.messageId === item.messageId))) throw new Error('原提醒消息已清除或转移。')
  appendContactMessage({ title: '待处理提醒', content: items.length === 1 ? '这条提醒还等你处理。' : `还有 ${items.length} 条提醒等你处理。`,
    sessionId: first.sessionId, messageId: `followup:${receipt}`, receiptKeys: [`reminder-receipt:followup:${receipt}`],
    communication: { version: 1, characterId: first.owner, intent: 'reminder', source: { kind: 'proactive', eventIds: [receipt] } },
    metadata: { reminderIds: items.map(item => item.id), reminderFollowup: true },
    state: Object.fromEntries(items.map(item => [REMINDER_STATE_PREFIX + item.id, JSON.stringify({ ...item, revision: item.revision + 1,
      nextAt: Date.now() + item.intervalMinutes * 60000, lastRemindedAt: Date.now(), postponed: false, error: undefined })])) })
}

export function setState(key: string, value: string): void {
  if (key.startsWith('tool:') && key.endsWith(':enabled') && store.state[key] !== value) toolPolicyRevision++
  if (key === 'assistant-routines-v1' && store.state[key] !== value) reminderSourcesChanged(DEFAULT_CHARACTER_ID)
  store.state[key] = value
  persist()
}
/** Recovery authorization must reach the application database before it is acknowledged. */
export function setContactRecoveryState(key: string, value: string): void {
  if (!key.startsWith('contact-recovery:') || !application || storageStatus.error) throw new Error('应用存储不可用，不能保存联系人恢复授权。')
  application.metadata.setState(key, value)
  store.state[key] = value
  markBackupDirty()
}

/** Domain state commits publish memory only after their SQLite transaction succeeds. */
export function commitApplicationState(values: Record<string, string>): void {
  if (!application || writesBlocked || storageStatus.error) throw new Error('应用存储不可用，状态尚未保存。')
  application.transaction(() => { for (const [key, value] of Object.entries(values)) application!.metadata.setState(key, value) })
  if (values['assistant-routines-v1'] !== undefined && values['assistant-routines-v1'] !== store.state['assistant-routines-v1']) reminderSourcesChanged(DEFAULT_CHARACTER_ID)
  Object.assign(store.state, values)
  markBackupDirty()
}

export function contactSearchCredential(owner: string) {
  if (!getCharacter(owner) || owner === ASSISTANT_CHARACTER_ID) throw new Error('联系人不存在。')
  return { configured: Boolean(getState(`agent-search:${owner}:api_key`)), revision: Number(getState(`agent-search:${owner}:revision`) || 0) }
}
export function saveContactSearchCredential(owner: string, secret: string, revision: number) {
  const current = contactSearchCredential(owner)
  if (!Number.isSafeInteger(revision) || revision !== current.revision) throw new Error('搜索凭据已变化，请重新读取。')
  if (typeof secret !== 'string' || secret.length > 8192 || /[\r\n\0]/.test(secret)) throw new Error('搜索密钥无效。')
  const previous = store.state
  store.state = { ...previous, [`agent-search:${owner}:api_key`]: secret.trim(), [`agent-search:${owner}:revision`]: String(revision + 1) }
  try { persist() } catch (error) { store.state = previous; throw error }
  return contactSearchCredential(owner)
}

export function flushDatabase(): StorageStatus {
  if (store && filePath && (persistTimer || dirtySessions.size || storageStatus.error)) persist(false)
  return getStorageStatus()
}

/** Periodic/exit snapshot; individual message commits never copy the full database. */
export function backupDatabase(): Promise<void> {
  if (backupFlight) return backupFlight
  if (!application || backupRevision === backedUpRevision || storageStatus.error) return Promise.resolve()
  const revision = backupRevision
  backupFlight = application.backup().then(() => { backedUpRevision = revision }, () => {
    updateStorageStatus({ notice: '聊天数据已保存，但恢复备份更新失败；上一次备份仍保留。请检查目录权限和剩余空间。' })
  }).finally(() => {
    backupFlight = null
    if (backupRevision !== backedUpRevision) scheduleBackup()
  })
  return backupFlight
}

export async function closeDatabase(discardPending = false): Promise<StorageStatus> {
  if (!discardPending) flushDatabase()
  if (storageStatus.error && !discardPending) return getStorageStatus()
  databaseClosing = true
  if (backupTimer) clearTimeout(backupTimer)
  backupTimer = null
  if (backupFlight) await backupFlight
  if (!discardPending) await backupDatabase()
  const current = application
  application = null
  await current?.close()
  return getStorageStatus()
}
