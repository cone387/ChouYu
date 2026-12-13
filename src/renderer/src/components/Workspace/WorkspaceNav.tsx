import { useEffect, useState, type KeyboardEvent } from 'react'
import { matchesTaskSchedule } from '../../../../shared/tasks'
import './Workspace.css'

import type { WorkspacePage } from '../../core/workspace-state'
export type { WorkspacePage } from '../../core/workspace-state'

const pages: { id: WorkspacePage; label: string; path: string }[] = [
  { id: 'chat', label: '会话', path: 'M4 4h16v12H9l-5 4V4zM8 8h8M8 12h5' },
  { id: 'dashboard', label: '看板', path: 'M3 3h7v8H3zM14 3h7v5h-7zM3 15h7v6H3zM14 12h7v9h-7z' },
  { id: 'contacts', label: '通讯录', path: 'M16 20v-2a4 4 0 0 0-4-4H6a4 4 0 0 0-4 4v2M9 10a4 4 0 1 0 0-8 4 4 0 0 0 0 8M22 20v-2a4 4 0 0 0-3-3.87M16 3.13a4 4 0 0 1 0 7.75' },
  { id: 'tasks', label: '任务', path: 'M9 4h6l1 2h4v15H4V6h4l1-2zM8 12l2 2 5-5' },
  { id: 'journal', label: '活动', path: 'M12 3a9 9 0 1 1-9 9 9 9 0 0 1 9-9zM12 7v5l3 2' },
  { id: 'memory', label: '记忆', path: 'M12 5c-3-2-6-2-9-1v15c3-1 6-1 9 1 3-2 6-2 9-1V4c-3-1-6-1-9 1zM12 5v15M6 8h3M6 12h3M15 8h3M15 12h3' },
  { id: 'settings', label: '设置', path: 'M10 2h4l.6 2.2 1.4.6 2-1.1 2.3 2.3-1.1 2 .6 1.4L22 10v4l-2.2.6-.6 1.4 1.1 2-2.3 2.3-2-1.1-1.4.6L14 22h-4l-.6-2.2-1.4-.6-2 1.1L3.7 18l1.1-2-.6-1.4L2 14v-4l2.2-.6.6-1.4-1.1-2L6 3.7l2 1.1 1.4-.6L10 2zM15.5 12a3.5 3.5 0 1 1-7 0 3.5 3.5 0 0 1 7 0z' }
]

export default function WorkspaceNav({ activePage, onNavigate, status, unreadCount = 0 }: { activePage: WorkspacePage; onNavigate: (page: WorkspacePage) => void; status: string; unreadCount?: number }) {
  const [todayTaskCount, setTodayTaskCount] = useState(0)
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
    <div className="workspace-brand" title={`ChouYu · ${status}`} aria-label={`ChouYu · ${status}`} role="status">
      <svg width="34" height="34" viewBox="0 0 80 80" aria-hidden="true">
        <circle cx="40" cy="44" r="28" fill="var(--accent)" />
        <ellipse cx="30" cy="38" rx="4.2" ry="5.2" fill="#ffffff" stroke="var(--on-accent)" strokeWidth="0.8" strokeOpacity="0.25" />
        <ellipse cx="50" cy="38" rx="4.2" ry="5.2" fill="#ffffff" stroke="var(--on-accent)" strokeWidth="0.8" strokeOpacity="0.25" />
        <circle cx="30" cy="39" r="2.4" fill="#1f1f1f" />
        <circle cx="50" cy="39" r="2.4" fill="#1f1f1f" />
        <path d="M 32 52 Q 40 58 48 52" stroke="var(--on-accent)" fill="none" strokeWidth="2.4" strokeLinecap="round" />
      </svg>
    </div>
    {pages.map(page => <button key={page.id} type="button" className={`workspace-nav-item${page.id === 'settings' ? ' workspace-nav-bottom' : ''}`}
      data-workspace-nav={page.id} aria-label={page.id === 'chat' && unreadCount > 0 ? `${page.label}，${unreadCount} 条未读消息` : page.label} title={page.id === 'chat' && unreadCount > 0 ? `${page.label} · ${unreadCount} 条未读消息` : page.label}
      aria-current={activePage === page.id ? 'page' : undefined} onClick={() => onNavigate(page.id)}>
      <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={page.path}/></svg>
      <span className="workspace-nav-label" aria-hidden="true">{page.label}</span>
      {page.id === 'chat' && unreadCount > 0 && <span className="workspace-nav-badge" aria-hidden="true">{unreadCount > 99 ? '99+' : unreadCount}</span>}
      {page.id === 'tasks' && todayTaskCount > 0 && <span className="workspace-nav-badge workspace-nav-badge-neutral" aria-label={`${todayTaskCount} 个今天待办任务`}>{todayTaskCount > 99 ? '99+' : todayTaskCount}</span>}
    </button>)}
  </nav>
}
