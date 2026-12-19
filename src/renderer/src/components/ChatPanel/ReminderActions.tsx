import { useState, type ReactNode } from 'react'
import type { Message } from '../../shared/types'
import { reminderKey, type AssistantSnooze } from '../../../../shared/reminders'
import { openTaskWorkspace } from '../Tasks/taskNavigation'
import FollowupActions, { type NotificationCardKind } from './FollowupActions'
import { reminderRepeatGroupKey, type ReminderView } from '../../../../shared/reminder-followups'
import { formatOccurrenceTime, reminderOccurrenceTime } from './reminderGroups'
export function resolveReminderPresentation(message?: Message): { kind: NotificationCardKind; label: string } {
  const kind: NotificationCardKind = message?.communication?.intent === 'delivery' ? 'delivery'
    : message?.assistantKind === 'rest' ? 'rest'
      : message?.assistantKind === 'greeting' ? 'greeting'
        : message?.assistantKind === 'return' ? 'return' : 'notification'
  const label = kind === 'delivery' ? '成果通知' : kind === 'rest' ? '休息提醒'
    : kind === 'greeting' ? '日常问候' : kind === 'return' ? '回来提醒' : '通知提醒'
  return { kind, label }
}
export function TrackedReminderActions({ message, allMessages, items, error, active = true, children, onUpdated, onRetry }: { message: Message; allMessages?: Message[]; items: ReminderView[]; error?: string; active?: boolean; children?: ReactNode; onUpdated(item: ReminderView): void; onRetry?: () => void }) {
  const [expandedId, setExpandedId] = useState<string | null>(null)
  if (!message.reminderIds?.length) return <>{children}</>
  const multiple = message.reminderIds.length > 1
  const isFollowup = Boolean(message.reminderFollowup)
  return <>{multiple && !isFollowup && children}{message.reminderIds.map(id => {
    const item = items.find(item => item.id === id)
    if (!item) {
      return <div key={id} className="reminder-actions notification-card notification-card-loading">
        {!multiple && children}
        <div className="notification-card-loading-row">
          <span role={error ? 'alert' : 'status'}>{error || '正在读取提醒状态…'}</span>
          {error && onRetry && <button type="button" onClick={onRetry}>重试</button>}
        </div>
      </div>
    }
    const sourceMessage = isFollowup ? allMessages?.find(candidate => candidate.id === item.messageId) : undefined
    const { kind, label } = resolveReminderPresentation(sourceMessage ?? message)
    const groupKey = reminderRepeatGroupKey(item)
    const pendingSiblings = item.status === 'pending'
      ? items
        .filter(other => other.status === 'pending' && reminderRepeatGroupKey(other) === groupKey)
        .sort((a, b) => reminderOccurrenceTime(b) - reminderOccurrenceTime(a) || b.createdAt - a.createdAt)
      : []
    const repeated = pendingSiblings.length > 1
    const expanded = repeated && expandedId === id
    return <div key={id} className={repeated ? 'pending-reminder-group' : undefined}>
      <FollowupActions
        item={{ ...item, read: message.reminderReadIds?.includes(id) ?? false }}
        kind={kind}
        label={label}
        followup={isFollowup}
        sourceMessage={sourceMessage}
        active={active}
        headerBadge={repeated ? (
          <button
            type="button"
            className="pending-reminder-repeat-count"
            aria-expanded={expanded}
            aria-label={`查看 ${pendingSiblings.length} 期同类提醒`}
            title={`当前共有 ${pendingSiblings.length} 期同类待处理提醒，点击${expanded ? '收起' : '展开'}明细`}
            onClick={() => setExpandedId(previous => previous === id ? null : id)}
          >
            ×{pendingSiblings.length}
          </button>
        ) : undefined}
        onUpdated={onUpdated}
      >
        {!isFollowup && !multiple ? message.taskReminder && !message.content.includes('\n')
          ? <h3 className="reminder-followup-title">{message.content.replace(/^任务提醒：/, '')}</h3> : children : undefined}
      </FollowupActions>
      {expanded && (
        <div className="pending-reminder-group-details" role="region" aria-label={`${item.label} 同类待处理明细`}>
          {pendingSiblings.map(sibling => (
            <div key={sibling.id} className="pending-reminder-occurrence">
              <span className="pending-reminder-occurrence-time">{formatOccurrenceTime(reminderOccurrenceTime(sibling))}</span>
              <FollowupActions item={sibling} kind={kind} label={label} active={active} onUpdated={onUpdated} />
            </div>
          ))}
        </div>
      )}
    </div>
  })}</>
}
export default function ReminderActions({ sessionId, message, pending, canPostpone }: { sessionId: string; message: Message; pending: AssistantSnooze[]; canPostpone: boolean }) {
  const [minutes, setMinutes] = useState(10)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const key = reminderKey(sessionId, message), scheduled = pending.find(item => item.key === key)
  const act = async (cancel: boolean) => {
    setBusy(true); setError('')
    try {
      if (cancel) await window.electronAPI.reminders.cancel(key)
      else await window.electronAPI.reminders.schedule(sessionId, message.id, minutes)
    } catch (e) { setError(e instanceof Error ? e.message : '提醒保存失败，请重试。') }
    finally { setBusy(false) }
  }
  return <div className="reminder-actions" role="group" aria-label="提醒操作">
    {(message.taskReminder || message.assistantKind === 'task-backlog') && <button type="button" onClick={() => openTaskWorkspace({ taskId: message.taskReminder?.taskId })}>查看任务</button>}
    {canPostpone && <><select aria-label="稍后提醒间隔" value={minutes} disabled={busy} onChange={e => setMinutes(Number(e.target.value))}>
      <option value={10}>10 分钟后</option><option value={30}>30 分钟后</option><option value={60}>1 小时后</option>
    </select><button type="button" disabled={busy} onClick={() => void act(false)}>{scheduled ? '调整提醒' : '稍后提醒'}</button></>}
    {scheduled && <><span role="status">已安排 {new Date(scheduled.dueAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 提醒</span><button type="button" disabled={busy} onClick={() => void act(true)}>取消提醒</button></>}
    {error && <span role="alert">{error}</span>}
  </div>
}
