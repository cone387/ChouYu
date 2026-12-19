import { useCallback, useEffect, useRef, useState } from 'react'
import type { ReminderView } from '../../../../shared/reminder-followups'

export function useSessionReminders(sessionId: string, active: boolean, hasTrackedReminders: boolean) {
  const [reminderItems, setReminderItems] = useState<ReminderView[]>([])
  const [reminderError, setReminderError] = useState('')
  const refreshRef = useRef<() => void>(() => {})

  const updateReminder = useCallback((item: ReminderView) => {
    setReminderItems(previous => previous.map(old => old.id === item.id && old.revision <= item.revision ? item : old))
  }, [])

  const refreshReminders = useCallback(() => {
    refreshRef.current()
  }, [])

  useEffect(() => {
    setReminderItems([])
    setReminderError('')
    if (!active || !sessionId || !hasTrackedReminders) return
    let disposed = false, revision = 0, timeout: ReturnType<typeof setTimeout> | undefined
    const refresh = () => {
      const request = ++revision
      void window.electronAPI.reminders.items(sessionId).then(items => {
        if (!disposed && request === revision) {
          setReminderItems(previous => items.map(item => {
            const newer = previous.find(old => old.id === item.id && old.revision > item.revision)
            return newer ?? item
          }))
          setReminderError('')
        }
      }).catch(error => {
        if (!disposed && request === revision) {
          setReminderError(error instanceof Error ? error.message : '提醒状态读取失败，请重试。')
        }
      })
    }
    refreshRef.current = refresh
    const schedule = () => { if (timeout) clearTimeout(timeout); timeout = setTimeout(refresh, 100) }
    refresh()
    const off = window.electronAPI.onSessionsChanged(schedule)
    const offRead = window.electronAPI.onAssistantUnread(schedule)
    const poll = setInterval(schedule, 15000)
    return () => {
      disposed = true
      off()
      offRead()
      clearInterval(poll)
      if (timeout) clearTimeout(timeout)
    }
  }, [active, sessionId, hasTrackedReminders])

  return { reminderItems, reminderError, updateReminder, refreshReminders }
}
