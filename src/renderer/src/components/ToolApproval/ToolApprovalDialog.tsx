import { useEffect, useRef } from 'react'
import { createPortal } from 'react-dom'
import type { ToolApprovalRequest } from '../../../../shared/tools'
import { getToolRiskLabel } from '../../../../shared/tools'
import './ToolApprovalDialog.css'

interface ToolApprovalDialogProps {
  request: ToolApprovalRequest
  onResolve: (approved: boolean) => void
}

function formatArgumentEntries(arguments_: Record<string, unknown>): Array<{ key: string; value: string }> {
  return Object.entries(arguments_).map(([key, value]) => {
    const formatted = typeof value === 'string' ? value : JSON.stringify(value)
    return {
      key,
      value: formatted.length > 500 ? formatted.slice(0, 500) + '…' : formatted
    }
  })
}

export default function ToolApprovalDialog({ request, onResolve }: ToolApprovalDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const previousFocus = document.activeElement as HTMLElement | null
    const dialog = dialogRef.current
    dialog?.showModal()
    dialog?.querySelector<HTMLButtonElement>('button')?.focus()
    const denyOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopImmediatePropagation()
        onResolve(false)
      }
      if (event.key === 'Tab') {
        event.preventDefault()
        event.stopImmediatePropagation()
        const buttons = Array.from(dialogRef.current?.querySelectorAll<HTMLButtonElement>('button:not(:disabled)') || [])
        const index = buttons.findIndex(button => button === document.activeElement)
        buttons[(index + (event.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus()
      }
    }
    window.addEventListener('keydown', denyOnEscape, true)
    return () => {
      window.removeEventListener('keydown', denyOnEscape, true)
      dialog?.close()
      if (previousFocus?.isConnected) previousFocus.focus({ preventScroll: true })
    }
  }, [onResolve])

  const argumentEntries = request.preview ? [] : formatArgumentEntries(request.arguments)

  return createPortal(
      <dialog ref={dialogRef} data-interactive data-interactive-bounds className={`tool-approval-dialog risk-${request.risk}`} role="alertdialog" aria-modal="true" aria-labelledby="tool-approval-title" aria-describedby="tool-approval-description"
        onCancel={event => { event.preventDefault(); event.stopPropagation(); onResolve(false) }}>
        <div className="tool-approval-icon" aria-hidden="true">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 3l8 4v5c0 5-3.4 8-8 9-4.6-1-8-4-8-9V7zM9 12l2 2 4-4"/>
          </svg>
        </div>
        <div className="tool-approval-copy">
          <span className="tool-approval-kicker">AI 请求使用工具</span>
          <h2 id="tool-approval-title">{request.displayName}</h2>
          <p id="tool-approval-description">{request.preview ? '请核对下方任务及变更，允许后执行本次操作。' : request.description}</p>
        </div>
        <div className="tool-risk-label">
          <span aria-hidden="true" />
          {getToolRiskLabel(request.risk)}
        </div>
        {request.preview ? (
          <pre className="tool-approval-arguments tool-approval-preview">{request.preview}</pre>
        ) : argumentEntries.length > 0 ? (
          <dl className="tool-approval-arguments tool-approval-kv">
            {argumentEntries.map(({ key, value }) => (
              <div key={key} className="tool-approval-kv-row">
                <dt>{key}</dt>
                <dd>{value}</dd>
              </div>
            ))}
          </dl>
        ) : (
          <p className="tool-approval-arguments tool-approval-empty">此工具不需要额外参数。</p>
        )}
        <p className="tool-approval-help">允许后继续执行；点击拒绝或按 Esc 取消本次操作。</p>
        <div className="tool-approval-actions">
          <button type="button" className="secondary" onClick={() => onResolve(false)}>拒绝</button>
          <button type="button" className="primary" onClick={() => onResolve(true)}>允许本次操作</button>
        </div>
      </dialog>, document.body)
}
