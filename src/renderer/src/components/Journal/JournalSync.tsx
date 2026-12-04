import { useEffect, useRef, useState } from 'react'
import type { JournalSyncSettings, JournalSyncStatus } from '../../../../shared/journal-sync'
import { syncStageLabels } from '../../../../shared/journal-sync'

export function JournalSync({ active = true }: { active?: boolean }) {
  const [status, setStatus] = useState<JournalSyncStatus>()
  const [draft, setDraft] = useState<JournalSyncSettings>()
  const [secret, setSecret] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [readError, setReadError] = useState('')
  const revision = useRef(0)
  const [busy, setBusy] = useState<'save' | 'toggle' | 'sync' | null>(null)
  useEffect(() => {
    if (!active) return
    let mounted = true
    const refresh = async () => {
      const request = ++revision.current
      try {
        const next = await window.electronAPI.journal.syncStatus()
        if (mounted && request === revision.current) { setStatus(next); setDraft(previous => previous ?? next.settings); setReadError('') }
      } catch (reason) { if (mounted && request === revision.current) setReadError(String(reason)) }
    }
    void refresh()
    const timer = setInterval(refresh, 3000)
    return () => { mounted = false; clearInterval(timer) }
  }, [active])
  const action = async (kind: 'save' | 'toggle' | 'sync') => {
    if (!draft || !status) return
    setBusy(kind); setError(''); setMessage('')
    try {
      const api = window.electronAPI.journal
      const next = await (kind === 'save' ? api.saveSync(draft, secret)
        : kind === 'toggle' ? api.setSyncAutomatic(!status.settings.automatic) : api.syncNow())
      revision.current++
      setStatus(next)
      if (kind === 'save') { setDraft(next.settings); setSecret(''); setMessage('S3 设置已保存') }
    } catch (reason) { setError(String(reason)) }
    finally { setBusy(null) }
  }
  const progress = status?.progress
  return <section aria-label="S3 数据同步" className="journal-sync">
    <h2>S3 数据同步</h2>
    <p>将本机活动时间线上传到自己的 S3 或 MinIO 桶。每台设备单独存储，桶内历史文件由你管理。</p>
    <div className="journal-sync-status" role="status">
      <strong>{readError ? '无法刷新同步状态' : !status ? '正在读取同步状态…' : status.running || busy === 'sync' ? '正在上传到 S3…'
        : status.error ? '同步异常' : !status.configured ? '尚未配置 S3' : status.lastSuccess ? '最近一次上传成功' : '尚未成功上传'}</strong>
      {status?.configured && <dl>
        <dt>本地记录</dt><dd>{status.localChanges === true ? '本地记录有变动，待下次同步核对' : status.localChanges === false ? '与最近上传的版本一致' : status.lastSuccess ? '本地版本待核对' : '等待首次成功上传'}</dd>
        <dt>远程位置</dt><dd>{status.settings.bucket}{status.settings.prefix && '/' + status.settings.prefix}</dd>
        <dt>最近成功</dt><dd>{status.lastSuccess ? new Date(status.lastSuccess).toLocaleString() : '暂无成功记录'}</dd>
        {status.snapshot && <><dt>远程快照</dt><dd>{status.snapshot.days} 天记录{status.settings.includeCaptures && ` · ${status.snapshot.captures} 张截图`}</dd></>}
      </dl>}
    </div>
    {draft && status && <>
      <div className="journal-actions journal-sync-controls">
        <button type="button" className="journal-recording-switch" role="switch" aria-label="自动同步" aria-checked={status.settings.automatic}
          disabled={!status.configured || Boolean(busy)} onClick={() => void action('toggle')}><span>自动同步</span><i aria-hidden="true" /></button>
        <button type="button" disabled={!status.configured || status.running || Boolean(busy)} onClick={() => void action('sync')}>立即同步</button>
      </div>
      <p>{status.configured ? '开启后立即上传，此后在启动时及运行期间每 15 分钟同步。' : '先保存 S3 连接设置，即可同步。'}</p>
      <section className="journal-upload-history" aria-label="上传记录">
        <h2>上传记录</h2>
        {progress && <article className="journal-upload-current" aria-label="当前同步">
          <strong>进行中 · {syncStageLabels[progress.stage]}</strong>
          <p>{progress.trigger === 'manual' ? '手动同步' : '自动同步'} · {new Date(progress.startedAt).toLocaleTimeString()} 开始</p>
          {(progress.stage === 'transferring' || progress.stage === 'publishing') && <>
            <p>已核对 {progress.completedDays} / {progress.totalDays} 天日志，本轮新传 {progress.uploaded.days} 份。</p>
            {status.settings.includeCaptures && <>
              <p>开始时共 {progress.initialCaptures.toLocaleString()} 张截图，已核对 {(progress.reusedCaptures + progress.uploaded.captures).toLocaleString()} 张。</p>
              <p>本轮新传 {progress.uploaded.captures.toLocaleString()} 张 · 远程已有 {progress.reusedCaptures.toLocaleString()} 张</p>
            </>}
          </>}
          <p>最近进展 {new Date(progress.lastActivityAt).toLocaleTimeString()}</p>
        </article>}
        {status.history?.length ? <ol>{status.history.map(record => <li key={record.id}>
          <div><strong>{record.error ? '上传失败' : '上传成功'}</strong>
            {record.trigger && <span>{record.trigger === 'manual' ? '手动同步' : '自动同步'}</span>}
            <time dateTime={new Date(record.finishedAt).toISOString()}>{new Date(record.finishedAt).toLocaleString()}</time>
          </div>
          <p>{record.uploaded ? !record.error && !record.uploaded.days && !record.uploaded.captures
            ? '无新增文件，已更新远程索引。' : `已上传 ${record.uploaded.days} 份日志、${record.uploaded.captures} 张截图。`
            : '旧版保存的最近成功时间，未记录上传数量。'}</p>
          <p>{record.target}</p>
          {record.error && <p className="journal-upload-error">{record.error}</p>}
        </li>)}</ol> : !status.running && !progress && busy !== 'sync' && <p>暂无上传记录。</p>}
      </section>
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
    {message && <p role="status">{message}</p>}
    {(readError || error || status?.error) && <p className="journal-error" role="alert">{readError || error || status?.error}</p>}
  </section>
}
