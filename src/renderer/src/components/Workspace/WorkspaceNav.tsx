import { useEffect, useId, useRef, useState, type KeyboardEvent } from 'react'
import { matchesTaskSchedule } from '../../../../shared/tasks'
import brandMark from '../../assets/avatars/fish.png'
import WorkspaceProfileDialog from './WorkspaceProfileDialog'
import './Workspace.css'

import type { WorkspacePage } from '../../core/workspace-state'
export type { WorkspacePage } from '../../core/workspace-state'

const pages: { id: WorkspacePage; label: string; outlinePath: string }[] = [
  { id: 'chat', label: '会话', outlinePath: 'M4 4h16v12H9l-5 4V4zM8 8h8M8 12h5' },
  { id: 'dashboard', label: '看板', outlinePath: 'M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z' },
  { id: 'contacts', label: '通讯录', outlinePath: 'M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 20v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75' },
  { id: 'tasks', label: '任务', outlinePath: 'M9 4h6l1 2h4v15H4V6h4l1-2zM8 12l2 2 5-5' },
  { id: 'journal', label: '活动', outlinePath: 'M12 3a9 9 0 1 1-9 9 9 9 0 0 1 9-9zM12 7v5l3 2' },
  { id: 'memory', label: '记忆', outlinePath: 'M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1zM12 5v15M6 8h3M6 12h3M15 8h3M15 12h3' },
  { id: 'settings', label: '设置', outlinePath: 'M10 2h4l.6 2.2 1.4.6 2-1.1 2.3 2.3-1.1 2 .6 1.4L22 10v4l-2.2.6-.6 1.4 1.1 2-2.3 2.3-2-1.1-1.4.6L14 22h-4l-.6-2.2-1.4-.6-2 1.1L3.7 18l1.1-2-.6-1.4L2 14v-4l2.2-.6.6-1.4-1.1-2L6 3.7l2 1.1 1.4-.6L10 2zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z' }
]

function WorkspaceNavIcon({ id, outlinePath, active }: { id: WorkspacePage; outlinePath: string; active: boolean }) {
  const maskId = useId()
  if (!active) {
    return (
      <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" data-icon-state="outline">
        <path d={outlinePath} />
      </svg>
    )
  }

  switch (id) {
    case 'chat':
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-icon-state="filled">
          <defs>
            <mask id={maskId}>
              <rect width="24" height="24" fill="white" />
              <path d="M8 8h8M8 12h5" stroke="black" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" />
            </mask>
          </defs>
          <path d="M4 4h16v12H9l-5 4V4z" fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" mask={`url(#${maskId})`} />
        </svg>
      )
    case 'dashboard':
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" aria-hidden="true" data-icon-state="filled">
          <path d="M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z" />
        </svg>
      )
    case 'contacts':
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-icon-state="filled">
          <defs>
            <mask id={maskId}>
              <rect width="24" height="24" fill="white" />
              <circle cx="9" cy="6" r="5.5" fill="black" />
              <path d="M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2z" fill="black" stroke="black" strokeWidth="3.2" strokeLinejoin="round" />
            </mask>
          </defs>
          <g mask={`url(#${maskId})`}>
            <circle cx="15.2" cy="7" r="3.8" fill="currentColor" />
            <path d="M22 20v-2a4 4 0 0 0-4-4h-3v6z" fill="currentColor" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
          </g>
          <circle cx="9" cy="6" r="4" fill="currentColor" stroke="currentColor" strokeWidth="1.2" />
          <path d="M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2z" fill="currentColor" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" />
        </svg>
      )
    case 'tasks':
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-icon-state="filled">
          <defs>
            <mask id={maskId}>
              <rect width="24" height="24" fill="white" />
              <path d="M8 12l2 2 5-5" stroke="black" strokeWidth="2.1" strokeLinecap="round" strokeLinejoin="round" />
            </mask>
          </defs>
          <path d="M9 4h6l1 2h4v15H4V6h4l1-2z" fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" mask={`url(#${maskId})`} />
        </svg>
      )
    case 'journal':
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-icon-state="filled">
          <defs>
            <mask id={maskId}>
              <rect width="24" height="24" fill="white" />
              <path d="M12 7v5l3 2" stroke="black" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
            </mask>
          </defs>
          <circle cx="12" cy="12" r="9.8" fill="currentColor" mask={`url(#${maskId})`} />
        </svg>
      )
    case 'memory':
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-icon-state="filled">
          <defs>
            <mask id={maskId}>
              <rect width="24" height="24" fill="white" />
              <path d="M12 4.5v16M6 8h3M6 12h3M15 8h3M15 12h3" stroke="black" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" />
            </mask>
          </defs>
          <path d="M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1z" fill="currentColor" stroke="currentColor" strokeWidth="1.6" strokeLinejoin="round" mask={`url(#${maskId})`} />
        </svg>
      )
    case 'settings':
      return (
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true" data-icon-state="filled">
          <defs>
            <mask id={maskId}>
              <rect width="24" height="24" fill="white" />
              <circle cx="12" cy="12" r="3.6" fill="black" />
            </mask>
          </defs>
          <path d="M10 2h4l.6 2.2 1.4.6 2-1.1 2.3 2.3-1.1 2 .6 1.4L22 10v4l-2.2.6-.6 1.4 1.1 2-2.3 2.3-2-1.1-1.4.6L14 22h-4l-.6-2.2-1.4-.6-2 1.1L3.7 18l1.1-2-.6-1.4L2 14v-4l2.2-.6.6-1.4-1.1-2L6 3.7l2 1.1 1.4-.6L10 2z" fill="currentColor" stroke="currentColor" strokeWidth="1.2" strokeLinejoin="round" mask={`url(#${maskId})`} />
        </svg>
      )
  }
}

