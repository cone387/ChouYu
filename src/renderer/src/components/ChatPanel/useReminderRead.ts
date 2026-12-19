import { useEffect, type RefObject } from 'react'

export interface ReplyViewport {
  sessionId: string
  isVisible: () => boolean
}

function isAreaFocused(area: HTMLElement | null, active: boolean): boolean {
  if (!active || !area) return false
  const document = area.ownerDocument
  return document.hasFocus() && document.visibilityState === 'visible'
    && !document.querySelector('[aria-modal="true"]') && area.clientHeight > 0
}

export function isLatestMessageVisible(area: HTMLElement | null, last: HTMLElement | null, active: boolean): boolean {
  if (!isAreaFocused(area, active) || !last) return false
  const a = area!.getBoundingClientRect(), b = last.getBoundingClientRect()
  return b.top >= a.top && b.bottom <= a.bottom + 1
}

/**
 * Returns the latest unread message ID currently visible inside the scroll
 * viewport. Messages scrolled above or below the viewport are never marked
 * read automatically.
 */
export function findLastVisibleUnreadMessageId(
  area: HTMLElement | null,
  unreadIds: ReadonlySet<string>,
  active: boolean
): string | null {
  if (!isAreaFocused(area, active) || unreadIds.size === 0) return null
  const areaRect = area!.getBoundingClientRect()
  const nodes = area!.querySelectorAll<HTMLElement>('[data-message-id]')
  let lastVisibleId: string | null = null
  for (const node of nodes) {
    const id = node.dataset.messageId
    if (!id || !unreadIds.has(id)) continue
    const rect = node.getBoundingClientRect()
    const visibleHeight = Math.min(rect.bottom, areaRect.bottom) - Math.max(rect.top, areaRect.top)
    const threshold = Math.min(24, Math.max(1, rect.height * 0.5))
    if (visibleHeight >= threshold) lastVisibleId = id
  }
  return lastVisibleId
}

/** Only acknowledge unread messages that are actually visible in the focused viewport. */
export function useReminderRead(
  container: RefObject<HTMLElement>,
  unreadIds: ReadonlySet<string>,
  active: boolean,
  onRead?: (messageId: string) => void
): void {
  useEffect(() => {
    const area = container.current
    if (!active || !area || !onRead || unreadIds.size === 0) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const check = () => {
      if (timer) clearTimeout(timer)
      timer = undefined
      if (findLastVisibleUnreadMessageId(area, unreadIds, active)) {
        timer = setTimeout(() => {
          const targetId = findLastVisibleUnreadMessageId(area, unreadIds, active)
          if (targetId) onRead(targetId)
        }, 600)
      }
    }
    const resizeObserver = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(check) : undefined
    resizeObserver?.observe(area)
    window.addEventListener('focus', check)
    window.addEventListener('blur', check)
    document.addEventListener('visibilitychange', check)
    area.addEventListener('scroll', check, { passive: true })
    check()
    return () => {
      if (timer) clearTimeout(timer)
      resizeObserver?.disconnect()
      window.removeEventListener('focus', check)
      window.removeEventListener('blur', check)
      document.removeEventListener('visibilitychange', check)
      area.removeEventListener('scroll', check)
    }
  }, [container, unreadIds, active, onRead])
}
