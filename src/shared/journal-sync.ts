export interface JournalSyncSettings {
  endpoint: string
  bucket: string
  region: string
  prefix: string
  accessKeyId: string
  automatic: boolean
  includeCaptures: boolean
}

export const defaultJournalSync: JournalSyncSettings = {
  endpoint: '', bucket: '', region: 'us-east-1', prefix: 'chouyu/journal',
  accessKeyId: '', automatic: false, includeCaptures: true
}

export interface JournalSyncStatus {
  settings: JournalSyncSettings
  configured: boolean
  running: boolean
  lastSuccess: number | null
  error: string
}
