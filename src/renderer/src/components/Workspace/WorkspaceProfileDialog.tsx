import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import brandMark from '../../assets/avatars/fish.png'
import type { AppConfig } from '../../shared/types'
import type { MemoryRecord } from '../../../../shared/memory'
import type { WorkspacePage } from '../../core/workspace-state'

interface WorkspaceProfileDialogProps {
  open: boolean
  status: string
  onClose: () => void
  onNavigate: (page: WorkspacePage) => void
}

const THEME_LABELS: Record<AppConfig['theme'], string> = {
  system: '跟随系统',
  light: '浅色',
  dark: '深色'
}

const PALETTE_LABELS: Record<AppConfig['palette'], string> = {
  neutral: '品牌蓝青（默认）',
  purple: '紫色',
  pink: '粉色',
  blue: '蓝色',
  green: '绿色',
  orange: '橙色'
}

function summarizeIdentity(record: MemoryRecord | null): string {
  const raw = record?.content?.trim() ?? ''
  if (!raw) return ''
  return raw.replace(/^(用户姓名|姓名|称呼|用户|我是)[:：\s]*/u, '').trim() || raw
}

export default function WorkspaceProfileDialog({ open, status, onClose, onNavigate }: WorkspaceProfileDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  const [zoomed, setZoomed] = useState(false)
  const [loading, setLoading] = useState(false)
  const [identity, setIdentity] = useState<MemoryRecord | null>(null)
  const [config, setConfig] = useState<Pick<AppConfig, 'theme' | 'palette' | 'model' | 'provider'> | null>(null)
  const [version, setVersion] = useState('')

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      if (!dialog.open) dialog.showModal()
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    if (!open) {
      setZoomed(false)
      return
    }
    let disposed = false
    setLoading(true)
    const api = window.electronAPI
    Promise.all([
      api?.memory?.identity?.().catch(() => null) ?? Promise.resolve(null),
      api?.db?.getConfig?.().catch(() => null) ?? Promise.resolve(null),
      api?.getAppVersion?.().catch(() => '') ?? Promise.resolve('')
    ]).then(([nextIdentity, nextConfig, nextVersion]) => {
      if (disposed) return
      setIdentity(nextIdentity)
      setConfig(nextConfig ? {
        theme: nextConfig.theme,
        palette: nextConfig.palette,
        model: nextConfig.model,
        provider: nextConfig.provider
      } : null)
      setVersion(typeof nextVersion === 'string' ? nextVersion : '')
      setLoading(false)
    })
    return () => { disposed = true }
  }, [open])

  if (!open) return null

  const identityTitle = summarizeIdentity(identity) || '本机用户'
  const themeText = config
    ? `${THEME_LABELS[config.theme] ?? config.theme} · ${PALETTE_LABELS[config.palette] ?? config.palette}`
    : '跟随系统 · 品牌蓝青（默认）'
  const modelText = config?.model?.trim() || '未配置模型'

  return createPortal(
    <dialog
      ref={dialogRef}
      className="workspace-profile-dialog"
      aria-label="本机用户信息"
      data-interactive
      data-interactive-bounds
      onClick={event => {
        if (event.target === dialogRef.current) onClose()
      }}
      onCancel={event => {
        event.preventDefault()
        if (zoomed) setZoomed(false)
        else onClose()
      }}
    >
      <header className="workspace-profile-header">
        <strong>本机用户信息</strong>
        <button type="button" className="workspace-profile-close" aria-label="关闭本机用户信息" onClick={onClose}>×</button>
      </header>

      <div className="workspace-profile-hero">
        <button
          type="button"
          className="workspace-profile-avatar-btn"
          aria-label="放大查看品牌图标"
          title="点击放大查看"
          onClick={() => setZoomed(true)}
        >
          <img className="workspace-profile-avatar" src={brandMark} alt="ChouYu 图标" width="72" height="72" draggable={false} />
          <span className="workspace-profile-zoom-hint" aria-hidden="true">放大</span>
        </button>
        <div className="workspace-profile-title-group">
          <h2 className="workspace-profile-name">{identityTitle}</h2>
          <div className="workspace-profile-badges">
            <span className="workspace-profile-status">{status}</span>
            {version && <span className="workspace-profile-version">ChouYu v{version}</span>}
          </div>
        </div>
      </div>

      <dl className="workspace-profile-meta">
        <div className="workspace-profile-meta-row">
          <dt>身份档案</dt>
          <dd>{loading ? '读取中…' : (identity?.content?.trim() || '暂未设置，可在记忆中心完善')}</dd>
        </div>
        <div className="workspace-profile-meta-row">
          <dt>当前模型</dt>
          <dd>{loading ? '读取中…' : modelText}</dd>
        </div>
        <div className="workspace-profile-meta-row">
          <dt>外观配色</dt>
          <dd>{loading ? '读取中…' : themeText}</dd>
        </div>
      </dl>

      <footer className="workspace-profile-actions">
        <button type="button" className="app-button" onClick={() => { onClose(); onNavigate('memory') }}>管理身份档案</button>
        <button type="button" className="app-button app-button-primary" onClick={() => { onClose(); onNavigate('settings') }}>外观与设置</button>
      </footer>

      {zoomed && (
        <div
          className="workspace-profile-lightbox"
          role="dialog"
          aria-label="图片放大预览"
          onClick={() => setZoomed(false)}
        >
          <div className="workspace-profile-lightbox-card" onClick={event => event.stopPropagation()}>
            <img className="workspace-profile-lightbox-img" src={brandMark} alt="ChouYu 图标大图" width="280" height="280" draggable={false} />
            <button type="button" className="app-button workspace-profile-lightbox-close" onClick={() => setZoomed(false)}>关闭预览</button>
          </div>
        </div>
      )}
    </dialog>,
    document.body
  )
}
