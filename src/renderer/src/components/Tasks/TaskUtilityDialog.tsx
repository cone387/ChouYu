import { useEffect, useRef, type MouseEvent, type ReactNode } from 'react'

const isOutsideDialog = (event: MouseEvent<HTMLDialogElement>) => {
  const rect = event.currentTarget.getBoundingClientRect()
  return event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom
}

export default function TaskUtilityDialog({ title, busy = false, onClose, children }: { title: string; busy?: boolean; onClose: () => void; children: ReactNode }) {
  const ref = useRef<HTMLDialogElement>(null)
  const backdropDown = useRef(false)
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null
    ref.current?.showModal()
    return () => { if (previous?.isConnected) previous.focus() }
  }, [])
  return <dialog ref={ref} className="tasks-dialog tasks-utility-dialog" data-interactive aria-label={title}
    onCancel={event => { event.preventDefault(); if (!busy) onClose() }}
    onMouseDown={event => { backdropDown.current = event.target === event.currentTarget && isOutsideDialog(event) }}
    onClick={event => {
      if (backdropDown.current && event.target === event.currentTarget && isOutsideDialog(event) && !busy) onClose()
      backdropDown.current = false
    }}>
    <header className="tasks-dialog-header"><h2>{title}</h2><button type="button" disabled={busy} aria-label={`关闭${title}`} onClick={onClose}>×</button></header>
    <div className="tasks-utility-body">{children}</div>
  </dialog>
}
