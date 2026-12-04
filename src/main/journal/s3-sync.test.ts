import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import { expect, it, vi } from 'vitest'
import { defaultJournalSync } from '../../shared/journal-sync'
import { JournalS3Sync } from './s3-sync'

vi.mock('electron', () => ({ safeStorage: { isEncryptionAvailable: () => true,
  encryptString: (s: string) => Buffer.from(s), decryptString: (b: Buffer) => b.toString() } }))

it('publishes complete snapshots, retries partial uploads and resumes with the same device', async () => {
  const objects = new Map<string, Buffer>()
  const writes: string[] = []
  let rejectDay = false
  let onIndex = () => {}
  const server = createServer(async (req, res) => {
    const path = new URL(req.url!, 'http://localhost').pathname
    if (!req.headers.authorization?.startsWith('AWS4-HMAC-SHA256') || !path.startsWith('/journal')) {
      res.writeHead(403).end(); return
    }
    if (req.method === 'GET') {
      const contents = [...objects.keys()].map(key => '<Contents><Key>' + key + '</Key></Contents>').join('')
      res.end('<ListBucketResult><IsTruncated>false</IsTruncated>' + contents + '</ListBucketResult>'); return
    }
    if (rejectDay && path.includes('/days/')) { res.writeHead(403).end('<Error><Code>AccessDenied</Code></Error>'); return }
    const chunks: Buffer[] = []
    if (path.endsWith('/index.json')) onIndex()
    for await (const chunk of req) chunks.push(chunk)
    const key = path.slice('/journal/'.length)
    writes.push(key); objects.set(key, Buffer.concat(chunks)); res.end()
  })
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
  const dir = await mkdtemp(join(tmpdir(), 'journal-sync-'))
  const id = 'a1234567-1234-1234-1234-123456789abc'
  const activity = { id: 1, app: 'editor', title: 'notes', startedAt: 1, endedAt: 2 }
  const capture = { id, activityId: 1, app: 'editor', title: 'notes', capturedAt: 1, width: 8, height: 8,
    bytes: 4, ocrText: 'example', ocrStatus: 'ready' as const, ocrError: '' }
  let version = 'v1'
  const source = { syncCaptureCount: async () => 1, syncVersion: async () => version, syncDays: async () => [0], syncDay: async (_: number, include: boolean) => ({
    activities: [activity], captures: include ? [capture] : [] }) }
  const settings = { ...defaultJournalSync, endpoint: 'http://127.0.0.1:' + (server.address() as AddressInfo).port,
    bucket: 'journal', accessKeyId: 'TEST' }
  let sync = new JournalS3Sync(dir, source, false)
  try {
    await mkdir(join(dir, 'journal/media'), { recursive: true })
    await writeFile(join(dir, 'journal/media', id + '.jpg'), 'jpeg')
    sync.configure(settings, 'test-secret')
    expect(await readFile(join(dir, 'journal-s3.json'), 'utf8')).not.toContain('test-secret')
    rejectDay = true
    const first = sync.run()
    expect(sync.status().progress).toMatchObject({ stage: 'preparing', trigger: 'manual' })
    expect(sync.run()).toBe(first)
    expect(await first).toMatchObject({ lastSuccess: null, error: expect.any(String) })
    expect(writes).toHaveLength(1)
    expect(sync.status().progress).toBeUndefined()
    await sync.close()
    sync = new JournalS3Sync(dir, source, false)
    expect(sync.status().error).toBeTruthy()
    expect(sync.status().history).toMatchObject([{ trigger: 'manual', uploaded: { days: 0, captures: 1 }, error: expect.any(String) }])
    expect(sync.status().snapshot).toBeUndefined()
    rejectDay = false
    let publishing: ReturnType<typeof sync.status> | undefined
    onIndex = () => { publishing = sync.status() }
    expect((await sync.run()).error).toBe('')
    expect(publishing).toMatchObject({ running: true, lastSuccess: null, progress: { stage: 'publishing', initialCaptures: 1,
      completedDays: 1, totalDays: 1, reusedCaptures: 1, uploaded: { days: 1, captures: 0 } } })
    expect(writes.map(key => key.split('/').at(-1))).toEqual([id + '.jpg', expect.stringMatching(/\.json\.gz$/), 'index.json'])
    const records = JSON.parse(gunzipSync(objects.get(writes[1])!).toString())
    expect(records).toEqual(await source.syncDay(0, true))
    await sync.close()
    sync = new JournalS3Sync(dir, source, false)
    expect(sync.status().lastSuccess).toBeGreaterThan(0)
    expect(sync.status().history[0]).toMatchObject({ uploaded: { days: 1, captures: 0 } })
    expect(await sync.readStatus()).toMatchObject({ localChanges: false, snapshot: { days: 1, captures: 1 } })
    version = 'v2'
    expect(await sync.readStatus()).toMatchObject({ localChanges: true })
    await sync.run()
    expect(await sync.readStatus()).toMatchObject({ localChanges: false })
    expect(writes[3]).toBe(writes[2])
    expect(() => sync.configure({ ...settings, endpoint: 'https://another.example' }, '')).toThrow()
    sync.configure({ ...settings, includeCaptures: false }, '')
    expect((await sync.run()).error).toBe('')
    expect(JSON.parse(gunzipSync(objects.get(writes[4])!).toString()).captures).toEqual([])
    const before = writes.length
    expect(sync.setAutomatic(true)).toMatchObject({ running: true, settings: { automatic: true } })
    const pending = sync.run()
    expect(sync.setAutomatic(false)).toMatchObject({ running: true, settings: { automatic: false } })
    expect(await pending).toMatchObject({ error: '', running: false, settings: { automatic: false } })
    expect(sync.status().history[0]).toMatchObject({ trigger: 'automatic', uploaded: { days: 0, captures: 0 } })
    expect(writes.length).toBe(before + 1)
    expect(JSON.parse(await readFile(join(dir, 'journal-s3.json'), 'utf8')).settings.automatic).toBe(false)
  } finally {
    await sync.close()
    server.closeAllConnections()
    await new Promise<void>(resolve => server.close(() => resolve()))
    await rm(dir, { recursive: true, force: true })
  }
})
