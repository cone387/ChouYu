import { useEffect, useState } from 'react'
import type { AuthorizedMaterialDirectory, MaterialDirectoryEntry, MaterialSummary } from '../../../../shared/contact-materials'
import ContactMaterialDialog from './ContactMaterialDialog'
import ContactMaterialReader from './ContactMaterialReader'
import ContactMaterialCleanup from './ContactMaterialCleanup'
export default function ContactMaterials({ owner, topics }: { owner: string; topics: { id: string; title: string }[] }) {
  const [items, setItems] = useState<MaterialSummary[]>([]), [topicId, setTopicId] = useState(''), [edit, setEdit] = useState<MaterialSummary | 'new' | null>(null), [reader, setReader] = useState<MaterialSummary | null>(null), [history, setHistory] = useState<Record<string, MaterialSummary[]>>({}), [error, setError] = useState(''), [refresh, setRefresh] = useState(0), [busy, setBusy] = useState(false)
  const [dirs, setDirs] = useState<AuthorizedMaterialDirectory[]>([])
  const [dirFiles, setDirFiles] = useState<Record<string, MaterialDirectoryEntry[]>>({})
  useEffect(() => {
    let alive = true
    window.electronAPI.agents.materialList(owner, { query: '', topicId: topicId || undefined }).then(values => { if (alive) setItems(values) }).catch(() => { if (alive) setError('无法读取资料空间。') })
    if (typeof window.electronAPI.agents.materialDirectories === 'function') {
      window.electronAPI.agents.materialDirectories(owner).then(values => { if (alive) setDirs(values) }).catch(() => {})
    }
    const off = window.electronAPI.agents.onChanged(id => { if (id === owner) setRefresh(n => n + 1) })
    return () => { alive = false; off() }
  }, [owner, topicId, refresh])
  const authorizeDir = async () => {
    if (typeof window.electronAPI.agents.authorizeMaterialDirectory !== 'function' || busy) return
    setBusy(true); setError('')
    try {
      const added = await window.electronAPI.agents.authorizeMaterialDirectory(owner)
      if (added) setRefresh(n => n + 1)
    } catch (reason) { setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(reason)) }
    finally { setBusy(false) }
  }
  const revokeDir = async (directoryId: string) => {
    if (typeof window.electronAPI.agents.revokeMaterialDirectory !== 'function' || busy) return
    setBusy(true); setError('')
    try {
      await window.electronAPI.agents.revokeMaterialDirectory(owner, directoryId)
      setDirFiles(prev => { const next = { ...prev }; delete next[directoryId]; return next })
      setRefresh(n => n + 1)
    } catch (reason) { setError(String(reason)) }
    finally { setBusy(false) }
  }
  const toggleDirFiles = async (directoryId: string) => {
    if (dirFiles[directoryId]) {
      setDirFiles(prev => { const next = { ...prev }; delete next[directoryId]; return next })
      return
    }
    setBusy(true); setError('')
    try {
      const files = await window.electronAPI.agents.listMaterialDirectoryFiles(owner, directoryId)
      setDirFiles(prev => ({ ...prev, [directoryId]: files }))
    } catch (reason) { setError(String(reason)) }
    finally { setBusy(false) }
  }
  return <div className="contact-materials">
    <p className="agent-description">保存供此联系人反复参考的资料，或授权本地只读文件夹作为资料源。资料更新保留旧版，读取时按当前任务范围提供。</p>
    <div className="agent-actions"><button type="button" data-material-new onClick={() => setEdit('new')}>添加资料</button>{typeof window.electronAPI.agents.authorizeMaterialDirectory === 'function' && <button type="button" data-material-dir-add disabled={busy} onClick={() => void authorizeDir()}>授权本地只读目录</button>}<select aria-label="资料范围" value={topicId} onChange={e => setTopicId(e.target.value)}><option value="">联系人通用资料</option>{topics.map(t => <option key={t.id} value={t.id}>{t.title}</option>)}</select></div>
    {error && <p role="alert" className="agent-error">{error}</p>}
    {dirs.length > 0 && <section className="contact-material-dirs" data-material-directories>
      <h4>本地授权只读目录（仅此联系人可读 · 随时可撤回）</h4>
      <ul className="agent-memories">{dirs.map(dir => <li key={dir.id} data-material-dir-id={dir.id}>
        <h4>{dir.name}</h4>
        <p className="agent-caption">{dir.path} · {dir.fileCount} 个可读文本文件 · 只读</p>
        <div className="agent-memory-footer">
          <button type="button" disabled={busy} onClick={() => void toggleDirFiles(dir.id)}>{dirFiles[dir.id] ? '收起文件清单' : '查看文件清单'}</button>
          <button type="button" className="agent-danger-subtle" data-material-dir-revoke disabled={busy} onClick={() => void revokeDir(dir.id)}>撤回授权</button>
        </div>
        {dirFiles[dir.id] && <ul className="agent-caption">{dirFiles[dir.id].slice(0, 30).map(file => <li key={file.relativePath}>{file.relativePath}（{Math.max(1, Math.round(file.size / 1024))} KB）</li>)}{dirFiles[dir.id].length > 30 && <li>… 另有 {dirFiles[dir.id].length - 30} 个文件</li>}</ul>}
      </li>)}</ul>
    </section>}
    <ContactMaterialCleanup key={owner} owner={owner} />
    {!items.length && !dirs.length && <p className="agent-empty">此范围还没有资料。添加项目背景、参考文章或授权本地只读文件夹，之后可按版本回看。</p>}
    <ul className="agent-memories">{items.map(m => <li key={m.id} data-material-id={m.id}><h4>{m.name}</h4><p className="agent-caption">第 {m.version} 版 · {m.source.label} · {m.scope.kind === 'contact' ? '联系人通用' : topics.find(t => m.scope.kind === 'task' && t.id === m.scope.topicId)?.title || '指定任务'}</p>
      <div className="agent-memory-footer"><button type="button" data-material-read onClick={() => setReader(m)}>阅读</button><button type="button" data-material-edit onClick={() => setEdit(m)}>更新</button><button type="button" aria-expanded={Boolean(history[m.id])} disabled={busy} onClick={async () => {
        if (history[m.id]) { setHistory(h => { const next = { ...h }; delete next[m.id]; return next }); return }
        setBusy(true); try { const values = await window.electronAPI.agents.materialHistory(owner, m.id); setHistory(h => ({ ...h, [m.id]: values })) } catch (reason) { setError(String(reason)) } finally { setBusy(false) }
      }}>{history[m.id] ? '收起版本与来源' : '版本与来源'}</button><button type="button" className="agent-danger-subtle" data-material-withdraw disabled={busy} onClick={async () => { setBusy(true); try { await window.electronAPI.agents.withdrawMaterial(owner, m.id, m.version); setRefresh(n => n + 1) } catch (reason) { setError(String(reason)) } finally { setBusy(false) } }}>撤回</button></div>
      {history[m.id]?.map(v => <p key={v.version}><button type="button" onClick={() => setReader(v)}>第 {v.version} 版</button> · {v.source.label} · {new Date(v.createdAt).toLocaleString()}</p>)}
    </li>)}</ul>
    {edit && <ContactMaterialDialog owner={owner} topics={topics} initialTopicId={topicId || undefined} material={edit === 'new' ? undefined : edit} onClose={() => setEdit(null)} onSaved={() => setRefresh(n => n + 1)} />}
    {reader && <ContactMaterialReader key={`${reader.id}:${reader.version}`} owner={owner} reference={reader} topicId={reader.scope.kind === 'task' ? reader.scope.topicId : undefined} onClose={() => setReader(null)} />}
  </div>
}
