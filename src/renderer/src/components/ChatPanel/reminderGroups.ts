import { reminderRepeatGroupKey, type ReminderView } from '../../../../shared/reminder-followups'

export interface ReminderGroup {
  key: string
  primary: ReminderView
  members: ReminderView[]
  pendingCount: number
}

export function reminderOccurrenceTime(item: ReminderView): number {
  if (item.source.kind === 'todo' && Number.isFinite(item.source.ref.reminderAt)) return item.source.ref.reminderAt
  return item.createdAt
}

export function formatOccurrenceTime(ts: number): string {
  const target = new Date(ts), now = new Date()
  const sameYear = target.getFullYear() === now.getFullYear()
  return target.toLocaleString('zh-CN', {
    ...(sameYear ? {} : { year: 'numeric' }),
    month: 'numeric',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit'
  })
}

/**
 * Folds repeated pending reminders (such as multiple scheduled occurrences of
 * the same recurring task or identical routine reminders) into one card with
 * an expandable `×N` badge, mirroring the Tasks module's overdue folding.
 */
export function foldRepeatedReminders(items: ReminderView[]): ReminderGroup[] {
  const groups = new Map<string, ReminderView[]>()
  for (const item of items) {
    const key = reminderRepeatGroupKey(item)
    const bucket = groups.get(key)
    if (bucket) bucket.push(item)
    else groups.set(key, [item])
  }
  return Array.from(groups, ([key, members]) => {
    const ordered = [...members].sort((a, b) => reminderOccurrenceTime(b) - reminderOccurrenceTime(a) || b.createdAt - a.createdAt)
    const primary = ordered.find(item => item.status === 'pending') ?? ordered[0]
    const pendingCount = ordered.filter(item => item.status === 'pending').length
    return { key, primary, members: ordered, pendingCount }
  })
}
