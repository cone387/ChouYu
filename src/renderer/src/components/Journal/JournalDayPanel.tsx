import { useEffect, useMemo, useState } from 'react'
import type { JournalDay, JournalTask } from '../../../../shared/journal'
import { journalRange } from './JournalEvidence'
import { journalDuration, journalTime, kindLabel } from './JournalTasks'

const duration = (ms: number) => ms < 60_000 ? '不足 1 分钟' : `${Math.floor(ms / 60_000)} 分钟`
const APP_PALETTE = [
  'var(--accent)',
  'var(--success)',
  'var(--warning)',
  'var(--hljs-title)',
  'var(--hljs-keyword)',
  'var(--hljs-attr)'
] as const

const TIME_SLOTS = [
  { key: 'night', label: '凌晨', range: '00:00–06:00', start: 0, end: 6 },
  { key: 'morning', label: '上午', range: '06:00–12:00', start: 6, end: 12 },
  { key: 'afternoon', label: '下午', range: '12:00–18:00', start: 12, end: 18 },
  { key: 'evening', label: '晚间', range: '18:00–24:00', start: 18, end: 24 }
] as const

export function JournalDayPanel({
  active: visible = true,
  date,
  revision,
  onSettings,
  onFilter,
  onOpenSource,
  onOpenActivity
}: {
  active?: boolean
  date: string
  revision: number
  onSettings(): void
  onFilter(app: string): void
  onOpenSource?(id: string): void
  onOpenActivity?(): void
}) {
  const [day, setDay] = useState<JournalDay | null>(null)
  const [highlights, setHighlights] = useState<JournalTask[]>([])
  const [error, setError] = useState('')

  useEffect(() => { setDay(null); setHighlights([]) }, [date])
  useEffect(() => {
    if (!visible) return
    let active = true
    try {
      const range = journalRange(date)
      void Promise.all([
        window.electronAPI.journal.overview(range),
        window.electronAPI.journal.tasks({ ...range, query: '', offset: 0 }).catch(() => ({ items: [], total: 0, organized: false }))
      ]).then(([value, taskPage]) => {
        if (active) {
          setDay(value)
          setHighlights(taskPage.items)
          setError('')
        }
      }).catch(reason => { if (active) setError(String(reason)) })
    } catch (reason) {
      setError(String(reason))
    }
    return () => { active = false }
  }, [visible, date, revision])

  const topTasks = useMemo(
    () => [...highlights].sort((a, b) => b.durationMs - a.durationMs).slice(0, 5),
    [highlights]
  )

  const slotSummary = useMemo(() => {
    const totals = TIME_SLOTS.map(slot => ({ ...slot, durationMs: 0, count: 0 }))
    for (const item of highlights) {
      const hour = new Date(item.startedAt).getHours()
      const bucket = totals.find(slot => hour >= slot.start && hour < slot.end)
      if (bucket) {
        bucket.durationMs += Math.max(0, item.durationMs)
        bucket.count += 1
      }
    }
    const maxMs = Math.max(1, ...totals.map(slot => slot.durationMs))
    return totals.map(slot => ({ ...slot, ratio: Math.round((slot.durationMs / maxMs) * 100) }))
  }, [highlights])

  const totalAppMs = Math.max(day?.durationMs || 0, 1)

  return <div className="journal-overview-stack">
    <aside className="journal-day-panel" aria-label="当天概览">
      {error && <p className="journal-error" role="alert">{error}</p>}
      {day ? <>
        <div className="journal-day-summary">
          <h2>当天概览 <time dateTime={date}>{date}</time></h2>
          <div className="journal-day-total"><strong>{day.durationMs ? journalDuration(day.durationMs) : '0 分钟'}</strong><span>采样时长</span></div>
          <p>{day.activityCount} 个活动片段 · {day.captureCount} 张画面</p>
          {day.firstAt !== null && day.lastAt !== null && <p className="journal-day-range">{new Date(day.firstAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} — {new Date(day.lastAt).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit' })} 的记录</p>}
        </div>
        <section className="journal-app-distribution" aria-label="应用分布">
          <h3>应用分布</h3>
          {day.apps.length ? <div className="journal-app-chart-row">
            <div
              className="journal-app-pie"
              style={{
                background: `conic-gradient(${day.apps.map((item, index) => {
                  const color = APP_PALETTE[index % APP_PALETTE.length]
                  const startDeg = (day.apps.slice(0, index).reduce((sum, value) => sum + value.durationMs, 0) / totalAppMs) * 360
                  const endDeg = (day.apps.slice(0, index + 1).reduce((sum, value) => sum + value.durationMs, 0) / totalAppMs) * 360
                  return `${color} ${startDeg}deg ${endDeg}deg`
                }).join(', ')})`
              }}
              aria-label="应用时长占比图"
              role="img"
            />
            <section className="journal-app-breakdown">
              {day.apps.map((item, index) => {
                const color = APP_PALETTE[index % APP_PALETTE.length]
                return (
                  <button
                    key={item.app}
                    style={{ '--app-color': color } as React.CSSProperties}
                    onClick={() => onFilter(item.app)}
                    aria-label={`筛选 ${item.app} 的活动`}
                  >
                    <div>
                      <span className="journal-app-name"><i className="journal-app-dot" aria-hidden="true" />{item.app.replace(/\.exe$/i, '')}</span>
                      <small>{journalDuration(item.durationMs)}</small>
                    </div>
                    <progress max={totalAppMs} value={item.durationMs} aria-label={`${item.app} ${duration(item.durationMs)}`} />
                  </button>
                )
              })}
            </section>
          </div> : <p>有记录后显示。</p>}
        </section>
        <details className="journal-evidence-health">
          <summary>记录质量与范围</summary>
          <h3>{day.ocrReady ? '有正文可供分析' : '目前只有活动线索'}</h3>
          <p>{day.ocrReady ? `${day.ocrReady} 张画面已识别到文字，总结可以提取更具体的内容。` : day.captureCount ? '画面尚未识别出正文，可前往关键画面检查 OCR 状态。' : '窗口标题能找回去过的地方，但无法说明正文、修改或成果。可按需开启画面与本地 OCR。'}</p>
          {day.ocrFailed > 0 && <p>{day.ocrFailed} 张 OCR 失败，可打开画面重试。</p>}
          <button onClick={onSettings}>调整记录范围</button>
        </details>
        <p className="journal-footnote">时长来自间隔采样，不等于精确工时。总结中的建议需要你确认。</p>
      </> : !error && <div className="journal-skeleton-group" role="status" aria-label="正在读取当天记录"><i /><i /></div>}
    </aside>

    {day && (
      <div className="journal-overview-grid">
        <section className="journal-overview-card" aria-label="今日重点事项摘要">
          <div className="journal-overview-card-head">
            <h3>今日重点事项摘要</h3>
            {onOpenActivity && <button type="button" className="journal-link-btn" onClick={onOpenActivity}>查看全部轨迹 →</button>}
          </div>
          {topTasks.length > 0 ? (
            <ul className="journal-highlight-list">
              {topTasks.map(task => (
                <li key={task.id}>
                  <button type="button" className="journal-highlight-item" onClick={() => onOpenSource?.(task.id)}>
                    <div className="journal-highlight-meta">
                      <span className="journal-task-kind">{task.category || (task.organized ? kindLabel[task.kind] : '活动线索')}</span>
                      <span>{journalTime(task.startedAt)} — {journalTime(task.endedAt)} · {journalDuration(task.durationMs)}</span>
                    </div>
                    <strong>{task.title}</strong>
                    {task.text && <p>{task.text}</p>}
                  </button>
                </li>
              ))}
            </ul>
          ) : (
            <p className="journal-overview-empty">当天暂无重点事项。持续记录后，这里会按耗时汇总关键活动。</p>
          )}
        </section>

        <section className="journal-overview-card" aria-label="活跃时段概览">
          <div className="journal-overview-card-head">
            <h3>活跃时段概览</h3>
            <span>共 {highlights.length} 项活动</span>
          </div>
          <div className="journal-slot-list">
            {slotSummary.map(slot => (
              <div key={slot.key} className="journal-slot-row">
                <div className="journal-slot-label">
                  <strong>{slot.label}</strong>
                  <span>{slot.range}</span>
                </div>
                <div className="journal-slot-bar" aria-hidden="true">
                  <i style={{ width: slot.durationMs > 0 ? `${Math.max(6, slot.ratio)}%` : '0%' }} />
                </div>
                <span className="journal-slot-value">
                  {slot.durationMs > 0 ? `${journalDuration(slot.durationMs)} · ${slot.count} 项` : '无记录'}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    )}
  </div>
}
