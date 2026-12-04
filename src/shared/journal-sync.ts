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

export interface JournalUploadRecord {
  id: string
  finishedAt: number
  trigger?: 'manual' | 'automatic'
  target: string
  uploaded?: { days: number; captures: number }
  error?: string
}

export interface JournalSyncStatus {
  progress?: JournalSyncProgress
  history: JournalUploadRecord[]
  settings: JournalSyncSettings
  configured: boolean
  running: boolean
  lastSuccess: number | null
  snapshot?: { days: number; captures: number }
  localChanges?: boolean
  error: string
}

export const syncStageLabels = {
  preparing: '读取本地记录', listing: '核对远程目录', transferring: '同步日志和截图', publishing: '写入远程索引'
}

export interface JournalSyncProgress {
  stage: keyof typeof syncStageLabels
  trigger: 'manual' | 'automatic'
  startedAt: number
  lastActivityAt: number
  totalDays: number
  completedDays: number
  initialCaptures: number
  reusedCaptures: number
  uploaded: { days: number; captures: number }
}
