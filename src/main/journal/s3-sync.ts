import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { safeStorage } from 'electron'
import { S3Client, paginateListObjectsV2, PutObjectCommand } from '@aws-sdk/client-s3'
import { defaultJournalSync, syncStageLabels, type JournalSyncProgress, type JournalSyncSettings, type JournalSyncStatus, type JournalUploadRecord } from '../../shared/journal-sync'
import type { JournalService } from './service'

const compress = promisify(gzip)
interface Stored {
  settings: JournalSyncSettings
  encryptedSecret: string
  device: string
  lastSuccess: number | null
  snapshot?: JournalSyncStatus['snapshot']
  version?: string
  uploadError?: string
  history?: JournalUploadRecord[]
}

const remoteTarget = ({ endpoint, bucket, prefix }: JournalSyncSettings) =>
  [endpoint.replace(/\/$/, ''), bucket, prefix].filter(Boolean).join('/')

function validate(input: JournalSyncSettings): JournalSyncSettings {
  const url = new URL(input.endpoint.trim())
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) throw new Error('请填写 S3 API 的 HTTP(S) 地址。')
  const bucket = input.bucket.trim()
  const prefix = input.prefix.trim().replace(/^\/+|\/+$/g, '')
  if (!/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(bucket)) throw new Error('请填写有效的桶名称。')
  if (!input.region.trim() || !input.accessKeyId.trim()) throw new Error('请填写区域与 Access Key ID。')
  if (prefix.split('/').some(part => part === '.' || part === '..')) throw new Error('目录前缀无效。')
  return { endpoint: url.href, bucket, region: input.region.trim(), prefix, accessKeyId: input.accessKeyId.trim(),
    automatic: input.automatic === true, includeCaptures: input.includeCaptures === true }
}

export class JournalS3Sync {
  private stored: Stored = { settings: { ...defaultJournalSync }, encryptedSecret: '', device: randomUUID(), lastSuccess: null }
  private error = ''
  private progress?: JournalSyncProgress
  private flight?: Promise<JournalSyncStatus>
  private controller?: AbortController
  private timer?: ReturnType<typeof setInterval>
  private closed = false
  private readonly file: string

  constructor(private directory: string, private source: Pick<JournalService, 'syncDays' | 'syncDay' | 'syncVersion' | 'syncCaptureCount'>, schedule = true) {
    this.file = join(directory, 'journal-s3.json')
    try {
      const data: Stored = JSON.parse(readFileSync(this.file, 'utf8'))
      if (!/^[a-f0-9-]{36}$/.test(data.device) || typeof data.encryptedSecret !== 'string') throw new Error()
      this.stored = { ...data, settings: validate(data.settings) }
      if (!data.history && data.lastSuccess) {
        this.stored.history = [{ id: 'legacy', finishedAt: data.lastSuccess, target: remoteTarget(this.stored.settings) }]
      }
      this.error = data.uploadError || ''
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.error = '无法读取 S3 配置，请重新配置。'
    }
    if (schedule) {
      const tick = () => { if (this.stored.settings.automatic) void this.run('automatic') }
      this.timer = setInterval(tick, 15 * 60_000)
      tick()
    }
  }

  status(): JournalSyncStatus {
    return { progress: this.progress && { ...this.progress, uploaded: { ...this.progress.uploaded } }, history: this.stored.history ?? [], settings: { ...this.stored.settings }, configured: Boolean(this.stored.encryptedSecret),
      running: Boolean(this.flight), lastSuccess: this.stored.lastSuccess, snapshot: this.stored.snapshot, error: this.error }
  }

  async readStatus(): Promise<JournalSyncStatus> {
    const { version, settings } = this.stored
    if (!version) return this.status()
    const current = await this.source.syncVersion(settings.includeCaptures)
    const status = this.status()
    if (this.stored.version === version) status.localChanges = current !== version
    return status
  }

  private persist(data: Stored) {
    writeFileSync(this.file + '.tmp', JSON.stringify(data), { mode: 0o600 })
    renameSync(this.file + '.tmp', this.file)
    this.stored = data
  }

  configure(input: JournalSyncSettings, secret: string) {
    if (this.flight || this.closed) throw new Error('同步进行中或应用正在关闭，请稍后再保存。')
    const settings = validate({ ...input, automatic: this.stored.settings.automatic })
    const old = this.stored.settings
    if (!secret && (!this.stored.encryptedSecret || old.endpoint !== settings.endpoint || old.accessKeyId !== settings.accessKeyId)) throw new Error('请填写此服务和账号的 Secret Access Key。')
    if (secret && !safeStorage.isEncryptionAvailable()) throw new Error('系统密钥存储不可用，无法保存密钥。')
    const encryptedSecret = secret ? safeStorage.encryptString(secret).toString('base64') : this.stored.encryptedSecret
    const sameTarget = old.endpoint === settings.endpoint && old.bucket === settings.bucket && old.prefix === settings.prefix && old.includeCaptures === settings.includeCaptures
    const uploadError = sameTarget ? this.stored.uploadError : undefined
    this.persist({ ...this.stored, settings, encryptedSecret, uploadError,
      lastSuccess: sameTarget ? this.stored.lastSuccess : null,
      version: sameTarget ? this.stored.version : undefined, snapshot: sameTarget ? this.stored.snapshot : undefined })
    this.error = uploadError || ''
    if (settings.automatic) void this.run('automatic')
    return this.status()
  }

