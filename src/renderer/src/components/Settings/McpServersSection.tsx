import { useEffect, useId, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { McpServerDraft, McpServerState, McpTransport } from '../../../../shared/mcp'

function parseKeyValueLines(raw: string): Record<string, string> | undefined {
  const result: Record<string, string> = {}
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()
    if (!trimmed) continue
    const idx = trimmed.indexOf('=')
    if (idx <= 0) throw new Error(`无效键值对「${trimmed}」，请使用 KEY=VALUE 格式。`)
    result[trimmed.slice(0, idx).trim()] = trimmed.slice(idx + 1).trim()
  }
  return Object.keys(result).length ? result : undefined
}

function formatKeyValueLines(map?: Record<string, string>): string {
  if (!map) return ''
  return Object.entries(map).map(([k, v]) => `${k}=${v}`).join('\n')
}

function McpServerDialog({ initial, onClose, onSaved }: {
  initial?: McpServerState
  onClose: () => void
  onSaved: (states: McpServerState[]) => void
}) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const titleId = useId()
  const [name, setName] = useState(initial?.config.name ?? '')
  const [transport, setTransport] = useState<McpTransport>(initial?.config.transport ?? 'stdio')
  const [command, setCommand] = useState(initial?.config.command ?? '')
  const [argsText, setArgsText] = useState((initial?.config.args ?? []).join('\n'))
  const [envText, setEnvText] = useState(formatKeyValueLines(initial?.config.env))
  const [url, setUrl] = useState(initial?.config.url ?? '')
  const [headersText, setHeadersText] = useState(formatKeyValueLines(initial?.config.headers))
  const [enabled, setEnabled] = useState(initial?.config.enabled ?? true)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  useEffect(() => {
    const el = dialogRef.current
    el?.showModal()
    return () => { el?.close() }
  }, [])

  const submit = async () => {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const draft: McpServerDraft = {
        ...(initial?.config.id ? { id: initial.config.id } : {}),
        name: name.trim(),
        transport,
        enabled,
        ...(transport === 'stdio'
          ? {
              command: command.trim(),
              args: argsText.split(/\r?\n/).map(item => item.trim()).filter(Boolean),
              env: parseKeyValueLines(envText)
            }
          : {
              url: url.trim(),
              headers: parseKeyValueLines(headersText)
            })
      }
      const next = await window.electronAPI.mcp.save(draft)
      onSaved(next)
      onClose()
    } catch (reason) {
      setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(reason))
    } finally {
      setBusy(false)
    }
  }

  return createPortal(
    <dialog
      ref={dialogRef}
      className="mcp-server-dialog"
      data-mcp-dialog
      aria-labelledby={titleId}
      onKeyDown={e => { if (e.key === 'Escape') e.stopPropagation() }}
      onCancel={e => { e.preventDefault(); e.stopPropagation(); if (!busy) onClose() }}
    >
      <form className="mcp-dialog-form" onSubmit={e => { e.preventDefault(); void submit() }} aria-busy={busy}>
        <h3 id={titleId}>{initial ? '编辑 MCP 服务器' : '添加 MCP 服务器'}</h3>
        <label className="mcp-field">
          <span>名称</span>
          <input type="text" required maxLength={80} disabled={busy} value={name} onChange={e => setName(e.target.value)} placeholder="例如：本地文件系统 / GitHub" />
        </label>
        <label className="mcp-field">
          <span>传输协议</span>
          <select disabled={busy} value={transport} onChange={e => setTransport(e.target.value as McpTransport)}>
            <option value="stdio">本地进程（stdio）</option>
            <option value="http">远程服务（HTTP JSON-RPC）</option>
          </select>
        </label>
        {transport === 'stdio' ? (
          <>
            <label className="mcp-field">
              <span>启动命令</span>
              <input type="text" required maxLength={300} disabled={busy} value={command} onChange={e => setCommand(e.target.value)} placeholder="例如：npx 或 node" />
            </label>
            <label className="mcp-field">
              <span>启动参数（每行一个，可选）</span>
              <textarea rows={3} disabled={busy} value={argsText} onChange={e => setArgsText(e.target.value)} placeholder={'-y\n@modelcontextprotocol/server-filesystem\nD:\\docs'} />
            </label>
            <label className="mcp-field">
              <span>环境变量（每行 KEY=VALUE，可选；已保存密钥留 •••••••• 表示不变）</span>
              <textarea rows={2} disabled={busy} value={envText} onChange={e => setEnvText(e.target.value)} placeholder="API_KEY=..." />
            </label>
          </>
        ) : (
          <>
            <label className="mcp-field">
              <span>服务地址（http:// 或 https://）</span>
              <input type="url" required maxLength={2000} disabled={busy} value={url} onChange={e => setUrl(e.target.value)} placeholder="https://example.com/mcp" />
            </label>
            <label className="mcp-field">
              <span>请求头（每行 KEY=VALUE，可选；已保存密钥留 •••••••• 表示不变）</span>
              <textarea rows={2} disabled={busy} value={headersText} onChange={e => setHeadersText(e.target.value)} placeholder="Authorization=Bearer ..." />
            </label>
          </>
        )}
        <label className="mcp-checkbox">
          <input type="checkbox" disabled={busy} checked={enabled} onChange={e => setEnabled(e.target.checked)} />
          <span>保存后启用（各联系人仍需在其工作设置中单独勾选授权）</span>
        </label>
        {error && <p className="tool-settings-error" role="alert">{error}</p>}
        <footer className="mcp-dialog-actions">
          <button type="button" disabled={busy} onClick={onClose}>取消</button>
          <button type="submit" className="primary" disabled={busy}>{busy ? '保存中…' : '保存'}</button>
        </footer>
      </form>
    </dialog>,
    document.body
  )
}

