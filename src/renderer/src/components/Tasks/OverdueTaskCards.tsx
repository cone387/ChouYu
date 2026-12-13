import { repeatRuleFor } from '../../../../shared/taskScheduling'
import { isOverdue, type TaskRecord } from '../../../../shared/tasks'
import TaskUtilityDialog from './TaskUtilityDialog'
import TaskIcon from './TaskIcon'

export function foldOverdueOccurrences(visible: TaskRecord[], open: TaskRecord[], now: number, focusedId?: string) {
  const series = new Map<string, TaskRecord[]>()
  for (const task of open) {
    const id = task.recurrenceSeriesId
    if (!id || !isOverdue(task, now) || repeatRuleFor(task.recurrence, task.repeatRule)?.basis !== 'scheduled') continue
    const members = series.get(id)
    if (members) members.push(task)
    else series.set(id, [task])
  }
  // Attach the count to the current occurrence when visible. In an overdue-only
  // view use the most recent missed occurrence, or the explicitly requested one.
  const hosts = new Map<string, TaskRecord>()
  const rank = (task: TaskRecord) => task.id === focusedId ? 0 : task.status === 'done' ? 3 : isOverdue(task, now) ? 2 : 1
  for (const task of visible) {
    const id = task.recurrenceSeriesId
    if (!id || (series.get(id)?.length ?? 0) < 2 || repeatRuleFor(task.recurrence, task.repeatRule)?.basis !== 'scheduled') continue
    const previous = hosts.get(id)
    const dateOrder = (task.dueAt ?? 0) - (previous?.dueAt ?? 0)
    if (!previous || rank(task) < rank(previous) || (rank(task) === rank(previous) && (rank(task) === 1 ? dateOrder < 0 : dateOrder > 0))) hosts.set(id, task)
  }
  const hidden = new Set<string>()
  const counts = new Map<string, number>()
  for (const [id, host] of hosts) {
    const members = series.get(id)!
    counts.set(host.id, members.length)
    for (const member of members) if (member.id !== host.id) hidden.add(member.id)
  }
  return { cards: visible.filter(task => !hidden.has(task.id)), counts, series }
}

export function OverdueCount({ count, onClick }: { count: number; onClick(): void }) {
  return <button type="button" className="tasks-overdue-count" aria-haspopup="dialog" aria-label={`查看 ${count} 次逾期记录`}
    title={`${count} 次逾期，点击查看明细`} onClick={onClick}>×{count}</button>
}

export function OverdueDetails({ members, onClose, onEdit, onComplete, onDelete, onCompleteAll, onDeleteAll, error, busy }: {
  members: TaskRecord[]; onClose(): void; onEdit(task: TaskRecord): void; onComplete(id: string): void; onDelete?(id: string): void; onCompleteAll(): void; onDeleteAll?(): void; error: string; busy: boolean
}) {
  const ordered = [...members].sort((a, b) => b.dueAt! - a.dueAt!)
  const months = new Map<string, TaskRecord[]>()
  for (const task of ordered) {
    const month = occurrenceMonth.format(task.dueAt!)
    const group = months.get(month)
    if (group) group.push(task)
    else months.set(month, [task])
  }
  const title = ordered[0].title
  return <TaskUtilityDialog title="逾期明细" busy={busy} onClose={onClose}>
    <div className="tasks-series-header">
      <div className="tasks-series-summary">
        <div className="tasks-series-symbol"><TaskIcon name="week" /></div>
        <div className="tasks-series-heading">
          <div className="tasks-series-title"><strong>{title}</strong><span aria-live="polite">{ordered.length} 期未完成</span></div>
          <small>{occurrenceDate.formatRange(ordered[ordered.length - 1].dueAt!, ordered[0].dueAt!)}</small>
        </div>
      </div>
      <div className="tasks-series-actions">
        <button type="button" className="tasks-series-complete-all" title="完成后可在「已完成」中查看" disabled={busy} onClick={onCompleteAll}><TaskIcon name="done" />完成全部 {ordered.length} 期</button>
        {onDeleteAll && <button type="button" className="tasks-series-delete-all" title="移入回收站，不计入完成统计" disabled={busy} onClick={onDeleteAll}><TaskIcon name="trash" />删除全部</button>}
      </div>
    </div>
    {error && <p className="tasks-error" role="alert">{error}</p>}
    <div className="tasks-series-details">{Array.from(months, ([month, tasks]) =>
      <section key={month} aria-label={month}>
        <h3>{month}<span>{tasks.length} 期</span></h3>
        <ul>{tasks.map(task => {
          const date = new Date(task.dueAt!)
          const label = occurrenceDate.format(date)
          return <li key={task.id} data-priority={task.priority}>
            <button type="button" className="tasks-complete" disabled={busy} title="完成这期任务" aria-label={`完成 ${task.title} ${label}`} onClick={() => onComplete(task.id)} />
            <time dateTime={date.toISOString()}>
              <strong>{date.getDate()}日</strong><small>{occurrenceWeekday.format(date)}</small>
              <small>{occurrenceTime.format(date)} 截止</small>
            </time>
            {task.title !== title && <span className="tasks-occurrence-title">{task.title}</span>}
            <div className="tasks-occurrence-actions">
              <button type="button" className="tasks-occurrence-edit" disabled={busy} title="编辑这期任务" aria-label={`编辑 ${label} 的任务`} onClick={() => { onClose(); onEdit(task) }}><TaskIcon name="edit" /></button>
              {onDelete && <button type="button" className="tasks-occurrence-delete" disabled={busy} title="删除这期任务（移入回收站）" aria-label={`删除 ${label} 的任务`} onClick={() => onDelete(task.id)}><TaskIcon name="trash" /></button>}
            </div>
          </li>
        })}</ul>
      </section>
    )}</div>
  </TaskUtilityDialog>
}

const occurrenceDate = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long', day: 'numeric' })
const occurrenceMonth = new Intl.DateTimeFormat('zh-CN', { year: 'numeric', month: 'long' })
const occurrenceWeekday = new Intl.DateTimeFormat('zh-CN', { weekday: 'short' })
const occurrenceTime = new Intl.DateTimeFormat('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false })
