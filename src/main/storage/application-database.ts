import Database from 'better-sqlite3'
import fs from 'node:fs'
import path from 'node:path'
import { ApplicationMetadataRepository } from './application-metadata'
import { ConversationRepository } from './conversations'
import { backupApplicationFile, recoverApplicationFile } from './conversation-recovery'

export const APPLICATION_FILENAME = 'chouyu-application.db'
export interface ApplicationDatabase {
  db: Database.Database; metadata: ApplicationMetadataRepository; conversations: ConversationRepository
  notice: string | null; filename: string
  transaction<T>(fn: () => T): T
  flush(): void
  backup(): Promise<void>
  close(): Promise<void>
}
export function openApplicationDatabase(directory: string): ApplicationDatabase {
  fs.mkdirSync(directory, { recursive: true })
  const filename = path.join(directory, APPLICATION_FILENAME), notice = recoverApplicationFile(filename)
  const db = new Database(filename)
  try {
    db.pragma('foreign_keys = ON'); db.pragma('journal_mode = WAL'); db.pragma('synchronous = FULL')
    db.exec(`CREATE TABLE IF NOT EXISTS sessions(id TEXT PRIMARY KEY,position INTEGER NOT NULL,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS messages(session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,id TEXT NOT NULL,position INTEGER NOT NULL,value TEXT NOT NULL,PRIMARY KEY(session_id,id));
      CREATE INDEX IF NOT EXISTS message_order ON messages(session_id,position);
      CREATE TABLE IF NOT EXISTS metadata(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS state(key TEXT PRIMARY KEY,value TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS delivery_receipts(key TEXT PRIMARY KEY,value TEXT NOT NULL);`)
    const metadata = new ApplicationMetadataRepository(db), conversations = new ConversationRepository(db, metadata)
    if ((db.pragma('user_version', { simple: true }) as number) < 2) db.transaction(() => {
      db.exec("ALTER TABLE sessions ADD COLUMN projection TEXT NOT NULL DEFAULT '{}'; ALTER TABLE messages ADD COLUMN search_text TEXT NOT NULL DEFAULT '';")
      for (const row of db.prepare('SELECT id FROM sessions ORDER BY position').all() as { id: string }[]) conversations.saveSession(conversations.readSession(row.id)!)
      db.pragma('user_version = 2')
    })()
    if ((db.pragma('user_version', { simple: true }) as number) < 3) db.transaction(() => {
      db.exec(`CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(search_text, content='messages', content_rowid='rowid', tokenize='trigram');
        CREATE TRIGGER IF NOT EXISTS messages_fts_ai AFTER INSERT ON messages BEGIN
          INSERT INTO messages_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
        END;
        CREATE TRIGGER IF NOT EXISTS messages_fts_ad AFTER DELETE ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, search_text) VALUES('delete', old.rowid, old.search_text);
        END;
        CREATE TRIGGER IF NOT EXISTS messages_fts_au AFTER UPDATE OF search_text ON messages BEGIN
          INSERT INTO messages_fts(messages_fts, rowid, search_text) VALUES('delete', old.rowid, old.search_text);
          INSERT INTO messages_fts(rowid, search_text) VALUES (new.rowid, new.search_text);
        END;`)
      db.exec("INSERT INTO messages_fts(messages_fts) VALUES('rebuild')")
      db.pragma('user_version = 3')
    })()
    let backingUp: Promise<void> | null = null
    let closing = false
    return { db, metadata, conversations, notice, filename,
      transaction<T>(fn: () => T): T { return db.transaction(fn)() },
      flush(): void { db.pragma('wal_checkpoint(PASSIVE)') },
      backup(): Promise<void> {
        if (backingUp) return backingUp
        if (closing || !db.open) return Promise.reject(new Error('Application database is closing'))
        backingUp = backupApplicationFile(db, filename).finally(() => { backingUp = null })
        return backingUp
      },
      async close(): Promise<void> {
        closing = true
        // A failed backup must still release its handle before closing the authority.
        if (backingUp) await backingUp.catch(() => {})
        if (db.open) db.close()
      }
    }
  } catch (error) { db.close(); throw error }
}