export default function McpServersSection({ active = true }: { active?: boolean }) {
  const [servers, setServers] = useState<McpServerState[]>([])
  const [loading, setLoading] = useState(true)
  const [busyId, setBusyId] = useState('')
  const [error, setError] = useState('')
  const [editing, setEditing] = useState<McpServerState | 'new' | null>(null)

  useEffect(() => {
    if (!active || !window.electronAPI?.mcp) { setLoading(false); return }
    let mounted = true
    window.electronAPI.mcp.list()
      .then(items => { if (mounted) { setServers(items); setError('') } })
      .catch(reason => { if (mounted) setError(reason instanceof Error ? reason.message : 'MCP 服务器加载失败。') })
      .finally(() => { if (mounted) setLoading(false) })
    return () => { mounted = false }
  }, [active])

  if (!window.electronAPI?.mcp) return null

  const testServer = async (id: string) => {
    setBusyId(id)
    setError('')
    try {
      const updated = await window.electronAPI.mcp.test(id)
      setServers(prev => prev.map(item => item.config.id === id ? updated : item))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message.replace(/^Error invoking remote method '[^']+': (?:Error: )?/, '') : String(reason))
      try { setServers(await window.electronAPI.mcp.list()) } catch { /* ignore */ }
    } finally {
      setBusyId('')
    }
  }

  const removeServer = async (id: string) => {
    setBusyId(id)
    setError('')
    try {
      setServers(await window.electronAPI.mcp.remove(id))
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusyId('')
    }
  }

  const toggleEnabled = async (item: McpServerState, enabled: boolean) => {
    setBusyId(item.config.id)
    setError('')
    try {
      const next = await window.electronAPI.mcp.save({
        ...item.config,
        enabled
      })
      setServers(next)
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : String(reason))
    } finally {
      setBusyId('')
    }
  }

  return (
    <section id="settings-tools-mcp" className="tool-settings-group mcp-settings-section" data-mcp-settings>
      <div className="mcp-section-header">
        <div>
          <h3>MCP 工具服务器<span>{servers.length}</span></h3>
          <p className="mcp-section-hint">配置标准化 MCP（Model Context Protocol）服务后，可在各联系人的「工作设置 → 资料与协作权限」中按需单独授权。</p>
        </div>
        <button type="button" data-mcp-add onClick={() => setEditing('new')}>添加服务器</button>
      </div>

      {error && <div className="tool-settings-error" role="alert">{error}</div>}
      {loading && <div className="tool-settings-empty" role="status">正在加载 MCP 服务器…</div>}
      {!loading && servers.length === 0 && (
        <div className="mcp-empty-card">尚未配置 MCP 服务器。支持本地 stdio 进程和远程 HTTP JSON-RPC 服务。</div>
      )}
      {!loading && servers.length > 0 && (
        <div className="tool-settings-list">
          {servers.map(item => (
            <article key={item.config.id} className={`tool-catalog-card${item.config.enabled ? '' : ' disabled'}`} data-mcp-card={item.config.id}>
              <div className="tool-catalog-copy">
                <div className="tool-catalog-title">
                  <strong>{item.config.name}</strong>
                  <span className={`tool-risk-pill ${item.status === 'connected' ? 'risk-safe' : item.status === 'error' ? 'risk-write' : 'risk-read'}`}>
                    {item.status === 'connected' ? `已连接 · ${item.tools.length} 工具` : item.status === 'error' ? '连接失败' : item.status === 'connecting' ? '连接中…' : '未连接'}
                  </span>
                </div>
                <p>{item.config.transport === 'stdio' ? `${item.config.command} ${(item.config.args ?? []).join(' ')}`.trim() : item.config.url}</p>
                {item.error && <p className="mcp-card-error" role="alert">{item.error}</p>}
                <div className="tool-catalog-meta">
                  <code>{item.config.id}</code>
                  <span>{item.config.transport.toUpperCase()}</span>
                  <button type="button" disabled={busyId === item.config.id} onClick={() => void testServer(item.config.id)}>测试连接</button>
                  <button type="button" disabled={busyId === item.config.id} onClick={() => setEditing(item)}>编辑</button>
                  <button type="button" disabled={busyId === item.config.id} onClick={() => void removeServer(item.config.id)}>删除</button>
                </div>
              </div>
              <label className="settings-switch tool-toggle">
                <input
                  type="checkbox"
                  checked={item.config.enabled}
                  disabled={busyId === item.config.id}
                  onChange={e => void toggleEnabled(item, e.target.checked)}
                  aria-label={`${item.config.enabled ? '禁用' : '启用'} ${item.config.name}`}
                />
                <span className="settings-switch-slider" />
              </label>
            </article>
          ))}
        </div>
      )}
      {editing && (
        <McpServerDialog
          initial={editing === 'new' ? undefined : editing}
          onClose={() => setEditing(null)}
          onSaved={next => setServers(next)}
        />
      )}
    </section>
  )
}
