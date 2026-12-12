import type Database from 'better-sqlite3'
import type { ChatSession, Message, MessageCursor, MessagePage, ChatSessionSummary } from '../../shared/conversations'
import { projectConversation, isUnreadMessage, messageReadTimestamp, type ConversationProjection } from '../../shared/conversation-projection'
import { buildSessionPreview } from '../../shared/sessions'
import { findTextMatch, searchableMessageText, searchExcerpt } from '../../shared/conversation-search'
import { ApplicationMetadataRepository } from './application-metadata'

export class DeliveryMessageConflictError extends Error {}

export class ConversationRepository {
  constructor(private db: Database.Database, private metadata: ApplicationMetadataRepository) {}
  listMetadata(): (Omit<ChatSession, 'messages'> & ConversationProjection)[] {
    return (this.db.prepare('SELECT value,projection FROM sessions ORDER BY position').all() as { value: string; projection: string }[])
      .map(row => {
        const session = JSON.parse(row.value) as Omit<ChatSession, 'messages'>
        const projection = JSON.parse(row.projection) as ConversationProjection
        if (projection.summary.lastMessageAt === undefined) {
          const latest = this.db.prepare(`SELECT MAX(MAX(json_extract(value,'$.timestamp'), COALESCE(json_extract(value,'$.replyCompletedAt'),0))) AS at FROM messages WHERE session_id=?`)
            .get(session.id) as { at: number | null }
          projection.summary.lastMessageAt = latest.at ?? session.createdAt
          this.db.prepare('UPDATE sessions SET projection=? WHERE id=?').run(JSON.stringify(projection), session.id)
        }
        return { ...session, ...projection }
      })
  }
  readMessages(id: string, before?: MessageCursor, limit = 100): MessagePage {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500) throw new Error('Invalid page limit')
    if (before && (!Number.isSafeInteger(before.position) || before.position < 0 || typeof before.id !== 'string'
      || !this.db.prepare('SELECT 1 FROM messages WHERE session_id=? AND position=? AND id=?').get(id, before.position, before.id))) throw new Error('Conversation changed; reload history')
    const rows = this.db.prepare('SELECT id,position,value FROM messages WHERE session_id=? AND position<? ORDER BY position DESC LIMIT ?')
      .all(id, before?.position ?? Number.MAX_SAFE_INTEGER, limit + 1) as { id: string; position: number; value: string }[]
    const more = rows.length > limit, page = rows.slice(0, limit).reverse(), first = page[0]
    return { messages: page.map(row => JSON.parse(row.value)), before: more ? { position: first.position, id: first.id } : null }
  }
  readMessage(sessionId: string, id: string): Message | undefined {
    const row = this.db.prepare('SELECT value FROM messages WHERE session_id=? AND id=?').get(sessionId, id) as { value: string } | undefined
    return row ? JSON.parse(row.value) : undefined
  }
  search(query: string): ChatSessionSummary[] {
    const trimmed = query.trim()
    // SQLite LIKE/NOCASE do not share JavaScript's Unicode /iu substring semantics.
    this.db.function('chouyu_text_match', { deterministic: true }, (value: unknown) => Number(Boolean(findTextMatch(String(value), query))))
    // Trigram FTS5 accelerates >=3-char ASCII/CJK substring queries by orders of magnitude,
    // while chouyu_text_match still verifies exact Unicode /iu semantics on the narrow candidate set.
    const canUseTrigram = [...trimmed].length >= 3 && /^[\x20-\x7e\u4e00-\u9fff\u3000-\u303f\uff00-\uffef\s]+$/u.test(trimmed)
    const ftsQuery = canUseTrigram ? `"${trimmed.replace(/"/g, '""')}"` : ''
    const rows = canUseTrigram
      ? this.db.prepare(`WITH hits AS (
          SELECT m.session_id, m.search_text, ROW_NUMBER() OVER (PARTITION BY m.session_id ORDER BY m.position) AS rn
          FROM messages_fts f JOIN messages m ON m.rowid=f.rowid
          WHERE messages_fts MATCH ? AND chouyu_text_match(m.search_text)
        )
        SELECT s.projection, h.search_text AS match
        FROM sessions s LEFT JOIN hits h ON h.session_id=s.id AND h.rn=1
        WHERE h.session_id IS NOT NULL OR chouyu_text_match(json_extract(s.value,'$.title'))
        ORDER BY s.position`).all(ftsQuery) as { projection: string; match: string | null }[]
      : this.db.prepare(`WITH hits AS (
          SELECT m.session_id, m.search_text, ROW_NUMBER() OVER (PARTITION BY m.session_id ORDER BY m.position) AS rn
          FROM messages m WHERE chouyu_text_match(m.search_text)
        )
        SELECT s.projection, h.search_text AS match
        FROM sessions s LEFT JOIN hits h ON h.session_id=s.id AND h.rn=1
        WHERE h.session_id IS NOT NULL OR chouyu_text_match(json_extract(s.value,'$.title'))
        ORDER BY s.position`).all() as { projection: string; match: string | null }[]
    return rows.map(row => { const { summary } = JSON.parse(row.projection) as ConversationProjection
      return { ...summary, preview: row.match === null ? summary.preview : searchExcerpt(row.match, query) } })
  }
  noticeIds(owner: string): string[] {
    return (this.db.prepare(`SELECT m.id FROM messages m JOIN sessions s ON s.id=m.session_id
      WHERE json_extract(s.value,'$.characterId')=? AND m.id LIKE 'agent:%' AND json_extract(m.value,'$.agentNotice') IS NOT NULL`).all(owner) as { id: string }[]).map(row => row.id.slice(6))
  }
  readSession(id: string): ChatSession | null {
    const row = this.db.prepare('SELECT value FROM sessions WHERE id=?').get(id) as { value: string } | undefined
    if (!row) return null
    const messages = (this.db.prepare('SELECT value FROM messages WHERE session_id=? ORDER BY position').all(id) as { value: string }[]).map(r => JSON.parse(r.value) as Message)
    return { ...JSON.parse(row.value), messages }
  }
  listSessions(): ChatSession[] {
    return (this.db.prepare('SELECT id FROM sessions ORDER BY position').all() as { id: string }[]).map(row => this.readSession(row.id)!)
  }
  saveSession(session: ChatSession): void {
    this.db.transaction(() => {
      const { messages, ...metadata } = session
      this.db.prepare('INSERT INTO sessions(id,position,value,projection) VALUES(?,(SELECT count(*) FROM sessions),?,?) ON CONFLICT(id) DO UPDATE SET value=excluded.value,projection=excluded.projection WHERE value<>excluded.value OR projection<>excluded.projection')
        .run(session.id, JSON.stringify(metadata), JSON.stringify(projectConversation(session)))
      const put = this.db.prepare(`INSERT INTO messages(session_id,id,position,value,search_text) VALUES(?,?,?,?,?)
        ON CONFLICT(session_id,id) DO UPDATE SET position=excluded.position,value=excluded.value,search_text=excluded.search_text WHERE position<>excluded.position OR value<>excluded.value OR search_text<>excluded.search_text`)
      const ids = new Set<string>()
      messages.forEach((message, position) => {
        if (ids.has(message.id)) throw new Error('Duplicate message ID')
        ids.add(message.id); put.run(session.id, message.id, position, JSON.stringify(message), searchableMessageText(message))
      })
      for (const row of this.db.prepare('SELECT id FROM messages WHERE session_id=?').all(session.id) as { id: string }[]) {
        if (!ids.has(row.id)) this.db.prepare('DELETE FROM messages WHERE session_id=? AND id=?').run(session.id, row.id)
      }
    })()
  }
  orderSessions(ids: string[]): void {
    const order = this.db.prepare('UPDATE sessions SET position=? WHERE id=? AND position<>?')
    ids.forEach((id, position) => order.run(position, id, position))
  }
  deleteSession(id: string): void { this.db.prepare('DELETE FROM sessions WHERE id=?').run(id) }
  private readMetadata(id: string): { session: Omit<ChatSession, 'messages'>; projection: ConversationProjection } {
    const row = this.db.prepare('SELECT value,projection FROM sessions WHERE id=?').get(id) as { value: string; projection: string } | undefined
    if (!row) throw new Error('Session missing')
    return { session: JSON.parse(row.value), projection: JSON.parse(row.projection) }
  }
  lastMessageTimestamp(id: string): number {
    const row = this.db.prepare("SELECT json_extract(value,'$.timestamp') AS timestamp FROM messages WHERE session_id=? ORDER BY position DESC LIMIT 1").get(id) as { timestamp: number } | undefined
    return row?.timestamp ?? 0
  }
  appendDelivered(input: { sessionId: string; message: Message; receiptKeys: string[]; state?: Record<string, string> }): { session: Omit<ChatSession, 'messages'>; projection: ConversationProjection; appended: boolean } {
    return this.db.transaction(() => {
      const current = this.readMetadata(input.sessionId)
      if (input.receiptKeys.length && input.receiptKeys.every(key => this.metadata.getState(key))) return { ...current, appended: false }
      const { session, projection } = current, { message } = input
      if (this.db.prepare('SELECT 1 FROM messages WHERE session_id=? AND id=?').get(session.id, message.id)) throw new DeliveryMessageConflictError('消息 ID 已存在，不能覆盖已投递正文。')
      // Never upsert a delivered body: a reused ID must not overwrite an earlier delivery.
      this.db.prepare(`INSERT INTO messages(session_id,id,position,value,search_text)
        VALUES(?,?,COALESCE((SELECT max(position)+1 FROM messages WHERE session_id=?),0),?,?)`)
        .run(session.id, message.id, session.id, JSON.stringify(message), searchableMessageText(message))
      session.updatedAt = message.timestamp
      projection.summary.updatedAt = session.updatedAt
      projection.summary.lastMessageAt = projection.summary.messageCount
        ? Math.max(projection.summary.lastMessageAt ?? 0, messageReadTimestamp(message)) : messageReadTimestamp(message)
      projection.summary.messageCount++
      if (message.content.trim()) projection.summary.preview = buildSessionPreview([message])
      if (isUnreadMessage({ ...session, messages: [] }, message)) {
        projection.summary.unreadCount++
        const at = messageReadTimestamp(message)
        if (!projection.unread || at > projection.unread.at) projection.unread = { at, preview: buildSessionPreview([message]) }
      }
      this.db.prepare('UPDATE sessions SET value=?,projection=? WHERE id=?').run(JSON.stringify(session), JSON.stringify(projection), session.id)
      for (const key of input.receiptKeys) this.metadata.setState(key, 'delivered')
      for (const [key, value] of Object.entries(input.state ?? {})) this.metadata.setState(key, value)
      return { session, projection, appended: true }
    })()
  }
  markRead(id: string, messageId?: string): { session: Omit<ChatSession, 'messages'>; projection: ConversationProjection } {
    return this.db.transaction(() => {
      const current = this.readMetadata(id), { session } = current
      const boundary = messageId ? this.db.prepare('SELECT position FROM messages WHERE session_id=? AND id=?').get(id, messageId) as { position: number } | undefined : undefined
      if (messageId && !boundary) return current
      const row = this.db.prepare(`SELECT max(max(json_extract(value,'$.timestamp'),COALESCE(json_extract(value,'$.replyCompletedAt'),0))) AS latest
        FROM messages WHERE session_id=? AND position<=?`).get(id, boundary?.position ?? Number.MAX_SAFE_INTEGER) as { latest: number | null }
      session.lastReadAt = Math.max(session.lastReadAt ?? 0, row.latest ?? 0, messageId ? 0 : Date.now())
      return this.saveMetadata(session)
    })()
  }
  markReminderRead(sessionId: string, reminderId: string): { session: Omit<ChatSession, 'messages'>; projection: ConversationProjection } {
    return this.db.transaction(() => {
      const current = this.readMetadata(sessionId)
      const rows = this.db.prepare("SELECT id,value FROM messages WHERE session_id=? AND EXISTS (SELECT 1 FROM json_each(messages.value,'$.reminderIds') AS refs WHERE refs.value=?)").all(sessionId, reminderId) as { id: string; value: string }[]
      for (const row of rows) {
        const message = JSON.parse(row.value) as Message
        message.reminderReadIds = [...new Set([...(message.reminderReadIds ?? []), reminderId])]
        this.db.prepare('UPDATE messages SET value=? WHERE session_id=? AND id=?').run(JSON.stringify(message), sessionId, row.id)
      }
      const projection = projectConversation(this.readSession(sessionId)!)
      this.db.prepare('UPDATE sessions SET projection=? WHERE id=?').run(JSON.stringify(projection), sessionId)
      return { session: current.session, projection }
    })()
  }
  /** Metadata-only changes must never serialize or upsert the conversation body. */
  saveMetadata(session: Omit<ChatSession, 'messages'>): { session: Omit<ChatSession, 'messages'>; projection: ConversationProjection } {
    return this.db.transaction(() => {
      const previous = this.readMetadata(session.id), { projection } = previous
      Object.assign(projection.summary, { title: session.title, characterId: session.characterId, createdAt: session.createdAt, updatedAt: session.updatedAt })
      if (session.lastReadAt !== previous.session.lastReadAt) {
        // Read only remaining candidates; message bodies and their order are never written.
        const candidates = this.db.prepare(`SELECT value FROM messages WHERE session_id=?
          AND max(json_extract(value,'$.timestamp'),COALESCE(json_extract(value,'$.replyCompletedAt'),0))>? ORDER BY position`)
          .all(session.id, session.lastReadAt ?? 0) as { value: string }[]
        const remaining = projectConversation({ ...session, messages: candidates.map(row => JSON.parse(row.value)) })
        projection.summary.unreadCount = remaining.summary.unreadCount
        projection.unread = remaining.unread
      }
      this.db.prepare('UPDATE sessions SET value=?,projection=? WHERE id=?').run(JSON.stringify(session), JSON.stringify(projection), session.id)
      return { session, projection }
    })()
  }
}
