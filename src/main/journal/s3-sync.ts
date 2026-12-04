import { createHash, randomUUID } from 'node:crypto'
import { readFileSync, renameSync, writeFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { promisify } from 'node:util'
import { gzip } from 'node:zlib'
import { safeStorage } from 'electron'
import { S3Client, paginateListObjectsV2, PutObjectCommand } from '@aws-sdk/client-s3'
import { defaultJournalSync, type JournalSyncSettings, type JournalSyncStatus } from '../../shared/journal-sync'
import type { JournalService } from './service'

const compress = promisify(gzip)
interface Stored {
  settings: JournalSyncSettings
  encryptedSecret: string
  device: string
  lastSuccess: number | null
}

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
  private flight?: Promise<JournalSyncStatus>
  private controller?: AbortController
  private timer?: ReturnType<typeof setInterval>
  private closed = false
  private readonly file: string

  constructor(private directory: string, private source: Pick<JournalService, 'syncDays' | 'syncDay'>, schedule = true) {
    this.file = join(directory, 'journal-s3.json')
    try {
      const data: Stored = JSON.parse(readFileSync(this.file, 'utf8'))
      if (!/^[a-f0-9-]{36}$/.test(data.device) || typeof data.encryptedSecret !== 'string') throw new Error()
      this.stored = { ...data, settings: validate(data.settings) }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') this.error = '无法读取 S3 配置，请重新配置。'
    }
    if (schedule) {
      const tick = () => { if (this.stored.settings.automatic) void this.run() }
      this.timer = setInterval(tick, 15 * 60_000)
      tick()
    }
  }

  status(): JournalSyncStatus {
    return { settings: { ...this.stored.settings }, configured: Boolean(this.stored.encryptedSecret),
      running: Boolean(this.flight), lastSuccess: this.stored.lastSuccess, error: this.error }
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
    this.persist({ ...this.stored, settings, encryptedSecret, lastSuccess: sameTarget ? this.stored.lastSuccess : null })
    this.error = ''
    if (settings.automatic) void this.run()
    return this.status()
  }

  setAutomatic(enabled: boolean) {
    if (this.closed || !this.stored.encryptedSecret) throw new Error('请先保存 S3 配置。')
    if (typeof enabled !== 'boolean') throw new Error('无效的自动同步设置。')
    if (this.stored.settings.automatic !== enabled) {
      this.persist({ ...this.stored, settings: { ...this.stored.settings, automatic: enabled } })
      if (enabled) void this.run()
    }
    return this.status()
  }

  run(): Promise<JournalSyncStatus> {
    if (this.flight) return this.flight
    if (this.closed || !this.stored.encryptedSecret) return Promise.reject(new Error('请先保存 S3 配置。'))
    this.error = ''
    const controller = new AbortController()
    this.controller = controller
    this.flight = this.upload(controller.signal).then(() => {
      this.persist({ ...this.stored, lastSuccess: Date.now() })
    }).catch(error => {
      this.error = error instanceof Error ? error.message : '上传失败，请检查 S3 配置。'
    }).then(() => {
      this.flight = undefined
      return this.status()
    })
    return this.flight
  }

  private async upload(signal: AbortSignal) {
    const { settings, device, encryptedSecret } = this.stored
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
      }
      const days: string[] = []
      for (const day of await this.source.syncDays(settings.includeCaptures)) {
        signal.throwIfAborted()
        const records = await this.source.syncDay(day, settings.includeCaptures)
        for (const capture of records.captures) {
          if (!/^[a-f0-9-]{36}$/.test(capture.id)) throw new Error('截图标识无效。')
          const key = 'media/' + capture.id + '.jpg'
          if (!existing.has(key)) await put(key, await readFile(join(this.directory, 'journal', key)), 'image/jpeg')
        }
        const json = Buffer.from(JSON.stringify(records))
        const date = new Date(day * 86400000).toISOString().slice(0, 10)
        const key = 'days/' + date + '-' + createHash('sha256').update(json).digest('hex') + '.json.gz'
        if (!existing.has(key)) await put(key, await compress(json), 'application/gzip')
        days.push(key)
      }
      const index = { version: 1, device, includesCaptures: settings.includeCaptures, days }
      await put('index.json', Buffer.from(JSON.stringify(index)), 'application/json')
    } finally { client.destroy() }
  }

  async close() {
    this.closed = true
    clearInterval(this.timer)
    this.controller?.abort()
    await this.flight
  }
}
