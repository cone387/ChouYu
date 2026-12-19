import { useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import type { ReminderAction, ReminderView } from '../../../../shared/reminder-followups'
import type { Message } from '../../shared/types'
import FollowupActions from './FollowupActions'
import { resolveReminderPresentation } from './ReminderActions'
import { foldRepeatedReminders, formatOccurrenceTime, reminderOccurrenceTime, type ReminderGroup } from './reminderGroups'

export { foldRepeatedReminders, type ReminderGroup }

interface PendingRemindersButtonProps {
  sessionId: string
  items: ReminderView[]
  messages: Message[]
  error?: string
  active: boolean
  onUpdated: (item: ReminderView) => void
  onRetry: () => void
}

function resolveGroupBatchAction(acknowledgement: ReminderView['acknowledgement']): { action: ReminderAction; label: string } | null {
  if (acknowledgement === 'task') return { action: 'complete', label: '完成全部' }
  if (acknowledgement === 'received' || acknowledgement === 'done') return { action: 'acknowledge', label: '处理全部' }
  return null
}

/**
 * Compact header entry & single-item dialog listing all pending reminders in
 * the active conversation so accumulated items can be located and handled
 * without scrolling through repeated chat followups.
 */
export default function PendingRemindersButton({
  sessionId,
  items,
  messages,
  error,
  active,
  onUpdated,
  onRetry
}: PendingRemindersButtonProps) {
  const [open, setOpen] = useState(false)
  const [shownIds, setShownIds] = useState<string[]>([])
  const [expandedGroups, setExpandedGroups] = useState<Set<string>>(() => new Set())
  const [batchBusyKey, setBatchBusyKey] = useState<string | null>(null)
  const [batchError, setBatchError] = useState<Record<string, string>>({})
  const dialog = useRef<HTMLDialogElement>(null)
  const trigger = useRef<HTMLButtonElement>(null)

  const pendingItems = useMemo(
    () => items
      .filter(item => item.status === 'pending')
      .sort((a, b) => (b.lastRemindedAt ?? b.createdAt) - (a.lastRemindedAt ?? a.createdAt)),
    [items]
  )

  const messageById = useMemo(() => {
    const map = new Map<string, Message>()
    for (const message of messages) map.set(message.id, message)
    return map
  }, [messages])

  useEffect(() => {
    setOpen(false)
    setShownIds([])
    setExpandedGroups(new Set())
    setBatchBusyKey(null)
    setBatchError({})
  }, [sessionId])

  useEffect(() => {
    if (!open) return
    setShownIds(previous => {
      const next = [...previous]
      for (const item of pendingItems) {
        if (!next.includes(item.id)) next.unshift(item.id)
      }
      return next
    })
  }, [open, pendingItems])

  const close = () => {
    dialog.current?.close()
    setOpen(false)
    setExpandedGroups(new Set())
    trigger.current?.focus({ preventScroll: true })
  }

  useEffect(() => {
    if (open && active) dialog.current?.showModal()
    else dialog.current?.close()
  }, [open, active])

  useEffect(() => {
    const onNavigation = () => {
      dialog.current?.close()
      setOpen(false)
      setExpandedGroups(new Set())
    }
    window.addEventListener('chouyu:contact-navigation-opened', onNavigation)
    return () => window.removeEventListener('chouyu:contact-navigation-opened', onNavigation)
  }, [])

  const shownItems = useMemo(() => {
    const byId = new Map(items.map(item => [item.id, item]))
    return shownIds.map(id => byId.get(id)).filter((item): item is ReminderView => Boolean(item))
  }, [items, shownIds])

  const groupedItems = useMemo(() => foldRepeatedReminders(shownItems), [shownItems])

  const toggleGroup = (key: string) => {
    setExpandedGroups(previous => {
      const next = new Set(previous)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  const handleGroupAll = async (group: ReminderGroup) => {
    const batch = resolveGroupBatchAction(group.primary.acknowledgement)
    const targets = group.members.filter(member => member.status === 'pending')
    if (!batch || targets.length === 0 || batchBusyKey !== null) return
    setBatchBusyKey(group.key)
    setBatchError(previous => {
      if (!previous[group.key]) return previous
      const next = { ...previous }
      delete next[group.key]
      return next
    })
    let failedCount = 0
    let lastError = ''
    try {
      for (const member of targets) {
        try {
          const updated = await window.electronAPI.reminders.act(member.id, member.revision, batch.action)
          onUpdated(updated)
        } catch (reason) {
          failedCount += 1
          lastError = reason instanceof Error ? reason.message : '部分提醒处理失败，请重试。'
        }
      }
      if (failedCount > 0) {
        setBatchError(previous => ({
          ...previous,
          [group.key]: failedCount === targets.length ? lastError : `有 ${failedCount} 期未处理成功：${lastError}`
        }))
      }
    } finally {
      setBatchBusyKey(null)
    }
  }

  const pendingCount = pendingItems.length
  if (pendingCount === 0 && !open) return null

  const handleOpen = () => {
    setShownIds(pendingItems.map(item => item.id))
    setExpandedGroups(new Set())
    setOpen(true)
    onRetry()
  }

  return <>
    <button
      type="button"
      ref={trigger}
      className="character-context-reminders"
      aria-haspopup="dialog"
      aria-expanded={open}
      data-pending-reminders={sessionId}
      onClick={handleOpen}
      title={`查看当前会话的 ${pendingCount} 条待处理提醒`}
    >
      <svg width="14" height="14" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
        <path d="M3 11h10l-1-2V6a4 4 0 0 0-8 0v3l-1 2Zm3 2a2 2 0 0 0 4 0" />
      </svg>
      <span>待处理提醒</span>
      <span className="character-context-reminders-count">{pendingCount > 99 ? '99+' : pendingCount}</span>
    </button>
    {active && createPortal(
      <dialog
        ref={dialog}
        className="contact-pending-dialog pending-reminders-dialog"
        data-interactive
        data-interactive-bounds
        aria-label="待处理提醒"
        onKeyDown={event => { if (event.key === 'Escape') event.stopPropagation() }}
        onCancel={event => { event.preventDefault(); event.stopPropagation(); close() }}
      >
        <header>
          <strong>待处理提醒{pendingCount > 0 ? `（${pendingCount}）` : ''}</strong>
          <button type="button" aria-label="关闭待处理提醒" onClick={close}>关闭</button>
        </header>
        {error && (
          <p role="alert" className="pending-reminders-error">
            {error}
            <button type="button" onClick={onRetry}>重新读取</button>
          </p>
        )}
        {!error && groupedItems.length === 0 && (
          <p className="pending-reminders-empty">当前没有待处理提醒。</p>
        )}
        <div className="pending-reminders-list">
          {groupedItems.map(group => {
            const { primary, members, pendingCount: groupPending } = group
            const sourceMessage = messageById.get(primary.messageId)
            const { kind, label } = resolveReminderPresentation(sourceMessage)
            const repeated = members.length > 1
            const expanded = repeated && expandedGroups.has(group.key)
            const badgeCount = groupPending > 0 ? groupPending : members.length
            const groupBatch = resolveGroupBatchAction(primary.acknowledgement)
            return (
              <div key={group.key} className="pending-reminder-group" data-reminder-group-count={members.length}>
                <FollowupActions
                  item={primary}
                  kind={kind}
                  label={label}
                  active={active && open}
                  headerBadge={repeated ? (
                    <button
                      type="button"
                      className="pending-reminder-repeat-count"
                      aria-expanded={expanded}
                      aria-label={`查看 ${members.length} 期同类提醒`}
                      title={`共 ${members.length} 期同类提醒（${groupPending} 期未处理），点击${expanded ? '收起' : '展开明细与一键处理'}`}
                      onClick={() => toggleGroup(group.key)}
                    >
                      ×{badgeCount}
                    </button>
                  ) : undefined}
                  onUpdated={onUpdated}
                />
                {expanded && (
                  <div className="pending-reminder-group-details" role="region" aria-label={`${primary.label} 各期明细`}>
                    {groupPending > 1 && groupBatch && (
                      <div className="pending-reminder-group-toolbar">
                        <span>共 {groupPending} 期未处理</span>
                        <button
                          type="button"
                          className="pending-reminder-group-handle-all"
                          disabled={batchBusyKey !== null}
                          onClick={() => void handleGroupAll(group)}
                        >
                          {batchBusyKey === group.key ? '处理中…' : `${groupBatch.label} ${groupPending} 期`}
                        </button>
                      </div>
                    )}
                    {batchError[group.key] && <p role="alert" className="pending-reminders-error">{batchError[group.key]}</p>}
                    {members.map(member => {
                      const memberMsg = messageById.get(member.messageId)
                      const memberPres = resolveReminderPresentation(memberMsg)
                      return (
                        <div key={member.id} className="pending-reminder-occurrence">
                          <span className="pending-reminder-occurrence-time">{formatOccurrenceTime(reminderOccurrenceTime(member))}</span>
                          <FollowupActions
                            item={member}
                            kind={memberPres.kind}
                            label={memberPres.label}
                            active={active && open}
                            onUpdated={onUpdated}
                          />
                        </div>
                      )
                    })}
                  </div>
                )}
              </div>
            )
          })}
        </div>
      </dialog>,
      document.body
    )}
  </>
}
