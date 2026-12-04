import { useEffect, useState } from 'react'
import type { JournalSyncSettings, JournalSyncStatus } from '../../../../shared/journal-sync'

export function JournalSync() {
  const [status, setStatus] = useState<JournalSyncStatus>()
  const [draft, setDraft] = useState<JournalSyncSettings>()
  const [secret, setSecret] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [busy, setBusy] = useState<'save' | 'toggle' | 'sync' | null>(null)
  useEffect(() => {
    let active = true
    const refresh = async () => {
      try {
        const next = await window.electronAPI.journal.syncStatus()
        if (active) { setStatus(next); setDraft(previous => previous ?? next.settings) }
      } catch (reason) { if (active) setError(String(reason)) }
    }
    void refresh()
    const timer = setInterval(refresh, 3000)
    return () => { active = false; clearInterval(timer) }
  }, [])
  const action = async (kind: 'save' | 'toggle' | 'sync') => {
    if (!draft || !status) return
    setBusy(kind); setError(''); setMessage('')
    try {
      const api = window.electronAPI.journal
      const next = await (kind === 'save' ? api.saveSync(draft, secret)
        : kind === 'toggle' ? api.setSyncAutomatic(!status.settings.automatic) : api.syncNow())
      setStatus(next)
      if (kind === 'save') { setDraft(next.settings); setSecret(''); setMessage('S3 设置已保存') }
    } catch (reason) { setError(String(reason)) }
    finally { setBusy(null) }
  }
  return <section aria-label="S3 数据同步" className="journal-sync">
    <h2>S3 数据同步</h2>
    <p>将本机活动时间线上传到自己的 S3 或 MinIO 桶。每台设备单独存储，桶内历史文件由你管理。</p>
    {draft && status && <>
      <div className="journal-actions journal-sync-controls">
        <button type="button" className="journal-recording-switch" role="switch" aria-label="自动同步" aria-checked={status.settings.automatic}
          disabled={!status.configured || Boolean(busy)} onClick={() => void action('toggle')}><span>自动同步</span><i aria-hidden="true" /></button>
        <button type="button" disabled={!status.configured || status.running || Boolean(busy)} onClick={() => void action('sync')}>立即同步</button>
      </div>
      <p>{status.configured ? '开启后立即上传，此后在启动时及运行期间每 15 分钟同步。' : '先保存 S3 连接设置，即可同步。'}</p>
      <details open={!status.configured}><summary>S3 连接设置</summary><fieldset disabled={Boolean(busy)}>
      {([['endpoint', 'S3 API 地址', 'https://minio.example.com'], ['bucket', '桶名称', ''],
        ['region', '区域', 'us-east-1'], ['prefix', '目录前缀', 'chouyu/journal'],
        ['accessKeyId', 'Access Key ID', '']] as const).map(([key, label, placeholder]) =>
          <label key={key}>{label}<input value={draft[key]} placeholder={placeholder} spellCheck={false}
            onChange={event => setDraft({ ...draft, [key]: event.target.value })} /></label>)}
      <label>Secret Access Key<input type="password" value={secret} autoComplete="new-password"
        placeholder={status.configured ? '已保存，留空沿用' : ''} onChange={event => setSecret(event.target.value)} /></label>
      <label><input type="checkbox" checked={draft.includeCaptures} onChange={event => setDraft({ ...draft, includeCaptures: event.target.checked })} />包含截图与 OCR 文字</label>
      <div className="journal-actions"><button disabled={status.running} onClick={() => void action('save')}>保存 S3 设置</button></div>
      </fieldset></details></>}
    <p role="status">{status?.running || busy === 'sync' ? '正在同步…' : message} {status?.lastSuccess && '上次同步成功于 ' + new Date(status.lastSuccess).toLocaleString()}</p>
    {(error || status?.error) && <p className="journal-error" role="alert">{error || status?.error}</p>}
  </section>
}