export default function WorkspaceNav({ activePage, onNavigate, status, unreadCount = 0 }: { activePage: WorkspacePage; onNavigate: (page: WorkspacePage) => void; status: string; unreadCount?: number }) {
  const [todayTaskCount, setTodayTaskCount] = useState(0)
  const [profileOpen, setProfileOpen] = useState(false)
  const brandTriggerRef = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    let disposed = false
    let requestId = 0
    let timer: ReturnType<typeof setTimeout>
    const refresh = () => {
      const request = ++requestId
      const query = window.electronAPI.tasks.todayCount
        ? window.electronAPI.tasks.todayCount()
        : window.electronAPI.tasks.list().then(result => {
          const now = Date.now()
          return result.open.filter(task => matchesTaskSchedule(task, 'today', now)).length
        })
      void query.then(count => {
        if (!disposed && request === requestId) setTodayTaskCount(count)
      }).catch(() => {})
    }
    const refreshDay = () => {
      refresh()
      const tomorrow = new Date()
      tomorrow.setHours(24, 0, 0, 0)
      timer = setTimeout(refreshDay, Math.max(1, tomorrow.getTime() - Date.now()))
    }
    refreshDay()
    const unsubscribeTasks = window.electronAPI.tasks.onChanged(refresh)
    window.addEventListener('chouyu:tasks-changed', refresh)
    window.addEventListener('focus', refresh)
    return () => {
      disposed = true
      unsubscribeTasks()
      clearTimeout(timer)
      window.removeEventListener('chouyu:tasks-changed', refresh)
      window.removeEventListener('focus', refresh)
    }
  }, [])
  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (!['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const buttons = [...event.currentTarget.querySelectorAll<HTMLButtonElement>('button')]
    const index = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
      : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length
    buttons[next]?.focus()
  }

  return <nav className="workspace-nav" aria-label="全局导航" onKeyDown={handleKeyDown}>
    <button
      ref={brandTriggerRef}
      type="button"
      className="workspace-brand"
      title={`ChouYu · ${status}（点击查看本机用户信息）`}
      aria-label={`ChouYu · ${status}，查看本机用户信息`}
      aria-haspopup="dialog"
      aria-expanded={profileOpen}
      onClick={() => setProfileOpen(true)}
    >
      <img className="workspace-brand-mark" src={brandMark} alt="" width="34" height="34" draggable={false} aria-hidden="true" />
    </button>
    {pages.map(page => <button key={page.id} type="button" className={`workspace-nav-item${page.id === 'settings' ? ' workspace-nav-bottom' : ''}`}
      data-workspace-nav={page.id} aria-label={page.id === 'chat' && unreadCount > 0 ? `${page.label}，${unreadCount} 条未读消息` : page.label} title={page.id === 'chat' && unreadCount > 0 ? `${page.label} · ${unreadCount} 条未读消息` : page.label}
      aria-current={activePage === page.id ? 'page' : undefined} onClick={() => onNavigate(page.id)}>
      <WorkspaceNavIcon id={page.id} outlinePath={page.outlinePath} active={activePage === page.id} />
      {page.id === 'chat' && unreadCount > 0 && <span className="workspace-nav-badge" aria-hidden="true">{unreadCount > 99 ? '99+' : unreadCount}</span>}
      {page.id === 'tasks' && todayTaskCount > 0 && <span className="workspace-nav-badge workspace-nav-badge-neutral" aria-label={`${todayTaskCount} 个今天待办任务`}>{todayTaskCount > 99 ? '99+' : todayTaskCount}</span>}
    </button>)}
    <WorkspaceProfileDialog
      open={profileOpen}
      status={status}
      onClose={() => {
        setProfileOpen(false)
        brandTriggerRef.current?.focus({ preventScroll: true })
      }}
      onNavigate={onNavigate}
    />
  </nav>
}