  setAutomatic(enabled: boolean) {
    if (this.closed || !this.stored.encryptedSecret) throw new Error('请先保存 S3 配置。')
    if (typeof enabled !== 'boolean') throw new Error('无效的自动同步设置。')
    if (this.stored.settings.automatic !== enabled) {
      this.persist({ ...this.stored, settings: { ...this.stored.settings, automatic: enabled } })
      if (enabled) void this.run('automatic')
    }
    return this.status()
  }

  run(trigger: 'manual' | 'automatic' = 'manual'): Promise<JournalSyncStatus> {
    if (this.flight) return this.flight
    if (this.closed || !this.stored.encryptedSecret) return Promise.reject(new Error('请先保存 S3 配置。'))
    this.error = ''
    const controller = new AbortController()
    this.controller = controller
    const uploaded = { days: 0, captures: 0 }
    const startedAt = Date.now()
    const progress: JournalSyncProgress = { startedAt, lastActivityAt: startedAt, trigger, stage: 'preparing',
      initialCaptures: 0, totalDays: 0, completedDays: 0, reusedCaptures: 0, uploaded }
    this.progress = progress
    const log = (state: string) => console.info('[journal:s3]', state, {
      trigger, stage: syncStageLabels[progress.stage], completedDays: progress.completedDays, totalDays: progress.totalDays,
      initialCaptures: progress.initialCaptures, reusedCaptures: progress.reusedCaptures, uploadedCaptures: uploaded.captures,
      lastActivityAt: new Date(progress.lastActivityAt).toISOString()
    })
    log('开始同步')
    const heartbeat = setInterval(() => log('同步中'), 30_000)
    const target = remoteTarget(this.stored.settings)
    const history = (finishedAt: number, error?: string): JournalUploadRecord[] =>
      [{ id: randomUUID(), finishedAt, trigger, target, uploaded, error }, ...(this.stored.history ?? [])].slice(0, 100)
    this.flight = this.upload(controller.signal, progress).then(({ version, snapshot }) => {
      const finishedAt = Date.now()
      this.persist({ ...this.stored, lastSuccess: finishedAt, version, snapshot, uploadError: '', history: history(finishedAt) })
    }).catch(error => {
      this.error = error instanceof Error ? error.message : '上传失败，请检查 S3 配置。'
      try { this.persist({ ...this.stored, uploadError: this.error, history: history(Date.now(), this.error) }) }
      catch { this.error += '；同步状态无法保存到本机。' }
    }).then(() => {
      clearInterval(heartbeat)
      log(this.error ? '同步失败' : '索引已提交')
      this.progress = undefined
      this.flight = undefined
      return this.status()
    })
    return this.flight
  }

  private async upload(signal: AbortSignal, progress: JournalSyncProgress) {
    const { settings, device, encryptedSecret } = this.stored
    const version = await this.source.syncVersion(settings.includeCaptures)
    const plannedDays = await this.source.syncDays(settings.includeCaptures)
    progress.totalDays = plannedDays.length
    progress.initialCaptures = settings.includeCaptures ? await this.source.syncCaptureCount() : 0
    const { uploaded } = progress
    progress.stage = 'listing'
    progress.lastActivityAt = Date.now()
    const client = new S3Client({ endpoint: settings.endpoint, region: settings.region, forcePathStyle: true,
      credentials: { accessKeyId: settings.accessKeyId, secretAccessKey: safeStorage.decryptString(Buffer.from(encryptedSecret, 'base64')) },
      requestHandler: { connectionTimeout: 10_000, requestTimeout: 90_000, throwOnRequestTimeout: true } })
    const root = [settings.prefix, device].filter(Boolean).join('/') + '/'
    const options = { abortSignal: signal }
    const put = (name: string, body: Buffer, contentType: string) => client.send(new PutObjectCommand({
      Bucket: settings.bucket, Key: root + name, Body: body, ContentType: contentType
    }), options)
    try {
      const existing = new Set<string>()
      for await (const page of paginateListObjectsV2({ client }, { Bucket: settings.bucket, Prefix: root }, options)) {
        for (const object of page.Contents || []) if (object.Key) existing.add(object.Key.slice(root.length))
        progress.lastActivityAt = Date.now()
      }
      const days: string[] = []
      let captures = 0
      progress.stage = 'transferring'
      for (const day of plannedDays) {
        signal.throwIfAborted()
        const records = await this.source.syncDay(day, settings.includeCaptures)
        captures += records.captures.length
        for (const capture of records.captures) {
          if (!/^[a-f0-9-]{36}$/.test(capture.id)) throw new Error('截图标识无效。')
          const key = 'media/' + capture.id + '.jpg'
          if (!existing.has(key)) {
            await put(key, await readFile(join(this.directory, 'journal', key)), 'image/jpeg')
            uploaded.captures++
          } else { progress.reusedCaptures++ }
          progress.lastActivityAt = Date.now()
        }
        const json = Buffer.from(JSON.stringify(records))
        const date = new Date(day * 86400000).toISOString().slice(0, 10)
        const key = 'days/' + date + '-' + createHash('sha256').update(json).digest('hex') + '.json.gz'
        if (!existing.has(key)) {
          await put(key, await compress(json), 'application/gzip')
          uploaded.days++
        }
        days.push(key)
        progress.completedDays++
        progress.lastActivityAt = Date.now()
      }
      const index = { version: 1, device, includesCaptures: settings.includeCaptures, days }
      progress.stage = 'publishing'
      await put('index.json', Buffer.from(JSON.stringify(index)), 'application/json')
      return { version, snapshot: { days: days.length, captures } }
    } finally { client.destroy() }
  }

  async close() {
    this.closed = true
    clearInterval(this.timer)
    this.controller?.abort()
    await this.flight
  }
}
